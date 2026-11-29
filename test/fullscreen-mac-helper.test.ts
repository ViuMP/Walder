/**
 * The macOS fullscreen helper, run for real.
 *
 * Two assertions, like the Windows one: a static read of the script that runs
 * everywhere, and a live run of `osascript` that runs only on darwin. The live
 * run never asserts that a window exists: a CI runner may show none.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron-store', () => ({ default: class {} }));
vi.mock('electron', () => ({
  app: { getName: () => 'Walder', isPackaged: false, getAppPath: () => '/app' },
  screen: { getAllDisplays: () => [] }
}));

const { parseMacLine } = await import('../src/main/fullscreen-watch');

const SCRIPT = join(__dirname, '..', 'src', 'main', 'fullscreen-mac.jxa');
const LIVE_TIMEOUT_MS = 20_000;

describe('fullscreen-mac.jxa', () => {
  const source = readFileSync(SCRIPT, 'utf8');

  it('never reads window titles', () => {
    // Titles need Screen Recording permission, and are the owner's data.
    expect(source).not.toContain('kCGWindowName');
  });

  it('lists on-screen windows without desktop elements, skips the Dock, and applies the 50 px minimum', () => {
    expect(source).toContain('kCGWindowListOptionOnScreenOnly');
    expect(source).toContain('kCGWindowListExcludeDesktopElements');
    expect(source).toContain("'com.apple.dock'");
    expect(source).toMatch(/b\.Width < 50 \|\| b\.Height < 50/);
  });
});

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runHelper(): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', SCRIPT, '0.2', '2'], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', reject);
    // `close`, not `exit`: only then has stdout been read to its end.
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function expectWindowShape(win: unknown): void {
  const w = win as {
    bounds: Record<string, unknown>;
    owner: { name: unknown; processId: unknown; path: unknown };
  };
  for (const key of ['x', 'y', 'width', 'height']) {
    expect(Number.isFinite(w.bounds[key]), `bounds.${key}`).toBe(true);
  }
  expect(typeof w.owner.processId).toBe('number');
  expect(typeof w.owner.name).toBe('string');
  expect(typeof w.owner.path).toBe('string');
}

describe.runIf(process.platform === 'darwin')('fullscreen-mac.jxa, run by osascript', () => {
  it(
    'writes two well-formed sample lines and exits by itself',
    async () => {
      const run = await runHelper();
      expect(run.stderr).toBe('');
      expect(run.code).toBe(0);
      const lines = run.stdout.split('\n').filter((l) => l.length > 0);
      expect(lines).toHaveLength(2);
      for (const line of lines) {
        // `{}` is the helper's "unknown" (no window list at all), which a CI
        // runner without a window session may legitimately answer.
        if (line === '{}') continue;
        const sample = JSON.parse(line) as { active: unknown; open: unknown[] };
        expect(Array.isArray(sample.open)).toBe(true);
        sample.open.forEach(expectWindowShape);
        if (sample.active !== null) expectWindowShape(sample.active);
      }
    },
    LIVE_TIMEOUT_MS
  );

  it(
    'writes lines that parseMacLine reads without throwing',
    async () => {
      const run = await runHelper();
      for (const line of run.stdout.split('\n').filter((l) => l.length > 0)) {
        expect(() => parseMacLine(line)).not.toThrow();
      }
    },
    LIVE_TIMEOUT_MS
  );
});
