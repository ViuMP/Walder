/**
 * The hover panel's window behaviour, against a mocked `BrowserWindow`.
 *
 * The placement arithmetic is already pinned in `panel-place.test.ts`; what is
 * only testable here is the part that is *timing and window flags*, and each has
 * a specific way of going wrong:
 *
 *  - **The show delay is a race.** The card must not appear because the cursor
 *    crossed the dog on its way somewhere else, which means an enter that is
 *    cancelled and re-armed inside the 250 ms window must not fire early — and
 *    a leave inside it must cancel outright, not merely hide a card that then
 *    pops up a moment later. Nor may a *rect change* inside that window restart
 *    the clock: the renderer sends one on every animation frame that moves the
 *    ink, and `blink` (83 ms) and `tail_wag` (100 ms) both used to starve the
 *    250 ms timer indefinitely, so the card never appeared at all while the dog
 *    was blinking.
 *  - **The window must never take focus.** `show()` on a `focusable: false`
 *    window still raises it and, on macOS, activates a dockless app — which
 *    would steal the caret out of whatever the owner is typing into. So it is
 *    `showInactive()`, and it is fully click-through
 *    (`setIgnoreMouseEvents(true)`, no `forward`) because nothing on the card is
 *    interactive and it appears right next to where the cursor already is.
 *  - **The card size is a window width plus a renderer push.** A size change
 *    must re-place the window at the new width *without hiding the card* — the
 *    owner is comparing the three, and the renderer only re-sends `hover:enter`
 *    when the dog's rect changes, so a hidden card would stay hidden.
 *  - **The macOS full-screen setup is pinned.** The fake records the workspace
 *    arguments and the order of the invisible pre-show sequence, so a future
 *    refactor cannot silently lose the behavior the owner verified in Safari.
 *  - **The reload of a dead renderer is bounded, and only a test can say so.**
 *    It is the one self-retrying path in the app, and the failure it guards
 *    against — a renderer that dies on every load, behind a window that is
 *    hidden at the time — is invisible by construction: nobody would see it
 *    except as a machine filling up with renderer processes.
 */
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import type { Rect } from '../src/core/geometry';

const host = vi.hoisted(() => ({
  /** Constructor options of every window built. */
  built: [] as Record<string, unknown>[],
  calls: [] as string[],
  bounds: [] as Rect[],
  ignoreMouse: [] as { ignore: boolean; options: unknown }[],
  alwaysOnTop: [] as unknown[][],
  /** Arguments of every `setVisibleOnAllWorkspaces` call, in order. */
  workspaces: [] as unknown[][],
  opacity: [] as number[],
  /** `(channel, payload)` of every `webContents.send`. */
  sent: [] as { channel: string; payload: unknown }[],
  /** `once('ready-to-show')` listeners, so a test can decide when the page is ready. */
  readyHandlers: [] as (() => void)[],
  loaded: [] as string[],
  navHandlers: [] as ((event: { preventDefault: () => void }, url: string) => void)[],
  /** `on('render-process-gone')` listeners, so a test can kill the renderer. */
  goneHandlers: [] as ((event: unknown, details: { reason: string }) => void)[],
  /** How many times the page was reloaded. */
  reloads: 0,
  openHandlerDenies: 0,
  /** What `isVisible()` should claim, regardless of the real state. */
  lieVisible: null as boolean | null
}));

vi.mock('electron', () => {
  class FakeWebContents {
    setWindowOpenHandler(handler: () => { action: string }): void {
      if (handler().action === 'deny') host.openHandlerDenies++;
    }
    on(event: string, listener: (e: never, arg: never) => void): void {
      if (event === 'will-navigate')
        host.navHandlers.push(listener as unknown as (typeof host.navHandlers)[number]);
      if (event === 'render-process-gone')
        host.goneHandlers.push(listener as unknown as (typeof host.goneHandlers)[number]);
    }
    reload(): void {
      host.reloads++;
    }
    send(channel: string, payload: unknown): void {
      host.sent.push({ channel, payload });
    }
    isDestroyed(): boolean {
      return false;
    }
  }

  class FakeBrowserWindow {
    readonly webContents = new FakeWebContents();
    private visible = false;
    private destroyed = false;
    private resizable: boolean;
    private rect: Rect = { x: 0, y: 0, width: 0, height: 0 };

    constructor(options: Record<string, unknown>) {
      host.built.push(options);
      this.resizable = options['resizable'] !== false;
      this.rect = {
        x: 0,
        y: 0,
        width: Number(options['width'] ?? 0),
        height: Number(options['height'] ?? 0)
      };
    }

    setAlwaysOnTop(...args: unknown[]): void {
      host.calls.push('setAlwaysOnTop');
      host.alwaysOnTop.push(args);
    }
    /**
     * Records its arguments, unlike the stub this replaced. The flag that
     * matters — `{visibleOnFullScreen: true}` — is the whole reason the card is
     * meant to appear over a full-screen app, and nothing asserted it before.
     */
    setVisibleOnAllWorkspaces(...args: unknown[]): void {
      host.calls.push('setVisibleOnAllWorkspaces');
      host.workspaces.push(args);
    }
    moveTop(): void {
      host.calls.push('moveTop');
    }
    setOpacity(value: number): void {
      host.calls.push(`setOpacity:${value}`);
      host.opacity.push(value);
    }
    getOpacity(): number {
      return host.opacity.at(-1) ?? 1;
    }
    once(event: string, listener: () => void): void {
      if (event === 'ready-to-show') host.readyHandlers.push(listener);
    }
    setSkipTaskbar(): void {}
    setMenuBarVisibility(): void {}
    setIgnoreMouseEvents(ignore: boolean, options?: unknown): void {
      host.ignoreMouse.push({ ignore, options });
    }
    loadURL(url: string): Promise<void> {
      host.loaded.push(url);
      return Promise.resolve();
    }
    isResizable(): boolean {
      return this.resizable;
    }
    setResizable(next: boolean): void {
      this.resizable = next;
    }
    setBounds(rect: Rect): void {
      host.calls.push('setBounds');
      host.bounds.push(rect);
      this.rect = rect;
    }
    getBounds(): Rect {
      return this.rect;
    }
    showInactive(): void {
      host.calls.push('showInactive');
      this.visible = true;
    }
    show(): void {
      // Recorded, never expected: see the file header.
      host.calls.push('show');
      this.visible = true;
    }
    hide(): void {
      host.calls.push('hide');
      this.visible = false;
    }
    isVisible(): boolean {
      // `host.lieVisible` reproduces the macOS reading of this flag, which is
      // false for a merely *occluded* window and true for one ordered in on
      // another Space — neither of which is "the owner can see this".
      return host.lieVisible ?? this.visible;
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    destroy(): void {
      host.calls.push('destroy');
      this.destroyed = true;
    }
  }

  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1440, height: 900 },
    workArea: { x: 0, y: 0, width: 1440, height: 900 }
  };

  return {
    // `window-page.ts` reads `app.isPackaged` (audit S7); a test run is a dev run.
    app: { isPackaged: false },
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getAllDisplays: () => [display],
      getDisplayNearestPoint: () => display,
      getCursorScreenPoint: () => ({ x: 710, y: 410 })
    }
  };
});

const {
  HOVER_SHOW_DELAY_MS,
  HOVER_WATCH_INTERVAL_MS,
  MAX_RENDERER_RELOADS,
  PANEL_INITIAL_HEIGHT,
  createHoverPanel: createHoverPanelOn
} = await import('../src/main/hover-panel');
type PanelOptions = NonNullable<Parameters<typeof createHoverPanelOn>[0]>;

/**
 * A panel with the hide/show cycle Windows and Linux use, whatever this host
 * is: the macOS card is never hidden, only faded, and has its own describe.
 */
function createHoverPanel(options: PanelOptions = {}): ReturnType<typeof createHoverPanelOn> {
  return createHoverPanelOn({ platform: 'linux', ...options });
}

/** A panel as macOS builds it, whatever this host is. */
function createMacPanel(options: PanelOptions = {}): ReturnType<typeof createHoverPanelOn> {
  return createHoverPanelOn({ platform: 'darwin', ...options });
}
const { CH } = await import('../src/main/ipc');
const { cardWidthFor } = await import('../src/core/card-layout');

/** The dog's ink rect, mid-screen so placement is never clamped. */
const DOG: Rect = { x: 700, y: 400, width: 64, height: 64 };

/** Fire the `ready-to-show` the real window would fire after its first paint. */
function ready(): void {
  for (const handler of host.readyHandlers.splice(0)) handler();
}

beforeEach(() => {
  vi.useFakeTimers();
  host.built.length = 0;
  host.calls.length = 0;
  host.bounds.length = 0;
  host.ignoreMouse.length = 0;
  host.alwaysOnTop.length = 0;
  host.workspaces.length = 0;
  host.opacity.length = 0;
  host.sent.length = 0;
  host.readyHandlers.length = 0;
  host.loaded.length = 0;
  host.navHandlers.length = 0;
  host.goneHandlers.length = 0;
  host.reloads = 0;
  host.openHandlerDenies = 0;
  host.lieVisible = null;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createHoverPanel: the window it builds', () => {
  it('is a click-through, unfocusable, always-on-top tooltip', () => {
    const panel = createHoverPanel();

    const options = host.built[0] as Record<string, unknown>;
    expect(options['focusable']).toBe(false);
    expect(options['show']).toBe(false);
    expect(options['transparent']).toBe(true);
    expect(options['skipTaskbar']).toBe(true);
    expect(options['width']).toBe(cardWidthFor('large'));

    // Fully click-through, with no `{forward: true}`: unlike the overlay, this
    // window never needs to hear about mouse moves.
    expect(host.ignoreMouse).toEqual([{ ignore: true, options: undefined }]);
    // The same level as the dog, so the two never separate.
    expect(host.alwaysOnTop[0]).toEqual([true, 'screen-saver']);
    panel.destroy();
  });

  it('locks its own navigation: it holds the preload bridge', () => {
    const panel = createHoverPanel();
    expect(host.openHandlerDenies).toBe(1);

    const handler = host.navHandlers[0];
    expect(handler).toBeDefined();
    let prevented = false;
    handler?.({ preventDefault: () => (prevented = true) }, 'https://evil.example/');
    expect(prevented).toBe(true);

    prevented = false;
    handler?.({ preventDefault: () => (prevented = true) }, host.loaded[0] as string);
    expect(prevented).toBe(false);
    panel.destroy();
  });
});

describe('the show delay', () => {
  it('shows the card once the cursor has rested for the delay', () => {
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);

    // Nothing yet: this is what stops the card flickering as the cursor crosses.
    expect(host.calls).not.toContain('showInactive');
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);

    expect(host.calls.filter((c) => c === 'showInactive')).toHaveLength(1);
    // `showInactive`, never `show`.
    expect(host.calls).not.toContain('show');
    // Placed before it was shown, so it never appears in the wrong spot first.
    expect(host.calls.indexOf('setBounds')).toBeLessThan(host.calls.indexOf('showInactive'));
    expect(panel.isShowing()).toBe(true);
    panel.destroy();
  });

  it('does not show when the cursor leaves inside the delay', () => {
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS - 50);
    panel.hoverLeave();

    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS * 4);
    expect(host.calls).not.toContain('showInactive');
    expect(panel.isShowing()).toBe(false);
    panel.destroy();
  });

  it('enter, leave, enter inside the delay re-arms rather than firing early', () => {
    // The race: two crossings of the dog in quick succession must not add up to
    // a card appearing before the cursor has actually rested for 250 ms.
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(100);
    panel.hoverLeave();
    vi.advanceTimersByTime(50);
    panel.hoverEnter(DOG);

    // 250 ms after the *first* enter: still nothing.
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS - 150);
    expect(host.calls).not.toContain('showInactive');

    // 250 ms after the *second* enter: exactly one card, not two.
    vi.advanceTimersByTime(150);
    expect(host.calls.filter((c) => c === 'showInactive')).toHaveLength(1);
    panel.destroy();
  });

  it('hides immediately when the cursor leaves a card that is up', () => {
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    expect(panel.isShowing()).toBe(true);

    panel.hoverLeave();
    // No delay on the way out: a card that lingers reads as a bug.
    expect(host.calls.at(-1)).toBe('hide');
    expect(panel.isShowing()).toBe(false);
    panel.destroy();
  });

  it('follows the dog rather than waiting out the delay again', () => {
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    const shown = host.bounds.length;

    panel.hoverEnter({ ...DOG, x: DOG.x + 40 });
    expect(host.bounds.length).toBe(shown + 1);
    // Re-placed *and* re-shown. The show is not a mistake: see the stranded-card
    // test below — on a card that really is up it is an invisible no-op, and it
    // is the only thing that recovers one ordered in on another Space.
    expect(host.calls.filter((c) => c === 'showInactive')).toHaveLength(2);
    expect(host.calls.indexOf('setBounds')).toBeLessThan(host.calls.indexOf('showInactive'));
    panel.destroy();
  });

  /**
   * 2026-11-14, audit X2 (the owner): every show orders the card in above the
   * dog at the same level, so at Small it covered the start of a bark. The
   * overlay is asked to come back on top straight after each show — the first
   * one and the "already visible" re-show alike.
   */
  it('asks for the dog back on top straight after every show', () => {
    const panel = createHoverPanel({ afterShow: () => host.calls.push('afterShow') });
    panel.hoverEnter(DOG);
    expect(host.calls).not.toContain('afterShow');
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    panel.hoverEnter({ ...DOG, x: DOG.x + 40 });

    const order = host.calls.filter((c) => c === 'showInactive' || c === 'afterShow');
    expect(order).toEqual(['showInactive', 'afterShow', 'showInactive', 'afterShow']);
    panel.hoverLeave();
    expect(host.calls.filter((c) => c === 'afterShow')).toHaveLength(2);
    panel.destroy();
  });

  it('does not leave a timer running after destroy', () => {
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);
    panel.destroy();
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS * 4);
    expect(host.calls).not.toContain('showInactive');
  });
});

describe('setContentHeight', () => {
  it('re-places the card, because a taller card can need a new y', () => {
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    const before = host.bounds.length;

    panel.setContentHeight(PANEL_INITIAL_HEIGHT + 120);
    expect(host.bounds.length).toBe(before + 1);
    expect(host.bounds.at(-1)?.height).toBe(PANEL_INITIAL_HEIGHT + 120);
    expect(host.bounds.at(-1)?.width).toBe(cardWidthFor('large'));
    panel.destroy();
  });

  it('ignores a height it already has', () => {
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    const before = host.bounds.length;

    panel.setContentHeight(PANEL_INITIAL_HEIGHT);
    expect(host.bounds.length).toBe(before);
    panel.destroy();
  });
});

describe('hoverEnter does not restart the timer on a rect change', () => {
  it('shows 250 ms after the first enter, not 250 ms after the last frame', () => {
    /*
     * The regression this exists for: the renderer sends `hover:enter` whenever
     * the dog's ink rect changes, which is every animation frame that moves him.
     * `blink` runs at 83 ms and `tail_wag` at 100 ms — both shorter than the
     * delay — so clearing and re-arming the timer on each one pushed the card
     * out for as long as the dog kept moving, which is forever.
     */
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);

    for (const step of [83, 83, 83]) {
      vi.advanceTimersByTime(step);
      panel.hoverEnter({ ...DOG, y: DOG.y + 1 });
    }
    expect(host.calls).not.toContain('showInactive');

    // 250 ms after the *first* enter: the card is up.
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS - 249);
    expect(host.calls.filter((c) => c === 'showInactive')).toHaveLength(1);

    // And it landed at the latest anchor, not the first one.
    expect(host.bounds.at(-1)?.y).toBe(DOG.y + 1);
    panel.destroy();
  });
});

describe('hoverLeave hides unconditionally', () => {
  it('hides even when isVisible() says the window is not visible', () => {
    /*
     * On macOS `isVisible()` is false for a merely *occluded* window and true
     * for one ordered in on another Space, so it cannot answer "can the owner
     * see this". Guarding the hide on it left cards on screen with the cursor
     * nowhere near the dog. `hide()` on a hidden window is a no-op, so there is
     * nothing to save by asking first.
     */
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);

    host.lieVisible = false;
    panel.hoverLeave();
    expect(host.calls.filter((c) => c === 'hide')).toHaveLength(1);
    panel.destroy();
  });
});

describe('suppress: the card stays down while the tray menu is open', () => {
  // Re-check (a), 2026-11-18: the renderer re-sends an enter on every blink or
  // wag frame, and each one re-armed the card over the open menu.
  it('hides a visible card and ignores every enter until released', () => {
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    expect(panel.isShowing()).toBe(true);

    panel.suppress(true);
    expect(host.calls).toContain('hide');
    host.calls.length = 0;
    for (let i = 0; i < 10; i++) {
      panel.hoverEnter(DOG);
      vi.advanceTimersByTime(100);
    }
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS * 4);
    expect(host.calls).not.toContain('showInactive');
    expect(panel.isShowing()).toBe(false);

    panel.suppress(false);
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    expect(host.calls).toContain('showInactive');
    panel.destroy();
  });

  it('cancels a show already armed when the menu opens', () => {
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);
    panel.suppress(true);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS * 2);
    expect(host.calls).not.toContain('showInactive');
    panel.destroy();
  });

  it('brings the card back on release with no new enter, for a cursor still on a still dog', () => {
    // The renderer re-sends an enter only when the ink rect changes, so after
    // Esc nothing else would re-arm the card.
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    panel.suppress(true);
    // A second right-click opens a second menu: the held hover survives it.
    panel.suppress(true);
    host.calls.length = 0;

    panel.suppress(false);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    expect(host.calls).toContain('showInactive');
    panel.destroy();
  });

  it('does not bring the card back if the cursor left while the menu was open', () => {
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);
    panel.suppress(true);
    panel.hoverLeave();
    panel.suppress(false);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS * 2);
    expect(host.calls).not.toContain('showInactive');
    panel.destroy();
  });
});

describe('the stranded card: an enter on an “already visible” window shows it again', () => {
  it('shows again when isVisible() is true but the card is on another Space', () => {
    /*
     * The fault this exists for. After long uptime the card can be ordered in on
     * a Space the owner has left; `isVisible()` reports true for it, so the old
     * code re-placed it on every hover and never ordered it in again — a log
     * full of "panel re-placed (already visible)" and no card on screen.
     * `showInactive()` on a window macOS already calls visible is what moves it
     * to the current Space, and nothing app-side can tell the stranded reading
     * from the healthy one, so it is run for both.
     */
    const panel = createHoverPanel();
    host.lieVisible = true;

    panel.hoverEnter(DOG);
    // No waiting out the delay: the window is (or claims to be) up already.
    expect(host.calls.filter((c) => c === 'showInactive')).toHaveLength(1);
    expect(host.bounds).toHaveLength(1);

    // And again on the next hover, because the next one may be the one that
    // lands on the Space the owner is actually looking at.
    panel.hoverEnter({ ...DOG, x: DOG.x + 40 });
    expect(host.calls.filter((c) => c === 'showInactive')).toHaveLength(2);
    // Never `show()`: this window must not take focus, on any path.
    expect(host.calls).not.toContain('show');
    panel.destroy();
  });
});

describe('a dead panel renderer', () => {
  it('reloads the page rather than leaving a blank card', () => {
    /*
     * The window survives a renderer crash and nothing rebuilds it, so without
     * this the card is blank until the app is restarted — and it is only on
     * screen while the cursor rests on the dog, so it reads as "the card is
     * broken today". Nothing has to be re-pushed after the reload: `panel.ts`'s
     * boot asks for `settings:get`, whose payload carries the last snapshot.
     */
    const panel = createHoverPanel();
    expect(host.goneHandlers).toHaveLength(1);

    host.goneHandlers[0]?.(null as never, { reason: 'crashed' });
    expect(host.reloads).toBe(1);
    panel.destroy();
  });

  it('stops reloading after three tries rather than looping forever', () => {
    /*
     * The bound, and why it is needed: the overlay's own `render-process-gone`
     * handler now reloads with the same bound (overlay-window.ts, since
     * 2026-11-13), and both share `MAX_RENDERER_RELOADS`. A renderer that dies *on load* — a
     * broken asset, a GPU fault the page trips every boot — would otherwise
     * crash-reload forever behind a window that is hidden at the time, and the
     * only symptom would be a machine quietly filling up with renderer
     * processes.
     */
    const panel = createHoverPanel();
    const gone = host.goneHandlers[0];
    expect(gone).toBeDefined();

    for (let i = 0; i < 4; i++) gone?.(null as never, { reason: 'crashed' });

    expect(host.reloads).toBe(MAX_RENDERER_RELOADS);
    expect(host.reloads).toBe(3);
    panel.destroy();
  });

  it('counts per window, so a second panel gets its own three', () => {
    // The counter is a closure inside `createHoverPanel`, not module state: a
    // panel rebuilt in a later session is a new window and a new chance.
    const first = createHoverPanel();
    for (let i = 0; i < 4; i++) host.goneHandlers[0]?.(null as never, { reason: 'crashed' });
    first.destroy();

    const second = createHoverPanel();
    host.goneHandlers[1]?.(null as never, { reason: 'crashed' });
    expect(host.reloads).toBe(MAX_RENDERER_RELOADS + 1);
    second.destroy();
  });
});

describe('setCardSize', () => {
  it('re-widens the open card in place and tells the renderer to redraw', () => {
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    expect(host.bounds.at(-1)?.width).toBe(cardWidthFor('large'));

    panel.setCardSize('small');

    expect(host.bounds.at(-1)?.width).toBe(cardWidthFor('small'));
    expect(host.bounds.at(-1)?.width).toBe(250);
    expect(host.sent).toEqual([{ channel: CH.cardSizeSet, payload: { cardSize: 'small' } }]);
    // Never hidden: the owner is comparing the three sizes, and the renderer
    // only re-sends `hover:enter` when the dog's rect changes.
    expect(host.calls).not.toContain('hide');
    expect(panel.isShowing()).toBe(true);
    panel.destroy();
  });

  it('does nothing at all when the size has not changed', () => {
    const panel = createHoverPanel({ cardSize: 'medium' });
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    const before = host.bounds.length;

    panel.setCardSize('medium');
    expect(host.bounds.length).toBe(before);
    expect(host.sent).toEqual([]);
    panel.destroy();
  });

  it('takes effect on a card that is not up, without showing it', () => {
    const panel = createHoverPanel();
    panel.setCardSize('medium');
    expect(host.calls).not.toContain('showInactive');
    expect(host.sent.at(-1)?.channel).toBe(CH.cardSizeSet);

    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    expect(host.bounds.at(-1)?.width).toBe(cardWidthFor('medium'));
    panel.destroy();
  });

  it('builds the window at the size it was given', () => {
    const panel = createHoverPanel({ cardSize: 'small' });
    expect((host.built[0] as Record<string, unknown>)['width']).toBe(cardWidthFor('small'));
    panel.destroy();
  });
});

describe('setResetStyle', () => {
  it('tells the renderer, and touches nothing main owns', () => {
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    const before = host.bounds.length;

    panel.setResetStyle('countdown');

    // The wording is one line either way, so the card cannot change height and
    // the window is neither re-placed nor hidden.
    expect(host.bounds.length).toBe(before);
    expect(host.calls).not.toContain('hide');
    expect(host.sent).toEqual([
      { channel: CH.resetStyleSet, payload: { resetStyle: 'countdown' } }
    ]);
    expect(panel.isShowing()).toBe(true);
    panel.destroy();
  });

  it('does nothing at all when the style has not changed', () => {
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);

    // `clock` is what the panel starts on, so this is the repeat click.
    panel.setResetStyle('clock');
    expect(host.sent).toEqual([]);
    panel.destroy();
  });

  it('starts from the stored style, so picking the default after a launch is sent', () => {
    // 2026-11 audit, W-2: the copy always started at `clock`, so this pick
    // looked like a repeat and the card kept the old wording.
    const panel = createHoverPanel({ resetStyle: 'countdown' });
    panel.setResetStyle('clock');
    expect(host.sent).toEqual([{ channel: CH.resetStyleSet, payload: { resetStyle: 'clock' } }]);
    host.sent.length = 0;
    panel.setResetStyle('clock');
    expect(host.sent).toEqual([]);
    panel.destroy();
  });

  it('takes effect on a card that is not up, without showing it', () => {
    const panel = createHoverPanel();
    panel.setResetStyle('countdown');
    expect(host.calls).not.toContain('showInactive');
    expect(host.sent.at(-1)?.channel).toBe(CH.resetStyleSet);
    panel.destroy();
  });
});

describe('setSessions', () => {
  const entry = (state: 'working' | 'waiting' | 'done') => ({
    source: 'claude' as const,
    key: 'abc',
    cwd: '~/code',
    pid: 4321,
    state,
    at: 1
  });

  it('pushes the list and touches nothing main owns', () => {
    const panel = createHoverPanel();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    const before = host.bounds.length;

    panel.setSessions([entry('waiting')]);

    // The block can change the card's height, but the renderer reports the
    // new one a frame later — guessing it here would put a visibly wrong
    // window on screen in the meantime. So: a push, and nothing else.
    expect(host.bounds.length).toBe(before);
    expect(host.calls).not.toContain('hide');
    expect(host.sent).toEqual([
      { channel: CH.sessionsSet, payload: { sessions: [entry('waiting')] } }
    ]);
    expect(panel.isShowing()).toBe(true);
    panel.destroy();
  });

  it('sends once per distinct list, however often it is told', () => {
    const panel = createHoverPanel();
    panel.setSessions([entry('waiting')]);
    panel.setSessions([entry('waiting')]);
    // A `waiting` heartbeat that changes nothing must not repaint the card.
    expect(host.sent).toHaveLength(1);

    panel.setSessions([entry('done')]);
    expect(host.sent).toHaveLength(2);
    panel.destroy();
  });

  it('pushes an empty list, because the block has to come off the card', () => {
    const panel = createHoverPanel();
    panel.setSessions([]);
    expect(host.sent).toEqual([{ channel: CH.sessionsSet, payload: { sessions: [] } }]);
    panel.destroy();
  });
});

/**
 * The macOS card is ordered in once and faded, never hidden (owner, 2026-11-28:
 * over a full-screen app the card was not there at all on some hovers, every
 * `panel shown` line saying `isVisible: true`). Each hide/show cycle was another
 * order-in for macOS to put on a Space; the dog's window, never ordered out, was
 * always there. These pin that the card now lives the same way.
 */
describe('the macOS card: ordered in once, then faded', () => {
  it('uses a panel at the dog’s level and joins full-screen workspaces', () => {
    const panel = createMacPanel();
    const options = host.built[0] as Record<string, unknown>;

    expect(options['type']).toBe('panel');
    expect(options['roundedCorners']).toBe(false);
    expect(host.alwaysOnTop).toEqual([[true, 'screen-saver']]);
    expect(host.workspaces).toEqual([[true, { visibleOnFullScreen: true }]]);
    panel.destroy();
  });

  it('orders in once, invisibly, at first paint, and puts the dog back on top', () => {
    const panel = createMacPanel({ afterShow: () => host.calls.push('afterShow') });
    ready();
    ready();

    expect(host.calls.slice(host.calls.indexOf('setOpacity:0'))).toEqual([
      'setOpacity:0',
      'showInactive',
      'afterShow'
    ]);
    expect(panel.isShowing()).toBe(false);
    panel.destroy();
  });

  it('shows and hides by opacity alone: never hidden, never ordered in again', () => {
    const panel = createMacPanel();
    ready();
    host.calls.length = 0;

    for (let i = 0; i < 3; i++) {
      panel.hoverEnter(DOG);
      vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
      expect(panel.isShowing()).toBe(true);
      panel.hoverLeave();
      expect(panel.isShowing()).toBe(false);
    }

    expect(host.calls).not.toContain('hide');
    expect(host.calls).not.toContain('showInactive');
    expect(host.calls).not.toContain('show');
    expect(host.calls.filter((c) => c.startsWith('setOpacity'))).toEqual([
      'setOpacity:1',
      'setOpacity:0',
      'setOpacity:1',
      'setOpacity:0',
      'setOpacity:1',
      'setOpacity:0'
    ]);
    // Nothing is re-asserted per show: nothing is ordered in again.
    expect(host.workspaces).toHaveLength(1);
    expect(host.alwaysOnTop).toHaveLength(1);
    panel.destroy();
  });

  it('places before it fades in, so the card never appears where it last was', () => {
    const panel = createMacPanel();
    ready();
    host.calls.length = 0;
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);

    expect(host.calls.indexOf('setBounds')).toBeLessThan(host.calls.indexOf('setOpacity:1'));
    panel.destroy();
  });

  it('orders in on a hover that beats the first paint, and not again at the paint', () => {
    const panel = createMacPanel();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    ready();

    expect(host.calls.filter((c) => c === 'showInactive')).toHaveLength(1);
    expect(host.calls.at(-1)).toBe('setOpacity:1');
    expect(panel.isShowing()).toBe(true);
    panel.destroy();
  });

  it('follows the dog while up without re-ordering or re-fading', () => {
    const panel = createMacPanel({ afterShow: () => host.calls.push('afterShow') });
    ready();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    host.calls.length = 0;

    panel.hoverEnter({ ...DOG, x: DOG.x + 40 });
    expect(host.calls).toEqual(['setBounds']);
    panel.destroy();
  });

  it('answers isShowing from its own flag, not isVisible()', () => {
    const panel = createMacPanel();
    ready();
    host.lieVisible = true;
    expect(panel.isShowing()).toBe(false);
    panel.hoverEnter(DOG);
    // Not "already up": the delay still applies.
    expect(host.calls).not.toContain('setOpacity:1');
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    expect(panel.isShowing()).toBe(true);
    panel.destroy();
  });

  it('keeps the tray-menu suppression: faded while the menu is open, back on release', () => {
    const panel = createMacPanel();
    ready();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    panel.suppress(true);
    expect(panel.isShowing()).toBe(false);
    panel.suppress(false);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    expect(panel.isShowing()).toBe(true);
    expect(host.calls).not.toContain('hide');
    panel.destroy();
  });
});

/**
 * Windows QA, the stuck card: after a drag that ended on the dog, a fast move
 * away produced no `mouseleave` (Chromium's leave tracking on Windows is armed
 * by a move inside the window), and the card stayed up for over a minute. While
 * the card is wanted the panel asks the overlay, every interval, whether the
 * cursor has left its window; the overlay's half (`reportCursorIfOutside`) is
 * pinned in `overlay-window.test.ts`. Here: when it asks, and when it stops.
 */
describe('the leave watchdog', () => {
  const INTERVAL = 50;

  /** A panel whose watchdog asks a fake overlay with a movable cursor. */
  function watched(intervalMs: number | null = INTERVAL): {
    panel: ReturnType<typeof createHoverPanel>;
    cursor: { outside: boolean; ticks: number; resyncs: number };
  } {
    const cursor = { outside: false, ticks: 0, resyncs: 0 };
    const panel = createHoverPanel({
      cursorLeft: () => {
        cursor.ticks++;
        if (!cursor.outside) return false;
        cursor.resyncs++;
        return true;
      },
      ...(intervalMs === null ? {} : { watchIntervalMs: intervalMs })
    });
    return { panel, cursor };
  }

  it('does not run while no card is wanted: an idle Walder has no timer', () => {
    const { panel, cursor } = watched();
    vi.advanceTimersByTime(INTERVAL * 100);
    expect(cursor.ticks).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    panel.destroy();
  });

  it('sends one resync when the card is up and the cursor is outside, then stops', () => {
    const { panel, cursor } = watched();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    expect(panel.isShowing()).toBe(true);

    cursor.outside = true;
    vi.advanceTimersByTime(INTERVAL);
    expect(cursor.resyncs).toBe(1);
    const ticks = cursor.ticks;
    vi.advanceTimersByTime(INTERVAL * 20);
    // Stopped: one message, not one per tick for as long as the card is up.
    expect(cursor.ticks).toBe(ticks);
    expect(cursor.resyncs).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    // The watchdog only asks; the card comes down on the `hover:leave` the
    // renderer answers with, not behind the renderer's back.
    expect(panel.isShowing()).toBe(true);
    panel.hoverLeave();
    expect(panel.isShowing()).toBe(false);
    panel.destroy();
  });

  it('sends nothing while the cursor is inside the window', () => {
    const { panel, cursor } = watched();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(INTERVAL * 20);
    expect(cursor.ticks).toBe(20);
    expect(cursor.resyncs).toBe(0);
    expect(panel.isShowing()).toBe(true);
    panel.destroy();
  });

  it('is cleared by a leave, which is also what a drag start sends', () => {
    const { panel, cursor } = watched();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(INTERVAL * 2);
    expect(cursor.ticks).toBe(2);
    panel.hoverLeave();
    cursor.outside = true;
    vi.advanceTimersByTime(INTERVAL * 20);
    expect(cursor.ticks).toBe(2);
    expect(cursor.resyncs).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    panel.destroy();
  });

  it('re-arms on the enter that follows a click, so it never fights the click rule', () => {
    // Row 5.9h: a press is a drag start (the card hides), the release on the
    // dog is a fresh enter. The watch follows the card, not the other way round.
    const { panel, cursor } = watched();
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    panel.hoverLeave();
    panel.hoverEnter(DOG);
    cursor.outside = true;
    vi.advanceTimersByTime(INTERVAL);
    expect(cursor.resyncs).toBe(1);
    panel.destroy();
  });

  it('runs one watch however many enters the renderer sends', () => {
    // An enter arrives on every animation frame that moves the ink.
    const { panel, cursor } = watched();
    for (let i = 0; i < 5; i++) panel.hoverEnter({ ...DOG, x: DOG.x + i });
    vi.advanceTimersByTime(INTERVAL);
    expect(cursor.ticks).toBe(1);
    panel.destroy();
  });

  it('is cleared by destroy', () => {
    const { panel, cursor } = watched();
    panel.hoverEnter(DOG);
    panel.destroy();
    vi.advanceTimersByTime(INTERVAL * 20);
    expect(cursor.ticks).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('defaults to HOVER_WATCH_INTERVAL_MS', () => {
    // `null`, not `undefined`, which would take the parameter default.
    const { panel, cursor } = watched(null);
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_WATCH_INTERVAL_MS - 1);
    expect(cursor.ticks).toBe(0);
    vi.advanceTimersByTime(1);
    expect(cursor.ticks).toBe(1);
    panel.destroy();
  });
});

describe('setCardLayout', () => {
  it('pushes each distinct layout once, and nothing else', () => {
    const panel = createHoverPanel();
    const layout = { advanced: true, lines: [{ id: 'title', shown: false }] };
    panel.setCardLayout(layout);
    panel.setCardLayout({ advanced: true, lines: [{ id: 'title', shown: false }] });
    expect(host.sent).toEqual([{ channel: CH.cardLayoutSet, payload: { cardLayout: layout } }]);
    panel.setCardLayout({ advanced: false, lines: [] });
    expect(host.sent).toHaveLength(2);
    panel.destroy();
  });

  it('is Large-wide while Advanced is on, whatever Card size holds', () => {
    const built = createHoverPanel({ cardSize: 'small', cardLayout: { advanced: true, lines: [] } });
    expect((host.built[0] as Record<string, unknown>)['width']).toBe(cardWidthFor('large'));
    built.destroy();

    const panel = createHoverPanel({ cardSize: 'small' });
    panel.hoverEnter(DOG);
    vi.advanceTimersByTime(HOVER_SHOW_DELAY_MS);
    expect(host.bounds.at(-1)?.width).toBe(cardWidthFor('small'));
    panel.setCardLayout({ advanced: true, lines: [] });
    expect(host.bounds.at(-1)?.width).toBe(cardWidthFor('large'));
    panel.setCardSize('medium');
    expect(host.bounds.at(-1)?.width).toBe(cardWidthFor('large'));
    panel.setCardLayout({ advanced: false, lines: [] });
    expect(host.bounds.at(-1)?.width).toBe(cardWidthFor('medium'));
    panel.destroy();
  });
});
