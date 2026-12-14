/**
 * Walder — main process.
 *
 * Assembles the pieces of the app: the persisted settings, the overlay window,
 * the hover panel, the poll loop that feeds both, the login windows, and the
 * tray menu that is the app's only user interface. Walder has no dock icon and
 * no closable window, so it never quits on its own — the Quit item in the tray
 * menu is the single way out.
 *
 * Wiring order matters and is not arbitrary:
 *   store → sheet → overlay → panel → poller → login windows → tray → IPC.
 * The poller needs the store (interval, stored snapshot) and something to send
 * snapshots to; the login windows need the poller (to refresh after a login) and
 * the chains (to know when a login has taken); the tray needs all of them; and
 * the IPC bridge is registered last because it hands renderer messages to every
 * one of them.
 */
// FIRST, before anything that calls t() at import: see language-boot.ts.
import './language-boot';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  net,
  powerMonitor,
  screen,
  session,
  shell
} from 'electron';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { t } from '../core/strings';
import { dirname, join } from 'node:path';
import {
  createStore,
  readBarkPreset,
  readCardLayout,
  readCardSize,
  readHiddenServices,
  readHideShortcut,
  readPrimaryService,
  readResetStyle,
  readSize,
  syncLaunchAtLoginFromOS,
  type WalderStore
} from './store';
import { createOverlay, type Overlay } from './overlay-window';
import { isDialogOpen, raiseOpenDialog, showMessageBoxWithoutBlocking } from './dialog-host';
import { createFocusReturn, execForStdout, type FocusReturn } from './focus-return';
import { hookDialogLock, hookOfferDue, hookQuestion } from './hook-question';
import { createHoverPanel, type HoverPanel } from './hover-panel';
import { createSettings, standardEffects, type Settings } from './settings';
import { createSettingsWindow, type SettingsWindow } from './settings-window';
import { readCodexCreditPrice } from './store';
import {
  CARD_SIZE_LABELS,
  SERVICE_LABELS,
  SIZE_LABELS,
  createTray,
  initialScale,
  hookConfirmVerb,
  type HookConfirmVerb,
  type HookInstallStatuses,
  type TrayHandle
} from './tray';
import { registerIpc, unregisterIpc } from './ipc-bridge';
import { coatPreviews, loadSheet, sheetBoxes } from './sheet';
import { createPoller, type Poller } from './poller';
import { createLocalTokenScanner } from './local-tokens';
import { createChains } from './provider-chains';
import { createLoginWindows, type LoginWindows } from './login-window';
import { createBehaviour, type BehaviourHandle } from './behaviour';
import { createShortcutBinder, type ShortcutBinder } from './shortcut';
import { createUpdateChecker, type UpdateChecker } from './update-check';
import { UPDATE_URL_PREFIX, shouldNotify } from '../core/update-check';
import { DEFAULT_BARK_PRESET } from '../core/nudge';
import { checksLoginAfter } from '../core/last-check';
import {
  BUG_REPORT_URL_PREFIX,
  bugReportUrl,
  diagnosticsBlock,
  type BugReportFacts
} from '../core/bug-report';
import { fromFetch } from '../providers/http';
import { createFullscreenWatch, type FullscreenWatch } from './fullscreen-watch';
import { startHookServer, type HookEvent, type HookServer } from './hook-server';
import { liveSessions, reduceSessionEntries, withTilde, type SessionEntry } from '../core/sessions';
import { createClaudeSessions, processIsAlive, type ClaudeSessions } from './claude-sessions';
import { createClaudeRenew, findClaudeBinary, type ClaudeRenew } from './claude-renew';
import { appBundleForPid } from './raise';
import {
  DEFAULT_HOOK_PORT,
  applyHooks,
  claudeSettingsPath,
  inAppHookPort,
  installedHookPort,
  installedHooksOutdated
} from './claude-hooks';
import {
  applyCodexHooks as writeCodexHookFile,
  codexHome,
  codexHooksPath,
  installedCodexHookPort,
  installedCodexHooksOutdated
} from './codex-hooks';
import {
  BUG_REPORT_COPIED_TEXT,
  CLAUDE_LOGGED_OUT_TEXT,
  CODEX_HOOKS_MISSING_TEXT,
  CODEX_HOOKS_OUTDATED_TEXT,
  CODEX_HOOKS_STALE_TEXT,
  HOOKS_MISSING_TEXT,
  HOOKS_OUTDATED_TEXT,
  HOOKS_STALE_TEXT,
  INTRO_LOGIN_TEXT,
  hookNoticesAnsweredBy,
  hooksOutdatedNotice,
  introHelloText
} from '../core/bubble';
import { LOGGED_OUT_MESSAGE } from '../providers/claude-oauth';
import { CH, type ServiceName } from './ipc';
import {
  chainFor,
  isWebLoginAuthenticated,
  lastLoginCheck,
  type ProviderChains
} from '../providers/registry';
import { injectedSnapshot } from '../core/usage';
import { simulateAccountState, type AccountState } from '../core/account-sim';
import { forIpc, type UsageSnapshot } from '../core/usage';
import { setLogSink, setVerbose, vlog, warn } from './log';
import { postToast } from './toast';
import { createFileLog } from './log-file';
import { runStartup } from './startup-guard';
import { galleryRequested, openGallery } from './gallery-window';
import type { SpriteSheet } from '../sprites/types';

/**
 * Only ever one Walder. A mascot is a singleton by nature — two overlays would
 * fight over the same screen corner, double every provider poll and bark twice
 * about the same threshold. The lock must be requested before `whenReady`, so
 * the second copy exits before it can build a window.
 */
const isGallery = galleryRequested();

/**
 * The gallery run is exempt: it is a different app (a titled, focusable window
 * with no tray, no poller and no overlay), and refusing to open it because the
 * real mascot happens to be running would be maddening — reviewing the artwork
 * with the dog still on screen is the normal case, not an accident.
 */
const gotTheLock = isGallery || app.requestSingleInstanceLock();

/*
 * Anything thrown or rejected that nothing caught goes to walder.log (audit
 * S2). Without these a packaged build showed Electron's generic error box at
 * best, and the log the bug report asks for held nothing about it.
 */
process.on('uncaughtException', (error) => warn('uncaught exception:', error));
process.on('unhandledRejection', (reason) => warn('unhandled rejection:', reason));

// Module-scope handles: a `Tray` that is garbage-collected disappears from the
// menu bar, so these must outlive the function that made them.
let trayHandle: TrayHandle | null = null;
let overlay: Overlay | null = null;
let panel: HoverPanel | null = null;
let store: WalderStore | null = null;
let sheet: SpriteSheet | null = null;
let poller: Poller | null = null;
let chains: ProviderChains | null = null;
let logins: LoginWindows | null = null;
let behaviour: BehaviourHandle | null = null;
/** Gives key focus back after a click on the dog (macOS; `focus-return.ts`). */
let focusReturn: FocusReturn | null = null;
let shortcut: ShortcutBinder | null = null;
let settingsHandle: Settings | null = null;
let settingsWindow: SettingsWindow | null = null;
let updates: UpdateChecker | null = null;
let fullscreenWatch: FullscreenWatch | null = null;
let hookServer: HookServer | null = null;
let claudeSessions: ClaudeSessions | null = null;
let claudeRenew: ClaudeRenew | null = null;
/**
 * Every coding session Walder has heard from, newest first.
 *
 * Both event sources feed it through `onHookEvent` below, and the hover card's
 * SESSIONS block is `liveSessions` of it. Module scope beside the two handles
 * that produce it, rather than a watcher of its own: there is nothing to
 * start, nothing to stop and no clock — the clock is `Date.now()` at the two
 * moments anything reads it.
 */
let sessions: SessionEntry[] = [];
/** Where `warn`/`vlog` are being written, for the tray caption. */
let logPath: string | undefined;

/**
 * The first-run introduction, as the beats that have not been played yet.
 *
 * A list rather than a counter because the third beat is not ours — the hook
 * offer pushes itself on (see `startHooks`) — and a counter would mean two
 * places agreeing about how many beats there are.
 */
let intro: Array<() => void> = [];

/** Set by `runStartup` when start-up threw; the process exits once its error box is closed. */
let startupFailed = false;

/** Set on `before-quit`: a launch offer that was waiting behind a menu dialog then neither opens nor records itself. */
let quitting = false;

/**
 * Start writing the log file, before anything else can have something to say.
 *
 * `app.getPath('logs')` is the OS's own place for this — `~/Library/Logs/walder`
 * on macOS, `%APPDATA%\walder\logs` on Windows — so an owner asked for "the log
 * file" can be told a location that is the same on every machine. It must be
 * called after `whenReady`, like every other `getPath`.
 *
 * The verbose *level* comes from the store, which is opened a moment later in
 * `start()`; until then only warnings are recorded, which is the right default
 * for the handful of lines that could arrive in between.
 */
function startFileLog(): void {
  try {
    const file = createFileLog({ dir: app.getPath('logs') });
    setLogSink(file.write);
    logPath = file.path;
  } catch (error) {
    // No file, console only. Never fatal: a mascot that refused to start
    // because it could not open its log would be absurd.
    warn('could not open the log file:', error);
  }
}

/**
 * Refuse every permission the renderer could ask for, before any window exists.
 *
 * Walder's renderer draws a dog: it has no use for the camera, the microphone,
 * geolocation, notifications, clipboard reads, media-key capture or anything else
 * on that list. Electron's default is to *grant* several of them, and a
 * permission dialog attributed to an app with no visible window would be both
 * alarming and unexplainable. Both handlers are needed — `RequestHandler` covers
 * the asking APIs, `CheckHandler` the synchronous availability checks — and they
 * must be installed before the window loads, or a fast page could slip a request
 * in first.
 *
 * The login partitions get the same treatment in `login-window.ts`; this covers
 * the default session, which is the overlay's and the panel's.
 */
function denyAllPermissions(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler(() => false);
  vlog('permission handlers installed (deny all)');
}

/**
 * Push a snapshot to both windows and refresh the menu's account lines.
 *
 * `forIpc` first: the renderers get the trimmed snapshot, without each bucket's
 * original provider payload. Nothing in either window reads it, and it is
 * unvalidated remote JSON that on the ChatGPT route can carry account metadata.
 */
/** The last snapshot sent to the card, filtered the same way, for the Overview screen. */
let lastPayload: UsageSnapshot | null = null;

/**
 * Developer ▸ Simulate account state. In memory only: it lasts until Normal or
 * quit, and is laid over each snapshot here, after the poller has persisted its
 * own real copy, so nothing simulated reaches the settings file.
 */
let accountState: AccountState = 'normal';

function publishSnapshot(real: UsageSnapshot): void {
  const snapshot = simulateAccountState(real, accountState, Date.now());
  // The services the owner unticked never reach a window: `forIpc` filters
  // their rows out and rebuilds each service's own list from what is left, so
  // they leave the card and the per-service sections in a single pass — and it
  // passes the hidden names through, which is how the panel knows to drop the
  // section entirely rather than print an empty one. No store means nothing is
  // hidden — that is the tests' path, and the first seconds of a run whose
  // settings file could not be opened.
  const payload = forIpc(snapshot, store === null ? [] : readHiddenServices(store));
  overlay?.send(CH.usageUpdate, payload);
  panel?.send(CH.usageUpdate, payload);
  lastPayload = payload;
  settingsWindow?.push();
  trayHandle?.refresh();
  refreshLoginChecks(snapshot);
  // Last: the coordinator may bark about this snapshot, and the bubble should
  // land after the numbers it is about.
  //
  // The **full** snapshot, deliberately. The dog's face follows Claude's 5-hour
  // window whether or not that row is on the card (`pctForFace`), and the
  // coordinator drops the hidden rows from its own bark filter — so handing it
  // the trimmed list would silence the face as well as the barks.
  behaviour?.onUsage(snapshot);

  // A logged-out keychain item is worth a notice, once per episode: nothing
  // will fix itself here (`claude-oauth.ts`), so a bark on every poll would
  // just repeat itself for as long as the owner stays away from `claude`.
  if (snapshot.services.claude.message === LOGGED_OUT_MESSAGE && !saidLoggedOut) {
    saidLoggedOut = true;
    behaviour?.onNotice(CLAUDE_LOGGED_OUT_TEXT);
  } else if (snapshot.services.claude.status === 'ok') {
    saidLoggedOut = false;
  }
}

/**
 * Whether the logged-out notice has already fired for the current episode —
 * same gate style as `checkClaudeHookInstall`'s one-shot warnings, in memory
 * only. The provider boundary is crossed by message identity alone (matching
 * `LOGGED_OUT_MESSAGE`), which is deliberately the only thing about the
 * credential that reaches this far. Cleared on the next `ok`, so a later
 * logout barks again.
 */
let saidLoggedOut = false;

/** Services whose login check is in flight, so a slow one cannot queue up. */
const checking = new Set<ServiceName>();

/**
 * After a poll, find out whether the *login* for anything that is not working
 * is still good — so the tray's Accounts line has something true to say.
 *
 * Only for a service the poll could not answer for. That is the whole point: a
 * service reporting `ok` needs no explanation, and asking anyway would add two
 * requests against the owner's account every three minutes forever. A broken one
 * is exactly what he opens the menu about, and one extra request per poll while
 * it is broken is a fair price for "Not logged in — last check: HTTP 401
 * (12:03)" instead of a flat "login needed" with no date on it. Not after a
 * rate-limited poll either (`checksLoginAfter`): the host has just asked for
 * fewer requests, and the poll's Retry-After wait covers the check too.
 *
 * Fire-and-forget: the answer lands in the provider's own memory (nothing is
 * persisted) and the menu is rebuilt so it shows up. A failure is not reported —
 * `isWebLoginAuthenticated` already turns a throw into `false`, and the record it
 * leaves behind says the check failed, which is the honest thing for the menu to
 * show.
 */
function refreshLoginChecks(snapshot: UsageSnapshot): void {
  const currentChains = chains;
  if (currentChains === null) return;
  // A service hidden in Show in overview makes no requests, login checks included.
  const hidden = store === null ? [] : readHiddenServices(store);
  for (const service of ['claude', 'chatgpt'] as const) {
    if (!checksLoginAfter(snapshot.services[service].status)) continue;
    if (hidden.includes(service)) continue;
    if (checking.has(service)) continue;
    checking.add(service);
    void isWebLoginAuthenticated(chainFor(currentChains, service), service)
      .then(() => trayHandle?.refresh())
      .finally(() => checking.delete(service));
  }
}

/**
 * Start the Claude Code hook listener, remember the port it got, and find out
 * whether the hooks that are supposed to reach it actually exist.
 *
 * A failed *bind* is not fatal and not reported to the owner: the only
 * consequence is that the dog never perks when a reply finishes. A missing or
 * stale *install* is a different matter and is the 0.2.5 fix — see
 * `checkHookInstall`.
 */
/**
 * The launch notice that asked for a hook install is false once the install
 * reads back from the file, so take it back rather than leave it up until a pet
 * (Mac QA 2026-11-20). Read from the file, so a refused or unreadable one (an
 * outcome, not a throw) withdraws nothing. On a first launch that notice is
 * beat 3 of the introduction, the last entry in `intro`, so taking it down
 * leaves no beat waiting on the pet it replaces. Taken down while still queued
 * behind a bark, it releases the offer that waited for it, and the offer reads
 * the file again and stands down (`offerHooksOnFirstLaunch`).
 */
function withdrawHookNotices(tool: 'claude' | 'codex'): void {
  behaviour?.withdrawNotices(hookNoticesAnsweredBy(tool, hookStatus()[tool]));
}

/** Play the next beat of the introduction, if there is one left. */
function nextIntroBeat(): void {
  intro.shift()?.();
}

/**
 * The first run: three bubbles, one per pet.
 *
 * Until 0.2.6 a first launch was a dog appearing in the corner of the screen
 * with a confused face, no dock icon, no window, and nothing anywhere saying
 * what he was or what he wanted. Everything the owner needs is in the tray menu
 * and the tray menu is a bone he has no reason to have noticed.
 *
 * **Three beats, and one pet between each.** Not one bubble with three
 * sentences, and not three bubbles at once: the pet *is* the lesson. A new
 * owner has to learn that clicking the dog dismisses what he is saying, and the
 * only way to teach that is to make him do it — three times, with something
 * worth reading each time.
 *
 * **Beats go through `onIntro`, not `onNotice`** (2026-10-02, QA row 7a.1). As
 * notices, the first poll's bark took the screen from `Hello` 0.7 s after it
 * appeared on a machine already at 82 %, and a displaced notice is never
 * re-queued — fine for a hooks notice the tray repeats, fatal for a tour said
 * once per settings file. An intro beat holds against a bark: the bark waits and
 * comes up on the click that clears the beat.
 *
 * **Only the pet that dismisses a beat starts the next one** — `onPet` below
 * asks `introShowing()` first. It used to be every pet, which was the same thing
 * while nothing could come between two beats. Now a bark (or a perk, or a notice)
 * can be on screen between them, and the click that clears *that* must not
 * start a beat as well: the beat would then queue behind nothing and the one
 * after it would arrive on the same click the owner spent reading it. So a bark
 * during beat 1 reads: Hello → (click) bark → (click) login → (click) hooks —
 * every beat once, the bark once, one click each.
 *
 * **The login beat is decided at pet time, not here.** By the time the owner
 * has read the first bubble and clicked, the first poll has had its chance; if
 * it came back with numbers, there is nothing to log in to and the beat is
 * skipped by recursing straight into the next one. The test is `!== 'ok'` and
 * not `=== 'auth-needed'` on purpose: any answer short of real numbers — no
 * login, an expired one, a provider that failed — leaves a confused dog and no
 * data, and "go and log in" is the right first thing to try for all of them.
 *
 * **The flag is written before the first bubble**, exactly as
 * `recordHookOffer` writes `hooksOffered` as its hook box opens: a crash in
 * the middle of an introduction that cannot be recorded is an introduction
 * repeated at every launch forever, and the worst case of recording first is
 * one introduction nobody saw.
 *
 * An update notice arriving during beat 1 no longer loses its slot to beat 2:
 * beats queue ahead of the notice and never replace it, so it is said after the
 * beat it arrived behind, on its own click.
 *
 * **Beat 3's install dialog opens with its sentence, never before it** (QA row
 * 7a.3). When the login beat is skipped and a bark came up on the click that
 * cleared `Hello`, beat 3 starts on that same click — and its hooks bubble
 * queues behind the bark. The dialog used to open right then, over the bark,
 * with the sentence it belongs to a click away. It now waits for the bubble to
 * be on screen (`checkHookInstall` asks `onIntro` to say when), so the sequence
 * reads Hello → (click) bark → (click) hooks sentence *and* its dialog. A
 * dialog that waits on a pet is the price, and it is the right one: on the
 * usual path the screen is empty when beat 3 starts, the bubble is up at once
 * and the dialog with it, exactly as before; only a bark in between holds it,
 * and then it holds it for the one click the bark asks for anyway.
 */
function startIntro(): void {
  if (store === null || store.get('introduced') === true) return;
  try {
    store.set('introduced', true);
  } catch (error) {
    warn('could not record the introduction:', error);
  }
  vlog('first launch: introducing the app');

  intro = [
    () => behaviour?.onIntro(introHelloText(process.platform)),
    () => {
      if (poller?.last()?.services.claude.status === 'ok') nextIntroBeat();
      else behaviour?.onIntro(INTRO_LOGIN_TEXT);
    }
  ];
  nextIntroBeat();
}

/**
 * One hook event, from either source: the dog reacts, and the list updates.
 *
 * Both sites used to be `behaviour?.onHook(event)` and nothing else. The
 * SESSIONS block needs the same event a second time, so the pair became one
 * function rather than the same three lines twice — and the home directory is
 * replaced with `~` *here*, before the entry exists, because `os.homedir()` is
 * a node call and `src/core` may not make one. Shortening it any further is
 * the card's business (`shortenCwd`).
 *
 * Never logged: `cwd` is a path on the owner's own disk.
 */
function onHookEvent(event: HookEvent): void {
  behaviour?.onHook(event);
  const cwd = event.cwd === undefined ? undefined : withTilde(event.cwd, homedir());
  const now = Date.now();
  // Pruned on the way in, not only on the way out to the card: an entry the
  // clock has already dropped can never come back — its `at` cannot move
  // without another event, and another event rebuilds it anyway — so keeping
  // the aged ones would be a list that grows by one per session for as long as
  // the app runs, and every event walks it three times.
  sessions = liveSessions(
    reduceSessionEntries(sessions, { ...event, ...(cwd === undefined ? {} : { cwd }) }, now),
    now
  );
  panel?.setSessions(sessions);
  settingsWindow?.push();
}

/**
 * The owner has just brought an application to the front: if it is the one a
 * coding session is running in, he has seen whatever that session had to say.
 *
 * Two halves meet here and nowhere else. `fullscreen-watch.ts` polls the OS for
 * the frontmost window and reports its bundle (`onFrontmost`), and
 * `appBundleForPid` walks a session's pid up the process tree to the bundle it
 * belongs to; both are the `.app` path, so the two answers are the same string
 * by construction. Nothing is raised: this only reads which app is in front.
 * A match means `Behaviour.onSeen`, which drops that tool's perk and `?`.
 *
 * **Newest session per tool, and only one.** `sessions` is newest-first, so the
 * first entry of a source is the one whose bubble is on screen. Older entries
 * of the same tool are skipped rather than walked: each is another `ps`, and
 * the bubble names a tool, not a session.
 *
 * **A Codex session carries no pid**, so it never matches and its `done` goes
 * away the way it always did — when he types (`prompt`).
 *
 * Nothing here is logged. The application path and the session's are both the
 * owner's data; see `main/raise.ts`.
 */
async function onFrontmostApp(app: string): Promise<void> {
  const asked = new Set<string>();
  for (const entry of sessions) {
    if (entry.pid === null || asked.has(entry.source)) continue;
    asked.add(entry.source);
    // Cached per pid, so this costs a `ps` walk once per session and nothing
    // on the two-second polls after it.
    if ((await appBundleForPid(entry.pid)) === app) behaviour?.onSeen(entry.source);
  }
}

async function startHooks(): Promise<void> {
  if (store === null) return;
  const preferred = store.get('hookPort');
  hookServer = await startHookServer({
    port: typeof preferred === 'number' ? preferred : DEFAULT_HOOK_PORT,
    onEvent: onHookEvent,
    onPort: (port) => {
      try {
        // `null` included: a launch that bound nothing must not leave an
        // earlier run's port behind for the installer to write into a hook.
        store?.set('hookPortActual', port);
      } catch (error) {
        warn('could not persist the hook port:', error);
      }
    }
  });
  // The dog first, then any question about him. `start()` creates the overlay
  // before it gets here, but creating is not painting: the hook server binds in
  // a millisecond and the page takes a few hundred, so on a launch that is not
  // a first one the offer used to open over an empty screen corner (QA 7.12).
  // Awaited on every path, not just that one — beat 3 can only come after a
  // pet, which already needs a painted dog, so there it costs nothing.
  await overlay?.painted;
  // The hook offer is beat 3 of the introduction on a first launch, and an
  // interruption on every other one. `startHookServer` is awaited above, so by
  // the time this line runs `start()` has returned and `startIntro` has already
  // filled the list — an empty list therefore means "not a first launch".
  //
  // As beat 3 its bubbles are intro beats, not notices (QA row 7a.1): a bark
  // landing on the click that starts beat 3 would otherwise swallow the hooks
  // notice the same way it swallowed `Hello`, and leave the install dialog
  // with no sentence beside it. And each dialog waits for its own sentence to
  // be on screen (QA row 7a.3), since a bark can still come up first. On every
  // other launch they stay notices, and the dialog opens at once.
  if (intro.length === 0) checkHookInstall(false);
  else intro.push(() => checkHookInstall(true));
}

/**
 * Do the installed hooks — Claude Code's and Codex's — really point at the
 * listener we just started?
 *
 * The question nothing asked before 0.2.5, and the reason the owner's dog sat
 * silent for days: his hooks were simply not there. Everything looked healthy
 * from inside the app — the listener bound, the port was stored — and every
 * refusal path in the server was a `vlog` behind a Verbose log nobody had on.
 *
 * Two answers per tool are worth interrupting for, and each gets **one bubble
 * per launch** (this runs once, from `startHooks`), because both are a standing
 * condition rather than news: nothing about them changes until the owner acts.
 * The warning goes to the log for a bug report; the bubble is what he actually
 * sees, and the tray's status lines are where he can check them afterwards.
 * A third, outdated hooks, is said last and only when neither of these was, and
 * once per Walder version rather than per launch (`sayHooksOutdated`).
 *
 * Claude first, then Codex. With both missing the second notice replaces the
 * first in the queue (`onNotice` keeps at most one), which is deliberate: two
 * bubbles about two files he has to visit anyway is nagging, the tray says both,
 * and the dialogs below offer both on a first launch regardless.
 *
 * **Except as beat 3 of the introduction (`asIntroBeat`)**, where both go
 * through `onIntro` and so are both said, one click each. That was already what
 * happened on the usual beat-3 path — the click that starts it leaves the screen
 * empty, so the Claude bubble is *up* rather than queued by the time the Codex
 * one arrives after its dialog — and a beat must not be lost to a bark (QA row
 * 7a.1), which as a notice it would be.
 *
 * **As a beat, each offer waits for its sentence to be on screen** (QA row
 * 7a.3). `say` resolves when the bubble is up, not when it is queued, and the
 * offer is awaited after it — so a bark that took the screen on the click that
 * started beat 3 holds the dialog as well as the bubble, and both arrive on the
 * click that clears the bark. The Codex half is only asked after the Claude
 * dialog's Install or Cancel (the chain below), and its own sentence and dialog
 * follow the same rule. As a notice nothing waits: `say` resolves at once and
 * the dialog opens beside it, as it always has on a launch with no
 * introduction — a notice may be replaced by a bark and is never re-queued, so
 * there is no "when it comes up" to wait for, and the tray repeats it anyway.
 *
 * **Chained, not fired side by side.** On a machine that has both tools and
 * neither's hooks, both first-launch offers are due — and two modal dialogs
 * asked in the same tick stack on top of each other, so the owner answers a
 * question about Codex while a question about Claude Code is still waiting
 * underneath it, in whatever order the platform happens to order them. The
 * Claude offer therefore resolves before the Codex one is even asked. The chain
 * is `void`ed rather than awaited: startup may not block on a dialog, and
 * neither half can reject (every dialog path below reports its own failures).
 * "Not awaited" was only half of not blocking: every dialog on this path goes
 * through `showMessageBoxWithoutBlocking`, because a parentless message box on
 * macOS stops the whole main process while it is up — see `dialog-host.ts`.
 */
function checkHookInstall(asIntroBeat: boolean): void {
  const say: SayHookNotice = asIntroBeat
    ? (text) =>
        new Promise<void>((resolve) => {
          // No coordinator, no bubble to wait for: the offer goes ahead, as it
          // would have before the wait existed.
          if (behaviour === null) resolve();
          else behaviour.onIntro(text, resolve);
        })
    : (text) => {
        behaviour?.onNotice(text);
        return Promise.resolve();
      };
  void checkClaudeHookInstall(say).then(async (claudeSaid) => {
    const codexSaid = await checkCodexHookInstall(say);
    // Last, so it can stand back for a missing or mismatch notice of either tool.
    sayHooksOutdated(say, claudeSaid || codexSaid);
  });
}

/**
 * The "Update … hooks" bubble, once per Walder version per tool — the rules
 * are `hooksOutdatedNotice`'s. The version is recorded before the bubble, as
 * `updateNotifiedVersion` is: a crash in between costs one unseen bubble, and
 * the menu still offers the update.
 */
function sayHooksOutdated(say: SayHookNotice, otherNoticeSaid: boolean): void {
  if (store === null) return;
  const status = hookStatus();
  const notified = store.get('hooksOutdatedNotified');
  const version = app.getVersion();
  const tool = hooksOutdatedNotice({
    claude: { ...status.claude, saidFor: notified?.claude },
    codex: { ...status.codex, saidFor: notified?.codex },
    appVersion: version,
    otherNoticeSaid
  });
  if (tool === null) return;
  try {
    store.set('hooksOutdatedNotified', { ...notified, [tool]: version });
  } catch (error) {
    warn('could not record the hooks-outdated notice:', error);
  }
  vlog(`the installed ${tool} hooks are outdated; saying so once for ${version}`);
  void say(tool === 'claude' ? HOOKS_OUTDATED_TEXT : CODEX_HOOKS_OUTDATED_TEXT);
}

/**
 * How a hooks check puts its sentence up — as a notice, or as an intro beat —
 * resolving once it is on screen: at once for a notice, and for a beat when
 * the beat is the bubble on screen, which can be a pet later (see
 * `checkHookInstall`).
 */
type SayHookNotice = (text: string) => Promise<void>;

/** Resolves `true` when it said a missing or mismatch notice (see `sayHooksOutdated`). */
async function checkClaudeHookInstall(say: SayHookNotice): Promise<boolean> {
  const installed = installedHookPort();
  const bound = hookServer?.port ?? null;

  if (installed === null) {
    // No Claude Code on this machine at all: nothing to install into, and a
    // bubble telling somebody to install hooks for a tool he does not have is
    // the app nagging about itself. The tray's status line still says so.
    if (!existsSync(dirname(claudeSettingsPath()))) {
      vlog('no ~/.claude directory; skipping the Claude Code hooks notice');
      return false;
    }
    // Worded for the session registry (`claude-sessions.ts`, QA 7.17): before it,
    // no hooks meant a dog deaf to Claude Code, and this line said so. Now he
    // perks and tilts from the registry with nothing installed, and a warning
    // that still claimed otherwise sent whoever read the log after the wrong
    // fault.
    warn(
      'Claude Code hooks are not installed; the dog still perks and tilts at Claude Code ' +
        'through its own session registry, and the hooks only add their events beside it ' +
        '(Codex has no registry and reacts through its own hooks alone)'
    );
    // The dialog once its sentence is up, not once it is queued (QA row 7a.3):
    // as an intro beat that can be a click later — see `checkHookInstall`.
    await say(HOOKS_MISSING_TEXT);
    await offerHooksOnFirstLaunch('claude');
    return true;
  }

  // Nothing bound is already warned about by the server, and a reinstall would
  // not help: there is no port to point the hooks at.
  if (bound === null || installed === bound) return false;

  warn(
    `the installed Claude Code hooks post to port ${installed}, but Walder is listening ` +
      `on ${bound}; they need reinstalling from the tray`
  );
  // Not awaited: no dialog follows this sentence, so nothing waits for it, and
  // the Codex check is not held back by it either.
  void say(HOOKS_STALE_TEXT);
  return true;
}

/**
 * The same three questions for Codex, against `~/.codex/hooks.json`.
 *
 * One thing this cannot see: whether the owner has *trusted* the hooks. Codex
 * runs a non-plugin hook only after its exact definition has been trusted once
 * through `/hooks`, and that record lives in `config.toml`, a file Walder does
 * not read and must not write. So "installed" here means written, and a Codex
 * that stays silent with everything green is the trust step — which is why the
 * install question says so before the yes, and the report again after it.
 */
async function checkCodexHookInstall(say: SayHookNotice): Promise<boolean> {
  const installed = installedCodexHookPort();
  const bound = hookServer?.port ?? null;

  if (installed === null) {
    // No Codex on this machine: nothing to install into. `codexHome()` rather
    // than the file's directory, because `$CODEX_HOME` moves both.
    if (!existsSync(codexHome())) {
      vlog('no ~/.codex directory; skipping the Codex hooks notice');
      return false;
    }
    warn('Codex hooks are not installed; the dog will not react to Codex until they are');
    await say(CODEX_HOOKS_MISSING_TEXT);
    await offerHooksOnFirstLaunch('codex');
    return true;
  }

  if (bound === null || installed === bound) return false;

  warn(
    `the installed Codex hooks post to port ${installed}, but Walder is listening ` +
      `on ${bound}; they need reinstalling from the tray`
  );
  void say(CODEX_HOOKS_STALE_TEXT);
  return true;
}

/** What the tray's two status lines report. Read at menu build, never cached. */
function hookStatus(): HookInstallStatuses {
  const boundPort = hookServer?.port ?? null;
  const claude = installedHookPort();
  const codex = installedCodexHookPort();
  return {
    claude: {
      installedPort: claude,
      boundPort,
      outdated: claude !== null && installedHooksOutdated(claude)
    },
    codex: {
      installedPort: codex,
      boundPort,
      outdated: codex !== null && installedCodexHooksOutdated(codex)
    }
  };
}

/**
 * Offer to install the hooks, once per tool per machine.
 *
 * **Only for a tool that is actually on the machine** — the caller has already
 * established that its hooks are missing, and this checks that its config
 * directory exists, because offering to write `~/.claude/settings.json` to
 * somebody who does not use Claude Code is a dialog about a feature he does not
 * have.
 *
 * **The flag is written as the dialog opens** (`recordHookOffer`, inside the
 * box's dialog lock; a menu Install or Update box writes it too, so the offer
 * does not repeat a question he was just shown). A crash (or a quit) while it
 * is up would otherwise leave the offer unrecorded and re-asked at every launch
 * for the rest of the install's life — and an un-dismissable question is worse
 * than a missed one. The cost of recording first is at most one offer that was
 * never seen; the tray item and the status line remain, so nothing is lost.
 *
 * **Returns when the offer is finished**, not when it is opened — the dialog
 * answered and, if the answer was yes, the write and its report dialog done
 * too. That is what lets `checkHookInstall` ask about one tool at a time
 * instead of stacking two modals. Every path resolves: an offer that is not due
 * (already made, no config directory, no store, hooks already installed)
 * resolves without a dialog, and the write reports its own failures rather
 * than rejecting.
 *
 * **Asked at the moment it opens, not at launch** (2026-12-14). A tray hook
 * dialog already up is waited out rather than colliding with it (the offer used
 * to be dropped then, for good), and then the hook file is read again: that
 * dialog, a hand edit or another copy may have installed the hooks meanwhile;
 * then that tool's beat is taken down too. A Quit during the wait stands it
 * down as well. So does a launch whose listener bound no port: the Install
 * could only fail (`inAppHookPort`), so the offer is kept for a launch that
 * has a port to aim the hooks at. A skipped offer records nothing. Already
 * asked, the offer only takes down a beat that an install made outside Walder
 * has answered.
 * `hookOfferDue` is tested in `hook-question.test.ts`.
 *
 * **The rest is not unit-tested, and deliberately so.** Everything else it
 * decides is Electron: the dialog, the tray-owned `store` module singleton, and
 * `existsSync` against the real `~/.claude` and `$CODEX_HOME`. Testing it would
 * mean mocking `index.ts`'s whole module graph — the app's entry point, which
 * builds windows at import time — for one `.then`. The ordering it exists for
 * is visible in QA §7 instead (the first-launch rows), and `store.test.ts`
 * pins the `hooksOffered` flag that makes it once-per-machine.
 */
async function offerHooksOnFirstLaunch(tool: 'claude' | 'codex'): Promise<void> {
  if (store === null) return;
  // `~/.claude` for Claude Code, `$CODEX_HOME ?? ~/.codex` for Codex — the
  // directory each tool keeps its own config in, and the only evidence on the
  // machine that it is used at all.
  const home = tool === 'claude' ? dirname(claudeSettingsPath()) : codexHome();
  if (!existsSync(home)) return;

  if (store.get('hooksOffered')?.[tool] === true) {
    // Already asked; an install made outside Walder since still answers the beat on screen.
    withdrawHookNotices(tool);
    return;
  }
  if (hookServer?.port === null) {
    vlog(`not offering the ${tool} hook install: this launch bound no hook port, so it waits for a launch that does`);
    return;
  }
  if (!(await hookOfferDue(oneHookDialogAtATime, () => hookStatus()[tool]))) {
    vlog(`not offering the ${tool} hook install: already installed for this port`);
    // Installed outside Walder (by hand, another copy): the beat that just came up is answered too.
    withdrawHookNotices(tool);
    return;
  }
  // Closing a menu dialog on Quit ends the wait: no new host window, no offer recorded unseen.
  if (quitting) return;
  vlog(`offering the ${tool} hook install (first launch)`);
  // Recorded as its box opens, inside the dialog lock (`recordHookOffer`).
  if (tool === 'claude') await applyClaudeHooks(false, true);
  else await applyCodexHooks(false, true);
}

/**
 * The owner has been asked whether Walder may write this tool's hooks
 * (`hooksOffered`): recorded as an Install or Update box opens, from the menu
 * or the launch offer, so the launch offer never asks what he has already been
 * shown (2026-12-14). Never for Remove, a different question.
 */
function recordHookOffer(tool: 'claude' | 'codex'): void {
  if (store === null) return;
  try {
    store.set('hooksOffered', { ...store.get('hooksOffered'), [tool]: true });
  } catch (error) {
    // Recorded or not, the question is asked — but say so, because the consequence
    // of a failed write is the same dialog again at the next launch.
    warn('could not record the hook offer:', error);
  }
}

/** The confirmation's verb, from the status read at the click (`hookConfirmVerb`). */
function hookVerb(remove: boolean, tool: 'claude' | 'codex'): HookConfirmVerb {
  return hookConfirmVerb(remove, remove ? undefined : hookStatus()[tool]);
}

/**
 * Install or remove the hooks in `~/.claude/settings.json`, asking first.
 *
 * **Why it asks.** This is the only thing in the whole app that writes to a file
 * the owner did not give it — a file Claude Code itself depends on — and the tray
 * is a menu with no undo, one slip of the mouse away from Quit. So both
 * directions confirm, and the confirmation names the *path* and says a backup is
 * written, because "Install Claude Code hooks…" on its own does not tell anyone
 * which file is about to change. The trailing ellipsis in both labels is the
 * platform convention promising exactly this dialog.
 *
 * Removal is a menu item rather than a README instruction for the same reason:
 * an owner who installed from a `.dmg` has no project folder to run `npm run
 * install-hooks -- --remove` in, so the documented uninstall step was one only a
 * developer could perform. `applyHooks({remove: true})` was already there and
 * already tested; nothing but a way to reach it was missing.
 *
 * **`offer` is the first-launch variant** (0.2.5): the same question, plus the
 * sentence that makes "Cancel" a safe answer. An Install or Update box from
 * the menu counts as that offer (`recordHookOffer`); a Remove box does not.
 *
 * **Both paths ask through `showMessageBoxWithoutBlocking`.** The tray used to
 * keep `showMessageBoxSync`, on the reasoning that it was already inside a
 * click and the synchronous form kept the confirmation and the write in one
 * readable line. But a synchronous message box is the same nested run loop
 * `dialog-host.ts` exists to avoid: the whole main process stops while it is
 * up. In the 0.2.8 QA run the log went silent for the 38 s the confirmation sat
 * there, and five hook requests Claude Code had sent meanwhile were refused in
 * the same millisecond it was cancelled — the hook server had been unable to
 * answer them. Nothing about this function needed the synchronous form; it was
 * already async for the launch offer.
 *
 * **One hook dialog at a time** (`oneHookDialogAtATime`). The synchronous box
 * gave that for free — nothing else could run, so nothing else could open —
 * and the non-blocking one does not: a second click on the tray, or a click
 * while the launch offer is up, would stack a second question on the first.
 *
 * The returned promise is only interesting on the `offer` path, where it is how
 * `checkHookInstall` asks about one tool at a time; the tray fires and forgets.
 */
async function applyClaudeHooks(remove: boolean, offer = false): Promise<void> {
  const path = claudeSettingsPath();
  const verbKey = hookVerb(remove, 'claude');
  const verb = t(`hooks.${verbKey}`);
  // Logs and the dialog lock stay English whatever the language (`verb` is the button).
  const action = remove ? 'remove' : 'install';

  // Remove defaults to Cancel — see `hookQuestion`.
  const question = hookQuestion({
    remove,
    verb,
    cancel: t('hooks.cancel'),
    message: t(`hooks.question.${verbKey}`, { tool: 'Claude Code' }),
    // "writes", not "adds": a re-install only refreshes them (owner,
    // 2026-11-14, audit X11).
    detail:
      t(remove ? 'hooks.claude.removeDetail' : 'hooks.claude.installDetail', { path }) +
      (offer ? t('hooks.offerLater', { tool: 'Claude Code' }) : '')
  });

  await oneHookDialogAtATime.run(`${action}-hooks`, async () => {
    // As the box opens, so never for a click that found another dialog up.
    if (!remove) recordHookOffer('claude');
    const { response } = await showMessageBoxWithoutBlocking(question);
    if (response === 0) {
      await writeClaudeHooks(remove, action);
      return;
    }
    const how = offer ? 'declined at the launch offer' : 'cancelled at the confirmation';
    vlog(`${action}-hooks: ${how}`);
  });
}

/**
 * One hook question (and the report that follows it) on screen at a time — the
 * rule `showMessageBoxSync` used to enforce by stopping the world, see
 * `applyClaudeHooks`. A tray request that finds one up is not queued: it is a
 * second click on a menu whose first click is still being answered, or the
 * tray asked while the launch offer is up, and in both cases the question the
 * owner wanted is the one already in front of him. The launch offer waits
 * instead (`idle`, through `hookOfferDue`). See `hookDialogLock`.
 */
const oneHookDialogAtATime = hookDialogLock((what) => {
  // The question already up is the one he wanted: bring it forward rather
  // than answer the click with nothing on screen (re-check g, 2026-11-19).
  const raised = raiseOpenDialog();
  vlog(`${what}: a hook dialog is already open; ${raised ? 'brought it forward' : 'not opening another'}`);
});

/** Logged (in English) when an Install finds that this launch bound no hook port. */
const NO_HOOK_PORT =
  'the hook listener bound no port this launch, so no hook was written: it would point at a port Walder did not open';

/**
 * The half of `applyClaudeHooks` that happens once the owner has said yes: the
 * write, and the dialog reporting what it did. Split out when the tray asked
 * synchronously and the launch offer did not; both ask the same way now, and it
 * stays apart because the write and its two reports read better on their own.
 *
 * Resolves when the report dialog has been dismissed, and **never rejects**:
 * both outcomes end in a `showMessageBox`, which is the only channel there is.
 */
async function writeClaudeHooks(remove: boolean, action: string): Promise<void> {
  // The port actually bound first: the listener walks to `hookPort + 1` when the
  // preferred one is taken, and a hook pointing at the unbound preferred port
  // would look installed and do nothing. Irrelevant to a removal, which matches
  // on the marker rather than the port, but harmless to pass.
  const port = inAppHookPort(hookServer, store?.get('hookPortActual'), store?.get('hookPort'));
  try {
    // A launch that bound no port has nothing to aim a hook at; the failure box
    // below says nothing was changed. A removal matches on the marker instead.
    if (port === null && !remove) throw new Error(NO_HOOK_PORT);
    const outcome = await applyHooks({ port: port ?? DEFAULT_HOOK_PORT, remove });
    // Not `outcome.summary`, which is in the owner's language: the log stays English.
    vlog(`${action}-hooks:`, outcome.changed ? 'changed' : 'unchanged', outcome.path, outcome.touched.join(', '));
    // The tray's `Claude Code hooks` status line reads the file, and the right-click
    // context menu is the one `setContextMenu` was last given: without a
    // rebuild here it kept saying "installed" after a Remove (and "not
    // installed" after an Install) until the next poll happened to rebuild it,
    // up to three minutes later (Windows QA, row 7.9). A left-click rebuilds
    // before it opens, which is why the Mac pass never noticed.
    trayHandle?.refresh();
    withdrawHookNotices('claude');
    const detail =
      outcome.backupPath === null
        ? outcome.summary
        : `${outcome.summary}\n\n${t('hooks.backup', { path: outcome.backupPath })}`;
    // A dialog is the only channel there is: Walder has no window and the
    // owner never sees a terminal. Awaited, so the caller's promise does not
    // resolve while this box is still on screen — which is what would let a
    // second first-launch offer open underneath it.
    await showMessageBoxWithoutBlocking({
      type: outcome.changed ? 'info' : 'none',
      title: 'Walder',
      message: t('hooks.resultTitle', { tool: 'Claude Code' }),
      detail,
      buttons: [t('dialog.ok')],
      noLink: true
    });
  } catch (error: unknown) {
    warn(`${action}-hooks failed:`, error);
    await showMessageBoxWithoutBlocking({
      type: 'error',
      title: 'Walder',
      message: t('hooks.failed.claude'),
      detail: t('hooks.failedDetail'),
      buttons: [t('dialog.ok')],
      noLink: true
    });
  }
}

/**
 * The Codex twin of `applyClaudeHooks`: the same confirmation, the same two
 * directions, a different file (`~/.codex/hooks.json`).
 *
 * Kept as its own pair of functions rather than a tool-parameterised one because
 * almost nothing the owner *reads* is shared — a different path, a different
 * third event, and one whole extra step that has no Claude equivalent (the
 * trust gate, in `writeCodexHooks`). A table of four detail strings would hide
 * the wording where nobody proof-reads it.
 */
async function applyCodexHooks(remove: boolean, offer = false): Promise<void> {
  const path = codexHooksPath();
  const verbKey = hookVerb(remove, 'codex');
  const verb = t(`hooks.${verbKey}`);
  // Logs and the dialog lock stay English whatever the language (`verb` is the button).
  const action = remove ? 'remove' : 'install';

  const question = hookQuestion({
    remove,
    verb,
    cancel: t('hooks.cancel'),
    message: t(`hooks.question.${verbKey}`, { tool: 'Codex' }),
    // The trust step is said before the yes as well as after it (QA 7.14):
    // Codex skips an untrusted hook silently and Walder never writes the trust
    // record itself.
    detail:
      t(remove ? 'hooks.codex.removeDetail' : 'hooks.codex.installDetail', { path }) +
      (offer ? t('hooks.offerLater', { tool: 'Codex' }) : '')
  });

  // Non-blocking and one at a time, on both paths, for the reasons on
  // `applyClaudeHooks`.
  await oneHookDialogAtATime.run(`${action}-codex-hooks`, async () => {
    // As the box opens, so never for a click that found another dialog up.
    if (!remove) recordHookOffer('codex');
    const { response } = await showMessageBoxWithoutBlocking(question);
    if (response === 0) {
      await writeCodexHooks(remove, action);
      return;
    }
    const how = offer ? 'declined at the launch offer' : 'cancelled at the confirmation';
    vlog(`${action}-codex-hooks: ${how}`);
  });
}

/**
 * The write, and the dialog reporting it — `writeClaudeHooks` with one extra
 * paragraph that is the whole reason this cannot be silent.
 *
 * **The trust step.** Codex runs a non-plugin hook only after the owner has
 * trusted its exact definition once, and it skips an untrusted one *silently*.
 * So a successful install here produces a dog that still never reacts, with
 * nothing anywhere to explain it — the 0.2.4 failure all over again, except this
 * time by design of the tool. Walder will not write the hash itself (that hash
 * is the owner's review of a command, not ours to forge), so the only honest
 * thing left is to say what he has to do, in the dialog that just told him the
 * install worked.
 */
async function writeCodexHooks(remove: boolean, action: string): Promise<void> {
  const port = inAppHookPort(hookServer, store?.get('hookPortActual'), store?.get('hookPort'));
  try {
    if (port === null && !remove) throw new Error(NO_HOOK_PORT);
    const outcome = await writeCodexHookFile({ port: port ?? DEFAULT_HOOK_PORT, remove });
    // Not `outcome.summary`, which is in the owner's language: the log stays English.
    vlog(`${action}-codex-hooks:`, outcome.changed ? 'changed' : 'unchanged', outcome.path, outcome.touched.join(', '));
    // The tray's `Codex hooks` status line reads the file, and the right-click
    // context menu is the one `setContextMenu` was last given: without a
    // rebuild here it kept saying "installed" after a Remove (and "not
    // installed" after an Install) until the next poll happened to rebuild it,
    // up to three minutes later (Windows QA, row 7.9). A left-click rebuilds
    // before it opens, which is why the Mac pass never noticed.
    trayHandle?.refresh();
    withdrawHookNotices('codex');
    const parts = [outcome.summary];
    if (outcome.backupPath !== null) {
      parts.push(t('hooks.backup', { path: outcome.backupPath }));
    }
    // Not only when the file changed: "already installed" is exactly the
    // report an owner gets when he installs again because the dog stayed
    // silent — and the silence is the trust step he has not done (QA 7.14).
    // Only when the file reads installed: after a refusal (unreadable or not
    // JSON) there is nothing to trust (Windows QA 7.13b, 2026-11-20).
    if (!remove && installedCodexHookPort() !== null) {
      parts.push(t('hooks.codexTrust'));
    }
    // Awaited for the same reason as its Claude twin: the caller may be walking
    // two first-launch offers in turn, and must not open the next one over this.
    await showMessageBoxWithoutBlocking({
      type: outcome.changed ? 'info' : 'none',
      title: 'Walder',
      message: t('hooks.resultTitle', { tool: 'Codex' }),
      detail: parts.join('\n\n'),
      buttons: [t('dialog.ok')],
      noLink: true
    });
  } catch (error: unknown) {
    warn(`${action}-codex-hooks failed:`, error);
    await showMessageBoxWithoutBlocking({
      type: 'error',
      title: 'Walder',
      message: t('hooks.failed.codex'),
      detail: t('hooks.failedDetail'),
      buttons: [t('dialog.ok')],
      noLink: true
    });
  }
}

/**
 * Turn the hide-when-idle mode on or off — the one place that does it.
 *
 * There are two ways in (the menu checkbox and the global shortcut) and three
 * things that must happen for either: the preference is stored, the coordinator
 * is told (which is what actually hides or shows him, immediately when there is
 * nothing to say), and the menu is rebuilt so its checkmark is not left lying.
 * Two copies of that would drift, and the copy that drifted would be the
 * shortcut — the one nobody watches a menu while using.
 */
/** Open the Walder window (Overview and Settings), or bring it forward. */
function openSettingsWindow(): void {
  settingsWindow?.open();
}

function setHideWhenIdle(on: boolean): void {
  // Through the one writer: it stores the mode (applying it for this run even
  // if the file cannot be written), tells the coordinator, and rebuilds the
  // menu and any open settings window through its listeners.
  settingsHandle?.set('hideWhenIdle', on);
}


/**
 * Open the release page in the owner's browser — **the only `shell.open*` call
 * in Walder**, and a deliberate, documented exception to the rule stated at
 * `tray.ts`'s navigation note.
 *
 * `shell.openExternal` hands a URL to whatever the OS has registered for its
 * scheme, so the one thing that must never happen is opening a URL that a
 * remote response chose. `parseLatestRelease` already pins `html_url` to the
 * release repository, and this checks the same prefix again at the point of
 * use: one guard is a rule, two is a rule that survives an edit to either side.
 */
function openUpdatePage(url: string): void {
  if (!url.startsWith(UPDATE_URL_PREFIX)) {
    warn('refused to open an update URL outside the release repository:', url);
    return;
  }
  void shell.openExternal(url);
  vlog('opened the release page');
}

/**
 * What the last update check found, in the few words a bug report wants.
 *
 * Not `updateMenuLine`: that string is a *button* ("Check for updates now",
 * "(wait 42s)"), and a diagnostics line reading like an instruction to the
 * reader is a line nobody can interpret a week later. `detail` on a failure is
 * already a shape and never a response body — see `UpdateState`.
 */
function updateStateLine(): string {
  const state = updates?.state() ?? { kind: 'never' as const };
  switch (state.kind) {
    case 'available':
      return `${state.version} available`;
    case 'up-to-date':
      return 'up to date';
    case 'failed':
      return `last check failed (${state.detail})`;
    default:
      return 'not checked yet';
  }
}

/**
 * Open a prefilled issue on the public tracker — the second and last
 * `shell.open*` call in Walder, and held to the same rule as `openUpdatePage`.
 *
 * **Nothing is sent by opening it.** The URL carries a draft the owner reads in
 * his own browser and submits, or does not. That is the whole design: Walder has
 * no backend to post a report to and is not about to acquire one, and a crash
 * reporter that uploaded of its own accord would contradict the promise in
 * README's Privacy section.
 *
 * The facts are gathered here because every one of them is an Electron or
 * process reading; what may be *in* them is `core/bug-report.ts`'s decision, and
 * the `BugReportFacts` type is what stops a future edit adding an account name
 * or a usage percentage to a public issue. Nothing below reads the poller.
 *
 * The clipboard write comes first and is not a nicety: a browser that drops a
 * very long query string, or an owner who files from his phone, would otherwise
 * be left retyping the diagnostics off a screenshot.
 */
function openBugReport(): void {
  const facts: BugReportFacts = {
    version: app.getVersion(),
    platform: process.platform,
    osVersion: process.getSystemVersion(),
    // An x64 build on an Arm Mac (Rosetta) or Arm PC says so, so the chip is the host's.
    arch: app.runningUnderARM64Translation ? `${process.arch} on arm64` : process.arch,
    electron: process.versions.electron,
    displays: screen.getAllDisplays().map((display) => ({
      width: display.size.width,
      height: display.size.height,
      scale: display.scaleFactor
    })),
    settings: {
      // Display text, not stored ids: the labels are the menu's, so the report
      // and the menu cannot describe the same setting with two different words.
      size: store === null ? '?' : SIZE_LABELS[readSize(store)],
      cardSize:
        store === null
          ? '?'
          : CARD_SIZE_LABELS[readCardSize(store)] + (readCardLayout(store).advanced ? ' (advanced layout, drawn Large)' : ''),
      hideWhenIdle: store?.get('hideWhenIdle') === true,
      sleepInFullscreen: store?.get('sleepInFullscreen') !== false,
      primaryService: store === null ? '?' : SERVICE_LABELS[readPrimaryService(store)]
    },
    updateState: updateStateLine(),
    // `null`, not `false`, when there is no watch: "we were not looking" and
    // "nothing was fullscreen" are different answers.
    fullscreen: fullscreenWatch?.isFullscreen() ?? null,
    // `~` for the home folder (audit S5): the report goes to a public issue, and
    // the full path names the OS account.
    logPath: logPath === undefined ? null : withTilde(logPath, homedir())
  };

  clipboard.writeText(diagnosticsBlock(facts));
  // Say so: the copy replaces whatever the owner had on the clipboard, and the
  // only other place it is announced is a GitHub form a signed-out browser
  // never shows (audit X8, 2026-11-13).
  behaviour?.onNotice(BUG_REPORT_COPIED_TEXT);

  const url = bugReportUrl(facts);
  if (!url.startsWith(BUG_REPORT_URL_PREFIX)) {
    warn('refused to open a bug-report URL outside the release repository:', url);
    return;
  }
  void shell.openExternal(url);
  vlog('opened the bug report page');
}

/**
 * Show the log file in the owner's file manager.
 *
 * `showItemInFolder` rather than `openPath`: the owner is being asked to *send*
 * the file, and selecting it in Finder is the step before dragging it into a
 * GitHub issue — whereas opening it would hand a 1 MB text file to whatever
 * happens to own `.log` on his machine. A no-op when no file sink was installed;
 * the menu item is disabled in that case anyway, and this is the second guard.
 */
function revealLogFile(): void {
  if (logPath === undefined) return;
  shell.showItemInFolder(logPath);
  vlog('revealed the log file');
}

/**
 * Start asking GitHub, every six hours, whether a newer Walder exists.
 *
 * Wiring worth reading twice: `updateNotifiedVersion` is written **before**
 * `onUpdateAvailable`. The bubble is a once-per-version thing, and if the write
 * came second, a crash (or a quit) in between would leave the version unrecorded
 * and the notice repeating on every check for the rest of that version's life.
 * Recording first can at worst cost one notice that was never shown — and the
 * menu carries the update permanently either way, so nothing is actually lost.
 */
function startUpdateChecks(): void {
  updates = createUpdateChecker({
    // The same adapter the providers use — timeout, 1 MB cap, `redirect:
    // 'manual'`. `'omit'`: this goes to GitHub and must not carry a cookie for
    // anything.
    http: fromFetch(net.fetch.bind(net), 'omit'),
    currentVersion: app.getVersion(),
    enabled: () => store?.get('checkForUpdates') !== false,
    onState: (state, manual) => {
      if (state.kind === 'available' && shouldNotify(state.version, store?.get('updateNotifiedVersion'))) {
        try {
          store?.set('updateNotifiedVersion', state.version);
        } catch (error) {
          warn('could not record the notified version:', error);
        }
        behaviour?.onUpdateAvailable(state.version);
      }
      // Only after a click. The owner asked and deserves an answer — the menu
      // item greys out for the cooldown and comes back saying exactly what it
      // said before, which is what "nothing happened" also looks like. The
      // six-hourly check saying this four times a day would be nagging, and
      // there is no memory to make it once-only: it is true every time.
      if (manual && state.kind === 'up-to-date') behaviour?.onUpToDate();
      // Always, including a failure: the menu line is the permanent record of
      // what the last check found.
      trayHandle?.refresh();
    }
  });
  updates.start();
}

function start(): void {
  // The toast's AppID, said by the process itself rather than left to the
  // shortcut it was started from: `app.relaunch()` (Restart) is not started
  // from one (QA 9.23). Must match `appId` in electron-builder.yml. Packaged
  // only: a dev build has no shortcut carrying this id.
  if (process.platform === 'win32' && app.isPackaged) app.setAppUserModelId('com.victorprehn.walder');
  store = createStore();

  // Before the first `vlog` that could matter, and after the store exists,
  // because the store is where the owner's choice lives.
  setVerbose(store.get('verboseLog') === true);
  vlog('walder starting; log file:', logPath ?? '(console only)');

  try {
    sheet = loadSheet();
  } catch (error) {
    // A malformed sheet leaves nothing to draw, and silently showing an empty
    // window would look identical to a crash. Fail loudly instead: the throw
    // reaches `runStartup`, which shows the error box and exits.
    warn('sprite sheet failed validation:', error);
    throw error;
  }

  vlog('userData:', app.getPath('userData'));
  vlog('settings file:', store.path);

  // Read-only: the stored preference follows the OS login item, and startup never
  // registers one. Re-registering here is what duplicated the entry after each
  // ad-hoc build — see `syncLaunchAtLoginFromOS`. A no-op unless packaged.
  syncLaunchAtLoginFromOS(store);

  // No `denyAllPermissions()` here any more: it is installed in the `whenReady`
  // handler, above both this and the gallery branch. Calling it twice was
  // harmless (the second `setPermissionRequestHandler` simply replaced the
  // first) but it logged "permission handlers installed" twice on every start,
  // which reads like a restart that did not happen.
  overlay = createOverlay(store, initialScale(store), sheetBoxes(sheet, store.get('palette')));
  // Before the page loads, not after: the flag rides on `currentMode()`, which
  // is what the renderer pulls through `settings:get` for its first paint.
  overlay.setStill(store.get('stillMode') === true);

  panel = createHoverPanel({
    cardSize: readCardSize(store),
    cardLayout: readCardLayout(store),
    resetStyle: readResetStyle(store),
    // Read at each show, for the log line only: whether we believed a
    // full-screen app was in front is the state the whole diagnosis turns on,
    // and reconstructing it afterwards from timestamps proved unreliable.
    isFullscreen: () => behaviour?.isFullscreen() ?? false,
    // The leave watchdog's tick (`HOVER_WATCH_INTERVAL_MS`). Through the module
    // variable, not the overlay built above: the overlay is rebuilt on a sheet
    // reload while this panel lives on. No overlay is nothing to watch.
    cursorLeft: () => overlay?.reportCursorIfOutside() ?? true,
    // Each show orders the card above the dog at the same 'screen-saver'
    // level, so the bubble went under it (owner, 2026-11-14, audit X2). Through
    // the module variable for the same reason as `cursorLeft`.
    afterShow: () => overlay?.orderAboveCard()
  });

  behaviour = createBehaviour({
    getOverlay: () => overlay,
    // Only the sleeping-box pet consults this: it picks between a twitch and a
    // `…zzz` bubble, and the renderer's usual "fall back to idle" would be no
    // visible reaction at all there.
    hasAnimation: (name) => sheet?.animations[name] !== undefined,
    // The stored hide-when-idle preference, read once. `createBehaviour` turns
    // it into a `setHideWhenIdle(true)` so the very first batch hides him,
    // before `ready-to-show` can put him on screen for a frame.
    hideWhenIdle: () => store?.get('hideWhenIdle') === true,
    // The stored bark preset, read once — same reasons as `hideWhenIdle`. The
    // tray pushes every later change straight through `behaviour.setBarkPreset`.
    barkPreset: () => (store === null ? DEFAULT_BARK_PRESET : readBarkPreset(store)),
    // He has left the screen, and a hidden window sends no `mouseleave`.
    onHidden: () => panel?.hoverLeave(),
    // What he had already barked about when he was last quit, and where the
    // same is written after each poll. Without the pair, the snapshot restored
    // at launch (`lastSnapshot`) re-crosses every threshold it is already past
    // and he re-announces all of it.
    memory: () => store?.get('behaviourMemory'),
    // Nothing simulated reaches it: see `setSimulating`.
    saveMemory: (memory) => store?.set('behaviourMemory', memory),
    // Which services are off the card, and therefore also silent. Read once
    // here; the tray pushes every later change straight through
    // `setHiddenServices`.
    hiddenServices: () => (store === null ? [] : readHiddenServices(store)),
    // Is the notification fallback on? Read per batch, not once: the tray
    // writes this key and the owner ticks it in the moment he needs it.
    notifyWhenHidden: () => store?.get('notifyWhenHidden') === true,
    /*
     * The fallback itself, for a bark nobody can see.
     *
     * The `Notification` is constructed **here, at delivery**, and that is the
     * whole reason this is a closure and not a flag: macOS asks for permission
     * the first time one is shown, so a Walder that built one at launch would
     * put up a system prompt before the owner had ticked anything. Silent,
     * because the bark it repeats is silent — the dog is a thing you glance at,
     * not a thing that pings. The rest (support check, the log line per toast,
     * the reference held until it closes) is `main/toast.ts`.
     */
    notify: (text, kind) => postToast(kind, text),
    // A pet is the owner asking "so where am I?", so it also asks for fresh
    // numbers. Read through the closure rather than captured: the poller is
    // built a few lines below this. The 60 s manual cooldown inside `refreshNow`
    // is what makes repeated petting harmless.
    refreshUsage: () => void poller?.refreshNow()
  });

  /*
   * The Claude Code login renewal, wired before the chains that feed it.
   *
   * The scratch directory is not a detail. It is the child's cwd, and the CLI
   * discovers its project context by walking *up* from wherever it was started:
   * a `CLAUDE.md`, a `.claude/settings.json`, an `.mcp.json`. An empty
   * directory inside `userData` has no ancestor carrying any of those, so the
   * renewal run finds nothing and does nothing but renew. It is also stable
   * across reboots, which `/var/folders` is not — a temp directory that has
   * been swept out from under a spawn is an ENOENT for no reason at all.
   *
   * A directory we cannot create means no safe cwd, and no safe cwd means no
   * renewal: the fallback would be to start the CLI somewhere with a project in
   * it, which is precisely what this avoids.
   */
  try {
    const scratchDir = join(app.getPath('userData'), 'claude-scratch');
    mkdirSync(scratchDir, { recursive: true });
    claudeRenew = createClaudeRenew({ binary: findClaudeBinary(), scratchDir });
  } catch (error) {
    warn('no scratch directory for the Claude renewal; renewal off:', error);
  }

  chains = createChains({
    store,
    // Every expiry `claude-oauth` reads, which — the web provider being first
    // in that chain — is only the polls where the CLI token is what Walder is
    // actually relying on.
    onClaudeExpiresAt: (expiresAt) => claudeRenew?.observe(expiresAt)
  });
  poller = createPoller({
    store,
    chains,
    onSnapshot: publishSnapshot,
    // The one usage number that comes off this disk rather than off the wire;
    // read on every publish, so it keeps updating even while a login is stale.
    localTokens: createLocalTokenScanner().totals,
    // Show in overview: a hidden service is not fetched at all (0.2.8 QA).
    // Read once here; the tray pushes every later change through `visibilityChanged`.
    hiddenServices: () => (store === null ? [] : readHiddenServices(store))
  });

  logins = createLoginWindows({
    store,
    /*
     * "Logged in" means the *web* provider for this service is authenticated —
     * one request that has to come back with an organisation list or an access
     * token. Not "any provider in the chain is available": that is what closed
     * the login window two seconds after it opened for anyone with Claude Code
     * or Codex installed, because their token providers are available for the
     * same service and know nothing about the browser session being created.
     * And not "a cookie exists" either: both sites set cookies on the login
     * page itself.
     */
    isLoggedIn: async (service: ServiceName) => {
      if (chains === null) return false;
      return isWebLoginAuthenticated(chainFor(chains, service), service);
    },
    onLoggedIn: () => {
      // `pokeNow`, as the logout path does: `refreshNow` is refused inside the
      // owner's 60 s manual cooldown and spends it otherwise (audit X10, 2026-11-13).
      poller?.pokeNow();
      trayHandle?.refresh();
    }
  });

  // The one settings writer, shared by the tray, the global shortcut and the
  // settings window (`main/settings.ts`). Its side effects are the ones the
  // tray used to own, wired here once.
  settingsHandle = createSettings({
    store,
    palettes: () => (sheet === null ? [] : Object.keys(sheet.palettes)),
    verboseForced: () => process.env['WALDER_LOG'] === '1',
    effects: standardEffects({
      getOverlay: () => overlay,
      sheet,
      onGeometryChanged: () => panel?.hoverLeave(),
      // Card size re-widens the open card in place — see `TrayDeps.onCardSize`.
      onCardSize: (size) => panel?.setCardSize(size),
      onResetStyle: (style) => panel?.setResetStyle(style),
      onCardLayout: (layout) => panel?.setCardLayout(layout),
      // The preset's only consumer is the `NudgeMachine` the coordinator owns.
      onBarkPreset: (preset) => behaviour?.setBarkPreset(preset),
      onBarkSound: (on) => overlay?.setBarkSound(on),
      // The card re-sorts on the spot from the numbers in hand: no network.
      onPrimaryService: () => poller?.republish(),
      // The coordinator must know before the next poll can bark about a
      // service the owner has just hidden; the republish takes the section
      // off an already-open card without a network round trip.
      onHiddenServices: (services) => {
        behaviour?.setHiddenServices(services);
        // The same list as the coordinator's, never a re-read of the store. A
        // service just shown again is polled now rather than at the next tick.
        poller?.visibilityChanged(services);
        poller?.republish();
      },
      onSleepInFullscreen: (on) => {
        // Turning it off must wake a dog that is already curled up, without
        // waiting for the next poll of a watch that is now idle.
        if (!on) behaviour?.setFullscreen(false);
        fullscreenWatch?.setEnabled(on);
      },
      onStillMode: (on) => overlay?.setStill(on),
      onHideWhenIdle: (on) => behaviour?.setHideWhenIdle(on),
      // Kept whatever the binding attempt produces: a combination another app
      // owns today may be free tomorrow. The menu and the window show the result.
      onHideShortcut: (accelerator) => shortcut?.apply(accelerator),
      // No entry for the poll interval (the poller reads it on every schedule
      // computation) or the credit price (the card reads it when it loads,
      // so the window says it applies after a restart).
    })
  });
  settingsHandle.onChange(() => settingsWindow?.push());
  settingsWindow = createSettingsWindow({
    settings: settingsHandle,
    palettes: () => (sheet === null ? [] : Object.keys(sheet.palettes)),
    shortcutStatus: () => shortcut?.status() ?? 'unregistered',
    usage: () => lastPayload,
    sessions: () => sessions,
    creditPrice: () => (store === null ? null : readCodexCreditPrice(store)),
    refreshNow: () => poller?.refreshAll() ?? [],
    previews: () => (sheet === null ? [] : coatPreviews(sheet))
  });

  // `getOverlay`, not `overlay`: `ensureOverlay` replaces the window without
  // rebuilding the tray, and a captured handle would leave every menu item
  // pointing at a destroyed window.
  trayHandle = createTray({
    getOverlay: () => overlay,
    holdCard: (on) => {
      if (on) panel?.hoverLeave();
      panel?.suppress(on);
    },
    store,
    sheet,
    onQuit: () => app.quit(),
    ...(logPath === undefined ? {} : { logPath }),
    getUsage: () => poller?.last() ?? null,
    onRefreshNow: () => void poller?.refreshAll(),
    onLogin: (service) => logins?.openLogin(service),
    onLogout: (service) => {
      void logins?.logout(service).then(() => {
        // A logout changes what the panel should say immediately, not in three
        // minutes — and not "unless he pressed Refresh in the last minute",
        // which is what `refreshNow` alone meant: its cooldown would refuse,
        // and the logged-out account's buckets would sit in the snapshot (and
        // in the store, and so at the next launch). `forget` is the fact;
        // `pokeNow` then goes and gets whatever is left, without spending the
        // owner's one manual refresh on housekeeping.
        poller?.forget(service);
        poller?.pokeNow();
        trayHandle?.refresh();
      }).catch((error: unknown) => warn(`logout of ${service} failed:`, error));
    },
    // The second Accounts line: what the last authentication check found, and
    // when. Read straight out of the web provider's memory — no request, which
    // matters because this runs while the menu is being built.
    getLastCheck: (service) =>
      chains === null ? null : lastLoginCheck(chainFor(chains, service), service),
    // Size and Reset position both move the dog out from under the hover card.
    onGeometryChanged: () => panel?.hoverLeave(),
    settings: settingsHandle,
    onOpenSettings: () => openSettingsWindow(),
    shortcutStatus: () => shortcut?.status() ?? 'unregistered',
    updateState: () => updates?.state() ?? { kind: 'never' },
    onCheckUpdateNow: () => updates?.checkNow() ?? false,
    updateCooldownMs: () => updates?.cooldownRemainingMs() ?? 0,
    onOpenUpdate: (url) => openUpdatePage(url),
    onReportBug: () => openBugReport(),
    onNotice: (text) => behaviour?.onNotice(text),
    onRevealLog: () => revealLogFile(),
    // `void`: the tray only ever fires and forgets — the returned promise is
    // there for the first-launch offers, which have to be asked one at a time.
    onInstallHooks: () => void applyClaudeHooks(false),
    onRemoveHooks: () => void applyClaudeHooks(true),
    onInstallCodexHooks: () => void applyCodexHooks(false),
    onRemoveCodexHooks: () => void applyCodexHooks(true),
    // Read while the menu is being built, so the line is never a launch behind:
    // the owner may have installed the hooks in the meantime, from the item
    // directly below it.
    hookStatus,
    onInjectUsage: (pct, weeklyPct) => {
      // Through `publishSnapshot`, so the panel, the tray and the dog all see
      // the same fake poll — see `injectedSnapshot`. Over the last real poll,
      // so the other services keep what they had.
      const last = poller?.last() ?? null;
      vlog(`developer: injected usage (${pct === null ? 'no data' : weeklyPct === undefined ? '5-hour' : 'weekly'})`);
      publishSnapshot(injectedSnapshot(pct, Date.now(), last?.intervalMs ?? 180_000, weeklyPct ?? null, last));
    },
    onSimulateHook: (event) => behaviour?.onHook(event),
    onRenewClaudeNow: () => void claudeRenew?.renewNow(),
    onSimulateAccountState: (state) => {
      accountState = state;
      vlog(`developer: simulated account state ${state}`);
      // Before the republish: on Normal it puts back the real bark memory,
      // which that republish's poll then saves.
      behaviour?.setSimulating(state !== 'normal');
      // Re-sends the numbers in hand through `publishSnapshot`; no network.
      poller?.republish();
    },
    accountState: () => accountState,
    onToggleFullscreen: () => behaviour?.setFullscreen(behaviour.isFullscreen() !== true),
    isFullscreen: () => behaviour?.isFullscreen() ?? false
  });

  fullscreenWatch = createFullscreenWatch({
    onChange: (fullscreen) => behaviour?.setFullscreen(fullscreen),
    // The same poll answers "what is in front", which is what takes a `done`
    // off the screen when the owner comes back to that terminal. A rejection
    // is a `ps` that refused; it must not take the fullscreen sample with it.
    onFrontmost: (app) => void onFrontmostApp(app).catch(() => undefined),
    enabled: () => store?.get('sleepInFullscreen') !== false,
    // Fullscreen is per display: a film on the external monitor must not put a
    // dog sitting on the laptop screen to sleep. Read on every poll rather than
    // captured, because the owner can drag him between displays.
    dogDisplay: () => {
      if (overlay === null || overlay.win.isDestroyed()) return null;
      return overlay.standingDisplay();
    }
  });
  fullscreenWatch.start();

  /*
   * The global shortcut, after the tray exists — `setHideWhenIdle` rebuilds the
   * menu, and a keypress arriving before there is one to rebuild would be a
   * crash in a callback nobody is watching.
   *
   * A failure here is not reported to the owner and does not stop anything: the
   * Shortcut field on the Walder window's Visibility page shows what happened (the
   * menu's Hide when idle item then shows no keys), and `apply` never throws.
   */
  shortcut = createShortcutBinder({
    // The keys toggle the *mode*, the same thing the checkbox does — not "hide
    // him now". Turning the mode on with nothing to say hides him at once
    // anyway (see `Behaviour.setHideWhenIdle`), so the immediate effect is what
    // the owner expects from a hide key, and the menu's checkmark cannot get
    // out of step with what the keys did.
    onToggle: () => setHideWhenIdle(store?.get('hideWhenIdle') !== true)
  });
  shortcut.apply(readHideShortcut(store));
  trayHandle.refresh();

  // After the tray, which is where every answer it produces is shown.
  startUpdateChecks();

  void startHooks();

  // The hook-free source of Claude Code's state: its own session registry,
  // which needs no install, no trust step and no port (see `claude-sessions.ts`).
  // The hook server above stays regardless — it is the only source of Codex
  // events — and no dedupe is wired between the two: `Behaviour.onHook` already
  // replaces per kind *and* source (and session, for a `waiting`), so the same
  // fact arriving twice is the same bubble written twice.
  claudeSessions = createClaudeSessions({
    onEvent: onHookEvent,
    // The renewal child is a real `claude` process, and a `claude` process is
    // what the registry sweep looks for — without this it would register as a
    // session and Walder would announce his own housekeeping as the owner
    // starting work. Not ours, *and* alive.
    isAlive: (pid) => !(claudeRenew?.ownsPid(pid) ?? false) && processIsAlive(pid)
  });
  claudeSessions.start();

  registerIpcBridge();

  // Last, so the first snapshot has somewhere to go.
  poller.start();

  // Numbers from before a sleep are exactly the stale case the schedule header
  // marks: poll on the wake, not at the due time the machine slept through —
  // through `pollAfterWake`, which holds the poll back while the OS still says
  // there is no network at all, and `wakeNow`, which retries the errors of a
  // network that is only half back (QA row 4.8).
  powerMonitor.on('resume', pollAfterWake);

  // He is never outside the screen (owner, 2026-11-16), and a sleep or a lock
  // is when the screen can change with nobody listening: a lid closed on a
  // docked laptop, a monitor that comes back at another resolution or scale, a
  // taskbar that is there again. The display events normally say so and the
  // overlay corrects itself on them; this asks once more on the way back, for
  // the change that raised none. `overlay`, read when the event fires and not
  // captured: `ensureOverlay` replaces the window after it is destroyed. A
  // no-op — no window call, no save — when he is inside. Whether either event
  // can arrive before the displays have settled has not been observed; if it
  // does, the display event that follows corrects him, as always.
  const revalidateDogPosition = (): void => overlay?.revalidatePosition();
  powerMonitor.on('resume', revalidateDogPosition);
  powerMonitor.on('unlock-screen', revalidateDogPosition);

  // And after the poll has been asked for, so that the second beat's "is there
  // a login?" question is answered by a poller that has already had its chance.
  startIntro();
}

/** How often `pollAfterWake` re-asks whether the network is up, and for how long. */
const WAKE_ONLINE_CHECK_MS = 2_000;
const WAKE_ONLINE_GIVE_UP_MS = 60_000;
/** The pending `pollAfterWake` check, so a second resume or a quit can cancel it. */
let wakeWait: ReturnType<typeof setInterval> | null = null;

/**
 * The poll a wake asks for, once the OS reports a network to poll over.
 *
 * `powerMonitor`'s resume fires the moment the machine is back, which on the
 * QA laptop was seconds before the Wi-Fi had rejoined: every service's poll
 * died on `ERR_NAME_NOT_RESOLVED` and the face went confused (QA row 4.8). So
 * while `net.isOnline()` says there is no network at all, there is nothing to
 * poll — wait, re-asking every 2 s. Bounded at a minute, after which the poll
 * goes anyway: `isOnline` is the OS's opinion, and an opinion stuck on
 * "offline" must not stop Walder polling for good.
 *
 * Only a first filter, and not the guarantee. `isOnline` turns true as soon
 * as an interface has an address, which can be a little before DNS answers;
 * the real cover is `wakeNow`'s window of quick retries, and the last good
 * numbers the poller keeps through the misses in between.
 */
function pollAfterWake(): void {
  if (wakeWait !== null) {
    clearInterval(wakeWait);
    wakeWait = null;
  }
  if (net.isOnline()) {
    poller?.wakeNow();
    return;
  }
  vlog('wake: no network yet; holding the poll until there is one');
  const since = Date.now();
  wakeWait = setInterval(() => {
    if (!net.isOnline() && Date.now() - since < WAKE_ONLINE_GIVE_UP_MS) return;
    if (wakeWait !== null) clearInterval(wakeWait);
    wakeWait = null;
    poller?.wakeNow();
  }, WAKE_ONLINE_CHECK_MS);
}

/** Register the IPC table against the current windows. */
function registerIpcBridge(): void {
  if (overlay === null || store === null || sheet === null) return;
  registerIpc({
    overlay,
    store,
    sheet,
    getTray: () => trayHandle,
    getPanel: () => panel,
    getUsage: () => poller?.last() ?? null,
    getSessions: () => liveSessions(sessions, Date.now()),
    onRendererLoad: () => behaviour?.resync(),
    onHover: (inside) => behaviour?.onHover(inside),
    onDogPress: () => focusReturn?.onPress(),
    onPet: () => {
      // Asked before the pet, because the pet is what changes the answer: only
      // a click that dismisses a beat starts the next one (see `startIntro`).
      // A click on a bark that came up between two beats is just a click.
      const dismissesBeat = behaviour?.introShowing() === true;
      behaviour?.onPet();
      // After the dismissal, never before it: the beat queues itself, and
      // `onPet` is what clears the screen for it to be promoted into.
      if (dismissesBeat) nextIntroBeat();
    }
  });
}

/** Rebuild the overlay if it was somehow destroyed; the tray and store persist. */
function ensureOverlay(): void {
  if (store === null || sheet === null) return;
  if (overlay !== null && !overlay.win.isDestroyed()) return;

  unregisterIpc();
  overlay = createOverlay(store, initialScale(store), sheetBoxes(sheet, store.get('palette')));
  // A fresh window wants to be shown, and its `ready-to-show` would put a
  // deliberately hidden dog back on screen — with nothing to say and no way for
  // the owner to explain it. Said before that event can fire.
  if (behaviour?.isHidden() === true) overlay.setVisible(false);
  // Same reason, same moment: a rebuilt window starts with `still: false`, and
  // an owner who asked for a still dog would get an animated one back.
  overlay.setStill(store.get('stillMode') === true);
  // And the box: a new window starts in 'stand', and `mode` is only emitted on
  // a change, so a curled or lying dog would be drawn in the wrong frame (audit
  // B10, 2026-11-13).
  if (behaviour !== null) overlay.applyBox(behaviour.box());
  // registerIpc pushes the sheet itself once the new page finishes loading. The
  // tray needs no rebuild: it reads `overlay` through the closure above.
  registerIpcBridge();
  vlog('overlay rebuilt');
}

/**
 * `npm run sprites`: be the animation gallery instead of the mascot.
 *
 * A wholesale replacement, not an extra window. None of the machinery in
 * `start()` runs — no tray, no store write, no provider poll, no hook listener —
 * because the owner is reviewing artwork, and a review session that silently
 * polled his account or moved his dog would be a surprise. See
 * `gallery-window.ts`.
 */
function startGallery(): void {
  const win = openGallery();
  // An ordinary window, so ordinary window rules: closing it ends the run. This
  // is the exact opposite of the mascot's "never quit on your own", which is why
  // it is wired here and not in the shared handler below.
  win.on('closed', () => app.quit());
}

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    // Start-up failed and its error box is up: build nothing, it is about to exit.
    if (startupFailed) return;
    // Nothing to focus — the overlay deliberately never takes focus. Just make
    // sure it is actually there.
    //
    // And *not* if presence says he is hidden: with the hide-when-idle mode on,
    // launching Walder again (from the Dock, from Spotlight, by double-clicking
    // the app) used to un-hide a dog who had nothing to say, and nothing then
    // took him back down until the next bubble came and went.
    ensureOverlay();
    // Launching Walder again is asking to see it: open the Walder window
    // (Overview and settings). Before 2026-11-17 nothing visible happened,
    // which on Windows read as "the shortcut does not work".
    openSettingsWindow();
    if (behaviour?.isHidden() === true) return;
    if (overlay !== null && !overlay.win.isVisible()) overlay.win.showInactive();
  });

  /**
   * Everything `whenReady` does after the log file is open. It runs under
   * `runStartup`, so a throw anywhere in it is shown to the owner and ends the
   * process, instead of leaving one with no dog and no tray that still holds
   * the single-instance lock (`startup-guard.ts`).
   */
  function afterReady(): void {
    // Before *any* window, mascot or gallery. It used to live inside `start()`,
    // which the gallery run returns before ever reaching — so the one window in
    // this app that renders a whole sheet of artwork was the one running on
    // Electron's permissive defaults. Nothing about a gallery needs a camera
    // either, and "no window has permissions" is a rule that is only worth
    // having if it has no exceptions.
    denyAllPermissions();

    if (isGallery) {
      // No `dock.hide()`: the gallery is a normal window and wants its icon.
      startGallery();
      return;
    }

    // No dock icon: Walder lives in the menu bar and on top of other windows.
    // Must run after ready and before the first window, or macOS briefly
    // bounces an icon into the dock.
    app.dock?.hide();

    // A click on the dog makes Walder the active app (Electron/AppKit: even a
    // bare non-focusable panel does it), taking key focus from the app the
    // owner was typing in. Hand it back unless a Walder window that wants the
    // keyboard is open (RECHECK 2026-11-18 c; see `focus-return.ts`).
    focusReturn = createFocusReturn({
      isMac: process.platform === 'darwin',
      now: () => Date.now(),
      pid: process.pid,
      focusWindowOpen: () =>
        isDialogOpen() ||
        BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.isVisible() && w.isFocusable()),
      exec: execForStdout,
      log: vlog
    });
    app.on('did-become-active', () => focusReturn?.onActivated());
    app.on('did-resign-active', () => focusReturn?.onResigned());
    // Already active before the listeners (opened from Finder): that counts too.
    if (process.platform === 'darwin' && app.isActive()) focusReturn.onActivated();

    start();

    // macOS sends this when Walder is opened again from Finder, Spotlight or
    // `open` while it runs (the "reopen" event). Like a second launch on
    // Windows, that opens the Walder window.
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) ensureOverlay();
      openSettingsWindow();
    });
  }

  void app.whenReady().then(() => {
    // First, so that anything below which fails has somewhere to say so.
    // `app.getPath` is only meaningful after `whenReady`.
    startFileLog();

    runStartup(afterReady, {
      onFailure: () => {
        startupFailed = true;
      },
      warn,
      showErrorBox: (title, body) => {
        // No dock icon and not the active app: without this the box can open
        // behind other windows. Safe with no window, as in `settings-window.ts`.
        if (process.platform === 'darwin') app.focus({ steal: true });
        dialog.showErrorBox(title, body);
      },
      // Exit, not quit: no `before-quit` teardown on half-built state.
      exit: (code) => app.exit(code),
      // The full path, as the tray's Reveal log file uses: the box stays on this
      // machine, and `~\AppData\…` would not open in Explorer.
      logPath
    });
  });

  app.on('before-quit', () => {
    quitting = true;
    // Stop every timer and the listener before the windows go: a poll, a tick or
    // a hook that lands mid-teardown would try to send to a destroyed
    // webContents.
    if (wakeWait !== null) {
      clearInterval(wakeWait);
      wakeWait = null;
    }
    poller?.stop();
    behaviour?.stop();
    updates?.stop();
    fullscreenWatch?.stop();
    claudeSessions?.stop();
    claudeRenew?.stop();
    void hookServer?.close();
    logins?.closeAll();
    panel?.destroy();
  });

  /**
   * Let go of the global shortcut.
   *
   * `will-quit` rather than `before-quit`, because that is the event Electron's
   * own documentation for `globalShortcut` names — it fires after the windows
   * are gone and is the last point at which the process is still ours. Electron
   * releases hotkeys on exit anyway; doing it explicitly means a shortcut is
   * never held by a process that is halfway out of existence.
   */
  app.on('will-quit', () => {
    shortcut?.dispose();
  });

  /**
   * Never auto-quit. Electron's default is to quit once the last window closes;
   * registering a listener that does nothing suppresses that on every platform,
   * so the app survives even if the overlay is momentarily gone. Quit is the
   * tray item, and nothing else.
   *
   * This matters more now than in M3: a login window closing is the *normal*
   * end of a login, and it must not take the app with it.
   */
  app.on('window-all-closed', () => {
    vlog('all windows closed; staying alive (quit is a tray action)');
  });
}
