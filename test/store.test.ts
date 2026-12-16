/**
 * Position memory and the login item.
 *
 * These are the two places the main process reads the outside world — `screen`
 * and the OS login-item API — and both have failure modes the owner would feel
 * and could not diagnose: a remembered position that lands the dog on a monitor
 * that is no longer there, or on the external display of a docked laptop rather
 * than the one in front of them; and a login-item write that macOS refuses from
 * an unsigned dev build while the menu cheerfully shows a tick.
 *
 * `electron` is mocked, so this runs under vitest's node environment with no app
 * and no window. `electron-store` is mocked too — `createStore` needs a real
 * userData directory and is not what is being tested; the functions here take a
 * store-shaped object.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WalderSettings, WalderStore } from '../src/main/store';

const os = vi.hoisted(() => ({
  displays: [] as { id: number; bounds: unknown; workArea: unknown }[],
  primaryIndex: 0,
  nearestIndex: 0,
  isPackaged: false,
  openAtLogin: false,
  /** macOS's SMAppService status; `undefined` is Windows, which reports none. */
  status: undefined as string | undefined,
  writes: [] as boolean[],
  /** Every options object passed to get/setLoginItemSettings, to pin `type`. */
  loginOptions: [] as unknown[]
}));

vi.mock('electron-store', () => ({ default: class {} }));

const log = vi.hoisted(() => ({ vlog: [] as unknown[][] }));
vi.mock('../src/main/log', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/log')>()),
  vlog: (...args: unknown[]) => log.vlog.push(args)
}));

vi.mock('electron', () => ({
  app: {
    get isPackaged(): boolean {
      return os.isPackaged;
    },
    getLoginItemSettings: (options?: unknown) => {
      os.loginOptions.push(options);
      return { openAtLogin: os.openAtLogin, status: os.status };
    },
    setLoginItemSettings: (options: { openAtLogin: boolean }) => {
      os.loginOptions.push(options);
      os.writes.push(options.openAtLogin);
    },
    getPath: () => '/tmp/walder-test'
  },
  screen: {
    getAllDisplays: () => os.displays,
    getPrimaryDisplay: () => os.displays[os.primaryIndex],
    getDisplayNearestPoint: () => os.displays[os.nearestIndex]
  }
}));

const {
  EDGE_MARGIN,
  SETTINGS_SCHEMA,
  applyLaunchAtLogin,
  clampInsideDisplays,
  defaultPosition,
  displayKey,
  launchAtLoginState,
  readCardSize,
  readCodexCreditPrice,
  readHiddenBuckets,
  readHiddenServices,
  servicesFullyHidden,
  DEFAULT_CODEX_CREDIT_PRICE,
  readHideShortcut,
  readPrimaryService,
  readResetStyle,
  readSize,
  resolveStartPosition,
  savePosition,
  syncLaunchAtLoginFromOS
} = await import('../src/main/store');
const { DEFAULTS } = await import('../src/main/store');
const { KNOWN_ROWS } = await import('../src/core/buckets');
const { DEFAULT_CARD_SIZE, DEFAULT_RESET_STYLE, RESET_STYLES } = await import(
  '../src/core/card-layout'
);
const { restoreSnapshot } = await import('../src/core/usage');
const { defaultHideShortcut } = await import('../src/core/shortcuts');
const { MAX_DISCOVERED } = await import('../src/providers/endpoint-discovery');

/** A display as `screen` reports one: an id, full bounds, and a smaller work area. */
function display(
  id: number,
  x: number,
  y: number,
  width: number,
  height: number,
  menuBar = 25
): { id: number; bounds: unknown; workArea: unknown } {
  return {
    id,
    bounds: { x, y, width, height },
    workArea: { x, y: y + menuBar, width, height: height - menuBar }
  };
}

const LAPTOP = display(1, 0, 0, 1440, 900);
const EXTERNAL = display(2, 1440, 0, 1920, 1080, 0);

/** A store-shaped object. Only `get`/`set`/`path` are ever touched. */
function fakeStore(overrides: Partial<WalderSettings> = {}): WalderStore {
  const data: Record<string, unknown> = { ...DEFAULTS, ...overrides };
  return {
    get: (key: string) => data[key],
    set: (key: string, value: unknown) => {
      data[key] = value;
    },
    path: '/tmp/walder-test/walder.json'
  } as unknown as WalderStore;
}

/** Read a key back off a fake store without fighting electron-store's types. */
function read(store: WalderStore, key: string): unknown {
  return (store as unknown as { get: (k: string) => unknown }).get(key);
}

const WIN = { width: 192, height: 192 };

beforeEach(() => {
  os.displays = [LAPTOP, EXTERNAL];
  os.primaryIndex = 0;
  os.nearestIndex = 0;
  os.isPackaged = false;
  os.openAtLogin = false;
  os.status = undefined;
  os.writes = [];
  os.loginOptions = [];
});

describe('displayKey', () => {
  it('combines the id with the display size', () => {
    expect(displayKey(LAPTOP as never)).toBe('1:1440x900');
    expect(displayKey(EXTERNAL as never)).toBe('2:1920x1080');
  });

  it('changes when the resolution changes, even for the same monitor', () => {
    // Deliberate: the same panel at a different resolution is a different
    // canvas, and a corner remembered at 1440x900 is the wrong corner at
    // 1280x800 — possibly off-screen.
    const rescaled = display(1, 0, 0, 1280, 800);
    expect(displayKey(rescaled as never)).not.toBe(displayKey(LAPTOP as never));
    expect(displayKey(rescaled as never)).toBe('1:1280x800');
  });

  it('uses full bounds, not the work area, so a menu bar cannot change it', () => {
    const noMenuBar = display(1, 0, 0, 1440, 900, 0);
    expect(displayKey(noMenuBar as never)).toBe(displayKey(LAPTOP as never));
  });
});

describe('resolveStartPosition', () => {
  it('prefers the primary display when several have a saved position', () => {
    // A docked laptop enumerates the external monitor too; the dog belongs on
    // the screen the owner is looking at.
    const store = fakeStore({
      positions: {
        '1:1440x900': { x: 100, y: 200 },
        '2:1920x1080': { x: 2000, y: 300 }
      }
    });
    expect(resolveStartPosition(store, WIN.width, WIN.height)).toEqual({ x: 100, y: 200 });

    // Make the external display primary and the answer follows it.
    os.primaryIndex = 1;
    expect(resolveStartPosition(store, WIN.width, WIN.height)).toEqual({ x: 2000, y: 300 });
  });

  it('falls back to another attached display when the primary has none saved', () => {
    const store = fakeStore({ positions: { '2:1920x1080': { x: 2000, y: 300 } } });
    expect(resolveStartPosition(store, WIN.width, WIN.height)).toEqual({ x: 2000, y: 300 });
  });

  it('falls back to the primary corner when the saved display is gone', () => {
    // The monitor the dog was on has been unplugged.
    os.displays = [LAPTOP];
    const store = fakeStore({ positions: { '2:1920x1080': { x: 2000, y: 300 } } });
    expect(resolveStartPosition(store, WIN.width, WIN.height)).toEqual(
      defaultPosition(WIN.width, WIN.height)
    );
  });

  it('falls back when the display is attached but its resolution changed', () => {
    const store = fakeStore({ positions: { '1:1280x800': { x: 100, y: 200 } } });
    os.displays = [LAPTOP];
    expect(resolveStartPosition(store, WIN.width, WIN.height)).toEqual(
      defaultPosition(WIN.width, WIN.height)
    );
  });

  it('finds the spot when the same display comes back with a new id (Windows, after a restart)', () => {
    // Windows QA 2026-12-15: one laptop panel, five ids in the saved file.
    os.displays = [LAPTOP];
    const store = fakeStore({
      positions: { '7:1440x900': { x: 300, y: 400 }, '9:1440x900': { x: 100, y: 200 } }
    });
    // The newest key of the same size wins.
    expect(resolveStartPosition(store, WIN.width, WIN.height)).toEqual({ x: 100, y: 200 });
  });

  it('takes the spot saved last, even under a key that was already in the file', () => {
    // A save under an old id must count as the newest, or the fallback after
    // the next id change would pick a stale spot saved under a later key.
    os.displays = [LAPTOP];
    const store = fakeStore({
      positions: { '1:1440x900': { x: 300, y: 400 }, '7:1440x900': { x: 100, y: 200 } }
    });
    savePosition(store, { x: 500, y: 300, width: WIN.width, height: WIN.height });
    os.displays = [display(9, 0, 0, 1440, 900)];
    expect(resolveStartPosition(store, WIN.width, WIN.height)).toEqual({ x: 500, y: 300 });
  });

  it('does not take a same-size spot that lies on another display', () => {
    // Two monitors of one size side by side: a stale key from the right one
    // must not move him onto the left one.
    const left = display(1, 0, 0, 1920, 1080, 0);
    const right = display(2, 1920, 0, 1920, 1080, 0);
    os.displays = [left];
    const store = fakeStore({ positions: { '5:1920x1080': { x: 2500, y: 300 } } });
    expect(resolveStartPosition(store, WIN.width, WIN.height)).toEqual(
      defaultPosition(WIN.width, WIN.height)
    );
    os.displays = [left, right];
    expect(resolveStartPosition(store, WIN.width, WIN.height)).toEqual({ x: 2500, y: 300 });
  });

  it('still prefers the exact key over a same-size one', () => {
    os.displays = [LAPTOP];
    const store = fakeStore({
      positions: { '1:1440x900': { x: 50, y: 60 }, '9:1440x900': { x: 100, y: 200 } }
    });
    expect(resolveStartPosition(store, WIN.width, WIN.height)).toEqual({ x: 50, y: 60 });
  });

  it('falls back on a first run with nothing saved at all', () => {
    expect(resolveStartPosition(fakeStore(), WIN.width, WIN.height)).toEqual(
      defaultPosition(WIN.width, WIN.height)
    );
  });

  it('ignores a hand-edited non-finite saved position', () => {
    const store = fakeStore({
      positions: { '1:1440x900': { x: Number.NaN, y: 10 } }
    });
    expect(resolveStartPosition(store, WIN.width, WIN.height)).toEqual(
      defaultPosition(WIN.width, WIN.height)
    );
  });

  it('clamps a saved position that predates a work-area change', () => {
    os.displays = [LAPTOP];
    const store = fakeStore({ positions: { '1:1440x900': { x: -5000, y: -5000 } } });
    const at = resolveStartPosition(store, WIN.width, WIN.height);
    expect(at).toEqual({ x: 0, y: 25 });
  });

  it('applies the ink inset to a saved position when one is given', () => {
    os.displays = [LAPTOP];
    // 30 px of a 192 px window on screen at the left edge. Reversed on
    // 2026-11-16 (the owner: he is never outside the screen): with no inset
    // this used to be kept as saved, 24 px on screen being enough. Now the
    // whole rect has to be inside…
    const store = fakeStore({ positions: { '1:1440x900': { x: -162, y: 300 } } });
    const inset = { left: 24, right: 24, top: 72, bottom: 0 };
    expect(resolveStartPosition(store, WIN.width, WIN.height)).toEqual({ x: 0, y: 300 });
    // …and with one, the ink: the 24 px of transparent padding may hang off.
    expect(resolveStartPosition(store, WIN.width, WIN.height, inset)).toEqual({
      x: -24,
      y: 300
    });
  });

  /*
   * The owner's rule of 2026-11-16 at launch: a saved position is restored
   * only as far as all of him is inside the screen — which a file written by
   * 0.2.8 or earlier need not be, since a drag could then leave him half off
   * an edge — and "inside" is the union of the work areas, so a dog left
   * across a seam comes back across it.
   */
  it('restores a dog saved across the seam between two displays where he was', () => {
    // 60 px on the laptop, 132 on the external display, both tall enough.
    const store = fakeStore({ positions: { '1:1440x900': { x: 1380, y: 400 } } });
    expect(resolveStartPosition(store, WIN.width, WIN.height)).toEqual({ x: 1380, y: 400 });
  });

  it('moves a saved point that hangs below the shorter display the shortest way inside', () => {
    // Saved at (1300, 950): below the laptop's work area (bottom 900) and
    // below the external one's (1080) as well. Right by 140 and up by 62
    // lands him on the external display's floor, wholly on it; staying
    // across the seam would cost 242 up.
    const store = fakeStore({ positions: { '1:1440x900': { x: 1300, y: 950 } } });
    expect(resolveStartPosition(store, WIN.width, WIN.height)).toEqual({ x: 1440, y: 888 });
  });

  it('asks a function inset where he lands, not only where he was saved', () => {
    // The overlay's inset depends on the scale factor of the display he ends
    // up on, so it is asked for at the saved rect and again at the clamped one.
    const store = fakeStore({ positions: { '1:1440x900': { x: 4000, y: 500 } } });
    const asked: { x: number; y: number }[] = [];
    const at = resolveStartPosition(store, WIN.width, WIN.height, (rect) => {
      asked.push({ x: rect.x, y: rect.y });
      expect({ width: rect.width, height: rect.height }).toEqual(WIN);
      return { left: 24, right: 24, top: 72, bottom: 0 };
    });
    // Ink flush with the external display's right edge, padding beyond it.
    expect(at).toEqual({ x: 1440 + 1920 - 192 + 24, y: 500 });
    expect(asked).toEqual([
      { x: 4000, y: 500 },
      { x: at.x, y: 500 }
    ]);
  });

  it('leaves the home corner alone: it is inside by construction', () => {
    const inset = { left: 24, right: 24, top: 72, bottom: 0 };
    for (const primaryIndex of [0, 1]) {
      os.primaryIndex = primaryIndex;
      const home = defaultPosition(WIN.width, WIN.height);
      expect(resolveStartPosition(fakeStore(), WIN.width, WIN.height)).toEqual(home);
      expect(resolveStartPosition(fakeStore(), WIN.width, WIN.height, inset)).toEqual(home);
      expect(resolveStartPosition(fakeStore(), WIN.width, WIN.height, () => inset)).toEqual(home);
    }
  });

  it('clamps the home corner as well, on a primary work area the window does not fit', () => {
    // 2026-11-17 (review): nothing failed when the default spot skipped the
    // clamp. `defaultPosition` fits the *window* into the work area, which on
    // a display smaller than the window pins the window's top-left and says
    // nothing about the dog inside it.
    const inset = { left: 24, right: 24, top: 72, bottom: 0 };
    const ink = { width: WIN.width - 48, height: WIN.height - 72 };
    expect(ink).toEqual({ width: 144, height: 120 });

    // Too small for the 192 px window, large enough for his ink: unclamped he
    // would start 18 px over the right edge and 42 px over the bottom one.
    os.displays = [display(5, 0, 0, 150, 150, 0)];
    expect(defaultPosition(WIN.width, WIN.height)).toEqual({ x: 0, y: 0 });
    const fits = { x: 150 - WIN.width + inset.right, y: 150 - WIN.height };
    expect(fits).toEqual({ x: -18, y: -42 });
    expect(resolveStartPosition(fakeStore(), WIN.width, WIN.height, inset)).toEqual(fits);
    expect(resolveStartPosition(fakeStore(), WIN.width, WIN.height, () => inset)).toEqual(fits);

    // Too small for his ink both ways: the rule cannot be kept, and the
    // fallback is the one a saved position gets — the top-left of his ink on
    // the work area's, so his head and front are what shows.
    os.displays = [display(6, 300, 200, 100, 100, 0)];
    const pinned = { x: 300 - inset.left, y: 200 - inset.top };
    expect(resolveStartPosition(fakeStore(), WIN.width, WIN.height, inset)).toEqual(pinned);
    expect(resolveStartPosition(fakeStore(), WIN.width, WIN.height, () => inset)).toEqual(pinned);
    // A display gone from the file's point of view (another key) lands there too.
    const elsewhere = fakeStore({ positions: { '2:1920x1080': { x: 2000, y: 300 } } });
    expect(resolveStartPosition(elsewhere, WIN.width, WIN.height, inset)).toEqual(pinned);
  });

  it('does not write the corrected start back', () => {
    // As before the rule: the first drop, size or box change saves it.
    os.displays = [LAPTOP];
    const store = fakeStore({ positions: { '1:1440x900': { x: -162, y: 300 } } });
    resolveStartPosition(store, WIN.width, WIN.height);
    expect(read(store, 'positions')).toEqual({ '1:1440x900': { x: -162, y: 300 } });
  });
});

describe('defaultPosition', () => {
  it('is the bottom-right of the primary work area, inset by the margin', () => {
    expect(defaultPosition(WIN.width, WIN.height)).toEqual({
      x: 1440 - 192 - EDGE_MARGIN,
      y: 25 + 875 - 192 - EDGE_MARGIN
    });
  });

  it('follows the primary display, not the first one enumerated', () => {
    os.primaryIndex = 1;
    expect(defaultPosition(WIN.width, WIN.height)).toEqual({
      x: 1440 + 1920 - 192 - EDGE_MARGIN,
      y: 1080 - 192 - EDGE_MARGIN
    });
  });
});

describe('savePosition', () => {
  it('files the position under the display the window centre is on', () => {
    const store = fakeStore();
    os.nearestIndex = 1;
    savePosition(store, { x: 2000, y: 300, width: 192, height: 192 });
    expect(read(store, 'positions')).toEqual({ '2:1920x1080': { x: 2000, y: 300 } });
  });

  it('rounds, and keeps positions for displays that are not attached', () => {
    const store = fakeStore({ positions: { '2:1920x1080': { x: 2000, y: 300 } } });
    savePosition(store, { x: 100.6, y: 200.4, width: 192, height: 192 });
    expect(read(store, 'positions')).toEqual({
      '1:1440x900': { x: 101, y: 200 },
      '2:1920x1080': { x: 2000, y: 300 }
    });
  });
});

/*
 * Was `clampToDisplays`, the lenient wrapper a drag and a display change used
 * (24 px of him reachable was enough). It went with the owner's rule of
 * 2026-11-16; `clampInsideDisplays`, which only a size or box change used, is
 * the one wrapper left and everything goes through it.
 */
describe('clampInsideDisplays', () => {
  it('reads the live work areas', () => {
    os.displays = [LAPTOP];
    expect(clampInsideDisplays({ x: -5000, y: -5000, width: 192, height: 192 })).toEqual({
      x: 0,
      y: 25
    });
    // Live: the same rect once the second display is there to stand on.
    const rect = { x: 2000, y: 300, width: 192, height: 192 };
    expect(clampInsideDisplays(rect)).toEqual({ x: 1248, y: 300 });
    os.displays = [LAPTOP, EXTERNAL];
    expect(clampInsideDisplays(rect)).toEqual({ x: 2000, y: 300 });
  });

  it('passes the inset through', () => {
    os.displays = [LAPTOP];
    const rect = { x: -162, y: 300, width: 192, height: 192 };
    // Reversed on 2026-11-16: with no inset this position was kept, 30 px of
    // the window being on screen. The whole rect has to be inside now.
    expect(clampInsideDisplays(rect)).toEqual({ x: 0, y: 300 });
    expect(clampInsideDisplays(rect, { left: 24, right: 24, top: 72, bottom: 0 })).toEqual({
      x: -24,
      y: 300
    });
  });

  it('takes an inset that depends on where he lands', () => {
    os.displays = [LAPTOP, EXTERNAL];
    // Larger ink (no padding) on the external display, as at a scale factor
    // where he is drawn larger than his nominal box.
    const insetAt = (at: { x: number; width: number }): { left: number; right: number } =>
      at.x + at.width / 2 >= 1440 ? { left: 0, right: 0 } : { left: 24, right: 24 };
    const rect = { x: 3300, y: 300, width: 192, height: 192 };
    expect(clampInsideDisplays(rect, insetAt)).toEqual({ x: 1440 + 1920 - 192, y: 300 });
    expect(clampInsideDisplays({ ...rect, x: -100 }, insetAt)).toEqual({ x: -24, y: 300 });
  });

  it('leaves the rect alone, and asks for no inset, when no display is reported', () => {
    os.displays = [];
    const rect = { x: -5000, y: 7000, width: 192, height: 192 };
    expect(clampInsideDisplays(rect)).toEqual({ x: -5000, y: 7000 });
    let asked = 0;
    expect(
      clampInsideDisplays(rect, () => {
        asked++;
        return {};
      })
    ).toEqual({ x: -5000, y: 7000 });
    expect(asked).toBe(0);
  });

  it('lets him stand across a seam, and not over space on no display', () => {
    os.displays = [LAPTOP, EXTERNAL];
    expect(clampInsideDisplays({ x: 1380, y: 400, width: 192, height: 192 })).toEqual({
      x: 1380,
      y: 400
    });
    // The 25 px above the laptop's work area (its menu bar) is on no work
    // area: across the seam at y 0 the laptop's part of him would be over it.
    expect(clampInsideDisplays({ x: 1380, y: 0, width: 192, height: 192 })).toEqual({
      x: 1380,
      y: 25
    });
  });
});

describe('launch at login', () => {
  it('is not editable, and reads the store, in an unpackaged build', () => {
    // `npm run dev`: there is no login item to reflect, and the menu shows the
    // item disabled rather than offering a tick that cannot take effect.
    os.isPackaged = false;
    os.openAtLogin = true;
    expect(launchAtLoginState(fakeStore({ launchAtLogin: false }))).toEqual({
      on: false,
      editable: false
    });
    expect(launchAtLoginState(fakeStore({ launchAtLogin: true }))).toEqual({
      on: true,
      editable: false
    });
  });

  it('reflects the OS, not the store, when packaged', () => {
    // The user can remove the login item in System Settings; a checkbox reading
    // the store would then be a lie.
    os.isPackaged = true;
    os.openAtLogin = false;
    expect(launchAtLoginState(fakeStore({ launchAtLogin: true }))).toEqual({
      on: false,
      editable: true
    });
    os.openAtLogin = true;
    expect(launchAtLoginState(fakeStore({ launchAtLogin: false }))).toEqual({
      on: true,
      editable: true
    });
  });

  it('writes nothing at all from an unpackaged build', () => {
    // macOS refuses the write from an unsigned dev build and Electron logs it as
    // a native ERROR line, which would appear on every dev run.
    os.isPackaged = false;
    applyLaunchAtLogin(true);
    applyLaunchAtLogin(false);
    expect(os.writes).toEqual([]);
  });

  it('writes only when the OS disagrees, when packaged', () => {
    os.isPackaged = true;
    os.openAtLogin = false;

    applyLaunchAtLogin(false);
    expect(os.writes).toEqual([]); // already off: no write, no error line

    applyLaunchAtLogin(true);
    expect(os.writes).toEqual([true]);
  });

  it('a tick on an item that is already on writes nothing (no second "Login Item Added")', () => {
    os.isPackaged = true;
    os.openAtLogin = true;
    os.status = 'enabled';
    applyLaunchAtLogin(true);
    expect(os.writes).toEqual([]);
  });

  it('an untick removes an entry still waiting for approval', () => {
    // `requires-approval` reads as openAtLogin false, but it IS an entry in
    // System Settings; comparing on openAtLogin would skip the unregister.
    os.isPackaged = true;
    os.openAtLogin = false;
    os.status = 'requires-approval';
    applyLaunchAtLogin(false);
    expect(os.writes).toEqual([false]);
  });

  it('shows an entry waiting for approval as ticked, so the menu can untick it', () => {
    // 2026-11-13: the checkbox read openAtLogin and showed it unticked, while
    // the write compared on the registration — a tick wrote nothing, and the
    // untick above was unreachable from the menu.
    os.isPackaged = true;
    os.openAtLogin = false;
    os.status = 'requires-approval';
    expect(launchAtLoginState(fakeStore()).on).toBe(true);
  });

  it('names the one mechanism on every read and write', () => {
    // mainAppService is the "Open at Login" entry; an omitted or different
    // `type` on one side would read or remove a different list.
    os.isPackaged = true;
    applyLaunchAtLogin(true);
    launchAtLoginState(fakeStore());
    expect(os.loginOptions.length).toBeGreaterThan(0);
    for (const options of os.loginOptions) {
      expect(options).toMatchObject({ type: 'mainAppService' });
    }
  });
});

describe('launch at login at startup', () => {
  it('never writes to the OS, whatever the store and the OS say', () => {
    // A stored true with the OS reporting no item is the first launch of every
    // new ad-hoc build (the old build's entry is invisible to it). Registering
    // here is what produced the duplicate entry and the "Login Item Added"
    // notification in QA 0.2.8.
    os.isPackaged = true;
    for (const stored of [true, false]) {
      for (const onInOS of [true, false]) {
        os.openAtLogin = onInOS;
        syncLaunchAtLoginFromOS(fakeStore({ launchAtLogin: stored }));
      }
    }
    expect(os.writes).toEqual([]);
  });

  it('brings the stored preference into line with the OS', () => {
    os.isPackaged = true;
    os.openAtLogin = false;
    const removedInSettings = fakeStore({ launchAtLogin: true });
    syncLaunchAtLoginFromOS(removedInSettings);
    expect(read(removedInSettings, 'launchAtLogin')).toBe(false);

    os.openAtLogin = true;
    const addedInSettings = fakeStore({ launchAtLogin: false });
    syncLaunchAtLoginFromOS(addedInSettings);
    expect(read(addedInSettings, 'launchAtLogin')).toBe(true);
  });

  it('touches neither the OS nor the store from an unpackaged build', () => {
    os.isPackaged = false;
    os.openAtLogin = false;
    const store = fakeStore({ launchAtLogin: true });
    syncLaunchAtLoginFromOS(store);
    expect(read(store, 'launchAtLogin')).toBe(true);
    expect(os.writes).toEqual([]);
    expect(os.loginOptions).toEqual([]);
  });
});

describe('the M4 settings additions', () => {
  it('defaults the discovered-endpoint lists to empty and the snapshot to null', () => {
    // First run must not look like "we already learned an endpoint" or "here is
    // a snapshot from before you installed this".
    expect(DEFAULTS.chatgptDiscoveredEndpoints).toEqual([]);
    expect(DEFAULTS.claudeDiscoveredEndpoints).toEqual([]);
    expect(DEFAULTS.lastSnapshot).toBeNull();
  });

  it('declares the hook port with a non-privileged default', () => {
    // Reserved now so the schema does not have to change again when the Claude
    // Code hook listener lands.
    expect(DEFAULTS.hookPort).toBeGreaterThan(1023);
    expect(DEFAULTS.hookPort).toBeLessThan(65_536);
  });

  it('keeps the poll interval default at the floor the scheduler enforces', () => {
    expect(DEFAULTS.pollIntervalSec).toBe(180);
  });

  it('describes the snapshot permissively in the schema, and strictly at runtime', () => {
    // `clearInvalidConfig` wipes the *whole* file when any value fails the
    // schema, so a snapshot shape that drifted by one field would also cost the
    // owner their position memory and colour choice. `restoreSnapshot` is what
    // validates it, dropping what it cannot read.
    const snapshotSchema = SETTINGS_SCHEMA['lastSnapshot'] as { type: string[] };
    expect(snapshotSchema.type).toEqual(['object', 'null']);

    expect(restoreSnapshot({ nonsense: true }, 180_000)).toBeNull();
  });

  it('defaults the behaviour keys the way the owner would expect', () => {
    // Sleeping over fullscreen video is on by default; the hook port has no
    // "actual" until the listener has really bound one.
    expect(DEFAULTS.sleepInFullscreen).toBe(true);
    expect(DEFAULTS.hookPortActual).toBeNull();
    expect(SETTINGS_SCHEMA['sleepInFullscreen']).toMatchObject({
      type: 'boolean',
      default: true
    });
    expect((SETTINGS_SCHEMA['hookPortActual'] as { type: string[] }).type).toEqual([
      'number',
      'null'
    ]);
  });

  /**
   * The first-launch offer flags. Two booleans rather than one, because the two
   * tools are installed independently — an owner who adds Codex a month later
   * should be offered its hooks then — and *not* a record of whether the hooks
   * are installed, which is a question only the tool's own settings file can
   * answer.
   */
  it('defaults both hook-offer flags to false, and requires neither key', () => {
    expect(DEFAULTS.hooksOffered).toEqual({ claude: false, codex: false });

    const offered = SETTINGS_SCHEMA['hooksOffered'] as Record<string, unknown>;
    expect(offered['type']).toBe('object');
    expect(offered['properties']).toEqual({
      claude: { type: 'boolean' },
      codex: { type: 'boolean' }
    });
    expect(offered['default']).toEqual({ claude: false, codex: false });
    // No `required`: a settings file written by 0.2.4 carries neither key, and
    // `clearInvalidConfig` would wipe the whole file over a missing flag whose
    // worst failure is one dialog too many.
    expect(offered['required']).toBeUndefined();
  });

  /**
   * The first-run introduction flag. A plain boolean, written *before* the
   * first bubble for the same crash-safety reason as `hooksOffered` — an
   * introduction that cannot be recorded is an introduction repeated at every
   * launch, and there is nothing in it the owner can dismiss for good.
   */
  it('defaults the hooks-outdated record to never said, and requires neither key', () => {
    expect(DEFAULTS.hooksOutdatedNotified).toEqual({ claude: null, codex: null });
    const said = SETTINGS_SCHEMA['hooksOutdatedNotified'] as Record<string, unknown>;
    expect(said['properties']).toEqual({
      claude: { type: ['string', 'null'] },
      codex: { type: ['string', 'null'] }
    });
    expect(said['required']).toBeUndefined();
  });

  it('defaults the first-run introduction to not-yet-given', () => {
    expect(DEFAULTS.introduced).toBe(false);
    expect(SETTINGS_SCHEMA['introduced']).toEqual({ type: 'boolean', default: false });
  });

  it('defaults still mode off, and keeps it a plain boolean', () => {
    // Off, because the renderer already honours the OS's own Reduce Motion: an
    // owner who has ticked that gets a still dog without finding this, and the
    // switch is for the owner who wants the rest of their animations.
    expect(DEFAULTS.stillMode).toBe(false);
    expect(SETTINGS_SCHEMA['stillMode']).toMatchObject({ type: 'boolean', default: false });
  });

  it('defaults the hide-when-idle and update keys, and constrains neither string', () => {
    expect(DEFAULTS.hideWhenIdle).toBe(false);
    expect(DEFAULTS.checkForUpdates).toBe(true);
    expect(DEFAULTS.updateNotifiedVersion).toBeNull();
    expect(DEFAULTS.hideShortcut).toBe(defaultHideShortcut(process.platform));

    expect(SETTINGS_SCHEMA['hideWhenIdle']).toMatchObject({ type: 'boolean', default: false });
    expect(SETTINGS_SCHEMA['checkForUpdates']).toMatchObject({ type: 'boolean', default: true });

    /*
     * **No `pattern`, `minLength` or `enum` on either string.** This is the
     * assertion that stops a future edit from "tightening" the schema:
     * `clearInvalidConfig: true` wipes the *whole* settings file when any value
     * fails validation, so a pattern on the shortcut would mean one mistyped
     * accelerator also costs the owner his position memory, size and coat. The
     * real check is `readHideShortcut`, below.
     */
    const shortcut = SETTINGS_SCHEMA['hideShortcut'] as Record<string, unknown>;
    expect(shortcut['type']).toBe('string');
    expect(shortcut['pattern']).toBeUndefined();
    expect(shortcut['minLength']).toBeUndefined();
    expect(shortcut['enum']).toBeUndefined();
    expect(shortcut['default']).toBe(defaultHideShortcut(process.platform));

    const notified = SETTINGS_SCHEMA['updateNotifiedVersion'] as Record<string, unknown>;
    expect(notified['type']).toEqual(['string', 'null']);
    expect(notified['pattern']).toBeUndefined();
  });

  it('caps the stored endpoint lists in the schema at what discovery keeps', () => {
    const chatgpt = SETTINGS_SCHEMA['chatgptDiscoveredEndpoints'] as { maxItems: number };
    expect(chatgpt.maxItems).toBe(MAX_DISCOVERED);
  });

  it('describes the behaviour memory as permissively as the snapshot', () => {
    /*
     * The same trade, for the same reason: this is a blob the app writes whose
     * shape will drift as the coordinator grows, and `clearInvalidConfig` wipes
     * the *whole* file when any value fails the schema — so one drifted field
     * would cost the owner his position memory and his coat. `Behaviour`
     * validates it field by field instead, and a memory it cannot read costs
     * one duplicate bark.
     */
    expect(DEFAULTS.behaviourMemory).toBeNull();
    const entry = SETTINGS_SCHEMA['behaviourMemory'] as Record<string, unknown>;
    expect(entry['type']).toEqual(['object', 'null']);
    expect(entry['properties']).toBeUndefined();
    expect(entry['required']).toBeUndefined();
    expect(entry['default']).toBeNull();
  });

  it('round-trips a behaviour memory through a store-shaped object', () => {
    // Both values the schema admits: the `null` of a first run, and the object
    // written after the first poll.
    const store = fakeStore();
    expect(read(store, 'behaviourMemory')).toBeNull();

    const memory = {
      barks: {
        buckets: {
          'claude.five_hour': { lastFired: 80, lastPct: 81, resetsAt: '2026-09-15T15:00:00Z' }
        }
      },
      exhausted: { 'chatgpt.codex_credits': true }
    };
    store.set('behaviourMemory', memory);
    expect(read(store, 'behaviourMemory')).toEqual(memory);
  });

  it('round-trips a snapshot through a store-shaped object', () => {
    const store = fakeStore();
    const snapshot = {
      fetchedAt: '2026-09-08T15:00:00Z',
      intervalMs: 180_000,
      buckets: [
        {
          id: 'claude.five_hour',
          service: 'claude' as const,
          key: 'five_hour',
          label: '5-hour',
          pct: 42.5,
          resetsAt: null,
          priority: 0
        }
      ],
      services: {
        claude: { status: 'ok' as const, via: 'claude-oauth', viaLabel: 'Claude Code login' },
        chatgpt: { status: 'unavailable' as const, via: 'none', viaLabel: 'no source' }
      }
    };
    // Deliberately partial (two services), the shape an older file holds.
    store.set('lastSnapshot', snapshot as never);
    const restored = restoreSnapshot(read(store, 'lastSnapshot'), 180_000);
    expect(restored?.buckets).toHaveLength(1);
    expect(restored?.services.claude.viaLabel).toBe('Claude Code login');
  });
});

describe('readSize', () => {
  it('passes a valid size through', () => {
    expect(readSize(fakeStore({ size: 'large' }))).toBe('large');
  });

  it('falls back to the default for anything the schema lets through', () => {
    for (const junk of ['enormous', 'Large', '', 42, null, undefined]) {
      expect(readSize(fakeStore({ size: junk as never })), String(junk)).toBe(DEFAULTS.size);
    }
  });

  it('is a bare string in the schema, so one typo cannot erase all settings', () => {
    const size = SETTINGS_SCHEMA['size'] as Record<string, unknown>;
    expect(size['type']).toBe('string');
    expect(size['enum']).toBeUndefined();
    expect(size['pattern']).toBeUndefined();
    expect(size['minLength']).toBeUndefined();
    expect(size['default']).toBe('medium');
  });
});

describe('readCardSize', () => {
  it('passes a valid card size through', () => {
    for (const size of ['large', 'medium', 'small'] as const) {
      expect(readCardSize(fakeStore({ cardSize: size }))).toBe(size);
    }
  });

  it('starts Large, which is the only layout that explains itself', () => {
    expect(DEFAULTS.cardSize).toBe(DEFAULT_CARD_SIZE);
    expect(DEFAULTS.cardSize).toBe('large');
  });

  it('falls back to Large for anything the schema let through', () => {
    // Which is *any* string, deliberately — see the schema assertion below.
    for (const junk of ['tiny', 'Large', '', 42, null, undefined]) {
      expect(readCardSize(fakeStore({ cardSize: junk as never })), String(junk)).toBe(
        DEFAULTS.cardSize
      );
    }
  });

  it('is a bare string in the schema: no enum, no pattern', () => {
    /*
     * The same trade `hideShortcut` makes, and the assertion that stops a future
     * edit from "tightening" it: `clearInvalidConfig: true` wipes the *whole*
     * settings file when any value fails validation, so an enum here would mean
     * one hand-typed `cardSize: "tiny"` also costs the owner his position
     * memory, his size and his coat. `readCardSize` is the real check.
     */
    const cardSize = SETTINGS_SCHEMA['cardSize'] as Record<string, unknown>;
    expect(cardSize['type']).toBe('string');
    expect(cardSize['enum']).toBeUndefined();
    expect(cardSize['pattern']).toBeUndefined();
    expect(cardSize['minLength']).toBeUndefined();
    expect(cardSize['default']).toBe('large');
  });

  it('is independent of the dog’s own size', () => {
    // A 3x dog with a Small card is a perfectly reasonable choice.
    const store = fakeStore({ size: 'large', cardSize: 'small' });
    expect(readSize(store)).toBe('large');
    expect(readCardSize(store)).toBe('small');
  });
});

describe('readResetStyle', () => {
  it('passes either wording through', () => {
    for (const style of RESET_STYLES) {
      expect(readResetStyle(fakeStore({ resetStyle: style }))).toBe(style);
    }
  });

  it('starts on the clock, because the countdown is what the change replaced', () => {
    expect(DEFAULTS.resetStyle).toBe(DEFAULT_RESET_STYLE);
    expect(DEFAULTS.resetStyle).toBe('clock');
  });

  it('falls back to the clock for anything the schema let through', () => {
    for (const junk of ['relative', 'Clock', '', 42, null, undefined]) {
      expect(readResetStyle(fakeStore({ resetStyle: junk as never })), String(junk)).toBe(
        DEFAULTS.resetStyle
      );
    }
  });

  it('is a bare string in the schema: no enum, no pattern', () => {
    // The `cardSize` trade again — `clearInvalidConfig: true` would wipe the
    // whole settings file over one hand-typed word.
    const resetStyle = SETTINGS_SCHEMA['resetStyle'] as Record<string, unknown>;
    expect(resetStyle['type']).toBe('string');
    expect(resetStyle['enum']).toBeUndefined();
    expect(resetStyle['pattern']).toBeUndefined();
    expect(resetStyle['default']).toBe('clock');
  });

  it('is independent of the card size', () => {
    // How much the card says and how it words one line are separate questions.
    const store = fakeStore({ cardSize: 'small', resetStyle: 'countdown' });
    expect(readCardSize(store)).toBe('small');
    expect(readResetStyle(store)).toBe('countdown');
  });
});

describe('readCardLayout', () => {
  it('reads a valid layout and falls back to the classic card for anything else', async () => {
    const { readCardLayout } = await import('../src/main/store');
    expect(DEFAULTS.cardLayout).toEqual({ advanced: false, lines: [] });
    const layout = { advanced: true, lines: [{ id: 'row:claude.five_hour', shown: false }] };
    expect(readCardLayout(fakeStore({ cardLayout: layout }))).toEqual(layout);
    for (const value of [undefined, null, 'x', { advanced: 1, lines: [] }, { advanced: true, lines: [{ id: 'nope', shown: true }] }]) {
      expect(readCardLayout(fakeStore({ cardLayout: value as never }))).toEqual({ advanced: false, lines: [] });
    }
  });
});

describe('readBarkSound', () => {
  it('starts off and accepts only literal true', async () => {
    const { readBarkSound } = await import('../src/main/store');
    expect(DEFAULTS.barkSound).toBe(false);
    expect(readBarkSound(fakeStore({ barkSound: true }))).toBe(true);
    for (const value of [false, 1, 'true', null, undefined]) {
      expect(readBarkSound(fakeStore({ barkSound: value as never }))).toBe(false);
    }
  });
});

describe('readPrimaryService', () => {
  it('round-trips either service', () => {
    for (const service of ['claude', 'chatgpt'] as const) {
      expect(readPrimaryService(fakeStore({ primaryService: service }))).toBe(service);
    }
  });

  it('starts on Claude', () => {
    expect(DEFAULTS.primaryService).toBe('claude');
    expect(readPrimaryService(fakeStore())).toBe('claude');
  });

  it('falls back to Claude for anything the schema let through', () => {
    for (const junk of ['ollama', 'Claude', '', 42, null, undefined]) {
      expect(readPrimaryService(fakeStore({ primaryService: junk as never })), String(junk)).toBe(
        DEFAULTS.primaryService
      );
    }
  });

  it('is a bare string in the schema: no enum, no pattern', () => {
    // The `cardSize` trade, for the same reason: `clearInvalidConfig: true`
    // wipes the whole settings file when one value fails validation, so an
    // enum here would make a hand-typed `primaryService: "ollama"` cost the
    // owner his positions, his coat and his card size too.
    const entry = SETTINGS_SCHEMA['primaryService'] as Record<string, unknown>;
    expect(entry['type']).toBe('string');
    expect(entry['enum']).toBeUndefined();
    expect(entry['pattern']).toBeUndefined();
    expect(entry['minLength']).toBeUndefined();
    expect(entry['default']).toBe('claude');
  });
});

describe('readCodexCreditPrice', () => {
  it('defaults to OpenAI\'s published list price', () => {
    expect(DEFAULTS.codexCreditPrice).toEqual({ amount: 0.04, currency: 'USD' });
    expect(readCodexCreditPrice(fakeStore())).toEqual(DEFAULT_CODEX_CREDIT_PRICE);
    // USD 40 per 1,000 credits, which is what 0.04 has to mean.
    expect(DEFAULT_CODEX_CREDIT_PRICE.amount * 1000).toBeCloseTo(40);
  });

  it('takes a price the owner set, normalising the currency', () => {
    expect(
      readCodexCreditPrice(fakeStore({ codexCreditPrice: { amount: 0.037, currency: 'eur' } }))
    ).toEqual({ amount: 0.037, currency: 'EUR' });
  });

  it('treats an explicit null as "do not estimate", not as a mistake', () => {
    // The row then shows the credit counts the provider stated, which is the
    // right answer for anyone who would rather see no number than a wrong one.
    expect(readCodexCreditPrice(fakeStore({ codexCreditPrice: null }))).toBeNull();
  });

  it('falls back to the list price for anything unusable', () => {
    // A mangled file is not the owner turning the estimate off — only a literal
    // `null` is — so these fall back to the price rather than to nothing.
    const junk = [
      'free',
      42,
      {},
      { amount: 0, currency: 'USD' },
      { amount: -0.04, currency: 'USD' },
      { amount: '0.04', currency: 'USD' },
      { amount: 0.04, currency: 'DOLLAR' },
      { amount: 0.04 },
      undefined
    ];
    for (const bad of junk) {
      expect(
        readCodexCreditPrice(fakeStore({ codexCreditPrice: bad as never })),
        JSON.stringify(bad)
      ).toEqual(DEFAULT_CODEX_CREDIT_PRICE);
    }
  });

  it('is a bare object-or-null in the schema: no properties, no required', () => {
    // The same trade `cardSize` makes above, and for a sharper reason: this is
    // the only setting with no UI behind it, so it is the one most likely to be
    // hand-edited — and `clearInvalidConfig` wipes the whole file on a failure.
    const price = SETTINGS_SCHEMA['codexCreditPrice'] as Record<string, unknown>;
    expect(price['type']).toEqual(['object', 'null']);
    expect(price['properties']).toBeUndefined();
    expect(price['required']).toBeUndefined();
    expect(price['default']).toEqual(DEFAULT_CODEX_CREDIT_PRICE);
  });
});

describe('readHideShortcut', () => {
  const fallback = defaultHideShortcut(process.platform);

  it('passes a usable accelerator through, trimmed', () => {
    expect(readHideShortcut(fakeStore({ hideShortcut: 'Shift+F9' }))).toBe('Shift+F9');
    expect(readHideShortcut(fakeStore({ hideShortcut: '  Shift+F9  ' }))).toBe('Shift+F9');
  });

  it('falls back to the platform default for anything the schema let through', () => {
    // The whole reason the validation is here and not in the schema: each of
    // these costs the owner his shortcut and nothing else.
    for (const stored of ['', '   ', 'Control+', 'Super+W', 'W', 'nonsense']) {
      expect(readHideShortcut(fakeStore({ hideShortcut: stored })), stored).toBe(fallback);
    }
    expect(readHideShortcut(fakeStore({ hideShortcut: undefined as never }))).toBe(fallback);
    expect(readHideShortcut(fakeStore({ hideShortcut: 42 as never }))).toBe(fallback);
  });

  it('falls back for a saved shortcut that would take over copy', () => {
    expect(readHideShortcut(fakeStore({ hideShortcut: 'CommandOrControl+C' }))).toBe(fallback);
  });

  it('logs an unusable saved value once, not on every read', () => {
    const unusable = (): string[] =>
      log.vlog.filter((args) => args[0] === 'hideShortcut is not usable; falling back to').map(String);
    const before = unusable().length;
    for (let i = 0; i < 3; i++) readHideShortcut(fakeStore({ hideShortcut: 'nonsense-1' }));
    expect(unusable().length - before).toBe(1);
    readHideShortcut(fakeStore({ hideShortcut: 'nonsense-2' }));
    expect(unusable().length - before).toBe(2);
  });
});

describe('readHiddenBuckets (dead since 0.2.7, read once by the migration)', () => {
  it('is empty by default — a fresh install shows every row', () => {
    expect(DEFAULTS.hiddenBuckets).toEqual([]);
    expect(readHiddenBuckets(fakeStore())).toEqual([]);
  });

  it('declares an array of strings in the schema, with an empty default', () => {
    expect(SETTINGS_SCHEMA['hiddenBuckets']).toEqual({
      type: 'array',
      items: { type: 'string' },
      default: []
    });
  });

  it('returns the ids it was given, in order', () => {
    const ids = ['claude.seven_day_sonnet', 'chatgpt.codex_credits'];
    expect(readHiddenBuckets(fakeStore({ hiddenBuckets: ids }))).toEqual(ids);
  });

  it('tolerates junk the way the other readers do', () => {
    // The file is hand-editable, and a mangled entry must cost one row's tick,
    // never a throw on launch or a whole wiped settings file.
    const junk = [1, null, '', 'claude.five_hour', {}, ['x']] as unknown as string[];
    expect(readHiddenBuckets(fakeStore({ hiddenBuckets: junk }))).toEqual(['claude.five_hour']);
    expect(readHiddenBuckets(fakeStore({ hiddenBuckets: 'claude.five_hour' as unknown as string[] }))).toEqual([]);
    expect(readHiddenBuckets(fakeStore({ hiddenBuckets: null as unknown as string[] }))).toEqual([]);
  });

  it('keeps an id no provider reports any more', () => {
    // The owner unticked it; a provider that fails for one poll must not
    // silently re-tick a row he switched off.
    expect(readHiddenBuckets(fakeStore({ hiddenBuckets: ['claude.gone'] }))).toEqual([
      'claude.gone'
    ]);
  });
});

describe('readHiddenServices', () => {
  /** Every `KNOWN_ROWS` id belonging to one service. */
  const rowsOf = (service: string): string[] =>
    KNOWN_ROWS.filter((row) => row.service === service).map((row) => row.id);

  it('hides nothing on a fresh install, and says so with null on disk', () => {
    // `null`, not `[]`: `electron-store` seeds every default into the file at
    // construction, so an absent key and "nothing hidden" would otherwise be
    // the same read — and the migration below depends on telling them apart.
    expect(DEFAULTS.hiddenServices).toBeNull();
    expect(readHiddenServices(fakeStore())).toEqual([]);
    expect(readHiddenServices(fakeStore({ hiddenServices: [] }))).toEqual([]);
  });

  it('declares a nullable array of strings in the schema', () => {
    expect(SETTINGS_SCHEMA['hiddenServices']).toEqual({
      type: ['array', 'null'],
      items: { type: 'string' },
      default: null
    });
  });

  it('returns the names it was given, and drops anything that is not one', () => {
    expect(readHiddenServices(fakeStore({ hiddenServices: ['cursor', 'copilot'] }))).toEqual([
      'cursor',
      'copilot'
    ]);
    const junk = ['cursor', 'ollama', 1, null, '', {}] as unknown as string[];
    expect(readHiddenServices(fakeStore({ hiddenServices: junk }))).toEqual(['cursor']);
    expect(
      readHiddenServices(fakeStore({ hiddenServices: 'cursor' as unknown as string[] }))
    ).toEqual([]);
  });

  describe('the 0.2.6 migration', () => {
    /*
     * The owner's own file, and the reason there is a migration at all: it
     * held all three Cursor rows and all three Copilot rows, unticked one
     * after another in the same minute (2026-09-20). Reading that back as
     * "nothing is hidden" would put four sections on his card the first time
     * he opened 0.2.7.
     */
    const VICTORS_FILE = [...rowsOf('cursor'), ...rowsOf('copilot')];

    it('hides a service whose every known row was unticked', () => {
      expect(servicesFullyHidden(VICTORS_FILE)).toEqual(['cursor', 'copilot']);
      expect(
        readHiddenServices(fakeStore({ hiddenBuckets: VICTORS_FILE, hiddenServices: null }))
      ).toEqual(['cursor', 'copilot']);
    });

    it('writes the migration down once, and empties the old per-row list', () => {
      const store = fakeStore({ hiddenBuckets: VICTORS_FILE, hiddenServices: null });
      expect(readHiddenServices(store)).toEqual(['cursor', 'copilot']);
      expect(read(store, 'hiddenServices')).toEqual(['cursor', 'copilot']);
      expect(read(store, 'hiddenBuckets')).toEqual([]);
      // The second read is a plain read: the answer now comes from the new key.
      expect(readHiddenServices(store)).toEqual(['cursor', 'copilot']);
    });

    it('leaves a partly hidden service alone', () => {
      // Hiding it would take away rows he asked to keep, and there is no
      // per-row setting left to preserve it in.
      expect(servicesFullyHidden(rowsOf('cursor').slice(0, 2))).toEqual([]);
      expect(servicesFullyHidden([])).toEqual([]);
    });

    it('is skipped once the new key exists, even when it is empty', () => {
      // The first tick the owner makes writes the new key; from then on it is
      // the only answer, and the dead list must not override it.
      expect(
        readHiddenServices(fakeStore({ hiddenBuckets: VICTORS_FILE, hiddenServices: [] }))
      ).toEqual([]);
    });
  });
});
