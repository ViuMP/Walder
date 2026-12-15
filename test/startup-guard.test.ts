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
  // is read from the source, as `test/language-boot.test.ts` does. CRLF is
  // folded to LF: a Windows checkout (core.autocrlf) has CRLF, and the slices
  // below look for "\n}\n".
  const source = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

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

  it('checks the recorded hook offer first, stands down when it is not due, when no port is bound or on Quit, and leaves the record to the box', () => {
    const start = source.indexOf('async function offerHooksOnFirstLaunch');
    const offer = source.slice(start, source.indexOf('\n}\n', start));
    // The whole body after the directory check, in order: already asked (at a
    // launch or from the menu) → withdraw this tool's beat if the file now
    // answers it, and nothing more; this launch bound no port → return before
    // anything is recorded, so the offer is kept for a launch with a port to
    // aim a hook at; the wait and this tool's file, not due → withdraw its beat
    // and return; Quit → return; then straight to the box.
    expect(offer).toMatch(
      /if \(store\.get\('hooksOffered'\)\?\.\[tool\] === true\) \{\s*(?:\/\/[^\n]*\s*)*withdrawHookNotices\(tool\);\s*return;\s*\}\s*if \(hookServer\?\.port === null\) \{\s*vlog\([^;]*;\s*return;\s*\}\s*(?:\/\/[^\n]*\s*)*if \(!\(await hookOfferDue\(oneHookDialogAtATime, \(\) => hookStatus\(\)\[tool\]\)\)\) \{\s*vlog\([^;]*;\s*(?:\/\/[^\n]*\s*)*withdrawHookNotices\(tool\);\s*return;\s*\}\s*(?:\/\/[^\n]*\s*)*if \(quitting\) return;\s*vlog\([^;]*;\s*(?:\/\/[^\n]*\s*)*if \(tool === 'claude'\) await applyClaudeHooks\(false, true\);\s*else await applyCodexHooks\(false, true\);$/
    );
    expect(offer).not.toContain('store.set(');
    expect(offer).not.toContain('recordHookOffer(');
    expect(source).toMatch(/app\.on\('before-quit', \(\) => \{\s*quitting = true;/);
  });

  it('records a hook offer in one place: as an Install or Update box opens, inside the dialog lock', () => {
    // One writer, called by the two boxes and by nothing else.
    expect(source.split("store.set('hooksOffered'")).toHaveLength(2);
    expect(source).toMatch(
      /function recordHookOffer\(tool: 'claude' \| 'codex'\): void \{\s*if \(store === null\) return;\s*try \{\s*store\.set\('hooksOffered', \{ \.\.\.store\.get\('hooksOffered'\), \[tool\]: true \}\);/
    );
    expect(source.match(/recordHookOffer\('/g)).toHaveLength(2);
    // The definition and those two calls: no third caller, not even with a variable.
    expect(source.match(/recordHookOffer\(/g)).toHaveLength(3);
    // First thing inside `run`, so a click that found another dialog up records
    // nothing, and never for Remove. Each box names its own tool.
    const box = (what: string, tool: string): RegExp =>
      new RegExp(
        `oneHookDialogAtATime\\.run\\(\`\\$\\{action\\}-${what}\`, async \\(\\) => \\{\\s*(?:\\/\\/[^\\n]*\\s*)*` +
          `if \\(!remove\\) recordHookOffer\\('${tool}'\\);\\s*` +
          'const \\{ response \\} = await showMessageBoxWithoutBlocking\\(question\\);'
      );
    const claude = source.slice(source.indexOf('async function applyClaudeHooks'), source.indexOf('const oneHookDialogAtATime'));
    const codex = source.slice(source.indexOf('async function applyCodexHooks'), source.indexOf('async function writeCodexHooks'));
    expect(claude).toMatch(box('hooks', 'claude'));
    expect(codex).toMatch(box('codex-hooks', 'codex'));
  });

  it('sends a broken sprite sheet through the same path (rethrows, no silent exit)', () => {
    expect(source).toMatch(/warn\('sprite sheet failed validation:', error\);\s*throw error;/);
  });
});
