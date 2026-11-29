/**
 * `npm run probe:fullscreen` — print, once a second, the geometry the fullscreen
 * watch decides from (macOS only, read-only, Ctrl-C to stop).
 *
 * Written for the open fault "Chrome window-fullscreen with its toolbar showing
 * is not detected" (`docs/handoffs/RECHECK_2026-11-18.md` §b): the only record
 * of that state is "content window 996 px high", which is not enough to change
 * `coversDisplayAllowingMenuBar` without guessing. This prints what is needed
 * instead: the frontmost app, **every** window `openWindows()` lists for it
 * (the watch hands all of them to `isFullscreenWindows`), every display, and
 * each window's verdict against each display.
 *
 * It reads the watch's own helper, `src/main/fullscreen-mac.jxa`, started once
 * and left running (never a process per sample: each one that connects to the
 * WindowServer and exits costs it a Mach port, see `main/fullscreen-watch.ts`).
 * The helper reports owner name, pid, path and bounds and nothing else, so
 * there is **never a title or URL** to print.
 */
import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { coversDisplayAllowingMenuBar, coversDisplay } from '../src/core/fullscreen';
import type { Rect } from '../src/core/geometry';

interface RawWindow {
  bounds?: Rect;
  owner?: { name?: string; processId?: number };
}
/** One AppKit screen frame, in points, bottom-left origin. */
export interface AppKitFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * AppKit frames to the top-left coordinates the helper reports. The primary
 * (menu-bar) screen is `NSScreen.screens[0]`, not `mainScreen` (that is the one
 * holding the key window); it alone sits at (0, 0), and every flip is against its height.
 */
export function toTopLeft(frames: readonly AppKitFrame[]): Rect[] {
  const primaryHeight = frames[0]?.height ?? 0;
  return frames.map((f) => ({ x: f.x, y: primaryHeight - (f.y + f.height), width: f.width, height: f.height }));
}

/** Every display's frame, primary first, in AppKit points. */
function screenFrames(): AppKitFrame[] {
  const json = execFileSync(
    'osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      'ObjC.import("AppKit"); const a = $.NSScreen.screens; const out = [];' +
        'for (let i = 0; i < a.count; i++) { const f = a.objectAtIndex(i).frame;' +
        ' out.push({ x: f.origin.x, y: f.origin.y, width: f.size.width, height: f.size.height }); }' +
        'JSON.stringify(out)'
    ],
    { encoding: 'utf8' }
  );
  return JSON.parse(json) as AppKitFrame[];
}

function fmt(r: Rect): string {
  return `${r.width}x${r.height} at (${r.x}, ${r.y})`;
}

async function main(): Promise<void> {
  if (process.platform !== 'darwin') {
    console.log('macOS only.');
    return;
  }
  const displays = toTopLeft(screenFrames());
  displays.forEach((d, i) => {
    console.log(`display ${i}${i === 0 ? ' (primary)' : ''}: ${fmt(d)}`);
  });

  // One sample a second, as the watch's helper writes them.
  const helper = spawn(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', join(process.cwd(), 'src', 'main', 'fullscreen-mac.jxa'), '1'],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  for await (const line of createInterface({ input: helper.stdout })) {
    const { active, open: all } = JSON.parse(line) as { active?: RawWindow | null; open?: RawWindow[] };
    const pid = active?.owner?.processId;
    const name = active?.owner?.name ?? '(none)';
    console.log(`${new Date().toISOString()}  front: ${name} pid ${pid ?? '?'}`);
    for (const win of all ?? []) {
      const b = win.bounds;
      if (win.owner?.processId !== pid || b === undefined) continue;
      // Like the watch with no dog display: every display is a candidate.
      const verdicts = displays
        .map((d, i) => `\n    display ${i}: strict=${coversDisplay(b, d)} menuBarRule=${coversDisplayAllowingMenuBar(b, d)}`)
        .join('');
      console.log(`  window ${fmt(b)}${verdicts}`);
    }
  }
}

// Only when run as a script; the test imports `toTopLeft`.
if (process.argv[1]?.endsWith('fullscreen-probe.ts')) void main();
