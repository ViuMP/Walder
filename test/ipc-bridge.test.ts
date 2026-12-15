/**
 * The sender check on every renderer -> main channel.
 *
 * `ipc-payloads.test.ts` already pins the validators; what is only testable here
 * is the *other* half of the rule at the top of `ipc-bridge.ts` — which window
 * is allowed to say which thing — and it is the half with no visible symptom
 * when it breaks. Every handler is registered on a process-wide `ipcMain`, so a
 * missing `fromOverlay` guard does not fail, does not warn, and does not look
 * wrong in review: it just means any `webContents` in the process (a login
 * window that later grows a preload, a devtools extension, a `<webview>`) can
 * drag the dog, open the tray menu, or — the one that matters — invoke
 * `auth:login` and put a real login page on screen.
 *
 * So each channel is exercised from three distinct senders, and the bug this
 * file exists to prevent is a channel that accepts one it should not:
 *  - the overlay-only channels must refuse the *panel*, not merely strangers,
 *    because the panel is a real app window and the sloppy guard ("is this one
 *    of ours") would let it through;
 *  - `panel:size` must refuse the overlay, and must refuse the panel once its
 *    window is destroyed — the point at which `webContents` identity is stale;
 *  - the either-window channels must still refuse a foreign sender, and must
 *    return the *refusal* value (`null`, `false`) rather than falling through;
 *  - a refusal must warn, since a silent drop is indistinguishable from a
 *    renderer that never sent;
 *  - and `unregisterIpc()` must remove exactly the set that was registered, or
 *    a macOS `activate` rebuild leaves a handler bound to the dead overlay.
 */
import { beforeEach, afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import type { ModePayload } from '../src/main/ipc';
import type { Overlay } from '../src/main/overlay-window';
import type { HoverPanel } from '../src/main/hover-panel';
import type { WalderStore } from '../src/main/store';

const host = vi.hoisted(() => ({
  /** Every `ipcMain.handle` registration, by channel. */
  handlers: new Map<string, (event: unknown, payload?: unknown) => unknown>(),
  /** Every channel `ipcMain.removeHandler` was called with, in order. */
  removed: [] as string[]
}));

vi.mock('electron-store', () => ({ default: class {} }));

vi.mock('electron', () => {
  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1440, height: 900 },
    workArea: { x: 0, y: 25, width: 1440, height: 875 }
  };
  return {
    ipcMain: {
      handle: (channel: string, fn: (event: unknown, payload?: unknown) => unknown): void => {
        host.handlers.set(channel, fn);
      },
      removeHandler: (channel: string): void => {
        host.removed.push(channel);
      }
    },
    // `store.ts` is a real (unmocked) import of `ipc-bridge.ts` and touches both
    // of these at module load; nothing here reads them back.
    app: {
      isPackaged: false,
      getAppPath: () => '/app',
      getPath: () => '/tmp/walder-test',
      getLoginItemSettings: () => ({ openAtLogin: false }),
      setLoginItemSettings: () => {}
    },
    screen: {
      getAllDisplays: () => [display],
      getPrimaryDisplay: () => display,
      getDisplayNearestPoint: () => display
    }
  };
});

const { registerIpc, unregisterIpc, MENU_CLOSE_LATE_RESYNC_MS } = await import('../src/main/ipc-bridge');
const { CH, PANEL_MAX_HEIGHT, PANEL_MIN_HEIGHT } = await import('../src/main/ipc');
const { loadSheet } = await import('../src/main/sheet');
const { DEFAULTS } = await import('../src/main/store');

const sheet = loadSheet();

/**
 * The three senders, as distinct object identities — which is exactly what the
 * guards compare. `OVERLAY` also carries `on`, because `registerIpc` subscribes
 * to `did-finish-load` on it.
 */
const OVERLAY = {
  name: 'overlay',
  on: (event: string, listener: () => void): void => {
    if (event === 'did-finish-load') loadListeners.push(listener);
    if (event === 'render-process-gone') goneListeners.push(listener);
  }
};
/** `render-process-gone` listeners the bridge registered. */
const goneListeners: Array<() => void> = [];
/** `did-finish-load` listeners the bridge registered, so a test can fire one. */
const loadListeners: Array<() => void> = [];
const PANEL = { name: 'panel' };
const FOREIGN = { name: 'foreign' };

/** Every channel the bridge is meant to own, i.e. `RENDERER_CHANNELS`. */
const EXPECTED_CHANNELS: readonly string[] = [
  CH.settingsGet,
  CH.hitSet,
  CH.dragStart,
  CH.dragMove,
  CH.dragEnd,
  CH.pet,
  CH.menuOpen,
  CH.hoverEnter,
  CH.hoverLeave,
  CH.panelSize,
  CH.overlayPainted
];

interface Spies {
  readonly setInteractive: Mock;
  readonly dragStart: Mock;
  readonly dragMove: Mock;
  readonly dragEnd: Mock;
  readonly send: Mock;
  readonly hoverEnter: Mock;
  readonly hoverLeave: Mock;
  readonly suppress: Mock;
  readonly setContentHeight: Mock;
  readonly openMenu: Mock;
  readonly resyncCursor: Mock;
  readonly onRendererLoad: Mock;
  readonly onHover: Mock;
  readonly onPet: Mock;
  readonly onLogin: Mock;
  readonly onLogout: Mock;
  readonly onRefreshNow: Mock;
  readonly notePainted: Mock;
}

let spies: Spies;
/** What the panel window claims about itself; flipped by the destroyed case. */
let panelDestroyed = false;
/** `null` models "the panel has not been built yet". */
let panelExists = true;
/** A Small overlay at rest: 88 x 100, somewhere on the laptop display. */
const SMALL_BOUNDS = { x: 1039, y: 500, width: 88, height: 100 } as const;
/** What `overlay.win.getBounds()` answers; a test moves it to model a resize. */
let overlayBounds: { x: number; y: number; width: number; height: number } = SMALL_BOUNDS;
let warnSpy: Mock;

function fakeStore(): WalderStore {
  const data: Record<string, unknown> = { ...DEFAULTS };
  return {
    get: (key: string) => data[key],
    set: (key: string, value: unknown) => {
      data[key] = value;
    },
    path: '/tmp/walder-test/walder.json'
  } as unknown as WalderStore;
}

function setup(): void {
  spies = {
    setInteractive: vi.fn(),
    dragStart: vi.fn(),
    dragMove: vi.fn(),
    dragEnd: vi.fn(),
    send: vi.fn(),
    hoverEnter: vi.fn(),
    hoverLeave: vi.fn(),
    suppress: vi.fn(),
    setContentHeight: vi.fn(),
    openMenu: vi.fn(),
    resyncCursor: vi.fn(),
    onRendererLoad: vi.fn(),
    onHover: vi.fn(),
    onPet: vi.fn(),
    onLogin: vi.fn(),
    onLogout: vi.fn(),
    onRefreshNow: vi.fn(() => true),
    notePainted: vi.fn()
  };

  const overlay = {
    win: { webContents: OVERLAY, getBounds: () => overlayBounds },
    setInteractive: spies.setInteractive,
    dragStart: spies.dragStart,
    dragMove: spies.dragMove,
    dragEnd: spies.dragEnd,
    send: spies.send,
    notePainted: spies.notePainted,
    resyncCursor: spies.resyncCursor,
    // Annotated rather than inferred: the `as unknown as Overlay` below would
    // happily hide a missing field, and `settings:get` returns this payload
    // verbatim — so a field added to `ModePayload` must break here.
    currentMode: (): ModePayload => ({
      scale: 2,
      box: 'stand',
      facing: 'left',
      hidden: false,
      still: false,
      shift: 0
    })
  } as unknown as Overlay;

  const panel = {
    win: { webContents: PANEL, isDestroyed: () => panelDestroyed },
    hoverEnter: spies.hoverEnter,
    hoverLeave: spies.hoverLeave,
    suppress: spies.suppress,
    setContentHeight: spies.setContentHeight
  } as unknown as HoverPanel;

  registerIpc({
    overlay,
    store: fakeStore(),
    sheet,
    getTray: () => ({ openMenu: spies.openMenu }),
    getPanel: () => (panelExists ? panel : null),
    getUsage: () => null,
    onPet: () => spies.onPet(),
    onRendererLoad: () => spies.onRendererLoad(),
    onHover: (inside) => spies.onHover(inside)
  });
}

/** Drive a handler the way `ipcMain` would, from a chosen sender. */
function invoke(channel: string, sender: object, payload?: unknown): unknown {
  const handler = host.handlers.get(channel);
  if (handler === undefined) throw new Error(`no handler registered for ${channel}`);
  return handler({ sender } as unknown as IpcMainInvokeEvent, payload);
}

/** Everything `warn` printed, one string per call. */
function warnings(): string[] {
  return warnSpy.mock.calls.map((call: unknown[]) => call.join(' '));
}

beforeEach(() => {
  host.handlers.clear();
  host.removed = [];
  loadListeners.length = 0;
  goneListeners.length = 0;
  panelDestroyed = false;
  panelExists = true;
  overlayBounds = SMALL_BOUNDS;
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {}) as unknown as Mock;
  setup();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the renderer loading', () => {
  it('pushes the state and then asks for the scene again, on every load', () => {
    // Scene events sent before the page loaded are lost — the first-run
    // "Hello" was, on 2026-09-19 — so the load is where they are replayed.
    expect(loadListeners).toHaveLength(1);
    loadListeners[0]?.();
    loadListeners[0]?.();
    expect(spies.onRendererLoad).toHaveBeenCalledTimes(2);
    // After the sheet/mode/palette, so the replayed bubble lands on a page
    // that already knows how to draw it.
    const order = spies.send.mock.invocationCallOrder[0] ?? Infinity;
    const load = spies.onRendererLoad.mock.invocationCallOrder[0] ?? 0;
    expect(load).toBeGreaterThan(order);
  });

  it('takes the card down and tells the behaviour the cursor left, on every load', () => {
    // A renderer that died under the cursor never sends its `hover:leave`
    // (audit M1/M6, 2026-11-13).
    loadListeners[0]?.();
    expect(spies.hoverLeave).toHaveBeenCalledTimes(1);
    expect(spies.onHover).toHaveBeenCalledWith(false);
  });

  it('takes the card down when the renderer dies, reload or not', () => {
    // After the last allowed reload no load follows, and the card stayed up
    // over a dog that was gone (Mac re-check, 2026-11-14).
    expect(goneListeners).toHaveLength(1);
    goneListeners[0]?.();
    expect(spies.hoverLeave).toHaveBeenCalledTimes(1);
    expect(spies.onHover).toHaveBeenCalledWith(false);
  });
});

describe('the registered table', () => {
  it('registers exactly the renderer -> main channel set, and nothing else', () => {
    expect([...host.handlers.keys()].sort()).toEqual([...EXPECTED_CHANNELS].sort());
  });

  it('registers only channels that exist in the CH table', () => {
    const known = new Set<string>(Object.values(CH));
    for (const channel of host.handlers.keys()) expect(known.has(channel)).toBe(true);
  });

  it('removes exactly the channels it registered when unregisterIpc runs', () => {
    unregisterIpc();
    expect([...host.removed].sort()).toEqual([...host.handlers.keys()].sort());
  });
});

/**
 * The overlay-only half. `FOREIGN` is the stranger; `PANEL` is the app's own
 * other window, which is the sender a too-loose guard would wave through.
 */
const OVERLAY_ONLY: readonly {
  channel: string;
  payload: unknown;
  dep: (s: Spies) => Mock;
}[] = [
  { channel: CH.hitSet, payload: { inside: true }, dep: (s) => s.setInteractive },
  { channel: CH.dragStart, payload: undefined, dep: (s) => s.dragStart },
  { channel: CH.dragMove, payload: { dxScreen: 4, dyScreen: 7 }, dep: (s) => s.dragMove },
  { channel: CH.dragEnd, payload: undefined, dep: (s) => s.dragEnd },
  { channel: CH.pet, payload: undefined, dep: (s) => s.onPet },
  { channel: CH.menuOpen, payload: undefined, dep: (s) => s.openMenu },
  {
    channel: CH.hoverEnter,
    payload: {
      spriteRectWindow: { x: 10, y: 20, width: 30, height: 40 },
      viewport: { width: SMALL_BOUNDS.width, height: SMALL_BOUNDS.height }
    },
    dep: (s) => s.hoverEnter
  },
  { channel: CH.hoverLeave, payload: undefined, dep: (s) => s.hoverLeave }
];

describe('overlay-only channels', () => {
  it.each(OVERLAY_ONLY)('acts on $channel when the overlay sends it', ({ channel, payload, dep }) => {
    invoke(channel, OVERLAY, payload);
    expect(dep(spies)).toHaveBeenCalled();
  });

  it.each(OVERLAY_ONLY)('ignores $channel from a foreign sender', ({ channel, payload, dep }) => {
    invoke(channel, FOREIGN, payload);
    expect(dep(spies)).not.toHaveBeenCalled();
  });

  it.each(OVERLAY_ONLY)(
    'ignores $channel from the hover panel, which is not the overlay',
    ({ channel, payload, dep }) => {
      invoke(channel, PANEL, payload);
      expect(dep(spies)).not.toHaveBeenCalled();
    }
  );
});

/**
 * Windows QA, rows 4.10 / 9.18: the dog's right-click used to call the raw
 * `Tray.popUpContextMenu()`, which shows the menu as last built — last poll's
 * Accounts lines, a frozen "(wait 60s)". It now goes through the handle's
 * `openMenu`, the one opener that rebuilds first (pinned in `tray.test.ts`),
 * so the dog and the bone open the same, current menu (row 3.1). The bridge's
 * dependency is typed `Pick<TrayHandle, 'openMenu'>`, so the raw call is not
 * even reachable from here.
 */
describe('menu:open', () => {
  it('opens the menu through openMenu, once per right-click', () => {
    invoke(CH.menuOpen, OVERLAY);
    invoke(CH.menuOpen, OVERLAY);
    expect(spies.openMenu).toHaveBeenCalledTimes(2);
  });

  /*
   * Re-check (a), 2026-11-18: the card sits above the native menu and the
   * renderer re-sends `hover:enter` on every blink, so it came back over the
   * open menu. It is suppressed before the menu opens and released when it
   * closes.
   */
  it('suppresses the card before opening the menu, and releases it on close', () => {
    invoke(CH.menuOpen, OVERLAY);
    expect(spies.suppress).toHaveBeenCalledWith(true);
    const suppressed = spies.suppress.mock.invocationCallOrder[0] ?? Infinity;
    const opened = spies.openMenu.mock.invocationCallOrder[0] ?? 0;
    expect(suppressed).toBeLessThan(opened);
    expect(spies.suppress).not.toHaveBeenCalledWith(false);

    const onClose = spies.openMenu.mock.calls[0]?.[0] as () => void;
    onClose();
    expect(spies.suppress).toHaveBeenLastCalledWith(false);
  });

  /*
   * QA row 3.17 (Windows, 2026-11-19): about 30 ms after `menu:open` the
   * renderer reported a leave the cursor never made (a `mouseleave` from the
   * menu window opening under it, by inference, not traced). Its `hover:leave`
   * drops the hover the suppression was holding, so the release replays
   * nothing, and with the pointer still nothing else re-derives hover: the
   * card never came back (3 of 5 runs). Main re-reads the cursor at the close
   * and sends it — after the release, so the enter that follows is shown.
   */
  it('re-reads the cursor for the renderer when the menu closes, after the release', () => {
    invoke(CH.menuOpen, OVERLAY);
    // The stray leave of the failing runs, about 30 ms after `menu:open`.
    invoke(CH.hoverLeave, OVERLAY);
    expect(spies.resyncCursor).not.toHaveBeenCalled();

    const onClose = spies.openMenu.mock.calls[0]?.[0] as () => void;
    onClose();
    expect(spies.resyncCursor).toHaveBeenCalledTimes(1);
    const released = spies.suppress.mock.invocationCallOrder.at(-1) ?? Infinity;
    const resynced = spies.resyncCursor.mock.invocationCallOrder[0] ?? 0;
    expect(spies.suppress).toHaveBeenLastCalledWith(false);
    expect(released).toBeLessThan(resynced);
  });

  it('re-reads it once more a moment later, past the stray leave the Mac sends at the close', () => {
    vi.useFakeTimers();
    try {
      invoke(CH.menuOpen, OVERLAY);
      (spies.openMenu.mock.calls[0]![0] as () => void)();
      expect(spies.resyncCursor).toHaveBeenCalledTimes(1);
      // The leave lands after the first reading: the renderer now thinks the
      // pointer is outside. The second reading is what puts it right.
      invoke(CH.hoverLeave, OVERLAY);
      vi.advanceTimersByTime(MENU_CLOSE_LATE_RESYNC_MS - 1);
      expect(spies.resyncCursor).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      expect(spies.resyncCursor).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-reads the cursor on an older menu's close too, where the enter is held", () => {
    invoke(CH.menuOpen, OVERLAY);
    invoke(CH.menuOpen, OVERLAY);
    (spies.openMenu.mock.calls[0]![0] as () => void)();
    expect(spies.suppress).not.toHaveBeenCalledWith(false);
    expect(spies.resyncCursor).toHaveBeenCalledTimes(1);
  });

  it('lifts the suppression on a pet or a drag, in case the close never came', () => {
    invoke(CH.menuOpen, OVERLAY);
    invoke(CH.pet, OVERLAY);
    expect(spies.suppress).toHaveBeenLastCalledWith(false);
    invoke(CH.menuOpen, OVERLAY);
    invoke(CH.dragStart, OVERLAY);
    expect(spies.suppress).toHaveBeenLastCalledWith(false);
  });

  it('does not let an older menu\'s close lift a newer menu\'s suppression', () => {
    invoke(CH.menuOpen, OVERLAY);
    invoke(CH.menuOpen, OVERLAY);
    const firstClose = spies.openMenu.mock.calls[0]?.[0] as () => void;
    const secondClose = spies.openMenu.mock.calls[1]?.[0] as () => void;

    firstClose();
    expect(spies.suppress).not.toHaveBeenCalledWith(false);
    secondClose();
    expect(spies.suppress).toHaveBeenLastCalledWith(false);
  });
});

/**
 * 0.2.8 QA, row 5.9h. The renderer sends the ink rect in *window* coordinates
 * and the viewport it measured in; the bridge adds the position from the
 * overlay's bounds as they are when the message lands, because the renderer's
 * own `window.screenX` lagged a bark's resize and the card jumped by the whole
 * widening (+39 pt at Small) for up to 100 ms.
 */
describe('hover:enter conversion', () => {
  /** The dog's ink inside a Small window: centred, 72 wide. */
  const INK_SMALL = { x: 8, y: 20, width: 72, height: 60 };
  /** The same dog after a bark widened the window symmetrically to 166. */
  const BARK_BOUNDS = { x: 1000, y: 500, width: 166, height: 100 };
  const INK_BARK = { x: 47, y: 20, width: 72, height: 60 };
  const viewportOf = (b: { width: number; height: number }): object => ({
    width: b.width,
    height: b.height
  });

  it('hands the panel the window rect plus the current bounds, in screen coordinates', () => {
    invoke(CH.hoverEnter, OVERLAY, {
      spriteRectWindow: INK_SMALL,
      viewport: viewportOf(SMALL_BOUNDS)
    });
    expect(spies.hoverEnter).toHaveBeenCalledWith({ x: 1047, y: 520, width: 72, height: 60 });
  });

  it('keeps the card where the dog is across a bark, reading the bounds at receive time', () => {
    invoke(CH.hoverEnter, OVERLAY, {
      spriteRectWindow: INK_SMALL,
      viewport: viewportOf(SMALL_BOUNDS)
    });
    overlayBounds = BARK_BOUNDS;
    invoke(CH.hoverEnter, OVERLAY, {
      spriteRectWindow: INK_BARK,
      viewport: viewportOf(BARK_BOUNDS)
    });
    expect(spies.hoverEnter.mock.calls).toEqual([
      [{ x: 1047, y: 520, width: 72, height: 60 }],
      [{ x: 1047, y: 520, width: 72, height: 60 }]
    ]);
  });

  it('drops a rect measured before a resize that landed first, without a warning', () => {
    // Sent from the 88-wide layout; main widened the window before receiving.
    // Converting it against the new bounds would be the jump from the other
    // side (39 pt left), so it is dropped and the renderer's re-send places it.
    overlayBounds = BARK_BOUNDS;
    invoke(CH.hoverEnter, OVERLAY, {
      spriteRectWindow: INK_SMALL,
      viewport: viewportOf(SMALL_BOUNDS)
    });
    expect(spies.hoverEnter).not.toHaveBeenCalled();
    // Expected traffic, not a fault: a warn here would fire on every bark.
    expect(warnings()).toEqual([]);
  });

  it('forwards both hover edges to the behaviour, an unmeasurable enter included', () => {
    // Hide-when-idle must not hide a dog under a resting cursor (audit M6,
    // 2026-11-13), and that is true whether or not the rect could be placed.
    overlayBounds = BARK_BOUNDS;
    invoke(CH.hoverEnter, OVERLAY, {
      spriteRectWindow: INK_SMALL,
      viewport: viewportOf(SMALL_BOUNDS)
    });
    invoke(CH.hoverLeave, OVERLAY);
    expect(spies.onHover.mock.calls).toEqual([[true], [false]]);
  });

  it('never forwards a hover edge from a foreign sender', () => {
    invoke(CH.hoverLeave, PANEL);
    expect(spies.onHover).not.toHaveBeenCalled();
  });
});

/**
 * The preload sends `overlay:painted` from `getSettings`, and the panel shares
 * the preload — so the panel's copy is expected, and dropped without a word.
 */
describe('overlay:painted', () => {
  it("settles the overlay's first paint when the overlay sends it", () => {
    invoke(CH.overlayPainted, OVERLAY);
    expect(spies.notePainted).toHaveBeenCalledTimes(1);
  });

  it("drops the panel's copy quietly", () => {
    invoke(CH.overlayPainted, PANEL);
    expect(spies.notePainted).not.toHaveBeenCalled();
    expect(warnings()).toEqual([]);
  });

  it('ignores a foreign sender, with a warning', () => {
    invoke(CH.overlayPainted, FOREIGN);
    expect(spies.notePainted).not.toHaveBeenCalled();
    expect(warnings()).toHaveLength(1);
  });
});

describe('panel:size', () => {
  it('resizes the panel when the panel reports a height in range', () => {
    invoke(CH.panelSize, PANEL, { height: 300 });
    expect(spies.setContentHeight).toHaveBeenCalledWith(300);
  });

  it('ignores a panel:size from the overlay', () => {
    invoke(CH.panelSize, OVERLAY, { height: 300 });
    expect(spies.setContentHeight).not.toHaveBeenCalled();
  });

  it('ignores a panel:size from a foreign sender', () => {
    invoke(CH.panelSize, FOREIGN, { height: 300 });
    expect(spies.setContentHeight).not.toHaveBeenCalled();
  });

  it('ignores a panel:size once the panel window is destroyed', () => {
    panelDestroyed = true;
    invoke(CH.panelSize, PANEL, { height: 300 });
    expect(spies.setContentHeight).not.toHaveBeenCalled();
  });

  it('ignores a panel:size before the panel exists at all', () => {
    panelExists = false;
    invoke(CH.panelSize, PANEL, { height: 300 });
    expect(spies.setContentHeight).not.toHaveBeenCalled();
  });
});

describe('either-window channels', () => {
  it('answers settings:get for the overlay and for the panel', () => {
    expect(invoke(CH.settingsGet, OVERLAY)).toMatchObject({ sheet, forceInteractive: false });
    expect(invoke(CH.settingsGet, PANEL)).toMatchObject({ cardSize: DEFAULTS.cardSize });
  });

  it('returns null from settings:get for a foreign sender', () => {
    expect(invoke(CH.settingsGet, FOREIGN)).toBeNull();
  });

  it('has no login, logout or refresh channel: no renderer used them (audit H4)', () => {
    for (const channel of ['walder:refresh:now', 'walder:auth:login', 'walder:auth:logout']) {
      expect(Object.values(CH)).not.toContain(channel);
    }
  });
});

describe('malformed payloads from an accepted sender', () => {
  const BAD: readonly {
    name: string;
    channel: string;
    sender: object;
    payload: unknown;
    dep: (s: Spies) => Mock;
  }[] = [
    {
      name: 'hit:set with a non-boolean inside',
      channel: CH.hitSet,
      sender: OVERLAY,
      payload: { inside: 'yes' },
      dep: (s) => s.setInteractive
    },
    {
      name: 'hit:set with no payload at all',
      channel: CH.hitSet,
      sender: OVERLAY,
      payload: undefined,
      dep: (s) => s.setInteractive
    },
    {
      name: 'drag:move missing dyScreen',
      channel: CH.dragMove,
      sender: OVERLAY,
      payload: { dxScreen: 4 },
      dep: (s) => s.dragMove
    },
    {
      name: 'drag:move with a NaN delta',
      channel: CH.dragMove,
      sender: OVERLAY,
      payload: { dxScreen: Number.NaN, dyScreen: 0 },
      dep: (s) => s.dragMove
    },
    {
      name: 'hover:enter with a zero-width rect',
      channel: CH.hoverEnter,
      sender: OVERLAY,
      payload: {
        spriteRectWindow: { x: 0, y: 0, width: 0, height: 40 },
        viewport: { width: SMALL_BOUNDS.width, height: SMALL_BOUNDS.height }
      },
      dep: (s) => s.hoverEnter
    },
    {
      name: 'panel:size one pixel over the maximum',
      channel: CH.panelSize,
      sender: PANEL,
      payload: { height: PANEL_MAX_HEIGHT + 1 },
      dep: (s) => s.setContentHeight
    },
    {
      name: 'panel:size one pixel under the minimum',
      channel: CH.panelSize,
      sender: PANEL,
      payload: { height: PANEL_MIN_HEIGHT - 1 },
      dep: (s) => s.setContentHeight
    }
  ];

  it.each(BAD)('drops $name without throwing', ({ channel, sender, payload, dep }) => {
    expect(() => invoke(channel, sender, payload)).not.toThrow();
    expect(dep(spies)).not.toHaveBeenCalled();
  });
});

describe('the record a refusal leaves', () => {
  it.each(EXPECTED_CHANNELS)('warns about an unexpected sender on %s', (channel) => {
    invoke(channel, FOREIGN, undefined);
    expect(warnings().some((line) => line.includes('unexpected sender'))).toBe(true);
  });

  it('names the channel in the warning, so a log line identifies the caller', () => {
    invoke(CH.pet, FOREIGN, undefined);
    expect(warnings().join('\n')).toContain(CH.pet);
  });

  it('says nothing when the rightful sender speaks', () => {
    invoke(CH.hitSet, OVERLAY, { inside: true });
    invoke(CH.panelSize, PANEL, { height: 300 });
    expect(warnings()).toEqual([]);
  });
});
