/**
 * Walder — overlay renderer.
 *
 * Draws the mascot and owns the pixel hit test. The window is click-through by
 * default, so this side is what decides when the dog should accept a click: on
 * every mouse move it converts the cursor to logical sprite coordinates and asks
 * the current frame's alpha mask whether there is ink there. Only *crossings* are
 * reported to main (`hit:set`), never every move — the main process changes
 * window state, which is expensive and must not run 60 times a second. The two
 * state machines that decide all of that (hover and drag) are pure functions in
 * `src/core/interaction.ts`; this file is only the DOM wiring around them.
 *
 * **Scheduling.** The clock is `setTimeout`, not `requestAnimationFrame`: the
 * next thing that can possibly change the picture is the end of the current
 * animation frame, which the durations table already knows, so the loop sleeps
 * exactly that long and `rAF` is used only to paint once it wakes. A permanently
 * re-armed `rAF` would wake 60 times a second to compare two timestamps, which
 * for a mascot that must stay under 1 % idle CPU is most of the budget spent on
 * discovering there is nothing to do. With a two-frame idle loop at 500 ms this
 * wakes twice a second; with a non-looping animation finished, not at all.
 *
 * **Still mode.** Walder can be asked to hold completely still — by the owner
 * (tray ▸ Still mode, which arrives as `ModePayload.still`) or by the OS
 * (`prefers-reduced-motion: reduce`), and either is enough. It is the renderer's
 * concern and not main's because motion is a thing that is *drawn*: main knows
 * nothing about which frame is up, and the only way to stop an animation from
 * the other side of the IPC boundary would be to stop sending the events that
 * cause it — which would also stop the dog reacting at all. So the flag crosses
 * and the drawing side obeys it, in three places: `nextWakeAt` arms nothing (the
 * picture never changes on its own), `bobAt` stops wiggling, and `advance` hands
 * every one-shot straight to its finish (`settledClock`) so a gesture becomes an
 * instant change of picture instead of a sequence of them.
 *
 * Expression changes are still honoured, and that is deliberate: a different
 * picture is not motion. A dog who went worried while you were not looking is
 * the entire product, and a still mode that also froze his face would leave the
 * owner with a decoration. The same goes for the pose a `hold` parks on — the
 * head-cock that belongs with a `?` is a still frame, and it is shown as one.
 *
 * ponytail: OS Reduce Motion is read through `matchMedia`, which is Chromium
 * asking the platform. On macOS that is System Settings ▸ Accessibility ▸
 * Display ▸ Reduce motion, which Electron reports faithfully. On Windows it maps
 * to "Show animations in Windows" — unverified, like everything else about this
 * app on Windows. The upgrade path, if it turns out not to arrive, is
 * `nativeTheme.prefersReducedMotion` in main, folded into the same flag.
 *
 * **Device pixels.** The canvas backing store is sized in device pixels and every
 * draw is done in device pixels — there is no `ctx.scale(dpr, dpr)`. A fractional
 * ratio (1.5, 2.25) multiplied into the sprite scale gives a fractional pixel
 * size, and rounding *that* per pixel makes some sprite pixels a device pixel
 * wider than their neighbours: on pixel art the dog visibly wobbles. Instead the
 * bitmap is rasterised at a whole number of device pixels per sprite pixel (see
 * `devicePixelScale`) and blitted at that exact size.
 *
 * That whole number is generally *not* `scale * dpr` — at 125 % Small it is 1
 * where the nominal size is 1.25 — so the dog is drawn up to a fifth smaller or
 * larger than the box main sized the window for (the table is on
 * `devicePixelScale`; at 150 % Small it is a third smaller, capped so he fits).
 * Everything that lays him out therefore reads one layout computed from the size
 * he is actually drawn at, `spritePlacement` -> `spriteLayout`: the blit, the
 * decorations, the bubble's floor, the debug outline, the hover rect and the
 * hit test. Before QA row 1.8 all but the blit used the nominal `scale`, and at
 * 125 % the dog floated above the window's floor, 20 % smaller than his box,
 * with clicks mapped onto the wrong sprite pixels. Hit testing stays in CSS
 * pixels, which is what the browser reports; it divides by the layout's
 * `cssScale` (device pixels per sprite pixel / dpr), so a click lands on the
 * sprite pixel drawn under it.
 */
import { HIT_DILATE_PX, OFF_SPRITE, isOpaqueAt, toLogical, unionMask } from '../core/hittest';
import {
  ART_FACING,
  isFacing,
  isMirrored,
  mirrorAnchorX,
  mirrorBounds,
  mirrorLogicalX,
  type Facing
} from '../core/facing';
import {
  BUBBLE_EAR_ROWS,
  bubbleBoxAt,
  bubbleBoxSpace,
  bubbleCentreDevice,
  bubbleFontPx,
  bubbleTop,
  deviceExtent,
  onScreenSpan,
  placementSince,
  toldLanded,
  spriteFit,
  spriteLayout,
  type Rect,
  type SpriteLayout
} from '../core/geometry';
import { pickAnimation, type Expression } from '../core/expression';
import { dogLabel } from '../core/a11y-text';
import { pctForFace } from '../core/usage';
import { bubbleShape, displayColumns, wrapBubbleText, type BubbleKind } from '../core/bubble';
import { language } from '../core/strings';
import { parseBarkSoundPayload, shouldPlayBark } from '../core/bark-sound';
import type { PlayThen } from '../core/behaviour';
import {
  FRESH_CLOCK,
  advanceFrames,
  canInterject,
  idleExtras,
  initIdle,
  nextFrameDueAt,
  onIdleLoop,
  parksWhenDone,
  playOutcome,
  resolveThen,
  settledClock,
  timingOf,
  type FrameClock,
  type IdleExtras,
  type IdleState
} from '../core/anim-schedule';
import {
  HOVER_INITIAL,
  cursorFitsViewport,
  cursorOffWindow,
  dragBegin,
  dragShouldEnd,
  dragTo,
  hoverLeave,
  hoverMove,
  hoverResync,
  hoverRetest,
  isClick,
  parseHoverCursorPayload,
  type DragState,
  type HoverCursorPayload,
  type HoverDecision,
  type HoverState
} from '../core/interaction';
import {
  SIZE_BLANK_MAX_MS,
  onSizeMessage,
  onSizePaint,
  onSizeTimeout,
  type SizeBlank
} from '../core/size-change';
import {
  devicePixelScale,
  frameAlphaMask,
  frameSize,
  maskBounds,
  renderFrame
} from '../sprites/render';
import {
  bubbleIsBakedIn,
  bubbleIsDrawnAsDecor,
  animationFor,
  decorationPlacements,
  framesFor,
  mirrorReady,
  visibleDecors,
  type DecorName
} from '../sprites/contract';
import type { Animation, Frame, Palette, SpriteSheet } from '../sprites/types';
import type { BoxName, ModePayload, PalettePayload, ScenePayload } from '../main/ipc';

/** Palette every sheet defines; used when the chosen coat is not in the sheet. */
const FALLBACK_PALETTE = 'golden';

/** How long a pet wiggle lasts, and how often it flips, in ms. */
const PET_MS = 600;
const PET_STEP_MS = 100;


/* ------------------------------------------------------------ bubble styling */

/**
 * The universal bubble chrome: flat white fill, hard dark outline and a one-pixel
 * offset shadow. Speaking uses a stepped tail; sleeping uses thought dots. Every
 * dimension below is a whole number of *device* pixels, because a half-pixel edge
 * on a 2 px outline is exactly the soft grey smear that would make the bubble
 * look like it came from a different app than the dog.
 */
const BUBBLE_FILL = '#ffffff';
const BUBBLE_OUTLINE = '#22212a';
const BUBBLE_TEXT = '#22212a';
const BUBBLE_SHADOW = 'rgba(34, 33, 42, 0.35)';

/**
 * Monospace, so the wrap arithmetic in `core/bubble.ts` can work in columns:
 * every glyph is one `measureText('M')` wide, which is what lets the wrapping be
 * a pure, tested function instead of a measuring loop.
 */
const BUBBLE_FONT_STACK =
  'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

/** Two lines at most; a third would not fit the reserve at the smallest size. */
const BUBBLE_MAX_LINES = 2;

/** Steps in the stepped tail, and its glyph height in bubble units. */
const TAIL_STEPS = 3;

const canvas = document.getElementById('dog') as HTMLCanvasElement | null;
const ctx = canvas?.getContext('2d') ?? null;
/**
 * The visually-hidden live region that announces a new bubble.
 *
 * Separate from the canvas' `aria-label` although both carry the bubble text:
 * a label is read when something arrives *at* the element, and nothing ever
 * arrives at a click-through canvas on its own, so a bark would be silent. A
 * polite live region is the one thing that speaks without being visited.
 */
const say = document.getElementById('say');
// The language main chose (`?lang=`, read by core/strings.ts), for the screen
// reader. No `dir`: the canvas and its hit testing never mirror.
document.documentElement.lang = language();
const debug = new URLSearchParams(window.location.search).get('debug') === '1';

/*
 * Renderer logging: silent unless the page was opened with `?debug=1`.
 *
 * A `console.*` call in this window is not a diagnostic anybody reads — the
 * page is loaded from `file://` in a packaged app, by a window that draws a dog
 * and has no devtools anyone is going to open. The real log is the main
 * process's (`main/log.ts`, with its redaction filter); this is the renderer
 * half, off by default for the same reason `vlog` is. `?debug=1` is the flag
 * that already turns on the hit-area outline, so one switch covers both.
 *
 * Deliberately duplicated in `panel.ts` rather than shared: a common module
 * would be hoisted into a second ESM chunk, and a `file://` document cannot
 * fetch a sibling module (opaque origin, blocked by CORS). Six lines beats a
 * blank window.
 */
function rwarn(...args: unknown[]): void {
  if (debug) console.warn('[walder]', ...args);
}

function rerror(...args: unknown[]): void {
  if (debug) console.error('[walder]', ...args);
}

/* ------------------------------------------------------------------- state */

let sheet: SpriteSheet | null = null;
/** What main asked for. Resolved lazily so sheet/palette can arrive in any order. */
let paletteRequest: PalettePayload = { name: FALLBACK_PALETTE, colors: null };
let warnedAbout = '';
let scale = 2;
/**
 * Where he stands in the window, CSS px right of its centre (`ModePayload.shift`):
 * near a side of the screen the window stays on it and he moves inside it.
 */
let shift = 0;
let box: BoxName = 'stand';
/**
 * The face the last snapshot implies. Decided in main (`expressionForBuckets`)
 * and sent with the snapshot, so the dog and the panel can never disagree about
 * how bad things are. `confused` until the first snapshot arrives — honest, and
 * the restored snapshot usually arrives in the same tick as the first frame.
 */
let expression: Expression = 'confused';
/**
 * Which way the dog is looking. Decided in main, which is the only side that
 * knows which display the window is on (`core/facing.ts`), and arriving either
 * with `mode` (the first paint) or on `facing:set` (every turn after that).
 *
 * `ART_FACING` until then, so a renderer that somehow never hears is drawing the
 * frames exactly as they were painted rather than guessing.
 */
let facing: Facing = ART_FACING;
/**
 * Whether the *loaded sheet* can survive being mirrored — `mirrorReady`, cached.
 *
 * Recomputed exactly where `sheet` is assigned (`setSheet`), because that is the
 * only thing it depends on: it walks every animation's frame list looking for
 * anchors, which is cheap once per sheet load and wasteful sixty times a second.
 * `false` before any sheet arrives, which is also the safe answer.
 */
let sheetMirrorReady = false;

/**
 * Adopt a sheet, and re-derive everything that is a property of the sheet rather
 * than of the moment. One function so a new arrival can never update the sheet
 * and leave `sheetMirrorReady` describing the previous one — which would mirror
 * the dog on art that cannot take it, or refuse to on art that can.
 */
function setSheet(next: SpriteSheet): void {
  sheet = next;
  sheetMirrorReady = mirrorReady(next);
  // Keyed by animation and coat name, which a new sheet can redraw.
  hitMaskCache.clear();
}

/**
 * Is the frame on screen actually being drawn mirrored right now?
 *
 * Two conditions, and both are needed: main says which way he is *looking*
 * (`facing`), and the sheet says whether turning him round is safe at all
 * (`sheetMirrorReady`, see `mirrorReady` in `sprites/contract.ts`).
 *
 * The single source for every consumer — the blit, the decoration anchors, the
 * hit test, the hover rect, the debug outline. Any two of those disagreeing is a
 * dog who swallows clicks a body-width from where he is drawn, so they read one
 * function rather than each recomputing `isMirrored(facing)`.
 */
function mirroredNow(): boolean {
  return isMirrored(facing) && sheetMirrorReady;
}

/** Which frame of the running animation is showing, and since when. */
let clock: FrameClock = FRESH_CLOCK;
/**
 * Blink / ear-flick bookkeeping, carried across idle laps.
 *
 * Rebuilt when a sheet arrives, because whether either exists at all is the
 * art's decision (`idleExtras`).
 */
let idle: IdleState = { loopsSinceRare: 0, blinkDueAt: null };
let lastBob = 0;
let petStartedAt = 0;
let dpr = window.devicePixelRatio || 1;
/** Set when the sprite's on-screen geometry changed, so hover must be re-derived. */
let needsHitTest = false;
/**
 * Is the window hidden by the hide-when-idle mode?
 *
 * The renderer has to know, because `backgroundThrottling: false` — which is
 * what keeps the dog animating while he is occluded or the app is in the
 * background, the mascot's whole job — means a *hidden* window goes on ticking
 * at full cadence as well. So the animation timer is stopped here
 * (`scheduleWake`) rather than left for the browser to notice.
 */
let hidden = false;

let hover: HoverState = HOVER_INITIAL;
let drag: DragState | null = null;

/**
 * Claude's 5-hour percentage as of the last snapshot, for the spoken label.
 *
 * Kept here rather than asked for when the label is built, because the label is
 * also rebuilt on a bubble — which carries no numbers at all — and a label that
 * dropped the percentage every time the dog spoke would be worse than one that
 * never had it.
 */
let lastPct: number | null = null;

/* -------------------------------------------------------------- still mode */

/** The OS's own answer. See the header. */
const REDUCE_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const reduceMotion = window.matchMedia(REDUCE_MOTION_QUERY);

/** The owner's answer, from `ModePayload.still`. */
let stillSetting = false;

/** Either one is enough: nobody who asked for stillness asked for half of it. */
function still(): boolean {
  return stillSetting || reduceMotion.matches;
}

/**
 * Still mode was turned on or off, from either source.
 *
 * On: repaint, which settles whatever was mid-play onto its last frame and then
 * arms nothing (`scheduleWake` clears the pending timer at the top, and
 * `nextWakeAt` gives it no replacement). Off: start the loop again from frame
 * one rather than from wherever a clock that has not run for an hour left off —
 * the same restart `visible` does, and for the same reason.
 *
 * Not a pose that is parked, though (`playing` still set): that frame is being
 * held because a bubble is up, and restarting it would replay the gesture the
 * owner already read. A settled clock is `done`, so the resumed loop leaves it
 * alone until whatever it belongs to releases it.
 */
function onStillChanged(): void {
  if (!still() && playing === null) clock = FRESH_CLOCK;
  requestPaint();
}

/* ------------------------------------------------------------- scene state */

/**
 * A one-off animation the behaviour coordinator asked for, overriding the
 * per-box/per-expression loop until it finishes.
 *
 * `queued` holds at most one follow-up, so a pair like "wake, then bark" plays
 * as one gesture instead of the wake being cut off after two frames. Only a
 * *non-looping* animation is ever waited for — a looping one would never finish
 * and the queue would stall — so a `play` arriving over a loop replaces it.
 */
interface Play {
  readonly animation: string;
  readonly then: PlayThen;
}

let playing: Play | null = null;
let queuedPlay: Play | null = null;
/** True once `playing` has run to its end and its `then` has been honoured. */
let playSettled = false;

/** The bubble currently on screen, or `null` for none. */
let bubble: { readonly text: string; readonly kind: BubbleKind } | null = null;
/** Off until the tray says otherwise; the preference is pulled again at boot. */
let barkSound = false;
let barkAudio: HTMLAudioElement | null = null;

/**
 * Have the clip decoded before it is needed, once the owner has opted in.
 *
 * The first bark used to arrive late: `new Audio(url)` followed straight by
 * `play()` fetches and decodes the file at that moment, and the sound landed a
 * beat after the bubble — heard live on 2026-09-20 as "silence before the
 * bark", though the WAV itself starts within 10 ms. Loading (not playing) at
 * the moment the setting turns on costs one small request and asks the
 * autoplay policy nothing; `play()` is still only ever called on a nudge.
 */
function primeBark(): void {
  if (!barkSound || barkAudio !== null) return;
  barkAudio = new Audio(new URL('./assets/bark.wav', import.meta.url).href);
  barkAudio.preload = 'auto';
  barkAudio.load();
}

function playBark(): void {
  primeBark();
  if (barkAudio === null) return;
  barkAudio.currentTime = 0;
  void barkAudio.play().catch(() => undefined);
}

const maskCache = new WeakMap<Frame, Uint8ClampedArray>();

function maskFor(frame: Frame): Uint8ClampedArray {
  let mask = maskCache.get(frame);
  if (mask === undefined) {
    mask = frameAlphaMask(frame);
    maskCache.set(frame, mask);
  }
  return mask;
}

/** `hitMask` results, by coat, running animation, resting loop and frame size. */
const hitMaskCache = new Map<string, Uint8ClampedArray>();

/**
 * The mask the hit test and hover ask, for `frame` drawn now: the union of
 * every frame of the running animation **and** of the resting loop, so a blink,
 * an ear-flick or a bark under a stationary cursor never flips the answer
 * (`unionMask` has the 0.2.8 report). Both, because a blink is not a frame of
 * the idle loop but a one-shot of its own (`onIdleLoop` slips it in between
 * laps): the running animation's frames alone would swap one silhouette for
 * another at the start and end of every blink, which is the flicker again.
 *
 * Only frames the size of `frame` go in — every frame of one box is — so a
 * transition that changes box is tested on what it is actually drawing. The
 * drawn frame is always in, so nothing on screen is ever click-through.
 */
function hitMask(frame: Frame): Uint8ClampedArray {
  const palette = activePalette();
  if (sheet === null || palette === null) return maskFor(frame);
  const { width, height } = frameSize(frame);
  const running = currentAnimationName();
  const resting = baseAnimationName();
  const key = `${palette.name} ${running} ${resting} ${width}x${height}`;
  const cached = hitMaskCache.get(key);
  if (cached !== undefined) return cached;

  const frames = framesFor(sheet, palette.name);
  const masks = [maskFor(frame)];
  for (const name of new Set([running, resting])) {
    for (const frameName of activeAnimation(name)?.frames ?? []) {
      const other = frames[frameName];
      if (other === undefined || other === frame) continue;
      const size = frameSize(other);
      if (size.width === width && size.height === height) masks.push(maskFor(other));
    }
  }
  const union = unionMask(masks);
  hitMaskCache.set(key, union);
  return union;
}

/* ---------------------------------------------------------------- selection */

/**
 * Which animation the current box and expression imply.
 *
 * The cascade lives in `pickAnimation` (pure, tested): a per-expression idle
 * loop if the art has one, `out`/`confused` as whole-body states if it has
 * those, plain `idle` otherwise. So art that ships one idle loop and art that
 * ships five both work with no change here.
 */
function baseAnimationName(): string {
  if (sheet === null) return 'idle';
  return pickAnimation(box, expression, hasAnimation);
}

function currentAnimationName(): string {
  if (sheet === null) return 'idle';
  if (playing !== null) return playing.animation;
  return baseAnimationName();
}

/** Does the sheet have this animation, and does it end on its own? */
function isOneShot(name: string): boolean {
  return activeAnimation(name)?.loop === false;
}

/** Does the art ask this animation to park on its last frame? */
function sheetHolds(name: string): boolean {
  return activeAnimation(name)?.hold === true;
}

/** Start `next` now, from its first frame. */
function startPlay(next: Play): void {
  playing = next;
  queuedPlay = null;
  playSettled = false;
  clock = FRESH_CLOCK;
  needsHitTest = true;
}

/** Drop any override and go back to the normal per-box, per-expression loop. */
function releasePlay(): void {
  if (playing === null && queuedPlay === null) return;
  playing = null;
  queuedPlay = null;
  playSettled = false;
  clock = FRESH_CLOCK;
  needsHitTest = true;
}

/**
 * A `play` scene event.
 *
 * An animation the loaded sheet does not have is *not* an error and not a frozen
 * dog: the art and the behaviour advance separately, so an unknown name simply
 * releases the override and the normal loop for this box and expression takes
 * over (`idle`, or `sleep` in the sleeping box). That is the graceful fallback
 * the whole naming scheme exists for.
 */
function onPlay(animation: string, then: PlayThen): void {
  if (sheet === null) return;
  if (!hasAnimation(animation)) {
    rwarn(`no "${animation}" animation in the sheet; falling back to the idle loop`);
    releasePlay();
    requestPaint();
    return;
  }

  const current = playing;
  if (current !== null && !playSettled && isOneShot(current.animation)) {
    queuedPlay = { animation, then };
    return;
  }
  startPlay({ animation, then });
  requestPaint();
}

/**
 * The running override reached its last frame: play whatever was queued, or
 * honour its `then`.
 *
 * `hold` parks on that last frame — what a head-tilt that must stay tilted while
 * the `?` is up needs. `idle` and `sleep` both release to the normal loop; which
 * one arrives says what the coordinator believes the box to be, and the box
 * itself decides what that loop is.
 *
 * The *art* can also ask to park, with `hold: true` on the animation, and it
 * wins over the request (`resolveThen`): `perk`'s last frame is ears-up and
 * `tilt`'s is head-cocked, and dropping either the instant the frames run out
 * would undo the gesture while its speech bubble is still on screen. Whatever
 * ends the moment releases the pose — the bubble being cleared, or the next
 * animation.
 */
function onPlayFinished(): boolean {
  if (playing === null || playSettled) return false;

  const next = queuedPlay;
  if (next !== null) {
    startPlay(next);
    return true;
  }

  playSettled = true;
  const then = resolveThen(playing.then, sheetHolds(playing.animation));
  if (playOutcome(then) === 'park') return false;
  releasePlay();
  return true;
}

/**
 * A parked pose has outlived what it was saying: let go of it.
 *
 * Called when a bubble is cleared, which is the end of the moment a `hold`
 * exists for — the `?` coming down, the perk being clicked away. Without this the dog
 * would stay head-cocked or ears-up until the next unrelated animation, which on
 * a quiet afternoon is a long time.
 */
function releaseHeldPose(): void {
  // Settled or not: a parking gesture still playing, or queued behind `wake` or
  // a pet, when its bubble is cleared would otherwise finish and park with no
  // bubble (2026-11-13). The coordinator always sends a bubble's `play` after
  // the previous bubble's `bubble:none`, so a parking play here belongs to the
  // bubble just cleared.
  const parks = (play: Play): boolean => parksWhenDone(activeAnimation(play.animation), play.then);
  if (queuedPlay !== null && parks(queuedPlay)) queuedPlay = null;
  if (playing === null || !parks(playing)) return;
  const next = queuedPlay;
  if (next !== null) startPlay(next);
  else releasePlay();
  requestPaint();
}

function currentAnimation(): Animation | null {
  return activeAnimation(currentAnimationName()) ?? null;
}

/** The current character's version of a named animation, if it has one. */
function activeAnimation(name: string): Animation | undefined {
  if (sheet === null) return undefined;
  const palette = activePalette();
  return animationFor(sheet, palette?.name ?? FALLBACK_PALETTE, name);
}

/**
 * The frame to draw, with its sheet name — the name is part of the raster cache key.
 *
 * Read through `framesFor` rather than off `sheet.frames`, because a coat the
 * palette cannot express (silver dapple, whose blotches are drawn rather than
 * remapped) carries its own drawing of every frame. The animation, the clock and
 * the frame *name* are the same either way — only the pixels differ — so the
 * coat can change mid-lap and the dog does not so much as blink. The raster
 * cache is already keyed by palette name as well as frame name, and the mask
 * cache is keyed by `Frame` identity, so both get a separate entry per coat for
 * free.
 */
function currentFrame(): { name: string; frame: Frame } | null {
  const animation = currentAnimation();
  const palette = activePalette();
  if (sheet === null || animation === null || palette === null) return null;
  const name = animation.frames[clock.index % animation.frames.length];
  if (name === undefined) return null;
  const frame = framesFor(sheet, palette.name)[name];
  if (frame === undefined) return null;
  return { name, frame };
}

/**
 * The palette to draw with, and the name to cache it under. An unknown coat name
 * falls back to golden and warns once — the colour menu offers all five variants
 * although the placeholder sheet only carries one, so this is an expected state,
 * not a bug. The *effective* name is returned, so a fallback shares one cache
 * entry with golden instead of one per unknown coat.
 */
function activePalette(): { name: string; colors: Palette } | null {
  if (paletteRequest.colors !== null) {
    return { name: paletteRequest.name, colors: paletteRequest.colors };
  }
  if (warnedAbout !== paletteRequest.name) {
    warnedAbout = paletteRequest.name;
    rwarn(
      `palette "${paletteRequest.name}" is not in the sheet; ` +
        `falling back to "${FALLBACK_PALETTE}"`
    );
  }
  const fallback = sheet?.palettes[FALLBACK_PALETTE];
  if (fallback === undefined) return null;
  return { name: FALLBACK_PALETTE, colors: fallback };
}

/**
 * Vertical offset in logical pixels: 0 or 1 while a pet wiggle is playing.
 * Clears the wiggle when it expires, so call it exactly once per paint — `paint`
 * does, and hands the result to everything else.
 */
function bobAt(now: number): number {
  // A wiggle is motion. Dropped rather than merely not drawn, so that turning
  // still mode off does not spring a pet that was clicked for minutes ago.
  if (still()) petStartedAt = 0;
  if (petStartedAt === 0) return 0;
  const elapsed = now - petStartedAt;
  if (elapsed >= PET_MS) {
    petStartedAt = 0;
    return 0;
  }
  // Squash: the dog dips a pixel and springs back. Stands in for the real pet
  // frames, which arrive with the art.
  return Math.floor(elapsed / PET_STEP_MS) % 2 === 0 ? 1 : 0;
}

/* ------------------------------------------------------------------ drawing */

/**
 * Whole device pixels per sprite pixel the dog is drawn at right now.
 *
 * `devicePixelScale` with the standing window as its `fit`, so he is never drawn
 * wider than his window (`spriteFit` has why it is the standing box whatever box
 * is up). Before a sheet arrives there is no stand box to fit and no dog to
 * draw, so the uncapped size is as good an answer as any.
 */
function spritePixelScale(): number {
  const stand = sheet?.boxes.stand;
  const fit =
    stand === undefined ? undefined : spriteFit(scale, { width: stand[0], height: stand[1] });
  return devicePixelScale(scale, dpr, fit);
}

/**
 * Where the sprite sits and how large it is drawn, including the bob — the one
 * layout the blit, the decorations, the bubble, the debug outline, the hover
 * rect and the hit test all read (`spriteLayout` has the anchoring rule).
 */
function spritePlacement(frame: Frame, bob: number): SpriteLayout {
  const { width, height } = frameSize(frame);
  return spriteLayout({
    viewWidth: window.innerWidth,
    viewHeight: window.innerHeight,
    box: { width, height },
    scale,
    pixelScale: spritePixelScale(),
    dpr,
    bob,
    shift
  });
}

function resizeCanvas(): void {
  if (canvas === null) return;
  const cssWidth = window.innerWidth;
  const cssHeight = window.innerHeight;
  // `deviceExtent`, the same formula `spriteLayout` measures the view with, so
  // the canvas's last device row is the floor the dog's feet are placed on.
  const width = deviceExtent(cssWidth, dpr);
  const height = deviceExtent(cssHeight, dpr);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;
}

/**
 * Draw the picture — or, with `blank`, clear it and draw nothing.
 *
 * Everything this window shows is drawn here, on the one canvas: the dog, his
 * decorations, the bubble and the debug outline (the live region beside it is
 * screen-reader only). So returning after the clear is the whole of "paint
 * nothing", which is what a Size change on Windows or macOS asks for while the window
 * is resized under the picture (`core/size-change`). The canvas is still
 * sized to the viewport first, so the blank covers all of whatever window it
 * is shown in.
 */
function draw(bob: number, blank: boolean): void {
  if (canvas === null || ctx === null) return;

  resizeCanvas();
  // Identity transform throughout: the backing store *is* device pixels, and
  // scaling the context by a fractional dpr is what makes pixel widths uneven.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (blank) return;

  const current = currentFrame();
  const palette = activePalette();
  if (current === null || palette === null) return;

  ctx.imageSmoothingEnabled = false;

  const layout = spritePlacement(current.frame, bob);
  const device = layout.device;
  // One decision, three consumers below: the dog, the decorations' anchor, and
  // the debug outline. The bubble is deliberately not one of them.
  const mirrored = mirroredNow();
  const animationName = currentAnimationName();

  ctx.save();
  ctx.translate(device.x, device.y);
  renderFrame(
    {
      frame: current.frame,
      frameName: current.name,
      palette: palette.colors,
      paletteName: palette.name,
      scale,
      dpr,
      // The size the layout was computed for, so the drawn box *is* the laid-out
      // box — not left for `renderFrame` to re-derive without the fit cap.
      pixelScale: layout.pixelScale,
      mirrored
    },
    ctx
  );
  ctx.restore();

  const decors =
    sheet === null
      ? []
      : visibleDecors(sheet, animationName, current.name, bubble?.kind ?? null);

  // The dog's *unbobbed* top edge, kept no higher than the nominal box's top
  // (`spriteLayout` has why): the bubble stays put while he wiggles, which is
  // what keeps the text readable through a pet. The animation and frame go with
  // it so the bubble can stay quiet about something the art is already saying
  // (`bubbleIsBakedIn`), and `decors` so it can stay quiet about something *this*
  // file is about to draw (`bubbleIsDrawnAsDecor`).
  const said = layoutBubble(layout.bubbleFloor, layout.pixelScale, animationName, current.name, decors);

  // Between the dog and the bubble: a `?` belongs in front of his ear and behind
  // anything he is saying. Empty on sheets without anchors. Left out under a
  // bubble that has come down over his box at the top of a work area: it would
  // cut the `?` in half or hide it (`bubbleBoxAt`). No bubble drawn, no change.
  if (decors.length > 0 && said?.lowered !== true) {
    drawDecorations(decors, animationName, current.name, current.frame, layout, mirrored, palette);
  }

  if (said !== null) paintBubble(said);

  if (debug) drawHitOutline(current.frame, layout, mirrored);
}

/**
 * The decoration sprites — the `?` and the `z z` — drawn by the app rather than
 * by the illustrator.
 *
 * Four properties, each of which is the reason for one line:
 *
 *  - **Never mirrored.** A `?` is a glyph; reversed it is not a question mark.
 *    Only its *anchor* flips, via `mirrorAnchorX`, so it moves to the other side
 *    of the dog's head and stays legible. That is the whole reason the flip is
 *    per-`renderFrame` rather than a transform over the entire paint.
 *  - **Positioned in whole sprite pixels.** The offset is `anchor * pixelScale`
 *    from the dog's own device origin, i.e. an exact multiple of the size one
 *    sprite pixel is being drawn at — so the glyph is locked to the dog's pixel
 *    grid at any device ratio, instead of drifting half a pixel against it. Both
 *    come from the dog's own `layout`, and the glyph is drawn at the same
 *    `pixelScale` as he is, so a capped or rounded dog keeps his `?` on his ear.
 *  - **Rides the bob.** `layout.device` already includes the pet wiggle, so the
 *    `?` bounces with the head it belongs to. (The bubble does not, on purpose.)
 *  - **Not in the hit mask.** `onInk` tests the dog's frame alone, so a click on
 *    the `?` passes through to whatever is behind. It is a thought, not a body
 *    part; a decoration that swallowed clicks would put an invisible 8x12 pad of
 *    dead screen above his ear.
 */
function drawDecorations(
  decors: readonly DecorName[],
  animationName: string,
  dogFrameName: string,
  dogFrame: Frame,
  layout: SpriteLayout,
  mirrored: boolean,
  palette: { name: string; colors: Palette }
): void {
  const loaded = sheet;
  if (ctx === null || loaded === null) return;

  const boxWidth = frameSize(dogFrame).width;
  const { device, pixelScale: pixel } = layout;

  for (const decor of decors) {
    for (const { anchor, frameName } of decorationPlacements(
      loaded, decor, animationName, dogFrameName
    )) {
      const frame = loaded.frames[frameName];
      if (frame === undefined) continue;
      const x = mirrored
        ? mirrorAnchorX(anchor.x, boxWidth, frameSize(frame).width)
        : anchor.x;

      ctx.save();
      ctx.translate(device.x + x * pixel, device.y + anchor.y * pixel);
      renderFrame(
        {
          frame,
          frameName,
          palette: palette.colors,
          paletteName: palette.name,
          scale,
          dpr,
          pixelScale: pixel,
          mirrored: false
        },
        ctx
      );
      ctx.restore();
    }
  }
}

/**
 * The universal speech or thought bubble, in the reserve above the dog.
 *
 * Everything is laid out in *device* pixels for the same reason the sprite is
 * (see the header): a fractional dpr multiplied into a CSS-pixel layout gives
 * uneven outline widths and blurry glyph edges, and pixel-art chrome cannot
 * absorb that. The layout is bounded by the part of the window that is on
 * screen (`onScreenSpan`), and the window cannot grow while a bubble is up, so
 * the text is wrapped to at most two lines and ellipsised beyond that
 * (`wrapBubbleText`).
 *
 * Silently draws nothing when there is not room for a single line: an empty
 * outlined box would look like a bug, while no bubble looks like no bubble. The
 * sleeping box has no reserve at all, which lands here as `floorDevice <= 0`.
 *
 * At the top of a work area the reserve is off it, and the box is laid out
 * from the area's top down, over the air above him and at most his ears
 * (`bubbleTop`, `bubbleBoxSpace`). Where not even one line fits that way — only
 * at Small on a 125 % or 150 % display — this is the "nothing" above.
 *
 * `floorDevice` is the device row the tail rests on, `spriteLayout`'s
 * `bubbleFloor`: the dog's unbobbed top as drawn, but never above the top of his
 * nominal box, so a dog drawn larger than nominal does not take the room main
 * reserved for the text. `pixelScale` is the device pixels one of his sprite
 * pixels is drawn at, for the rows of him a bubble at a top edge may cover.
 *
 * It also draws nothing when the decoration the bubble would be saying is
 * already on screen — either because an older sheet drew it into this frame
 * (`bubbleIsBakedIn`) or because `drawDecorations` draws it as a sprite
 * (`bubbleIsDrawnAsDecor`). Only
 * the drawing is skipped: the bubble is still live state in the behaviour
 * coordinator, so its ttl still runs, the head-tilt it holds is still held, and a
 * click still dismisses it. As soon as the loop moves off the decorated frame
 * (`sleep_0`, `sleep_1`) the bubble draws again, which is the point — the two
 * never appear at once, and neither is silently lost.
 *
 * The bubble itself is **never mirrored**: its text would come out backwards, and
 * its tail already points at the dog's centre, which does not move when he turns.
 *
 * **Two halves, layout and paint**, because the decorations are painted between
 * them and need the layout's answer first: `null` is every "draws nothing"
 * above, and `lowered` says the box has come down over the rows where they are
 * drawn (`bubbleBoxAt`).
 */
function layoutBubble(
  floorDevice: number,
  pixelScale: number,
  animationName: string | null,
  frameName: string | null,
  visible: readonly DecorName[]
): BubbleLayout | null {
  if (ctx === null || bubble === null) return null;
  if (floorDevice <= 0) return null;
  if (bubbleIsBakedIn(bubble.kind, animationName, frameName)) return null;
  if (bubbleIsDrawnAsDecor(bubble.kind, visible)) return null;
  const shape = bubbleShape(bubble.kind);

  const unit = Math.max(1, Math.round(dpr));
  const outline = 2 * unit;
  const padX = 3 * unit;
  const padY = 2 * unit;
  const tailStep = 2 * unit;
  const tailHeight = TAIL_STEPS * tailStep;

  const viewWidth = Math.round(window.innerWidth * dpr);
  // Bounded by the part of the window that is on screen, not by the window. The
  // widening for a bubble is symmetric and the window is clamped on the dog's
  // ink alone, so at the default bottom-right spot the widened window hangs off
  // the work area and a window-bounded box ran off the screen edge
  // (`onScreenSpan` has the whole story). Re-read on every paint — and a paint
  // is guaranteed whenever that reading changes under a bubble, which a paint
  // alone could not promise (`watchBubblePlacement` has why).
  const at = bubblePlacement();
  const span = onScreenSpan(at.x, at.width, at.areaX, at.areaWidth);
  // One unit of breathing room at the visible edges and above the dog.
  const minX = Math.round(span.left * dpr) + unit;
  const maxX = Math.min(viewWidth, Math.round(span.right * dpr)) - unit;
  const maxBoxWidth = maxX - minX;
  // The tail overlaps the box's bottom outline by exactly that outline.
  // At the top of a work area the reserve is above it (on the Mac, on the menu
  // bar): the box starts at the area's top instead and may come down over the
  // transparent rows above him and his ears (`bubbleTop`, `bubbleBoxSpace`).
  // `top` is 0 everywhere else, and nothing below changes for it.
  const top = Math.round(bubbleTop(at.y, at.height, at.areaY) * dpr);
  const inkTop = top > 0 ? Math.round((spriteRectWindow()?.y ?? 0) * dpr) : 0;
  const boxSpace = bubbleBoxSpace(
    top,
    floorDevice - unit - tailHeight + outline,
    inkTop,
    BUBBLE_EAR_ROWS * pixelScale
  );
  if (maxBoxWidth <= 2 * (outline + padX) || boxSpace <= 2 * (outline + padY)) return null;

  // Sized for reading, not for the dog: `bubbleFontPx` is 12 / 14 / 16 CSS px
  // at Small / Medium / Large, and the window's reserve above the sprite was
  // computed from the same function (`bubbleReservePx`), so the two cannot drift
  // into a bubble that does not fit the room reserved for it.
  const font = `${Math.round(bubbleFontPx(scale) * dpr)}px ${BUBBLE_FONT_STACK}`;
  ctx.font = font;
  // One column is an `M` — unless this text's glyphs are wider on average than
  // `displayColumns` counts them (a fallback face for Hindi), in which
  // case the wrap uses the wider figure and breaks earlier rather than overflow.
  const columns = displayColumns(bubble.text);
  const charWidth = Math.max(
    1,
    ctx.measureText('M').width,
    columns > 0 ? ctx.measureText(bubble.text).width / columns : 0
  );
  const lineHeight = Math.max(1, Math.round(Math.round(bubbleFontPx(scale) * dpr) * 1.2));

  const cols = Math.floor((maxBoxWidth - 2 * (outline + padX)) / charWidth);
  const rows = Math.floor((boxSpace - 2 * (outline + padY)) / lineHeight);
  if (cols < 1 || rows < 1) return null;

  const lines = wrapBubbleText(bubble.text, cols, Math.min(BUBBLE_MAX_LINES, rows));
  if (lines.length === 0) return null;

  // Measured, not counted. `charWidth` above is one `measureText('M')`, which is
  // exactly right for the *wrap* (it works in columns, by design) and only
  // approximately right for the *box*: the stacks in `BUBBLE_FONT_STACK` are not
  // all perfectly monospaced for `…`, `%` and digits, and the fallback at the
  // end of the stack need not be monospaced at all. `line.length * charWidth`
  // therefore mis-sized the bubble and mis-centred each line by a pixel or two —
  // visible on pixel-art chrome, and the reason a line could touch the outline.
  const widths = lines.map((line) => ctx.measureText(line).width);
  const widest = widths.reduce((most, width) => Math.max(most, width), 0);
  const boxWidth = Math.min(maxBoxWidth, Math.ceil(widest) + 2 * (outline + padX));
  const boxHeight = lines.length * lineHeight + 2 * (outline + padY);

  // Centred over the dog where it fits, pushed back inside the visible span
  // where it does not. The tail is drawn at `centre` clamped into the box, and
  // the dog's centre is always on screen, so it still points at him. His
  // centre is the window's plus `shift`, where he stands in the frame.
  const centre = bubbleCentreDevice(viewWidth, shift, dpr);
  const boxX = Math.max(minX, Math.min(Math.round(centre - boxWidth / 2), maxX - boxWidth));
  // Resting on the reserve, or started at the area's top; a box pushed down onto
  // his head has no tail, and one come down over his box no `?` (`bubbleBoxAt`).
  const { y: boxY, tail, lowered } = bubbleBoxAt(
    top,
    floorDevice - unit - tailHeight + outline,
    boxHeight,
    inkTop,
    tailHeight - outline
  );
  return {
    shape, font, lines, widths, boxX, boxY, boxWidth, boxHeight, lineHeight, centre, unit, tail, lowered
  };
}

/** What `layoutBubble` decided, in device pixels: all `paintBubble` needs. */
interface BubbleLayout {
  readonly shape: ReturnType<typeof bubbleShape>;
  readonly font: string;
  readonly lines: readonly string[];
  readonly widths: readonly number[];
  readonly boxX: number;
  readonly boxY: number;
  readonly boxWidth: number;
  readonly boxHeight: number;
  readonly lineHeight: number;
  readonly centre: number;
  readonly unit: number;
  readonly tail: boolean;
  /** The box is over the top rows of his box: no decorations under it. */
  readonly lowered: boolean;
}

/** Paint what `layoutBubble` laid out, over the dog and his decorations. */
function paintBubble(at: BubbleLayout): void {
  if (ctx === null) return;
  const { shape, lines, widths, boxX, boxY, boxWidth, boxHeight, lineHeight, centre, unit, tail } =
    at;
  const outline = 2 * unit;
  const padY = 2 * unit;
  const tailStep = 2 * unit;
  // Set here, not trusted across `drawDecorations`.
  ctx.font = at.font;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  // A hard offset shadow, not a blur: one pixel down-right, as pixel art does it.
  ctx.fillStyle = BUBBLE_SHADOW;
  ctx.fillRect(boxX + unit, boxY + unit, boxWidth, boxHeight);

  ctx.fillStyle = BUBBLE_OUTLINE;
  ctx.fillRect(boxX, boxY, boxWidth, boxHeight);
  ctx.fillStyle = BUBBLE_FILL;
  ctx.fillRect(boxX + outline, boxY + outline, boxWidth - 2 * outline, boxHeight - 2 * outline);

  if (tail && shape === 'thought') {
    drawThoughtTail(boxX, boxY + boxHeight, boxWidth, centre, unit, outline);
  } else if (tail) {
    drawBubbleTail(boxX, boxY + boxHeight, boxWidth, centre, unit, outline, tailStep);
  }

  ctx.fillStyle = BUBBLE_TEXT;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const x = Math.round(boxX + boxWidth / 2 - (widths[i] ?? 0) / 2);
    ctx.fillText(line, x, boxY + outline + padY + i * lineHeight);
  }
}

/** Two pixel-art thought dots, using the same vertical reserve as the speech tail. */
function drawThoughtTail(
  boxX: number,
  boxBottom: number,
  boxWidth: number,
  dogCentre: number,
  unit: number,
  outline: number
): void {
  const large = 4 * unit;
  const small = 3 * unit;
  const x = Math.max(
    boxX + outline,
    Math.min(dogCentre - Math.floor(large / 2), boxX + boxWidth - outline - large)
  );
  drawThoughtDot(x, boxBottom - outline, large, unit);
  drawThoughtDot(x + unit, boxBottom + 3 * unit, small, unit);
}

/** A hard-edged circular dot, made from rectangles so Canvas cannot anti-alias it. */
function drawThoughtDot(x: number, y: number, size: number, unit: number): void {
  if (ctx === null) return;
  ctx.fillStyle = BUBBLE_OUTLINE;
  ctx.fillRect(x + unit, y, size - 2 * unit, size);
  ctx.fillRect(x, y + unit, size, size - 2 * unit);
  ctx.fillStyle = BUBBLE_FILL;
  ctx.fillRect(x + unit, y + unit, Math.max(0, size - 2 * unit), Math.max(0, size - 2 * unit));
}

/**
 * A stepped tail under the bubble, pointing at the dog.
 *
 * Built from whole rectangles rather than a filled triangle: a diagonal path
 * would be anti-aliased, and a soft grey edge next to a hard 2 px outline is
 * immediately visible as wrong. Each step is drawn dark and then re-filled white
 * except for its right edge, which is what makes a staircase whose outside is
 * outlined and whose inside is the bubble's own white — including erasing the
 * box's bottom outline where the tail meets it.
 */
function drawBubbleTail(
  boxX: number,
  boxBottom: number,
  boxWidth: number,
  dogCentre: number,
  unit: number,
  outline: number,
  step: number
): void {
  if (ctx === null) return;
  const width = TAIL_STEPS * step;
  const x = Math.max(
    boxX + outline,
    Math.min(dogCentre - step, boxX + boxWidth - outline - width)
  );

  for (let i = 0; i < TAIL_STEPS; i++) {
    const stepWidth = (TAIL_STEPS - i) * step;
    const y = boxBottom - outline + i * step;
    ctx.fillStyle = BUBBLE_OUTLINE;
    ctx.fillRect(x, y, stepWidth, step);
    // The last step is solid outline — that is the tail's tip.
    if (i === TAIL_STEPS - 1) continue;
    ctx.fillStyle = BUBBLE_FILL;
    ctx.fillRect(x, y, Math.max(unit, stepWidth - outline), step);
  }
}

/**
 * `?debug=1`: a one-pixel box around the region that swallows clicks.
 *
 * Drawn around the *dilated* bounds of `hitMask`, because that is the real
 * clickable area — `isOpaqueAt` dilates outward, so a click up to
 * `HIT_DILATE_PX` sprite pixels outside the silhouette still lands on the dog.
 * An outline drawn at the tight mask bounds would understate the area it
 * exists to show.
 */
function drawHitOutline(
  frame: Frame,
  layout: SpriteLayout,
  mirrored: boolean
): void {
  if (ctx === null) return;
  const { width, height } = frameSize(frame);
  const tight = maskBounds(hitMask(frame), width, height);
  if (tight === null) return;
  // Mirrored when the dog is: this outline is a claim about where on the *screen*
  // clicks land, and an art-oriented one beside a flipped dog would make a
  // correct hit test look broken.
  const bounds = mirrored ? mirrorBounds(tight, width) : tight;

  // The dog's own layout, which `onInk` maps clicks through: an outline at the
  // nominal scale would disagree with both the drawing and the hit test
  // whenever `scale * dpr` is fractional (QA row 1.8).
  const { device, pixelScale: pixel } = layout;
  const d = HIT_DILATE_PX;

  ctx.strokeStyle = 'rgba(255, 0, 255, 0.9)';
  ctx.lineWidth = 1;
  ctx.strokeRect(
    device.x + (bounds.minX - d) * pixel - 0.5,
    device.y + (bounds.minY - d) * pixel - 0.5,
    (bounds.maxX - bounds.minX + 1 + 2 * d) * pixel + 1,
    (bounds.maxY - bounds.minY + 1 + 2 * d) * pixel + 1
  );
}

/* -------------------------------------------------------------- hit testing */

/**
 * Is the CSS-pixel point over opaque sprite pixels of the dog as he stands now?
 *
 * "As he stands" is `hitMask`: the frame on screen together with the rest of
 * its animation and his resting loop, so a blink under a resting cursor is not
 * a crossing.
 *
 * The **query** is mirrored, not the mask. The masks are cached by frame
 * identity (the unions by animation) and always in the art's orientation, so a
 * flipped dog is tested by reflecting the cursor's column into art coordinates
 * (`mirrorLogicalX`) and asking the same mask. Mirroring the mask instead would
 * mean a second cache, keyed by facing, that has to be proved identical to the
 * first — for a transform that is exact and costs one subtraction.
 *
 * The reflection happens *after* the `OFF_SPRITE` check, so an unusable
 * coordinate is rejected rather than folded back onto the sprite. A coordinate
 * that is merely just outside the frame (`-1`, or `width`) is mirrored honestly
 * and keeps its one pixel of grab slack on the correct side.
 *
 * The point is mapped through the layout the dog is *drawn* with — its CSS
 * origin and `cssScale`, the CSS width one sprite pixel actually has on screen —
 * not the nominal `scale` (QA rows 1.4/1.5 at 125 %, row 1.8). With the nominal
 * scale a click at 125 % Small landed on the sprite pixel 1.25 times further
 * from his top-left than the one under the cursor, so his far side and his feet
 * were click-through and the air beyond them was not.
 */
function onInk(x: number, y: number): boolean {
  // Nothing is drawn while a Size change has the picture blank
  // (`core/size-change`), so nothing is ink: the first blank paint's re-test
  // commits a leave, the window is click-through while he cannot be seen, and
  // no `hover:enter` goes out with a rect measured in a window that is about
  // to change size. The paint that draws him again re-tests and re-enters.
  if (sizeBlank !== null) return false;
  const current = currentFrame();
  if (current === null) return false;
  const { width, height } = frameSize(current.frame);
  const layout = spritePlacement(current.frame, lastBob);
  const raw = toLogical(x, layout.cssScale, layout.css.x);
  const ly = toLogical(y, layout.cssScale, layout.css.y);
  if (raw === OFF_SPRITE || ly === OFF_SPRITE) return false;
  const lx = mirroredNow() ? mirrorLogicalX(raw, width) : raw;
  return isOpaqueAt(hitMask(current.frame), width, height, lx, ly, HIT_DILATE_PX);
}

/**
 * The dog's **resting** pose: the first frame of the per-box, per-expression
 * loop, whatever is actually on screen at this instant.
 *
 * It exists for `spriteRectWindow` (the hover card's anchor, and the ink top a
 * bubble at a top edge is laid out against), and the reason is in that
 * function's comment. Read through `framesFor` like `currentFrame`, so a coat
 * with its own drawing of every frame is measured on its own pixels.
 */
function restingFrame(): Frame | null {
  const loaded = sheet;
  const palette = activePalette();
  if (loaded === null || palette === null) return null;
  const name = animationFor(loaded, palette.name, baseAnimationName())?.frames[0];
  if (name === undefined) return null;
  return framesFor(loaded, palette.name)[name] ?? null;
}

/**
 * The sprite's opaque bounds in *window* (client) coordinates, for placing the
 * hover panel beside it — and, its `y` only, for the bubble at the top of a work
 * area (`layoutBubble`: how far down the box may come, and whether it keeps its
 * tail). Main adds the window's position (`inkRectOnScreen` in
 * `core/interaction`); this never reads `window.screenX`/`screenY`.
 *
 * **Why not screen coordinates (0.2.8 QA, row 5.9h).** It used to add
 * `window.screenX`/`screenY` here, and those are not part of a resize in
 * Chromium: the new size arrives with the `resize` event and the new position
 * on a separate message, a beat later (`watchBubblePlacement` has the long
 * form). A bark widens the window symmetrically, so for that beat the rect was
 * the new layout against the old left edge — the card jumped sideways by the
 * whole widening (39 pt at Small, 62 at Medium) for 63–100 ms and snapped back.
 * The viewport size is what the layout below is computed from, so the rect and
 * that size always describe one window state; main checks the size against the
 * bounds it set and adds the position from the same read.
 *
 * Main cannot compute this: the window is mostly transparent padding plus a tall
 * bubble reserve, and which pixels are ink depends on the art. Measured from an
 * alpha mask (not the box, and not the dilated hit area) so the panel sits a
 * constant gap from the dog's outline at every size. `null` when there is
 * nothing drawn yet.
 *
 * **Measured on the resting pose, and with no bob — not on the frame showing.**
 * That is the 0.2.2 fix, and it is the whole reason `restingFrame` exists. This
 * used to measure `currentFrame()` at `lastBob`, which is honest about where the
 * ink is *right now* and completely wrong as an anchor: a bark, a blink, a
 * head-tilt and the pet wiggle all change the silhouette, so every one of them
 * moved the rect, `syncPanel` noticed the change and re-sent it, and main
 * re-placed the window. The owner's report was that the card "moves with the
 * animations… should be stuck in place, and not move back and forth". It was
 * tracking the dog frame by frame, which is a card that twitches while you are
 * trying to read four rows of numbers off it.
 *
 * The resting pose is stable across every animation and every frame of one, and
 * still changes for the things that genuinely should move the card: the window
 * being dragged, the size changing, the box changing, the dog turning round, or
 * the mood's own idle loop being a different drawing. The tight-gap property the
 * mask was chosen for survives, because the resting pose is the one the card is
 * beside for all but a second or two at a time.
 *
 * Mirrored with the dog, because the silhouette is not symmetric: his nose and
 * tail are at different distances from the box edges, so an art-oriented rect
 * would place the hover card a few pixels into a flipped dog on one side and a
 * gap too far from him on the other.
 */
function spriteRectWindow(): { x: number; y: number; width: number; height: number } | null {
  // The resting pose is the anchor; the frame on screen is only the fallback for
  // art whose base loop is missing, which is the same state `currentFrame`
  // already tolerates.
  const frame = restingFrame() ?? currentFrame()?.frame ?? null;
  if (frame === null) return null;
  const { width, height } = frameSize(frame);
  const tight = maskBounds(maskFor(frame), width, height);
  if (tight === null) return null;
  const bounds = mirroredNow() ? mirrorBounds(tight, width) : tight;

  // Bob 0, never `lastBob`: the pet wiggle is a 1 px dip that lasts 600 ms, and
  // a card that hopped with it would be the same bug in miniature.
  // The drawn layout's `cssScale`, not the nominal `scale`: the card sits a gap
  // from the ink on screen, and at a fractional scale factor the two differ by
  // up to a fifth of the dog (QA row 1.8).
  const { css, cssScale } = spritePlacement(frame, 0);
  return {
    x: Math.round(css.x + bounds.minX * cssScale),
    y: Math.round(css.y + bounds.minY * cssScale),
    width: Math.round((bounds.maxX - bounds.minX + 1) * cssScale),
    height: Math.round((bounds.maxY - bounds.minY + 1) * cssScale)
  };
}

/* --------------------------------------------------------------- hover panel */

/**
 * What main currently believes: whether the panel is wanted, and the last rect
 * and viewport sent, as one string.
 *
 * The viewport is part of the key, not just the payload: main drops a rect
 * measured against a viewport that is not the window's current size (a resize
 * it made after we measured), and this is what guarantees the re-send once the
 * `resize` lands — even for a resize that leaves the ink rect where it was.
 */
let panelWanted = false;
let panelKey: string | null = null;

/**
 * Keep main's idea of the hover state in step with ours.
 *
 * Separate from the click-through channel on purpose: `hit:set` must fire the
 * instant the cursor crosses the outline (it decides whether clicks land), while
 * the panel is a slower, cosmetic thing that also needs a *rect*. Suppressed
 * during a drag — the dog is moving under the cursor and a card following it
 * around would be in the way of the very gesture being made.
 *
 * Also re-sends when the rect moves while the panel is already up, which is what
 * makes a size change from the tray re-place the card instead of leaving it
 * floating away from the dog.
 */
function syncPanel(): void {
  const wanted = hover.inside && drag === null;
  if (!wanted) {
    if (!panelWanted) return;
    panelWanted = false;
    panelKey = null;
    void window.walder.hoverLeave();
    return;
  }

  const rect = spriteRectWindow();
  if (rect === null) return;
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const key = [rect.x, rect.y, rect.width, rect.height, viewport.width, viewport.height].join(' ');
  if (panelWanted && key === panelKey) return;
  panelWanted = true;
  panelKey = key;
  void window.walder.hoverEnter(rect, viewport);
}

/** Commit a hover decision: keep the state, and tell main only if asked to. */
function commit(decision: HoverDecision): void {
  hover = decision.state;
  if (decision.notify) void window.walder.setHit(hover.inside);
  syncPanel();
}

/**
 * The cursor as main last read it after moving the window, waiting for the
 * viewport to be the size it was measured in. `null` when there is none, or a
 * real pointer event has since said something fresher.
 */
let pendingCursor: HoverCursorPayload | null = null;

/**
 * Re-derive hover from main's reading of the cursor, once the layout it was
 * measured against is the one on screen.
 *
 * `hoverMove`, not `hoverRetest`: the point is new, and the whole fix is that
 * the cached one is not (`HoverCursorPayload` in `core/interaction`). A cursor
 * still on the ink keeps `inside` as it was, so nothing is sent and the card
 * never comes down. And a renderer that lost the hover to a leave the cursor
 * never made (row 3.17: seen after the menu opened under it; a `mouseleave`
 * by inference) gets it back: main sends a reading when the menu closes,
 * `inside` goes false -> true, and the enter goes out. Held until
 * `innerWidth`/`innerHeight` match the reading's, within a point
 * (`cursorFitsViewport`), because the ink
 * probe lays the sprite out from them: main sends before it resizes, so the
 * point usually arrives first, and the `resize` handler applies it before the
 * paint that re-tests. Not while hidden: a hidden dog's hover was dropped on
 * purpose (`visible` in `applyScene`) and must not come back on a resize.
 *
 * **Except a point outside the window, which is a leave, applied at once.**
 * That is what main's hover watchdog sends when Windows delivers no
 * `mouseleave` (`cursorOffWindow` in `core/interaction` has the story), and
 * it needs no layout: off the window is off the ink in any. Held for a matching
 * size instead, it could wait forever for a resize that never comes — a card
 * that never comes down, which is the bug. It is `hoverLeave` rather than `hoverMove` because
 * that is what it means: the same commit the missing `mouseleave` would have
 * made, cursor position forgotten, so no later retest can probe a point in a
 * window it no longer belongs to.
 */
function applyPendingCursor(): void {
  const at = pendingCursor;
  if (at === null || hidden) return;
  if (cursorOffWindow(at)) {
    pendingCursor = null;
    commit(hoverLeave(hover, drag !== null));
    return;
  }
  // Within a point, not exactly: the reading main sends when the menu closes
  // (row 3.17) has no resize after it to wait for (`SAME_WINDOW_SLACK_PX`).
  if (!cursorFitsViewport(at, { width: window.innerWidth, height: window.innerHeight })) return;
  pendingCursor = null;
  commit(hoverMove(hover, at.x, at.y, drag !== null, onInk));
}

/* -------------------------------------------------------------- event wiring */

function attachEvents(): void {
  const move = (x: number, y: number): void => {
    // A real pointer event is fresher than any reading main sent before it.
    pendingCursor = null;
    commit(hoverMove(hover, x, y, drag !== null, onInk));
  };

  // Both event families: forwarded mouse messages (what `forward: true` delivers
  // while the window is click-through) surface as mouse events, and pointer
  // events are what give us capture during a drag. `hoverMove` only notifies on a
  // change, so hearing about the same move twice is free.
  window.addEventListener('mousemove', (event) => move(event.clientX, event.clientY));
  window.addEventListener('pointermove', (event) => {
    if (dragShouldEnd(event.buttons, drag !== null)) {
      // The release was lost (`dragShouldEnd` has the 0.2.8 report): end the
      // drag here instead of moving the window to a cursor nobody is holding.
      stopDrag(event.pointerId, false);
      commit(hoverMove(hover, event.clientX, event.clientY, false, onInk));
      return;
    }
    if (drag !== null) {
      const step = dragTo(drag, event.screenX, event.screenY);
      drag = step.state;
      // Still record the position: `endDrag` re-derives hover from it.
      commit(hoverMove(hover, event.clientX, event.clientY, true, onInk));
      void window.walder.dragMove(step.dxScreen, step.dyScreen);
      // A move fires no `resize`, and in still mode nothing else repaints, so a
      // bubble dragged towards a screen edge would keep the layout it had at the
      // old position. Coalesced into the next frame, so this is free.
      requestPaint();
      return;
    }
    move(event.clientX, event.clientY);
  });

  // Leaving the window can never leave the dog holding clicks hostage.
  const leave = (): void => {
    commit(hoverLeave(hover, drag !== null));
  };
  document.documentElement.addEventListener('mouseleave', leave);
  document.documentElement.addEventListener('pointerleave', leave);

  /**
   * End the drag in flight, every way one can end. `asPet` only for a release
   * that was heard and stayed inside the click slop; a cancelled or lost
   * release is a drag end and nothing else.
   */
  const stopDrag = (pointerId: number, asPet: boolean): void => {
    if (drag === null) return;
    try {
      canvas?.releasePointerCapture(pointerId);
    } catch {
      // Already released, or never captured.
    }
    drag = null;
    void window.walder.dragEnd();
    if (!asPet) return;
    petStartedAt = performance.now();
    requestPaint();
    void window.walder.pet();
  };

  window.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    // Re-test rather than trusting the cached verdict: the frame may have
    // advanced since the last move, and a click on a transparent pixel must not
    // start a drag.
    if (!onInk(event.clientX, event.clientY)) return;
    event.preventDefault();
    drag = dragBegin(event.screenX, event.screenY, event.pointerId);
    // Main hides the panel on `drag:start`; mirror that here so our idea of its
    // state matches, and a re-enter is sent when the drag ends.
    panelWanted = false;
    panelKey = null;
    // Capture keeps move/up coming even if the cursor slips outside the window
    // (which happens once a drag is clamped at a screen edge).
    try {
      canvas?.setPointerCapture(event.pointerId);
    } catch {
      // Capture is a nicety; the drag still works without it.
    }
    void window.walder.dragStart();
  });

  // A heard release: a pet if it stayed inside `CLICK_SLOP_PX`, a drag otherwise.
  window.addEventListener('pointerup', (event) => {
    if (drag === null) return;
    stopDrag(event.pointerId, isClick(drag));
    // The window stopped moving, so the hover state is meaningful again.
    commit(hoverMove(hover, event.clientX, event.clientY, false, onInk));
  });
  // The OS or the browser took the pointer away. It was not let go of on the
  // dog, so whatever it was it is not a pet — it used to be one, by going
  // through the same handler as `pointerup`.
  window.addEventListener('pointercancel', (event) => {
    if (drag === null) return;
    stopDrag(event.pointerId, false);
    commit(hoverMove(hover, event.clientX, event.clientY, false, onInk));
  });
  // A drag cannot outlive the window losing the pointer altogether: a release
  // made while the window is blurred or hidden is never delivered here, and
  // without these the dog would be stuck to the cursor when he came back. No
  // event position to re-derive hover from, so it is re-tested where the
  // cursor was last seen.
  const abandonDrag = (): void => {
    if (drag === null) return;
    stopDrag(drag.pointerId, false);
    commit(hoverRetest(hover, false, onInk));
  };
  window.addEventListener('blur', abandonDrag);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') abandonDrag();
  });

  window.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    if (!onInk(event.clientX, event.clientY)) return;
    void window.walder.openMenu();
  });

  window.addEventListener('resize', () => {
    // A size change moves the sprite within the window, so the cursor may now be
    // on ink (or off it) without having moved at all. A resize is also how a dpr
    // change usually surfaces, so re-read it here too.
    syncDpr();
    // Before the paint below re-tests: if main moved the window under a still
    // cursor, its reading of where the cursor now is replaces the stale point.
    applyPendingCursor();
    needsHitTest = true;
    requestPaint();
  });

  // Nothing here is selectable or draggable as content; suppress the native
  // behaviours that would otherwise fight the mascot drag.
  window.addEventListener('dragstart', (event) => event.preventDefault());
  window.addEventListener('selectstart', (event) => event.preventDefault());
}

/* --------------------------------------------------------------------- dpr */

/**
 * Watch for a device-pixel-ratio change (dragging the dog between a Retina and a
 * non-Retina monitor, or the user changing the scaling) with a media query rather
 * than by polling `devicePixelRatio` on every frame — polling is precisely the
 * per-frame wakeup this loop exists to avoid. The query matches only the current
 * ratio, so any change fires it.
 */
let dprQuery: MediaQueryList | null = null;

function syncDpr(): boolean {
  const ratio = window.devicePixelRatio || 1;
  if (ratio === dpr) return false;
  dpr = ratio;
  watchDpr();
  return true;
}

function onDprChange(): void {
  if (!syncDpr()) return;
  requestPaint();
}

function watchDpr(): void {
  dprQuery?.removeEventListener('change', onDprChange);
  dprQuery = window.matchMedia(`(resolution: ${dpr}dppx)`);
  dprQuery.addEventListener('change', onDprChange);
}

/* ----------------------------------------------------------------- animation */

let timer: ReturnType<typeof setTimeout> | null = null;
let rafHandle = 0;

/** Paint on the next frame. Coalesces: several requests before a paint are one. */
function requestPaint(): void {
  if (rafHandle !== 0) return;
  rafHandle = requestAnimationFrame(paint);
}

/**
 * Advance the animation to `now`.
 *
 * The arithmetic itself is `advanceFrames` in `core/anim-schedule.ts` — pure,
 * unit-tested, and shared with the animation gallery so that what the owner
 * approves there is timed by the same code that runs on his desktop. This is the
 * stateful wrapper around it, plus the one thing that is specific to the live
 * mascot: slipping a blink or an ear-flick between idle laps.
 */
function advance(now: number): { changed: boolean; finished: boolean } {
  const animation = currentAnimation();
  if (animation === null) return { changed: false, finished: false };

  /*
   * Still mode: no frame ever steps, but a one-shot still has to *end*.
   *
   * Reporting `finished` is what makes the gesture arrive as a single change of
   * picture rather than being dropped: `paint` calls `onPlayFinished`, which
   * runs the queue and then honours the `then` exactly as it would have after
   * the last frame's duration. A `hold` (which the art asks for on `tilt` and
   * `perk`) therefore parks on the pose that belongs with the bubble, and an
   * `idle` releases to the base loop at frame 0. Both are still pictures.
   *
   * With nothing playing there is nothing to end, and the clock is put back to
   * frame 0 — the resting pose every loop is drawn from. Not while a parked
   * pose is up: `playing !== null` with `playSettled` is a `hold`, and frame 0
   * of `tilt` is a dog who is no longer listening.
   */
  if (still()) {
    if (playing !== null && !playSettled) {
      clock = settledClock(timingOf(animation));
      return { changed: true, finished: true };
    }
    if (playing === null && clock !== FRESH_CLOCK) {
      clock = FRESH_CLOCK;
      return { changed: true, finished: false };
    }
    return { changed: false, finished: false };
  }

  const step = advanceFrames(clock, timingOf(animation), now);
  clock = step.clock;

  // A completed lap of the *base* idle loop is the moment an interjection can
  // go in. Only the base loop: an interjection over an override would fight
  // with it. WHICH interjection is the loop's own business now — `canInterject`
  // and `idleExtras` derive the names from it (`idle_worried` -> `blink_worried`),
  // so a worried dog blinks worried and `sleep`/`out`/`confused` are excluded by
  // not being idle loops at all.
  const base = currentAnimationName();
  if (step.wrapped && playing === null && canInterject(base, hasAnimation)) {
    // `step.laps`, not "one": a late wake catches up through several laps in a
    // single call, and counting them as one drifts the ear-flick's every-fourth
    // cadence out a little further with every hesitation the machine has.
    const decision = onIdleLoop(idle, sheetIdleExtras(base), now, Math.random, step.laps);
    idle = decision.state;
    if (decision.play !== null) {
      // biome-ignore lint/suspicious/noThenProperty: `then` names the follow-on animation; the object is never awaited
      startPlay({ animation: decision.play, then: 'idle' });
      return { changed: true, finished: false };
    }
  }

  return { changed: step.changed, finished: step.finished };
}

/** Does the loaded sheet carry this animation? */
function hasAnimation(name: string): boolean {
  return activeAnimation(name) !== undefined;
}

/** What the loaded sheet offers in the way of interjections for one idle loop. */
function sheetIdleExtras(baseAnimation: string): IdleExtras {
  return idleExtras(baseAnimation, hasAnimation);
}

/**
 * When the picture can next change on its own, or `null` for "not until
 * something happens" — which is the state a parked one-shot animation with no
 * pet in flight sits in, at zero wakeups.
 */
function nextWakeAt(now: number): number | null {
  // Still mode, in one line: the picture never changes on its own, so there is
  // nothing for a timer to wake up for. Everything that can still change it —
  // an expression, a bubble, a `play` — arrives as an event and paints itself.
  if (still()) return null;
  let at: number | null = null;
  const bid = (t: number): void => {
    if (at === null || t < at) at = t;
  };

  const animation = currentAnimation();
  if (animation !== null) {
    const due = nextFrameDueAt(clock, timingOf(animation), now);
    if (due !== null) bid(due);
  }

  if (petStartedAt !== 0) {
    const elapsed = Math.max(0, now - petStartedAt);
    const step = Math.floor(elapsed / PET_STEP_MS) + 1;
    bid(Math.min(petStartedAt + step * PET_STEP_MS, petStartedAt + PET_MS));
  }

  return at;
}

/** Arm the single timer for the next state change, replacing any pending one. */
function scheduleWake(): void {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  // Nothing is on screen to animate, so nothing is worth a wakeup. `requestPaint`
  // is deliberately *not* gated the same way: a paint keeps the cached state
  // (frame, bob, hit mask) consistent, and it costs one frame rather than a
  // repeating timer.
  if (hidden) return;
  const now = performance.now();
  const at = nextWakeAt(now);
  if (at === null) return;
  timer = setTimeout(
    () => {
      timer = null;
      requestPaint();
    },
    Math.max(0, Math.ceil(at - now))
  );
}

/**
 * Where the window sits on its work area, as the bubble layout reads it: the
 * window's x, y, width and height and the area's x, y and width, CSS pixels.
 * `availLeft` and `availTop` are non-standard, hence the local type; Chromium
 * has them, and 0 is right for a primary display on its own with nothing along
 * its top. The y half is for `bubbleTop`, and lags a move exactly as x does.
 *
 * **`outerWidth`, not `innerWidth`, beside `screenX`.** The two halves of a
 * position must come from the same window state, or the span is the old x
 * against the new width (or the reverse) and is wrong by the whole change in
 * widening. In Chromium `screenX` and `outerWidth` are both read off the one
 * window rect the browser pushes with every move, while `innerWidth` is the
 * viewport, which arrives with the `resize` event on a different message — the
 * very split `watchBubblePlacement` describes. The window is frameless, so the
 * two widths are the same number once both have landed; `innerWidth` is the
 * fallback only for a window whose rect has not arrived at all (`0`). If one
 * half still lands first, the poll sees the key change and lays out again.
 */
function bubblePlacement(): {
  x: number;
  y: number;
  width: number;
  height: number;
  areaX: number;
  areaY: number;
  areaWidth: number;
} {
  const avail = window.screen as Screen & { availLeft?: number; availTop?: number };
  if (windowTold !== null && toldLanded(liveWindowRect(), windowTold)) windowTold = null;
  return {
    ...placementSince(liveWindowRect(), windowTold),
    areaX: avail.availLeft ?? 0,
    areaY: avail.availTop ?? 0,
    areaWidth: avail.availWidth
  };
}

/** The window's rect as Chromium has it now, CSS pixels (`bubblePlacement` has why `outer`). */
function liveWindowRect(): Rect {
  return {
    x: window.screenX,
    y: window.screenY,
    width: window.outerWidth || window.innerWidth,
    height: window.outerHeight || window.innerHeight
  };
}

/**
 * Where main last said it put the window, and the live reading when it said
 * so: `bubblePlacement` takes main's word for each field Chromium has not
 * updated since (`placementSince`). `null` until main resizes the window.
 */
let windowTold: { told: Rect; seen: Rect } | null = null;

/** `bubblePlacement` as one comparable string. */
function placementKey(): string {
  const at = bubblePlacement();
  return `${at.x} ${at.y} ${at.width} ${at.height} ${at.areaX} ${at.areaY} ${at.areaWidth}`;
}

/**
 * How often a bubble that is up re-checks where the window is. A quarter of a
 * second is short enough that a box laid out against a stale position is gone
 * before anyone reads it, and the check itself is seven property reads and a
 * string compare — it paints only when the answer changed.
 */
const BUBBLE_PLACEMENT_POLL_MS = 250;

/** `placementKey()` as of the last paint: what the bubble on screen was laid out against. */
let paintedPlacement = '';
let placementPoll: ReturnType<typeof setInterval> | null = null;

/**
 * Keep the bubble laid out against where the window *is*, not where it was at
 * the last paint.
 *
 * **Why a paint is not enough (0.2.8 QA, row 7a.3).** `layoutBubble` re-reads
 * `window.screenX` every time it runs, but in Chromium that value is not part of
 * the resize: the new size arrives with the `resize` event, and the new screen
 * position arrives separately (the browser throttles those updates to one in
 * flight at a time, so two back-to-back moves can land a beat after the size),
 * and it arrives *with no event at all*. On first launch the pet that dismisses
 * the intro bubble moves the window twice in one tick — 308 → 88 → 202 px wide,
 * x 1514 → 1624 → 1567 — and the `resize` paint for the hooks notice still saw
 * the intro bubble's x, 1514. From there the 202 px window looked entirely on
 * screen, so the notice was laid out on one line centred over the dog, and the
 * real window, which ends at 1769 on a 1728-pt screen, cut it after
 * `Install Claude Code h`. The correct x came in a moment later, but the notice
 * holds the perk pose, which arms no timer (`nextWakeAt`), and still mode arms
 * none either, so nothing ever painted again: the cut stayed for minutes. An
 * ordinary launch moves the window once, the position lands before the paint,
 * and the same notice wraps to two lines.
 *
 * So while a bubble is up, a slow poll compares the reading with the one the
 * last paint used and asks for one paint when they differ. It covers every way
 * the position can change without an event — the late update above, a resize
 * whose position landed after its paint, a work area that changed under the dog
 * — and it stops itself the moment the bubble goes or the dog hides, so a dog
 * with nothing to say is still at zero wakeups.
 *
 * Since Mac QA 2026-11-20 main also sends the bounds after every resize
 * (`CH.windowBounds`, `placementSince`): the poll alone left a bark's first
 * frame laid out against the old narrow window until the next bark frame,
 * the text wrapped on two lines for 85-100 ms at Small. Moves (a drag) are
 * still not sent; the poll stays for those and for a work area that changes.
 * Since the fixed frame no bark, box or `…zzz` resizes the window at all, so
 * the bounds arrive only from a Size change. Where he stands in the frame
 * (`shift`) arrives on `mode:set`.
 */
function watchBubblePlacement(): void {
  if (bubble === null || hidden || placementPoll !== null) return;
  placementPoll = setInterval(() => {
    if (bubble === null || hidden) {
      if (placementPoll !== null) clearInterval(placementPoll);
      placementPoll = null;
      return;
    }
    if (placementKey() !== paintedPlacement) requestPaint();
  }, BUBBLE_PLACEMENT_POLL_MS);
}

/* -------------------------------------------------------------- size change */

/**
 * The Size change this window is painting nothing for, or `null` when it
 * draws normally. Windows and macOS — main sends `size:change` nowhere else, so
 * on Linux this stays `null` and none of the code below ever runs.
 * `core/size-change` has the whole story and every decision; this file only
 * carries the state between calls, arms the timer and does the sending.
 */
let sizeBlank: SizeBlank = null;
/** The `SIZE_BLANK_MAX_MS` ceiling on the blank in flight, if one is armed. */
let sizeBlankCap: ReturnType<typeof setTimeout> | null = null;

/**
 * Main said something about a Size change: "paint nothing from now on", sent
 * before it resizes the window, or "resized: this scale, from this size to
 * that one", sent after — and sent again, with the size the window has by
 * then, when a bubble or a box change resizes it once more before he is
 * drawn. Each replaces what the paints are compared with.
 *
 * A new blank arms the ceiling on it. A `setTimeout`, not a count of frames:
 * it has to run out even if nothing is painting, and still mode arms no
 * animation timer at all. It is cleared and re-armed only by a blank for a
 * newer change; `resized` leaves it running, so one change can keep him off
 * screen for `SIZE_BLANK_MAX_MS` and no longer.
 *
 * `needsHitTest` either way: going blank takes the ink from under a cursor
 * that has not moved, and `resized` is about to put it back somewhere else.
 */
function onSizeChange(raw: unknown): void {
  const step = onSizeMessage(sizeBlank, raw);
  sizeBlank = step.state;
  if (step.armTimeoutForId !== null) {
    const id = step.armTimeoutForId;
    if (sizeBlankCap !== null) clearTimeout(sizeBlankCap);
    sizeBlankCap = setTimeout(() => onSizeBlankExpired(id), SIZE_BLANK_MAX_MS);
  }
  if (!step.repaint) return;
  needsHitTest = true;
  requestPaint();
}

/**
 * The ceiling ran out: no paint matched in time (the `resized` message was
 * lost, or the viewport never became the one it named), so draw him anyway —
 * at worst out of place for a frame, never gone with nothing left to click.
 * Main is told, with the viewport he is drawn in, so the log shows which.
 */
function onSizeBlankExpired(id: number): void {
  sizeBlankCap = null;
  const step = onSizeTimeout(sizeBlank, id);
  sizeBlank = step.state;
  if (step.shownId === null) return;
  needsHitTest = true;
  requestPaint();
  void window.walder.sizeReport({
    phase: 'shown',
    id: step.shownId,
    matched: false,
    width: window.innerWidth,
    height: window.innerHeight
  });
}

/** One repaint. Only ever called through `requestAnimationFrame`. */
function paint(): void {
  rafHandle = 0;
  const now = performance.now();

  const step = advance(now);
  let changed = step.changed;
  // An override that has run its course either starts the queued animation or
  // releases back to the normal loop; both change the picture.
  if (step.finished && onPlayFinished()) {
    changed = true;
    // A queued follow-up ("wake, then bark") has just been started on a fresh
    // clock. Under still mode nothing will wake us to settle it — `nextWakeAt`
    // answers null — so ask for the one more paint that ends it, or the dog
    // would sit on the first frame of the second animation.
    if (still() && playing !== null && !playSettled) requestPaint();
  }

  const bob = bobAt(now);
  if (bob !== lastBob) {
    lastBob = bob;
    changed = true;
  }

  // A Size change on Windows or macOS (`core/size-change`): is this paint blank, and
  // what does it owe main? Asked before anything is drawn and before `retest`
  // is read, with exactly what `draw` is about to use in this same task —
  // `scale` as `applyMode` last set it, and the viewport `resizeCanvas` sizes
  // the canvas from — so the paint that is judged is the paint that is made.
  const size = onSizePaint(sizeBlank, scale, window.innerWidth, window.innerHeight);
  sizeBlank = size.state;
  if (size.shownId !== null) {
    // He is drawn again in this paint: the ceiling has nothing left to end,
    // and the re-test below must see his ink where it now is.
    if (sizeBlankCap !== null) clearTimeout(sizeBlankCap);
    sizeBlankCap = null;
    needsHitTest = true;
  }

  const retest = changed || needsHitTest;
  needsHitTest = false;

  paintedPlacement = placementKey();
  draw(lastBob, size.blank);
  // More blank frames are owed before main may resize: one a frame, whether or
  // not anything else is animating. `rafHandle` was cleared above, so this
  // schedules the next frame rather than coalescing into this one.
  if (size.repaint) requestPaint();
  if (size.ackId !== null) void window.walder.sizeReport({ phase: 'blank', id: size.ackId });
  if (size.shownId !== null) {
    void window.walder.sizeReport({
      phase: 'shown',
      id: size.shownId,
      matched: true,
      width: window.innerWidth,
      height: window.innerHeight
    });
  }
  watchBubblePlacement();

  // A new frame can have a different silhouette, and a resize moves the sprite —
  // either way the click-through state must be re-derived for a cursor that has
  // not moved.
  if (retest) commit(hoverRetest(hover, drag !== null, onInk));

  scheduleWake();
}

/* ---------------------------------------------------------------------- boot */

/**
 * Which way to look, from main.
 *
 * `needsHitTest` because a mirror moves the ink under a cursor that has not
 * moved: the dog's nose is now where his tail was, so the click-through verdict
 * and the hover panel's anchor both have to be re-derived even though nothing
 * about the animation changed. Validated with `isFacing` like every other
 * cross-process value; a junk payload leaves him as he was.
 */
function applyFacing(next: unknown): void {
  if (!isFacing(next) || next === facing) return;
  facing = next;
  needsHitTest = true;
  requestPaint();
}

function applyMode(mode: ModePayload): void {
  if (Number.isFinite(mode.scale) && mode.scale > 0) scale = mode.scale;
  if (Number.isFinite(mode.shift)) shift = mode.shift;
  // State, not an edge, for the same reason `hidden` is one — see `ModePayload`.
  if (mode.still !== stillSetting) {
    stillSetting = mode.still;
    onStillChanged();
  }
  // Carried by `mode` so the first paint is already the right way round.
  applyFacing(mode.facing);
  const nextBox = sheet?.boxes[mode.box] === undefined ? 'stand' : mode.box;
  if (nextBox !== box) {
    box = nextBox;
    // The posture is part of the label ('Lying down.'), and no `expression`
    // event follows a box change to rebuild it (2026-11-13).
    syncLabel();
    // Frames belong to a box, and the window has just been resized around the
    // new one: an override that was mid-play in the other box would be drawn at
    // the wrong size. The coordinator always sends `mode` before the `play` that
    // belongs with it, so the right animation arrives immediately after this.
    releasePlay();
    clock = FRESH_CLOCK;
  }
  needsHitTest = true;
  requestPaint();
  /*
   * Presence, through the same code path as the scene event.
   *
   * `mode` carries it because a `visible` event is an *edge*: the very first one
   * of a run is emitted synchronously inside `createBehaviour`, before this page
   * exists, so a Walder launched with the hide-when-idle mode on never heard
   * about it and kept animating an invisible dog at full cadence for the whole
   * session (`backgroundThrottling: false`). `applyScene` is idempotent about
   * this — it returns immediately when nothing changed — so repeating it on
   * every `mode:set` costs nothing, and it covers a renderer rebuilt after a
   * crash too, which pulls this through `settings:get`.
   *
   * Last, after the box: the animation `applyScene` restarts on becoming visible
   * belongs to the box this call has just set.
   */
  applyScene({ type: 'visible', shown: !mode.hidden });
}

/**
 * Rebuild what a screen reader is told the canvas is a picture *of*.
 *
 * Every fact it names can change on its own — the mood on a poll, the number on
 * a poll, the bubble on a bark — so it is rebuilt from all three rather than
 * appended to. The sentence itself is `dogLabel` in `core/a11y-text.ts`: this
 * file cannot be tested, and the words are the part worth pinning.
 */
function syncLabel(): void {
  canvas?.setAttribute('aria-label', dogLabel(expression, lastPct, bubble?.text ?? null, box));
}

/**
 * One behaviour event.
 *
 * `mode` is deliberately absent: a box change is a window resize, so main
 * performs it and the renderer hears about it on `mode:set` (which also carries
 * the scale). Everything else is cosmetic and lands here.
 */
function applyScene(event: ScenePayload): void {
  switch (event.type) {
    case 'expression':
      if (event.expression === expression) return;
      expression = event.expression;
      syncLabel();
      // A different animation means a different frame list: restart rather than
      // indexing into the new one at the old frame's position. Only the base
      // loop depends on the expression: an override's frames do not, and
      // resetting under a parked pose drew its frame 0 in still mode
      // (2026-11-13); `releasePlay` resets the clock when the override ends.
      if (playing === null) clock = FRESH_CLOCK;
      needsHitTest = true;
      requestPaint();
      return;

    case 'bubble': {
      const cleared = event.kind === 'none' || event.text.length === 0;
      bubble = cleared ? null : { text: event.text, kind: event.kind };
      syncLabel();
      // `textContent`, never `innerHTML`: a bubble is provider-shaped text (a
      // bucket label, a provider's own message) and the live region is the one
      // place in this window where a string becomes DOM.
      if (say !== null) say.textContent = bubble?.text ?? '';
      // Not on a replay: `resync` re-sends the bubble after a renderer reload,
      // and the threshold it announced has already been heard.
      if (!cleared && event.replay !== true && shouldPlayBark(event.kind, barkSound)) playBark();
      // The bubble is the reason a held pose is held: the `?` coming down or the
      // perk being clicked away is what lets the head straighten and the ears drop.
      if (cleared) releaseHeldPose();
      requestPaint();
      return;
    }

    case 'play':
      onPlay(event.animation, event.then);
      return;

    case 'visible': {
      const nextHidden = !event.shown;
      if (nextHidden === hidden) return;
      hidden = nextHidden;
      if (hidden) {
        // Stop the animation timer — `scheduleWake` clears the pending one and,
        // now that `hidden` is set, arms no replacement.
        scheduleWake();
        // And drop the hover state: the window is gone, so main must be told the
        // cursor is no longer on ink (or clicks would keep landing on nothing)
        // and the card must come down. No `mouseleave` will arrive to do it.
        commit(hoverLeave(hover, drag !== null));
        return;
      }
      // Back on screen: restart the animation from frame one rather than
      // resuming a lap that ran, invisibly, for the whole time he was away.
      clock = FRESH_CLOCK;
      needsHitTest = true;
      requestPaint();
      return;
    }

    default:
      return;
  }
}

async function boot(): Promise<void> {
  if (canvas === null || ctx === null) {
    rerror('overlay canvas missing; nothing will be drawn');
    return;
  }

  window.walder.onSheet((payload) => {
    setSheet(payload.sheet);
    clock = FRESH_CLOCK;
    // Whether there is a blink or an ear-flick to slip in at all is the art's
    // decision, so the interjection state is rebuilt with every sheet.
    idle = initIdle(sheetIdleExtras(baseAnimationName()), performance.now());
    needsHitTest = true;
    requestPaint();
  });
  window.walder.onMode(applyMode);
  window.walder.onPalette((payload) => {
    paletteRequest = payload;
    requestPaint();
  });
  window.walder.onHitResync(() => {
    commit(hoverResync(hover, onInk));
  });
  window.walder.onHoverCursor((payload) => {
    const parsed = parseHoverCursorPayload(payload);
    if (parsed === null) return;
    pendingCursor = parsed;
    // Applies now if the viewport is already that size — a move with no
    // resize, or a resize that landed first — else on the `resize` event.
    applyPendingCursor();
  });
  window.walder.onWindowBounds((payload) => {
    // The same shape as a cursor reading: four finite numbers, a positive size.
    const told = parseHoverCursorPayload(payload);
    if (told === null) return;
    windowTold = { told, seen: liveWindowRect() };
    requestPaint();
  });
  window.walder.onFacing((payload) => {
    applyFacing(payload.facing);
  });
  window.walder.onSizeChange(onSizeChange);
  // Validated like `cardSize` and `resetStyle` on the panel: main is not an
  // attacker, but a sound that plays on truthiness is not a setting.
  window.walder.onBarkSound((payload) => {
    const parsed = parseBarkSoundPayload(payload);
    if (parsed !== null) barkSound = parsed.barkSound;
    primeBark();
  });
  // The snapshot's own face is what a *restored* snapshot carries, before the
  // behaviour coordinator has run at all; a live poll also produces an
  // `expression` scene event, and the two always agree because both come from
  // `expressionFor` over the same buckets.
  window.walder.onUsage((snapshot) => {
    // The number the label quotes is the one the face is about — Claude's
    // 5-hour window, `pctForFace`, and not whichever row happens to be worst.
    lastPct = pctForFace(snapshot.buckets);
    applyScene({ type: 'expression', expression: snapshot.expression });
    // Unconditional, unlike the scene event above: the percentage moves on every
    // poll while the mood sits in the same band for hours.
    syncLabel();
  });
  window.walder.onScene(applyScene);

  attachEvents();
  watchDpr();
  reduceMotion.addEventListener('change', onStillChanged);
  syncLabel();
  requestPaint();

  // Ask rather than wait: this removes the race between the page finishing load
  // and main deciding to push.
  const settings = await window.walder.getSettings();
  if (settings === null) {
    rerror('settings:get was refused; the overlay has no sheet');
    return;
  }
  setSheet(settings.sheet);
  idle = initIdle(sheetIdleExtras(baseAnimationName()), performance.now());
  paletteRequest = settings.palette;
  barkSound = settings.barkSound;
  primeBark();
  if (settings.usage !== null) {
    expression = settings.usage.expression;
    lastPct = pctForFace(settings.usage.buckets);
  }
  syncLabel();
  applyMode(settings.mode);
}

void boot();
