/**
 * Persisted settings, on disk under `app.getPath('userData')/walder.json`.
 *
 * Two things make this more than a thin wrapper. First, the JSON schema: the file
 * is user-writable, and a hand-mangled value must not reach the window API, so
 * a key that fails validation is dropped back to its default (`dropInvalidKeys`)
 * rather than crashing the app on launch, and a file that is not JSON at all
 * resets (`clearInvalidConfig`). Second, per-display positions: the dog is
 * remembered per display, so undocking a laptop does not drop it in the middle of
 * nowhere — and re-docking puts it back where it was.
 */
import { app, screen } from 'electron';
import type { Display } from 'electron';
import Store from 'electron-store';
import type { Options, Schema } from 'electron-store';
// The same Ajv build `conf` validates the file with (conf imports exactly this
// path), so a key judged valid here is judged valid there.
import { Ajv2020 } from 'ajv/dist/2020.js';
import {
  bottomRightOf,
  clampRectInsideWorkAreas,
  clampRectInsideWorkAreasAt,
  type Rect,
  type RectInset
} from '../core/geometry';
import { isCreditPrice, type CreditPrice, type PersistedSnapshot } from '../core/usage';
import type { ServiceSchedule } from '../core/poll-schedule';
import { KNOWN_ROWS } from '../core/buckets';
import { looksLikeAccelerator } from '../core/shortcuts';
import { withoutBom } from '../core/bom';
import { MAX_DISCOVERED } from '../providers/endpoint-discovery';
import {
  LANGUAGE_SETTINGS,
  SETTING_KEYS,
  THEME_NAMES,
  settingDefaults,
  type LanguageSetting,
  type SettingKey,
  type ThemeName
} from '../core/settings-spec';
import {
  DEFAULT_CARD_LAYOUT,
  isCardSize,
  isResetStyle,
  parseCardLayout,
  type CardLayout,
  type CardSize,
  type ResetStyle
} from '../core/card-layout';
import { isBarkPreset, type BarkPreset } from '../core/nudge';
import { SERVICE_NAMES, isServiceName, isSizeName, type ServiceName, type SizeName } from './ipc';
import { verbose, vlog, warn } from './log';

export { DEFAULT_CODEX_CREDIT_PRICE } from '../core/settings-spec';

export interface Point {
  x: number;
  y: number;
}

/**
 * The shape version of the settings file — `1` today, and the only value any
 * released Walder has written.
 *
 * It exists so that a future migration has something to read. `conf`'s own
 * `migrations` option is keyed on the *app* version, which is the wrong key:
 * the file's shape does not change with every release, and keying on 0.2.6 vs
 * 0.3.0 would mean deciding, at each bump, whether a migration that never
 * needed to run should run anyway.
 */
export const SCHEMA_VERSION = 1;

export interface WalderSettings {
  /** The shape of this file. See `SCHEMA_VERSION`. */
  schemaVersion: number;
  /** `displayKey` -> top-left window position on that display. */
  positions: Record<string, Point>;
  size: SizeName;
  /**
   * Which of the three hover-card layouts to draw — **independent of `size`**,
   * which is the dog. A 3x dog with a Small card is a perfectly reasonable
   * choice (the mascot big, the numbers terse), and tying the two would take
   * that away for the sake of one fewer setting.
   */
  cardSize: CardSize;
  /**
   * How the card writes a reset horizon: as a clock time once a countdown stops
   * being readable (the default), or always as a countdown.
   *
   * Separate from `cardSize` even though both are "how the card looks", because
   * they answer different questions — how *much* the card says, and whether one
   * of the things it says is any use. An owner on Small still wants a weekday.
   */
  resetStyle: ResetStyle;
  /**
   * How often Walder barks as a window climbs — this one does not reach the
   * renderer at all, unlike `resetStyle` and `cardSize`: its only consumer is
   * the `NudgeMachine` in main (see `main/behaviour.ts`), which is why it is
   * wired straight from `core/nudge.ts` rather than through `card-layout.ts`.
   */
  barkPreset: BarkPreset;
  /** Play the optional bundled bark on threshold nudges only. */
  barkSound: boolean;
  /**
   * Which service the owner actually lives in, so Walder reacts to that one
   * first: its rows sit at the top of the hover card, and when several
   * thresholds cross in the same poll its bark is the one that wins.
   *
   * Service only — not a per-bucket ranking. A "put the 5-hour window above
   * 7-day Opus" setting was the alternative, and it loses on both sides of the
   * trade: the rows are already ordered by how urgent they are within a
   * service, and a full ordering UI would be the first menu in Walder that
   * needs a dialog rather than a radio group.
   *
   * It deliberately does **not** touch the dog's face. `pctForFace` stays
   * hard-wired to Claude's 5-hour window: the face is the one thing on screen
   * at all times, and a setting that silently re-points it would mean an owner
   * cannot tell, from a worried dog alone, what he is worried about.
   */
  primaryService: ServiceName;
  /** Palette name; may name a palette the current sheet lacks (renderer falls back). */
  palette: string;
  launchAtLogin: boolean;
  pollIntervalSec: number;
  /** Preferred port for the Claude Code hook listener (`main/hook-server.ts`). */
  hookPort: number;
  /**
   * The port the listener actually bound, which may be `hookPort + 1` or `+ 2`
   * when the preferred one was taken. Written by the server at startup and read
   * by the hook installer, so the command in `~/.claude/settings.json` points at
   * a port that is really listening. `null` before the first successful bind.
   */
  hookPortActual: number | null;
  /**
   * Curl up in the tiny sleeping box while a fullscreen window is up — a film, a
   * presentation, a game. On by default: above full-screen video is the one
   * place a mascot is unambiguously in the way.
   */
  sleepInFullscreen: boolean;
  /**
   * Stay off screen entirely unless there is something to say — a bark, a `?`, a
   * `woof`, an empty allowance, a login that has expired, or a new version.
   *
   * Off by default: the whole point of a mascot is that he is there, and an
   * owner who has just installed one should see it. The mode is for the second
   * week.
   */
  hideWhenIdle: boolean;
  /**
   * When the dog cannot be seen — hidden by the mode above, or curled up behind
   * a fullscreen window — post his bark as a native notification too.
   *
   * Off by default, and that is not only taste: the first notification Walder
   * shows is also the macOS permission prompt, so an owner who has not ticked
   * this is never asked for a permission the app then has no use for. It is the
   * price of hiding him — a hidden mascot cannot tell you your allowance is
   * gone — and the owner who wants the dog gone *and* silent must not pay it.
   */
  notifyWhenHidden: boolean;
  /**
   * Draw the dog, but never move him: every animation pinned to its resting
   * frame and every one-shot an instant change of picture.
   *
   * Off by default, because the OS already answers this question for the owners
   * who have answered it — the renderer treats `prefers-reduced-motion: reduce`
   * as equivalent to this being on, so a Mac with Reduce Motion ticked gets a
   * still dog with nothing to find in a menu. The switch exists for the owner
   * who wants the rest of their animations and not this one: a mascot in the
   * corner of the eye is a different thing from a UI transition, and "I like
   * motion, just not next to what I am reading" is not a preference macOS has a
   * checkbox for.
   *
   * The renderer, not main, is what honours it: motion is drawn there, and the
   * only thing crossing the boundary is this flag on `ModePayload`.
   */
  stillMode: boolean;
  /** The Walder window's colours: `auto` follows the system. Read by that window only. */
  theme: ThemeName;
  /**
   * Walder's language: `system` or one of `LANGUAGES`. Read once, at launch, by
   * `language-boot.ts` (straight from the file, before `app` is ready); a change
   * applies after a restart.
   */
  language: LanguageSetting;
  /**
   * The global shortcut that toggles `hideWhenIdle`, as an Electron
   * accelerator. Platform-dependent default — see `defaultHideShortcut`.
   */
  hideShortcut: string;
  /**
   * Ask GitHub every six hours whether a newer Walder exists. On by default;
   * README's Privacy section documents it, and unticking it means no request is
   * ever made.
   */
  checkForUpdates: boolean;
  /**
   * The newest version Walder has already told the owner about, so the "0.1.3
   * is out" bubble appears once and not on every check for the rest of the
   * version's life. `null` before the first notice.
   */
  updateNotifiedVersion: string | null;
  /** Debug escape hatch: when true the window never becomes click-through. */
  forceInteractive: boolean;
  /**
   * Write the detailed diagnostics to the log file, not just the warnings
   * (Walder window ▸ Advanced ▸ Verbose log; `setVerbose` in `log.ts`).
   *
   * Persisted rather than session-only on purpose: the faults worth capturing —
   * a login that stops taking, a poll that quietly fails — are intermittent, so
   * the owner has to be able to tick this and leave it ticked until the next
   * occurrence, across restarts.
   */
  verboseLog: boolean;
  /**
   * What one Codex credit costs, so the "Codex credit limit" row can print an
   * amount instead of a bare credit count.
   *
   * A setting and not a constant because OpenAI publishes one list price (USD
   * 40 per 1,000 credits — the default below) and the owner is billed in EUR at
   * a rate nobody publishes. `null` turns the estimate off entirely and the row
   * falls back to the counts the provider actually stated, which is the right
   * answer for anyone who would rather see no number than a wrong one.
   */
  codexCreditPrice: CreditPrice | null;
  /**
   * Quota-ish request paths observed while a chatgpt.com login window was open
   * (`providers/endpoint-discovery.ts`). Path + query only, tried first by the
   * `chatgpt-web` provider. Never shown to the owner and never sent anywhere but
   * back to `chatgpt.com`.
   */
  chatgptDiscoveredEndpoints: string[];
  /** The same for claude.ai. Informational: the claude.ai route is already known. */
  claudeDiscoveredEndpoints: string[];
  /**
   * The last usage snapshot, trimmed by `trimSnapshot` — percentages, labels and
   * reset times only, never a provider's raw payload and never a credential. It
   * exists so the dog has a real face the moment he appears rather than a
   * confused one until the first poll returns.
   */
  lastSnapshot: PersistedSnapshot | null;
  /**
   * Where each service's backoff stood when the app last quit — two small
   * numbers per service (`failures`, `nextDueAt`) and no payload of any kind.
   *
   * Held only in memory, a penalty was cleared by quitting, so an owner who
   * restarted Walder because it looked stuck was re-arming the rate limit he was
   * waiting out. `restoreSchedules` validates it and ignores anything already
   * elapsed.
   */
  // A record by service name, not a full `ServiceMap`: the poller writes what
  // it has scheduled, and `restoreSchedules` reads it back as untrusted input.
  pollSchedules: Readonly<Record<string, ServiceSchedule>> | null;
  /**
   * What the behaviour coordinator must remember across a quit so it does not
   * repeat itself — the bark machine's per-window level bookkeeping and the
   * exhaustion edges (`core/behaviour.ts`'s `BehaviourMemory`). Percentages and
   * reset timestamps only, the same class of fact as `lastSnapshot`, and for
   * the same reason: `lastSnapshot` is re-fed at launch, so without this the
   * dog re-announces a threshold the owner acknowledged an hour ago.
   *
   * Typed `object | null` rather than the real shape, because the real shape
   * lives in `src/core` and the store must not import behaviour types to
   * describe a blob it never reads. `Behaviour`'s own validator is the check.
   */
  behaviourMemory: object | null;
  /**
   * **Dead since 0.2.7, and kept only so an old file still validates.**
   *
   * Until 0.2.6 this held the bucket *ids* the owner had unticked in tray ▸
   * **Show in overview**, one checkbox per row. The menu is now one checkbox
   * per service (`hiddenServices` below), so nothing reads or writes this key
   * any more — except `readHiddenServices`, once, to work out what an owner
   * who had hidden rows meant by it.
   *
   * Left in the schema rather than deleted because every 0.2.x file on disk
   * carries this key and `readHiddenServices` still migrates from it once.
   */
  hiddenBuckets: string[];
  /**
   * Service names the owner has unticked in tray ▸ **Show in overview**: off
   * the hover card entirely, heading and all, and silent — see
   * `visibleBuckets` and `Behaviour.setHiddenServices`.
   *
   * `null`, not `[]`, is the "never set" state, and the distinction is the
   * whole migration: `electron-store` seeds every default into the file at
   * construction, so an absent key and an owner who has hidden nothing are
   * otherwise the same read. See `readHiddenServices`.
   */
  hiddenServices: string[] | null;
  /** The hover card's own line order (`CardLayout`); `readCardLayout` is the real check. */
  cardLayout: CardLayout;
  /**
   * Which tools have already been *offered* their hook install at launch, so
   * the offer is made once per machine and a "Cancel" is respected forever.
   *
   * One flag per tool rather than a single boolean: Claude Code and Codex are
   * installed independently, and an owner who adds the second one a month later
   * should be offered its hooks then. Means "asked", at launch or from the
   * menu's Install or Update box. Written as the dialog opens (see
   * `recordHookOffer` in `index.ts`), so a crash while it is up cannot re-ask.
   *
   * Never a statement about whether the hooks are installed — that question is
   * answered by reading the tool's own settings file (`installedHookPort`), and
   * a flag here would go stale the moment the owner edited it.
   */
  hooksOffered: { claude: boolean; codex: boolean };
  /**
   * Has the three-beat first-run introduction been started on this machine?
   *
   * Written *before* the first intro bubble, the same crash-safety as
   * `hooksOffered` and for the same reason: a crash (or a quit) between the
   * bubble and the flag would re-introduce the app at every launch for the rest
   * of the install's life, and there is nothing in the introduction the owner
   * can dismiss permanently. Recording first costs at most one introduction
   * nobody saw.
   *
   * A plain boolean, not a per-beat record: the chain is one thing that either
   * happened or did not, and a half-finished introduction is not worth
   * resuming three launches later.
   */
  introduced: boolean;
  /**
   * The Walder version each tool's "Update … hooks" bubble was last said for
   * (`hooksOutdatedNotice`), so it is said once after the update that made the
   * hooks stale rather than at every launch. Written before the bubble, as
   * `updateNotifiedVersion` is. `null`: never said.
   */
  hooksOutdatedNotified: { claude: string | null; codex: string | null };
}

export type WalderStore = Store<WalderSettings>;

/**
 * The user settings' defaults come from one table (`core/settings-spec`) so the
 * store, the settings controller and the settings window cannot disagree
 * (audit S6). The rest is app state, defaulted here.
 */
const USER_DEFAULTS = settingDefaults(process.platform);

export const DEFAULTS: WalderSettings = {
  ...USER_DEFAULTS,
  schemaVersion: SCHEMA_VERSION,
  positions: {},
  hookPortActual: null,
  updateNotifiedVersion: null,
  chatgptDiscoveredEndpoints: [],
  claudeDiscoveredEndpoints: [],
  lastSnapshot: null,
  pollSchedules: null,
  behaviourMemory: null,
  hiddenBuckets: [],
  // `null`, not the spec's `[]`: "never set" is what triggers the one-time
  // migration from `hiddenBuckets` (see `readHiddenServices`).
  hiddenServices: null,
  hooksOffered: { claude: false, codex: false },
  introduced: false,
  hooksOutdatedNotified: { claude: null, codex: null }
};

/**
 * Inset from the work-area edge for the default resting position, and for the
 * "Reset position" escape hatch in the tray menu.
 */
export const EDGE_MARGIN = 16;

/**
 * The JSON schema `electron-store` validates the file against. Exported so a
 * test can assert the two deliberate choices in it — the `maxItems` cap on the
 * discovered-endpoint lists, and the permissive `lastSnapshot` type — without
 * opening a real store.
 */
export const SETTINGS_SCHEMA: Schema<WalderSettings> = {
  schemaVersion: { type: 'number', default: SCHEMA_VERSION },
  positions: {
    type: 'object',
    // Keys are display ids, so they cannot be enumerated up front.
    additionalProperties: {
      type: 'object',
      properties: { x: { type: 'number' }, y: { type: 'number' } },
      required: ['x', 'y']
    },
    default: {}
  },
  size: { type: 'string', default: DEFAULTS.size },
  /*
   * Deliberately just "a string" — no `enum`.
   *
   * The same trade `hideShortcut` makes below. Until `dropInvalidKeys` existed,
   * `clearInvalidConfig` wiped the *whole* settings file when any single value
   * failed the schema, so an `enum` here would have cost the owner his position
   * memory too; now it would cost only this key, and it still buys nothing. The
   * real validation is `readCardSize`, which falls back to Large and keeps
   * everything else.
   *
   * `size` uses the same arrangement: its runtime reader falls back to Medium
   * without sacrificing the rest of a hand-edited settings file.
   */
  cardSize: { type: 'string', default: DEFAULTS.cardSize },
  // Bare string, no enum, same trade — `readResetStyle` is the real validation.
  resetStyle: { type: 'string', default: DEFAULTS.resetStyle },
  // Same trade again — `readBarkPreset` is the real validation.
  barkPreset: { type: 'string', default: DEFAULTS.barkPreset },
  barkSound: { type: 'boolean', default: DEFAULTS.barkSound },
  // Bare string, no enum — the same trade `cardSize` makes directly above, and
  // for the same reason: a hand-typed `primaryService: "ollama"` must cost the
  // owner that one preference, not his whole settings file. `readPrimaryService`
  // is the real check.
  primaryService: { type: 'string', default: DEFAULTS.primaryService },
  palette: { type: 'string', minLength: 1, default: DEFAULTS.palette },
  launchAtLogin: { type: 'boolean', default: DEFAULTS.launchAtLogin },
  pollIntervalSec: { type: 'number', minimum: 30, maximum: 86_400, default: DEFAULTS.pollIntervalSec },
  hookPort: { type: 'number', minimum: 1024, maximum: 65_535, default: DEFAULTS.hookPort },
  hookPortActual: { type: ['number', 'null'], minimum: 1024, maximum: 65_535, default: null },
  sleepInFullscreen: { type: 'boolean', default: DEFAULTS.sleepInFullscreen },
  hideWhenIdle: { type: 'boolean', default: DEFAULTS.hideWhenIdle },
  notifyWhenHidden: { type: 'boolean', default: DEFAULTS.notifyWhenHidden },
  stillMode: { type: 'boolean', default: DEFAULTS.stillMode },
  // Bare string, no enum, same trade as `resetStyle` — `readTheme` is the real validation.
  theme: { type: 'string', default: DEFAULTS.theme },
  // Same trade again: `readLanguage` and the boot's `resolveLanguage` are the validation.
  language: { type: 'string', default: DEFAULTS.language },
  /*
   * Deliberately just "a string" — no `pattern`, no `minLength`, no `enum`.
   *
   * A value that fails the schema is dropped to its default by
   * `dropInvalidKeys`, so a pattern here would only duplicate, less helpfully,
   * the check that matters. The real validation is `readHideShortcut`,
   * which falls back to the platform default and keeps everything else — the
   * same trade `lastSnapshot` makes below, for the same reason.
   */
  hideShortcut: { type: 'string', default: DEFAULTS.hideShortcut },
  checkForUpdates: { type: 'boolean', default: DEFAULTS.checkForUpdates },
  /*
   * No `pattern` here either, and for the same reason: this is a version string
   * written by the app, but the file is user-writable and a mangled one must
   * cost at most one duplicate update notice. `shouldNotify` treats anything it
   * cannot parse as "not notified yet".
   */
  updateNotifiedVersion: { type: ['string', 'null'], default: null },
  forceInteractive: { type: 'boolean', default: DEFAULTS.forceInteractive },
  verboseLog: { type: 'boolean', default: DEFAULTS.verboseLog },
  // Bare object-or-null, the same trade `cardSize` and `lastSnapshot` make:
  // a mistyped *shape* of price costs only this key (`readCodexCreditPrice` is
  // the real check), and a non-object one is dropped by `dropInvalidKeys`.
  codexCreditPrice: { type: ['object', 'null'], default: DEFAULTS.codexCreditPrice },
  // Bare object, the same trade again: `readCardLayout` is the real check.
  cardLayout: { type: 'object', default: DEFAULTS.cardLayout },
  chatgptDiscoveredEndpoints: {
    type: 'array',
    items: { type: 'string', maxLength: 2_048 },
    maxItems: MAX_DISCOVERED,
    default: []
  },
  claudeDiscoveredEndpoints: {
    type: 'array',
    items: { type: 'string', maxLength: 2_048 },
    maxItems: MAX_DISCOVERED,
    default: []
  },
  /*
   * Deliberately permissive: a value that fails the schema is dropped whole by
   * `dropInvalidKeys`, so a snapshot shape that drifts by one field would cost
   * the entire snapshot. The real validation is `restoreSnapshot`, which drops
   * what it cannot read and keeps everything else.
   */
  lastSnapshot: { type: ['object', 'null'], default: null },
  // Permissive for the reason spelled out directly above: `restoreSchedules` is
  // the real check, and a mangled backoff must not cost the whole file.
  pollSchedules: { type: ['object', 'null'], default: null },
  /*
   * Permissive for exactly the reason `lastSnapshot` is, one line above: this
   * is a blob written by the app whose shape will drift as the coordinator
   * grows, and a value that fails the schema is dropped whole. `Behaviour`'s
   * own field-by-field validator drops what it cannot read and keeps the rest,
   * so a drifted memory costs one duplicate bark.
   */
  behaviourMemory: { type: ['object', 'null'], default: null },
  // Bucket ids, so `string` is the whole shape there is to state. No `maxItems`:
  // the list can only ever be as long as the rows the payloads report, and a
  // value that fails the schema is dropped whole — `readHiddenBuckets` drops
  // only the junk entries instead. Dead since 0.2.7; see the field.
  hiddenBuckets: { type: 'array', items: { type: 'string' }, default: [] },
  // `null` is the migration's "this file predates the key" — see the field and
  // `readHiddenServices`. Service *names* are validated by the reader rather
  // than by an `enum` here, for the same reason as every other permissive
  // entry in this schema: a stale name must cost one checkbox, not the file.
  hiddenServices: {
    type: ['array', 'null'],
    items: { type: 'string' },
    default: null
  },
  /*
   * Two optional booleans, and deliberately no `required`: a file written by
   * 0.2.4 (or by WP9 before the Codex half exists) carries neither key, and a
   * `required` would drop the flag that *is* there over the one that is missing,
   * whose worst failure is one dialog too many. The reader treats anything
   * that is not `true` as "not offered yet".
   */
  hooksOffered: {
    type: 'object',
    properties: { claude: { type: 'boolean' }, codex: { type: 'boolean' } },
    default: { claude: false, codex: false }
  },
  // A file written before 0.2.6 carries no key at all, which `default` answers
  // as "not yet introduced" — the right answer for an owner who has never seen
  // the chain, and one harmless run of it for everyone else.
  introduced: { type: 'boolean', default: false },
  // Like `hooksOffered`, no `required`: an older file has no key, and
  // an unreadable value only costs one bubble (`shouldNotify`).
  hooksOutdatedNotified: {
    type: 'object',
    properties: { claude: { type: ['string', 'null'] }, codex: { type: ['string', 'null'] } },
    default: { claude: null, codex: null }
  }
};

/**
 * One compiled check per top-level key, built once at module load. Only the
 * boolean answer is used, so none of conf's options (`allErrors`, `useDefaults`)
 * are needed here — conf's own validator still fills the defaults afterwards.
 */
const ajv = new Ajv2020();
const KEY_VALIDATORS = new Map(
  Object.entries(SETTINGS_SCHEMA).map(([key, entry]) => [key, ajv.compile(entry as object)])
);

/**
 * conf's `deserialize` hook: parse the file, then delete every top-level key
 * that fails *its own* schema entry, before conf validates the whole object.
 *
 * WHY. conf with `clearInvalidConfig: true` treats any schema violation as a
 * corrupt file and returns `{}`, after which the defaults are written back —
 * so one hand-typed `"codexCreditPrice": "abc"` cost an owner every position
 * and preference in the file (QA row 4.24, 0.2.8). `clearInvalidConfig: false`
 * is worse: conf then throws in the constructor and on every `get`. Dropping
 * the bad key here lets conf's `useDefaults` fill it in memory, and the next
 * `set` writes the default to disk beside everything that was kept.
 *
 * Invalid JSON still throws `SyntaxError` out of `JSON.parse`, and a root that
 * is not a plain object is returned untouched to fail conf's own validation —
 * both still reset the file, which is right: there is nothing to keep.
 *
 * Logs the key *name* only, never the value — the file holds the owner's data.
 *
 * **Once per key per run, though the drop happens on every read.** conf
 * re-reads and re-deserialises the file on every `get`, not once at open, so a
 * line logged here unconditionally was logged once per read: 76 copies of
 * `ignoring an invalid codexCreditPrice` in the first 0.2 s of a 0.2.8 launch,
 * burying everything else in the file. The drop itself must still run every
 * time — the bad value is still on disk until the next `set` — so only the line
 * is deduplicated. A key counts as reported only once a line was actually
 * written: the first reads happen before `verboseLog` has been read and applied,
 * and marking a key during them would mean the owner who ticked the checkbox to
 * find out what was wrong never sees the one line that says.
 */
const reportedInvalidKeys = new Set<string>();

function dropInvalidKeys(text: string): WalderSettings {
  // A leading BOM (2026-11-13): conf reads the file as utf8, which keeps U+FEFF,
  // and JSON.parse rejects it — so a file re-saved by a BOM-writing Windows tool
  // (PowerShell 5.1 `-Encoding UTF8`) would reset every setting. Strip it here.
  const data: unknown = JSON.parse(withoutBom(text));
  if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
    const record = data as Record<string, unknown>;
    for (const [key, isValid] of KEY_VALIDATORS) {
      if (key in record && !isValid(record[key])) {
        if (verbose() && !reportedInvalidKeys.has(key)) {
          reportedInvalidKeys.add(key);
          vlog('settings: ignoring an invalid', key);
        }
        delete record[key];
      }
    }
  }
  return data as WalderSettings;
}

/**
 * Open the settings file. Must be called after `app.whenReady()` — before that,
 * `app.getPath('userData')` is not settled.
 *
 * `cwd` is for the tests and nothing else: the app never passes one, so the file
 * lands in `userData` as it always has, while a test can point the *real* schema
 * and `clearInvalidConfig` at a temp directory rather than at the owner's
 * settings. Without it the only way to exercise either is to mock `Store` away,
 * which is to say not to exercise them at all.
 */
export function createStore(cwd?: string): WalderStore {
  const store = new Store<WalderSettings>({
    name: 'walder',
    schema: SETTINGS_SCHEMA,
    // Cast, not a change of shape: electron-store 12 types `defaults` with a
    // dot-path index for every record key (`positions.<display>`), which a plain
    // `Record<string, Point>` cannot carry. The value is the same object it was.
    defaults: DEFAULTS as Options<WalderSettings>['defaults'],
    ...(cwd ? { cwd } : {}),
    // A hand-edited value that fails the schema costs only its own key — see
    // `dropInvalidKeys`.
    deserialize: dropInvalidKeys,
    // A file that is not JSON at all resets to defaults instead of throwing on
    // launch. Losing a remembered position beats a mascot that cannot start.
    clearInvalidConfig: true
  });
  vlog('store path:', store.path);
  // Audit P6 (2026-11-17): nothing reads `claudeDiscoveredEndpoints` any more,
  // and what earlier versions wrote there can include the organisation id from
  // a claude.ai path. Emptied once; the key stays in the schema so an older
  // file still loads.
  const stale = store.get('claudeDiscoveredEndpoints');
  if (Array.isArray(stale) && stale.length > 0) {
    try {
      store.set('claudeDiscoveredEndpoints', []);
    } catch (error) {
      warn('could not clear claudeDiscoveredEndpoints:', error);
    }
  }
  rememberUnsaved(store);
  return store;
}

/**
 * A user setting whose write failed (a full disk, a read-only or locked file) is
 * kept in memory for the rest of the run, and `get` answers with it. The setting's
 * effect has already run, and the window says "Applied, but not saved". Every
 * reader then agrees with the dog: the settings window, the tray, the poller and
 * the panel all read the store, and before this they showed the old value from
 * disk. A later successful write of that key ends it.
 *
 * Never written to disk: conf builds each write from its own read of the file,
 * not from `get`, so saving another key leaves the old value in the file. Only a
 * failed write counts, meaning an error with an fs `code`. A value the schema
 * refuses is not remembered.
 */
function rememberUnsaved(store: WalderStore): void {
  const unsaved = new Map<string, unknown>();
  const get = store.get.bind(store) as (key: string, ...rest: unknown[]) => unknown;
  const set = store.set.bind(store) as (key: unknown, value?: unknown) => void;
  store.get = ((key: string, ...rest: unknown[]) =>
    unsaved.has(key) ? structuredClone(unsaved.get(key)) : get(key, ...rest)) as typeof store.get;
  store.set = ((key: unknown, value?: unknown) => {
    try {
      set(key, value);
    } catch (error) {
      const failedWrite = typeof (error as NodeJS.ErrnoException | null)?.code === 'string';
      if (failedWrite && typeof key === 'string' && SETTING_KEYS.includes(key as SettingKey)) {
        unsaved.set(key, structuredClone(value));
      }
      throw error;
    }
    if (typeof key === 'string') unsaved.delete(key);
  }) as typeof store.set;
}

/**
 * Identity of a display for position memory. The size is part of the key on
 * purpose: the same monitor at a different resolution is a different canvas, and
 * a remembered corner would land in the wrong place (or off-screen).
 */
export function displayKey(display: Display): string {
  return `${display.id}:${display.bounds.width}x${display.bounds.height}`;
}

function workAreas(): Rect[] {
  return screen.getAllDisplays().map((d) => d.workArea);
}

/** Read `size`, tolerating a value the schema somehow let through. */
export function readSize(store: WalderStore): SizeName {
  const raw = store.get('size');
  return isSizeName(raw) ? raw : DEFAULTS.size;
}

/**
 * Read `cardSize`. This is where the validation actually happens — the schema
 * entry lets any string through on purpose (see the comment on it).
 */
export function readCardSize(store: WalderStore): CardSize {
  const raw = store.get('cardSize');
  return isCardSize(raw) ? raw : DEFAULTS.cardSize;
}

/** Read `resetStyle`. As with `cardSize`, this is the real validation. */
export function readResetStyle(store: WalderStore): ResetStyle {
  const raw = store.get('resetStyle');
  return isResetStyle(raw) ? raw : DEFAULTS.resetStyle;
}

/** Read `language`. As with `theme`, this is the real validation. */
export function readLanguage(store: WalderStore): LanguageSetting {
  const raw = store.get('language');
  return (LANGUAGE_SETTINGS as readonly unknown[]).includes(raw) ? (raw as LanguageSetting) : DEFAULTS.language;
}

/** Read `theme`. As with `cardSize`, this is the real validation. */
export function readTheme(store: WalderStore): ThemeName {
  const raw = store.get('theme');
  return (THEME_NAMES as readonly unknown[]).includes(raw) ? (raw as ThemeName) : DEFAULTS.theme;
}

/** Read `barkPreset`. As with `cardSize`, this is the real validation. */
export function readBarkPreset(store: WalderStore): BarkPreset {
  const raw = store.get('barkPreset');
  return isBarkPreset(raw) ? raw : DEFAULTS.barkPreset;
}

/** Sound is a simple opt-in: only literal true enables it. */
export function readBarkSound(store: WalderStore): boolean {
  return store.get('barkSound') === true;
}

/**
 * Read `primaryService`. As with `cardSize`, the schema lets any string through
 * on purpose (see the comment on it) and this is where the value is actually
 * judged; anything unusable falls back to Claude, which is both the default and
 * the service the dog's face already tracks.
 */
export function readPrimaryService(store: WalderStore): ServiceName {
  const raw = store.get('primaryService');
  return isServiceName(raw) ? raw : DEFAULTS.primaryService;
}

/**
 * Read `codexCreditPrice`. As with `cardSize`, the schema lets the shape
 * through and `isCreditPrice` is where it is actually checked.
 *
 * An explicit `null` is a *choice* — "do not estimate" — and is returned as is.
 * Anything else unusable falls back to the list price, because a file that has
 * been mangled is not the owner saying he wants the estimate off.
 */
export function readCodexCreditPrice(store: WalderStore): CreditPrice | null {
  const raw = store.get('codexCreditPrice');
  if (raw === null) return null;
  if (!isCreditPrice(raw)) return DEFAULTS.codexCreditPrice;
  return { amount: raw.amount, currency: raw.currency.toUpperCase() };
}

/** Read `cardLayout`: a layout `parseCardLayout` refuses is the classic card. */
export function readCardLayout(store: WalderStore): CardLayout {
  return parseCardLayout(store.get('cardLayout')) ?? DEFAULT_CARD_LAYOUT;
}

/**
 * Read `hiddenBuckets`, tolerating junk the same way the other readers do: a
 * non-array is no hidden rows at all, and a non-string entry is dropped rather
 * than failing the read. An id Walder no longer reports is kept — the owner
 * unticked it, and a provider that stops answering for one poll must not
 * silently re-tick it.
 */
export function readHiddenBuckets(store: WalderStore): string[] {
  const raw = store.get('hiddenBuckets');
  if (!Array.isArray(raw)) return [];
  return raw.filter((id): id is string => typeof id === 'string' && id.length > 0);
}

/**
 * What an owner's 0.2.6 row ticks meant, read as services.
 *
 * A service counts as hidden only when **every** row Walder can name for it
 * (`KNOWN_ROWS`) was unticked. That is the one reading that cannot surprise
 * anybody: it is exactly the state that already produced an empty section, and
 * it is what the owner's own file holds — all three Cursor rows and all three
 * Copilot rows, unticked one after another in the same minute (2026-09-20).
 * A *partly* hidden service is dropped rather than guessed at in either
 * direction: hiding it would take away rows he asked to keep, and there is no
 * per-row setting left to preserve it in.
 *
 * Pure and exported so it is tested without a store.
 */
export function servicesFullyHidden(hiddenBucketIds: readonly string[]): ServiceName[] {
  const hidden = new Set(hiddenBucketIds);
  return SERVICE_NAMES.filter((service) => {
    const rows = KNOWN_ROWS.filter((row) => row.service === service);
    return rows.length > 0 && rows.every((row) => hidden.has(row.id));
  });
}

/**
 * Read `hiddenServices`, migrating a pre-0.2.7 file on the way.
 *
 * `null` is "this file has never had the key" (see the field): the answer then
 * comes from the old per-row list, so an owner who had hidden every Cursor and
 * Copilot row on Saturday still has them hidden on Sunday instead of finding
 * four sections back on his card. Nothing is written back — the first tick the
 * owner makes writes the new key, and until then re-deriving the same answer
 * from the same file costs one array scan per publish.
 *
 * Anything that is not a service name is dropped rather than failing the read,
 * the same tolerance every other reader in this file has: the settings file is
 * hand-editable, and a name from a Walder that knew a fifth service must cost
 * one checkbox and not the whole file.
 */
export function readHiddenServices(store: WalderStore): ServiceName[] {
  const raw = store.get('hiddenServices');
  if (raw === null || raw === undefined) {
    // Migrate once and write it down: the new key gets its answer, the old
    // per-row list is emptied so the file does not carry a dead array for
    // ever (the key itself stays in the schema — see the field). A write
    // failure is not worth more than a log line: the derived answer is right
    // either way.
    const migrated = servicesFullyHidden(readHiddenBuckets(store));
    try {
      store.set('hiddenServices', [...migrated]);
      store.set('hiddenBuckets', []);
    } catch (error) {
      warn('could not write the hidden-services migration:', error);
    }
    return migrated;
  }
  if (!Array.isArray(raw)) return [];
  return raw.filter((name): name is ServiceName => isServiceName(name));
}

/** The last unusable `hideShortcut` value logged; a symbol until one is. */
let loggedUnusableShortcut: unknown = Symbol('none');

/**
 * Read `hideShortcut`, falling back to the platform default for anything that
 * could not be registered.
 *
 * The validation is *here* rather than in the JSON schema on purpose — see the
 * comment on the schema entry. The cost of a bad value is one shortcut reverting
 * to its default; the cost of putting the same rule in the schema would be the
 * whole settings file being wiped.
 */
export function readHideShortcut(store: WalderStore): string {
  const raw = store.get('hideShortcut');
  if (looksLikeAccelerator(raw, process.platform)) return (raw as string).trim();
  // Read on every menu build and settings load: say it once per saved value.
  if (!Object.is(raw, loggedUnusableShortcut)) {
    loggedUnusableShortcut = raw;
    vlog('hideShortcut is not usable; falling back to', DEFAULTS.hideShortcut);
  }
  return DEFAULTS.hideShortcut;
}

/**
 * A window's inset to the rect that must stay on screen: fixed, or — as the
 * overlay passes it — a function of where the window ends up, because the
 * dog's drawn ink depends on the scale factor of the display he lands on
 * (`drawnInkInset`).
 */
export type InsetOrAt = RectInset | ((at: Rect) => RectInset);

/** The one clamp (`core/geometry`), for either kind of inset. */
function clampInside(
  rect: Rect,
  areas: readonly Rect[],
  inset?: InsetOrAt
): { x: number; y: number } {
  return typeof inset === 'function'
    ? clampRectInsideWorkAreasAt(rect, areas, inset)
    : clampRectInsideWorkAreas(rect, areas, inset);
}

/**
 * Where to put the window on launch.
 *
 * Prefers a saved position on a display that still exists and still has the same
 * resolution, checking the primary display first so a docked laptop does not put
 * the dog on the external monitor just because it enumerates first. Anything else
 * (first run, unplugged monitor, changed resolution) falls back to the
 * bottom-right of the primary display's work area.
 *
 * **The chosen point is clamped either way, strictly** (owner, 2026-11-16: he
 * is never outside the screen): all of his ink — the rect less `inset` — on
 * the work areas, across a seam between two of them if that is where he was
 * left. A saved position can predate a work-area change (a taskbar shown, the
 * Dock resized, a menu bar), a rearrangement of the displays, or this rule
 * itself: a file written by 0.2.8 or earlier may hold a dog parked half off an
 * edge, and he comes back wholly on screen at the nearest spot. Until
 * 2026-11-16 this was the lenient rule — 24 px of him reachable was enough.
 * The home corner goes through the same clamp, which leaves it alone unless
 * the window is larger than the primary work area. What is returned is not
 * written back here; the first drop, size or box change saves it, as before.
 *
 * `inset` may be a function of the rect being restored (`InsetOrAt`): which
 * display he lands on is only known once the saved point has been read and
 * clamped.
 */
export function resolveStartPosition(
  store: WalderStore,
  width: number,
  height: number,
  inset?: InsetOrAt
): { x: number; y: number } {
  const positions = store.get('positions');
  const areas = workAreas();

  const primary = screen.getPrimaryDisplay();
  const ordered = [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)];

  for (const display of ordered) {
    const key = displayKey(display);
    const saved = positions[key];
    if (saved === undefined) continue;
    if (!Number.isFinite(saved.x) || !Number.isFinite(saved.y)) continue;
    const clamped = clampInside({ x: saved.x, y: saved.y, width, height }, areas, inset);
    vlog('start position from saved display key', key, clamped);
    return clamped;
  }

  // Windows hands the same panel a new display id after a restart (Windows QA
  // 2026-12-15: five ids for one laptop screen), so the exact key misses. Fall
  // back to a spot saved under the same size whose window centre lies on this
  // display, the newest such key first (`savePosition` appends new keys).
  const entries = Object.entries(positions);
  for (const display of ordered) {
    const { bounds } = display;
    const suffix = `:${bounds.width}x${bounds.height}`;
    for (let i = entries.length - 1; i >= 0; i--) {
      const [key, saved] = entries[i] as [string, { x: number; y: number }];
      if (!key.endsWith(suffix) || !Number.isFinite(saved.x) || !Number.isFinite(saved.y)) continue;
      const cx = saved.x + width / 2;
      const cy = saved.y + height / 2;
      if (cx < bounds.x || cx >= bounds.x + bounds.width || cy < bounds.y || cy >= bounds.y + bounds.height) continue;
      const clamped = clampInside({ x: saved.x, y: saved.y, width, height }, areas, inset);
      vlog('start position from a saved key of the same size', key, 'for', displayKey(display), clamped);
      return clamped;
    }
  }

  const spot = clampInside({ ...defaultPosition(width, height), width, height }, areas, inset);
  vlog('start position default (bottom-right of primary)', spot);
  return spot;
}

/**
 * The dog's home corner: bottom-right of the *primary* display's work area,
 * inset by `EDGE_MARGIN`. Both the first-run position and the tray's "Reset
 * position" use this, so the escape hatch lands exactly where a fresh install
 * would — the one place the owner can always find it.
 */
export function defaultPosition(width: number, height: number): { x: number; y: number } {
  return bottomRightOf(screen.getPrimaryDisplay().workArea, width, height, EDGE_MARGIN);
}

/**
 * Remember where the window is now, under the display it currently sits on.
 * Called on drag end and after a size change.
 *
 * `bounds` must be the *standing, bubble-free* window's rect, because that is
 * how `resolveStartPosition` reads the point back. The overlay translates its
 * current box to that with `restingRect` before calling this; storing a
 * sleeping or lying window's top-left verbatim relaunched the dog lower.
 */
export function savePosition(store: WalderStore, bounds: Rect): void {
  const centre = {
    x: Math.round(bounds.x + bounds.width / 2),
    y: Math.round(bounds.y + bounds.height / 2)
  };
  const display = screen.getDisplayNearestPoint(centre);
  const positions = { ...store.get('positions') };
  // Re-append the key, so the newest save is last: resolveStartPosition's
  // same-size fallback takes the last matching key.
  delete positions[displayKey(display)];
  positions[displayKey(display)] = { x: Math.round(bounds.x), y: Math.round(bounds.y) };
  store.set('positions', positions);
  vlog('saved position', displayKey(display), positions[displayKey(display)]);
}

/*
 * Note: positions for displays that are not currently attached are deliberately
 * *kept*. Pruning them would mean a laptop that is undocked once forgets where
 * the dog sat on the desk monitor. Each entry is a few bytes, and there are only
 * ever as many as the machine has seen display configurations.
 */

/**
 * Clamp a rect against the live work areas: the nearest position at which its
 * ink — the rect less `inset` — is wholly inside the screen, on one display or
 * across a seam between two (`clampRectInsideWorkAreas` has the rule and its
 * fallbacks). Thin wrapper so callers skip `screen`; the work areas are read
 * once per call. The overlay passes a function of the landing spot
 * (`InsetOrAt`), so the guard measures the sprite as it is drawn there and not
 * the transparent padding around it.
 *
 * The only clamp there is since 2026-11-16. Its lenient sibling
 * `clampToDisplays`, which a drag and the launch used and which let him hang
 * off an edge with 24 px showing, went with the owner's rule that he is never
 * outside the screen.
 */
export function clampInsideDisplays(rect: Rect, inset?: InsetOrAt): { x: number; y: number } {
  return clampInside(rect, workAreas(), inset);
}

/**
 * The one login-item mechanism Walder uses, named rather than left to a default.
 *
 * On macOS 13+ Electron maps this to `SMAppService.mainApp` — the entry System
 * Settings ▸ General ▸ Login Items ▸ "Open at Login" shows, and the one
 * `System Events` lists. On macOS 12 Electron ignores `type` and uses the legacy
 * LSSharedFileList list for both the write and the read, so the two never point
 * at different lists on the same OS. Every Walder release (0.1 through 0.2.8)
 * made exactly this call with `type` omitted, which is the same thing: there is
 * no older mechanism whose entry a newer build would need to sweep up. The other
 * types (`agentService`, `loginItemService`, `daemonService`) need a helper
 * bundle and a `serviceName` Walder has never shipped. Windows ignores `type`.
 */
const LOGIN_ITEM = { type: 'mainAppService' } as const;

/**
 * Whether the OS holds a login item for *this* build — not whether it will open.
 *
 * `openAtLogin` is only `status === 'enabled'`. A registration waiting for the
 * user's approval in System Settings (`requires-approval`) is still an entry,
 * and an untick that read `openAtLogin` would see "already off", skip the
 * unregister, and leave it behind. Windows (and the test mocks) report no
 * `status`, so `openAtLogin` is the whole answer there.
 */
function loginItemRegistered(): boolean {
  const settings = app.getLoginItemSettings(LOGIN_ITEM);
  if (settings.status === undefined) return settings.openAtLogin;
  return settings.status === 'enabled' || settings.status === 'requires-approval';
}

/**
 * Write the user's launch-at-login choice to the OS — from the tray toggle only,
 * only from a packaged app, and only when it differs from what the OS holds.
 *
 * `app.isPackaged` gates the write because the login-item API cannot work from
 * an unsigned, unpackaged build (which is exactly `npm run dev`): macOS refuses
 * it and Electron logs the refusal as a native ERROR line, so a dev run would
 * print an alarming error for a setting that was never going to take effect.
 * Comparing first keeps a redundant unregister from logging the same kind of
 * error, and keeps a redundant register from re-posting macOS's "Login Item
 * Added" notification.
 */
export function applyLaunchAtLogin(openAtLogin: boolean): void {
  if (!app.isPackaged) {
    vlog('login item skipped (not a packaged app):', openAtLogin);
    return;
  }
  if (loginItemRegistered() === openAtLogin) return;
  app.setLoginItemSettings({ ...LOGIN_ITEM, openAtLogin });
  vlog('login item ->', openAtLogin);
}

/**
 * At startup, let the stored preference follow the OS — never the other way.
 *
 * WHY STARTUP NO LONGER WRITES. Through 0.2.8 startup called
 * `applyLaunchAtLogin(stored)`, re-registering whenever the OS said "off" while
 * the store said "on". On an AD-HOC signed build that is the first launch of
 * every new build: macOS's Background Task Management keys a login item to the
 * app's code signature, an ad-hoc signature is a hash of that exact build, so
 * 0.2.8 cannot see the item 0.2.7 registered and reports it absent. Startup then
 * registered a second entry for the same /Applications/Walder.app and macOS
 * posted "Login Item Added" (QA 0.2.8, 2026-10-02: two entries in Login Items,
 * the notification on an ordinary launch). It also overrode the user removing
 * the item in System Settings, which macOS treats as the user's word. Only the
 * tray toggle writes now; here the store is brought into line so walder.json
 * says what the OS says.
 */
export function syncLaunchAtLoginFromOS(store: WalderStore): void {
  if (!app.isPackaged) return;
  const registered = loginItemRegistered();
  if (store.get('launchAtLogin') === registered) return;
  store.set('launchAtLogin', registered);
  vlog('login item: stored preference follows the OS ->', registered);
}

/**
 * What the OS actually reports, for the tray checkbox.
 *
 * Packaged, the OS is the truth: the user can remove the login item in System
 * Settings, and a checkbox reading the store would then lie. Unpackaged there is
 * no login item to read, so the stored preference is all there is — and the menu
 * shows that item disabled, because ticking it could not do anything.
 */
export function launchAtLoginState(store: WalderStore): { on: boolean; editable: boolean } {
  if (!app.isPackaged) return { on: store.get('launchAtLogin') === true, editable: false };
  // `loginItemRegistered`, not `openAtLogin` (2026-11-13): a `requires-approval`
  // entry read as unticked, and ticking it then wrote nothing because
  // `applyLaunchAtLogin` compares against the same helper — so it could never
  // be unticked from the menu.
  return { on: loginItemRegistered(), editable: true };
}
