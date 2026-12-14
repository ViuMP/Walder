/**
 * A start-up that throws is visible and ends the process (`main/startup-guard.ts`).
 *
 * Before the guard, a throw in `start()` (an unreadable settings file, an
 * overlay that could not be built) reached the process-level handlers, which
 * only log: the process kept running with no dog, no tray and no message, and
 * held the single-instance lock, so the next launch quit quietly.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runStartup, type StartupGuardDeps } from '../src/main/startup-guard';

function deps(over: Partial<StartupGuardDeps> = {}): { calls: string[]; deps: StartupGuardDeps } {
  const calls: string[] = [];
  return {
    calls,
    deps: {
      onFailure: () => calls.push('failed'),
      warn: (message, error) => calls.push(`warn ${message} ${String(error)}`),
      showErrorBox: (title, body) => calls.push(`box ${title} | ${body}`),
      exit: (code) => calls.push(`exit ${code}`),
      logPath: '~/Library/Logs/walder/walder.log',
      ...over
    }
  };
}

describe('runStartup', () => {
  it('logs, shows a box naming the log file, then exits 1 when start-up throws', () => {
    const { calls, deps: d } = deps();
    runStartup(() => {
      throw new Error('EACCES: permission denied');
    }, d);
    expect(calls).toEqual([
      'failed',
      'warn start-up failed: Error: EACCES: permission denied',
      'box Walder could not start | Something went wrong while Walder was starting, so it has closed.\n\nThe details are in the log file:\n~/Library/Logs/walder/walder.log',
      'exit 1'
    ]);
  });

  it('keeps the raw error out of the box', () => {
    const { calls, deps: d } = deps();
    runStartup(() => {
      throw new Error('secret detail');
    }, d);
    expect(calls.find((c) => c.startsWith('box'))).not.toContain('secret detail');
  });

  it('leaves the log sentence out when there is no log file', () => {
    const { calls, deps: d } = deps({ logPath: undefined });
    runStartup(() => {
      throw new Error('boom');
    }, d);
    expect(calls[2]).toBe(
      'box Walder could not start | Something went wrong while Walder was starting, so it has closed.'
    );
    expect(calls[3]).toBe('exit 1');
  });

  it('still exits when the box itself fails', () => {
    const { calls, deps: d } = deps({
      showErrorBox: () => {
        throw new Error('no box');
      }
    });
    expect(() =>
      runStartup(() => {
        throw new Error('boom');
      }, d)
    ).not.toThrow();
    expect(calls.at(-1)).toBe('exit 1');
  });

  it('does nothing extra when start-up succeeds', () => {
    const { calls, deps: d } = deps();
    let ran = false;
    runStartup(() => {
      ran = true;
    }, d);
    expect(ran).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe('main/index.ts', () => {
  // `index.ts` cannot run under node (it is the Electron entry), so its wiring
  // is read from the source, as `test/language-boot.test.ts` does.
  const source = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8');

  it('runs everything after the log file, start() included, under runStartup with app.exit', () => {
    const afterReady = source.slice(source.indexOf('function afterReady()'), source.indexOf('runStartup(afterReady'));
    expect(afterReady).toMatch(/^\s*start\(\);$/m);
    expect(source).toMatch(/startFileLog\(\);\s*runStartup\(afterReady,/);
    expect(source).toMatch(/exit:\s*\(code\)\s*=>\s*app\.exit\(code\)/);
  });

  it('a second launch builds no window once start-up has failed', () => {
    const handler = source.slice(source.indexOf("app.on('second-instance'"));
    expect(handler.slice(0, handler.indexOf('ensureOverlay()'))).toMatch(/if \(startupFailed\) return;/);
    expect(source).toMatch(/onFailure:\s*\(\)\s*=>\s*\{?\s*startupFailed = true/);
  });

  it('asks the first-launch hook offer only once it is due, and records it only then', () => {
    const offer = source.slice(source.indexOf('async function offerHooksOnFirstLaunch'));
    // The whole guard: this tool's status, not due → withdraw its beat and
    // return, then stand down on Quit — all before the flag is written.
    const guard = offer.search(
      /if \(!\(await hookOfferDue\(oneHookDialogAtATime, \(\) => hookStatus\(\)\[tool\]\)\)\) \{\s*vlog\([^;]*;\s*(?:\/\/[^\n]*\s*)*withdrawHookNotices\(tool\);\s*return;\s*\}\s*(?:\/\/[^\n]*\s*)*if \(quitting\) return;/
    );
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(offer.indexOf("store.set('hooksOffered'"));
    expect(source).toMatch(/app\.on\('before-quit', \(\) => \{\s*quitting = true;/);
  });

  it('sends a broken sprite sheet through the same path (rethrows, no silent exit)', () => {
    expect(source).toMatch(/warn\('sprite sheet failed validation:', error\);\s*throw error;/);
  });
});
