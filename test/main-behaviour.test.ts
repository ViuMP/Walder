/**
 * The main-process shell around the behaviour coordinator — specifically the
 * one thing in it that reaches outside the coordinator: a pet asks the poller
 * for fresh numbers.
 *
 * The coordinator's own decisions (which bubble, which box, which animation) are
 * tested in `behaviour.test.ts` against the pure class. What is tested here is
 * the *wiring*: that `onPet` calls the refresh at all, that it does so after the
 * visible reaction rather than instead of it, and that the poller's 60 s manual
 * cooldown — not a second copy of the rule in this file — is what stops a burst
 * of petting from hammering the endpoints.
 *
 * Both a hand-written fake poller (to count the calls the shell makes) and the
 * real `createPoller` (to prove the cooldown actually blocks the second one) are
 * used, because either alone would leave the interesting half unproven.
 *
 * `electron` is not involved: `main/behaviour.ts` takes the overlay through a
 * getter and imports its type only, and `main/poller.ts` takes its chains, clock
 * and RNG the same way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBehaviour } from '../src/main/behaviour';
import { HOOK_GRACE_MS, LINGER_MS } from '../src/core/behaviour';
import { createPoller } from '../src/main/poller';
import { MANUAL_COOLDOWN_MS, MIN_POLL_SEC } from '../src/core/poll-schedule';
import type { Overlay } from '../src/main/overlay-window';
import type { WalderStore } from '../src/main/store';
import type { ProviderChains } from '../src/providers/registry';
import type { ProviderResult, UsageProvider } from '../src/providers/types';
import { expressionForBuckets, injectedSnapshot, type UsageSnapshot } from '../src/core/usage';
import type { BehaviourMemory } from '../src/core/behaviour';
import { simulateAccountState } from '../src/core/account-sim';
import type { Bucket } from '../src/core/buckets';
import {
  CODEX_HOOKS_MISSING_TEXT,
  HOOKS_MISSING_TEXT,
  INTRO_HELLO_TEXT,
  hookNoticesAnsweredBy
} from '../src/core/bubble';

/** An overlay that records the scene messages sent to it and nothing else. */
function fakeOverlay(): { overlay: Overlay; sent: unknown[]; visible: boolean[] } {
  const sent: unknown[] = [];
  const visible: boolean[] = [];
  const overlay = {
    win: { isDestroyed: () => false, webContents: {} },
    applyBox: () => undefined,
    applyBubble: () => undefined,
    setVisible: (shown: boolean) => {
      visible.push(shown);
    },
    isShown: () => visible.at(-1) ?? true,
    send: (_channel: string, payload: unknown) => {
      sent.push(payload);
    }
  } as unknown as Overlay;
  return { overlay, sent, visible };
}

/** The `visible` scene events that reached the renderer. */
function forwardedVisible(sent: readonly unknown[]): boolean[] {
  return sent.flatMap((payload) => {
    const event = payload as { type?: string; shown?: boolean };
    return event.type === 'visible' ? [event.shown === true] : [];
  });
}

/** A store-shaped object with just the key the poller reads. */
function fakeStore(): WalderStore {
  const data: Record<string, unknown> = { pollIntervalSec: MIN_POLL_SEC };
  return {
    get: (key: string) => data[key],
    set: (key: string, value: unknown) => {
      data[key] = value;
    },
    path: '/tmp/walder-test/walder.json'
  } as unknown as WalderStore;
}

/** A provider that answers `ok` with no buckets and counts its calls. */
function counting(service: 'claude' | 'chatgpt', calls: { n: number }): UsageProvider {
  return {
    id: `${service}-test`,
    service,
    label: `${service} test`,
    isAvailable: async () => true,
    fetch: async (): Promise<ProviderResult> => {
      calls.n++;
      return { buckets: [], status: 'ok', via: `${service}-test` };
    }
  };
}

/** A snapshot carrying just the Claude 5-hour window at `pct`. */
/** `snapshot` with `service`'s report stamped as polled now, as the poller does. */
function polledNow(snapshot: UsageSnapshot, service: 'claude' | 'chatgpt'): UsageSnapshot {
  return {
    ...snapshot,
    services: {
      ...snapshot.services,
      [service]: { ...snapshot.services[service], fetchedAt: new Date().toISOString() }
    }
  };
}

function fiveHour(pct: number): UsageSnapshot {
  const buckets: Bucket[] = [
    {
      id: 'claude.five_hour',
      service: 'claude',
      key: 'five_hour',
      label: '5-hour',
      pct,
      resetsAt: '2026-09-09T15:00:00.000Z',
      priority: 0
    }
  ];
  const report = { buckets, status: 'ok' as const, via: 'test', viaLabel: 'test' };
  const empty = {
    buckets: [],
    status: 'unavailable' as const,
    via: 'none',
    viaLabel: 'no source'
  };
  return {
    fetchedAt: new Date().toISOString(),
    services: { claude: report, chatgpt: empty, cursor: empty, copilot: empty, gemini: empty },
    buckets,
    expression: expressionForBuckets(buckets),
    intervalMs: 180_000
  };
}

/** The bubble texts that reached the renderer, clears excluded. */
function bubbleTexts(sent: readonly unknown[]): string[] {
  return sent.flatMap((payload) => {
    const event = payload as { type?: string; kind?: string; text?: string };
    return event.type === 'bubble' && event.kind !== 'none' ? [event.text ?? ''] : [];
  });
}

/** Let the poller's awaited provider calls settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-09T10:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createBehaviour — a pet refreshes the usage', () => {
  it('asks for a refresh on every pet, and after the visible reaction', () => {
    const { overlay, sent } = fakeOverlay();
    const order: string[] = [];
    const behaviour = createBehaviour({
      getOverlay: () => {
        order.push('scene');
        return overlay;
      },
      refreshUsage: () => order.push('refresh')
    });

    behaviour.onPet();
    // The wiggle went out before the request did: the reaction must not wait on
    // anything, even something that returns immediately.
    expect(order).toEqual(['scene', 'refresh']);
    expect(sent).toHaveLength(1);

    behaviour.onPet();
    expect(order.filter((step) => step === 'refresh')).toHaveLength(2);

    behaviour.stop();
  });

  it('works with no refresh wired to it at all', () => {
    // The optional dep is what lets the coordinator be built before the poller
    // exists — and what keeps a pet working in a build with no poller.
    const { overlay, sent } = fakeOverlay();
    const behaviour = createBehaviour({ getOverlay: () => overlay });
    expect(() => behaviour.onPet()).not.toThrow();
    expect(sent).toHaveLength(1);
    behaviour.stop();
  });

  it('polls on the first pet and is refused by the cooldown on the second', async () => {
    const claude = { n: 0 };
    const chatgpt = { n: 0 };
    const chains: ProviderChains = {
      claude: [counting('claude', claude)],
      chatgpt: [counting('chatgpt', chatgpt)],
      cursor: [], copilot: [], gemini: []
    };
    const snapshots: UsageSnapshot[] = [];
    const poller = createPoller({
      store: fakeStore(),
      chains,
      onSnapshot: (snapshot) => snapshots.push(snapshot)
    });

    const { overlay } = fakeOverlay();
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      refreshUsage: () => void poller.refreshNow()
    });

    // `start()` is the app's own first poll. The manual cooldown counts manual
    // refreshes only, so it does not make the owner wait a minute after launch
    // before his first pet does anything.
    poller.start();
    await settle();
    expect(claude.n).toBe(1);
    const afterStart = snapshots.length;

    // The first pet polls, and the fresh snapshot is what moves the panel's
    // "refreshed …" line back to "just now".
    vi.setSystemTime(new Date(Date.now() + 5_000));
    behaviour.onPet();
    await settle();
    expect(claude.n).toBe(2);
    expect(chatgpt.n).toBe(2);
    expect(snapshots.length).toBeGreaterThan(afterStart);
    expect(Date.parse(snapshots[snapshots.length - 1]?.fetchedAt ?? '')).toBe(Date.now());

    // A second pet inside the cooldown: no fetch, no snapshot, no throw. This is
    // the case that matters — the dog is petted repeatedly, and the endpoints
    // must not see one request per click.
    const afterFirstPet = snapshots.length;
    const petAt = Date.now();
    for (const offset of [1, 1_000, MANUAL_COOLDOWN_MS - 1]) {
      vi.setSystemTime(new Date(petAt + offset));
      behaviour.onPet();
      await settle();
    }
    expect(claude.n).toBe(2);
    expect(chatgpt.n).toBe(2);
    expect(snapshots).toHaveLength(afterFirstPet);

    // Exactly on the cooldown boundary, a pet polls again.
    vi.setSystemTime(new Date(petAt + MANUAL_COOLDOWN_MS));
    behaviour.onPet();
    await settle();
    expect(claude.n).toBe(3);

    behaviour.stop();
    poller.stop();
  });
});

/**
 * The memory wiring: the coordinator's `memory()` has to reach the settings
 * file, and the file has to reach the coordinator at construction.
 *
 * What the pure class does with a restored memory is pinned in
 * `behaviour.test.ts`. Three things can only go wrong here: a memory that is
 * never written (the dog re-barks at every launch — the 2026-09-15 report), one
 * written on every input rather than on the polls that can change it (a
 * settings-file write per click), and one never read back.
 */
/**
 * Mac QA 2026-11-20: the bark's first frame must be laid out for the window it
 * will have. Main widens the window, and `resize` says where it put it
 * (`window:bounds`, pinned in `overlay-window.test.ts`), both before the text
 * goes out, so the renderer has the new rect before it paints the bubble.
 */
describe('createBehaviour — a bark widens the window before it is sent', () => {
  it('applyBubble, then the bubble scene', () => {
    const order: string[] = [];
    const { overlay } = fakeOverlay();
    const recording = {
      ...overlay,
      applyBubble: (columns: number) => order.push(`widen ${columns > 0}`),
      send: (_channel: string, payload: unknown) => {
        if ((payload as { type?: string }).type === 'bubble') order.push('bubble');
      }
    } as unknown as Overlay;
    const behaviour = createBehaviour({ getOverlay: () => recording });
    behaviour.onUsage(fiveHour(81));
    expect(order).toEqual(['widen true', 'bubble']);
    behaviour.stop();
  });
});

describe('createBehaviour — the bark memory', () => {
  it('saves after a poll, and only when the memory actually moved', () => {
    const { overlay } = fakeOverlay();
    const saved: BehaviourMemory[] = [];
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      saveMemory: (memory) => saved.push(memory)
    });

    behaviour.onUsage(fiveHour(81));
    expect(saved).toHaveLength(1);
    expect(saved[0]?.barks.buckets['claude.five_hour']).toEqual({
      lastFired: 80,
      lastPct: 81,
      resetsAt: '2026-09-09T15:00:00.000Z'
    });

    // The identical snapshot again — a provider that returned the same numbers,
    // which is the common case three minutes later. Nothing changed, so nothing
    // is written.
    behaviour.onUsage(fiveHour(81));
    expect(saved).toHaveLength(1);

    // A new reading moves `lastPct`, which the drop rule reads, so it is saved
    // even though nothing barked.
    behaviour.onUsage(fiveHour(82));
    expect(saved).toHaveLength(2);
    expect(saved[1]?.barks.buckets['claude.five_hour']?.lastPct).toBe(82);

    behaviour.stop();
  });

  it('writes nothing for a pet, a hook or an update notice', () => {
    // A poll is the only input that can change what he must not repeat; the
    // rest would be a disk touch per click.
    const { overlay } = fakeOverlay();
    const saved: BehaviourMemory[] = [];
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      saveMemory: (memory) => saved.push(memory)
    });

    behaviour.onUsage(fiveHour(81));
    expect(saved).toHaveLength(1);

    behaviour.onHook({ kind: 'done', source: 'claude' });
    behaviour.onPet();
    behaviour.onUpdateAvailable('0.2.5');
    behaviour.onPet();
    behaviour.setFullscreen(true);
    expect(saved).toHaveLength(1);

    behaviour.stop();
  });

  it('reads the stored memory once, at construction, and starts quiet', () => {
    const { overlay, sent } = fakeOverlay();
    const reads: number[] = [];
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      memory: () => {
        reads.push(Date.now());
        return {
          barks: {
            buckets: {
              'claude.five_hour': {
                lastFired: 80,
                lastPct: 81,
                resetsAt: '2026-09-09T15:00:00.000Z'
              }
            }
          },
          exhausted: {}
        };
      }
    });
    expect(reads).toHaveLength(1);

    // The snapshot restored at launch: 81 % is a level the last run announced.
    behaviour.onUsage(fiveHour(81));
    expect(bubbleTexts(sent)).toEqual([]);
    // Read once and not again — the coordinator is the file's only writer.
    expect(reads).toHaveLength(1);

    behaviour.onUsage(fiveHour(86));
    expect(bubbleTexts(sent)).toEqual(['Claude 5h: 86% used']);
    behaviour.stop();
  });

  it('reads the hidden services once, and takes a later change from the tray', () => {
    // Same rule as `memory` above: read at construction, because the tray is
    // what pushes every later change — and it must push it *before* the next
    // poll, or a service the owner has just unticked barks one more time.
    const { overlay, sent } = fakeOverlay();
    const reads: number[] = [];
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      hiddenServices: () => {
        reads.push(1);
        return ['claude'];
      }
    });
    expect(reads).toHaveLength(1);

    behaviour.onUsage(fiveHour(91));
    expect(bubbleTexts(sent)).toEqual([]);
    expect(reads).toHaveLength(1);

    behaviour.setHiddenServices([]);
    // A re-publish of the numbers in hand: no poll of Claude's own since it
    // was shown, so it stays quiet (a hidden service is not polled).
    behaviour.onUsage(fiveHour(96));
    expect(bubbleTexts(sent)).toEqual([]);
    // Its first own poll is recorded, not announced; the next one barks.
    behaviour.onUsage(polledNow(fiveHour(96), 'claude'));
    expect(bubbleTexts(sent)).toEqual([]);
    behaviour.onUsage(fiveHour(96));
    expect(bubbleTexts(sent)).toEqual(['Claude 5h: 96% used']);
    behaviour.stop();
  });

  it('lets a Developer inject speak right after the service is shown again (QA 3.4k)', () => {
    const { overlay, sent } = fakeOverlay();
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      hiddenServices: () => ['claude']
    });
    behaviour.onUsage(injectedSnapshot(91, Date.now(), 180_000));
    expect(bubbleTexts(sent)).toEqual([]);
    behaviour.setHiddenServices([]);
    // The poll the poller makes at once for a service shown again: recorded quietly.
    behaviour.onUsage(polledNow(fiveHour(10), 'claude'));
    expect(bubbleTexts(sent)).toEqual([]);
    behaviour.onUsage(injectedSnapshot(96, Date.now(), 180_000));
    expect(bubbleTexts(sent)).toEqual(['Claude 5h: 96% used']);
    behaviour.stop();
  });

  it('does not announce a pool that emptied while its service was hidden', () => {
    // Hidden services are not polled, so the emptying only arrives with the
    // first poll after the service is shown again — and must stay quiet.
    const { overlay, sent } = fakeOverlay();
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      hiddenServices: () => ['chatgpt']
    });
    behaviour.setHiddenServices([]);
    const credits: Bucket = {
      id: 'chatgpt.codex_credits',
      service: 'chatgpt',
      key: 'codex_credits',
      label: 'Codex credits',
      pct: null,
      resetsAt: null,
      priority: 5,
      kind: 'credits',
      credits: { balance: 0, unlimited: false, exhausted: true }
    };
    const base = fiveHour(10);
    const emptied = polledNow(
      {
        ...base,
        services: {
          ...base.services,
          chatgpt: { buckets: [credits], status: 'ok', via: 'test', viaLabel: 'test' }
        },
        buckets: [...base.buckets, credits]
      },
      'chatgpt'
    );
    behaviour.onUsage(emptied);
    behaviour.onUsage(emptied);
    expect(bubbleTexts(sent)).toEqual([]);
    behaviour.stop();
  });

  it('never saves what a simulated account state left behind (Developer ▸ Simulate account state)', () => {
    const { overlay, sent } = fakeOverlay();
    const saved: BehaviourMemory[] = [];
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      saveMemory: (memory) => saved.push(memory)
    });
    const real = fiveHour(10);
    behaviour.onUsage(real);
    expect(saved).toHaveLength(1);

    const outOfCredit = simulateAccountState(real, 'codex-credits-out', Date.now());
    behaviour.setSimulating(true);
    behaviour.onUsage(simulateAccountState(real, 'codex-credits-left', Date.now()));
    // A second fake state is the same simulation, not a new starting point.
    behaviour.setSimulating(true);
    behaviour.onUsage(outOfCredit);
    behaviour.onUsage(fiveHour(85));
    expect(bubbleTexts(sent)).toEqual(['Codex credits: 100% used', 'Claude 5h: 85% used']);

    // Normal: the memory from before the simulation is back, and the next poll
    // saves that, not the fake edge or the 85 % level.
    behaviour.setSimulating(false);
    behaviour.onUsage(real);
    expect(saved.some((m) => 'chatgpt.codex_credits' in m.exhausted)).toBe(false);
    expect(saved.at(-1)?.barks.buckets['claude.five_hour']?.lastFired).toBe(-1);

    // So a real emptying later is still news (once the fake bubble is clicked away).
    behaviour.onPet();
    behaviour.onPet();
    behaviour.onUsage(outOfCredit);
    expect(bubbleTexts(sent).filter((t) => t.startsWith('Codex credits'))).toHaveLength(2);
    behaviour.stop();
  });

  it('keeps going when the settings file refuses the write', () => {
    // A store that cannot be written must not stop the dog barking, and the
    // failed write is retried on the next poll rather than latched as done.
    const { overlay, sent } = fakeOverlay();
    let attempts = 0;
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      saveMemory: () => {
        attempts++;
        throw new Error('read-only volume');
      }
    });

    expect(() => behaviour.onUsage(fiveHour(81))).not.toThrow();
    expect(bubbleTexts(sent)).toEqual(['Claude 5h: 81% used']);
    behaviour.onUsage(fiveHour(81));
    expect(attempts).toBe(2);
    behaviour.stop();
  });
});

describe('createBehaviour — the bark preset', () => {
  it('quiet stays silent at 85% and barks at 95%, per BARK_LEVELS.quiet', () => {
    const { overlay, sent } = fakeOverlay();
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      // Read once at construction, like `hideWhenIdle` — see `BehaviourDeps`.
      barkPreset: () => 'quiet'
    });

    behaviour.onUsage(fiveHour(85));
    expect(bubbleTexts(sent)).toEqual([]);

    behaviour.onUsage(fiveHour(95));
    expect(bubbleTexts(sent)).toEqual(['Claude 5h: 95% used']);

    behaviour.stop();
  });
});

/**
 * The presence wiring: a `visible` event has to reach *both* the window and the
 * renderer, and the single timer has to cover the linger.
 *
 * The coordinator's own decisions are pinned in `behaviour.test.ts`. What can
 * only go wrong here is the plumbing, in three specific ways: a `visible` that
 * hides the window but is not forwarded leaves the renderer animating an
 * invisible dog at full cadence (`backgroundThrottling: false`); one that is
 * forwarded but not acted on leaves the dog on screen; and a linger that is not
 * on the timer means he never actually leaves.
 */
describe('createBehaviour — presence', () => {
  it('sends nothing about visibility while the mode is off', () => {
    const { overlay, sent, visible } = fakeOverlay();
    const behaviour = createBehaviour({ getOverlay: () => overlay });
    behaviour.onPet();
    expect(visible).toEqual([]);
    expect(forwardedVisible(sent)).toEqual([]);
    expect(behaviour.isHidden()).toBe(false);
    behaviour.stop();
  });

  it('hides him in the very first batch when the store says so', () => {
    // Not on the first poll, and not eight seconds later: at construction, which
    // is before `ready-to-show` can put him on screen for a frame.
    const { overlay, sent, visible } = fakeOverlay();
    const hoverLeaves: number[] = [];
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      hideWhenIdle: () => true,
      onHidden: () => hoverLeaves.push(Date.now())
    });

    expect(visible).toEqual([false]);
    // Forwarded as well, so the renderer stops its own timer.
    expect(forwardedVisible(sent)).toEqual([false]);
    expect(behaviour.isHidden()).toBe(true);
    // And the hover card is taken down: a hidden window sends no `mouseleave`.
    expect(hoverLeaves).toHaveLength(1);
    behaviour.stop();
  });

  it('shows him for a hook and takes him away one linger later', () => {
    const { overlay, sent, visible } = fakeOverlay();
    const hidden: number[] = [];
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      hideWhenIdle: () => true,
      onHidden: () => hidden.push(Date.now())
    });
    expect(visible).toEqual([false]);

    behaviour.onHook({ kind: 'done', source: 'claude' });
    // Held for the grace first (0.2.7), so nothing is said and he stays away:
    // the timer `nextDeadlineAt` armed for it is what brings him out.
    expect(visible).toEqual([false]);
    vi.advanceTimersByTime(HOOK_GRACE_MS);
    expect(visible).toEqual([false, true]);
    expect(forwardedVisible(sent)).toEqual([false, true]);
    expect(behaviour.isHidden()).toBe(false);
    // `onHidden` fires on the hide only, never on the show.
    expect(hidden).toHaveLength(1);

    /*
     * The perk used to take itself down after five seconds, and the linger
     * followed it. It no longer has a clock at all — a bubble stays until the
     * owner clicks the dog — so the wiring under test is now the *second* half
     * only: the pet clears the bubble, and the 8 s linger that starts there has
     * to reach the one timer. A minute of nothing happening first, to prove the
     * timer is not quietly counting down behind the bubble.
     */
    vi.advanceTimersByTime(60_000);
    expect(behaviour.isHidden()).toBe(false);

    behaviour.onPet();
    expect(behaviour.isHidden()).toBe(false);
    vi.advanceTimersByTime(LINGER_MS - 1);
    expect(behaviour.isHidden()).toBe(false);
    vi.advanceTimersByTime(1);

    expect(visible).toEqual([false, true, false]);
    expect(forwardedVisible(sent)).toEqual([false, true, false]);
    expect(hidden).toHaveLength(2);
    behaviour.stop();
  });

  it('lands the linger at exactly LINGER_MS after the bubble cleared', () => {
    const { overlay } = fakeOverlay();
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      hideWhenIdle: () => true
    });
    behaviour.onHook({ kind: 'done', source: 'claude' });
    // The bubble has no clock of its own any more, so the instant the linger is
    // measured from is the click, not an expiry. (The 5 s below also carries
    // the hook past its grace.)
    vi.advanceTimersByTime(5_000);
    behaviour.onPet();
    const clearedAt = Date.now();

    vi.advanceTimersByTime(LINGER_MS - 1);
    expect(behaviour.isHidden()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(behaviour.isHidden()).toBe(true);
    expect(Date.now() - clearedAt).toBe(LINGER_MS);
    behaviour.stop();
  });

  it('turns the mode on and off through one entry point', () => {
    const { overlay, visible } = fakeOverlay();
    const behaviour = createBehaviour({ getOverlay: () => overlay });

    behaviour.setHideWhenIdle(true);
    expect(visible).toEqual([false]);
    expect(behaviour.isHidden()).toBe(true);

    behaviour.setHideWhenIdle(false);
    expect(visible).toEqual([false, true]);
    expect(behaviour.isHidden()).toBe(false);
    behaviour.stop();
  });

  it('brings a hidden dog back for an update notice, once told to', () => {
    const { overlay, sent, visible } = fakeOverlay();
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      hideWhenIdle: () => true
    });

    behaviour.onUpdateAvailable('0.1.3');
    expect(visible).toEqual([false, true]);
    const bubbles = sent.flatMap((payload) => {
      const event = payload as { type?: string; text?: string };
      return event.type === 'bubble' && event.text !== '' ? [event.text] : [];
    });
    expect(bubbles).toEqual(['Walder 0.1.3 is out']);
    behaviour.stop();
  });

  it('stops the timer on stop(), so a linger cannot fire during teardown', () => {
    const { overlay, visible } = fakeOverlay();
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      hideWhenIdle: () => true
    });
    behaviour.onHook({ kind: 'done', source: 'claude' });
    // Past the grace, so there really is a bubble to clear and a dog on screen.
    vi.advanceTimersByTime(HOOK_GRACE_MS);
    // The pet is what clears the bubble and arms the linger, so it has to happen
    // before `stop` for this to be a test of teardown rather than of a timer
    // that was never running.
    behaviour.onPet();
    behaviour.stop();
    vi.advanceTimersByTime(LINGER_MS + 60_000);
    // Still just the initial hide and the show: nothing fired after `stop`.
    expect(visible).toEqual([false, true]);
  });

  it('holds the linger while hovered, and re-arms the timer on leave (audit M6)', () => {
    const { overlay, visible } = fakeOverlay();
    const behaviour = createBehaviour({ getOverlay: () => overlay, hideWhenIdle: () => true });
    behaviour.onHook({ kind: 'done', source: 'claude' });
    vi.advanceTimersByTime(HOOK_GRACE_MS);
    behaviour.onPet();

    behaviour.onHover(true);
    vi.advanceTimersByTime(LINGER_MS * 3);
    expect(behaviour.isHidden()).toBe(false);

    behaviour.onHover(false);
    vi.advanceTimersByTime(LINGER_MS);
    expect(behaviour.isHidden()).toBe(true);
    expect(visible).toEqual([false, true, false]);
    behaviour.stop();
  });

  it('reports the coordinator’s box, for a rebuilt overlay (audit B10)', () => {
    const { overlay } = fakeOverlay();
    const behaviour = createBehaviour({ getOverlay: () => overlay });
    expect(behaviour.box()).toBe('stand');
    behaviour.setFullscreen(true);
    expect(behaviour.box()).toBe('sleep');
    behaviour.stop();
  });

  it('forwards the session id, so another session cannot retract a ? (audit B1)', () => {
    const { overlay, sent } = fakeOverlay();
    const behaviour = createBehaviour({ getOverlay: () => overlay });
    behaviour.onHook({ kind: 'waiting', source: 'claude', sessionId: 'A' });
    behaviour.onHook({ kind: 'resume', source: 'claude', sessionId: 'B' });
    vi.advanceTimersByTime(HOOK_GRACE_MS);
    expect(bubbleTexts(sent)).toEqual(['Claude waiting']);
    behaviour.stop();
  });
});

/**
 * The notification fallback (P1-9): the bark the owner cannot see.
 *
 * The rule about *which* bubbles and *how often* is `core/notify.ts`'s, and is
 * tested against the pure gate in `notify.test.ts`. What is tested here is the
 * half only the wiring can get wrong — **where the "he cannot be seen" reading
 * comes from**. A bark stands a curled dog up and puts a hidden one back on
 * screen in the same batch that carries its bubble, so a shell that asked the
 * coordinator how things stood while it was applying that batch would find a
 * visible dog every single time and this feature would never fire once.
 */
describe('createBehaviour — notifying when he cannot be seen', () => {
  /** A behaviour with the setting on and a stub notifier. */
  function withNotifier(
    extra: Partial<Parameters<typeof createBehaviour>[0]> = {},
    enabled = true
  ): { behaviour: ReturnType<typeof createBehaviour>; posted: string[] } {
    const { overlay } = fakeOverlay();
    const posted: string[] = [];
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      notifyWhenHidden: () => enabled,
      notify: (text) => posted.push(text),
      ...extra
    });
    return { behaviour, posted };
  }

  it('posts a bark that landed while hide-when-idle had him hidden', () => {
    const { behaviour, posted } = withNotifier({ hideWhenIdle: () => true });
    behaviour.onUsage(fiveHour(90));
    expect(posted).toEqual(['Claude 5h: 90% used']);
    behaviour.stop();
  });

  it('posts a head-tilt that landed while he was curled up for fullscreen', () => {
    const { behaviour, posted } = withNotifier();
    // Nothing on screen and a film running: the sleeping box, behind the video.
    behaviour.setFullscreen(true);
    behaviour.onHook({ kind: 'waiting', source: 'claude' });
    vi.advanceTimersByTime(HOOK_GRACE_MS);
    expect(posted).toHaveLength(1);
    behaviour.stop();
  });

  it('says nothing at all while the dog is on screen saying it himself', () => {
    const { behaviour, posted } = withNotifier();
    behaviour.onUsage(fiveHour(90));
    behaviour.onHook({ kind: 'waiting', source: 'claude' });
    vi.advanceTimersByTime(HOOK_GRACE_MS);
    expect(posted).toEqual([]);
    behaviour.stop();
  });

  it('says nothing with the setting off, which is the default', () => {
    const { behaviour, posted } = withNotifier({ hideWhenIdle: () => true }, false);
    behaviour.onUsage(fiveHour(90));
    expect(posted).toEqual([]);
    behaviour.stop();
  });

  it('posts once per bark, not again when the renderer reloads', () => {
    const { behaviour, posted } = withNotifier({ hideWhenIdle: () => true });
    behaviour.onUsage(fiveHour(90));
    // What a renderer reload does: the same bubble, sent a second time.
    behaviour.resync();
    behaviour.resync();
    expect(posted).toEqual(['Claude 5h: 90% used']);
    behaviour.stop();
  });

  it('says in the log why a bark got no toast, by kind and never by text', async () => {
    const { setLogSink, setVerbose } = await import('../src/main/log');
    const lines: string[] = [];
    setLogSink((line) => lines.push(line));
    const said = () => lines.map((line) => line.replace(/^\S+ /, '')).join('');
    try {
      // On screen is every permission prompt, so it waits for Verbose log.
      const quiet = withNotifier();
      quiet.behaviour.onUsage(fiveHour(90));
      expect(quiet.posted).toEqual([]);
      expect(said()).not.toContain('no toast');
      quiet.behaviour.stop();

      setVerbose(true);
      const { behaviour, posted } = withNotifier();
      behaviour.onUsage(fiveHour(90));
      expect(posted).toEqual([]);
      expect(said()).toContain('no toast for a nudge bark: he is on screen');
      expect(said()).not.toMatch(/90|%/);
      behaviour.stop();
    } finally {
      setVerbose(false);
      setLogSink(null);
    }
  });

  it('hands the sink the bubble kind for its log line', () => {
    const kinds: string[] = [];
    const { behaviour } = withNotifier({
      hideWhenIdle: () => true,
      notify: (_text, kind) => kinds.push(kind)
    });
    behaviour.onUsage(fiveHour(90));
    expect(kinds).toEqual(['nudge']);
    behaviour.stop();
  });

  it('keeps the scene going when the notification centre refuses', () => {
    const { overlay, sent } = fakeOverlay();
    const behaviour = createBehaviour({
      getOverlay: () => overlay,
      hideWhenIdle: () => true,
      notifyWhenHidden: () => true,
      notify: () => {
        throw new Error('no notification daemon');
      }
    });
    behaviour.onUsage(fiveHour(90));
    // The bubble is the real message; the notification was the fallback.
    expect(bubbleTexts(sent)).toEqual(['Claude 5h: 90% used']);
    behaviour.stop();
  });
});

/**
 * `onSeen`: the frontmost-app path, at the point where it reaches the
 * coordinator.
 *
 * The hard half is `index.ts`'s — the frontmost window's bundle from
 * `fullscreen-watch.ts`, each session's bundle from `appBundleForPid`, and a
 * string comparison between them. What is wired *here* is the last step, and
 * it is the one with a way to go wrong that nothing on screen would explain:
 * the wrong tool's bubble taken away, or the batch never applied at all.
 */
describe('createBehaviour — coming back to the terminal', () => {
  /** A coordinator, plus the scene events it sent to the renderer. */
  function seen(): { behaviour: ReturnType<typeof createBehaviour>; sent: unknown[] } {
    const { overlay, sent } = fakeOverlay();
    return { behaviour: createBehaviour({ getOverlay: () => overlay }), sent };
  }

  /** The grace, elapsed — see the note in the describe above. */
  function past(): void {
    vi.advanceTimersByTime(HOOK_GRACE_MS);
  }

  it('takes down the perk of the tool whose app came to the front', () => {
    const { behaviour, sent } = seen();
    behaviour.onHook({ kind: 'done', source: 'claude' });
    past();
    expect(bubbleTexts(sent)).toEqual(['Claude done']);

    behaviour.onSeen('claude');
    // A `bubble:none` reached the renderer, which is what clears the bubble.
    expect(sent.filter((p) => (p as { kind?: string }).kind === 'none')).toHaveLength(1);
    behaviour.stop();
  });

  // QA 5.9i glitch C: narrowed first, the resize repainted the old text wrapped.
  it('clears the bubble before the window narrows', () => {
    const order: string[] = [];
    const { overlay } = fakeOverlay();
    const recording = {
      ...overlay,
      applyBubble: (columns: number) => order.push(columns > 0 ? 'widen' : 'narrow'),
      send: (_channel: string, payload: unknown) => {
        const p = payload as { type?: string; kind?: string };
        if (p.type === 'bubble') order.push(p.kind === 'none' ? 'clear' : 'bubble');
      }
    } as unknown as Overlay;
    const behaviour = createBehaviour({ getOverlay: () => recording });
    behaviour.onHook({ kind: 'done', source: 'claude' });
    past();
    behaviour.onSeen('claude');
    expect(order).toEqual(['widen', 'bubble', 'clear', 'narrow']);
    behaviour.stop();
  });

  it('leaves the other tool’s alone', () => {
    const { behaviour, sent } = seen();
    behaviour.onHook({ kind: 'done', source: 'codex' });
    past();
    expect(bubbleTexts(sent)).toEqual(['Codex done']);

    // He came back to the Claude Code terminal; Codex is still finished and
    // still worth saying so.
    behaviour.onSeen('claude');
    expect(sent.filter((p) => (p as { kind?: string }).kind === 'none')).toHaveLength(0);
    behaviour.stop();
  });
});

/**
 * `withdrawNotices`: a successful hook install reaching the coordinator (Mac
 * QA 2026-11-20). The call site is `writeClaudeHooks` / `writeCodexHooks` in
 * `index.ts`, after the write, with the status read back from the file.
 */
describe('createBehaviour — installing the hooks takes back their notice', () => {
  it('clears the "Install … hooks" bubble on screen', () => {
    const { overlay, sent } = fakeOverlay();
    const behaviour = createBehaviour({ getOverlay: () => overlay });
    behaviour.onNotice(HOOKS_MISSING_TEXT);
    behaviour.withdrawNotices(hookNoticesAnsweredBy('claude', { installedPort: 47811, boundPort: 47811 }));
    expect(sent.filter((p) => (p as { kind?: string }).kind === 'none')).toHaveLength(1);
    behaviour.stop();
  });
});

/**
 * Beat 3's install dialog arrives with its sentence (QA row 7a.3, 2026-10-03).
 *
 * On screen it went: the click that cleared `Hello` brought up the bark that
 * had queued behind it *and* opened "Install Walder's Claude Code hooks?" in
 * the same instant, while the "Install Claude Code hooks" bubble the dialog
 * belongs to waited behind the bark for the next click. `onIntro`'s
 * `whenShown` is what the dialog now waits on.
 *
 * `index.ts` itself is not importable here (it builds windows at import time),
 * so `firstRun` is its intro path reduced to the lines that decide the order —
 * `startIntro`'s beats, `onPet`'s "only a pet that dismissed a beat starts the
 * next", and `checkHookInstall`'s chain: say the Claude sentence, await it on
 * screen, await the Claude dialog, then the same for Codex. The dialogs are
 * spies whose answer the test gives by hand, which is the one-dialog-at-a-time
 * rule: Codex is not even said until Claude's Install or Cancel.
 */
describe('createBehaviour — an intro beat says when it is up', () => {
  function firstRun() {
    const { overlay, sent } = fakeOverlay();
    const behaviour = createBehaviour({ getOverlay: () => overlay });
    /** The bubbles on screen at each dialog's opening, to prove the order. */
    const dialogs: { tool: string; onScreen: string | undefined }[] = [];
    const answers: (() => void)[] = [];
    const dialog = (tool: string) => (): Promise<void> => {
      dialogs.push({ tool, onScreen: bubbleTexts(sent).at(-1) });
      return new Promise<void>((resolve) => answers.push(resolve));
    };
    const say = (text: string): Promise<void> =>
      new Promise<void>((resolve) => behaviour.onIntro(text, resolve));
    const beats: (() => void)[] = [
      () => behaviour.onIntro(INTRO_HELLO_TEXT),
      // The login beat is skipped (the first poll came back with numbers), so
      // the click on `Hello` starts beat 3 straight away.
      () => {
        void say(HOOKS_MISSING_TEXT)
          .then(dialog('claude'))
          .then(() => say(CODEX_HOOKS_MISSING_TEXT))
          .then(dialog('codex'));
      }
    ];
    const pet = (): void => {
      const dismissesBeat = behaviour.introShowing();
      behaviour.onPet();
      if (dismissesBeat) beats.shift()?.();
    };
    beats.shift()?.();
    return { behaviour, sent, dialogs, answers, pet };
  }

  it('runs whenShown at once when the screen is free, after the bubble went out', () => {
    const { overlay, sent } = fakeOverlay();
    const behaviour = createBehaviour({ getOverlay: () => overlay });
    const onScreen: (string | undefined)[] = [];
    behaviour.onIntro(HOOKS_MISSING_TEXT, () => onScreen.push(bubbleTexts(sent).at(-1)));
    expect(onScreen).toEqual([HOOKS_MISSING_TEXT]);

    // Once, not on every later batch.
    behaviour.resync();
    behaviour.onPet();
    expect(onScreen).toHaveLength(1);
    behaviour.stop();
  });

  it('holds the dialog behind a bark: Hello, then the bark, then the hooks sentence and its dialog', async () => {
    const run = firstRun();
    expect(bubbleTexts(run.sent)).toEqual([INTRO_HELLO_TEXT]);
    // The first poll, 0.7 s into the hello: the bark waits behind the beat.
    run.behaviour.onUsage(fiveHour(82));
    expect(bubbleTexts(run.sent)).toEqual([INTRO_HELLO_TEXT]);

    // Click 1 clears Hello: the bark comes up, beat 3 starts and queues behind
    // it — and the dialog does not open.
    run.pet();
    await settle();
    const bark = bubbleTexts(run.sent).at(-1) ?? '';
    expect(bark).toMatch(/82%/);
    expect(run.dialogs).toEqual([]);

    // Click 2 clears the bark: the sentence comes up, and its dialog with it.
    run.pet();
    await settle();
    expect(bubbleTexts(run.sent)).toEqual([INTRO_HELLO_TEXT, bark, HOOKS_MISSING_TEXT]);
    expect(run.dialogs).toEqual([{ tool: 'claude', onScreen: HOOKS_MISSING_TEXT }]);

    // One dialog at a time: Codex is not said while Claude's is still open.
    await settle();
    expect(bubbleTexts(run.sent)).toHaveLength(3);

    // Cancel. The Codex sentence queues behind the Claude one still on screen,
    // and its dialog waits for it in turn.
    run.answers.shift()?.();
    await settle();
    expect(run.dialogs).toHaveLength(1);
    expect(bubbleTexts(run.sent).at(-1)).toBe(HOOKS_MISSING_TEXT);

    // Click 3 clears the Claude sentence: the Codex one and its dialog.
    run.pet();
    await settle();
    expect(bubbleTexts(run.sent).at(-1)).toBe(CODEX_HOOKS_MISSING_TEXT);
    expect(run.dialogs).toEqual([
      { tool: 'claude', onScreen: HOOKS_MISSING_TEXT },
      { tool: 'codex', onScreen: CODEX_HOOKS_MISSING_TEXT }
    ]);
    run.behaviour.stop();
  });

  it('opens the dialog on the click that starts beat 3 when nothing came between', async () => {
    // The usual first launch, unchanged: no bark, so the sentence is up at once
    // and the dialog with it.
    const run = firstRun();
    run.pet();
    await settle();
    expect(bubbleTexts(run.sent)).toEqual([INTRO_HELLO_TEXT, HOOKS_MISSING_TEXT]);
    expect(run.dialogs).toEqual([{ tool: 'claude', onScreen: HOOKS_MISSING_TEXT }]);
    run.behaviour.stop();
  });

  it('lets an install take back beat 3 still queued behind a bark, and goes on to Codex', async () => {
    const run = firstRun();
    run.behaviour.onUsage(fiveHour(82));
    // Click 1 clears Hello: the bark comes up, beat 3 queues behind it.
    run.pet();
    await settle();
    const bark = bubbleTexts(run.sent).at(-1) ?? '';
    expect(bark).toMatch(/82%/);

    // The hooks are installed from the tray meanwhile.
    run.behaviour.withdrawNotices(hookNoticesAnsweredBy('claude', { installedPort: 47811, boundPort: 47811 }));
    await settle();
    // The chain is released rather than left hanging: the Claude offer runs
    // (in `index.ts` it re-reads the file and stands down, `hookOfferDue`)...
    expect(run.dialogs).toEqual([{ tool: 'claude', onScreen: bark }]);
    run.answers.shift()?.();
    await settle();

    // ...and the click on the bark brings up the Codex sentence, never the
    // stale Claude one.
    run.pet();
    await settle();
    expect(bubbleTexts(run.sent)).toEqual([INTRO_HELLO_TEXT, bark, CODEX_HOOKS_MISSING_TEXT]);
    expect(run.dialogs.at(-1)).toEqual({ tool: 'codex', onScreen: CODEX_HOOKS_MISSING_TEXT });
    run.behaviour.stop();
  });

  it('keeps the scene going when a follow-up throws', () => {
    const { overlay, sent } = fakeOverlay();
    const behaviour = createBehaviour({ getOverlay: () => overlay });
    behaviour.onIntro(INTRO_HELLO_TEXT, () => {
      throw new Error('boom');
    });
    behaviour.onPet();
    behaviour.onNotice(HOOKS_MISSING_TEXT);
    expect(bubbleTexts(sent)).toEqual([INTRO_HELLO_TEXT, HOOKS_MISSING_TEXT]);
    behaviour.stop();
  });
});
