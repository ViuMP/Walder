/**
 * The behaviour coordinator: everything that decides what Walder is doing.
 *
 * Four independent things want the dog's attention — usage thresholds, Claude
 * Code hook events, the owner's clicks, and a fullscreen video — and they must
 * not fight. This class arbitrates between them and emits a flat list of
 * `SceneEvent`s describing the *result*: which face, which bubble, which
 * animation, which sprite box. `main/behaviour.ts` is the only thing that turns
 * those into IPC and window calls.
 *
 * Pure: no timers, no electron, no I/O. Every method takes `now` (ms epoch), so
 * the whole thing is driven deterministically in tests — and `nextDeadlineAt`
 * tells the caller when to come back rather than expecting a heartbeat.
 *
 * **Why the `NudgeMachine` is reused rather than absorbed.** All the hard usage
 * bookkeeping — one bark per threshold per window, window-rollover detection,
 * simultaneous crossings, the 12 s auto-dismiss — lives there and stays there.
 * What this class adds is arbitration with events the machine deliberately knows
 * nothing about (see the note at the end of `nudge.ts`).
 *
 * **Fullscreen is owned here, not by the machine.** The machine used to carry
 * its own `setFullscreen`, but a sleep/wake decision that can only see barks
 * would put Walder to sleep on top of a live perk bubble; it was never called
 * and was removed (2026-11 audit, C4). This class derives `asleep` from
 * "fullscreen and nothing on screen".
 *
 * **Animation names, not animation indices.** Every `play` event names an
 * animation (`bark`, `pet`, `perk`, `tilt`, `wake`, `sleep`). The real art is
 * still being drawn, so the renderer falls back to `idle` — or `sleep` in the
 * sleep box — for any name the loaded sheet does not have. Nothing here needs to
 * know which frames exist.
 *
 * ## Presence: the hide-when-idle mode
 *
 * With `hideWhenIdle` on, Walder is not on screen at all unless he has something
 * to say. That is one more thing the four sources could contradict each other
 * about, so it is decided *here* rather than by an observer watching the events
 * go past: every trigger for "he should appear" is a fact this class already
 * holds, and an observer would have to re-derive them from the outside and get
 * them subtly wrong.
 *
 * Three states, and every input moves between them:
 *
 *  - **VISIBLE-BUSY** — on screen with a bubble up, or with one queued behind a
 *    bark. No countdown runs.
 *  - **LINGERING** — on screen with nothing to say, counting down `LINGER_MS`.
 *    The linger exists because a bubble that vanishes *and takes the dog with it
 *    in the same instant* reads as a glitch; eight seconds is long enough to
 *    look at him, pet him, or read the number again.
 *  - **HIDDEN** — the window is hidden. Nothing is drawn, the renderer's own
 *    animation timer is stopped, and no hover card can appear.
 *
 * Transitions: VISIBLE-BUSY → LINGERING when the last bubble clears;
 * LINGERING → HIDDEN at the deadline; LINGERING + a pet → the deadline restarts;
 * HIDDEN → VISIBLE-BUSY on a bark, a hook, an update notice, or the face turning
 * to *out* or *confused* (`askForAttention`). Turning the mode off always shows
 * him, and turning it on with nothing to say hides him immediately — a keypress
 * must act now, not in eight seconds.
 *
 * `visible` events are the only thing that says so, and `main/behaviour.ts`
 * turns them into a window call *and* forwards them to the renderer.
 *
 * **A dog who is on screen in this mode is a dog who is standing.** The sleeping
 * box is the resting state of a dog nobody can see: he curls up *as he leaves*
 * (the `visible:false` and the `mode:sleep` come out of the same batch), and a
 * film that starts while he is lingering does not curl him up under the owner's
 * eyes. Without that rule the expression path was visibly wrong — see
 * `askForAttention`.
 *
 * **`visible:true` is emitted last in the batch, not at the moment it is
 * decided.** The window grows for a bubble and resizes for a box, and both are
 * main-process work that must be finished before the window is put on screen —
 * otherwise the owner sees one frame of a narrow, bubble-less dog. So `attention`
 * only records `pendingShow`, and `settle` flushes it as the final event of every
 * public method's batch.
 */
import { expressionFor, type Expression } from './expression';
import { BARK_LEVELS, NudgeMachine, type BarkPreset, type NudgeEvent, type NudgeMemory } from './nudge';
import {
  SLEEP_TEXT,
  barkLabel,
  hookDoneText,
  hookWaitingText,
  nudgeText,
  updateText,
  type BubbleKind,
  type HookSource
} from './bubble';
import { CODEX_SPEND_LIMIT_KEY, type Bucket,
  WEEKLY_POOL_BUCKET_IDS
} from './buckets';
import { UP_TO_DATE_TEXT } from './update-check';
import { pctForFace, type UsageSnapshot } from './usage';
import type { BoxName } from './expression';

/**
 * Where the dog is left when a `play` finishes.
 *
 * `idle` and `sleep` both mean "release to the normal per-box, per-expression
 * loop" — which one is named says what the coordinator expects the box to be, so
 * a mismatch is visible in a test. `hold` parks on the animation's last frame,
 * which is what a head-tilt that must stay tilted needs.
 */
export type PlayThen = 'idle' | 'hold' | 'sleep';

export type SceneEvent =
  | { readonly type: 'expression'; readonly expression: Expression }
  | {
      readonly type: 'bubble';
      readonly text: string;
      readonly kind: BubbleKind;
      /** `null` = stays until dismissed. `0` accompanies a `none` (a clear). */
      readonly ttlMs: number | null;
      /**
       * Sent by `resync` for a bubble that was already up: the renderer must
       * draw it again and must not treat it as news — the bark sound plays for
       * a threshold once, not once per renderer reload.
       */
      readonly replay?: true;
    }
  | { readonly type: 'play'; readonly animation: string; readonly then: PlayThen }
  | { readonly type: 'mode'; readonly box: BoxName }
  /**
   * Is the dog on screen at all? Only ever emitted on a *change*, so a
   * consumer can treat each one as an edge.
   *
   * Both halves matter to the consumer: main hides or shows the window, and the
   * renderer stops its own animation timer (the window keeps ticking at full
   * cadence while hidden — `backgroundThrottling: false` — so nothing else
   * would).
   */
  | { readonly type: 'visible'; readonly shown: boolean };

/**
 * What the Claude Code hook server reports.
 *
 * `resume` is 0.2.7's, and it is the only one of the four that never puts
 * anything on screen. It is `PostToolUse` — a tool the owner approved has just
 * finished running — and its whole job is to *retract*: whatever the source
 * was about to say, or is already saying, about somebody being blocked is
 * false the moment a command runs. See `onHook`.
 */
export type HookKind = 'done' | 'waiting' | 'prompt' | 'resume';

/*
 * ---------------------------------------------------------------------------
 * There are deliberately no `NUDGE_TTL_MS`, `PERK_TTL_MS` or `UPDATE_TTL_MS`
 * constants any more.
 *
 * Every bubble Walder puts up is now `ttlMs: null` — it stays until the owner
 * clicks him. His report (2026-09-11) was that he had never seen the 80 % bark:
 * polls are three minutes apart and the bubble was up for twelve seconds of one
 * of them, so receiving it meant happening to look at the corner of the screen
 * at the right second. That is not a warning, and the same argument retired the
 * five-second perk and the twelve-second update notice with it — a thing worth
 * interrupting him for is worth waiting for him.
 *
 * Two consequences, both accepted by the owner rather than worked around:
 *  - With the hide-when-idle mode on, an unclicked bubble keeps him on screen
 *    indefinitely. A bubble is exactly what `settlePresence` treats as
 *    "something to say", so he will not leave until it is dismissed.
 *  - The bark queue no longer drains on its own. `NudgeMachine.onUsage`'s
 *    supersede rule bounds it instead: a window's later crossing replaces its
 *    own older bark, so the queue can only hold one entry per window.
 *
 * `SLEEP_PET_TTL_MS` survives, and it is not an exception so much as a
 * consequence: the `…zzz` IS the acknowledgement of a click, and clicking a
 * sleeping dog refreshes it rather than clearing it, so "dismissed by a click"
 * is unreachable for that one bubble by construction.
 *
 * **`WAITING_STALE_MS` is the first real exception, added in 0.2.6, and it is an
 * exception to the *argument* and not just to the rule.** The rule above rests
 * on "a thing worth interrupting him for is worth waiting for him" — which
 * assumes the thing is still true while it waits. A `?` is not a message, it is
 * a claim about the state of the world right now: a tool is blocked on the
 * owner. Close the terminal with the prompt unanswered and that claim is simply
 * false, and nothing on the hook path can ever say so — the process that would
 * have sent the `UserPromptSubmit` is gone. A bubble that is *wrong* is not
 * being patient, it is lying, so this one gets a clock.
 *
 * **A window's reset is the second, and the same argument (2026-11-14, audit
 * X4, the owner's decision).** `91% used` about a window that has since rolled
 * over is as false as that `?`, so the bark is retired when its window resets —
 * by the poll that reports the new window, not by a clock, and never for a
 * mere lower reading. With the hide-when-idle mode on he then lingers and
 * leaves, as after a pet. See the reset branch in `NudgeMachine.onUsage`.
 * ---------------------------------------------------------------------------
 */

/**
 * How long the `…zzz` a pet earns from a sleeping dog stays up. Short: it is an
 * acknowledgement, not a message.
 */
export const SLEEP_PET_TTL_MS = 1_500;

/**
 * How long Walder stays on screen after the last thing he had to say, in the
 * hide-when-idle mode.
 *
 * Eight seconds, from the owner's own request. The alternative — vanishing in
 * the same instant the bubble clears — was rejected on sight: it reads as the
 * app crashing rather than as the dog leaving, and it gives no chance to pet him
 * (which restarts this countdown) or to read the number one more time.
 */
export const LINGER_MS = 8_000;

/**
 * How long a `waiting` head-tilt stands before Walder gives up on it.
 *
 * Thirty minutes, and the only bubble in the app with a time limit that is not
 * an acknowledgement of a click. A `?` is a promise: *a tool is blocked on you,
 * right now*. The promise is kept by the tool itself, which sends a `prompt`
 * the moment the owner types — but a terminal closed with the question
 * unanswered sends nothing ever, and the hook path has no way to know it: the
 * process that owed us the `prompt` is the process that died. Without this the
 * dog sits tilted at a `?` about a session that no longer exists, indefinitely,
 * and the one thing a status indicator may never do is state a status that is
 * false.
 *
 * Thirty minutes rather than a tighter number because the failure it guards
 * against is cosmetic and the failure it could *cause* is not: a `?` retired
 * while the owner is at lunch is a permission request he never hears about. A
 * real wait outliving half an hour is rare; a lunch break is not.
 *
 * ponytail: liveness is not consulted — this is a clock, not a fact about the
 * session. The upgrade is a dead-pid `prompt` out of `core/claude-sessions.ts`
 * once that source is trusted, at which point this becomes the backstop for
 * Codex (which has no registry) rather than the mechanism.
 */
export const WAITING_STALE_MS = 30 * 60_000;

/**
 * How long a hook's `waiting` or `done` is held back before it is shown.
 *
 * **The bug this exists for (Victor, 2026-09-21).** Codex fires
 * `PermissionRequest` after an action and after a subagent, whether or not it
 * is actually about to ask him anything, so the `?` went up and stood there
 * until the turn's `Stop` — a head-tilt that says "a tool is blocked on you"
 * about a tool that is working fine, which is exactly the false statement
 * `WAITING_STALE_MS` exists to stop happening for thirty minutes. The same
 * engine fires `Stop` for a subagent that finished while the main turn carries
 * on, so `Codex done` had the mirror-image problem: news of an ending that had
 * not happened. And Claude Code, on 2026-09-19, sent a `done` and a `prompt`
 * 134 ms apart — he had already typed the next thing before the perk reached
 * the screen.
 *
 * All three are the same shape: a hook event that is *contradicted by the next
 * one*, within a couple of seconds. So neither kind is believed immediately —
 * it is held here, and only what is still true at the end of the grace is
 * shown. A `prompt`, `done` or `resume` from the same session of the same tool
 * inside the window drops the held event silently (since 2026-11-13 not one
 * from another session — see `sameSession`); nothing is queued, nothing is
 * dismissed, the owner never sees it.
 *
 * Three seconds, from the log: the real contradictions above land inside
 * 150 ms (Claude's `done`→`prompt`) and inside a second or two (Codex's
 * `PermissionRequest`→`PostToolUse`), while a genuine approval prompt waits
 * for a human and so cannot be answered in three. It is also short enough to
 * read as latency rather than as a dog that missed the event.
 *
 * ponytail: one grace for both kinds and both tools, rather than a number per
 * event per tool. Ceiling: a Codex auto-approval that takes longer than three
 * seconds to run still flashes a `?`. Upgrade path: split the constant per
 * kind once a log shows one is needed — not before, because every extra number
 * here is a number that has to be explained.
 */
export const HOOK_GRACE_MS = 3_000;

export const ANIM_BARK = 'bark';
export const ANIM_PET = 'pet';
export const ANIM_PERK = 'perk';
export const ANIM_TILT = 'tilt';
export const ANIM_WAKE = 'wake';
export const ANIM_SLEEP = 'sleep';
/**
 * At this point the weekly pool, not the five-hour face, is the meaningful
 * constraint. The posture makes that quiet second channel visible.
 *
 * ponytail: there is no hysteresis at either edge; a pool hovering at 90% or
 * 95% can alternate. Add lower stand-up thresholds only if that proves
 * distracting.
 */
export const LIE_WORRIED_PCT = 90;
export const LIE_TIRED_PCT = 95;
type WeeklyPosture = 'none' | 'worried' | 'tired';
/** A twitch in the sleeping box. Optional art — see `onPet`. */
export const ANIM_SLEEP_PET = 'sleep_pet';

/** Priority used for a bucket whose snapshot has not been seen yet. */
const UNKNOWN_PRIORITY = 99;

/** The highest usable weekly-pool reading decides the quiet posture. */
function weeklyPostureFor(buckets: readonly Bucket[]): WeeklyPosture {
  let highest: number | null = null;
  for (const bucket of buckets) {
    if (
      WEEKLY_POOL_BUCKET_IDS.includes(bucket.id) &&
      bucket.pct !== null &&
      Number.isFinite(bucket.pct) &&
      (highest === null || bucket.pct > highest)
    ) {
      highest = bucket.pct;
    }
  }
  if (highest === null || highest < LIE_WORRIED_PCT) return 'none';
  return highest >= LIE_TIRED_PCT ? 'tired' : 'worried';
}

/** The bubble currently on screen. */
export interface ActiveBubble {
  readonly kind: 'nudge' | 'perk' | 'waiting' | 'sleepy' | 'update';
  readonly text: string;
  /**
   * `null` for a bubble with no time limit, which is nearly all of them.
   *
   * Two carry a number. The `…zzz` of a sleeping pet (`SLEEP_PET_TTL_MS`), and
   * — since 0.2.6 — the `waiting` head-tilt (`WAITING_STALE_MS`), which used to
   * be the *example* of a bubble with no clock and is now the reason there is
   * one: a `?` left by a terminal that has since been closed is a false
   * statement, not a patient one.
   */
  readonly ttlMs: number | null;
  readonly shownAt: number;
  /**
   * Which tool this is about, for a `perk` or a `waiting`; absent on everything
   * else. It is what makes `prompt` clear Claude's `?` and leave Codex's — see
   * `onHook`.
   */
  readonly source?: HookSource;
  /**
   * The session a `waiting` is about, when its hook said (2026-11-13). Absent on
   * everything else and on a `?` whose hook carried no id — see `sameSession`.
   */
  readonly sessionId?: string;
  /**
   * The `NudgeMachine` owns this bubble's clock and its dismissal.
   *
   * True for every threshold bark, and false for the one other thing that
   * wears the `nudge` kind: the Codex credits-exhausted notice, which is
   * detected here and never enters the machine (a balance has no thresholds
   * for it to bookkeep). Without this flag the two are indistinguishable, and
   * `onPet`/`onTick` would hand the credits bubble to a machine that has never
   * heard of it — leaving a bark that no click could dismiss and no ttl could
   * expire.
   */
  readonly machine?: boolean;
  /**
   * A beat of the first-run introduction (`onIntro`), not an ordinary notice.
   *
   * A flag rather than a sixth kind, for the same reason `machine` is one: the
   * *renderer* must not be able to tell the difference. An intro beat looks,
   * sounds and is styled exactly like any other notice about the app — `update`
   * is the kind every consumer downstream already handles (`BUBBLE_DECOR`, the
   * bark sound, the spoken-notification list), and a new `BubbleKind` would be
   * a change to all of them for a distinction that only matters here, in the
   * precedence. What the flag changes is who may take the screen from it: a
   * usage bark may not (see `holdsAgainstBarks`). Absent, never `false`, on
   * everything else.
   */
  readonly intro?: true;
}

/**
 * Does the bubble on screen keep it against a threshold bark?
 *
 * Two do, and a bark that arrives over either waits at the front of the queue
 * for the pet that clears it (`applyNudgeEvents`):
 *
 *  - a live **head-tilt** (`waiting`, 0.2.6, QA row 7.15): it is not a message
 *    but a statement that a tool is blocked on the owner, and a number about the
 *    next hour must not hide it;
 *  - an **introduction beat** (`intro`, 2026-10-02, QA row 7a.1): it is said
 *    once per settings file and is the owner's only guided tour of an app with
 *    no window. On a fresh install with the 5-hour already at 82 %, the first
 *    poll's bark took the screen 0.7 s after `Hello` and the hello was gone for
 *    good — under the notice rule, which drops a displaced notice because the
 *    tray repeats it. Nothing repeats the introduction.
 *
 * Every other bubble — a perk, a plain notice, the credits bark, a `…zzz` — is
 * still replaced outright, and the reasons are in `applyNudgeEvents`.
 */
function holdsAgainstBarks(active: ActiveBubble | null): boolean {
  return active !== null && (active.kind === 'waiting' || active.intro === true);
}

/** An external event waiting for the screen to clear. */
interface PendingExternal {
  readonly kind: 'perk' | 'waiting' | 'update' | 'nudge';
  readonly text: string;
  readonly ttlMs: number | null;
  readonly animation: string;
  /** The tool a `perk` or a `waiting` is about; absent on the other kinds. */
  readonly source?: HookSource;
  /** The session a queued `waiting` is about, if known — see `ActiveBubble.sessionId`. */
  readonly sessionId?: string;
  /**
   * When a `waiting` was queued. Its `WAITING_STALE_MS` runs from here, not
   * from when it gets the screen, or ten abandoned sessions' `?`s stood for
   * ten half-hours one after another.
   */
  readonly queuedAt?: number;
  /**
   * A deferred threshold bark that the `NudgeMachine` already believes is on
   * screen.
   *
   * Set only by `applyNudgeEvents`, and only when a live `waiting` or intro
   * beat outranked the bark it was about to show (`holdsAgainstBarks`). The
   * machine's `activeNudge` was set the
   * moment it emitted the `show`, so from its point of view the bark *is* up —
   * and it will stay that way until somebody calls `machine.onPet`, or the
   * bark's window resets and the machine's `clear` drops this entry where it
   * waits (2026-11-14, audit X4 — see `applyNudgeEvents`). This flag
   * is what carries that ownership across the wait: `settle` copies it onto the
   * `ActiveBubble` when the bark finally promotes, and `onPet` then routes the
   * click to the machine instead of clearing the bubble here.
   */
  readonly machine?: boolean;
  /** A queued intro beat; carried onto the `ActiveBubble` — see its `intro`. */
  readonly intro?: true;
}

/**
 * A hook event inside its grace period: believed, but not yet said out loud.
 *
 * One slot per session of a tool, deliberately (per tool until 2026-11-13,
 * audit R14). The two kinds that can be held are the two statements a session
 * makes about itself — "I have stopped, waiting for you" and "I have finished"
 * — and they are mutually exclusive, so the newer one replacing the older in
 * the same slot is the honest bookkeeping rather than a simplification. Per
 * session because one slot per tool made a second session's event either
 * overwrite the first one's `?` or push it out early, past its grace — a `?`
 * for a request that was about to be auto-approved. `showAt` is an absolute
 * instant and not a duration, because that is what `nextDeadlineAt` has to
 * report and what `settle` compares `now` against: no clock of this class's
 * own, the same as every other deadline here.
 */
interface HeldHook {
  readonly kind: 'done' | 'waiting';
  /** When the grace ends and the event is queued as it would have been. */
  readonly showAt: number;
  readonly source: HookSource;
  /** The session the held event is about, if known — see `sameSession`. */
  readonly sessionId?: string;
}

/**
 * Could these two hook events be about the same session? (2026-11-13, audit B1.)
 *
 * The retractions — `resume`, `prompt`, `done` — used to be keyed on the tool
 * alone, so with two Claude Code sessions open, session B finishing a tool
 * call took down session A's `?` while A was still blocked on the owner. Both
 * tools send a `session_id` today. An unknown id on either side — an older
 * CLI, a registry file without `sessionId`, an over-long id dropped on the way
 * in — matches every session, which is how every event behaved before.
 *
 * ponytail: subagents inside one session share its id and still retract each
 * other's `?`, and a session whose id changes mid-wait leaves its `?` up until
 * a pet, `onSeen` or `WAITING_STALE_MS`. An id per subagent is the upgrade if
 * the first is ever seen.
 */
function sameSession(a: string | undefined, b: string | undefined): boolean {
  return a === undefined || b === undefined || a === b;
}

/**
 * Everything Walder must remember across a quit to avoid repeating himself.
 *
 * Two halves, because the two things that bark once per fact keep their memory
 * in two places: the `NudgeMachine`'s per-window level bookkeeping, and the
 * exhaustion edges detected here (a credits pool emptying, claude.ai refusing
 * further extra usage). Both have the same failure mode without this — the
 * process restarts, the map is empty, the persisted snapshot is re-fed, and the
 * owner is told again about something he acknowledged an hour ago.
 */
export interface BehaviourMemory {
  readonly barks: NudgeMemory;
  /** `bucketId` -> whether that row last said it had run out. */
  readonly exhausted: Record<string, boolean>;
}

export interface BehaviourOptions {
  /** Thresholds to bark at; passed through to the `NudgeMachine`. */
  readonly levels?: number[];
  /**
   * A `BehaviourMemory` from a previous run, as it came off disk — hence
   * `unknown`, and hence validated field by field rather than cast. `barks`
   * goes to the machine (which does its own checking) and `exhausted` is read
   * here, keeping only the entries that are actually booleans. Junk at any
   * level means "no memory", never a throw: the cost of a mangled settings
   * file has to stay one duplicate bark.
   */
  readonly memory?: unknown;
  readonly sleepPetTtlMs?: number;
  /**
   * Start in the hide-when-idle mode.
   *
   * Off by default, which is what makes every existing caller and every test
   * that does not mention presence emit no `visible` events at all. The app
   * does *not* use this to restore the owner's setting — it constructs with the
   * mode off and then calls `setHideWhenIdle(true)`, because only the setter
   * hides him straight away (see `main/behaviour.ts`).
   */
  readonly hideWhenIdle?: boolean;
  /** How long he stays up with nothing to say. Overridable for tests. */
  readonly lingerMs?: number;
  /**
   * Does the loaded sheet have this animation?
   *
   * The coordinator normally does not care — the renderer falls back to the
   * idle loop for any name it does not have, which is what makes behaviour and
   * art independent. The one place it must care is a pet in the sleeping box:
   * the fallback there would be "no visible reaction at all", so the *choice*
   * between an animation and a bubble has to be made here, where the bubble
   * can be emitted. Defaults to "the sheet has nothing", i.e. the bubble.
   */
  readonly hasAnimation?: (name: string) => boolean;
  /**
   * An introduction beat has just become the bubble on screen (QA row 7a.3).
   *
   * Beat 3 of the introduction is two things that belong together: the hooks
   * sentence, and the dialog offering to install them. The sentence is a bubble
   * and this class decides when it comes up; the dialog is a window and only
   * `main` can open it. They used to be started in the same instant, which was
   * the same thing as "together" only while the beat came up at once. A bark
   * that queued behind the beat before it comes up on the very click that
   * starts beat 3, so the beat waits for the next click — and the dialog opened
   * over the bark with its sentence nowhere in sight. `main` therefore has to
   * learn the moment a beat is *shown*, not the moment it is *queued*, and this
   * is that moment.
   *
   * Called exactly once per beat, from the one place a beat becomes active (the
   * promotion in `settle`), with its text — which is all `main` needs to match
   * it against, since the beats are its own sentences. Never for a replay
   * (`resync` redraws what was already shown), never for a beat still queued,
   * never for anything that is not a beat.
   *
   * **Synchronous, from inside the call that promoted the beat**, before that
   * call has returned its events — so the bubble has not reached the renderer
   * yet. The callback must only *note* the beat and must not call back into
   * this class; `main/behaviour.ts` acts on it once the batch is applied. A
   * callback rather than a `SceneEvent` field because scene events go to the
   * renderer, and the renderer must not be able to tell a beat from a notice
   * (`ActiveBubble.intro`).
   */
  readonly onIntroShown?: (text: string) => void;
}

function play(animation: string, then: PlayThen): SceneEvent {
  return { type: 'play', animation, then };
}

function bubbleFor(active: ActiveBubble, replay = false): SceneEvent {
  return {
    type: 'bubble',
    text: active.text,
    kind: active.kind,
    ttlMs: active.ttlMs,
    ...(replay ? { replay: true as const } : {})
  };
}

function bubbleCleared(): SceneEvent {
  return { type: 'bubble', text: '', kind: 'none', ttlMs: 0 };
}

/**
 * The buckets that may bark: every reported window, and no derived one.
 *
 * A derived bucket (today only the "7-day Fable" row — see
 * `withDerivedFableRow`) is a *second view of a window that is already in this
 * list*, at the same percentage and the same reset. Feeding it to the
 * `NudgeMachine` would double every weekly bark: two crossings of the same
 * threshold at the same instant, one shown and one queued behind it, so the dog
 * barks "7-day (all models) at 90 %" and then, twelve seconds later, "7-day
 * Fable at 90 %" about the identical allowance.
 *
 * Filtered here, at the wiring between the snapshot and the machine, rather than
 * inside the machine: the machine's job is thresholds and windows, and it has no
 * business knowing which rows Walder invented. The panel still shows the row —
 * being quiet about it is not the same as hiding it.
 *
 * A **money** row is deliberately *not* filtered: a spend against a cap is a
 * real percentage and should bark 80/85/90/95 like any other. A **capless**
 * money row needs no filter either, because it has `pct: null` and
 * `NudgeMachine.onUsage` skips a row with no number — the same line that has
 * always protected it from a window whose percentage failed to parse. Pinned by
 * a test rather than assumed: it is the difference between "no cap, so nothing
 * to warn about" and a `0/0` row barking 100 % forever.
 *
 * The **Codex spend-limit** row is filtered too, and it is worth saying why,
 * because it is a plain window with a real percentage and looks barkable.
 *
 * The original reason was that `NudgeMachine`'s once-per-crossing memory was a
 * `Map` held in this process and nothing wrote it to disk, so every launch
 * re-announced whatever the persisted snapshot re-fed it. **That is no longer
 * true** — `BehaviourMemory` persists both this class's exhaustion edges and
 * the machine's levels across a quit (0.2.5), so the row would now be quiet
 * from the second launch onwards.
 *
 * The filter is kept anyway, deliberately. A monthly spend cap is not a
 * warning, it is a standing condition: the owner's live value is 455 %, blown
 * through weeks ago and not resetting until the 1st, and the honest cadence for
 * that fact is *never again this month*, not "once per month" — which is all
 * persistence would buy, plus a bark on the 1st about a cap that has just been
 * given back to him. A 5-hour or 7-day window is the opposite: it rolls over on
 * its own, so its bark is always current news. The row still shows on the card
 * with its bar and its reset — being quiet about it is not the same as hiding
 * it.
 *
 * **It also renames each survivor to its bubble name** (`barkLabel`, the owner's
 * 2026-09-15 wording): the `NudgeMachine` copies `bucket.label` into the `Nudge`
 * it emits, and `applyNudgeEvents` spends that string on `nudgeText` — so this
 * is the one wiring point where the card's label and the bubble's part company,
 * and neither the machine nor the panel has to know the other's wording exists.
 * Everything the machine actually *decides* on is carried through untouched, the
 * **id above all**: that is what its once-per-threshold memory and the persisted
 * `NudgeMemory` key on, so a relabelled row must still be the same row across a
 * quit.
 */
function barkableBuckets(buckets: readonly Bucket[]): Bucket[] {
  return buckets
    .filter(
      (bucket) =>
        bucket.derived !== true &&
        bucket.kind !== 'credits' &&
        bucket.key !== CODEX_SPEND_LIMIT_KEY
    )
    .map((bucket) => ({ ...bucket, label: barkLabel(bucket) }));
}

/**
 * What he says when a pool has nothing left in it: `Codex credits: 100% used`,
 * `Claude credits: 100% used`.
 *
 * **One sentence for both edges, and the percentage form, both the owner's
 * decision (2026-09-15).** It used to be two: `Codex credits: none left` when
 * the pool emptied, and `Extra usage: limit reached` when claude.ai stopped
 * serving extra usage — each phrased for its own fact, which is defensible one
 * bubble at a time and wrong across the set. An empty pool and a hit cap are
 * 100 % by definition, so saying so costs no accuracy, and it makes **every
 * bark Walder produces one shape**: a row's name, a colon, a percentage. The
 * owner reads the number, not the sentence; three grammars for one idea is
 * three things to parse.
 *
 * The name comes from `barkLabel` like every other bark, which is what turns
 * the money row's `Extra usage` into `Claude credits` and so pairs the two
 * services' pools under one word.
 *
 * Neither edge can be left to the `NudgeMachine`, which is why they are detected
 * here: it fires on *crossings of a percentage*, and neither row necessarily has
 * one — a balance has no denominator, and a capless money row has `pct: null`
 * and crosses nothing ever. Both flags are the provider's own statement rather
 * than anything inferred from a number.
 *
 * `queueExhaustionBarks`'s replace-in-place still works on the text, and still
 * has to: two rows now say the same thing *prefixed differently*, so the match
 * is on the whole sentence and a queued Codex notice is not overwritten by a
 * Claude one.
 */
// Through `nudgeText`, the template a crossing bark uses, so the text match
// that dedupes the two can never drift apart (2026-11 audit, C3).
const EXHAUSTED_TEXT = (bucket: Bucket): string => nudgeText(barkLabel(bucket), 100);

/** The one-shot "it has run out" sentence a row wants said, or `null`. */
function exhaustionText(bucket: Bucket): string | null {
  if (bucket.kind === 'credits' && bucket.credits !== undefined) {
    return bucket.credits.exhausted ? EXHAUSTED_TEXT(bucket) : null;
  }
  if (bucket.kind === 'money' && bucket.money !== undefined) {
    return bucket.money.limitReached === true ? EXHAUSTED_TEXT(bucket) : null;
  }
  return null;
}

export class Behaviour {
  private readonly machine: NudgeMachine;
  private readonly sleepPetTtlMs: number;
  private readonly lingerMs: number;
  private readonly hasAnimation: (name: string) => boolean;
  /** See `BehaviourOptions.onIntroShown`; a no-op when nobody asked. */
  private readonly onIntroShown: (text: string) => void;

  /** `bucketId` -> display priority, learned from each snapshot. */
  private readonly priorities = new Map<string, number>();

  /**
   * `bucketId` -> whether that row last said it had run out.
   *
   * The whole state of the exhaustion barks — a credits row's `exhausted`, a
   * money row's `limitReached`. Each fires on the false→true edge and re-arms
   * only when the flag goes back to false, which is what makes "you are out of
   * credits" a single sentence rather than one every three minutes for as long
   * as the account stays empty.
   *
   * A row that vanishes from a snapshot is deliberately *not* forgotten (the
   * same rule the `NudgeMachine` applies to its own state, and for the same
   * reason): one failed poll would otherwise re-arm the edge and bark again on
   * the next successful one, about a fact the owner was told an hour ago.
   */
  private readonly exhausted = new Map<string, boolean>();

  /**
   * Service names the owner has taken off the hover card (tray ▸ **Show in
   * overview**), whose rows must therefore also stay quiet.
   *
   * Names rather than bucket ids since 0.2.7, when the menu became one
   * checkbox per service: matching `bucket.service` is the only rule that also
   * covers a row no version of Walder has ever heard of (a new model family, a
   * walked `chatgpt.*` key), which an id list could only silence after somebody
   * added it by hand.
   *
   * Not persisted here: it is a *setting*, read from the store on every change
   * and pushed in through `setHiddenServices`, unlike the memory above which is
   * this class's own bookkeeping.
   */
  private hiddenServices: ReadonlySet<string> = new Set();

  private fullscreen = false;
  /** A weekly pool near exhaustion changes posture, not the 5-hour face. */
  private weeklyPosture: WeeklyPosture = 'none';
  private currentBox: BoxName = 'stand';
  private currentExpression: Expression = 'confused';
  /** `null` until the first expression is emitted, so the first one always is. */
  private sentExpression: Expression | null = null;
  private activeBubble: ActiveBubble | null = null;
  private pending: PendingExternal[] = [];
  /**
   * `${source}\n${sessionId}` -> the hook event of that session still inside
   * its grace (`HeldHook`). Insertion order is arrival order, and so `showAt`
   * order: `onHook` always deletes a session's own slot before setting it.
   *
   * Not part of `pending`: a held event is one that may never be said at all,
   * and everything in `pending` is a promise that it will be. See
   * `HOOK_GRACE_MS`. Not persisted either — three seconds does not survive a
   * quit, and an event held when Walder was killed is an event about a session
   * that is no longer there.
   */
  private readonly held = new Map<string, HeldHook>();

  /* ------------------------------------------------------------- presence */

  private hideWhenIdle: boolean;
  /**
   * Is he on screen? `true` until told otherwise, because the window is built
   * visible and the mode is off by default.
   */
  private shown = true;
  /**
   * When the linger runs out, or `null` for "not counting down" — which is both
   * VISIBLE-BUSY (something is on screen) and HIDDEN (he already left).
   */
  private lingerUntil: number | null = null;
  /**
   * A `visible:true` that has been decided but not yet emitted.
   *
   * The batch it belongs to is still growing — a bubble to widen the window for,
   * a box to resize to — and every one of those is work that must happen while
   * the window is still off screen. `settle` flushes this last; see the file
   * header.
   */
  private pendingShow = false;
  /** Is the cursor resting on him? Holds the linger — see `onHover`. */
  private hovered = false;

  constructor(opts: BehaviourOptions = {}) {
    this.sleepPetTtlMs = opts.sleepPetTtlMs ?? SLEEP_PET_TTL_MS;
    this.lingerMs = opts.lingerMs ?? LINGER_MS;
    this.hideWhenIdle = opts.hideWhenIdle === true;
    this.hasAnimation = opts.hasAnimation ?? ((): boolean => false);
    this.onIntroShown = opts.onIntroShown ?? ((): void => undefined);
    const memory = opts.memory;
    const stored =
      typeof memory === 'object' && memory !== null
        ? (memory as { barks?: unknown; exhausted?: unknown })
        : {};
    this.machine = new NudgeMachine({
      levels: opts.levels,
      // Read through the map on every call, so a snapshot that arrives later
      // still orders simultaneous crossings correctly.
      priority: (bucketId) => this.priorities.get(bucketId) ?? UNKNOWN_PRIORITY,
      memory: stored.barks
    });
    this.restoreExhausted(stored.exhausted);
  }

  /**
   * Only booleans, and only from a plain record: an entry of any other type
   * is a fact we do not have rather than a fact we half-have. An array is
   * rejected outright — `Object.entries` would turn one into index keys that
   * match no bucket id and sit in the map forever.
   */
  private restoreExhausted(exhausted: unknown): void {
    this.exhausted.clear();
    if (typeof exhausted === 'object' && exhausted !== null && !Array.isArray(exhausted)) {
      for (const [id, value] of Object.entries(exhausted as Record<string, unknown>)) {
        if (typeof value === 'boolean') this.exhausted.set(id, value);
      }
    }
  }

  /**
   * Replace what he remembers wholesale with `memory` (a `memory()` taken
   * earlier). Developer ▸ Simulate account state uses it to drop every edge
   * and level a fake state left behind; a merge would keep them.
   */
  restoreMemory(memory: BehaviourMemory): void {
    this.machine.restore(memory.barks);
    this.restoreExhausted(memory.exhausted);
  }

  /**
   * What he must remember across a quit. Written by `main/behaviour.ts` after
   * every poll, and handed back through `BehaviourOptions.memory` at the next
   * launch.
   */
  memory(): BehaviourMemory {
    return { barks: this.machine.memory(), exhausted: Object.fromEntries(this.exhausted) };
  }

  /** Which sprite box the renderer should be showing. */
  get box(): BoxName {
    return this.currentBox;
  }

  get bubble(): ActiveBubble | null {
    return this.activeBubble;
  }

  /**
   * Is an introduction beat the bubble on screen right now?
   *
   * Read by `index.ts` *before* it forwards a pet, to decide whether that pet
   * advances the introduction. It used to advance on every pet, which was only
   * right while nothing could come between two beats; now a bark can (it waits
   * behind a beat and comes up on the click that clears it — see
   * `holdsAgainstBarks`), and the click that dismisses *that bark* must not
   * also start the next beat, or two beats would share one click and the owner
   * would never read the one the bark was sitting on. A beat on screen leaves it
   * only through a pet — no bark, hook, tick or notice clears one — so "the
   * beat was up when he clicked" is exactly "this click dismissed the beat".
   */
  get introShowing(): boolean {
    return this.activeBubble?.intro === true;
  }

  /**
   * **Invariant: `machine.active !== null` ⟺ a `machine: true` bubble is on
   * screen *or* waiting in `pending`.**
   *
   * It was the narrower `⟺ activeBubble?.machine === true` until 0.2.6, and the
   * "or pending" is P0-6's doing: a bark that arrives over a live head-tilt is
   * no longer shown and no longer thrown away — it is queued at the front, with
   * its `machine` flag travelling with it (see `PendingExternal.machine`). The
   * machine's `activeNudge` is set the whole time, because the machine emitted
   * a `show` and nothing has told it otherwise, so the honest statement of the
   * invariant has to cover the queue as well as the screen.
   *
   * The bark machine and this class each hold a piece of the same fact, and the
   * two must agree in both directions:
   *
   *  - a bark the machine believes is on screen and this class has replaced
   *    (with a perk, say) is a bark whose 12 s auto-dismiss will later fire and
   *    clear *somebody else's* bubble, and whose threshold is now recorded as
   *    "already warned about" although nobody saw it;
   *  - a machine-owned bubble here with no active bark in the machine is a
   *    bubble nothing will ever dismiss: only the machine emits the `clear`
   *    for one (`onPet`, or `onUsage` when its window resets — 2026-11-14), so
   *    it would sit on screen until the next bark.
   *
   * **The test is `machine === true`, not `kind === 'nudge'`.** It used to be
   * the kind, and that was wrong from the moment the Codex credits notice
   * shipped: that bubble wears `kind: 'nudge'` deliberately (it is the same
   * class of interruption, and the renderer should style it identically) while
   * never entering the machine at all — a balance has no thresholds to
   * bookkeep. Stated on the kind, the invariant therefore *fails* on a
   * perfectly correct credits bark, which is the worst kind of invariant: one
   * that cries wolf on the healthy case and so gets weakened or deleted. The
   * `machine` flag is what actually distinguishes ownership, and it is already
   * what `onPet` branches on (line ~560) — this now says the same thing the
   * code does.
   *
   * Every write to `activeBubble` therefore goes through one of two paths —
   * `applyNudgeEvents` (the only place a `machine: true` bubble is created or
   * queued or cleared, and only in response to the machine's own `show`/`clear`)
   * and the external/sleepy paths (which never set the flag, credits notice
   * included). `onPet` is the one place the two meet, and it routes a
   * machine-owned bark to `machine.onPet` rather than clearing the bubble
   * itself, precisely to keep this true.
   *
   * The implementation reads the machine and not the bubble, which is why it is
   * still the right answer while a bark is only queued: the machine is the half
   * that knows, and asking it is what makes the "or pending" case free.
   *
   * Exposed read-only so a test can assert it after every step of a sequence;
   * nothing in the app reads it.
   */
  get nudgeMachineActive(): boolean {
    return this.machine.active !== null;
  }

  get expression(): Expression {
    return this.currentExpression;
  }

  /** Whether a fullscreen window is believed to be up. */
  get fullscreenActive(): boolean {
    return this.fullscreen;
  }

  /**
   * Is the dog off screen right now?
   *
   * Read by `index.ts` before anything re-shows the window behind presence's
   * back — a second launch of the app, or a rebuilt overlay after a renderer
   * crash. Both used to `showInactive()` unconditionally, which would un-hide a
   * deliberately hidden dog with nothing to say and no way to explain itself.
   */
  get hidden(): boolean {
    return !this.shown;
  }

  /** Is the hide-when-idle mode on? For the tray checkmark. */
  get hideWhenIdleEnabled(): boolean {
    return this.hideWhenIdle;
  }

  /**
   * Turn the hide-when-idle mode on or off.
   *
   * **On with nothing to say hides him immediately**, and that is the whole
   * reason this is not simply a flag the next `settle` picks up: the owner has
   * either ticked a menu item or pressed a key, and a dog that waits eight
   * seconds before obeying reads as a shortcut that did not work. So the linger
   * is *pre-expired* rather than started. With a bubble up he waits for it —
   * cutting off a bark the owner is halfway through reading would be the same
   * mistake in the other direction — and then lingers normally.
   *
   * Off always shows him, with no wake animation: he was never asleep, the
   * window was hidden, and a stretch-and-stand for a window that simply
   * reappeared would look like an animation glitch.
   */
  setHideWhenIdle(on: boolean, now: number): SceneEvent[] {
    if (on === this.hideWhenIdle) return [];
    this.hideWhenIdle = on;
    this.lingerUntil = on ? now : null;
    // The cursor is on him when the owner ticks the box or presses the key, as
    // often as not; the hover hold must not swallow a keypress that has to act
    // now (M6, 2026-11-13). A stale `true` would also outlive the hide.
    this.hovered = false;
    const events: SceneEvent[] = [];
    this.settle(now, events);
    return events;
  }

  /**
   * The cursor entered or left the dog (2026-11-13, audit M6).
   *
   * Entering holds the hide-when-idle linger for as long as it rests there;
   * leaving starts a fresh eight seconds, as a pet does. A hold rather than a
   * restart on enter: a restart still hid him under a cursor that rested longer
   * than the linger. Emits nothing with the mode off. A lost `leave` is covered
   * by the renderer's hover watchdog, which sends one through the same door.
   */
  onHover(inside: boolean, now: number): SceneEvent[] {
    if (inside === this.hovered) return [];
    this.hovered = inside;
    this.lingerUntil = null;
    const events: SceneEvent[] = [];
    this.settle(now, events);
    return events;
  }

  /**
   * When `onTick` next has something to do, or `null` for "nothing is on a
   * clock". The caller arms one timer for this instant instead of polling —
   * a mascot that must stay under 1 % idle CPU cannot afford a heartbeat.
   *
   * Three clocks exist: the bubble's own ttl, the presence linger, and — since
   * 0.2.7 — the end of each held hook's grace (`HOOK_GRACE_MS`). At most one of
   * the first two runs at a time today (`settlePresence` cancels the linger for
   * as long as there is anything to say), but the earliest of all of them is
   * the answer either way, and writing it as a fold means a future bubble that
   * does *not* cancel the linger cannot silently lose its deadline. All three
   * are reached through `onTick`, so the single timer in `main/behaviour.ts`
   * still covers everything.
   *
   * The grace deadline is the one that must not be missed rather than merely
   * delayed: a held `waiting` with nothing else ever arriving is only shown
   * because this reports it, so a hook the owner really is blocked on would
   * otherwise sit in the map until some unrelated input happened to call
   * `settle`.
   */
  nextDeadlineAt(): number | null {
    const active = this.activeBubble;
    let earliest = active === null || active.ttlMs === null ? null : active.shownAt + active.ttlMs;
    const consider = (at: number | null): void => {
      if (at !== null && (earliest === null || at < earliest)) earliest = at;
    };
    consider(this.lingerUntil);
    for (const hold of this.held.values()) consider(hold.showAt);
    return earliest;
  }

  /**
   * The rows the owner has taken off the hover card, which never bark either.
   *
   * Pushed in whole rather than toggled one name at a time: the store holds
   * the list and the tray rewrites it, so a second copy of "which are hidden
   * now" assembled here could only ever drift from it.
   *
   * Emits nothing and changes no memory on purpose — see `onUsage`.
   */
  setHiddenServices(services: readonly string[]): void {
    this.hiddenServices = new Set(services);
  }

  /**
   * The bark preset changed. A pass-through to `NudgeMachine.setLevels` and
   * nothing else — the memory that stops a switch from re-announcing an
   * already-fired level lives there, not here, so there is no bookkeeping of
   * this class's own to keep in step with it.
   */
  setBarkPreset(preset: BarkPreset): void {
    this.machine.setLevels(BARK_LEVELS[preset]);
  }

  /** A fresh usage snapshot: sets the face, and may bark. */
  onUsage(snapshot: UsageSnapshot, now: number): SceneEvent[] {
    const events: SceneEvent[] = [];

    for (const bucket of snapshot.buckets) this.priorities.set(bucket.id, bucket.priority);
    this.weeklyPosture = weeklyPostureFor(snapshot.buckets);

    /*
     * The barks see only the rows the owner left on the card; the face sees all
     * of them.
     *
     * Both bark paths are filtered — the thresholds below and the exhaustion
     * edges after them — because "hidden" was sold to the owner as "off the card
     * and silent", and a hidden credits row announcing itself would be the one
     * exception nobody would think to look for.
     *
     * The two paths silence a hidden row in **different places**, and the
     * difference is deliberate:
     *
     *  - the thresholds are silenced by filtering the *input*. `NudgeMachine`
     *    never sees the row, so its `lastFired` stays exactly where it was, and
     *    un-hiding restores a row that is already past the levels it announced
     *    rather than one that barks its way back up through all of them. A level
     *    the owner never heard about is then still due — which is right: the
     *    percentage is still climbing, and the next crossing is news.
     *  - the exhaustion edges are silenced by filtering the *queueing*, one
     *    level down in `queueExhaustionBarks`, which therefore gets the **full**
     *    bucket list. A pool that empties is not a ladder: there is one edge
     *    ever, and "it ran out while you had the row hidden" is a fact that has
     *    already happened rather than a level still to come. Recording it while
     *    hidden is what stops an un-tick announcing it at a moment that has
     *    nothing to do with when it happened; only the pool refilling and
     *    emptying again re-arms it, exactly as for a visible row.
     */
    const audible = this.hiddenServices.size === 0
      ? snapshot.buckets
      : snapshot.buckets.filter((bucket) => !this.hiddenServices.has(bucket.service));

    // Recomputed rather than read from `snapshot.expression`: the same rule, but
    // it cannot be out of step with the buckets the barks are derived from.
    this.pushExpression(expressionFor(pctForFace(snapshot.buckets)), events);

    this.applyNudgeEvents(this.machine.onUsage(barkableBuckets(audible), now), now, events);
    // After the thresholds, and only ever queued: if a real window bark took
    // the screen this tick, the exhaustion bark waits behind it and `settle` shows it
    // when that one clears, rather than overwriting a warning the owner has
    // had no time to read.
    // The **full** list, not `audible`: it filters the queueing itself, so a
    // hidden row's edge is still recorded. See the note above.
    this.queueExhaustionBarks(snapshot.buckets);
    this.settle(now, events);
    return events;
  }

  /**
   * Queue one bark per row that has just said it ran out — a credits pool
   * emptying, or claude.ai refusing further extra usage.
   *
   * Queued at the **front**, ahead of any waiting perk, `?` or update notice,
   * because it is the same class of thing as a threshold bark: something about
   * the owner's allowance that has changed and that he will otherwise discover
   * by a tool failing. At most one per bucket is ever queued — a second edge
   * cannot occur without the flag first going false, and the replace-in-place
   * below covers the case where it does so while the first is still waiting.
   *
   * One detector for both kinds, not two: the edge rule, the front-queueing
   * and the "never forget a row that vanished" rule are the whole mechanism,
   * and duplicating them per kind is how the second copy quietly drifts from
   * the first. Only the sentence differs — see `exhaustionText`.
   *
   * **This is given every bucket, hidden ones included, and does the hiding
   * itself.** A hidden row records its edge and then says nothing, so the fact
   * that its pool emptied is remembered at the moment it happened. Filtering
   * the list before it got here instead — which is what the thresholds above do
   * — meant the map never learned the edge, and an un-tick weeks later barked
   * about an emptying the owner was never going to be surprised by.
   */
  private queueExhaustionBarks(buckets: readonly Bucket[]): void {
    for (const bucket of buckets) {
      const text = exhaustionText(bucket);
      // Not an exhaustible row at all (an ordinary window, or a kind whose
      // detail object is missing) — nothing to remember either way.
      if (text === null && bucket.kind !== 'credits' && bucket.kind !== 'money') continue;
      const before = this.exhausted.get(bucket.id);
      this.exhausted.set(bucket.id, text !== null);
      // Recorded above, silent from here: tray ▸ Show in overview means "off the
      // card and quiet", not "forget what happened while I was not looking".
      if (this.hiddenServices.has(bucket.service)) continue;
      if (text === null || before === true) continue;
      // The machine already said this exact sentence — a capped row reaching
      // its cap is 100 % on both paths (2026-11-13, audit B2/B5). Saying it
      // twice is noise, and replacing its deferred bark below with this
      // un-flagged one left the machine holding a bark nobody could release,
      // which swallowed every later threshold. The edge is recorded above.
      // ponytail: if the flag only turns true on a later poll, after the
      // machine's bark was already clicked away, the sentence is said again.
      if (
        this.activeBubble?.text === text ||
        this.pending.some((queued) => queued.machine === true && queued.text === text)
      ) {
        continue;
      }

      const item: PendingExternal = {
        kind: 'nudge',
        text,
        ttlMs: null,
        animation: ANIM_BARK
      };
      const at = this.pending.findIndex(
        (queued) => queued.kind === 'nudge' && queued.text === item.text
      );
      if (at >= 0) this.pending[at] = item;
      else this.pending.unshift(item);
    }
  }

  /**
   * The owner clicked the dog. Dismisses whatever bubble is up and reacts.
   *
   * The reaction is emitted *first* so it reads as a consequence of the click,
   * and a stand-box wiggle is never emitted when the same click sends him back
   * to sleep: the sleep box is a much smaller window, and a stand-box animation
   * playing after the window has already shrunk would be clipped.
   *
   * **Petting a sleeping dog is not a no-op.** It used to be: the wiggle was
   * skipped in the sleeping box and nothing took its place, so a click on a
   * curled-up dog did visibly nothing — indistinguishable from a mascot that
   * had stopped responding, which is the single worst thing this app can look
   * like. He now twitches (`sleep_pet`) if the art has such a frame, and
   * otherwise mumbles `…zzz` for a moment. Either way he stays asleep: that is
   * what `sleepy` means to `settle`.
   */
  onPet(now: number): SceneEvent[] {
    const consequences: SceneEvent[] = [];
    const active = this.activeBubble;
    /**
     * Both read *before* `settle`, because the click can change either.
     *
     * `wasAsleep` distinguishes "he was curled up and the owner petted him"
     * from "he was standing with a bark up, and dismissing it is what sent him
     * back to sleep" — which ends in the same box but is not a pet of a
     * sleeping dog, and must not also mumble. `hadBubble` is the second half of
     * that: a click whose whole job was dismissing something has already had a
     * visible effect.
     */
    const wasAsleep = this.currentBox === 'sleep';
    // A click that dismisses a bark can settle from stand into lie. Only play
    // the pet gesture when the dog was already lying, or a posture change would
    // correctly discard that stand-box animation.
    const wasLying = this.currentBox === 'lie' || this.currentBox === 'lie_down';
    /**
     * A `sleepy` bubble is left alone only while he is *still* asleep, because
     * `sleepyPet` below will refresh it in place — clearing and re-showing it
     * would blink. Once he is standing again (the film ended while it was up)
     * it is an ordinary bubble and a click dismisses it like any other.
     */
    const refreshesMumble = active?.kind === 'sleepy' && wasAsleep;
    const hadBubble = active !== null && !refreshesMumble;

    if (active !== null && !refreshesMumble) {
      if (active.kind === 'nudge' && active.machine === true) {
        this.applyNudgeEvents(this.machine.onPet(now), now, consequences);
      } else {
        this.activeBubble = null;
        // Two external exhaustion alerts may be queued with different text.
        // Dismissing the one on screen must let the next one promote; unlike a
        // machine-owned nudge, it has no state machine to retire it for us.
        //
        // **Kind *and* source**: one click is one dismissal of one message, and
        // a queued `Codex done` is a different message from the `Claude done`
        // just clicked away — dropping it with its sibling would lose a reply
        // the owner was never told about. The source is `undefined` on both
        // sides for every kind that has none, so those behave as before.
        //
        // **Never an `update`, on either side** (2026-11-13, audit B6; intro
        // beats since 2026-10-02). Every plain notice and every beat wears
        // `update` with no source, so this matched them all: clicking `Claude
        // Code logged out` threw away the `You're up to date` queued behind it,
        // clicking `Hello` a `Walder X is out`, and one beat the next. They are
        // different messages, and `onNotice` already keeps at most one plain
        // notice queued, so nothing piles up by leaving them alone.
        if (active.kind !== 'nudge' && active.kind !== 'update') {
          this.pending = this.pending.filter(
            (item) => !(item.kind === active.kind && item.source === active.source)
          );
        }
        consequences.push(bubbleCleared());
      }
    }

    /*
     * Petting restarts the eight seconds, so `settlePresence` must not find a
     * deadline that has already passed and hide him under the owner's cursor.
     * Cleared *before* `settle` rather than re-armed after it, so the one place
     * that starts a linger stays `settlePresence`.
     */
    this.lingerUntil = null;

    this.settle(now, consequences);

    const events: SceneEvent[] = [];
    if (this.currentBox === 'stand' || wasLying) events.push(play(ANIM_PET, 'idle'));
    else if (wasAsleep && !hadBubble) events.push(...this.sleepyPet(now));
    events.push(...consequences);
    return events;
  }

  /**
   * The reaction to a pet while he is in the sleeping box.
   *
   * A `play` if the sheet has the frames, because an animation is better than
   * words for something that is meant to read as "he stirred without waking".
   * Otherwise a short bubble — which is *not* run through `settle`'s wake path:
   * it is stored as the active bubble (so its own ttl expires it through
   * `onTick`, and `nextDeadlineAt` arms the one timer for it) but marked
   * `sleepy`, which `settle` ignores when deciding whether he should be asleep.
   *
   * Re-petting refreshes the same bubble rather than clearing and re-showing
   * it, so holding the mouse down and clicking repeatedly does not strobe.
   */
  private sleepyPet(now: number): SceneEvent[] {
    if (this.hasAnimation(ANIM_SLEEP_PET)) return [play(ANIM_SLEEP_PET, 'sleep')];

    this.activeBubble = {
      kind: 'sleepy',
      text: SLEEP_TEXT,
      ttlMs: this.sleepPetTtlMs,
      shownAt: now
    };
    return [bubbleFor(this.activeBubble)];
  }

  /**
   * Call at `nextDeadlineAt`. Expires the bubble whose time is up, and runs the
   * presence linger.
   *
   * The `NudgeMachine` is deliberately NOT ticked here any more — it no longer
   * has a clock. A bark is retired by `onPet`, by its own window crossing a
   * higher threshold or (2026-11-14, audit X4) by that window resetting, which
   * arrives through `onUsage` — never by a tick. Two bubbles have a ttl — the
   * `…zzz` and the `waiting` head-tilt — and neither is the machine's, which is
   * why the `machine !== true` guard below is enough to keep the two clocks
   * apart.
   *
   * Clearing the bubble then falls through to `settle`, which is what lets a
   * bark deferred behind a stale `?` come up in the same batch.
   */
  onTick(now: number): SceneEvent[] {
    const events: SceneEvent[] = [];

    const active = this.activeBubble;
    if (
      active !== null &&
      active.machine !== true &&
      active.ttlMs !== null &&
      now - active.shownAt >= active.ttlMs
    ) {
      this.activeBubble = null;
      events.push(bubbleCleared());
    }

    this.settle(now, events);
    return events;
  }

  /**
   * A fullscreen window appeared or went away.
   *
   * Entering with nothing on screen curls him up; entering with a bubble up
   * changes nothing until that bubble is dismissed, and `settle` then puts him
   * to sleep. Leaving always brings him back to the standing box.
   */
  setFullscreen(fullscreen: boolean, now: number): SceneEvent[] {
    if (fullscreen === this.fullscreen) return [];
    this.fullscreen = fullscreen;
    const events: SceneEvent[] = [];
    this.settle(now, events);
    return events;
  }

  /**
   * A Claude Code (or Codex) hook fired.
   *
   * `done` and `waiting` are queued rather than shown directly, so that a burst
   * of replies does not back up into a minute of bubbles and so that neither
   * lands on top of something already being read. `prompt` is the *end* of a
   * wait — it clears that tool's bubble and never shows anything of its own.
   *
   * **And since 0.2.7 neither `done` nor `waiting` is even queued at once: it
   * is held for `HOOK_GRACE_MS` first.** That constant carries the whole
   * argument; what matters here is that the grace is one slot per session of a
   * tool, so a session's newest statement about itself replaces its own older
   * one for free,
   * and that `settle` — not a timer of this class's own — is what promotes a
   * hold whose time has come.
   *
   * **`prompt` and `resume` are the retractions, and they differ in exactly one
   * thing.** Both end the grace and both clear that tool's `?`, live or queued:
   * the owner typed, or a command he approved has run, and either way nobody is
   * blocked on him any more. Only `prompt` also clears the tool's `done` perk
   * (Victor, 2026-09-21: he typed the next thing, so he has plainly seen the
   * reply finish) — `resume` does not, because `PostToolUse` fires inside a turn
   * he may not have looked at at all. Neither ever puts anything on screen.
   *
   * **A `done` clears its own tool's `?` as well.** The turn ended; a head-tilt
   * left over from a `PermissionRequest` in the middle of it is a statement
   * about a session that has stopped asking.
   *
   * **A live bark still outranks a queued `done`; a live `waiting` outranks a
   * bark.** The two are not the same kind of thing, which is why the priority is
   * not a single ordering: a perk is news that has already been delivered, and a
   * head-tilt is a statement that work has stopped. `applyNudgeEvents` owns that
   * decision and explains it.
   *
   * **The queue holds one of each kind *per tool*** (0.2.5; a `waiting` is
   * one per tool *and session* since 2026-11-14). It used to be one
   * per kind full stop, which was right while `woof` was the only sentence
   * there was: two `woof`s say nothing two do not. Now they name the tool, and
   * collapsing `Claude done` into `Codex done` would throw away the one fact
   * the owner asked for — he runs both, seconds apart, and needs to know which
   * finished. Same argument for `prompt`: typing at Claude Code says nothing
   * about whether Codex is still waiting for an approval, so it clears only its
   * own tool's `?`, queued or on screen.
   */
  onHook(kind: HookKind, source: HookSource, now: number, sessionId?: string): SceneEvent[] {
    const events: SceneEvent[] = [];

    // Every event ends this session's grace — a `done` or `waiting` then takes
    // the slot again below — and leaves another session's alone, each with its
    // own clock (2026-11-13, audit B1/R14 — see `sameSession`). Written as
    // "every kind" rather than as names kept in step with `HookKind`.
    for (const [key, hold] of this.held) {
      if (hold.source === source && sameSession(hold.sessionId, sessionId)) this.held.delete(key);
    }

    if (kind === 'prompt' || kind === 'resume') {
      this.clearForSource(source, sessionId, kind === 'prompt', events);
      this.settle(now, events);
      return events;
    }

    if (kind === 'done') this.clearWaitingFor(source, sessionId, events);

    this.held.set(`${source}\n${sessionId ?? ''}`, {
      kind,
      showAt: now + HOOK_GRACE_MS,
      source,
      ...(sessionId === undefined ? {} : { sessionId })
    });

    this.settle(now, events);
    return events;
  }

  /**
   * The owner is looking at the application that tool is running in, so there
   * is nothing left to tell him about it: drop its perk and its `?`, live,
   * queued or still inside the grace.
   *
   * His own words (2026-09-21): the `done` should go away when he comes back.
   * A perk is news, and news he has walked over to and read is spent; a `?` is
   * a request for his attention, and his attention is exactly what has just
   * arrived. `main/index.ts` owns the hard half — which application each
   * session belongs to, and which one is in front — and hands the answer here
   * as a source and nothing else.
   *
   * **Claude Code only, in practice.** A Codex session carries no pid (its
   * hooks send none), so nothing on the main side can map it to an application
   * and this is never called for it; a Codex `done` still goes away the moment
   * he types, which is `prompt`'s half of the same rule.
   */
  onSeen(source: HookSource, now: number): SceneEvent[] {
    const events: SceneEvent[] = [];
    for (const [key, hold] of this.held) if (hold.source === source) this.held.delete(key);
    this.clearForSource(source, undefined, true, events);
    this.settle(now, events);
    return events;
  }

  /**
   * Take back app notices that are no longer true — on screen or queued — and
   * bring up whatever waited behind them. `onNotice`'s opposite, for a caller
   * that has just fixed what the notice asked for (a hook install, 2026-11-20).
   *
   * Notices only, never a bark or hook bubble. An intro beat is taken back
   * too, on screen or queued — the first-launch hook notice is beat 3 (Mac QA
   * 2026-11-20), the last one, so no beat waits on the pet it skips. A queued
   * beat's `say` waits for it to come up; the main-side handle releases that
   * wait (`createBehaviour` ▸ `withdrawNotices`), or the install offer behind
   * it would hang, and a stale "Install … hooks" would come up after the install.
   */
  withdrawNotices(texts: readonly string[], now: number): SceneEvent[] {
    const events: SceneEvent[] = [];
    const stale = (item: PendingExternal | ActiveBubble): boolean =>
      item.kind === 'update' && texts.includes(item.text);
    this.pending = this.pending.filter((item) => !stale(item));
    if (this.activeBubble !== null && stale(this.activeBubble)) {
      this.activeBubble = null;
      events.push(bubbleCleared());
    }
    this.settle(now, events);
    return events;
  }

  /**
   * Drop this tool's `?` — queued or on screen — and, when `alsoPerk`, its
   * finished-reply bubble with it.
   *
   * One helper for the three callers that retract a tool's bubbles (`prompt`,
   * `resume`, `onSeen`) rather than three copies of the filter: they differ
   * only in whether the perk goes too, and a second copy of "which kinds carry
   * a source" is the copy that forgets one.
   */
  private clearForSource(
    source: HookSource,
    sessionId: string | undefined,
    alsoPerk: boolean,
    out: SceneEvent[]
  ): void {
    this.clearWaitingFor(source, sessionId, out);
    if (!alsoPerk) return;
    this.pending = this.pending.filter(
      (item) => !(item.kind === 'perk' && item.source === source)
    );
    if (this.activeBubble?.kind === 'perk' && this.activeBubble.source === source) {
      this.activeBubble = null;
      out.push(bubbleCleared());
    }
  }

  /**
   * The `?` half of `clearForSource`, which `done` needs on its own. Only that
   * session's `?`, when both sides know theirs (`sameSession`).
   */
  private clearWaitingFor(
    source: HookSource,
    sessionId: string | undefined,
    out: SceneEvent[]
  ): void {
    this.pending = this.pending.filter(
      (item) =>
        !(
          item.kind === 'waiting' &&
          item.source === source &&
          sameSession(item.sessionId, sessionId)
        )
    );
    const active = this.activeBubble;
    if (
      active?.kind === 'waiting' &&
      active.source === source &&
      sameSession(active.sessionId, sessionId)
    ) {
      this.activeBubble = null;
      out.push(bubbleCleared());
    }
  }

  /**
   * A held hook's grace ran out: queue it exactly as `onHook` used to queue it
   * the instant it arrived.
   *
   * The queueing rules are unchanged and deliberately still live in one place —
   * one entry per kind per tool (per session for a `waiting`), latest wins,
   * ahead of any app notice.
   */
  private queueHook(
    kind: 'done' | 'waiting',
    source: HookSource,
    now: number,
    sessionId?: string
  ): void {
    const item: PendingExternal =
      kind === 'done'
        ? { kind: 'perk', text: hookDoneText(source), ttlMs: null, animation: ANIM_PERK, source }
        : {
            kind: 'waiting',
            text: hookWaitingText(source),
            // The one bubble with a clock that is not an acknowledgement of a
            // click: a `?` whose terminal has been closed can never be answered
            // and must not stand forever. See `WAITING_STALE_MS`.
            ttlMs: WAITING_STALE_MS,
            animation: ANIM_TILT,
            source,
            queuedAt: now,
            ...(sessionId === undefined ? {} : { sessionId })
          };

    const at = this.pending.findIndex(
      (queued) =>
        queued.kind === item.kind &&
        queued.source === item.source &&
        // Two blocked sessions of one tool each keep their `?`; a `done`
        // carries no id, so those still collapse per tool.
        queued.sessionId === item.sessionId
    );
    if (at >= 0) this.pending[at] = item;
    // Ahead of a queued update notice: a finished reply or a wait is about what
    // the owner is doing right now, and "Walder 0.1.3 is out" has waited six hours
    // already and can wait another five seconds. Ahead of a *queued* intro beat
    // too, which is what it always did while the beats were plain notices —
    // kept, because the beat is not lost by waiting one more click (the queue
    // never drops one; see `onIntro`).
    else this.pending.splice(this.appQueuePosition(), 0, item);
  }

  /**
   * **The one entry point for a low-priority notice about the app itself.**
   *
   * Everything Walder says about *himself* rather than about the owner's usage
   * arrives here: a new version, the answer to a manual update check, and (0.2.5)
   * the fact that his Claude Code hooks are not installed. They share every rule,
   * which is why they share one method rather than one method each drifting
   * apart:
   *
   *  - queued, never shown over something already on screen;
   *  - **last** in the queue (`noticeQueuePosition`), behind any hook bubble and
   *    any intro beat — those are about what the owner is doing this second, or
   *    are the one tour he gets, and none of these is;
   *  - at most one is ever queued, the newest replacing the older, so a dog left
   *    running for a week cannot accumulate a stack of stale announcements;
   *  - a usage bark takes the screen from one outright, and it is *not* re-queued
   *    afterwards (see `applyNudgeEvents`). Losing one is fine because the tray
   *    says the same thing permanently — which is exactly what the introduction
   *    cannot claim, and why it has its own door (`onIntro`).
   *
   * The *decision* to say any of them is never made here: the callers own the
   * "once" — `index.ts` records the version it has notified about, and only a
   * manual check reaches `onUpToDate`. This method's job is only to queue the
   * bubble politely.
   *
   * Promotion runs through `settle` → `wake` → `attention`, so a dog hidden by
   * the hide-when-idle mode appears for it.
   */
  onNotice(text: string, now: number): SceneEvent[] {
    // The same notice already on screen: one pet must clear it, not bring the
    // sentence straight back (2026-11-13, audit R16 — `onPet` no longer drops
    // queued notices, B6). Report a bug… chosen twice is the common case.
    if (this.activeBubble?.kind === 'update' && this.activeBubble.text === text) return [];
    const events: SceneEvent[] = [];
    const item: PendingExternal = {
      kind: 'update',
      text,
      ttlMs: null,
      // Ears up, the same as a finished Claude Code reply: it is good news, and
      // there is no separate "look at this" pose in the sheet.
      animation: ANIM_PERK
    };

    const at = this.noticeQueuePosition();
    if (at < this.pending.length) this.pending[at] = item;
    else this.pending.push(item);

    this.settle(now, events);
    return events;
  }

  /**
   * **A beat of the first-run introduction** (2026-10-02, QA row 7a.1).
   *
   * Until this existed the beats went through `onNotice`, and so inherited its
   * one rule that is wrong for them: a usage bark took the screen from a notice
   * outright and did not re-queue it. On a fresh install whose first poll found
   * the 5-hour at 82 %, `Hello. Click the bone…` was up for 0.7 s and then gone
   * for good — and the introduction is said once per settings file, so nothing
   * would ever say it again.
   *
   * Everything else is a notice's: same `update` kind (the renderer cannot tell
   * the two apart, and must not — see `ActiveBubble.intro`), the same perk, no
   * time limit, dismissed by a pet. What differs is precedence:
   *
   *  - **on screen, it holds against a bark.** The bark waits at the front of the
   *    queue, still the machine's, and comes up on the pet that clears the beat —
   *    exactly what a bark does behind a live `?` (`holdsAgainstBarks`).
   *  - **queued, it is never dropped or replaced** — except by `withdrawNotices`
   *    (a hook install, 2026-12-14). A later notice queues behind
   *    it (`noticeQueuePosition`) instead of taking its slot; a click on some
   *    other bubble does not retire it (`onPet`); and a second beat queues after
   *    the first rather than replacing it, because the two hooks beats on a
   *    machine with neither tool's hooks are both owed.
   *  - **behind hook bubbles, ahead of notices**, which is where it sat as a
   *    notice whenever a perk or a `?` was queued with it, and so where a hook
   *    perk's behaviour against the intro stays put (Mac row 7a.3).
   *
   * The *sequence* is not this class's business: `index.ts` holds the beats and
   * starts the next one on the pet that dismissed the last — which it learns from
   * `introShowing` — so a bark that came up between two beats costs the owner
   * one extra click and no beat. And when a queued beat finally comes up is
   * reported through `BehaviourOptions.onIntroShown`, which is what beat 3's
   * install dialog waits for.
   */
  onIntro(text: string, now: number): SceneEvent[] {
    const events: SceneEvent[] = [];
    const item: PendingExternal = {
      kind: 'update',
      text,
      ttlMs: null,
      animation: ANIM_PERK,
      intro: true
    };
    // In front of the queued notice, if there is one: after every beat already
    // waiting, since beats sit together just ahead of it.
    this.pending.splice(this.noticeQueuePosition(), 0, item);
    this.settle(now, events);
    return events;
  }

  /**
   * A newer version of Walder exists. `index.ts` calls this at most once per
   * version; the queueing rules are `onNotice`'s.
   */
  onUpdateAvailable(version: string, now: number): SceneEvent[] {
    return this.onNotice(updateText(version), now);
  }

  /**
   * A check the owner asked for found nothing.
   *
   * **Only ever after a manual check** — `main/update-check.ts` carries the flag
   * and `index.ts` spends it. A click that produces no visible answer at all is
   * indistinguishable from a click that did nothing, and the six-hourly check
   * saying the same thing forever would be nagging. See `UP_TO_DATE_TEXT`.
   */
  /**
   * What the renderer needs to be told again after it (re)loads.
   *
   * Scene events are sent, not stored: a `bubble` that goes out before the
   * page has finished loading is simply lost, and so is one sent to a renderer
   * that crashed and came back. That is how the first-run "Hello" went missing
   * on 2026-09-19 — `startIntro` runs 200 ms before `did-finish-load`. The
   * sheet, mode and palette were already re-pushed on load; this is the rest:
   * the face he is making, the pose the bubble holds, and the bubble itself.
   * Read-only, so it can be called as often as the page reloads.
   *
   * The pose is the one `poseAfterMode` re-asks for after a box change: a fresh
   * page has no override running, so without it a `done` came back without the
   * perk's ears-up and a `?` without the head-cock (Windows audit 2026-11 §5
   * item 5). Passed no events, so an old bark is not barked again. Before the
   * bubble, as at promotion; a cleared bubble leaves nothing to re-ask (7.15a).
   */
  resync(): SceneEvent[] {
    const events: SceneEvent[] = [{ type: 'expression', expression: this.currentExpression }];
    if (this.activeBubble === null) return events;
    const pose = this.poseAfterMode([]);
    if (pose !== null) events.push(pose);
    events.push(bubbleFor(this.activeBubble, true));
    return events;
  }

  onUpToDate(now: number): SceneEvent[] {
    return this.onNotice(UP_TO_DATE_TEXT, now);
  }

  /* -------------------------------------------------------------- internals */

  /**
   * Where the queued things Walder says about *himself* begin — intro beats
   * and the app notice alike — or the end of the queue when there are none.
   * A hook's bubble is inserted here, in front of all of them; it is why every
   * one of them wears `kind: 'update'`, whatever it says (see `onNotice`).
   */
  private appQueuePosition(): number {
    const at = this.pending.findIndex((queued) => queued.kind === 'update');
    return at === -1 ? this.pending.length : at;
  }

  /**
   * Where the queued plain notice is (an `update` that is not an intro beat),
   * or the end of the queue when there is none. Both "replace the queued one"
   * (`onNotice`) and "insert a beat in front of it" (`onIntro`) are this index,
   * which is what keeps the queue in its order — barks, hooks, beats, notice —
   * without either method having to know the other's rule.
   */
  private noticeQueuePosition(): number {
    const at = this.pending.findIndex(
      (queued) => queued.kind === 'update' && queued.intro !== true
    );
    return at === -1 ? this.pending.length : at;
  }

  /**
   * Turn the machine's own events into scene events.
   *
   * `sleep`/`wake` are ignored by design — see the note at the top of this file.
   */
  private applyNudgeEvents(
    nudgeEvents: readonly NudgeEvent[],
    now: number,
    out: SceneEvent[]
  ): void {
    for (const event of nudgeEvents) {
      if (event.type === 'show') {
        /*
         * **A live head-tilt outranks a bark, and this is the one place that is
         * decided.** (0.2.6, P0-6. It used to go the other way.)
         *
         * A held `?` is not a message the owner has already read and can be
         * spent — it is a statement that a tool is blocked on him and that
         * *nothing happens* until he acts. A threshold number is about the next
         * hour. Pushing the first off the screen for the second stops work
         * getting done in order to warn about work getting done.
         *
         * The bark is not lost, which is the other half of the rule: it waits
         * at the **front** of the queue, ahead of any perk or notice, exactly
         * like an exhaustion bark, and `settle` promotes it the moment the `?`
         * clears — a pet, a prompt, or the staleness clock.
         *
         * And `machine: true` travels with it. The machine set its `activeNudge`
         * when it emitted this `show` and has no idea the bubble is not up, so
         * when `settle` promotes the bark it must still be the machine's: `onPet`
         * routes a `machine: true` bark to `machine.onPet`, which is the only
         * way a click releases `activeNudge`. Without the flag the click would be
         * handled here, the bubble would clear, and the machine would wait
         * forever for a pet that went to the wrong place — never promoting
         * another bark again.
         *
         * **An introduction beat holds the same way** (2026-10-02, QA row 7a.1),
         * through the same branch so that the deferral, the supersede and the
         * machine flag are one mechanism rather than two copies: the beat stays,
         * the bark waits at the front, and the click that clears the beat shows
         * it. `holdsAgainstBarks` says which bubbles qualify and why.
         */
        if (holdsAgainstBarks(this.activeBubble)) {
          const deferred: PendingExternal = {
            kind: 'nudge',
            text: nudgeText(event.nudge.label, event.nudge.pct),
            ttlMs: null,
            animation: ANIM_BARK,
            machine: true
          };
          // A supersede arrives as a second `show` with no `clear` (see
          // `NudgeMachine.onUsage`), so the deferred bark is replaced where it
          // stands rather than queued a second time.
          const at = this.pending.findIndex((queued) => queued.machine === true);
          if (at >= 0) this.pending[at] = deferred;
          else this.pending.unshift(deferred);
          continue;
        }

        // A machine `show` means its previous bark was dismissed or superseded,
        // so a deferred one still queued is stale: left there it would come
        // back flagged `machine` after the machine let go — a bubble no click
        // could dismiss (2026-11-13, audit B3).
        this.pending = this.pending.filter((queued) => queued.machine !== true);
        this.wake(out);
        // A bark still takes the screen from a live *perk*, and that one is
        // *not* re-queued: a "Claude done" that has already been seen has done
        // its whole job, while a threshold warning held back is a warning shown
        // after the fact. So does a plain notice (the tray repeats it). The
        // head-tilt and the intro beat above are the exceptions: one is not a
        // message at all, and the other is a message nothing will ever repeat.
        this.activeBubble = {
          kind: 'nudge',
          text: nudgeText(event.nudge.label, event.nudge.pct),
          ttlMs: null,
          shownAt: now,
          machine: true
        };
        out.push(play(ANIM_BARK, 'idle'));
        out.push(bubbleFor(this.activeBubble));
      } else if (event.type === 'clear') {
        /*
         * The machine let go of its bark, so nothing of its may stay — on
         * screen or queued. Until 2026-11-14 a `clear` only ever answered a pet
         * on the bark itself, and taking down whatever was up was the same
         * thing. A window reset now sends one from a poll (audit X4, see
         * `NudgeMachine.onUsage`), and the bark it retires may be the one
         * deferred behind a `?` or an intro beat: that entry is dropped, or it
         * would come up on the next pet flagged `machine` with the machine
         * already idle, and the bubble in front of it is not the machine's to
         * clear.
         */
        this.pending = this.pending.filter((queued) => queued.machine !== true);
        if (this.activeBubble?.machine === true) {
          this.activeBubble = null;
          out.push(bubbleCleared());
        }
      }
    }
  }

  /**
   * Bring him out of the sleep box because something is about to be said.
   *
   * `mode` precedes `play`: the box decides the window size, and a stand-box
   * animation must not start while the window is still the tiny sleeping one.
   *
   * And `attention` comes last, so the *window* work — the resize, and the wake
   * animation's first frame — all happens while the window is still hidden. A
   * dog who appeared and then resized would flash at the wrong size for a frame.
   */
  private wake(out: SceneEvent[]): void {
    // Only sleep is something to wake *from*. A dog lying down for a spent
    // weekly pool is awake already; a bubble plays over the lie and he stays
    // down — standing him up here is what made every perk flip the posture.
    if (this.currentBox === 'sleep') {
      this.currentBox = 'stand';
      out.push({ type: 'mode', box: 'stand' });
      out.push(play(ANIM_WAKE, 'idle'));
      this.attention(out, true);
      return;
    }
    this.attention(out, false);
  }

  /**
   * Something needs the owner: make sure he is on screen for it.
   *
   * A no-op unless the hide-when-idle mode is on, apart from clearing the
   * linger — which is right in both modes, because whatever is about to be said
   * is exactly the thing that should stop him leaving.
   *
   * **`wakeAlreadyPlayed` is not a nicety.** `wake()` is a no-op when he is
   * already standing, which is the normal state of a *hidden* dog (nothing is
   * fullscreen, the window is simply not shown). Appearing with no animation at
   * all would be a dog materialising out of nothing, so when `wake()` had
   * nothing to do this emits the stretch itself — and when `wake()` did resize,
   * it must not emit a second one.
   *
   * The `visible:true` itself is *recorded*, not emitted: it is the last event of
   * the batch (see the file header and `flushPresence`).
   */
  private attention(out: SceneEvent[], wakeAlreadyPlayed: boolean): void {
    this.lingerUntil = null;
    if (!this.hideWhenIdle || this.shown) return;
    this.shown = true;
    this.pendingShow = true;
    if (!wakeAlreadyPlayed) out.push(play(ANIM_WAKE, 'idle'));
  }

  /**
   * Emit the deferred `visible:true`, if the batch decided on one.
   *
   * Called as the very last step of `settle`, which is the last step of every
   * public method — so the window is only put on screen once the resize for the
   * box and the widening for the bubble have already been asked for.
   *
   * The `shown` check keeps the "never two identical `visible` in a row"
   * invariant in the one case that could break it: a batch that showed him and
   * then hid him again (a zero-length linger) has moved from hidden to hidden,
   * and the honest number of events for that is none — `settlePresence` drops its
   * own `visible:false` for the same reason.
   */
  private flushPresence(out: SceneEvent[]): void {
    if (!this.pendingShow) return;
    this.pendingShow = false;
    if (this.shown) out.push({ type: 'visible', shown: true });
  }

  /**
   * Bring the scene into a consistent state after any input: promote a queued
   * external event if the screen is free, decide whether he is on screen at all
   * (`settlePresence`), reconcile the sprite box with that, and emit the
   * deferred `visible:true` last of all.
   *
   * **Presence is decided before the box, not after it.** The two are not
   * independent: the sleeping box is for a dog nobody is looking at, so "is he
   * on screen" has to be settled before "which box is he in" can be answered —
   * that ordering is what keeps a dog who has just appeared during a film
   * standing for his eight seconds instead of curling up in the same instant.
   */
  private settle(now: number, out: SceneEvent[]): void {
    /*
     * A grace that has run out, before anything else in the batch: an event
     * held three seconds ago is now an ordinary queued event, and it has to
     * reach `pending` before the promotion below looks at it or it waits for
     * the *next* input instead of this one.
     *
     * Here rather than in `onTick` alone, and that is the point: `settle` ends
     * every public method, so any input at all past the deadline flushes the
     * hold, and `onTick` (armed by `nextDeadlineAt`) is merely the input that
     * exists when there is no other.
     */
    // In `showAt` order (the map's insertion order): two sessions' `?`s
    // expiring together both queue, one per session.
    for (const [key, hold] of this.held) {
      if (now < hold.showAt) continue;
      this.held.delete(key);
      this.queueHook(hold.kind, hold.source, now, hold.sessionId);
    }

    // `activeBubble === null` means the screen is free, and nothing more. It
    // used to mean "no bark is waiting" as well — the machine promotes its own
    // queue before we get here, so a bark either took the screen or did not
    // exist. Since 0.2.6 a bark can also be sitting in `pending`, deferred
    // behind a head-tilt (see `applyNudgeEvents`), and this is the line that
    // brings it out: it is at the front of the queue, so the first `shift`
    // after the `?` clears is it.
    // A queued `?` that spent its whole stale clock in the queue never shows.
    this.pending = this.pending.filter(
      (queued) => queued.queuedAt === undefined || now - queued.queuedAt < WAITING_STALE_MS
    );
    if (this.activeBubble === null && this.pending.length > 0) {
      const next = this.pending.shift() as PendingExternal;
      this.wake(out);
      this.activeBubble = {
        kind: next.kind,
        text: next.text,
        ttlMs: next.ttlMs,
        // `shownAt` only feeds the ttl, and a `?`'s runs from its queueing.
        shownAt: next.queuedAt ?? now,
        // Carried through, not re-derived: a promoted `?` has to stay Claude's
        // or Codex's, or the next `prompt` clears the wrong one. Spread so the
        // field stays absent (never `undefined`) on the kinds that have none —
        // `exactOptionalPropertyTypes`.
        ...(next.source === undefined ? {} : { source: next.source }),
        // And its session, so another session's `resume` leaves it up (B1).
        ...(next.sessionId === undefined ? {} : { sessionId: next.sessionId }),
        // Carried through for the same reason and with the same spread: a
        // deferred bark is still the machine's, and a promoted one that lost
        // the flag is a bark no click can dismiss — `onPet` would clear the
        // bubble here and leave `machine.activeNudge` set forever.
        ...(next.machine === true ? { machine: true } : {}),
        // And an intro beat stays one once it is up, or the first bark to arrive
        // over a beat that had to queue would take the screen from it after all.
        ...(next.intro === true ? { intro: true as const } : {})
      };
      // A head-tilt holds: the `?` has no time limit, so the pose must not snap
      // back to idle while the bubble is still up.
      out.push(play(next.animation, next.kind === 'waiting' ? 'hold' : 'idle'));
      out.push(bubbleFor(this.activeBubble));
      // The one place a beat becomes active, so the one place it is reported:
      // once, at the moment it is up — not when `onIntro` queued it behind a
      // bark (QA row 7a.3; see `BehaviourOptions.onIntroShown`).
      if (next.intro === true) this.onIntroShown(next.text);
    }

    // Whether he should be on screen at all, given what the promotion above
    // left to say. Before the box, deliberately — see this method's header.
    this.settlePresence(now, out);

    /*
     * A `sleepy` bubble is the one bubble that does not keep him awake — it is
     * the acknowledgement of a pet *while* asleep, so treating it like any
     * other bubble would make petting a sleeping dog wake him, which is the
     * opposite of the intent.
     *
     * `lingerUntil === null` is the presence half of the same question, and it
     * is the fix for a dog who *stood up and curled straight back down*: with
     * the hide-when-idle mode on, a live linger means he is on screen with
     * nothing to say, and a dog on screen stands. The moment the linger runs out
     * `settlePresence` clears it and hides him, and this then curls him up in
     * the same batch — which is the order that matters, because the resize must
     * happen behind a hidden window and not in front of the owner.
     */
    const wantsSleep =
      this.fullscreen &&
      (this.activeBubble === null || this.activeBubble.kind === 'sleepy') &&
      this.lingerUntil === null &&
      // The hover hold nulls the linger too, but it is a linger that has not
      // run out: he stays standing under the cursor (M6, 2026-11-13).
      !(this.hideWhenIdle && this.shown && this.hovered);

    // Not gated on the bubble: a bark, a perk or a `?` plays over either lie
    // posture and returns to it. Both lie boxes have the standing dimensions,
    // so the weekly stage change needs no special window behaviour.
    const wantedBox: BoxName = wantsSleep
      ? 'sleep'
      : this.weeklyPosture === 'tired'
        ? 'lie_down'
        : this.weeklyPosture === 'worried'
          ? 'lie'
          : 'stand';

    let pose: SceneEvent | null;
    if (this.currentBox !== wantedBox) {
      this.currentBox = wantedBox;
      out.push({ type: 'mode', box: wantedBox });
      if (wantedBox === 'sleep') out.push(play(ANIM_SLEEP, 'sleep'));
      // biome-ignore lint/suspicious/noAssignInExpressions: assign-and-test keeps this branch in the else-if chain
      else if ((pose = this.poseAfterMode(out)) !== null) {
        /*
         * **A held `?` survives a posture change** (0.2.8 QA, Windows R9, row
         * 7.15). The renderer drops whatever override is playing the moment a
         * `mode` arrives (`applyMode` — frames belong to a box), so a box change
         * under a live head-tilt let go of the tilt, and with it the `?`, which
         * is drawn only on the tilt's frames. The bubble stayed and said
         * `… waiting` over a dog who no longer looked as if he was listening.
         *
         * Reached whenever the weekly stage moves while a tool is blocked on
         * the owner. The live case was a dog lying in the `out` pose (weekly at
         * 100 %), a `waiting`, and then Inject usage ▸ 82 %: the face and the
         * posture changed in one snapshot, and the `wake` below replayed the
         * plain standing loop over the tilt. From a standing start the same
         * snapshot is only an `expression`, which the renderer applies under a
         * held pose, and the row passed — which is why it took a lying start to
         * find it.
         *
         * So the tilt is asked for again, after the `mode` that released it,
         * in both directions: lie → stand (and no `wake` — he is already up and
         * listening, and a stand-up gesture would be the pose moving) and
         * stand → lie (inject 100 % during a wait). The second is the rule P2-3b
         * gave every bubble — a bark, a perk or a `?` plays over either lie and
         * returns to it — so the head stays cocked over the new lie box and he
         * lies down only when the `?` clears, on the same `bubble:none` that
         * releases any held pose. The new face is applied under it either way:
         * only the face moves, which is what the row asks.
         *
         * Never the sleeping box: `wantsSleep` needs the screen clear, and a `?`
         * is on it.
         */
        out.push(pose);
      } else if (wantedBox === 'stand') {
        // Fullscreen ended with nothing on screen, or the weekly pool fell back
        // below the lie threshold; `wake` is the "something to say" route out of
        // the sleeping box, and a held `?` is the branch above.
        out.push(play(ANIM_WAKE, 'idle'));
      }
    }

    // Truly last: the window is on screen only once every resize this batch
    // asked for has been asked for.
    this.flushPresence(out);
  }

  /**
   * The gesture the bubble on screen is wearing, which a `mode` has just
   * released (`applyMode`) and `settle` asks for again: the `?`'s tilt, the
   * perk of a `done` or a notice — and a bark only when this batch started it,
   * so a posture change under an old bark is not a second, silent bark.
   */
  private poseAfterMode(out: readonly SceneEvent[]): SceneEvent | null {
    switch (this.activeBubble?.kind) {
      case 'waiting':
        return play(ANIM_TILT, 'hold');
      case 'perk':
      case 'update':
        return play(ANIM_PERK, 'idle');
      case 'nudge':
        return out.some((event) => event.type === 'play' && event.animation === ANIM_BARK)
          ? play(ANIM_BARK, 'idle')
          : null;
      default:
        return null;
    }
  }

  /**
   * Decide whether he is on screen, given what `settle` has just promoted. The
   * only place `shown` and `lingerUntil` are written outside `attention`.
   *
   * Ordered by how much each case is allowed to override the others:
   *
   *  1. **Mode off** — always visible, no countdown. Nothing else applies.
   *  2. **Something to say** (a bubble up, or one queued behind a bark) — stay,
   *     and cancel any countdown. This is what makes a bark that arrives during
   *     the linger reset it rather than being cut short by it.
   *  3. **Nothing to say, no countdown yet** — start one. This is the moment a
   *     bubble cleared.
   *  4. **Nothing to say, countdown expired** — leave.
   *
   * A dog who is already hidden falls through 3 and 4 untouched: `shown` is
   * false and `lingerUntil` is null, and only `attention` brings him back.
   */
  private settlePresence(now: number, out: SceneEvent[]): void {
    if (!this.hideWhenIdle) {
      this.lingerUntil = null;
      if (this.shown) return;
      this.shown = true;
      // Recorded like every other show, so it lands after the box the mode
      // change may have to reconcile (a film that was running while he was
      // hidden leaves him in the sleeping box).
      this.pendingShow = true;
      return;
    }

    // A `…zzz` is not something to say — the same exception as `wantsSleep` —
    // or turning the mode on during one started a linger that stood him up
    // mid-film when it expired (2026-11-13, audit B8).
    if (
      (this.activeBubble !== null && this.activeBubble.kind !== 'sleepy') ||
      this.pending.length > 0
    ) {
      this.lingerUntil = null;
      return;
    }

    if (!this.shown) return;

    // A cursor resting on him holds the linger (2026-11-13, audit M6): hiding
    // under the owner's pointer is the same mistake `onPet` restarts the eight
    // seconds for. `onHover(false)` then starts a fresh linger.
    if (this.hovered) {
      this.lingerUntil = null;
      return;
    }

    if (this.lingerUntil === null) {
      this.lingerUntil = now + this.lingerMs;
      return;
    }

    if (now >= this.lingerUntil) {
      /*
       * A hook inside its grace postpones the *hide* to the end of that grace,
       * and nothing else (2026-11-13, audit B9): leaving at t+8 s for a `?` that
       * comes up at t+10 s was a hide and a re-show two seconds apart. Not
       * "something to say" — counting a hold as that cancelled the linger, and
       * every retracted hold then restarted the full eight seconds, so Codex
       * chatter kept him up indefinitely. Expired holds were flushed at the top
       * of `settle`, so this instant is in the future and at most
       * `HOOK_GRACE_MS` away. ponytail: turning the mode on mid-grace waits up
       * to that long.
       */
      if (this.held.size > 0) {
        this.lingerUntil = Math.max(...[...this.held.values()].map((hold) => hold.showAt));
        return;
      }
      this.lingerUntil = null;
      this.shown = false;
      // A show decided earlier in this same batch never left the building, so
      // dropping both is the honest answer for hidden → hidden. See
      // `flushPresence`.
      if (this.pendingShow) this.pendingShow = false;
      else out.push({ type: 'visible', shown: false });
    }
  }

  /**
   * Emit the face, but never the same one twice in a row.
   *
   * **A transition to `out` or `confused` also asks for his attention.** Both
   * mean the owner has to do something — the 5-hour window is spent, or a login
   * has expired — and in the hide-when-idle mode neither has a bubble of its
   * own to appear for. A hidden dog whose face silently turned confused would be
   * a mascot that stopped working, indistinguishable from one that crashed. Only
   * on the *change*: the confused face can persist for hours while a login stays
   * broken, and re-appearing on every three-minute poll would be nagging. The
   * *first* face of a run counts as a change, deliberately — an owner who
   * launches Walder with an expired login must be told once, and that launch is
   * the only chance to tell him.
   */
  private pushExpression(expression: Expression, out: SceneEvent[]): void {
    this.currentExpression = expression;
    if (this.sentExpression === expression) return;
    this.sentExpression = expression;
    out.push({ type: 'expression', expression });
    if (expression === 'out' || expression === 'confused') this.askForAttention(out);
  }

  /**
   * The face alone is the reason he has to appear: bring him out properly.
   *
   * **Through `wake()`, not straight to `attention()`.** This used to call
   * `attention` directly, and `attention` does not touch `currentBox` — so with
   * the hide-when-idle mode on, a film running and the dog curled up and hidden,
   * a face turning *confused* emitted the stretch and the `visible:true` while
   * the box was still `sleep`: a stand-box animation inside the tiny sleeping
   * window, drawn on top of the video. That is precisely the mistake `wake()`'s
   * own comment exists to prevent, so this goes through `wake()` (box, then the
   * stretch, then the show) and `settle` afterwards leaves him standing for the
   * linger rather than curling him up again on the spot.
   *
   * Only a *hidden* dog needs any of that. With the mode off, or with him
   * already on screen, `wake()` would be a box change nobody asked for — a
   * stand-up-and-sit-down flicker mid-film — so those go to `attention`, whose
   * whole effect there is to cancel the linger.
   */
  private askForAttention(out: SceneEvent[]): void {
    if (this.hideWhenIdle && !this.shown) {
      this.wake(out);
      return;
    }
    this.attention(out, false);
  }
}
