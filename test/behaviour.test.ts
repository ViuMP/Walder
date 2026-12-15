/**
 * The behaviour coordinator: what Walder does, and in which order.
 *
 * Four sources want the dog's attention — usage thresholds, Claude Code hooks,
 * the owner's clicks, and a fullscreen video — and the whole value of this class
 * is that they cannot contradict each other. So the tests are written as
 * *sequences*, not as unit assertions on single calls: the interesting bugs are
 * all "a perk arrived while a bark was up", "a pet dismissed the bark and the
 * dog forgot to go back to sleep", "the wake fired but the window was still the
 * tiny one".
 *
 * Three invariants are asserted throughout, because breaking any of them is
 * invisible on screen until it is not:
 *  - `mode` and `expression` are never emitted twice in a row with the same
 *    value (a `mode` is a window resize);
 *  - `visible` likewise — it is an *edge*, and a duplicate would either hide an
 *    already-hidden window or, worse, re-show a deliberately hidden one;
 *  - `mode` always precedes the `play` that belongs with it, so a stand-box
 *    animation never starts while the window is still sleep-sized.
 */
import { describe, expect, it } from 'vitest';
import {
  ANIM_SLEEP_PET,
  Behaviour,
  HOOK_GRACE_MS,
  LINGER_MS,
  SLEEP_PET_TTL_MS,
  WAITING_STALE_MS,
  type HookKind,
  type SceneEvent
} from '../src/core/behaviour';
import {
  CODEX_HOOKS_MISSING_TEXT,
  HOOKS_MISSING_TEXT,
  HOOKS_OUTDATED_TEXT,
  hookNoticesAnsweredBy,
  INTRO_HELLO_TEXT,
  INTRO_LOGIN_TEXT,
  type HookSource
} from '../src/core/bubble';
import type { Bucket } from '../src/core/buckets';
import type { ServiceName } from '../src/core/services';
import { STRINGS } from '../src/core/strings';
import { UP_TO_DATE_TEXT } from '../src/core/update-check';
import { expressionForBuckets, type UsageSnapshot } from '../src/core/usage';
import { playOutcome, resolveThen, settledClock, timingOf } from '../src/core/anim-schedule';
import type { Animation } from '../src/sprites/types';
import shipped from '../src/sprites/walder.json';

const T0 = Date.parse('2026-09-08T12:00:00.000Z');

function bucket(
  id: string,
  label: string,
  pct: number | null,
  priority = 0,
  service: ServiceName = 'claude'
): Bucket {
  return {
    id,
    service,
    key: id.split('.')[1] ?? id,
    label,
    pct,
    resetsAt: '2026-09-08T17:00:00.000Z',
    priority
  };
}

/** A snapshot carrying exactly these buckets. */
function snapshot(buckets: Bucket[]): UsageSnapshot {
  const report = {
    buckets,
    status: 'ok' as const,
    via: 'test',
    viaLabel: 'test'
  };
  const empty = { buckets: [], status: 'unavailable' as const, via: 'none', viaLabel: 'no source' };
  return {
    fetchedAt: new Date(T0).toISOString(),
    services: { claude: report, chatgpt: empty, cursor: empty, copilot: empty, gemini: empty },
    buckets,
    expression: expressionForBuckets(buckets),
    intervalMs: 180_000
  };
}

/** The five-hour Claude window at `pct` — the bucket that drives the face. */
function fiveHour(pct: number | null): UsageSnapshot {
  return snapshot([bucket('claude.five_hour', '5-hour', pct)]);
}

function weekly(fiveHourPct: number, weeklyPct: number | null, fablePct: number | null = null): UsageSnapshot {
  const buckets = [bucket('claude.five_hour', '5-hour', fiveHourPct)];
  if (weeklyPct !== null) buckets.push(bucket('claude.seven_day', '7-day (all models)', weeklyPct));
  if (fablePct !== null) {
    buckets.push({ ...bucket('claude.seven_day_fable', '7-day Fable', fablePct), derived: true });
  }
  return snapshot(buckets);
}

/**
 * A hook event, and then the grace it waits out before Walder says anything.
 *
 * Since 0.2.7 a `done` or a `waiting` is held for `HOOK_GRACE_MS` in case the
 * same tool contradicts it (see the constant). Almost every test below was
 * written before that and means "the hook fired, and nothing took it back" —
 * which is this: the event, then the tick that ends the grace. The returned
 * list is everything Walder did about it, which is what those tests assert on.
 *
 * The tests that are *about* the grace call `onHook` and `onTick` themselves;
 * so does anything that needs the clock to stand still in between.
 */
function hook(
  walder: Behaviour,
  kind: HookKind,
  source: HookSource,
  at: number
): SceneEvent[] {
  return [...walder.onHook(kind, source, at), ...walder.onTick(at + HOOK_GRACE_MS)];
}

/** `['expression:worried', 'mode:stand', 'play:wake', …]` — readable sequences. */
function shape(events: readonly SceneEvent[]): string[] {
  // biome-ignore lint/suspicious/useIterableCallbackReturn: the switch is exhaustive over SceneEvent; tsc checks it
  return events.map((event) => {
    switch (event.type) {
      case 'expression':
        return `expression:${event.expression}`;
      case 'mode':
        return `mode:${event.box}`;
      case 'play':
        return `play:${event.animation}>${event.then}`;
      case 'bubble':
        return `bubble:${event.kind}`;
      case 'visible':
        return `visible:${String(event.shown)}`;
    }
  });
}

function bubbleTexts(events: readonly SceneEvent[]): string[] {
  return events.flatMap((event) => (event.type === 'bubble' && event.kind !== 'none' ? [event.text] : []));
}

/** Assert the three structural invariants over a whole session's events. */
function assertInvariants(all: readonly SceneEvent[]): void {
  let lastMode: string | null = null;
  let lastExpression: string | null = null;
  let lastVisible: boolean | null = null;
  for (const event of all) {
    if (event.type === 'mode') {
      expect(event.box, 'duplicate consecutive mode').not.toBe(lastMode);
      lastMode = event.box;
    }
    if (event.type === 'expression') {
      expect(event.expression, 'duplicate consecutive expression').not.toBe(lastExpression);
      lastExpression = event.expression;
    }
    if (event.type === 'visible') {
      expect(event.shown, 'duplicate consecutive visible').not.toBe(lastVisible);
      lastVisible = event.shown;
    }
  }
}

describe('expression', () => {
  it('emits the first face even when it is the confused one', () => {
    const walder = new Behaviour();
    expect(shape(walder.onUsage(snapshot([]), T0))).toEqual(['expression:confused']);
  });

  it('never repeats the same face', () => {
    const walder = new Behaviour();
    walder.onUsage(fiveHour(20), T0);
    expect(shape(walder.onUsage(fiveHour(21), T0 + 1000))).toEqual([]);
    expect(shape(walder.onUsage(fiveHour(60), T0 + 2000))).toEqual(['expression:neutral']);
  });

  it('is confused, not cheerful, when there is no data at all', () => {
    const walder = new Behaviour();
    walder.onUsage(fiveHour(10), T0);
    expect(shape(walder.onUsage(snapshot([]), T0 + 1000))).toEqual(['expression:confused']);
    expect(walder.expression).toBe('confused');
  });

  it('goes to `out` at 100 %, and barks about it', () => {
    const walder = new Behaviour();
    const events = walder.onUsage(fiveHour(100), T0);
    expect(shape(events)).toEqual(['expression:out', 'play:bark>idle', 'bubble:nudge']);
    expect(bubbleTexts(events)).toEqual(['Claude 5h: 100% used']);
    assertInvariants(events);
  });
});

describe('weekly posture', () => {
  it('uses the weekly stage without changing the 5-hour face', () => {
    const below = new Behaviour({ levels: [] });
    expect(shape(below.onUsage(weekly(60, 89), T0))).toEqual(['expression:neutral']);
    expect(below.box).toBe('stand');

    expect(shape(below.onUsage(weekly(60, 90), T0 + 1_000))).toEqual(['mode:lie']);
    expect(below.box).toBe('lie');
    expect(shape(below.onUsage(weekly(60, 95), T0 + 2_000))).toEqual(['mode:lie_down']);
    expect(below.box).toBe('lie_down');
    expect(shape(below.onUsage(weekly(60, 94.9), T0 + 3_000))).toEqual(['mode:lie']);
    expect(below.box).toBe('lie');

    const fable = new Behaviour({ levels: [] });
    expect(shape(fable.onUsage(weekly(40, 40, 96), T0))).toEqual(['expression:happy', 'mode:lie_down']);
    expect(fable.box).toBe('lie_down');
  });

  it('emits each stage edge once and returns to the held pose after a pet', () => {
    const walder = new Behaviour({ levels: [] });
    walder.onUsage(weekly(60, 90), T0);
    expect(shape(walder.onUsage(weekly(60, 91), T0 + 1000))).toEqual([]);
    expect(shape(walder.onUsage(weekly(60, 95), T0 + 2000))).toEqual(['mode:lie_down']);
    expect(shape(walder.onUsage(weekly(60, 96), T0 + 3000))).toEqual([]);
    expect(shape(walder.onUsage(weekly(60, 94), T0 + 4000))).toEqual(['mode:lie']);
    expect(shape(walder.onUsage(weekly(60, 89), T0 + 5000))).toEqual(['mode:stand', 'play:wake>idle']);
    walder.onUsage(weekly(60, 95), T0 + 6000);
    expect(shape(walder.onPet(T0 + 7000))).toEqual(['play:pet>idle']);
    expect(walder.box).toBe('lie_down');
  });

  it('keeps the tired pose through perk and bark bubbles', () => {
    const walder = new Behaviour();
    walder.onUsage(weekly(60, 95), T0);
    expect(walder.box).toBe('lie_down');

    expect(shape(hook(walder, 'done', 'claude', T0 + 1_000))).not.toContain('mode:stand');
    expect(walder.box).toBe('lie_down');
    walder.onPet(T0 + 2_000);

    expect(shape(walder.onUsage(weekly(60, 96), T0 + 3_000))).not.toContain('mode:stand');
    expect(walder.box).toBe('lie_down');
  });

  it('returns to the worried pose after a pet', () => {
    const walder = new Behaviour({ levels: [] });
    walder.onUsage(weekly(60, 90), T0);
    expect(shape(walder.onPet(T0 + 2000))).toEqual(['play:pet>idle']);
    expect(walder.box).toBe('lie');
  });

  it('stays lying while a bubble is up — the bark plays over the lie, not instead of it', () => {
    const walder = new Behaviour({ levels: [] });
    walder.onUsage(weekly(60, 90), T0);
    // A tool finishing: perk bubble, no posture change in either direction.
    const perk = hook(walder, 'done', 'claude', T0 + 1000);
    expect(shape(perk)).not.toContain('mode:stand');
    expect(walder.box).toBe('lie');
    const dismissed = walder.onPet(T0 + 2000);
    expect(shape(dismissed)).not.toContain('mode:lie');
    expect(walder.box).toBe('lie');
  });

  it('lets fullscreen sleep outrank the weekly pose and resumes it afterwards', () => {
    const walder = new Behaviour({ levels: [] });
    walder.onUsage(weekly(60, 95), T0);
    expect(shape(walder.setFullscreen(true, T0 + 1000))).toEqual(['mode:sleep', 'play:sleep>sleep']);
    expect(shape(walder.setFullscreen(false, T0 + 2000))).toEqual(['mode:lie_down']);
    expect(walder.box).toBe('lie_down');
  });
});

describe('usage barks', () => {
  it('barks once per threshold, with the bucket label and the observed percentage', () => {
    const walder = new Behaviour();
    const first = walder.onUsage(fiveHour(82), T0);
    expect(shape(first)).toEqual(['expression:worried', 'play:bark>idle', 'bubble:nudge']);
    expect(bubbleTexts(first)).toEqual(['Claude 5h: 82% used']);

    // Same window, no new threshold: nothing more to say.
    expect(shape(walder.onUsage(fiveHour(83), T0 + 1000))).toEqual([]);
  });

  it('uses each provider’s own label', () => {
    const walder = new Behaviour();
    const events = walder.onUsage(
      snapshot([
        bucket('claude.seven_day', '7-day (all models)', 85, 3),
        bucket('chatgpt.primary', 'Codex 5-hour', 90, 4, 'chatgpt')
      ]),
      T0
    );
    // One bark shows; the other is queued behind it by the machine.
    expect(bubbleTexts(events)).toEqual(['Claude 7-day: 85% used']);
    const next = walder.onPet(T0 + 500);
    expect(bubbleTexts(next)).toEqual(['Codex 5h: 90% used']);
  });

  /**
   * A derived bucket is a second view of a window that is already in the list —
   * the "7-day Fable" row mirrors `seven_day` at the same percentage and reset
   * (see `withDerivedFableRow`). Letting it reach the `NudgeMachine` would mean
   * two crossings of one threshold, so the dog barks about the weekly pool and
   * then, twelve seconds later, about the same pool under its other name.
   */
  it('never barks about a derived bucket', () => {
    const walder = new Behaviour();
    const weekly = bucket('claude.seven_day', '7-day (all models)', 90, 3);
    const events = walder.onUsage(
      snapshot([
        weekly,
        {
          ...weekly,
          id: 'claude.seven_day_fable',
          key: 'seven_day_fable',
          label: '7-day Fable',
          priority: 1,
          derived: true
        }
      ]),
      T0
    );

    // One bark, about the reported row — and nothing queued behind it. The pool
    // is at the lie threshold too, so he lies down *with* the bark up, and the
    // pet that dismisses it leaves him lying.
    expect(bubbleTexts(events)).toEqual(['Claude 7-day: 90% used']);
    expect(shape(events)).toContain('mode:lie');
    expect(shape(walder.onPet(T0 + 1_000))).toEqual(['play:pet>idle', 'bubble:none']);
    expect(walder.box).toBe('lie');
    expect(walder.bubble).toBeNull();
    expect(walder.nudgeMachineActive).toBe(false);
  });

  /**
   * The Codex spend-limit row looks barkable — a plain window with a real
   * percentage — and is deliberately not. `NudgeMachine`'s once-per-crossing
   * memory lives in this process only, so it is empty again at every launch;
   * fine for a window that rolls over within days, wrong for a monthly cap the
   * owner blew through weeks ago (his live value is 455 %), which would
   * otherwise greet him at every launch until the 1st.
   */
  it('never barks about the Codex spend-limit row, at any percentage', () => {
    const walder = new Behaviour();
    const events = walder.onUsage(
      snapshot([bucket('chatgpt.codex_spend_limit', 'Codex credit limit', 455, 4.5)]),
      T0
    );
    expect(bubbleTexts(events)).toEqual([]);
    expect(walder.nudgeMachineActive).toBe(false);
  });

  /**
   * The money row is a percentage of a real cap, so it barks like a window —
   * that is the whole reason `extraUsageBucket` computes `spent / limit`
   * rather than inventing a new kind of alert. The credits row is the
   * opposite: a balance with no denominator, no thresholds, and exactly one
   * moment worth interrupting the owner for.
   */
  it('barks about an Extra usage row at the usual thresholds', () => {
    const walder = new Behaviour();
    const money = {
      ...bucket('claude.extra_usage', 'Extra usage', 87, 6),
      kind: 'money' as const,
      money: { spent: 43.5, limit: 50, currency: 'DKK' }
    };
    expect(bubbleTexts(walder.onUsage(snapshot([money]), T0))).toEqual(['Claude credits: 87% used']);
    // Once per window, like any other bark.
    walder.onPet(T0 + 1_000);
    expect(bubbleTexts(walder.onUsage(snapshot([money]), T0 + 2_000))).toEqual([]);
  });

  it('says nothing at all about a capless Extra usage row', () => {
    /*
     * The owner's own account: extra usage on, `monthly_limit: null`, so
     * `pct: null`. `NudgeMachine.onUsage` skips a row with no number, which is
     * what makes "no cap" mean "nothing to warn about" rather than a division
     * by zero barking 100 % every three minutes. Checked rather than assumed —
     * the row does reach the machine (only credits rows are filtered out), so
     * this is the machine's own `pct === null` guard doing the work.
     */
    const walder = new Behaviour();
    const capless: Bucket = {
      ...bucket('claude.extra_usage', 'Extra usage', null, 6),
      resetsAt: null,
      kind: 'money',
      money: { spent: 9.62, limit: null, currency: 'USD' }
    };
    expect(bubbleTexts(walder.onUsage(snapshot([capless]), T0))).toEqual([]);
    expect(walder.nudgeMachineActive).toBe(false);
    // …and still nothing when the amount grows, because there is nothing for
    // it to grow towards.
    const more: Bucket = { ...capless, money: { spent: 999, limit: null, currency: 'USD' } };
    expect(bubbleTexts(walder.onUsage(snapshot([more]), T0 + 2_000))).toEqual([]);
  });

  it('words the exhaustion bark through the same template as a crossing bark (audit C3)', () => {
    // The dedupe against a machine bark matches on text, so both must follow
    // `bubble.nudge` — a translated template must change this bark too.
    const table = STRINGS as unknown as Record<string, string>;
    const saved = table['bubble.nudge'];
    table['bubble.nudge'] = '{label} — {pct} %';
    try {
      const walder = new Behaviour();
      const row: Bucket = {
        ...bucket('claude.extra_usage', 'Extra usage', null, 6),
        resetsAt: null,
        kind: 'money',
        money: { spent: 9.62, limit: null, currency: 'USD', limitReached: true }
      };
      expect(bubbleTexts(walder.onUsage(snapshot([row]), T0))).toEqual(['Claude credits — 100 %']);
    } finally {
      table['bubble.nudge'] = saved as string;
    }
  });

  it('barks once when claude.ai reports the spend limit reached, and re-arms only when it clears', () => {
    // The money row's own edge, and on a capless account the only thing that
    // row can ever say. `spend_limit_reached` is claude.ai's statement, not a
    // threshold Walder computes, so it is detected here rather than in the
    // machine — exactly like a credits pool emptying.
    const walder = new Behaviour();
    const row = (limitReached: boolean): Bucket => ({
      ...bucket('claude.extra_usage', 'Extra usage', null, 6),
      resetsAt: null,
      kind: 'money',
      money: { spent: 9.62, limit: null, currency: 'USD', ...(limitReached ? { limitReached } : {}) }
    });

    // Spending, but not stopped: nothing to say.
    expect(bubbleTexts(walder.onUsage(snapshot([row(false)]), T0))).toEqual([]);

    // The false -> true edge, once.
    expect(bubbleTexts(walder.onUsage(snapshot([row(true)]), T0 + 1_000))).toEqual([
      'Claude credits: 100% used'
    ]);
    walder.onPet(T0 + 2_000);
    // Still reached three minutes later: he has already said it.
    expect(bubbleTexts(walder.onUsage(snapshot([row(true)]), T0 + 3_000))).toEqual([]);
    // A row that vanishes (a failed poll) must not re-arm the edge.
    expect(bubbleTexts(walder.onUsage(snapshot([]), T0 + 4_000))).toEqual([]);
    expect(bubbleTexts(walder.onUsage(snapshot([row(true)]), T0 + 5_000))).toEqual([]);
    // Only the cap being raised — the flag going back to false — re-arms it.
    expect(bubbleTexts(walder.onUsage(snapshot([row(false)]), T0 + 6_000))).toEqual([]);
    expect(bubbleTexts(walder.onUsage(snapshot([row(true)]), T0 + 7_000))).toEqual([
      'Claude credits: 100% used'
    ]);
  });

  it('promotes a second external exhaustion alert after the first is petted', () => {
    const walder = new Behaviour();
    const credits = (exhausted: boolean): Bucket => ({
      ...bucket('chatgpt.codex_credits', 'Codex credits', null, 5, 'chatgpt'),
      resetsAt: null,
      kind: 'credits',
      credits: { balance: exhausted ? 0 : 1240, unlimited: false, exhausted }
    });
    const extraUsage = (limitReached: boolean): Bucket => ({
      ...bucket('claude.extra_usage', 'Extra usage', null, 6),
      resetsAt: null,
      kind: 'money',
      money: { spent: 9.62, limit: null, currency: 'USD', ...(limitReached ? { limitReached } : {}) }
    });

    // Both are external `nudge`s. The latter takes the screen and the former
    // waits, which used to be discarded by the generic same-kind cleanup.
    walder.onUsage(snapshot([credits(false), extraUsage(false)]), T0);
    expect(bubbleTexts(walder.onUsage(snapshot([credits(true), extraUsage(true)]), T0 + 1_000))).toEqual([
      'Claude credits: 100% used'
    ]);
    expect(bubbleTexts(walder.onPet(T0 + 2_000))).toEqual(['Codex credits: 100% used']);
    expect(walder.bubble?.machine).not.toBe(true);
  });

  it('says a capped row reaching its cap once, not twice (audit B5, 2026-11-13)', () => {
    // The machine's 100 % level and the `limitReached` edge build the same
    // sentence; one pet used to bring the identical bubble straight back.
    const walder = new Behaviour();
    const capped = (spent: number, limitReached: boolean): Bucket => ({
      ...bucket('claude.extra_usage', 'Extra usage', spent * 2, 6),
      resetsAt: null,
      kind: 'money',
      money: { spent, limit: 50, currency: 'USD', ...(limitReached ? { limitReached } : {}) }
    });
    walder.onUsage(snapshot([capped(20, false)]), T0);
    expect(bubbleTexts(walder.onUsage(snapshot([capped(50, true)]), T0 + 1_000))).toEqual([
      'Claude credits: 100% used'
    ]);
    expect(bubbleTexts(walder.onPet(T0 + 2_000))).toEqual([]);
    expect(walder.bubble).toBeNull();
  });

  it('barks once when the Codex credits run out, and re-arms only when they come back', () => {
    const walder = new Behaviour();
    const credits = (exhausted: boolean): Bucket => ({
      ...bucket('chatgpt.codex_credits', 'Codex credits', null, 5, 'chatgpt'),
      resetsAt: null,
      kind: 'credits',
      credits: { balance: exhausted ? 0 : 1240, unlimited: false, exhausted }
    });

    // Plenty left: nothing to say.
    expect(bubbleTexts(walder.onUsage(snapshot([credits(false)]), T0))).toEqual([]);

    // The false -> true edge.
    const out = walder.onUsage(snapshot([credits(true)]), T0 + 1_000);
    expect(bubbleTexts(out)).toEqual(['Codex credits: 100% used']);
    expect(shape(out)).toContain('play:bark>idle');
    expect(shape(out)).toContain('bubble:nudge');

    // Still empty three minutes later: he has already said it.
    walder.onPet(T0 + 2_000);
    expect(bubbleTexts(walder.onUsage(snapshot([credits(true)]), T0 + 180_000))).toEqual([]);

    // Topped up, then empty again: that is a new fact.
    expect(bubbleTexts(walder.onUsage(snapshot([credits(false)]), T0 + 360_000))).toEqual([]);
    expect(bubbleTexts(walder.onUsage(snapshot([credits(true)]), T0 + 540_000))).toEqual([
      'Codex credits: 100% used'
    ]);
  });

  it('never barks about a credits row crossing a threshold — it has none', () => {
    const walder = new Behaviour();
    // `pct: 100` would be five thresholds at once for a window.
    const full = {
      ...bucket('chatgpt.codex_credits', 'Codex credits', 100, 5, 'chatgpt'),
      kind: 'credits' as const,
      credits: { balance: 4, unlimited: false, exhausted: false }
    };
    expect(bubbleTexts(walder.onUsage(snapshot([full]), T0))).toEqual([]);
  });

  it('lets a window bark go first and shows the credits one after it', () => {
    const walder = new Behaviour();
    const events = walder.onUsage(
      snapshot([
        bucket('claude.five_hour', '5-hour', 91),
        {
          ...bucket('chatgpt.codex_credits', 'Codex credits', null, 5, 'chatgpt'),
          resetsAt: null,
          kind: 'credits' as const,
          credits: { balance: 0, unlimited: false, exhausted: true }
        }
      ]),
      T0
    );
    // The threshold warning takes the screen; the exhaustion bark waits behind it
    // rather than overwriting a warning nobody has read yet.
    expect(bubbleTexts(events)).toEqual(['Claude 5h: 91% used']);
    // The click on the warning is what promotes the one waiting behind it —
    // nothing takes a bubble down on its own any more.
    expect(bubbleTexts(walder.onPet(T0 + 1_000))).toEqual(['Codex credits: 100% used']);
  });

  it('does not re-bark the credits edge after one failed poll drops the row', () => {
    const walder = new Behaviour();
    const empty = {
      ...bucket('chatgpt.codex_credits', 'Codex credits', null, 5, 'chatgpt'),
      resetsAt: null,
      kind: 'credits' as const,
      credits: { balance: 0, unlimited: false, exhausted: true }
    };
    expect(bubbleTexts(walder.onUsage(snapshot([empty]), T0))).toEqual(['Codex credits: 100% used']);
    walder.onPet(T0 + 1_000);
    // A poll where the ChatGPT source failed: the row is simply absent.
    expect(bubbleTexts(walder.onUsage(snapshot([]), T0 + 2_000))).toEqual([]);
    expect(bubbleTexts(walder.onUsage(snapshot([empty]), T0 + 3_000))).toEqual([]);
  });

  it('still barks about a real Fable window, which is not derived', () => {
    // The filter reads the flag, never the label: a Fable key Anthropic actually
    // reports is an allowance of its own and barks like any other.
    const walder = new Behaviour();
    const events = walder.onUsage(
      snapshot([bucket('claude.seven_day_fable', '7-day Fable', 95, 1)]),
      T0
    );
    expect(bubbleTexts(events)).toEqual(['Fable weekly: 95% used']);
  });

  it('does not auto-dismiss a bark, and reports no deadline for one', () => {
    /*
     * This used to assert the opposite — a twelve-second auto-dismiss, and a
     * `nextDeadlineAt` that named the instant it would fire. That was the bug
     * the owner reported (2026-09-11) as "I've not seen a talking bubble come up
     * when it hits the 80% limit": he almost certainly did, for twelve seconds,
     * once, somewhere in the three minutes between two polls, while he was
     * looking at his editor. Twelve seconds out of a three-minute window is not
     * a warning, it is a coin toss.
     *
     * So the deadline this test was written to pin no longer exists, and its
     * absence is the point: nothing is on the clock for a bark, which is also
     * what keeps an idle Walder from waking the CPU to take his own warning
     * away.
     */
    const walder = new Behaviour();
    walder.onUsage(fiveHour(82), T0);
    expect(walder.nextDeadlineAt()).toBeNull();

    // Ticks at the instants the old twelve seconds would have landed on, and
    // then far past them: none of them is a deadline any more.
    expect(shape(walder.onTick(T0 + 11_999))).toEqual([]);
    expect(shape(walder.onTick(T0 + 12_000))).toEqual([]);
    expect(shape(walder.onTick(T0 + 12 * 60_000))).toEqual([]);
    expect(walder.bubble?.text).toBe('Claude 5h: 82% used');
    expect(walder.nextDeadlineAt()).toBeNull();
  });
});

describe('petting', () => {
  it('wiggles with nothing to dismiss', () => {
    const walder = new Behaviour();
    expect(shape(walder.onPet(T0))).toEqual(['play:pet>idle']);
  });

  it('dismisses the bark it was clicked on', () => {
    const walder = new Behaviour();
    walder.onUsage(fiveHour(82), T0);
    expect(shape(walder.onPet(T0 + 500))).toEqual(['play:pet>idle', 'bubble:none']);
    expect(walder.bubble).toBeNull();
  });

  /**
   * Petting a *sleeping* dog used to do nothing at all: the wiggle is skipped
   * in the sleeping box (a stand-box animation would be clipped by the much
   * smaller window) and nothing took its place. A mascot that visibly ignores a
   * click is indistinguishable from one that has stopped working, which is the
   * single worst thing this app can look like.
   */
  describe('while asleep', () => {
    /** Asleep in the sleeping box, with nothing on screen. */
    function sleeping(opts: { hasSleepPet?: boolean } = {}): Behaviour {
      const walder = new Behaviour(
        opts.hasSleepPet === true ? { hasAnimation: (name) => name === ANIM_SLEEP_PET } : {}
      );
      walder.setFullscreen(true, T0);
      expect(walder.box).toBe('sleep');
      return walder;
    }

    it('mumbles, and stays asleep, when the art has no sleeping-pet frames', () => {
      const walder = sleeping();
      const events = walder.onPet(T0 + 1_000);
      expect(shape(events)).toEqual(['bubble:sleepy']);
      expect(bubbleTexts(events)).toEqual(['…zzz']);
      // The whole point: he does *not* stand up. No `mode` event at all.
      expect(walder.box).toBe('sleep');
      expect(walder.nextDeadlineAt()).toBe(T0 + 1_000 + SLEEP_PET_TTL_MS);
    });

    it('clears the mumble on its own, still asleep', () => {
      const walder = sleeping();
      walder.onPet(T0 + 1_000);
      const tick = walder.onTick(T0 + 1_000 + SLEEP_PET_TTL_MS);
      expect(shape(tick)).toEqual(['bubble:none']);
      expect(walder.box).toBe('sleep');
      expect(walder.bubble).toBeNull();
      expect(walder.nextDeadlineAt()).toBeNull();
    });

    it('refreshes the mumble rather than strobing it when petted again', () => {
      const walder = sleeping();
      walder.onPet(T0 + 1_000);
      // No `bubble:none` first: a second click while it is up must not blink.
      expect(shape(walder.onPet(T0 + 1_500))).toEqual(['bubble:sleepy']);
      expect(walder.nextDeadlineAt()).toBe(T0 + 1_500 + SLEEP_PET_TTL_MS);
    });

    it('twitches instead when the sheet has the frames for it', () => {
      const walder = sleeping({ hasSleepPet: true });
      // An animation beats words for "he stirred without waking", and it must
      // resolve back into the sleep loop rather than the standing idle.
      expect(shape(walder.onPet(T0 + 1_000))).toEqual(['play:sleep_pet>sleep']);
      expect(walder.bubble).toBeNull();
      expect(walder.box).toBe('sleep');
      expect(walder.nextDeadlineAt()).toBeNull();
    });

    it('does not mumble when the click was dismissing a bark', () => {
      // The click's visible effect was the bubble going away, and it is what
      // sent him back to sleep. Adding a `…zzz` on top would read as a reply to
      // something the owner did not do.
      const walder = new Behaviour();
      walder.setFullscreen(true, T0);
      walder.onUsage(fiveHour(82), T0 + 60_000);
      expect(walder.box).toBe('stand');
      expect(shape(walder.onPet(T0 + 61_000))).toEqual([
        'bubble:none',
        'mode:sleep',
        'play:sleep>sleep'
      ]);
      expect(walder.bubble).toBeNull();
    });

    it('stands up normally once the film ends', () => {
      const walder = sleeping();
      walder.onPet(T0 + 1_000);
      // Leaving fullscreen with the mumble still up: he stands, and the next
      // pet is an ordinary wiggle again.
      expect(shape(walder.setFullscreen(false, T0 + 1_200))).toEqual([
        'mode:stand',
        'play:wake>idle'
      ]);
      expect(shape(walder.onPet(T0 + 1_300))).toEqual(['play:pet>idle', 'bubble:none']);
    });
  });
});

/**
 * The invariant that ties this class to the bark machine:
 *
 *     machine.active !== null  ⟺  activeBubble?.machine === true
 *
 * Both directions matter, and the left-to-right one matters more since the
 * twelve-second auto-dismiss was removed. A bark the machine still believes is
 * on screen, whose bubble this class has replaced, will have the next pet clear
 * somebody else's bubble — and its threshold is already recorded as "warned
 * about", so the warning is lost for the rest of the window. A machine-owned
 * bubble with no active bark is now a bubble that is *permanently* stuck: only
 * the machine emits the `clear` for one, and with no clock left anywhere,
 * nothing else will ever take it down.
 *
 * **The right-hand side is the `machine` flag, not the kind.** It was written
 * as `kind === 'nudge'`, which happened to be equivalent until the Codex
 * credits notice shipped: that bubble wears `kind: 'nudge'` on purpose (same
 * class of interruption, same styling) and never enters the machine, because a
 * balance has no thresholds to bookkeep. Stated on the kind, the invariant
 * reports a violation on a completely healthy credits bark — and an invariant
 * that fails on the healthy case is one somebody eventually deletes. The
 * sequence below now walks a credits bark on purpose, so the two statements
 * cannot silently diverge again: run it against `kind === 'nudge'` and the
 * "credits bark up, machine idle" step fails.
 */
describe('the bark-machine invariant', () => {
  function check(walder: Behaviour, where: string): void {
    expect(walder.nudgeMachineActive, `${where}: machine vs bubble disagree`).toBe(
      walder.bubble?.machine === true
    );
  }

  /** A Codex credits row, exhausted or not — the one non-machine `nudge`. */
  function creditsRow(exhausted: boolean): Bucket {
    return {
      ...bucket('chatgpt.codex_credits', 'Codex credits', null, 5, 'chatgpt'),
      kind: 'credits',
      credits: { balance: exhausted ? 0 : 1240, unlimited: false, exhausted }
    };
  }

  it('holds through every transition that touches a bark', () => {
    const walder = new Behaviour();
    check(walder, 'fresh');

    walder.onUsage(fiveHour(82), T0);
    check(walder, 'after a bark');

    // A perk arriving over a live bark is queued, not shown — the bark keeps
    // the screen, and both halves must still agree.
    hook(walder, 'done', 'claude', T0 + 1_000);
    check(walder, 'perk queued behind a bark');

    // Petting routes to the machine, which clears and promotes the perk.
    walder.onPet(T0 + 2_000);
    check(walder, 'bark petted away, perk promoted');
    expect(walder.bubble?.kind).toBe('perk');

    // The perk is dismissed by this class, not by the machine — which has never
    // heard of it and must still agree that nothing is showing.
    walder.onPet(T0 + 3_000);
    check(walder, 'perk petted away');

    /*
     * A bark arriving over a live head-tilt, which is the one step `check` on
     * its own cannot express: the bark is deferred into `pending`, so the
     * machine is active while the bubble on screen is somebody else's. That is
     * the "or pending" half of the invariant (see `nudgeMachineActive`), and
     * `pending` is private — so this step asserts the two halves by hand and
     * `check` picks the sequence back up the moment the bark is on screen.
     */
    hook(walder, 'waiting', 'claude', T0 + 20_000);
    check(walder, 'waiting shown');
    walder.onUsage(fiveHour(96), T0 + 21_000);
    expect(walder.bubble?.kind, 'the tilt keeps the screen').toBe('waiting');
    expect(walder.nudgeMachineActive, 'the machine owns the deferred bark').toBe(true);

    // The pet that clears the `?` promotes the bark — with the machine flag,
    // so the *next* pet is the machine's and `check` holds on both sides of it.
    walder.onPet(T0 + 22_000);
    check(walder, 'deferred bark promoted by the pet');
    expect(walder.bubble?.kind).toBe('nudge');
    expect(walder.bubble?.machine).toBe(true);

    // Dismissal — which is a pet now, and only a pet.
    walder.onPet(T0 + 23_000);
    check(walder, 'bark petted away');
    expect(walder.bubble).toBeNull();

    /*
     * The credits bark: `kind === 'nudge'` and `machine !== true`, which is the
     * whole reason the invariant is stated on the flag. Seeded not-exhausted
     * first, because the bark fires on the false→true edge.
     */
    walder.onUsage(snapshot([creditsRow(false)]), T0 + 40_000);
    check(walder, 'credits row seeded, nothing said');
    walder.onUsage(snapshot([creditsRow(true)]), T0 + 41_000);
    check(walder, 'credits bark up, machine idle');
    expect(walder.bubble?.kind).toBe('nudge');
    expect(walder.bubble?.machine).not.toBe(true);
    expect(walder.nudgeMachineActive).toBe(false);

    // And this class dismisses it itself rather than routing the click to the
    // machine — the second half of why the flag has to be the test.
    walder.onPet(T0 + 42_000);
    check(walder, 'credits bark petted away');
    expect(walder.bubble).toBeNull();
  });

  it('holds when a real bark and a credits bark are on screen in turn', () => {
    // The interesting collision: one bubble the machine owns and one it does
    // not, back to back on the same screen. Both `check`s below are false-vs-
    // false and true-vs-true only if the flag is what is being read.
    const walder = new Behaviour();
    walder.onUsage(snapshot([creditsRow(false)]), T0);
    check(walder, 'seeded');

    walder.onUsage(
      snapshot([bucket('claude.five_hour', '5-hour', 96, 0), creditsRow(true)]),
      T0 + 1_000
    );
    // The threshold bark goes first (it is the machine's), credits queued behind.
    check(walder, 'window bark shown, credits queued');
    expect(walder.bubble?.machine).toBe(true);

    walder.onPet(T0 + 2_000);
    // Petting routes to the machine, which clears — and the queued credits
    // notice is promoted into a bubble the machine has never heard of.
    check(walder, 'credits promoted over the petted bark');
    expect(walder.bubble?.kind).toBe('nudge');
    expect(walder.bubble?.machine).not.toBe(true);

    walder.onPet(T0 + 3_000);
    check(walder, 'credits petted away');
    expect(walder.bubble).toBeNull();
  });

  it('holds across the sleep transitions, including the sleeping pet', () => {
    const walder = new Behaviour();
    walder.setFullscreen(true, T0);
    check(walder, 'asleep');

    // The `…zzz` is not a nudge, and the machine knows nothing about it.
    walder.onPet(T0 + 1_000);
    check(walder, 'mumbling');
    expect(walder.bubble?.kind).toBe('sleepy');

    // A bark mid-film wakes him and takes the screen from the mumble.
    walder.onUsage(fiveHour(91), T0 + 2_000);
    check(walder, 'bark mid-film');
    expect(walder.bubble?.kind).toBe('nudge');

    walder.onPet(T0 + 3_000);
    check(walder, 'petted back to sleep');
    walder.setFullscreen(false, T0 + 4_000);
    check(walder, 'film over');
  });

  it('holds when two thresholds cross at once and are shown in turn', () => {
    const walder = new Behaviour();
    walder.onUsage(
      snapshot([
        bucket('claude.five_hour', '5-hour', 96, 0),
        bucket('claude.seven_day', '7-day', 86, 1)
      ]),
      T0
    );
    check(walder, 'first of two');
    walder.onPet(T0 + 1_000);
    check(walder, 'second of two');
    expect(walder.bubble?.kind).toBe('nudge');
    walder.onPet(T0 + 2_000);
    check(walder, 'both dismissed');
    expect(walder.bubble).toBeNull();
  });

  it('keeps the deferred bark the machine’s when the cap edge says the same (audit B2)', () => {
    // A `?` up, then a capped Extra usage row reaching its cap: the machine's
    // 100 % bark is deferred, and the `limitReached` edge used to overwrite it
    // with an un-flagged copy — two pets cleared the screen and the machine
    // still believed its bark was up, swallowing every later threshold.
    const walder = new Behaviour();
    const capped = (spent: number, limitReached: boolean): Bucket => ({
      ...bucket('claude.extra_usage', 'Extra usage', spent * 2, 6),
      resetsAt: null,
      kind: 'money',
      money: { spent, limit: 50, currency: 'USD', ...(limitReached ? { limitReached } : {}) }
    });
    walder.onUsage(snapshot([capped(20, false)]), T0);
    hook(walder, 'waiting', 'claude', T0 + 1_000);
    walder.onUsage(snapshot([capped(50, true)]), T0 + 5_000);
    walder.onPet(T0 + 6_000);
    check(walder, 'deferred cap bark promoted');
    walder.onPet(T0 + 7_000);
    check(walder, 'cap bark petted away');
    expect(walder.bubble).toBeNull();

    expect(bubbleTexts(walder.onUsage(fiveHour(82), T0 + 8_000))).toEqual(['Claude 5h: 82% used']);
    check(walder, 'the next threshold still barks');
  });

  it('drops a stale deferred bark when a newer one takes the screen (audit B3)', () => {
    // `?` up; one poll defers the 5h 82 % bark and queues the credits bark in
    // front of it. A prompt clears the `?` (credits shows), then 86 % takes the
    // screen directly. The 82 % entry used to stay queued and come back after
    // the pet, flagged `machine` with the machine already let go.
    const walder = new Behaviour();
    walder.onUsage(snapshot([bucket('claude.five_hour', '5-hour', 50, 0), creditsRow(false)]), T0);
    hook(walder, 'waiting', 'claude', T0 + 1_000);
    walder.onUsage(snapshot([bucket('claude.five_hour', '5-hour', 82, 0), creditsRow(true)]), T0 + 5_000);
    expect(bubbleTexts(walder.onHook('prompt', 'claude', T0 + 6_000))).toEqual([
      'Codex credits: 100% used'
    ]);
    walder.onUsage(snapshot([bucket('claude.five_hour', '5-hour', 86, 0), creditsRow(true)]), T0 + 7_000);
    check(walder, 'the 86 % bark on screen');

    walder.onPet(T0 + 8_000);
    check(walder, 'the 86 % bark petted away');
    expect(walder.bubble).toBeNull();
  });
});

describe('Claude Code hooks', () => {
  it('perks and names the tool when a reply finishes, and waits to be clicked away', () => {
    // It used to clear itself after five seconds. The same argument that
    // retired the twelve-second bark retired this one with it: a reply that
    // finished while the owner was in another window is exactly the reply he
    // wants to be told about when he looks back, and five seconds is far less
    // time than "looking back" takes.
    const walder = new Behaviour();
    const events = hook(walder, 'done', 'claude', T0);
    expect(shape(events)).toEqual(['play:perk>idle', 'bubble:perk']);
    expect(bubbleTexts(events)).toEqual(['Claude done']);
    expect(walder.nextDeadlineAt()).toBeNull();

    expect(shape(walder.onTick(T0 + 4_999))).toEqual([]);
    expect(shape(walder.onTick(T0 + 5_000))).toEqual([]);
    expect(walder.bubble?.kind).toBe('perk');
    expect(shape(walder.onPet(T0 + 5_001))).toEqual(['play:pet>idle', 'bubble:none']);
  });

  it('holds the head-tilt until a prompt arrives, for up to half an hour', () => {
    const walder = new Behaviour();
    const events = hook(walder, 'waiting', 'claude', T0);
    expect(shape(events)).toEqual(['play:tilt>hold', 'bubble:waiting']);
    expect(bubbleTexts(events)).toEqual(['Claude waiting']);

    // One deadline, and it is the staleness clock — not a display time limit.
    // Measured from the moment the `?` went up, which is the end of the grace
    // and not the instant the hook fired.
    // Ten minutes in, nothing has happened: the `?` is still true.
    expect(walder.nextDeadlineAt()).toBe(T0 + HOOK_GRACE_MS + WAITING_STALE_MS);
    expect(shape(walder.onTick(T0 + 10 * 60_000))).toEqual([]);
    expect(walder.bubble?.kind).toBe('waiting');

    expect(shape(walder.onHook('prompt', 'claude', T0 + 10 * 60_000))).toEqual(['bubble:none']);
    expect(walder.bubble).toBeNull();
    expect(walder.nextDeadlineAt()).toBeNull();
  });

  it('stands down 30 minutes after a wait nobody answered', () => {
    /*
     * The terminal was closed with the question unanswered, so the `prompt`
     * that would have cleared this can never arrive. A `?` is a claim about
     * right now, and a claim nothing can retract is a lie — see
     * `WAITING_STALE_MS`.
     */
    const walder = new Behaviour();
    const all = [...hook(walder, 'waiting', 'codex', T0)];
    // The clock starts when the bubble does — the end of the grace.
    const up = T0 + HOOK_GRACE_MS;

    expect(shape(walder.onTick(up + WAITING_STALE_MS - 1))).toEqual([]);
    expect(walder.bubble?.kind).toBe('waiting');

    const stale = walder.onTick(up + WAITING_STALE_MS);
    all.push(...stale);
    expect(shape(stale)).toEqual(['bubble:none']);
    expect(walder.bubble).toBeNull();
    // Nothing else is armed, so the one timer in `main/behaviour.ts` goes away.
    expect(walder.nextDeadlineAt()).toBeNull();
    assertInvariants(all);
  });

  it('lets a pet dismiss the head-tilt too', () => {
    const walder = new Behaviour();
    hook(walder, 'waiting', 'claude', T0);
    expect(shape(walder.onPet(T0 + 100))).toEqual(['play:pet>idle', 'bubble:none']);
  });

  it('ignores a prompt when nothing is waiting', () => {
    const walder = new Behaviour();
    expect(shape(walder.onHook('prompt', 'claude', T0))).toEqual([]);
  });

  it('queues a second perk rather than stacking or dropping it', () => {
    /*
     * A bark holds the screen here, where the original let the first `woof` hold
     * it and waited out its five seconds.
     *
     * The reason is a real change in what a click means, not a workaround: a
     * click that dismisses a `woof` takes the queued `woof` with it (`onPet`
     * drops the pending items of the kind it just cleared). One click is one
     * dismissal of one message, and a second identical "woof" popping straight
     * back up in its place would read as the click not having worked. Dismissing
     * a *bark* is the case where the perk queue is still observable, and it is
     * the case the queue exists for.
     */
    const walder = new Behaviour();
    walder.onUsage(fiveHour(82), T0);
    hook(walder, 'done', 'claude', T0 + 500);
    // Nothing on screen changes: the queue holds one perk, latest wins.
    expect(shape(hook(walder, 'done', 'claude', T0 + 1000))).toEqual([]);
    expect(shape(hook(walder, 'done', 'claude', T0 + 2000))).toEqual([]);

    const events = walder.onPet(T0 + 3000);
    expect(shape(events)).toEqual([
      'play:pet>idle',
      'bubble:none',
      'play:perk>idle',
      'bubble:perk'
    ]);
    // …and only one was queued, so the next click clears for good.
    expect(shape(walder.onPet(T0 + 4000))).toEqual(['play:pet>idle', 'bubble:none']);
  });

  it('queues a perk and a wait independently, in the order they arrived', () => {
    const walder = new Behaviour();
    walder.onUsage(fiveHour(82), T0);
    expect(shape(hook(walder, 'done', 'claude', T0 + 100))).toEqual([]);
    expect(shape(hook(walder, 'waiting', 'claude', T0 + 200))).toEqual([]);

    expect(shape(walder.onPet(T0 + 300))).toEqual([
      'play:pet>idle',
      'bubble:none',
      'play:perk>idle',
      'bubble:perk'
    ]);
    expect(shape(walder.onPet(T0 + 400))).toEqual([
      'play:pet>idle',
      'bubble:none',
      'play:tilt>hold',
      'bubble:waiting'
    ]);
  });

  /**
   * Two tools, side by side — the owner's actual working day, and the reason
   * the bubbles stopped saying `woof`.
   *
   * The queue used to hold one perk and one wait *in total*, which is only
   * correct while the two sentences are identical. They no longer are: a
   * `Codex done` collapsed into a `Claude done` is a finished reply the owner
   * is never told about, and a `prompt` from Claude Code clearing Codex's `?`
   * is a wait that is still running with nothing on screen to say so.
   */
  describe('two tools at once', () => {
    it('names the tool in both sentences', () => {
      const claude = new Behaviour();
      expect(bubbleTexts(hook(claude, 'done', 'claude', T0))).toEqual(['Claude done']);
      const codex = new Behaviour();
      expect(bubbleTexts(hook(codex, 'done', 'codex', T0))).toEqual(['Codex done']);
      const waiting = new Behaviour();
      expect(bubbleTexts(hook(waiting, 'waiting', 'codex', T0))).toEqual(['Codex waiting']);
    });

    it('queues one perk per tool, so neither reply is lost', () => {
      const walder = new Behaviour();
      // A bark holds the screen, so both perks have to queue behind it.
      walder.onUsage(fiveHour(82), T0);
      expect(shape(hook(walder, 'done', 'claude', T0 + 100))).toEqual([]);
      expect(shape(hook(walder, 'done', 'codex', T0 + 200))).toEqual([]);
      // A second Claude reply still replaces its own, latest wins.
      expect(shape(hook(walder, 'done', 'claude', T0 + 300))).toEqual([]);

      expect(bubbleTexts(walder.onPet(T0 + 1000))).toEqual(['Claude done']);
      expect(bubbleTexts(walder.onPet(T0 + 2000))).toEqual(['Codex done']);
      expect(shape(walder.onPet(T0 + 3000))).toEqual(['play:pet>idle', 'bubble:none']);
    });

    it('lets a prompt clear only its own tool’s wait', () => {
      const walder = new Behaviour();
      hook(walder, 'waiting', 'claude', T0);
      hook(walder, 'waiting', 'codex', T0 + 100);
      expect(walder.bubble?.text).toBe('Claude waiting');

      // Typing at Claude Code says nothing about Codex's approval prompt: the
      // bubble on screen goes, and the queued one promotes in its place.
      const typed = walder.onHook('prompt', 'claude', T0 + 200);
      expect(shape(typed)).toEqual(['bubble:none', 'play:tilt>hold', 'bubble:waiting']);
      expect(walder.bubble?.text).toBe('Codex waiting');

      // A second Claude prompt now has nothing of its own to clear.
      expect(shape(walder.onHook('prompt', 'claude', T0 + 300))).toEqual([]);
      expect(walder.bubble?.text).toBe('Codex waiting');

      expect(shape(walder.onHook('prompt', 'codex', T0 + 400))).toEqual(['bubble:none']);
      expect(walder.bubble).toBeNull();
    });

    it('clears a queued wait for the tool that prompted, not the other one', () => {
      const walder = new Behaviour();
      walder.onUsage(fiveHour(82), T0);
      hook(walder, 'waiting', 'claude', T0 + 100);
      hook(walder, 'waiting', 'codex', T0 + 200);
      // Both are still queued behind the bark; only Claude's is withdrawn.
      walder.onHook('prompt', 'claude', T0 + 300);

      expect(bubbleTexts(walder.onPet(T0 + 1000))).toEqual(['Codex waiting']);
      expect(shape(walder.onPet(T0 + 2000))).toEqual(['play:pet>idle', 'bubble:none']);
    });

    it('does not take the other tool’s queued perk away with a click', () => {
      // One click is one dismissal of one message. The `Codex done` behind the
      // `Claude done` is a different message, and it survives the click.
      const walder = new Behaviour();
      hook(walder, 'done', 'claude', T0);
      hook(walder, 'done', 'codex', T0 + 100);
      expect(bubbleTexts(walder.onPet(T0 + 1000))).toEqual(['Codex done']);
    });
  });
});

/**
 * Which of the two gets the screen — and it is not one answer.
 *
 * It used to be, and the describe used to be called `usage outranks hooks`. A
 * bark beat everything a hook could produce, live bubble included. 0.2.6 splits
 * that in two, because a perk and a head-tilt are not the same kind of thing:
 *
 *  - a **perk** is news already delivered, so a bark takes the screen from it
 *    and does not give it back;
 *  - a **head-tilt** is a statement that work has *stopped* until the owner
 *    acts, so the bark waits behind it — at the front of the queue, with the
 *    machine's ownership travelling with it.
 */
/**
 * The three-second grace, and the two events that spend it.
 *
 * 0.2.7, and the whole reason for it is in the log: Codex fires
 * `PermissionRequest` after an action whether or not it is going to ask
 * anything, so the `?` went up and stood there until the turn's `Stop`; and
 * Claude Code sent a `done` and a `prompt` 134 ms apart, so the perk was
 * already false before it was drawn. Neither is a bubble that should ever have
 * been shown, and neither can be recognised at the moment it arrives — only by
 * what the same tool says next.
 *
 * So both kinds wait `HOOK_GRACE_MS`, and the test of every case below is the
 * same question: at the end of the grace, is it still true?
 */
describe('the hook grace', () => {
  it('shows a waiting after the grace when nothing takes it back', () => {
    const walder = new Behaviour();
    // Nothing at the moment it fires: the head-tilt is not yet a claim Walder
    // is willing to make.
    expect(shape(walder.onHook('waiting', 'claude', T0))).toEqual([]);
    expect(walder.bubble).toBeNull();
    expect(shape(walder.onTick(T0 + HOOK_GRACE_MS - 1))).toEqual([]);
    expect(walder.bubble).toBeNull();

    const shown = walder.onTick(T0 + HOOK_GRACE_MS);
    expect(shape(shown)).toEqual(['play:tilt>hold', 'bubble:waiting']);
    expect(bubbleTexts(shown)).toEqual(['Claude waiting']);
  });

  it('shows a done after the grace, and says which tool', () => {
    const walder = new Behaviour();
    expect(shape(walder.onHook('done', 'codex', T0))).toEqual([]);
    const shown = walder.onTick(T0 + HOOK_GRACE_MS);
    expect(shape(shown)).toEqual(['play:perk>idle', 'bubble:perk']);
    expect(bubbleTexts(shown)).toEqual(['Codex done']);
  });

  it('reports the end of the grace as a deadline, so the timer is armed for it', () => {
    // Without this a held `waiting` with nothing else ever arriving would sit
    // in the map until some unrelated input happened to call `settle` — a `?`
    // the owner really is blocked on, never shown.
    const walder = new Behaviour();
    walder.onHook('waiting', 'claude', T0);
    expect(walder.nextDeadlineAt()).toBe(T0 + HOOK_GRACE_MS);

    // Two tools in their graces at once: the earlier deadline is the answer,
    // and the later one is still there once the first has fired.
    walder.onHook('done', 'codex', T0 + 500);
    expect(walder.nextDeadlineAt()).toBe(T0 + HOOK_GRACE_MS);
    walder.onTick(T0 + HOOK_GRACE_MS);
    expect(walder.nextDeadlineAt()).toBe(T0 + 500 + HOOK_GRACE_MS);
  });

  for (const kind of ['prompt', 'resume'] as const) {
    it(`drops a held waiting when the same tool sends ${kind} inside the grace`, () => {
      /*
       * The false `Codex waiting`. `PostToolUse` (`resume`) is the one that
       * fixes it in practice — the approved command ran, so nobody was ever
       * blocked — and `prompt` is the same fact arriving by the other route:
       * he typed.
       */
      const walder = new Behaviour();
      walder.onHook('waiting', 'codex', T0);
      expect(shape(walder.onHook(kind, 'codex', T0 + 1_500))).toEqual([]);

      // Silently: nothing was shown, so nothing is dismissed, and the end of
      // the grace comes and goes with no bubble at all.
      expect(shape(walder.onTick(T0 + HOOK_GRACE_MS))).toEqual([]);
      expect(walder.bubble).toBeNull();
      expect(walder.nextDeadlineAt()).toBeNull();
    });
  }

  it('lets a done inside the grace take the held waiting’s place', () => {
    /*
     * The turn ended while the `?` was still being held back, which is Codex's
     * usual shape: `PermissionRequest` on an action it auto-approved, then
     * `Stop`. One slot per tool, so the `?` is dropped without ever being
     * drawn and the `done` serves out a grace of its own — the owner is told
     * the turn finished and never told about a wait that was not one.
     */
    const walder = new Behaviour();
    walder.onHook('waiting', 'codex', T0);
    expect(shape(walder.onHook('done', 'codex', T0 + 1_500))).toEqual([]);

    // Nothing at the `?`'s deadline: it is gone, not queued.
    expect(shape(walder.onTick(T0 + HOOK_GRACE_MS))).toEqual([]);
    expect(walder.bubble).toBeNull();

    expect(bubbleTexts(walder.onTick(T0 + 1_500 + HOOK_GRACE_MS))).toEqual(['Codex done']);
  });

  it('leaves the other tool’s held waiting alone', () => {
    // The owner runs both, seconds apart. Typing at Claude Code says nothing
    // about whether Codex is blocked — the same rule the live `?` already had.
    const walder = new Behaviour();
    walder.onHook('waiting', 'codex', T0);
    walder.onHook('resume', 'claude', T0 + 1_000);
    expect(bubbleTexts(walder.onTick(T0 + HOOK_GRACE_MS))).toEqual(['Codex waiting']);
  });

  it('leaves another session’s waiting alone, held or live (audit B1, 2026-11-13)', () => {
    // Two Claude Code sessions. A asks for permission; B, mid-turn, finishes a
    // tool call 1.5 s later. Keyed on the tool alone, B's `resume` took A's `?`
    // before it was ever shown, and B's `done` replaced it with `Claude done`.
    const walder = new Behaviour();
    walder.onHook('waiting', 'claude', T0, 'A');
    walder.onHook('resume', 'claude', T0 + 1_500, 'B');
    expect(bubbleTexts(walder.onTick(T0 + HOOK_GRACE_MS))).toEqual(['Claude waiting']);

    // Live now: B's resume and done leave it up; B's `done` still waits its turn.
    expect(shape(walder.onHook('resume', 'claude', T0 + 5_000, 'B'))).toEqual([]);
    expect(shape(walder.onHook('done', 'claude', T0 + 6_000, 'B'))).toEqual([]);
    walder.onTick(T0 + 6_000 + HOOK_GRACE_MS);
    expect(walder.bubble?.text).toBe('Claude waiting');

    // A's own resume is what retracts it, and B's queued `done` comes up.
    expect(bubbleTexts(walder.onHook('resume', 'claude', T0 + 12_000, 'A'))).toEqual([
      'Claude done'
    ]);
  });

  it('keeps a held waiting, on its own clock, when another session speaks (audit R14)', () => {
    // One slot per session: B's `done` inside A's grace neither replaces A's
    // `?` nor pushes it out early — it comes up when A's own grace ends.
    const walder = new Behaviour();
    walder.onHook('waiting', 'claude', T0, 'A');
    expect(bubbleTexts(walder.onHook('done', 'claude', T0 + 1_000, 'B'))).toEqual([]);
    expect(bubbleTexts(walder.onTick(T0 + HOOK_GRACE_MS))).toEqual(['Claude waiting']);
    // An event with no id (an older CLI, a registry file without `sessionId`)
    // matches every session: it retracts the `?` and B's held `done` with it.
    expect(shape(walder.onHook('resume', 'claude', T0 + 3_500))).toEqual(['bubble:none']);
    expect(shape(walder.onTick(T0 + 1_000 + HOOK_GRACE_MS))).toEqual([]);
  });

  it('says nothing when two sessions’ overlapping graces are both retracted (audit R14)', () => {
    // Two auto-approved Codex sessions. Pushing A's held `?` out the moment B
    // sent its own flashed `Codex waiting` for a request nobody was asked.
    const walder = new Behaviour();
    const all = [
      ...walder.onHook('waiting', 'codex', T0, 'A'),
      ...walder.onHook('waiting', 'codex', T0 + 1_000, 'B'),
      ...walder.onHook('resume', 'codex', T0 + 1_500, 'A'),
      ...walder.onHook('resume', 'codex', T0 + 2_500, 'B'),
      ...walder.onTick(T0 + 10_000)
    ];
    expect(shape(all)).toEqual([]);
  });

  it('keeps a held done when another session resumes (audit R14)', () => {
    const walder = new Behaviour();
    walder.onHook('done', 'claude', T0, 'B');
    walder.onHook('resume', 'claude', T0 + 1_000, 'A');
    expect(bubbleTexts(walder.onTick(T0 + HOOK_GRACE_MS))).toEqual(['Claude done']);
  });

  it('keeps a `?` for each of two sessions blocked together (2026-11-14 re-review)', () => {
    // One queued `waiting` per tool let the newer session's replace the
    // older's, so answering the newer took the only `?` down.
    const walder = new Behaviour();
    walder.onHook('waiting', 'claude', T0, 'A');
    walder.onHook('waiting', 'claude', T0, 'B');
    walder.onTick(T0 + HOOK_GRACE_MS);
    expect(walder.bubble?.text).toBe('Claude waiting');
    walder.onHook('prompt', 'claude', T0 + 5_000, 'B');
    expect(walder.bubble?.text).toBe('Claude waiting');
    walder.onHook('prompt', 'claude', T0 + 6_000, 'A');
    expect(walder.bubble?.text).toBeUndefined();
  });

  it('ages a queued `?` from its queueing, so abandoned sessions do not chain their clocks', () => {
    // 2026-11-14 review: each promoted `?` restarted the stale clock, so N
    // abandoned sessions held the `?` for N half-hours.
    const walder = new Behaviour();
    walder.onHook('waiting', 'codex', T0, 'A');
    walder.onHook('waiting', 'codex', T0, 'B');
    walder.onTick(T0 + HOOK_GRACE_MS);
    expect(walder.bubble?.text).toBe('Codex waiting');
    walder.onTick(T0 + HOOK_GRACE_MS + WAITING_STALE_MS);
    expect(walder.bubble?.text).toBeUndefined();
  });

  it('drops a held done when the tool goes straight on (the 134 ms case)', () => {
    /*
     * 2026-09-19, from the log: `claude done` and then `claude prompt` 134 ms
     * later. He had already typed the next thing, so a `Claude done` popping up
     * afterwards is news about a turn he has visibly moved past. The same
     * shape covers a Codex subagent finishing while the main turn carries on.
     */
    const walder = new Behaviour();
    walder.onHook('done', 'claude', T0);
    expect(shape(walder.onHook('prompt', 'claude', T0 + 134))).toEqual([]);
    expect(shape(walder.onTick(T0 + HOOK_GRACE_MS))).toEqual([]);
    expect(walder.bubble).toBeNull();
  });

  it('drops a held done on a resume too, and not on the other tool’s', () => {
    const walder = new Behaviour();
    walder.onHook('done', 'codex', T0);
    walder.onHook('resume', 'claude', T0 + 100);
    walder.onHook('resume', 'codex', T0 + 200);
    expect(shape(walder.onTick(T0 + HOOK_GRACE_MS))).toEqual([]);
    expect(walder.bubble).toBeNull();
  });

  it('clears a live waiting when the same tool finishes its turn', () => {
    // The turn ended, so the `?` left over from a `PermissionRequest` in the
    // middle of it is a statement about a session that has stopped asking.
    const walder = new Behaviour();
    hook(walder, 'waiting', 'claude', T0);
    expect(walder.bubble?.text).toBe('Claude waiting');

    // Not the other tool's: Codex finishing says nothing about Claude Code.
    expect(shape(walder.onHook('done', 'codex', T0 + 4_000))).toEqual([]);
    expect(walder.bubble?.text).toBe('Claude waiting');

    expect(shape(walder.onHook('done', 'claude', T0 + 5_000))).toEqual(['bubble:none']);
    expect(walder.bubble).toBeNull();

    // And both `done`s are still in their own graces, in the order they fired.
    expect(bubbleTexts(walder.onTick(T0 + 4_000 + HOOK_GRACE_MS))).toEqual(['Codex done']);
    expect(shape(walder.onTick(T0 + 5_000 + HOOK_GRACE_MS))).toEqual([]);
    expect(bubbleTexts(walder.onPet(T0 + 20_000))).toEqual(['Claude done']);
  });

  it('clears a queued waiting when that tool finishes, leaving the other', () => {
    const walder = new Behaviour();
    // A bark holds the screen, so both head-tilts are queued rather than up.
    walder.onUsage(fiveHour(82), T0);
    hook(walder, 'waiting', 'claude', T0 + 1_000);
    hook(walder, 'waiting', 'codex', T0 + 2_000);
    walder.onHook('done', 'claude', T0 + 6_000);

    expect(bubbleTexts(walder.onPet(T0 + 7_000))).toEqual(['Codex waiting']);
  });

  it('lets a resume clear a live waiting, and never shows anything itself', () => {
    /*
     * `PostToolUse`: the owner approved a command and it has run, so the `?`
     * is over — but he may not have looked at the terminal at all, so there is
     * nothing to tell him either. This is the only hook kind that can never
     * put a bubble on screen.
     */
    const walder = new Behaviour();
    hook(walder, 'waiting', 'codex', T0);
    expect(shape(walder.onHook('resume', 'codex', T0 + 10_000))).toEqual(['bubble:none']);
    expect(walder.bubble).toBeNull();
    expect(walder.nextDeadlineAt()).toBeNull();
    // Nothing later, either: a resume queues nothing.
    expect(shape(walder.onTick(T0 + 60_000))).toEqual([]);
  });

  it('leaves a done perk alone on a resume, and takes it on a prompt', () => {
    // A `prompt` means he typed, so he has plainly seen the reply finish. A
    // `resume` fires inside a turn he may never have looked at.
    const stays = new Behaviour();
    hook(stays, 'done', 'claude', T0);
    expect(shape(stays.onHook('resume', 'claude', T0 + 10_000))).toEqual([]);
    expect(stays.bubble?.kind).toBe('perk');

    const goes = new Behaviour();
    hook(goes, 'done', 'claude', T0);
    expect(shape(goes.onHook('prompt', 'claude', T0 + 10_000))).toEqual(['bubble:none']);
    expect(goes.bubble).toBeNull();
  });
});

/**
 * `onSeen`: the owner walked back to the terminal, so there is nothing left to
 * tell him about it.
 *
 * His own words (2026-09-21): the `done` should go away when he comes back.
 * `main/index.ts` owns the hard half — matching the frontmost application
 * against the application each session's pid is running inside — and all that
 * reaches here is the tool's name.
 */
describe('coming back to the terminal', () => {
  it('clears that tool’s perk and its head-tilt, on screen', () => {
    const perk = new Behaviour();
    hook(perk, 'done', 'claude', T0);
    expect(shape(perk.onSeen('claude', T0 + 10_000))).toEqual(['bubble:none']);
    expect(perk.bubble).toBeNull();

    const tilt = new Behaviour();
    hook(tilt, 'waiting', 'claude', T0);
    expect(shape(tilt.onSeen('claude', T0 + 10_000))).toEqual(['bubble:none']);
    expect(tilt.bubble).toBeNull();
  });

  it('clears a queued one too, so it cannot surface on the next click', () => {
    const walder = new Behaviour();
    // A bark holds the screen; both hooks are queued behind it.
    walder.onUsage(fiveHour(82), T0);
    hook(walder, 'done', 'claude', T0 + 1_000);
    hook(walder, 'done', 'codex', T0 + 2_000);

    expect(shape(walder.onSeen('claude', T0 + 6_000))).toEqual([]);
    // Codex's survives — he came back to one terminal, not to both.
    expect(bubbleTexts(walder.onPet(T0 + 7_000))).toEqual(['Codex done']);
    expect(shape(walder.onPet(T0 + 8_000))).toEqual(['play:pet>idle', 'bubble:none']);
  });

  it('cancels one still inside its grace, so it is never shown at all', () => {
    // He is already looking at the terminal when the turn ends. Saying
    // "Claude done" three seconds later, at the window he is reading, is the
    // interruption this whole release is about.
    const walder = new Behaviour();
    walder.onHook('done', 'claude', T0);
    expect(shape(walder.onSeen('claude', T0 + 500))).toEqual([]);
    expect(walder.nextDeadlineAt()).toBeNull();
    expect(shape(walder.onTick(T0 + HOOK_GRACE_MS))).toEqual([]);
    expect(walder.bubble).toBeNull();
  });

  it('says nothing about the other tool, or about a bark', () => {
    const walder = new Behaviour();
    hook(walder, 'done', 'codex', T0);
    expect(shape(walder.onSeen('claude', T0 + 10_000))).toEqual([]);
    expect(walder.bubble?.text).toBe('Codex done');

    // A usage bark is not about a session at all, so walking back to a
    // terminal must not take it off the screen.
    const barking = new Behaviour();
    barking.onUsage(fiveHour(82), T0);
    expect(shape(barking.onSeen('claude', T0 + 1_000))).toEqual([]);
    expect(barking.bubble?.kind).toBe('nudge');
  });
});

describe('resync, for a renderer that loaded late or came back', () => {
  it('repeats the face and the bubble he is holding, and changes nothing', () => {
    const walder = new Behaviour();
    // 60 %: a face without a bark, so the head-tilt is the bubble on screen.
    walder.onUsage(fiveHour(60), T0);
    hook(walder, 'waiting', 'claude', T0 + 1000);
    const before = walder.nextDeadlineAt();
    const again = walder.resync();
    expect(shape(again)).toEqual(['expression:neutral', 'play:tilt>hold', 'bubble:waiting']);
    expect(bubbleTexts(again)).toEqual(['Claude waiting']);
    expect(walder.resync()).toEqual(again);
    expect(walder.nextDeadlineAt()).toBe(before);
    // Marked as a replay: the renderer redraws it and does not bark again.
    const bubbleEvent = again.find((e) => e.type === 'bubble');
    expect(bubbleEvent).toMatchObject({ replay: true });
    // A live bubble carries no such mark.
    const fresh = new Behaviour();
    const live = hook(fresh, 'waiting', 'claude', T0).find((e) => e.type === 'bubble');
    expect(live).toBeDefined();
    expect((live as { replay?: true }).replay).toBeUndefined();
  });

  it('repeats only the face when there is nothing to say', () => {
    const walder = new Behaviour();
    expect(shape(walder.resync())).toEqual(['expression:confused']);
    walder.onUsage(fiveHour(20), T0);
    expect(shape(walder.resync())).toEqual(['expression:happy']);
  });

  /*
   * Windows audit 2026-11 §5 item 5: a renderer that crashed under a Codex
   * `done` came back with the bubble but the plain face, because the replay
   * carried no pose. Each held bubble's gesture is asked for again, before its
   * bubble, the way it was when the bubble first came up.
   */
  it('re-asks for the perk under a done, so the ears come back up', () => {
    const walder = new Behaviour();
    walder.onUsage(fiveHour(60), T0);
    hook(walder, 'done', 'codex', T0 + 1000);
    expect(shape(walder.resync())).toEqual(['expression:neutral', 'play:perk>idle', 'bubble:perk']);
  });

  it('re-asks for the held tilt under a ?, so the head comes back cocked', () => {
    const walder = new Behaviour();
    walder.onUsage(fiveHour(60), T0);
    hook(walder, 'waiting', 'codex', T0 + 1000);
    expect(shape(walder.resync())).toEqual(['expression:neutral', 'play:tilt>hold', 'bubble:waiting']);
  });

  it('does not bark again under a bark it is redrawing', () => {
    const walder = new Behaviour();
    walder.onUsage(fiveHour(82), T0);
    expect(shape(walder.resync())).toEqual(['expression:worried', 'bubble:nudge']);
  });

  it('resurrects no pose once the ? or the done has been cleared (7.15a)', () => {
    const waiting = new Behaviour();
    waiting.onUsage(fiveHour(60), T0);
    hook(waiting, 'waiting', 'claude', T0 + 1000);
    expect(shape(waiting.onHook('prompt', 'claude', T0 + 6000))).toEqual(['bubble:none']);
    expect(shape(waiting.resync())).toEqual(['expression:neutral']);

    const done = new Behaviour();
    done.onUsage(fiveHour(60), T0);
    hook(done, 'done', 'codex', T0 + 1000);
    done.onPet(T0 + 6000);
    expect(done.bubble).toBeNull();
    expect(shape(done.resync())).toEqual(['expression:neutral']);
  });

  it('lands on the held last frame in Still mode too (7.15b)', () => {
    // Still mode lives in the renderer: a `play` there is settled straight onto
    // its last frame (`settledClock`) and then given its `then`. On the shipped
    // art both replayed gestures must park there, not release to the face.
    const walder = new Behaviour();
    walder.onUsage(fiveHour(60), T0);
    const animations = shipped.animations as unknown as Record<string, Animation>;
    for (const [i, kind] of (['done', 'waiting'] as const).entries()) {
      const at = T0 + 1000 + i * 60_000;
      hook(walder, kind, 'codex', at);
      const replayed = walder.resync().filter((e) => e.type === 'play');
      expect(replayed).toHaveLength(1);
      const { animation, then } = replayed[0] as { animation: string; then: 'idle' | 'hold' };
      const art = animations[animation];
      expect(art).toBeDefined();
      expect(playOutcome(resolveThen(then, art!.hold === true))).toBe('park');
      expect(settledClock(timingOf({ ...art!, loopFrom: null })).index).toBe(art!.frames.length - 1);
      walder.onPet(at + 10_000);
    }
  });
});

describe('usage and hooks: which one gets the screen', () => {
  it('shows a queued perk only after the bark has been dismissed', () => {
    const walder = new Behaviour();
    const bark = walder.onUsage(fiveHour(82), T0);
    expect(shape(bark)).toEqual(['expression:worried', 'play:bark>idle', 'bubble:nudge']);

    // The perk waits: a threshold warning must not be pushed off screen by a
    // "woof" that means nothing in comparison.
    expect(shape(hook(walder, 'done', 'claude', T0 + 1000))).toEqual([]);
    expect(walder.bubble?.kind).toBe('nudge');

    const afterPet = walder.onPet(T0 + 2000);
    expect(shape(afterPet)).toEqual([
      'play:pet>idle',
      'bubble:none',
      'play:perk>idle',
      'bubble:perk'
    ]);
    expect(bubbleTexts(afterPet)).toEqual(['Claude done']);
  });

  it('keeps the perk queued when a higher threshold supersedes the bark', () => {
    /*
     * This was 'shows a queued perk after the bark times out too': a bark had
     * two ways off the screen, and the queue had to drain on both of them. The
     * timeout is gone, and the second way out is now a fresh crossing of the
     * *same* window taking the screen from its own older bark.
     *
     * That one must NOT promote the queue, and the difference is the whole
     * reason this case is still here: a supersede is one warning replacing
     * itself in place, not a warning being dismissed. Showing the `woof` there
     * would put a "woof" on screen while the allowance the owner has not
     * acknowledged climbed from 82 % to 86 % behind it.
     */
    const walder = new Behaviour();
    walder.onUsage(fiveHour(82), T0);
    hook(walder, 'done', 'claude', T0 + 1000);

    const higher = walder.onUsage(fiveHour(86), T0 + 180_000);
    // No `bubble:none` and no perk: the bark's text is overwritten in place.
    expect(shape(higher)).toEqual(['play:bark>idle', 'bubble:nudge']);
    expect(bubbleTexts(higher)).toEqual(['Claude 5h: 86% used']);

    // The perk is still waiting, and the click is what lets it through.
    expect(shape(walder.onPet(T0 + 180_001))).toEqual([
      'play:pet>idle',
      'bubble:none',
      'play:perk>idle',
      'bubble:perk'
    ]);
  });

  /**
   * The priority runs the other way round too: a bark arriving over a live perk
   * takes the screen immediately. A "woof" that has already been seen has done
   * its whole job, while a threshold warning delayed by five seconds is a
   * warning shown after the thing it warns about.
   */
  it('takes the screen from a live perk, and does not re-queue it', () => {
    const walder = new Behaviour();
    hook(walder, 'done', 'claude', T0);
    const bark = walder.onUsage(fiveHour(82), T0 + 100);
    expect(shape(bark)).toEqual(['expression:worried', 'play:bark>idle', 'bubble:nudge']);
    expect(bubbleTexts(bark)).toEqual(['Claude 5h: 82% used']);
    expect(walder.bubble?.kind).toBe('nudge');
    // The perk is gone for good, not waiting behind the bark.
    expect(shape(walder.onPet(T0 + 200))).toEqual(['play:pet>idle', 'bubble:none']);
  });

  /* ------------------------------------------- a head-tilt outranks the bark */

  /** A `waiting` on screen and a threshold bark deferred behind it. */
  function deferred(pct = 82): { walder: Behaviour; all: SceneEvent[] } {
    const walder = new Behaviour();
    const all = [...hook(walder, 'waiting', 'claude', T0)];
    all.push(...walder.onUsage(fiveHour(pct), T0 + 1_000));
    return { walder, all };
  }

  it('defers a bark behind a live head-tilt, and does not disturb the pose', () => {
    const walder = new Behaviour();
    const tilt = hook(walder, 'waiting', 'claude', T0);
    expect(shape(tilt)).toEqual(['play:tilt>hold', 'bubble:waiting']);

    // Only the face moves. No `play`, so the held pose is not released; no
    // `bubble`, so the renderer never drops the `?` decor (`applyScene` takes
    // any `bubble:none` as the cue to let go of both).
    const bark = walder.onUsage(fiveHour(82), T0 + 1_000);
    expect(shape(bark)).toEqual(['expression:worried']);
    expect(walder.bubble?.kind).toBe('waiting');
    expect(walder.bubble?.text).toBe('Claude waiting');
    // The machine believes its bark is up, and in the sense that matters it is:
    // it is at the front of the queue and nothing else can take that place.
    expect(walder.nudgeMachineActive).toBe(true);
    assertInvariants([...tilt, ...bark]);
  });

  /**
   * 0.2.8 QA, Windows R9, row 7.15 — the same row from a *lying* start. The
   * snapshot that crosses the threshold also stands him up, and the `mode` it
   * brings makes the renderer drop whatever override is playing; the `wake` that
   * used to follow it replayed the plain standing loop over the tilt, and the
   * `?` (drawn on the tilt's frames only) went with it while the bubble still
   * said `Codex waiting`. The tilt must be asked for again after the `mode`.
   */
  it('keeps the held tilt when the threshold snapshot also stands him up (lie → stand)', () => {
    const walder = new Behaviour();
    const all = [...walder.onUsage(weekly(10, 100), T0)];
    expect(walder.box).toBe('lie_down');
    // The weekly pool's own 100 % bark, clicked away: a lying dog, nothing up.
    all.push(...walder.onPet(T0 + 500));
    expect(walder.bubble).toBeNull();

    const tilt = hook(walder, 'waiting', 'codex', T0 + 1_000);
    all.push(...tilt);
    // The tilt plays over the lie; the box does not change for it.
    expect(shape(tilt)).toEqual(['play:tilt>hold', 'bubble:waiting']);
    expect(walder.box).toBe('lie_down');

    const inject = walder.onUsage(weekly(82, 82), T0 + 2_000);
    all.push(...inject);
    // The face, the box he is told to stand in, and the tilt again after it —
    // no `wake` (a stand-up gesture is the pose moving) and no `bubble`.
    expect(shape(inject)).toEqual(['expression:worried', 'mode:stand', 'play:tilt>hold']);
    expect(walder.box).toBe('stand');
    expect(walder.bubble?.kind).toBe('waiting');
    expect(walder.bubble?.text).toBe('Codex waiting');
    expect(walder.nudgeMachineActive).toBe(true);

    // Click 1: the tilt releases and the bark appears in the same motion.
    const first = walder.onPet(T0 + 3_000);
    all.push(...first);
    expect(shape(first)).toEqual(['play:pet>idle', 'bubble:none', 'play:bark>idle', 'bubble:nudge']);
    expect(bubbleTexts(first)).toEqual(['Claude 5h: 82% used']);

    // Click 2: it clears, and he stays standing.
    const second = walder.onPet(T0 + 4_000);
    all.push(...second);
    expect(shape(second)).toEqual(['play:pet>idle', 'bubble:none']);
    expect(walder.bubble).toBeNull();
    expect(walder.box).toBe('stand');
    assertInvariants(all);
  });

  /**
   * The other direction, which the row did not exercise but the same `mode`
   * breaks: a pool that reaches the lie thresholds during a wait. P2-3b's rule is
   * that a bubble plays over either lie and returns to it, so the box moves (the
   * window is the same size) but the head stays cocked with the `?` up, and he
   * lies down only when the `?` clears.
   */
  it('keeps the held tilt when the threshold snapshot lays him down (stand → lie)', () => {
    const walder = new Behaviour();
    const all = [...walder.onUsage(weekly(45, 45), T0)];
    expect(walder.box).toBe('stand');

    all.push(...hook(walder, 'waiting', 'codex', T0 + 1_000));

    const inject = walder.onUsage(weekly(100, 100), T0 + 2_000);
    all.push(...inject);
    expect(shape(inject)).toEqual(['expression:out', 'mode:lie_down', 'play:tilt>hold']);
    expect(walder.box).toBe('lie_down');
    expect(walder.bubble?.text).toBe('Codex waiting');

    // The click that clears the `?` is the `bubble:none` that releases the held
    // pose in the renderer; the deferred bark plays over the lie, and he is
    // still lying when it is gone.
    const first = walder.onPet(T0 + 3_000);
    all.push(...first);
    expect(shape(first)).toEqual(['play:pet>idle', 'bubble:none', 'play:bark>idle', 'bubble:nudge']);
    expect(walder.box).toBe('lie_down');
    assertInvariants(all);
  });

  /**
   * The sibling of 7.15: every bubble wears a gesture, and a `mode` drops it.
   * A held perk keeps its ears up across the box change, and a bark that
   * arrives in the same snapshot as the box it lies down in is not cut short.
   */
  it('keeps a held perk across a posture change, both ways', () => {
    const walder = new Behaviour({ levels: [] });
    walder.onUsage(weekly(10, 96), T0);
    expect(shape(hook(walder, 'done', 'codex', T0 + 1_000))).toEqual(['play:perk>idle', 'bubble:perk']);
    // lie_down → stand: the perk again, not the stand-up `wake` over it.
    expect(shape(walder.onUsage(weekly(10, 45), T0 + 5_000))).toEqual(['mode:stand', 'play:perk>idle']);
    // stand → lie: the perk again over the new box.
    expect(shape(walder.onUsage(weekly(10, 92), T0 + 6_000))).toEqual(['mode:lie', 'play:perk>idle']);
    expect(walder.bubble?.text).toBe('Codex done');
  });

  it('plays the bark after the box it lies down in, not before', () => {
    const walder = new Behaviour();
    walder.onUsage(weekly(10, 45), T0);
    const events = walder.onUsage(weekly(10, 92), T0 + 1_000);
    expect(shape(events)).toEqual(['play:bark>idle', 'bubble:nudge', 'mode:lie', 'play:bark>idle']);
    // Lie → stand with an old bark still up: no second bark, the ordinary wake.
    expect(shape(walder.onUsage(weekly(10, 45), T0 + 60_000))).toEqual(['mode:stand', 'play:wake>idle']);
  });

  it('still stands him up with a wake when no `?` is held (lie → stand, nothing up)', () => {
    const walder = new Behaviour({ levels: [] });
    walder.onUsage(weekly(10, 100), T0);
    expect(shape(walder.onUsage(weekly(10, 45), T0 + 1_000))).toEqual(['mode:stand', 'play:wake>idle']);
  });

  it('promotes the deferred bark on the pet that clears the tilt', () => {
    const { walder, all } = deferred();

    const pet = walder.onPet(T0 + 2_000);
    all.push(...pet);
    expect(shape(pet)).toEqual([
      'play:pet>idle',
      'bubble:none',
      'play:bark>idle',
      'bubble:nudge'
    ]);
    expect(bubbleTexts(pet)).toEqual(['Claude 5h: 82% used']);
    // Promoted *as the machine's*, which is the whole point of carrying the
    // flag through the queue: the next click has to reach `machine.onPet`.
    expect(walder.bubble?.machine).toBe(true);

    const second = walder.onPet(T0 + 3_000);
    all.push(...second);
    expect(shape(second)).toEqual(['play:pet>idle', 'bubble:none']);
    expect(walder.bubble).toBeNull();
    expect(walder.nudgeMachineActive).toBe(false);
    assertInvariants(all);
  });

  it('promotes the deferred bark when a prompt clears the tilt', () => {
    const { walder, all } = deferred();

    const prompt = walder.onHook('prompt', 'claude', T0 + 2_000);
    all.push(...prompt);
    expect(shape(prompt)).toEqual(['bubble:none', 'play:bark>idle', 'bubble:nudge']);
    expect(bubbleTexts(prompt)).toEqual(['Claude 5h: 82% used']);
    assertInvariants(all);
  });

  it('promotes a deferred bark when the wait goes stale', () => {
    const { walder, all } = deferred();

    const stale = walder.onTick(T0 + HOOK_GRACE_MS + WAITING_STALE_MS);
    all.push(...stale);
    expect(shape(stale)).toEqual(['bubble:none', 'play:bark>idle', 'bubble:nudge']);
    expect(walder.bubble?.machine).toBe(true);
    assertInvariants(all);
  });

  it('replaces the deferred bark in place when the same window supersedes it', () => {
    // A supersede arrives as a second `show` with no `clear`, so a queue that
    // appended would hand the owner 82 % and then 86 % about one allowance —
    // two clicks for one fact, the second of them stale on arrival.
    const { walder, all } = deferred();
    all.push(...walder.onUsage(fiveHour(86), T0 + 180_000));
    expect(walder.bubble?.kind).toBe('waiting');

    const pet = walder.onPet(T0 + 180_001);
    all.push(...pet);
    expect(bubbleTexts(pet)).toEqual(['Claude 5h: 86% used']);

    // And exactly one bark was queued: the next click leaves nothing behind.
    const second = walder.onPet(T0 + 180_002);
    all.push(...second);
    expect(shape(second)).toEqual(['play:pet>idle', 'bubble:none']);
    expect(walder.bubble).toBeNull();
    assertInvariants(all);
  });

  it('puts a deferred bark ahead of a perk that was already queued', () => {
    // The bark goes to the *front*, like an exhaustion bark: the perk was
    // queued behind the tilt as ordinary news, and a threshold warning is not.
    const walder = new Behaviour();
    const all = [...hook(walder, 'waiting', 'claude', T0)];
    all.push(...hook(walder, 'done', 'codex', T0 + 500));
    all.push(...walder.onUsage(fiveHour(82), T0 + 1_000));

    const first = walder.onPet(T0 + 2_000);
    all.push(...first);
    expect(bubbleTexts(first)).toEqual(['Claude 5h: 82% used']);

    const second = walder.onPet(T0 + 3_000);
    all.push(...second);
    expect(bubbleTexts(second)).toEqual(['Codex done']);
    assertInvariants(all);
  });

  it('defers a bark behind a Codex head-tilt too', () => {
    // The rule is about the pose, not about which tool struck it: Codex waiting
    // on an approval is work stopped exactly as Claude Code's is.
    const walder = new Behaviour();
    const all = [...hook(walder, 'waiting', 'codex', T0)];
    all.push(...walder.onUsage(fiveHour(82), T0 + 1_000));
    expect(walder.bubble?.text).toBe('Codex waiting');
    expect(walder.nudgeMachineActive).toBe(true);

    const prompt = walder.onHook('prompt', 'codex', T0 + 2_000);
    all.push(...prompt);
    expect(bubbleTexts(prompt)).toEqual(['Claude 5h: 82% used']);
    assertInvariants(all);
  });
});

describe('fullscreen sleep', () => {
  it('curls up when a video starts and stretches when it ends', () => {
    const walder = new Behaviour();
    const asleep = walder.setFullscreen(true, T0);
    expect(shape(asleep)).toEqual(['mode:sleep', 'play:sleep>sleep']);
    expect(walder.box).toBe('sleep');

    // Redundant reports change nothing.
    expect(shape(walder.setFullscreen(true, T0 + 1000))).toEqual([]);

    const awake = walder.setFullscreen(false, T0 + 2000);
    expect(shape(awake)).toEqual(['mode:stand', 'play:wake>idle']);
    expect(walder.box).toBe('stand');
    assertInvariants([...asleep, ...awake]);
  });

  it('emits nothing on leaving fullscreen he never fell asleep in', () => {
    const walder = new Behaviour();
    hook(walder, 'waiting', 'claude', T0);
    // A bubble was up, so entering fullscreen did not put him to sleep.
    expect(shape(walder.setFullscreen(true, T0 + 100))).toEqual([]);
    expect(walder.box).toBe('stand');
    expect(shape(walder.setFullscreen(false, T0 + 200))).toEqual([]);
  });

  it('goes to sleep as soon as the bubble that kept him up is dismissed', () => {
    const walder = new Behaviour();
    hook(walder, 'done', 'claude', T0);
    expect(shape(walder.setFullscreen(true, T0 + 100))).toEqual([]);
    // No `play:pet` in front of it: the same click sends him to the tiny box,
    // and a stand-box wiggle there would be clipped.
    expect(shape(walder.onPet(T0 + 5_000))).toEqual([
      'bubble:none',
      'mode:sleep',
      'play:sleep>sleep'
    ]);
  });

  /**
   * The headline sequence, and the one the stage exists for: a threshold is
   * crossed while a film is playing.
   */
  it('wakes for a bark mid-video, then goes back to sleep when petted', () => {
    const walder = new Behaviour();
    const all: SceneEvent[] = [];

    const asleep = walder.setFullscreen(true, T0);
    all.push(...asleep);
    expect(shape(asleep)).toEqual(['mode:sleep', 'play:sleep>sleep']);

    const bark = walder.onUsage(fiveHour(82), T0 + 60_000);
    all.push(...bark);
    // `mode:stand` before `play:wake`: the window has to be the standing size
    // before a standing animation starts in it.
    expect(shape(bark)).toEqual([
      'expression:worried',
      'mode:stand',
      'play:wake>idle',
      'play:bark>idle',
      'bubble:nudge'
    ]);
    expect(bubbleTexts(bark)).toEqual(['Claude 5h: 82% used']);
    expect(walder.box).toBe('stand');

    const pet = walder.onPet(T0 + 61_000);
    all.push(...pet);
    // No `play:pet`: the same click sends him straight back to the tiny box, and
    // a stand-box wiggle in a sleep-sized window would be clipped.
    expect(shape(pet)).toEqual(['bubble:none', 'mode:sleep', 'play:sleep>sleep']);
    expect(walder.box).toBe('sleep');

    assertInvariants(all);
  });

  it('wakes for a perk mid-video and sleeps again when it is petted away', () => {
    const walder = new Behaviour();
    walder.setFullscreen(true, T0);
    expect(shape(hook(walder, 'done', 'claude', T0 + 1000))).toEqual([
      'mode:stand',
      'play:wake>idle',
      'play:perk>idle',
      'bubble:perk'
    ]);
    expect(shape(walder.onPet(T0 + 6000))).toEqual([
      'bubble:none',
      'mode:sleep',
      'play:sleep>sleep'
    ]);
  });

  it('stays awake for a wait right up to its staleness limit, then curls up', () => {
    const walder = new Behaviour();
    walder.setFullscreen(true, T0);
    const all = [...hook(walder, 'waiting', 'claude', T0 + 1000)];
    expect(walder.box).toBe('stand');
    const up = T0 + 1000 + HOOK_GRACE_MS;

    // A film is no reason to stop telling him a tool is blocked on him.
    expect(shape(walder.onTick(up + WAITING_STALE_MS - 1))).toEqual([]);
    expect(walder.box).toBe('stand');

    // And at the limit the `?` goes, which is what lets him lie back down.
    const stale = walder.onTick(up + WAITING_STALE_MS);
    all.push(...stale);
    expect(shape(stale)).toEqual(['bubble:none', 'mode:sleep', 'play:sleep>sleep']);
    expect(walder.box).toBe('sleep');
    assertInvariants(all);
  });
});

/**
 * The hide-when-idle mode: he is not on screen unless he has something to say.
 *
 * Written as sequences for the same reason as everything above, and with one
 * extra worry of its own: every bug in here is a dog who is *not there*. A
 * missed `visible:true` is a mascot that has silently stopped working, and there
 * is nothing on screen to hint at why — so each trigger for "appear" gets its
 * own case, including the two that have no bubble to ride on (`out` and
 * `confused`).
 */
describe('presence: hide when idle', () => {
  /** The mode on and the dog already gone — the starting point for most cases. */
  function hidden(opts: { levels?: number[]; lingerMs?: number } = {}): {
    walder: Behaviour;
    all: SceneEvent[];
  } {
    const walder = new Behaviour(opts);
    const all: SceneEvent[] = [];
    all.push(...walder.setHideWhenIdle(true, T0));
    expect(shape(all)).toEqual(['visible:false']);
    expect(walder.hidden).toBe(true);
    return { walder, all };
  }

  it('emits nothing at all while the mode is off', () => {
    const walder = new Behaviour();
    const all: SceneEvent[] = [
      ...walder.onUsage(fiveHour(20), T0),
      ...hook(walder, 'done', 'claude', T0 + 1000),
      ...walder.onPet(T0 + 2000),
      ...walder.onTick(T0 + 60_000)
    ];
    expect(all.filter((event) => event.type === 'visible')).toEqual([]);
    expect(walder.hidden).toBe(false);
    expect(walder.hideWhenIdleEnabled).toBe(false);
    // Nothing on the clock either: the linger must not run while the mode is off.
    expect(walder.nextDeadlineAt()).toBeNull();
    assertInvariants(all);
  });

  it('turning the mode on with nothing to say hides him immediately', () => {
    // A keypress or a menu tick has to act now. Eight seconds of nothing
    // happening would read as a shortcut that did not register.
    const { walder } = hidden();
    expect(walder.hideWhenIdleEnabled).toBe(true);
  });

  it('turning it on while a bubble is up waits for the bubble, then lingers', () => {
    const walder = new Behaviour();
    const all: SceneEvent[] = [];
    all.push(...hook(walder, 'done', 'claude', T0));

    all.push(...walder.setHideWhenIdle(true, T0 + 1000));
    // Nothing: cutting a `woof` short is the same mistake as hiding him late.
    expect(shape(walder.setHideWhenIdle(true, T0 + 1000))).toEqual([]);
    expect(walder.hidden).toBe(false);

    // The click is the only thing that takes a `woof` down, and the eight
    // seconds start from it.
    const cleared = walder.onPet(T0 + 5000);
    all.push(...cleared);
    expect(shape(cleared)).toEqual(['play:pet>idle', 'bubble:none']);
    expect(walder.nextDeadlineAt()).toBe(T0 + 5000 + LINGER_MS);

    const gone = walder.onTick(T0 + 5000 + LINGER_MS);
    all.push(...gone);
    expect(shape(gone)).toEqual(['visible:false']);
    assertInvariants(all);
  });

  it('shows him for a bark, wake animation first, bubble after, window last', () => {
    const { walder, all } = hidden();
    const bark = walder.onUsage(fiveHour(82), T0 + 60_000);
    all.push(...bark);
    // No `mode`: a hidden dog is a hidden *standing* dog unless something is
    // fullscreen, so there is no box change to make. The wake is emitted anyway —
    // appearing with no animation would be a dog materialising out of nothing.
    expect(shape(bark)).toEqual([
      'expression:worried',
      'play:wake>idle',
      'play:bark>idle',
      'bubble:nudge',
      'visible:true'
    ]);
    // The order that matters, spelled out: `bubble` widens the window and
    // `visible` puts it on screen, so a `visible:true` in front of the bubble
    // shows one frame of a narrow, bubble-less dog.
    expect(shape(bark).indexOf('visible:true')).toBeGreaterThan(
      shape(bark).indexOf('bubble:nudge')
    );
    expect(bubbleTexts(bark)).toEqual(['Claude 5h: 82% used']);
    expect(walder.hidden).toBe(false);
    // Nothing on the linger clock while a bubble is up — and nothing on the
    // bubble's own clock either, so a hidden-mode dog brought back by a bark
    // stays until he is clicked. That is deliberate: the mode is meant to keep
    // him out of the way, not to time-limit the warning it brought him back for.
    expect(walder.nextDeadlineAt()).toBeNull();
    expect(walder.bubble?.kind).toBe('nudge');
    assertInvariants(all);
  });

  it('leaves 8 s after the bubble clears, and a pet restarts those 8 s', () => {
    const { walder, all } = hidden();
    const perk = hook(walder, 'done', 'claude', T0 + 1000);
    all.push(...perk);
    // The perk-while-hidden order, the same rule as the bark: bubble first, then
    // the window goes on screen around it.
    expect(shape(perk)).toEqual(['play:wake>idle', 'play:perk>idle', 'bubble:perk', 'visible:true']);

    // The click that takes the `woof` down is also the start of the countdown —
    // the linger begins when the last bubble clears, whatever cleared it.
    const cleared = walder.onPet(T0 + 5000);
    all.push(...cleared);
    expect(shape(cleared)).toEqual(['play:pet>idle', 'bubble:none']);
    const firstDeadline = T0 + 5000 + LINGER_MS;
    expect(walder.nextDeadlineAt()).toBe(firstDeadline);

    // Petting him two seconds before he would have gone.
    const pet = walder.onPet(firstDeadline - 2000);
    all.push(...pet);
    expect(shape(pet)).toEqual(['play:pet>idle']);
    expect(walder.nextDeadlineAt()).toBe(firstDeadline - 2000 + LINGER_MS);

    // The old deadline passes and he is still there.
    expect(shape(walder.onTick(firstDeadline))).toEqual([]);
    expect(walder.hidden).toBe(false);

    const gone = walder.onTick(firstDeadline - 2000 + LINGER_MS);
    all.push(...gone);
    expect(shape(gone)).toEqual(['visible:false']);
    assertInvariants(all);
  });

  it('leaves at exactly LINGER_MS, not a tick before', () => {
    const { walder } = hidden();
    hook(walder, 'done', 'claude', T0 + 1000);
    walder.onPet(T0 + 5000);
    const due = T0 + 5000 + LINGER_MS;
    expect(shape(walder.onTick(due - 1))).toEqual([]);
    expect(walder.hidden).toBe(false);
    expect(shape(walder.onTick(due))).toEqual(['visible:false']);
  });

  it('a bark during the linger keeps him up and restarts the countdown', () => {
    const { walder, all } = hidden();
    // A `woof` brings him out, and the click that dismisses it starts the eight
    // seconds.
    all.push(...hook(walder, 'done', 'claude', T0 + 1000));
    all.push(...walder.onPet(T0 + 5000));
    expect(walder.hidden).toBe(false);
    expect(walder.nextDeadlineAt()).toBe(T0 + 5000 + LINGER_MS);

    const barkAt = T0 + 5000 + 2000;
    const bark = walder.onUsage(fiveHour(82), barkAt);
    all.push(...bark);
    // Already on screen: no second `visible:true`, and no wake.
    expect(shape(bark)).toEqual(['expression:worried', 'play:bark>idle', 'bubble:nudge']);
    // The linger is off the clock entirely while the bark is up — and the bark
    // has no clock of its own, so there is no deadline at all until it is
    // clicked away. He stays on screen for as long as the warning does.
    expect(walder.nextDeadlineAt()).toBeNull();
    // …and the countdown starts again from the moment it clears, not from where
    // it was.
    const clearedAt = barkAt + 3000;
    all.push(...walder.onPet(clearedAt));
    expect(walder.nextDeadlineAt()).toBe(clearedAt + LINGER_MS);
    assertInvariants(all);
  });

  it('a snapshot with nothing to say leaves a hidden dog hidden', () => {
    const { walder } = hidden();
    // No bubble, no "needs you" face: nothing here is a reason to appear, and a
    // dog who popped up for every three-minute poll would be the whole point of
    // the mode undone.
    expect(shape(walder.onUsage(fiveHour(20), T0 + 1000))).toEqual(['expression:happy']);
    expect(walder.hidden).toBe(true);
    expect(walder.nextDeadlineAt()).toBeNull();
  });

  it('shows him when the face turns *out*, which has no bubble of its own', () => {
    // `levels: []` removes the barks, so the only thing that could bring him
    // back is the face itself.
    const { walder, all } = hidden({ levels: [] });
    const spent = walder.onUsage(fiveHour(100), T0 + 1000);
    all.push(...spent);
    expect(shape(spent)).toEqual(['expression:out', 'play:wake>idle', 'visible:true']);
    expect(walder.nextDeadlineAt()).toBe(T0 + 1000 + LINGER_MS);
    assertInvariants(all);
  });

  it('shows him once when the face turns confused, and not again on every poll', () => {
    const { walder, all } = hidden({ levels: [] });

    const broken = walder.onUsage(snapshot([]), T0 + 1000);
    all.push(...broken);
    expect(shape(broken)).toEqual(['expression:confused', 'play:wake>idle', 'visible:true']);

    all.push(...walder.onTick(T0 + 1000 + LINGER_MS));
    expect(walder.hidden).toBe(true);

    // Three minutes later the login is still broken. He does not come back to
    // say so again: the face has not *changed*.
    expect(shape(walder.onUsage(snapshot([]), T0 + 200_000))).toEqual([]);
    expect(walder.hidden).toBe(true);
    assertInvariants(all);
  });

  it('does not show him for a face that is merely worrying', () => {
    const { walder } = hidden({ levels: [] });
    // 90 % is the worried face and 96 % the exhausted one. Both are bad news,
    // and both have a bark to announce them — which is suppressed here. Only
    // *out* and *confused* bring him back on the face alone: the first means the
    // allowance is gone, the second that he cannot read it at all.
    expect(shape(walder.onUsage(fiveHour(90), T0 + 1000))).toEqual(['expression:worried']);
    expect(walder.hidden).toBe(true);
    expect(shape(walder.onUsage(fiveHour(96), T0 + 2000))).toEqual(['expression:exhausted']);
    expect(walder.hidden).toBe(true);
  });

  it('turning the mode off shows him with no wake animation', () => {
    const { walder, all } = hidden();
    const back = walder.setHideWhenIdle(false, T0 + 1000);
    all.push(...back);
    // He was never asleep — the window was hidden — so a stretch-and-stand here
    // would read as an animation glitch.
    expect(shape(back)).toEqual(['visible:true']);
    expect(walder.hidden).toBe(false);
    expect(walder.nextDeadlineAt()).toBeNull();
    // Setting it to what it already is changes nothing.
    expect(shape(walder.setHideWhenIdle(false, T0 + 2000))).toEqual([]);
    assertInvariants(all);
  });

  it('sleeps on the hidden window during fullscreen, and stands to bark', () => {
    const { walder, all } = hidden();

    const film = walder.setFullscreen(true, T0 + 1000);
    all.push(...film);
    // The box changes on a window nobody can see, which is right: the resize has
    // to have happened before he is shown.
    expect(shape(film)).toEqual(['mode:sleep', 'play:sleep>sleep']);
    expect(walder.hidden).toBe(true);

    const bark = walder.onUsage(fiveHour(82), T0 + 2000);
    all.push(...bark);
    expect(shape(bark)).toEqual([
      'expression:worried',
      'mode:stand',
      'play:wake>idle',
      'play:bark>idle',
      'bubble:nudge',
      'visible:true'
    ]);

    // He does *not* curl up the instant the bark clears: he is still on screen,
    // and a dog on screen stands. The eight seconds run in the standing box.
    const cleared = walder.onPet(T0 + 5000);
    all.push(...cleared);
    // The wiggle is still a stand-box one: he is on screen, so he is standing,
    // and the film only reclaims him when he leaves.
    expect(shape(cleared)).toEqual(['play:pet>idle', 'bubble:none']);
    expect(walder.box).toBe('stand');

    // And then both halves happen together, in this order: the window goes off
    // screen first, and the resize back to the tiny sleeping box happens behind
    // it rather than in front of the owner.
    const gone = walder.onTick(T0 + 5000 + LINGER_MS);
    all.push(...gone);
    expect(shape(gone)).toEqual(['visible:false', 'mode:sleep', 'play:sleep>sleep']);
    expect(walder.box).toBe('sleep');
    assertInvariants(all);
  });

  it('a film that starts during the linger leaves him standing until he goes', () => {
    // The same rule from the other side. Curling him up under the owner's eyes
    // and *then* hiding him is two visible changes where one will do.
    const walder = new Behaviour();
    const all: SceneEvent[] = [];
    all.push(...hook(walder, 'done', 'claude', T0));
    all.push(...walder.setHideWhenIdle(true, T0 + 500));

    const cleared = walder.onPet(T0 + 5000);
    all.push(...cleared);
    expect(shape(cleared)).toEqual(['play:pet>idle', 'bubble:none']);
    const lingerDue = T0 + 5000 + LINGER_MS;
    expect(walder.nextDeadlineAt()).toBe(lingerDue);

    const film = walder.setFullscreen(true, T0 + 6000);
    all.push(...film);
    expect(shape(film)).toEqual([]);
    expect(walder.box).toBe('stand');
    // The film did not touch the countdown either.
    expect(walder.nextDeadlineAt()).toBe(lingerDue);

    const gone = walder.onTick(lingerDue);
    all.push(...gone);
    expect(shape(gone)).toEqual(['visible:false', 'mode:sleep', 'play:sleep>sleep']);
    assertInvariants(all);
  });

  it('nextDeadlineAt is the linger, and nothing at all while a bubble is up', () => {
    /*
     * This was 'nextDeadlineAt is the earlier of the bubble and the linger'. The
     * `min` in `nextDeadlineAt` is still written as a min, but the only bubble
     * left with a ttl is the `…zzz`, and a bubble cancels the linger — so the
     * two clocks can no longer be running at once for anything to be earlier
     * than.
     *
     * What is pinned here is what always mattered: whichever clock is running
     * reaches the single timer in `main/behaviour.ts`, the `min` never returns
     * the clock that is *not* running, and an idle hidden Walder arms no timer
     * at all.
     */
    const { walder } = hidden();
    hook(walder, 'done', 'claude', T0 + 1000);
    // Bubble up: it has no ttl, and the linger is cancelled for as long as he
    // has something to say. Nothing is on the clock, and nothing needs to be —
    // the next thing that happens to him is a click.
    expect(walder.nextDeadlineAt()).toBeNull();

    walder.onPet(T0 + 5000);
    // Bubble gone: now the linger is the only deadline.
    expect(walder.nextDeadlineAt()).toBe(T0 + 5000 + LINGER_MS);

    walder.onTick(T0 + 5000 + LINGER_MS);
    // Hidden with nothing to say: no clock at all, which is what keeps an idle
    // Walder from waking the CPU.
    expect(walder.hidden).toBe(true);
    expect(walder.nextDeadlineAt()).toBeNull();
  });

  /**
   * The expression path, which is the one trigger for "appear" with no bubble to
   * ride on — and the one that used to get the box wrong.
   */
  it('stands up before appearing when the face turns confused mid-film', () => {
    const { walder, all } = hidden({ levels: [] });
    all.push(...walder.setFullscreen(true, T0 + 500));
    expect(walder.box).toBe('sleep');

    const broken = walder.onUsage(fiveHour(null), T0 + 1000);
    all.push(...broken);
    // `mode:stand` before `play:wake` before `visible:true`. Any other order is
    // a stand-box animation inside the tiny sleeping window, drawn on top of the
    // video the owner is watching.
    const order = shape(broken);
    expect(order).toEqual([
      'expression:confused',
      'mode:stand',
      'play:wake>idle',
      'visible:true'
    ]);
    expect(order.indexOf('mode:stand')).toBeLessThan(order.indexOf('play:wake>idle'));
    expect(order.indexOf('play:wake>idle')).toBeLessThan(order.indexOf('visible:true'));
    expect(walder.box).toBe('stand');
    expect(walder.hidden).toBe(false);

    // He lingers standing — not curled up again a millisecond after standing —
    // and then leaves and sleeps in the same batch.
    expect(walder.nextDeadlineAt()).toBe(T0 + 1000 + LINGER_MS);
    const gone = walder.onTick(T0 + 1000 + LINGER_MS);
    all.push(...gone);
    expect(shape(gone)).toEqual(['visible:false', 'mode:sleep', 'play:sleep>sleep']);
    expect(walder.box).toBe('sleep');
    expect(walder.hidden).toBe(true);
    assertInvariants(all);
  });

  it('does not stand a visible dog up when the face turns confused mid-film', () => {
    // The other half of `askForAttention`: with the mode off there is nothing to
    // appear for, so the face must not produce a stand-up-and-sit-down flicker.
    const walder = new Behaviour({ levels: [] });
    walder.onUsage(fiveHour(20), T0);
    const all: SceneEvent[] = [...walder.setFullscreen(true, T0 + 1000)];
    expect(shape(all)).toEqual(['mode:sleep', 'play:sleep>sleep']);

    const broken = walder.onUsage(fiveHour(null), T0 + 2000);
    all.push(...broken);
    expect(shape(broken)).toEqual(['expression:confused']);
    expect(walder.box).toBe('sleep');
    assertInvariants(all);
  });

  it('constructing with the mode on lingers rather than hiding at once', () => {
    // Which is exactly why `main/behaviour.ts` constructs with the mode *off* and
    // then calls the setter: only the setter makes the first batch hide him.
    const walder = new Behaviour({ hideWhenIdle: true });
    expect(walder.hideWhenIdleEnabled).toBe(true);
    expect(walder.hidden).toBe(false);
    expect(shape(walder.onUsage(fiveHour(20), T0))).toEqual(['expression:happy']);
    expect(walder.nextDeadlineAt()).toBe(T0 + LINGER_MS);
    expect(shape(walder.onTick(T0 + LINGER_MS))).toEqual(['visible:false']);
  });

  it('honours a shortened linger, so the wiring can be tested quickly', () => {
    const { walder } = hidden({ lingerMs: 500 });
    walder.setHideWhenIdle(false, T0 + 1);
    walder.onUsage(fiveHour(20), T0 + 2);
    walder.setHideWhenIdle(true, T0 + 3);
    expect(walder.hidden).toBe(true);
  });

  it('turning it on during a …zzz still hides him at once (audit B8, 2026-11-13)', () => {
    // Fullscreen film, mode off, dog curled; a pet mumbles, and the shortcut
    // inside the mumble used to start a linger that stood him up over the video.
    const walder = new Behaviour();
    walder.setFullscreen(true, T0);
    walder.onPet(T0 + 1_000);
    expect(walder.bubble?.kind).toBe('sleepy');

    expect(shape(walder.setHideWhenIdle(true, T0 + 1_500))).toEqual(['visible:false']);
    expect(shape(walder.onTick(T0 + 1_000 + SLEEP_PET_TTL_MS))).toEqual(['bubble:none']);
  });

  it('does not leave for a hook that comes up inside its grace (audit B9)', () => {
    // The linger ran out at t+8 s with a `?` held since t+7 s: he left, and two
    // seconds later came back for it.
    const { walder, all } = hidden();
    all.push(...hook(walder, 'done', 'claude', T0 + 1_000));
    all.push(...walder.onPet(T0 + 5_000));
    all.push(...walder.onHook('waiting', 'claude', T0 + 12_000));

    expect(shape(walder.onTick(T0 + 5_000 + LINGER_MS))).toEqual([]);
    expect(walder.nextDeadlineAt()).toBe(T0 + 12_000 + HOOK_GRACE_MS);
    const tilt = walder.onTick(T0 + 12_000 + HOOK_GRACE_MS);
    expect(shape(tilt)).toEqual(['play:tilt>hold', 'bubble:waiting']);
    expect(walder.hidden).toBe(false);
  });

  it('still leaves under hook chatter, at the end of the grace (audit B9)', () => {
    // Codex sends `waiting` then `resume` every few seconds while it works. The
    // hold may only postpone the hide to the grace's end — never restart the
    // eight seconds, or he would stay up for as long as Codex is busy.
    const { walder } = hidden();
    hook(walder, 'done', 'claude', T0 + 1_000);
    walder.onPet(T0 + 5_000);

    let hiddenAt: number | null = null;
    const note = (at: number): void => {
      if (hiddenAt === null && walder.hidden) hiddenAt = at;
    };
    for (let at = T0 + 12_000; at < T0 + 60_000; at += 4_000) {
      for (const [when, kind] of [[at, 'waiting'], [at + 1_500, 'resume']] as const) {
        for (let due = walder.nextDeadlineAt(); due !== null && due <= when; due = walder.nextDeadlineAt()) {
          walder.onTick(due);
          note(due);
        }
        walder.onHook(kind, 'codex', when);
        note(when);
      }
    }
    expect(hiddenAt).toBe(T0 + 12_000 + HOOK_GRACE_MS);
  });

  it('holds the linger while the cursor rests on him (audit M6, 2026-11-13)', () => {
    const { walder } = hidden();
    hook(walder, 'done', 'claude', T0 + 1_000);
    walder.onPet(T0 + 5_000);

    // Resting longer than the linger: still there, and nothing on the clock.
    expect(shape(walder.onHover(true, T0 + 6_000))).toEqual([]);
    expect(walder.nextDeadlineAt()).toBeNull();
    expect(shape(walder.onTick(T0 + 30_000))).toEqual([]);
    expect(walder.hidden).toBe(false);

    // Leaving starts a fresh eight seconds.
    walder.onHover(false, T0 + 40_000);
    expect(walder.nextDeadlineAt()).toBe(T0 + 40_000 + LINGER_MS);
    expect(shape(walder.onTick(T0 + 40_000 + LINGER_MS))).toEqual(['visible:false']);

    // And the shortcut under a resting cursor still acts at once.
    const again = new Behaviour();
    again.onHover(true, T0);
    expect(shape(again.setHideWhenIdle(true, T0 + 1_000))).toEqual(['visible:false']);
  });

  it('stays standing under the cursor during a film (audit M6)', () => {
    // The hold nulls the linger, which `wantsSleep` would otherwise read as
    // "it ran out" and curl him up on screen.
    const { walder } = hidden();
    walder.setFullscreen(true, T0 + 100);
    hook(walder, 'done', 'claude', T0 + 1_000);
    walder.onPet(T0 + 5_000);
    expect(walder.box).toBe('stand');
    expect(shape(walder.onHover(true, T0 + 6_000))).toEqual([]);
    expect(walder.box).toBe('stand');
  });
});

/**
 * The once-per-version "a new Walder is out" bubble.
 *
 * The *decision* to say it at all lives in `index.ts` (it remembers the version
 * it has notified about); what is pinned here is that it is the politest bubble
 * in the app — last in the queue, never re-queued once a bark has taken the
 * screen from it, and dismissed by the same click as everything else. It used to
 * be politer still and leave after twelve seconds; that went with every other
 * ttl in 0.2.2, for the reason argued at the foot of this file.
 */
describe('the update notice', () => {
  it('says the version and perks his ears', () => {
    const walder = new Behaviour();
    const events = walder.onUpdateAvailable('0.1.3', T0);
    expect(shape(events)).toEqual(['play:perk>idle', 'bubble:update']);
    expect(bubbleTexts(events)).toEqual(['Walder 0.1.3 is out']);
    expect(walder.bubble?.kind).toBe('update');
  });

  it('is not gone after 12 seconds, or after 12 minutes', () => {
    // It used to be gone after twelve. A release notice the owner did not
    // happen to be looking at was a release notice that never happened — and
    // unlike a bark, there is no second poll three minutes later to try again
    // with, because the version only changes once.
    const walder = new Behaviour();
    walder.onUpdateAvailable('0.1.3', T0);
    expect(walder.nextDeadlineAt()).toBeNull();
    expect(shape(walder.onTick(T0 + 11_999))).toEqual([]);
    expect(shape(walder.onTick(T0 + 12_000))).toEqual([]);
    expect(shape(walder.onTick(T0 + 12 * 60_000))).toEqual([]);
    expect(walder.bubble?.kind).toBe('update');
    expect(walder.bubble?.text).toBe('Walder 0.1.3 is out');
  });

  it('waits behind a perk that is already on screen', () => {
    const walder = new Behaviour();
    hook(walder, 'done', 'claude', T0);
    expect(shape(walder.onUpdateAvailable('0.1.3', T0 + 100))).toEqual([]);
    expect(shape(walder.onPet(T0 + 5000))).toEqual([
      'play:pet>idle',
      'bubble:none',
      'play:perk>idle',
      'bubble:update'
    ]);
  });

  it('lets a hook that arrives later jump ahead of it in the queue', () => {
    // The reason: a `woof` or a `?` is about what the owner is doing this second,
    // and the update notice has already waited six hours.
    //
    // A bark holds the screen here rather than a head-tilt, which is what it
    // used to be: since 0.2.7 a `done` clears its own tool's `?` (the turn
    // ended), so a `?` would have freed the screen and let the notice up
    // before the hook was ever queued — testing nothing about the order.
    const walder = new Behaviour();
    walder.onUsage(fiveHour(82), T0);
    walder.onUpdateAvailable('0.1.3', T0 + 1000);
    hook(walder, 'done', 'claude', T0 + 2000);

    const petted = walder.onPet(T0 + 6000);
    expect(bubbleTexts(petted)).toEqual(['Claude done']);

    // And the notice is still there, behind it, waiting for the next click.
    const later = walder.onPet(T0 + 8000);
    expect(bubbleTexts(later)).toEqual(['Walder 0.1.3 is out']);
  });

  it('queues at most one, and the newest version wins', () => {
    const walder = new Behaviour();
    hook(walder, 'waiting', 'claude', T0);
    walder.onUpdateAvailable('0.1.3', T0 + 1000);
    walder.onUpdateAvailable('0.2.0', T0 + 2000);
    const promoted = walder.onHook('prompt', 'claude', T0 + 3000);
    expect(bubbleTexts(promoted)).toEqual(['Walder 0.2.0 is out']);
    // One bubble, not two: the older notice was replaced, not stacked, so the
    // click that dismisses this one leaves nothing behind it.
    expect(shape(walder.onPet(T0 + 4000))).toEqual(['play:pet>idle', 'bubble:none']);
  });

  it('is outranked by a bark, and is not re-queued afterwards', () => {
    const walder = new Behaviour();
    walder.onUsage(fiveHour(20), T0);
    walder.onUpdateAvailable('0.1.3', T0 + 1000);

    const bark = walder.onUsage(fiveHour(82), T0 + 2000);
    expect(shape(bark)).toEqual(['expression:worried', 'play:bark>idle', 'bubble:nudge']);

    // A notice shown after the fact is worse than none: the menu carries it
    // permanently, so the bubble has done all the work it is going to do. The
    // click that dismisses the bark therefore leaves an empty screen, not the
    // notice it displaced.
    expect(shape(walder.onPet(T0 + 3000))).toEqual(['play:pet>idle', 'bubble:none']);
    expect(walder.bubble).toBeNull();
  });

  it('is dismissed by a click like any other bubble', () => {
    const walder = new Behaviour();
    walder.onUpdateAvailable('0.1.3', T0);
    expect(shape(walder.onPet(T0 + 1000))).toEqual(['play:pet>idle', 'bubble:none']);
    expect(walder.bubble).toBeNull();
    expect(walder.nextDeadlineAt()).toBeNull();
  });

  it('brings a hidden dog back for it', () => {
    const walder = new Behaviour();
    const all: SceneEvent[] = [...walder.setHideWhenIdle(true, T0)];
    const shown = walder.onUpdateAvailable('0.1.3', T0 + 1000);
    all.push(...shown);
    expect(shape(shown)).toEqual([
      'play:wake>idle',
      'play:perk>idle',
      'bubble:update',
      'visible:true'
    ]);
    // The window is put on screen after the bubble it has to make room for.
    expect(shape(shown).indexOf('visible:true')).toBeGreaterThan(
      shape(shown).indexOf('bubble:update')
    );
    // He leaves eight seconds after the click, not eight seconds after a ttl
    // that no longer exists.
    all.push(...walder.onPet(T0 + 5000));
    const gone = walder.onTick(T0 + 5000 + LINGER_MS);
    all.push(...gone);
    expect(shape(gone)).toEqual(['visible:false']);
    assertInvariants(all);
  });
});

/**
 * The answer to a manual check, and the queue it shares with the version notice.
 *
 * `onNotice` is the one entry point for everything Walder says about *himself*
 * rather than about the owner's usage — the version notice, this, and (WP6) the
 * fact that his Claude Code hooks are not installed. They share one queue slot
 * on purpose: all three are the least urgent thing he can say, and a dog left
 * running for a week must not accumulate a stack of them.
 */
describe('"You\'re up to date"', () => {
  it('says so, perks his ears, and is dismissed by a click', () => {
    const walder = new Behaviour();
    const events = walder.onUpToDate(T0);
    expect(shape(events)).toEqual(['play:perk>idle', 'bubble:update']);
    expect(bubbleTexts(events)).toEqual([UP_TO_DATE_TEXT]);
    expect(UP_TO_DATE_TEXT).toBe("You're up to date");

    expect(shape(walder.onPet(T0 + 1000))).toEqual(['play:pet>idle', 'bubble:none']);
    expect(walder.bubble).toBeNull();
    expect(walder.nextDeadlineAt()).toBeNull();
  });

  it('waits behind a bark and behind a perk, in that order', () => {
    // The owner clicked the menu item while a threshold warning was on screen.
    // Nothing about "there is no new Walder" outranks either of those.
    const walder = new Behaviour();
    walder.onUsage(fiveHour(82), T0);
    hook(walder, 'done', 'claude', T0 + 100);
    expect(shape(walder.onUpToDate(T0 + 200))).toEqual([]);

    expect(bubbleTexts(walder.onPet(T0 + 1000))).toEqual(['Claude done']);
    expect(bubbleTexts(walder.onPet(T0 + 2000))).toEqual([UP_TO_DATE_TEXT]);
    expect(shape(walder.onPet(T0 + 3000))).toEqual(['play:pet>idle', 'bubble:none']);
  });

  it('replaces a queued version notice rather than stacking behind it', () => {
    // The two cannot both be the answer to the same check, but they can both be
    // queued: a notice from six hours ago that the owner never clicked away, and
    // then a click on "Check for updates now". One slot, newest wins.
    const walder = new Behaviour();
    hook(walder, 'waiting', 'claude', T0);
    walder.onUpdateAvailable('0.2.5', T0 + 1000);
    walder.onUpToDate(T0 + 2000);

    const promoted = walder.onHook('prompt', 'claude', T0 + 3000);
    expect(bubbleTexts(promoted)).toEqual([UP_TO_DATE_TEXT]);
    expect(shape(walder.onPet(T0 + 4000))).toEqual(['play:pet>idle', 'bubble:none']);
  });

  it('is not thrown away by the pet that clears a different notice (audit B6, 2026-11-13)', () => {
    // `Claude Code logged out` on screen, then Check for updates: the answer
    // queued behind it, and the click on the first used to drop it unseen.
    const walder = new Behaviour();
    walder.onNotice('Claude Code logged out', T0);
    walder.onUpToDate(T0 + 1000);
    expect(bubbleTexts(walder.onPet(T0 + 2000))).toEqual([UP_TO_DATE_TEXT]);
  });

  it('does not queue the notice already on screen behind itself (audit R16, 2026-11-13)', () => {
    // Report a bug… chosen twice: one pet clears the sentence, once.
    const walder = new Behaviour();
    walder.onNotice('Diagnostics copied to clipboard', T0);
    walder.onNotice('Diagnostics copied to clipboard', T0 + 500);
    expect(shape(walder.onPet(T0 + 1000))).toEqual(['play:pet>idle', 'bubble:none']);
  });

  it('is onNotice underneath, which any app notice may use', () => {
    // WP6's "Install Claude Code hooks" arrives through exactly this door, with
    // no new queueing rules of its own.
    const walder = new Behaviour();
    const events = walder.onNotice('Install Claude Code hooks', T0);
    expect(shape(events)).toEqual(['play:perk>idle', 'bubble:update']);
    expect(bubbleTexts(events)).toEqual(['Install Claude Code hooks']);
  });
});

/**
 * The first-run introduction against a bark (QA row 7a.1, 2026-10-02).
 *
 * On a fresh settings file with the real 5-hour at 82 %, the first poll's bark
 * took the screen from `Hello` 0.7 s after it appeared, and the hello was never
 * said again: the beats went through `onNotice`, whose rule is that a bark
 * displaces a notice and does not re-queue it. `onIntro` keeps everything about
 * a notice except that — a beat on screen holds, and the bark waits behind it
 * the way it waits behind a held `?` (row 7.15).
 *
 * `tour` is the `index.ts` side, reduced to its one rule: a pet starts the next
 * beat only if a beat was on screen when it landed (`introShowing`).
 */
function tour(walder: Behaviour, beats: readonly string[]) {
  const left = [...beats];
  return {
    start(at: number): SceneEvent[] {
      return walder.onIntro(left.shift() as string, at);
    },
    pet(at: number): SceneEvent[] {
      const dismissesBeat = walder.introShowing;
      const events = walder.onPet(at);
      const next = dismissesBeat ? left.shift() : undefined;
      return next === undefined ? events : [...events, ...walder.onIntro(next, at)];
    },
    get remaining(): number {
      return left.length;
    }
  };
}

describe('the first-run introduction', () => {
  it('looks exactly like a notice', () => {
    const walder = new Behaviour();
    const events = walder.onIntro(INTRO_HELLO_TEXT, T0);
    expect(shape(events)).toEqual(['play:perk>idle', 'bubble:update']);
    expect(bubbleTexts(events)).toEqual([INTRO_HELLO_TEXT]);
    expect(walder.introShowing).toBe(true);
    expect(walder.nextDeadlineAt()).toBeNull();
  });

  it('keeps the screen when a threshold is crossed, and the bark waits behind it', () => {
    const walder = new Behaviour();
    walder.onIntro(INTRO_HELLO_TEXT, T0);

    // The face still follows the number — it is the bubble that holds.
    const crossed = walder.onUsage(fiveHour(82), T0 + 700);
    expect(shape(crossed)).toEqual(['expression:worried']);
    expect(walder.bubble?.text).toBe(INTRO_HELLO_TEXT);
    expect(walder.introShowing).toBe(true);
    // Queued, not lost: the machine still owns a bark it believes is up.
    expect(walder.nudgeMachineActive).toBe(true);
  });

  it('comes down on the pet, which shows the bark, and the bark is the machine\'s', () => {
    const walder = new Behaviour();
    walder.onIntro(INTRO_HELLO_TEXT, T0);
    walder.onUsage(fiveHour(82), T0 + 700);

    const petted = walder.onPet(T0 + 5000);
    expect(shape(petted)).toEqual([
      'play:pet>idle',
      'bubble:none',
      'play:bark>idle',
      'bubble:nudge'
    ]);
    expect(walder.bubble?.machine).toBe(true);
    expect(walder.introShowing).toBe(false);

    // The next click goes to the machine and retires the bark properly.
    expect(shape(walder.onPet(T0 + 6000))).toEqual(['play:pet>idle', 'bubble:none']);
    expect(walder.nudgeMachineActive).toBe(false);
    expect(walder.bubble).toBeNull();
  });

  it('holds just the same when it was queued first and promoted later', () => {
    // The flag has to survive the queue: a beat that waited behind a perk and
    // then came up is still a beat when the bark arrives.
    const walder = new Behaviour();
    hook(walder, 'done', 'claude', T0);
    expect(shape(walder.onIntro(INTRO_HELLO_TEXT, T0 + 4000))).toEqual([]);
    expect(bubbleTexts(walder.onPet(T0 + 5000))).toEqual([INTRO_HELLO_TEXT]);
    expect(walder.introShowing).toBe(true);

    expect(bubbleTexts(walder.onUsage(fiveHour(82), T0 + 6000))).toEqual([]);
    expect(walder.bubble?.text).toBe(INTRO_HELLO_TEXT);
  });

  it('leaves a plain notice on the old rule: a bark still displaces it for good', () => {
    // Pinned so the intro's exception cannot quietly become everybody's: the
    // hooks notice is repeated by the tray, and a notice shown after the bark
    // that displaced it is a notice shown after the fact.
    const walder = new Behaviour();
    walder.onNotice(HOOKS_MISSING_TEXT, T0);

    const bark = walder.onUsage(fiveHour(82), T0 + 700);
    expect(shape(bark)).toEqual(['expression:worried', 'play:bark>idle', 'bubble:nudge']);
    expect(shape(walder.onPet(T0 + 3000))).toEqual(['play:pet>idle', 'bubble:none']);
    expect(walder.bubble).toBeNull();
  });

  it('keeps a hook perk where it always was: behind a live beat, never over it', () => {
    const walder = new Behaviour();
    const intro = tour(walder, [INTRO_HELLO_TEXT, INTRO_LOGIN_TEXT]);
    intro.start(T0);

    expect(bubbleTexts(hook(walder, 'done', 'claude', T0 + 100))).toEqual([]);
    expect(walder.bubble?.text).toBe(INTRO_HELLO_TEXT);

    // The click on `Hello` shows the perk, and the login beat waits behind it…
    expect(bubbleTexts(intro.pet(T0 + 5000))).toEqual(['Claude done']);
    // …for its own click: dismissing the perk is not a beat.
    expect(bubbleTexts(intro.pet(T0 + 6000))).toEqual([INTRO_LOGIN_TEXT]);
    expect(intro.remaining).toBe(0);
  });

  it('does not lose a notice that arrives during a beat, or let it take a beat\'s place', () => {
    // Under the notice rule the update notice and beat 2 shared one slot and
    // the newer won. Now the beat is said, then the notice, one click each.
    const walder = new Behaviour();
    const intro = tour(walder, [INTRO_HELLO_TEXT, INTRO_LOGIN_TEXT]);
    intro.start(T0);
    expect(shape(walder.onUpdateAvailable('0.3.0', T0 + 100))).toEqual([]);

    expect(bubbleTexts(intro.pet(T0 + 5000))).toEqual(['Walder 0.3.0 is out']);
    expect(bubbleTexts(intro.pet(T0 + 6000))).toEqual([INTRO_LOGIN_TEXT]);
    expect(shape(intro.pet(T0 + 7000))).toEqual(['play:pet>idle', 'bubble:none']);
  });

  it('says every beat and the bark exactly once when the bark lands during beat 1', () => {
    const walder = new Behaviour();
    const intro = tour(walder, [INTRO_HELLO_TEXT, INTRO_LOGIN_TEXT, HOOKS_MISSING_TEXT]);
    const all: SceneEvent[] = [...intro.start(T0)];

    // The 7a.1 timeline: the first poll lands 0.7 s into the hello.
    all.push(...walder.onUsage(fiveHour(82), T0 + 700));

    // One click per bubble, and no click starts two things.
    const clicks = [T0 + 5000, T0 + 10_000, T0 + 15_000, T0 + 20_000];
    const shown = clicks.map((at) => {
      const events = intro.pet(at);
      all.push(...events);
      return bubbleTexts(events);
    });
    const bark = shown[0]?.[0] ?? '';
    expect(bark).toMatch(/82%/);
    expect(shown).toEqual([[bark], [INTRO_LOGIN_TEXT], [HOOKS_MISSING_TEXT], []]);

    // Across the whole run: each of the four said once, in that order, and the
    // hooks offer last.
    expect(bubbleTexts(all)).toEqual([INTRO_HELLO_TEXT, bark, INTRO_LOGIN_TEXT, HOOKS_MISSING_TEXT]);
    expect(intro.remaining).toBe(0);
    expect(walder.bubble).toBeNull();
    expect(walder.nudgeMachineActive).toBe(false);
    assertInvariants(all);
  });
});

/**
 * When a beat is *shown*, as opposed to queued (QA row 7a.3, 2026-10-03).
 *
 * Beat 3's install dialog used to open the moment the beat was started, and a
 * bark that came up on the same click put the beat a click behind its own
 * dialog. `onIntroShown` is how `main` learns the moment the sentence is up; it
 * must fire once per beat, at promotion, and for nothing else.
 */
describe('the first-run introduction — reporting a beat once it is up', () => {
  /** A Behaviour whose `onIntroShown` reports land in `shown`. */
  function reporting(): { walder: Behaviour; shown: string[] } {
    const shown: string[] = [];
    const walder = new Behaviour({ onIntroShown: (text) => shown.push(text) });
    return { walder, shown };
  }

  it('reports a beat that comes up at once, once, and not again on a replay or a pet', () => {
    const { walder, shown } = reporting();
    walder.onIntro(INTRO_HELLO_TEXT, T0);
    expect(shown).toEqual([INTRO_HELLO_TEXT]);

    // A renderer reload redraws the beat; it is not shown a second time.
    walder.resync();
    walder.onPet(T0 + 5000);
    expect(shown).toEqual([INTRO_HELLO_TEXT]);
  });

  it('reports a queued beat when it comes up, not when it is queued', () => {
    const { walder, shown } = reporting();
    hook(walder, 'done', 'claude', T0);
    walder.onIntro(INTRO_HELLO_TEXT, T0 + 4000);
    expect(shown).toEqual([]);

    walder.onPet(T0 + 5000);
    expect(walder.bubble?.text).toBe(INTRO_HELLO_TEXT);
    expect(shown).toEqual([INTRO_HELLO_TEXT]);
  });

  it('reports nothing for a notice, a perk or a bark', () => {
    const { walder, shown } = reporting();
    walder.onNotice(HOOKS_MISSING_TEXT, T0);
    walder.onPet(T0 + 1000);
    hook(walder, 'done', 'claude', T0 + 2000);
    walder.onPet(T0 + 9000);
    walder.onUsage(fiveHour(82), T0 + 10_000);
    walder.onPet(T0 + 11_000);
    expect(shown).toEqual([]);
  });

  it('reports the hooks beat on the click that clears the bark, not on the click that started it', () => {
    // The 7a.3 timeline, login beat skipped: Hello is up, the first poll's bark
    // queues behind it, and the click on Hello brings the bark up *and* starts
    // beat 3 — which therefore queues behind the bark.
    const { walder, shown } = reporting();
    const intro = tour(walder, [INTRO_HELLO_TEXT, HOOKS_MISSING_TEXT]);
    intro.start(T0);
    walder.onUsage(fiveHour(82), T0 + 700);
    expect(shown).toEqual([INTRO_HELLO_TEXT]);

    const first = intro.pet(T0 + 5000);
    expect(bubbleTexts(first)[0]).toMatch(/82%/);
    // The bark came up first, and it is not a beat: nothing reported.
    expect(shown).toEqual([INTRO_HELLO_TEXT]);

    const second = intro.pet(T0 + 10_000);
    expect(bubbleTexts(second)).toEqual([HOOKS_MISSING_TEXT]);
    expect(shown).toEqual([INTRO_HELLO_TEXT, HOOKS_MISSING_TEXT]);
  });

  it('reports two queued beats one at a time, in the order they were queued', () => {
    // The Claude and Codex hooks beats on a machine with neither tool's hooks.
    const { walder, shown } = reporting();
    walder.onIntro(INTRO_HELLO_TEXT, T0);
    walder.onIntro(HOOKS_MISSING_TEXT, T0 + 100);
    walder.onIntro(CODEX_HOOKS_MISSING_TEXT, T0 + 200);
    expect(shown).toEqual([INTRO_HELLO_TEXT]);

    walder.onPet(T0 + 5000);
    expect(shown).toEqual([INTRO_HELLO_TEXT, HOOKS_MISSING_TEXT]);
    walder.onPet(T0 + 10_000);
    expect(shown).toEqual([INTRO_HELLO_TEXT, HOOKS_MISSING_TEXT, CODEX_HOOKS_MISSING_TEXT]);
  });
});

/*
 * ---------------------------------------------------------------------------
 * 0.2.2: a bubble stays until the owner clicks the dog.
 *
 * The owner's report (2026-09-11): "I've not seen a talking bubble come up when
 * it hits the 80% limit". He almost certainly did — for twelve seconds, once,
 * somewhere in the three minutes between two polls, while he was looking at his
 * editor. A warning that is only visible if you happen to be looking at the
 * corner of the screen at the right second is not a warning.
 *
 * So every bubble now has `ttlMs: null` and is dismissed by a pet. The one
 * exception is `sleepy` (`…zzz`), and it is not an exception to the rule so much
 * as a consequence of it: that bubble IS the acknowledgement of a click, and a
 * click on a sleeping dog refreshes it rather than clearing it, so "dismissed by
 * a click" is unreachable for it by construction. It keeps its 1.5 s.
 * ---------------------------------------------------------------------------
 */
describe('bubbles stay until the dog is petted', () => {
  const nudged = (walder: Behaviour): SceneEvent[] =>
    walder.onUsage(fiveHour(81), T0);

  it('gives a usage bark no deadline at all', () => {
    const walder = new Behaviour();
    expect(bubbleTexts(nudged(walder))).toEqual(['Claude 5h: 81% used']);
    // Nothing is on a clock: no bubble ttl, and the hide-when-idle mode is off.
    expect(walder.nextDeadlineAt()).toBeNull();
    // An hour later it is still there — no tick clears it.
    expect(shape(walder.onTick(T0 + 3_600_000))).toEqual([]);
    expect(walder.bubble?.text).toBe('Claude 5h: 81% used');
    // And the click does.
    expect(shape(walder.onPet(T0 + 3_600_001))).toEqual(['play:pet>idle', 'bubble:none']);
    expect(walder.bubble).toBeNull();
  });

  it('gives a perk and an update notice no deadline either', () => {
    const perk = new Behaviour();
    perk.onUsage(fiveHour(10), T0);
    expect(bubbleTexts(hook(perk, 'done', 'claude', T0))).toEqual(['Claude done']);
    expect(perk.nextDeadlineAt()).toBeNull();
    expect(shape(perk.onTick(T0 + 3_600_000))).toEqual([]);
    expect(perk.bubble?.kind).toBe('perk');

    const update = new Behaviour();
    update.onUsage(fiveHour(10), T0);
    expect(bubbleTexts(update.onUpdateAvailable('0.2.2', T0))).toEqual(['Walder 0.2.2 is out']);
    expect(update.nextDeadlineAt()).toBeNull();
    expect(shape(update.onTick(T0 + 3_600_000))).toEqual([]);
    expect(update.bubble?.kind).toBe('update');
  });

  it('still expires the …zzz, which no click can dismiss', () => {
    // A pet on a sleeping dog *creates* this bubble and re-petting refreshes it
    // in place (so holding the mouse down does not strobe), which means "click
    // to dismiss" has no meaning here. Its own 1.5 s is the only thing that can
    // take it down, and without it the dog would mumble forever.
    const walder = new Behaviour();
    walder.onUsage(fiveHour(10), T0);
    walder.setFullscreen(true, T0);
    expect(bubbleTexts(walder.onPet(T0 + 1_000))).toEqual(['…zzz']);
    expect(walder.nextDeadlineAt()).toBe(T0 + 1_000 + SLEEP_PET_TTL_MS);
    expect(shape(walder.onTick(T0 + 1_000 + SLEEP_PET_TTL_MS))).toEqual(['bubble:none']);
  });
});

/**
 * What survives a quit.
 *
 * Both things that bark once per fact keep their memory in this process — the
 * machine's per-window levels, and the exhaustion edges detected here — and both
 * had the same bug until 0.2.5: the app restarts, the maps are empty,
 * `lastSnapshot` is re-fed at launch, and the owner is told again about
 * something he acknowledged an hour ago. `main/behaviour.ts` writes `memory()`
 * after every poll and hands it back through `BehaviourOptions.memory`.
 */
describe('memory across a relaunch', () => {
  /** What the settings file does to it: a JSON round trip, nothing else. */
  const throughDisk = (walder: Behaviour): unknown =>
    JSON.parse(JSON.stringify(walder.memory()));

  const credits = (exhausted: boolean): Bucket => ({
    ...bucket('chatgpt.codex_credits', 'Codex credits', null, 5, 'chatgpt'),
    resetsAt: null,
    kind: 'credits',
    credits: { balance: exhausted ? 0 : 1240, unlimited: false, exhausted }
  });

  it('does not re-announce a threshold the last run already barked', () => {
    const before = new Behaviour();
    expect(bubbleTexts(before.onUsage(fiveHour(81), T0))).toEqual(['Claude 5h: 81% used']);

    // The relaunch re-feeds the persisted snapshot, which is what used to bark.
    const after = new Behaviour({ memory: throughDisk(before) });
    expect(bubbleTexts(after.onUsage(fiveHour(81), T0 + 3_600_000))).toEqual([]);
    // …and the next level up still gets through, with the number observed now.
    expect(bubbleTexts(after.onUsage(fiveHour(86), T0 + 3_601_000))).toEqual([
      'Claude 5h: 86% used'
    ]);
  });

  it('keeps an exhausted credits row quiet after a restart', () => {
    const before = new Behaviour();
    before.onUsage(snapshot([credits(false)]), T0);
    expect(bubbleTexts(before.onUsage(snapshot([credits(true)]), T0 + 1_000))).toEqual([
      'Codex credits: 100% used'
    ]);

    // Still empty at the next launch. The edge is false->true, and as far as
    // this run is concerned it has already happened.
    const after = new Behaviour({ memory: throughDisk(before) });
    expect(bubbleTexts(after.onUsage(snapshot([credits(true)]), T0 + 3_600_000))).toEqual([]);

    // Only the pool actually refilling re-arms it, exactly as within one run.
    expect(bubbleTexts(after.onUsage(snapshot([credits(false)]), T0 + 3_601_000))).toEqual([]);
    expect(bubbleTexts(after.onUsage(snapshot([credits(true)]), T0 + 3_602_000))).toEqual([
      'Codex credits: 100% used'
    ]);
  });

  it('remembers a row that had *not* run out, so it can still bark later', () => {
    // The map is a memory of the flag, not a list of things already said: a
    // restored `false` is what makes the next `true` an edge at all.
    const before = new Behaviour();
    before.onUsage(snapshot([credits(false)]), T0);
    expect(before.memory().exhausted).toEqual({ 'chatgpt.codex_credits': false });

    const after = new Behaviour({ memory: throughDisk(before) });
    expect(bubbleTexts(after.onUsage(snapshot([credits(true)]), T0 + 3_600_000))).toEqual([
      'Codex credits: 100% used'
    ]);
  });

  it('starts with a clean memory on anything it cannot read', () => {
    const junk: unknown[] = [
      undefined,
      null,
      'nonsense',
      42,
      {},
      { barks: 'no', exhausted: 'no' },
      { exhausted: [] },
      { exhausted: { 'chatgpt.codex_credits': 'yes' } }
    ];
    for (const memory of junk) {
      const walder = new Behaviour({ memory });
      expect(walder.memory(), JSON.stringify(memory)).toEqual({
        barks: { buckets: {} },
        exhausted: {}
      });
      // An unreadable memory is a first run: everything is news again.
      expect(bubbleTexts(walder.onUsage(fiveHour(81), T0)), JSON.stringify(memory)).toEqual([
        'Claude 5h: 81% used'
      ]);
    }
  });
});

describe('a higher threshold cancels the bark already on screen', () => {
  it('replaces 80% with 85% in place, with no flicker between them', () => {
    /*
     * The owner's second request, and it only became necessary once barks stopped
     * expiring: an 80% bark that stays until clicked would otherwise sit there
     * while 85%, 90% and 95% queued invisibly behind it, so the number on screen
     * would get staler the worse things got. A fresh crossing of the SAME window
     * therefore takes the screen from its own older bark.
     *
     * "In place" is the load-bearing half. The machine does not emit a `clear`
     * before the new `show`, so the coordinator overwrites the bubble's text
     * rather than taking it down and putting another one up — which at 3 min
     * poll spacing would be an invisible flicker, but at a manual refresh is a
     * visible blink.
     */
    const walder = new Behaviour();
    expect(bubbleTexts(walder.onUsage(fiveHour(81), T0))).toEqual(['Claude 5h: 81% used']);

    const higher = walder.onUsage(fiveHour(86), T0 + 180_000);
    expect(shape(higher)).toEqual(['play:bark>idle', 'bubble:nudge']);
    expect(bubbleTexts(higher)).toEqual(['Claude 5h: 86% used']);
    expect(walder.bubble?.text).toBe('Claude 5h: 86% used');
    // One bark on screen, one bark in the machine — the class invariant.
    expect(walder.nudgeMachineActive).toBe(true);

    // …and the next crossing does it again.
    expect(bubbleTexts(walder.onUsage(fiveHour(91), T0 + 360_000))).toEqual([
      'Claude 5h: 91% used'
    ]);
  });

  it('leaves a bark from a different window queued behind, for the next pet', () => {
    // Only the row's own later reading supersedes it. A different window is a
    // different fact and must not be swallowed — it waits, and one pet at a time
    // walks through them.
    const walder = new Behaviour();
    const five = bucket('claude.five_hour', '5-hour', 81, 0);
    const week = bucket('claude.seven_day', '7-day', 20, 3);
    expect(bubbleTexts(walder.onUsage(snapshot([five, week]), T0))).toEqual(['Claude 5h: 81% used']);

    const both = walder.onUsage(
      snapshot([{ ...five, pct: 82 }, { ...week, pct: 86 }]),
      T0 + 180_000
    );
    // 82 crosses nothing new, so the 5-hour bark stays; the 7-day queues.
    expect(bubbleTexts(both)).toEqual([]);
    expect(walder.bubble?.text).toBe('Claude 5h: 81% used');

    expect(bubbleTexts(walder.onPet(T0 + 180_001))).toEqual(['Claude 7-day: 86% used']);
  });
});

/*
 * 2026-11-14, audit X4, the owner's decision — it narrows "bubbles stay until
 * the dog is petted" for the one bubble that can turn false while it waits.
 * `Claude 5h: 91% used` stood beside a card reading 0 % for hours after the
 * window rolled over, and a bark deferred behind a `?` came up on the pet that
 * cleared it, about a window that had since ended (Windows audit, §5 item 7).
 */
describe('a window reset retires its bark', () => {
  /** The 5-hour window after the one every other bucket here is in. */
  const NEXT_WINDOW = '2026-09-08T22:00:00.000Z';
  const afterReset = (pct: number): UsageSnapshot =>
    snapshot([{ ...bucket('claude.five_hour', '5-hour', pct), resetsAt: NEXT_WINDOW }]);

  it('takes the bark down, and he settles as after a pet', () => {
    const walder = new Behaviour();
    const all: SceneEvent[] = [...walder.setHideWhenIdle(true, T0)];
    all.push(...walder.onUsage(fiveHour(91), T0 + 1_000));
    expect(walder.bubble?.text).toBe('Claude 5h: 91% used');
    // The bark is what keeps him on screen in this mode.
    expect(walder.nextDeadlineAt()).toBeNull();

    const reset = walder.onUsage(afterReset(3), T0 + 181_000);
    all.push(...reset);
    expect(shape(reset)).toEqual(['expression:happy', 'bubble:none']);
    expect(walder.bubble).toBeNull();
    expect(walder.nudgeMachineActive).toBe(false);
    // The eight seconds start from the reset, as they would from a click…
    expect(walder.nextDeadlineAt()).toBe(T0 + 181_000 + LINGER_MS);
    // …and what is written to disk after this poll is the new window's.
    expect(walder.memory().barks.buckets['claude.five_hour']).toEqual({
      lastFired: -1,
      lastPct: 3,
      resetsAt: NEXT_WINDOW
    });
    const gone = walder.onTick(T0 + 181_000 + LINGER_MS);
    all.push(...gone);
    expect(shape(gone)).toEqual(['visible:false']);

    // The next real crossing barks again.
    const again = walder.onUsage(afterReset(81), T0 + 361_000);
    all.push(...again);
    expect(bubbleTexts(again)).toEqual(['Claude 5h: 81% used']);
    assertInvariants(all);
  });

  it('drops a bark deferred behind a `?` and leaves the `?` up', () => {
    const walder = new Behaviour();
    walder.onUsage(fiveHour(50), T0);
    hook(walder, 'waiting', 'claude', T0 + 1_000);
    walder.onUsage(fiveHour(96), T0 + 5_000);
    expect(walder.bubble?.kind, 'the tilt keeps the screen').toBe('waiting');
    expect(walder.nudgeMachineActive, 'the bark waits behind it').toBe(true);

    const reset = walder.onUsage(afterReset(3), T0 + 185_000);
    expect(shape(reset)).toEqual(['expression:happy']);
    expect(walder.bubble?.kind, 'the `?` is not the machine’s to clear').toBe('waiting');
    expect(walder.nudgeMachineActive).toBe(false);

    // The pet that clears the `?` has nothing stale to bring up, and nothing is
    // left that a click cannot dismiss.
    expect(shape(walder.onPet(T0 + 186_000))).toEqual(['play:pet>idle', 'bubble:none']);
    expect(walder.bubble).toBeNull();
    expect(bubbleTexts(walder.onUsage(afterReset(81), T0 + 365_000))).toEqual([
      'Claude 5h: 81% used'
    ]);
  });

  it('leaves the bark for a lower reading, an unknown reset, or another window resetting', () => {
    const walder = new Behaviour();
    const five = bucket('claude.five_hour', '5-hour', 91, 0);
    const week = bucket('claude.seven_day', '7-day', 20, 3);
    walder.onUsage(snapshot([five, week]), T0);

    walder.onUsage(snapshot([{ ...five, pct: 82 }, week]), T0 + 1_000);
    walder.onUsage(snapshot([{ ...five, pct: 3, resetsAt: null }, week]), T0 + 2_000);
    walder.onUsage(
      snapshot([{ ...five, pct: 3, resetsAt: null }, { ...week, resetsAt: NEXT_WINDOW }]),
      T0 + 3_000
    );
    expect(walder.bubble?.text).toBe('Claude 5h: 91% used');
    expect(walder.nudgeMachineActive).toBe(true);
  });
});

describe('hidden services (tray ▸ Show in overview)', () => {
  /*
   * The owner's decision: a service he unticks is off the hover card **and**
   * never barks — while the dog's face goes on following Claude's 5-hour
   * window whether or not Claude is one of the hidden ones.
   */
  it('never barks about a hidden service, and still barks about the others', () => {
    const walder = new Behaviour();
    walder.setHiddenServices(['chatgpt']);

    const events = walder.onUsage(
      snapshot([
        bucket('claude.five_hour', '5-hour', 90),
        bucket('chatgpt.codex_primary', 'Codex 5-hour', 95, 5, 'chatgpt')
      ]),
      T0
    );
    expect(bubbleTexts(events)).toEqual(['Claude 5h: 90% used']);
    // Not merely queued behind the other one: petting drains the queue, and
    // nothing about Codex is in it.
    expect(bubbleTexts(walder.onPet(T0 + 1_000))).toEqual([]);
  });

  it('keeps the face on the 5-hour window even when Claude is hidden', () => {
    const walder = new Behaviour();
    walder.setHiddenServices(['claude']);
    const events = walder.onUsage(fiveHour(96), T0);
    // The face is the exhausted one — the row is off the card, not off the dog.
    expect(shape(events)).toContain('expression:exhausted');
    // And silent, which is the other half of the same setting.
    expect(bubbleTexts(events)).toEqual([]);
  });

  it('leaves a hidden service\'s bark memory alone, so un-hiding does not re-announce', () => {
    const walder = new Behaviour();
    // 90 % announced while the row was visible.
    expect(bubbleTexts(walder.onUsage(fiveHour(90), T0))).toEqual(['Claude 5h: 90% used']);
    walder.onPet(T0 + 1_000);

    // Hidden, and the window climbs past 95 unheard.
    walder.setHiddenServices(['claude']);
    expect(bubbleTexts(walder.onUsage(fiveHour(96), T0 + 2_000))).toEqual([]);

    // Un-ticked again at the same reading: the 90 level is still remembered, so
    // nothing is repeated — but 95 was never announced, so that one is now due.
    walder.setHiddenServices([]);
    // The text quotes the *observed* reading, not the level it crossed — the
    // level is what the memory holds.
    expect(bubbleTexts(walder.onUsage(fiveHour(96), T0 + 3_000))).toEqual(['Claude 5h: 96% used']);
    walder.onPet(T0 + 4_000);
    // And it stays said: the same reading a poll later says nothing at all.
    expect(bubbleTexts(walder.onUsage(fiveHour(96), T0 + 5_000))).toEqual([]);
  });

  it('silences a hidden service\'s exhaustion bark, and banks the edge anyway', () => {
    /*
     * The one place where a hidden row is treated differently from the
     * thresholds, and it is the pool's own shape that makes it so. A percentage
     * is a ladder: a level nobody heard is still ahead of you, so un-hiding
     * leaves the next crossing due. A pool has exactly one edge ever — it ran
     * out — and that edge happens at a moment. Recording it while hidden is
     * what stops an un-tick weeks later barking about an emptying
     * that happened in between, at a moment with nothing to do with it.
     */
    const walder = new Behaviour();
    const credits = (exhausted: boolean): Bucket => ({
      ...bucket('chatgpt.codex_credits', 'Codex credits', null, 5, 'chatgpt'),
      resetsAt: null,
      kind: 'credits',
      credits: { balance: exhausted ? 0 : 1240, unlimited: false, exhausted }
    });

    walder.setHiddenServices(['chatgpt']);
    expect(bubbleTexts(walder.onUsage(snapshot([credits(false)]), T0))).toEqual([]);
    // The false -> true edge, unheard: "hidden" would mean nothing if the one
    // bark this row can make went through anyway.
    expect(bubbleTexts(walder.onUsage(snapshot([credits(true)]), T0 + 1_000))).toEqual([]);

    // Un-hidden, still exhausted: silent. The detector saw the edge when it
    // happened and remembers it, so there is nothing new to say.
    walder.setHiddenServices([]);
    expect(bubbleTexts(walder.onUsage(snapshot([credits(true)]), T0 + 2_000))).toEqual([]);
    expect(walder.memory().exhausted).toEqual({ 'chatgpt.codex_credits': true });

    // And it re-arms exactly as it does for a visible row: only the pool
    // refilling and emptying again is a new fact.
    expect(bubbleTexts(walder.onUsage(snapshot([credits(false)]), T0 + 3_000))).toEqual([]);
    expect(bubbleTexts(walder.onUsage(snapshot([credits(true)]), T0 + 4_000))).toEqual([
      'Codex credits: 100% used'
    ]);
  });

  it('records a hidden service\'s edge even when it never becomes visible', () => {
    // The map is fed from the full snapshot, so the memory a relaunch restores
    // is the same whether or not the row was on the card at the time.
    const walder = new Behaviour();
    const credits = (exhausted: boolean): Bucket => ({
      ...bucket('chatgpt.codex_credits', 'Codex credits', null, 5, 'chatgpt'),
      resetsAt: null,
      kind: 'credits',
      credits: { balance: exhausted ? 0 : 1240, unlimited: false, exhausted }
    });

    walder.setHiddenServices(['chatgpt']);
    walder.onUsage(snapshot([credits(false)]), T0);
    expect(walder.memory().exhausted).toEqual({ 'chatgpt.codex_credits': false });
    walder.onUsage(snapshot([credits(true)]), T0 + 1_000);
    expect(walder.memory().exhausted).toEqual({ 'chatgpt.codex_credits': true });
  });

  it('still learns a hidden service\'s priority, so the card\'s order is unaffected', () => {
    // The priorities map is fed from the full snapshot: hiding a service must
    // not change how two *other* simultaneous crossings are ordered.
    const walder = new Behaviour();
    walder.setHiddenServices(['cursor']);
    const events = walder.onUsage(
      snapshot([
        bucket('cursor.plan', 'Cursor plan', 95, 3, 'cursor'),
        bucket('chatgpt.codex_primary', 'Codex 5-hour', 95, 4, 'chatgpt'),
        bucket('claude.five_hour', '5-hour', 95, 0)
      ]),
      T0
    );
    expect(bubbleTexts(events)).toEqual(['Claude 5h: 95% used']);
    expect(bubbleTexts(walder.onPet(T0 + 1_000))).toEqual(['Codex 5h: 95% used']);
  });
});

/**
 * Installing the hooks takes back the notice that asked for it (Mac QA
 * 2026-11-20). "Install Claude Code hooks" stayed up for 30 s+ after the tray
 * said "installed (port 47811)", until a pet cleared it.
 */
describe('withdrawNotices', () => {
  const claude = hookNoticesAnsweredBy('claude', { installedPort: 47811, boundPort: 47811 });

  it('takes down the hook notice on screen', () => {
    const walder = new Behaviour();
    walder.onNotice(HOOKS_MISSING_TEXT, T0);
    expect(walder.bubble?.text).toBe(HOOKS_MISSING_TEXT);

    expect(shape(walder.withdrawNotices(claude, T0 + 1000))).toContain('bubble:none');
    expect(walder.bubble).toBeNull();
  });

  it('drops the hook notice still queued, so it never comes up', () => {
    const walder = new Behaviour();
    hook(walder, 'done', 'claude', T0);
    walder.onNotice(HOOKS_OUTDATED_TEXT, T0 + 100);

    expect(shape(walder.withdrawNotices(claude, T0 + 200))).toEqual([]);
    expect(walder.bubble?.text).toBe('Claude done');
    expect(shape(walder.onPet(T0 + 1000))).toEqual(['play:pet>idle', 'bubble:none']);
  });

  it("leaves the other tool's hook notice alone", () => {
    const walder = new Behaviour();
    walder.onNotice(CODEX_HOOKS_MISSING_TEXT, T0);
    expect(walder.withdrawNotices(claude, T0 + 1000)).toEqual([]);
    expect(walder.bubble?.text).toBe(CODEX_HOOKS_MISSING_TEXT);
  });

  it('leaves a bark, a perk and an unrelated notice alone', () => {
    const walder = new Behaviour();
    walder.onUsage(fiveHour(82), T0);
    hook(walder, 'done', 'claude', T0 + 100);
    walder.onUpToDate(T0 + 200);
    const bark = walder.bubble?.text;

    expect(walder.withdrawNotices(claude, T0 + 300)).toEqual([]);
    expect(walder.bubble?.text).toBe(bark);
    expect(bubbleTexts(walder.onPet(T0 + 1000))).toEqual(['Claude done']);
    expect(bubbleTexts(walder.onPet(T0 + 2000))).toEqual([UP_TO_DATE_TEXT]);
  });

  it('brings up what was queued behind the withdrawn notice', () => {
    const walder = new Behaviour();
    walder.onNotice(HOOKS_MISSING_TEXT, T0);
    walder.onUpToDate(T0 + 100);
    expect(bubbleTexts(walder.withdrawNotices(claude, T0 + 200))).toEqual([UP_TO_DATE_TEXT]);
  });

  it('takes down beat 3 of the introduction when it is the bubble on screen', () => {
    const walder = new Behaviour();
    walder.onIntro(HOOKS_MISSING_TEXT, T0);
    expect(walder.introShowing).toBe(true);

    expect(shape(walder.withdrawNotices(claude, T0 + 1000))).toContain('bubble:none');
    expect(walder.bubble).toBeNull();
    expect(walder.introShowing).toBe(false);
  });

  it('lets the bark that beat 3 was holding come up when the beat is withdrawn', () => {
    const walder = new Behaviour();
    walder.onIntro(HOOKS_MISSING_TEXT, T0);
    walder.onUsage(fiveHour(82), T0 + 100);
    expect(walder.bubble?.text).toBe(HOOKS_MISSING_TEXT);

    walder.withdrawNotices(claude, T0 + 200);
    expect(walder.bubble?.text).not.toBe(HOOKS_MISSING_TEXT);
    expect(walder.bubble?.kind).toBe('nudge');
    expect(walder.introShowing).toBe(false);
    expect(shape(walder.onPet(T0 + 1000))).toContain('bubble:none');
  });

  it('drops beat 3 still queued behind a bark, so it never comes up after the install', () => {
    const walder = new Behaviour();
    walder.onUsage(fiveHour(82), T0);
    walder.onIntro(HOOKS_MISSING_TEXT, T0 + 100);
    expect(walder.bubble?.kind).toBe('nudge');

    expect(walder.withdrawNotices(claude, T0 + 200)).toEqual([]);
    expect(shape(walder.onPet(T0 + 1000))).toEqual(['play:pet>idle', 'bubble:none']);
    expect(walder.introShowing).toBe(false);
  });

  it("keeps a queued beat that is not the installed tool's", () => {
    const walder = new Behaviour();
    walder.onIntro('Hello', T0);
    walder.onIntro(CODEX_HOOKS_MISSING_TEXT, T0 + 100);

    expect(walder.withdrawNotices(claude, T0 + 200)).toEqual([]);
    expect(bubbleTexts(walder.onPet(T0 + 1000))).toEqual([CODEX_HOOKS_MISSING_TEXT]);
  });

  it('withdraws nothing when the hooks are still not installed (cancel, failure, removal)', () => {
    const walder = new Behaviour();
    walder.onNotice(HOOKS_MISSING_TEXT, T0);
    const none = hookNoticesAnsweredBy('claude', { installedPort: null, boundPort: 47811 });
    expect(walder.withdrawNotices(none, T0 + 1000)).toEqual([]);
    expect(walder.bubble?.text).toBe(HOOKS_MISSING_TEXT);
  });
});
