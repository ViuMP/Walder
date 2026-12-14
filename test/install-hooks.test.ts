/**
 * The `~/.claude/settings.json` merge.
 *
 * This file belongs to the owner's Claude Code install, not to us, so the tests
 * are almost entirely about *not breaking it*: unknown top-level keys, other
 * people's hooks in the same event, other people's hooks in the same matcher
 * group, and events we do not subscribe to all have to come back byte-for-byte
 * equivalent. And because the tray item can be clicked twice, the merge has to
 * be idempotent — the bug it prevents is a settings file that grows a duplicate
 * `curl` on every click.
 */
import { describe, expect, it, vi } from 'vitest';
import { chmod, lstat, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_HOOK_PORT,
  HOOK_EVENTS,
  HOOK_MARKER,
  HOOK_TIMEOUT_S,
  RENAME_ATTEMPTS,
  RENAME_RETRY_STEP_MS,
  type RenameIo,
  applyHooks,
  claudeSettingsPath,
  hookCommand,
  hookInstallPort,
  inAppHookPort,
  installedHookPort,
  installedHooksOutdated,
  mergeHooks,
  removeHooks,
  resolveHookPort,
  walderStorePath
} from '../src/main/claude-hooks';
import { applyCodexHooks } from '../src/main/codex-hooks';
import { native } from './support/host';

vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const fs = await importOriginal();
  return { ...fs, rm: vi.fn(fs.rm), writeFile: vi.fn(fs.writeFile) };
});

const PORT = 47_811;

/** Our hook entry inside `settings.hooks[event]`, or `undefined`. */
function ourHook(settings: Record<string, unknown>, event: string): Record<string, unknown> | undefined {
  const hooks = settings['hooks'] as Record<string, unknown> | undefined;
  const groups = hooks?.[event] as unknown[] | undefined;
  for (const group of groups ?? []) {
    const inner = (group as { hooks?: unknown[] }).hooks ?? [];
    for (const hook of inner) {
      const command = (hook as { command?: unknown }).command;
      if (typeof command === 'string' && command.includes(HOOK_MARKER)) {
        return hook as Record<string, unknown>;
      }
    }
  }
  return undefined;
}

describe('claudeSettingsPath', () => {
  it('is ~/.claude/settings.json', () => {
    // In the host's spelling: the path is built with the host's `path.join`,
    // which is the right one at runtime (`test/support/host.ts`).
    expect(claudeSettingsPath('/Users/someone')).toBe(native('/Users/someone/.claude/settings.json'));
  });
});

describe('hookCommand', () => {
  it('posts the hook’s own stdin to the loopback port, on macOS/Linux', () => {
    const command = hookCommand(PORT, 'darwin');
    expect(command).toContain('curl');
    // `@-` is what forwards the event JSON Claude Code pipes in.
    expect(command).toContain('--data-binary @-');
    // 2026-11-13: an exported http_proxy/all_proxy must not get the body.
    expect(command).toContain('--noproxy 127.0.0.1');
    expect(command).toContain(`http://127.0.0.1:${PORT}/event`);
    // Never allowed to fail: Walder being closed must not fail the owner's hook.
    expect(command).toContain('|| true');
    expect(command).toContain(HOOK_MARKER);
  });

  it('uses PowerShell on Windows, and still forwards stdin', () => {
    const command = hookCommand(PORT, 'win32');
    expect(command).toContain('powershell -NoProfile');
    expect(command).toContain('[Console]::OpenStandardInput()');
    expect(command).toContain('Invoke-RestMethod');
    expect(command).toContain('catch {}');
    expect(command).toContain(HOOK_MARKER);
  });

  /**
   * Windows QA row 7.8: with Walder quit, the old command (ending at `catch {}`)
   * exited 1 — `powershell -Command` reports the last statement's `$?`, and a
   * `try` that threw leaves it false — so Claude Code showed every hook as
   * failed. The `; exit 0` has to come after the catch, so it runs either way,
   * and before the marker, so the marker stays the trailing comment.
   */
  it('always exits 0 on Windows, with the marker still last (QA row 7.8)', () => {
    const command = hookCommand(PORT, 'win32');
    expect(command.endsWith(`} catch {}; exit 0 # ${HOOK_MARKER}"`)).toBe(true);
    // The POSIX twin keeps its own never-fail ending.
    expect(hookCommand(PORT, 'darwin').endsWith(`|| true # ${HOOK_MARKER}`)).toBe(true);
  });

  /**
   * The Windows command must contain no `$`. Anything POSIX-shaped between
   * Claude Code and PowerShell — Git Bash, an MSYS wrapper, WSL — expands the
   * string first, and a `$b` holding the piped event JSON would be substituted
   * with nothing: the hook then posts an empty body, the server answers 400 and
   * `catch {}` swallows it. Installed, and silently inert. Pinned as an exact
   * string because this is the one platform the build cannot exercise.
   */
  it('never uses a shell variable on Windows', () => {
    const command = hookCommand(PORT, 'win32');
    expect(command).not.toContain('$');
    expect(command).toBe(
      `powershell -NoProfile -Command "try { Invoke-RestMethod -Uri http://127.0.0.1:47811/event ` +
        `-Method Post -ContentType 'application/json; charset=utf-8' ` +
        `-Body ([Text.Encoding]::UTF8.GetBytes([IO.StreamReader]::new([Console]::OpenStandardInput(), ` +
        `[Text.Encoding]::UTF8).ReadToEnd())) ` +
        `-TimeoutSec 1 | Out-Null } catch {}; exit 0 # walder-hook"`
    );
  });

  /**
   * Windows audit W3 (2026-11-14): `[Console]::In.ReadToEnd()` decoded the UTF-8
   * event JSON through the console code page, and a string `-Body` with a bare
   * `application/json` went out as ISO-8859-1, so `…\Blåbær` reached the
   * SESSIONS row as `Bl?�b?�r`. The read must take stdin's raw stream as UTF-8
   * and the body must be bytes; the console-text read must not come back.
   * `test/hook-command-win-live.test.ts` runs the real command on Windows.
   */
  it('reads stdin as UTF-8 bytes and posts UTF-8 bytes on Windows (W3)', () => {
    const command = hookCommand(PORT, 'win32');
    expect(command).not.toContain('[Console]::In');
    expect(command).toContain('[IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)');
    expect(command).toContain('-Body ([Text.Encoding]::UTF8.GetBytes(');
    expect(command).toContain(`-ContentType 'application/json; charset=utf-8'`);
    // Still one outer pair of double quotes, single quotes inside, so cmd.exe,
    // PowerShell and Git Bash all hand PowerShell the same text.
    expect(command.split('"')).toHaveLength(3);
    // And the darwin/linux twin is untouched by any of it.
    expect(hookCommand(PORT, 'darwin')).toContain(`-H 'Content-Type: application/json' --data-binary @-`);
  });

  it('carries the port it is given', () => {
    expect(hookCommand(47_813, 'darwin')).toContain('127.0.0.1:47813');
    expect(hookCommand(47_813, 'win32')).toContain('127.0.0.1:47813');
  });
});

/**
 * The same rule on values already read: what the app's own Install passes,
 * from its store, and what `resolveHookPort` passes from the file. Split out
 * of `index.ts` so the app's half has a test at all.
 */
describe('hookInstallPort', () => {
  it('prefers the bound port, then the preferred one, then the default', () => {
    expect(hookInstallPort(47_813, 47_811)).toBe(47_813);
    expect(hookInstallPort(null, 47_900)).toBe(47_900);
    expect(hookInstallPort(undefined, undefined)).toBe(DEFAULT_HOOK_PORT);
  });

  it('skips a value no server could have bound', () => {
    expect(hookInstallPort(80, 47_900)).toBe(47_900);
    expect(hookInstallPort(70_000, 1.5)).toBe(DEFAULT_HOOK_PORT);
    expect(hookInstallPort('47813', null)).toBe(DEFAULT_HOOK_PORT);
  });
});

/**
 * A launch that bound no port. When the listener could bind none of its ports, it
 * stores `hookPortActual: null` so an earlier run's port is not reused — and
 * the rule above then fell through to the *preferred* port, which is exactly
 * the one that was taken. An Install from the app wrote a hook aimed at a port
 * Walder did not open, so every event (prompts included) went to whichever
 * program held it. The app knows better than the store: its own listener says
 * what this launch bound.
 */
describe('inAppHookPort', () => {
  it('has no port to write when this launch bound nothing', () => {
    expect(inAppHookPort({ port: null }, null, 47_811)).toBeNull();
    // Even with an earlier run's port still stored.
    expect(inAppHookPort({ port: null }, 47_812, 47_811)).toBeNull();
  });

  it('writes the port the listener bound', () => {
    expect(inAppHookPort({ port: 47_813 }, 47_813, 47_811)).toBe(47_813);
  });

  it('falls back to the stored rule before the listener has started', () => {
    expect(inAppHookPort(null, 47_812, 47_811)).toBe(47_812);
    expect(inAppHookPort(null, null, 47_900)).toBe(47_900);
    expect(inAppHookPort(null, undefined, undefined)).toBe(DEFAULT_HOOK_PORT);
  });
});

/**
 * Reading the port out of Walder's own settings file.
 *
 * The bug this closes: the listener walks to `hookPort + 1` when the preferred
 * port is taken and records that as `hookPortActual`, so an installer that
 * assumed the default wrote a hook pointing at a port nothing was listening on —
 * a hook that looks installed and does nothing.
 */
describe('resolveHookPort', () => {
  async function tempStore(contents?: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'walder-store-'));
    const path = join(dir, 'walder.json');
    if (contents !== undefined) await writeFile(path, contents, 'utf8');
    return path;
  }

  it('prefers the port actually bound', async () => {
    const path = await tempStore(JSON.stringify({ hookPort: 47_811, hookPortActual: 47_813 }));
    expect(await resolveHookPort(path)).toBe(47_813);
  });

  it('falls back to the preferred port when nothing has bound yet', async () => {
    const path = await tempStore(JSON.stringify({ hookPort: 47_900, hookPortActual: null }));
    expect(await resolveHookPort(path)).toBe(47_900);
  });

  it('falls back to the default on a missing, empty or corrupt file', async () => {
    expect(await resolveHookPort(await tempStore())).toBe(DEFAULT_HOOK_PORT);
    expect(await resolveHookPort(await tempStore('{ not json'))).toBe(DEFAULT_HOOK_PORT);
    expect(await resolveHookPort(await tempStore('[]'))).toBe(DEFAULT_HOOK_PORT);
    expect(await resolveHookPort(await tempStore('{}'))).toBe(DEFAULT_HOOK_PORT);
  });

  // A file re-saved by a BOM-writing Windows tool: the store reads it, so must this.
  it('reads a settings file that starts with a byte-order mark', async () => {
    const path = await tempStore(`\uFEFF${JSON.stringify({ hookPort: 47_900 })}`);
    expect(await resolveHookPort(path)).toBe(47_900);
  });

  it('ignores values outside the range a listener could have bound', async () => {
    const path = await tempStore(
      JSON.stringify({ hookPort: 47_811, hookPortActual: 80, extra: 1 })
    );
    // 80 is privileged; the listener starts at 1024, so it cannot be ours.
    expect(await resolveHookPort(path)).toBe(47_811);

    const junk = await tempStore(
      JSON.stringify({ hookPort: 'nope', hookPortActual: 70_000 })
    );
    expect(await resolveHookPort(junk)).toBe(DEFAULT_HOOK_PORT);
  });
});

describe('walderStorePath', () => {
  it('is electron-store’s own userData location, per platform', () => {
    expect(walderStorePath('darwin', {}, '/Users/someone')).toBe(
      native('/Users/someone/Library/Application Support/walder/walder.json')
    );
    expect(walderStorePath('win32', { APPDATA: 'C:\\Users\\someone\\AppData\\Roaming' }, 'C:\\Users\\someone')).toBe(
      join('C:\\Users\\someone\\AppData\\Roaming', 'walder', 'walder.json')
    );
    expect(walderStorePath('linux', {}, '/home/someone')).toBe(
      native('/home/someone/.config/walder/walder.json')
    );
  });

  it('honours XDG_CONFIG_HOME, and APPDATA’s absence', () => {
    expect(walderStorePath('linux', { XDG_CONFIG_HOME: '/xdg' }, '/home/someone')).toBe(
      native('/xdg/walder/walder.json')
    );
    expect(walderStorePath('win32', {}, '/home/someone')).toBe(
      join('/home/someone', 'AppData', 'Roaming', 'walder', 'walder.json')
    );
  });
});

/**
 * Reading back what is installed — the question the app could not ask before
 * 0.2.5, and the reason the owner's dog sat silent for days with a healthy
 * listener, a stored port and no hooks in the file at all.
 *
 * Every failure has to be `null` rather than a throw: this is read at launch
 * *and* on every tray menu build, and a settings file somebody hand-edited into
 * nonsense must cost a status line, not the menu.
 */
describe('installedHookPort', () => {
  async function tempSettings(contents?: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'walder-claude-'));
    const path = join(dir, 'settings.json');
    if (contents !== undefined) await writeFile(path, contents, 'utf8');
    return path;
  }

  it('reads the port out of an installed hook', async () => {
    const { settings } = mergeHooks({}, PORT, 'darwin');
    const path = await tempSettings(JSON.stringify(settings));
    expect(installedHookPort(path)).toBe(PORT);
  });

  it('reports the stale port when the listener has moved on', async () => {
    const { settings } = mergeHooks({}, PORT + 2, 'darwin');
    const path = await tempSettings(JSON.stringify(settings));
    // The mismatch with the bound port is what `index.ts` turns into
    // "Reinstall Claude Code hooks".
    expect(installedHookPort(path)).toBe(PORT + 2);
  });

  it('finds a hook installed under only one of the four events', async () => {
    // What a half-removed (or hand-edited) file looks like: Claude Code still
    // reports a wait, and nothing else.
    const { settings } = mergeHooks({}, PORT, 'darwin');
    const hooks = settings['hooks'] as Record<string, unknown>;
    const path = await tempSettings(
      JSON.stringify({ hooks: { Notification: hooks['Notification'] } })
    );
    expect(installedHookPort(path)).toBe(PORT);
  });

  it('still reads a file written before PostToolUse joined the list', async () => {
    /*
     * 0.2.7 added a fourth entry, and every install out there has three.
     * "Installed" has to keep meaning what it meant, or the tray would tell
     * everyone who upgraded that their working hooks are missing — and the
     * hooks *are* working, they are just one event short. `Stop` carries the
     * marker in both shapes, so the first-match walk answers either way.
     */
    const { settings } = mergeHooks({}, PORT, 'darwin');
    const hooks = settings['hooks'] as Record<string, unknown>;
    const old = {
      hooks: {
        Stop: hooks['Stop'],
        Notification: hooks['Notification'],
        UserPromptSubmit: hooks['UserPromptSubmit']
      }
    };
    expect(Object.keys(old.hooks)).toHaveLength(3);
    expect(installedHookPort(await tempSettings(JSON.stringify(old)))).toBe(PORT);
  });

  it('is null when the file is missing, empty, or not ours', async () => {
    expect(installedHookPort(await tempSettings())).toBeNull();
    expect(installedHookPort(await tempSettings('{}'))).toBeNull();
    // The owner's real file on 2026-09-15: three hooks, none of them Walder's.
    expect(
      installedHookPort(
        await tempSettings(
          JSON.stringify({
            hooks: {
              Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }],
              UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo hi' }] }]
            }
          })
        )
      )
    ).toBeNull();
  });

  it('is null rather than a throw for every shape it cannot read', async () => {
    for (const contents of [
      '{ not json',
      '[]',
      'null',
      JSON.stringify({ hooks: 'off' }),
      JSON.stringify({ hooks: { Stop: 'off' } }),
      JSON.stringify({ hooks: { Stop: [{ hooks: 'off' }] } }),
      // Ours by the marker, but with no URL a port can be read out of.
      JSON.stringify({
        hooks: { Stop: [{ hooks: [{ type: 'command', command: `true # ${HOOK_MARKER}` }] }] }
      }),
      // A port outside the range a listener could have bound.
      JSON.stringify({
        hooks: {
          Stop: [
            { hooks: [{ type: 'command', command: `curl http://127.0.0.1:80/event # ${HOOK_MARKER}` }] }
          ]
        }
      })
    ]) {
      expect(installedHookPort(await tempSettings(contents)), contents).toBeNull();
    }
  });

  it('defaults to the real settings path', () => {
    // No assertion on the value — the machine running the tests may or may not
    // have hooks installed. What is pinned is that the default argument is a
    // path and the call cannot throw.
    expect(() => installedHookPort()).not.toThrow();
  });
});

/**
 * The tray could not tell an old hook command from a new one (2026-11-19): both
 * read "installed (port N)". "Out of date" is now "Install would change it".
 */
describe('installedHooksOutdated', () => {
  async function tempSettings(contents: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'walder-claude-'));
    const path = join(dir, 'settings.json');
    await writeFile(path, contents, 'utf8');
    return path;
  }

  it.each(['darwin', 'win32'] as const)('reads current right after an install on %s', async (platform) => {
    const path = await tempSettings('{}');
    await applyHooks({ port: PORT, settingsPath: path, platform });
    expect(installedHooksOutdated(PORT, path, platform)).toBe(false);
  });

  // A hand-edited settings.json saved with a byte-order mark: the probes, the
  // installer and the tray must all read it, or they disagree about what is there.
  it('reads hooks in a file that starts with a byte-order mark', async () => {
    const { settings } = mergeHooks({ model: 'opus' }, PORT, 'darwin');
    const path = await tempSettings(`\uFEFF${JSON.stringify(settings)}`);
    expect(installedHookPort(path)).toBe(PORT);
    expect(installedHooksOutdated(PORT, path, 'darwin')).toBe(false);
  });

  it.each([
    { file: 'a plain file', bom: '' },
    { file: 'a file that starts with a byte-order mark', bom: '\uFEFF' }
  ])('reads out of date for a command an older Walder wrote, in $file', async ({ bom }) => {
    // The pre-2026-11-13 POSIX command: no `--noproxy`, same marker and port.
    const old = `curl -s -m 1 -X POST -H 'Content-Type: application/json' --data-binary @- http://127.0.0.1:${PORT}/event >/dev/null 2>&1 || true # ${HOOK_MARKER}`;
    const { settings } = mergeHooks({}, PORT, 'darwin');
    const hooks = settings['hooks'] as Record<string, Array<{ hooks: Array<{ command: string }> }>>;
    for (const groups of Object.values(hooks)) {
      for (const group of groups) for (const hook of group.hooks) hook.command = old;
    }
    const path = await tempSettings(`${bom}${JSON.stringify(settings)}`);
    expect(installedHookPort(path)).toBe(PORT);
    expect(installedHooksOutdated(PORT, path, 'darwin')).toBe(true);
  });

  it('reads out of date for an install from before PostToolUse', async () => {
    const { settings } = mergeHooks({}, PORT, 'darwin');
    const hooks = settings['hooks'] as Record<string, unknown>;
    const { PostToolUse: _dropped, ...older } = hooks;
    const path = await tempSettings(JSON.stringify({ hooks: older }));
    expect(installedHooksOutdated(PORT, path, 'darwin')).toBe(true);
  });

  it('is false, not a throw, for a file it cannot read', async () => {
    expect(installedHooksOutdated(PORT, join(tmpdir(), 'walder-nope', 'settings.json'))).toBe(false);
    expect(installedHooksOutdated(PORT, await tempSettings('{ not json'))).toBe(false);
  });
});

describe('mergeHooks', () => {
  it('installs one command hook per event, in Claude Code’s schema', () => {
    const { settings, changed, touched } = mergeHooks({}, PORT, 'darwin');
    expect(changed).toBe(true);
    expect(touched).toEqual([...HOOK_EVENTS]);
    // Four since 0.2.7. `PostToolUse` is the one that says an approved command
    // has run, which is the only thing either tool sends when the owner
    // unblocks a session without typing anything.
    expect([...HOOK_EVENTS]).toEqual(['Stop', 'Notification', 'UserPromptSubmit', 'PostToolUse']);

    for (const event of HOOK_EVENTS) {
      const groups = (settings['hooks'] as Record<string, unknown>)[event] as unknown[];
      expect(groups, event).toHaveLength(1);
      const group = groups[0] as Record<string, unknown>;
      // No matcher — on `PostToolUse` too, which *is* a tool event: Walder
      // wants it for every tool, and which command ran is none of his business.
      expect(group['matcher']).toBeUndefined();
      expect(ourHook(settings, event)).toEqual({
        type: 'command',
        command: hookCommand(PORT, 'darwin'),
        timeout: HOOK_TIMEOUT_S,
        async: true
      });
    }
  });

  it('is idempotent: a second merge adds nothing', () => {
    const first = mergeHooks({}, PORT, 'darwin');
    const second = mergeHooks(first.settings, PORT, 'darwin');
    expect(second.changed).toBe(false);
    expect(second.settings).toEqual(first.settings);

    const groups = (second.settings['hooks'] as Record<string, unknown>)['Stop'] as unknown[];
    expect(groups).toHaveLength(1);
  });

  it('upgrades a pre-async install to async in place, touching nothing else', () => {
    const sync = { type: 'command', command: hookCommand(PORT, 'darwin'), timeout: HOOK_TIMEOUT_S };
    const other = { type: 'command', command: 'say done' };
    const before = {
      model: 'opus',
      hooks: {
        Stop: [{ hooks: [other, sync] }],
        Notification: [{ hooks: [sync] }],
        UserPromptSubmit: [{ hooks: [sync] }],
        PreToolUse: [{ matcher: 'Bash', hooks: [other] }]
      }
    };
    const upgraded = mergeHooks(before, PORT, 'darwin');
    expect(upgraded.changed).toBe(true);
    expect(upgraded.settings).toEqual({
      model: 'opus',
      hooks: {
        Stop: [{ hooks: [other, { ...sync, async: true }] }],
        Notification: [{ hooks: [{ ...sync, async: true }] }],
        UserPromptSubmit: [{ hooks: [{ ...sync, async: true }] }],
        PreToolUse: [{ matcher: 'Bash', hooks: [other] }],
        PostToolUse: [{ hooks: [{ ...sync, async: true }] }]
      }
    });
    // Re-running is a no-op, and removal still finds every async entry.
    expect(mergeHooks(upgraded.settings, PORT, 'darwin').changed).toBe(false);
    expect(removeHooks(upgraded.settings).settings).toEqual({
      model: 'opus',
      hooks: { Stop: [{ hooks: [other] }], PreToolUse: [{ matcher: 'Bash', hooks: [other] }] }
    });
  });

  it('updates in place when the port has moved', () => {
    const first = mergeHooks({}, PORT, 'darwin');
    const moved = mergeHooks(first.settings, PORT + 2, 'darwin');
    expect(moved.changed).toBe(true);
    const groups = (moved.settings['hooks'] as Record<string, unknown>)['Stop'] as unknown[];
    expect(groups).toHaveLength(1);
    expect(ourHook(moved.settings, 'Stop')?.['command']).toContain('47813');
  });

  it('preserves unknown top-level keys and other events', () => {
    const before = {
      model: 'opus',
      env: { FOO: 'bar' },
      permissions: { allow: ['Bash(ls:*)'] },
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }]
      }
    };
    const { settings } = mergeHooks(before, PORT, 'darwin');
    expect(settings['model']).toBe('opus');
    expect(settings['env']).toEqual({ FOO: 'bar' });
    expect(settings['permissions']).toEqual({ allow: ['Bash(ls:*)'] });
    expect((settings['hooks'] as Record<string, unknown>)['PreToolUse']).toEqual(
      before.hooks.PreToolUse
    );
  });

  it('appends beside somebody else’s hook on the same event', () => {
    const before = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] }
    };
    const { settings } = mergeHooks(before, PORT, 'darwin');
    const groups = (settings['hooks'] as Record<string, unknown>)['Stop'] as unknown[];
    expect(groups).toHaveLength(2);
    expect(groups[0]).toEqual(before.hooks.Stop[0]);
    expect(ourHook(settings, 'Stop')).toBeDefined();
  });

  it('finds and updates our hook inside a shared matcher group', () => {
    const shared = mergeHooks(
      {
        hooks: {
          Stop: [
            {
              hooks: [
                { type: 'command', command: 'say done' },
                { type: 'command', command: `old --thing # ${HOOK_MARKER}` }
              ]
            }
          ]
        }
      },
      PORT,
      'darwin'
    );
    const groups = (shared.settings['hooks'] as Record<string, unknown>)['Stop'] as unknown[];
    expect(groups).toHaveLength(1);
    const inner = (groups[0] as { hooks: unknown[] }).hooks;
    expect(inner).toHaveLength(2);
    // The neighbour is untouched; ours is refreshed.
    expect(inner[0]).toEqual({ type: 'command', command: 'say done' });
    expect((inner[1] as { command: string }).command).toBe(hookCommand(PORT, 'darwin'));
  });

  it('never mutates its input', () => {
    const before = { hooks: { Stop: [] } };
    const snapshot = JSON.stringify(before);
    mergeHooks(before, PORT, 'darwin');
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it('starts from scratch on a file that is not an object', () => {
    for (const junk of [null, undefined, [], 'nope', 7]) {
      const { settings, changed } = mergeHooks(junk, PORT, 'darwin');
      expect(changed).toBe(true);
      expect(ourHook(settings, 'Stop')).toBeDefined();
    }
  });

  /**
   * The difference between "there is nothing to preserve" and "there is
   * something here we do not understand".
   *
   * A whole file that is not an object carries no settings, so replacing it
   * loses nothing. A `hooks` key of the wrong shape is the opposite: it is
   * something the owner (or a future Claude Code) put there, and the earlier
   * code coerced it to `{}`/`[]` and wrote the result back — silently deleting
   * it. Refusing costs one dialog; coercing costs a setting.
   */
  it('refuses a "hooks" key that is not an object, instead of discarding it', () => {
    for (const junk of ['off', 42, [], null, true]) {
      const before = { model: 'opus', hooks: junk };
      const result = mergeHooks(before, PORT, 'darwin');
      expect(result.changed, JSON.stringify(junk)).toBe(false);
      expect(result.touched).toEqual([]);
      expect(result.refused).toBeDefined();
      expect(result.refused).toContain('"hooks"');
      // The input comes back untouched — in particular `hooks` still holds it.
      expect(result.settings['hooks']).toEqual(junk);
      expect(result.settings['model']).toBe('opus');
    }
  });

  it('refuses a hooks.<Event> that is not an array, instead of discarding it', () => {
    for (const junk of [{ matcher: 'x' }, 'curl', 7, null]) {
      const before = {
        hooks: {
          Stop: junk,
          PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }]
        }
      };
      const result = mergeHooks(before, PORT, 'darwin');
      expect(result.changed, JSON.stringify(junk)).toBe(false);
      expect(result.refused).toContain('"hooks.Stop"');
      // Nothing was written for the *other* two events either: a partial
      // install is worse than none, because the owner cannot tell which
      // happened.
      expect(result.settings).toEqual(before);
    }
  });

  it('still installs when a hooks.<Event> we do not touch is malformed', () => {
    // Only the three events we write to are checked; a broken `PreToolUse`
    // belongs to somebody else and is carried through as-is.
    const before = { hooks: { PreToolUse: 'not a list' } };
    const result = mergeHooks(before, PORT, 'darwin');
    expect(result.changed).toBe(true);
    expect(result.refused).toBeUndefined();
    expect((result.settings['hooks'] as Record<string, unknown>)['PreToolUse']).toBe('not a list');
    expect(ourHook(result.settings, 'Stop')).toBeDefined();
  });
});

describe('removeHooks', () => {
  it('takes ours out and leaves nothing behind', () => {
    const installed = mergeHooks({ model: 'opus' }, PORT, 'darwin');
    const { settings, changed, touched } = removeHooks(installed.settings);
    expect(changed).toBe(true);
    expect(touched.sort()).toEqual([...HOOK_EVENTS].sort());
    // The whole `hooks` key goes, because it held only ours.
    expect(settings).toEqual({ model: 'opus' });
  });

  it('leaves other people’s hooks in place', () => {
    const before = {
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }],
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }]
      }
    };
    const installed = mergeHooks(before, PORT, 'darwin');
    const { settings } = removeHooks(installed.settings);
    expect(settings).toEqual(before);
  });

  it('leaves a neighbour inside a shared group', () => {
    const before = {
      hooks: {
        Stop: [
          {
            hooks: [
              { type: 'command', command: 'say done' },
              { type: 'command', command: `x # ${HOOK_MARKER}` }
            ]
          }
        ]
      }
    };
    const { settings, changed } = removeHooks(before);
    expect(changed).toBe(true);
    expect(settings).toEqual({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] }
    });
  });

  it('is a no-op on a file with no Walder hooks', () => {
    const before = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } };
    const { changed, settings } = removeHooks(before);
    expect(changed).toBe(false);
    expect(settings).toEqual(before);
    expect(removeHooks({}).changed).toBe(false);
    expect(removeHooks(null).changed).toBe(false);
  });

  it('round-trips: install then remove returns the original', () => {
    const before = { model: 'opus', hooks: { PreToolUse: [{ hooks: [] }] } };
    const installed = mergeHooks(before, PORT, 'darwin');
    expect(removeHooks(installed.settings).settings).toEqual(before);
  });
});

describe('applyHooks (on disk)', () => {
  async function tempSettings(contents?: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'walder-hooks-'));
    const path = join(dir, 'settings.json');
    if (contents !== undefined) await writeFile(path, contents, 'utf8');
    return path;
  }

  it.each([
    { file: 'settings.json', cleanupFails: false },
    { file: 'hooks.json', cleanupFails: false },
    { file: 'settings.json', cleanupFails: true }
  ])('handles a partial temp write for $file (cleanup fails: $cleanupFails)', async ({ file, cleanupFails }) => {
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const dir = await mkdtemp(join(tmpdir(), 'walder-hooks-'));
    const path = join(dir, file);
    const original = '{"hooks":{}}\n';
    await fs.writeFile(path, original, 'utf8');
    const failure = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    const tempName = `${file}.walder-tmp-${process.pid}`;

    try {
      vi.mocked(writeFile).mockImplementationOnce(async (target) => {
        expect(target).toBe(join(await fs.realpath(dir), tempName));
        await fs.writeFile(target, '{', 'utf8');
        throw failure;
      });
      if (cleanupFails) vi.mocked(rm).mockRejectedValueOnce(new Error('cleanup failed'));

      const install = file === 'hooks.json'
        ? applyCodexHooks({ port: PORT, hooksPath: path })
        : applyHooks({ port: PORT, settingsPath: path });
      await expect(install).rejects.toBe(failure);
      expect(await readFile(path, 'utf8')).toBe(original);
      expect((await readdir(dir)).sort()).toEqual(cleanupFails ? [file, tempName] : [file]);
      if (cleanupFails) expect(rm).toHaveBeenCalledWith(join(await fs.realpath(dir), tempName), { force: true });
    } finally {
      vi.mocked(writeFile).mockReset();
      vi.mocked(rm).mockReset();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('installs into a file that starts with a byte-order mark, keeping its keys and backing it up as it was', async () => {
    const original = `\uFEFF${JSON.stringify({ model: 'opus', env: { A: '1' } })}`;
    const path = await tempSettings(original);
    const outcome = await applyHooks({ port: PORT, settingsPath: path, platform: 'darwin' });
    expect(outcome.changed).toBe(true);
    const written = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    expect(written['model']).toBe('opus');
    expect(written['env']).toEqual({ A: '1' });
    expect(installedHookPort(path)).toBe(PORT);
    expect(await readFile(outcome.backupPath as string, 'utf8')).toBe(original);
  });

  it('creates the file when there is none, with no backup to make', async () => {
    const path = await tempSettings();
    const outcome = await applyHooks({ port: PORT, settingsPath: path, platform: 'darwin' });
    expect(outcome.changed).toBe(true);
    expect(outcome.backupPath).toBeNull();

    const written = await readFile(path, 'utf8');
    // Two-space indent, as Claude Code writes it.
    expect(written).toContain('\n  "hooks": {');
    expect(ourHook(JSON.parse(written) as Record<string, unknown>, 'Stop')).toBeDefined();
  });

  it('backs the original up before the first change', async () => {
    const path = await tempSettings('{\n  "model": "opus"\n}\n');
    const outcome = await applyHooks({ port: PORT, settingsPath: path, platform: 'darwin' });
    expect(outcome.backupPath).not.toBeNull();

    const backup = await readFile(outcome.backupPath as string, 'utf8');
    expect(backup).toBe('{\n  "model": "opus"\n}\n');
    expect((await readdir(join(path, '..'))).some((f) => f.includes('walder-backup'))).toBe(true);
  });

  // 2026-11-13: an owner who tightened settings.json to 0600 kept a 0644 file
  // (and a 0644 backup) after Install. POSIX modes only, so not on Windows.
  it.skipIf(process.platform === 'win32')('keeps the original file mode on the file and its backup', async () => {
    const path = await tempSettings('{}\n');
    await chmod(path, 0o600);
    const outcome = await applyHooks({ port: PORT, settingsPath: path, platform: 'darwin' });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(outcome.backupPath as string)).mode & 0o777).toBe(0o600);
  });

  // 2026-11-13: the rename used to replace a symlinked settings file (a dotfiles
  // repo) with a regular file, leaving the real one stale.
  it.skipIf(process.platform === 'win32')('writes through a symlinked settings file', async () => {
    const real = await tempSettings('{}\n');
    const link = join(await mkdtemp(join(tmpdir(), 'walder-hooks-link-')), 'settings.json');
    await symlink(real, link);
    const outcome = await applyHooks({ port: PORT, settingsPath: link, platform: 'darwin' });
    expect(outcome.path).toBe(link);
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(ourHook(JSON.parse(await readFile(real, 'utf8')) as Record<string, unknown>, 'Stop')).toBeDefined();
  });

  it('writes nothing on a second run', async () => {
    const path = await tempSettings();
    await applyHooks({ port: PORT, settingsPath: path, platform: 'darwin' });
    const after = await readFile(path, 'utf8');

    const second = await applyHooks({ port: PORT, settingsPath: path, platform: 'darwin' });
    expect(second.changed).toBe(false);
    expect(second.backupPath).toBeNull();
    expect(second.summary).toContain('Already installed');
    expect(await readFile(path, 'utf8')).toBe(after);
  });

  it('removes cleanly', async () => {
    const path = await tempSettings('{"model":"opus"}');
    await applyHooks({ port: PORT, settingsPath: path, platform: 'darwin' });
    const outcome = await applyHooks({
      port: PORT,
      settingsPath: path,
      platform: 'darwin',
      remove: true
    });
    expect(outcome.changed).toBe(true);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ model: 'opus' });
  });

  /**
   * The one case where refusing is the only safe answer: rewriting a file we
   * cannot parse would silently delete everything the owner had in it.
   */
  it('refuses to touch a settings file it cannot parse', async () => {
    const path = await tempSettings('{ this is not json');
    const outcome = await applyHooks({ port: PORT, settingsPath: path, platform: 'darwin' });
    expect(outcome.changed).toBe(false);
    expect(outcome.summary).toContain('not valid JSON');
    expect(await readFile(path, 'utf8')).toBe('{ this is not json');
  });

  // Audit H1 (2026-11): any read error used to count as "no file", so an
  // unreadable settings.json was replaced by one holding only Walder's hooks.
  const unreadable = process.platform === 'win32' || process.getuid?.() === 0;
  for (const remove of [false, true]) {
    it.skipIf(unreadable)(`refuses to ${remove ? 'remove from' : 'install into'} a settings file it cannot read`, async () => {
      const path = await tempSettings('{"model":"opus"}');
      if (remove) await applyHooks({ port: PORT, settingsPath: path, platform: 'darwin' });
      const before = await readFile(path, 'utf8');
      const filesBefore = await readdir(join(path, '..'));
      await chmod(path, 0o000);
      try {
        const outcome = await applyHooks({ port: PORT, settingsPath: path, platform: 'darwin', remove });
        expect(outcome.changed).toBe(false);
        expect(outcome.backupPath).toBeNull();
        expect(outcome.summary).toContain('EACCES');
      } finally {
        await chmod(path, 0o600);
      }
      expect(await readFile(path, 'utf8')).toBe(before);
      expect(await readdir(join(path, '..'))).toEqual(filesBefore);
    });
  }

  /** The same refusal, one level in: a `hooks` key of the wrong shape. */
  it('refuses a malformed hooks key, and leaves the file and directory alone', async () => {
    const path = await tempSettings('{"model":"opus","hooks":"off"}');
    const outcome = await applyHooks({ port: PORT, settingsPath: path, platform: 'darwin' });
    expect(outcome.changed).toBe(false);
    expect(outcome.backupPath).toBeNull();
    expect(outcome.summary).toContain('"hooks"');
    expect(outcome.summary).toContain('Nothing was changed');
    expect(await readFile(path, 'utf8')).toBe('{"model":"opus","hooks":"off"}');
    // No backup and no temp file left behind by a refusal.
    expect((await readdir(join(path, '..')))).toEqual(['settings.json']);
  });

  /**
   * Write order: the temp file is renamed over the original *last*, so a failure
   * anywhere earlier leaves `settings.json` exactly as it was — and no temp file
   * survives a successful run.
   */
  it('leaves no temp file behind, and the backup names the untouched original', async () => {
    const path = await tempSettings('{\n  "model": "opus"\n}\n');
    const outcome = await applyHooks({ port: PORT, settingsPath: path, platform: 'darwin' });
    expect(outcome.changed).toBe(true);

    const files = (await readdir(join(path, '..'))).sort();
    expect(files.filter((f) => f.includes('walder-tmp'))).toEqual([]);
    expect(files.filter((f) => f.includes('walder-backup'))).toHaveLength(1);
    expect(await readFile(outcome.backupPath as string, 'utf8')).toBe('{\n  "model": "opus"\n}\n');
    expect(ourHook(JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>, 'Stop')).toBeDefined();
  });

  /**
   * QA row 7.8's fix changes the Windows string, so an owner who installed
   * before it still has the exit-1 command on disk. The next Install has to
   * replace it in place — same marker, same port, so it is found and rewritten
   * rather than appended beside — and the run after that has nothing to do.
   */
  it('upgrades a pre-exit-0 Windows install in place (QA row 7.8)', async () => {
    const before =
      `powershell -NoProfile -Command "try { Invoke-RestMethod -Uri http://127.0.0.1:${PORT}/event ` +
      `-Method Post -ContentType 'application/json' -Body ([Console]::In.ReadToEnd()) ` +
      `-TimeoutSec 1 | Out-Null } catch {} # ${HOOK_MARKER}"`;
    const old = { type: 'command', command: before, timeout: HOOK_TIMEOUT_S, async: true };
    const other = { type: 'command', command: 'say done' };
    const path = await tempSettings(
      JSON.stringify({
        model: 'opus',
        hooks: Object.fromEntries(
          HOOK_EVENTS.map((event) => [event, [{ hooks: event === 'Stop' ? [other, old] : [old] }]])
        )
      })
    );
    // The old string is still read as ours, on the right port.
    expect(installedHookPort(path)).toBe(PORT);

    const outcome = await applyHooks({ port: PORT, settingsPath: path, platform: 'win32' });
    expect(outcome.changed).toBe(true);

    const settings = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    const marked = HOOK_EVENTS.flatMap((event) =>
      (((settings['hooks'] as Record<string, unknown>)[event] as unknown[]) ?? []).flatMap(
        (group) => ((group as { hooks: unknown[] }).hooks as { command?: string }[])
      )
    ).filter((hook) => typeof hook.command === 'string' && hook.command.includes(HOOK_MARKER));
    // Replaced, not appended: still exactly one of ours per event.
    expect(marked).toHaveLength(HOOK_EVENTS.length);
    for (const hook of marked) expect(hook.command).toBe(hookCommand(PORT, 'win32'));
    // The neighbour in the shared Stop group and the unknown key both survive.
    expect(settings['model']).toBe('opus');
    expect(((settings['hooks'] as Record<string, unknown>)['Stop'] as { hooks: unknown[] }[])[0]?.hooks[0]).toEqual(
      other
    );
    expect(installedHookPort(path)).toBe(PORT);

    const second = await applyHooks({ port: PORT, settingsPath: path, platform: 'win32' });
    expect(second.changed).toBe(false);
    expect(second.summary).toContain('is up to date');
  });

  /**
   * Windows audit W3: an install from 0.2.9 carries the console-text command
   * (exit 0, but `[Console]::In.ReadToEnd()` and a Latin-1 body). It is still
   * read as ours on the right port, and the next Install rewrites it in place
   * to the UTF-8 command — the only way an existing owner gets the fix, since
   * Walder never touches `settings.json` on its own.
   */
  it('upgrades a console-text (0.2.9) Windows install in place (W3)', async () => {
    const before =
      `powershell -NoProfile -Command "try { Invoke-RestMethod -Uri http://127.0.0.1:${PORT}/event ` +
      `-Method Post -ContentType 'application/json' -Body ([Console]::In.ReadToEnd()) ` +
      `-TimeoutSec 1 | Out-Null } catch {}; exit 0 # ${HOOK_MARKER}"`;
    const old = { type: 'command', command: before, timeout: HOOK_TIMEOUT_S, async: true };
    const path = await tempSettings(
      JSON.stringify({ hooks: Object.fromEntries(HOOK_EVENTS.map((event) => [event, [{ hooks: [old] }]])) })
    );
    expect(installedHookPort(path)).toBe(PORT);

    const outcome = await applyHooks({ port: PORT, settingsPath: path, platform: 'win32' });
    expect(outcome.changed).toBe(true);
    const settings = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    for (const event of HOOK_EVENTS) {
      const hook = ourHook(settings, event);
      expect(hook?.['command']).toBe(hookCommand(PORT, 'win32'));
      // Replaced, not appended beside the old one.
      expect(((settings['hooks'] as Record<string, unknown>)[event] as { hooks: unknown[] }[]).flatMap((g) => g.hooks)).toHaveLength(1);
    }
    expect(JSON.stringify(settings)).not.toContain('[Console]::In.ReadToEnd()');
  });
});

/**
 * Windows QA row 7.1: the final rename lost a race with Claude Code, which had
 * `settings.json` open for a re-read, and failed with EPERM. The rename is now
 * retried on the three Windows sharing-violation codes — and on nothing else —
 * and the tests drive that with a fake rename that fails on cue (then hands
 * over to the real one) and a fake sleep that only records, so no test waits.
 */
describe('applyHooks: the rename retry (QA row 7.1)', () => {
  const ORIGINAL = '{\n  "model": "opus"\n}\n';

  async function tempSettings(contents: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'walder-hooks-retry-'));
    const path = join(dir, 'settings.json');
    await writeFile(path, contents, 'utf8');
    return path;
  }

  /** An error shaped like the one Node threw on the QA machine. */
  function fsError(code: string, from: string, to: string): NodeJS.ErrnoException {
    return Object.assign(new Error(`${code}: operation failed, rename '${from}' -> '${to}'`), {
      code,
      syscall: 'rename'
    });
  }

  /** A rename that throws `code` for its first `failures` calls, then really renames. */
  function flakyIo(code: string, failures: number): {
    io: RenameIo;
    renames: number;
    sleeps: number[];
  } {
    const state = { renames: 0, sleeps: [] as number[] };
    const io: RenameIo = {
      rename: async (from, to) => {
        state.renames += 1;
        if (state.renames <= failures) throw fsError(code, from, to);
        await rename(from, to);
      },
      sleep: async (ms) => {
        state.sleeps.push(ms);
      }
    };
    return Object.assign(state, { io });
  }

  it('succeeds when the rename fails twice with EPERM and then goes through', async () => {
    const path = await tempSettings(ORIGINAL);
    const fake = flakyIo('EPERM', 2);
    const outcome = await applyHooks({ port: PORT, settingsPath: path, platform: 'win32', io: fake.io });

    expect(outcome.changed).toBe(true);
    expect(outcome.summary).toContain('Installed Walder');
    expect(fake.renames).toBe(3);
    // A growing wait before each retry, and none after the success.
    expect(fake.sleeps).toEqual([RENAME_RETRY_STEP_MS, 2 * RENAME_RETRY_STEP_MS]);

    expect(outcome.backupPath).not.toBeNull();
    expect(await readFile(outcome.backupPath as string, 'utf8')).toBe(ORIGINAL);
    expect(ourHook(JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>, 'Stop')).toBeDefined();
    const files = await readdir(join(path, '..'));
    expect(files.filter((f) => f.includes('walder-tmp'))).toEqual([]);
  });

  it.each(['EBUSY', 'EACCES'])('retries %s the same way', async (code) => {
    const path = await tempSettings(ORIGINAL);
    const fake = flakyIo(code, 1);
    const outcome = await applyHooks({ port: PORT, settingsPath: path, platform: 'win32', io: fake.io });
    expect(outcome.changed).toBe(true);
    expect(fake.renames).toBe(2);
  });

  it('gives up after RENAME_ATTEMPTS with the same error, and leaves everything as it was', async () => {
    const path = await tempSettings(ORIGINAL);
    const fake = flakyIo('EPERM', Number.POSITIVE_INFINITY);

    await expect(
      applyHooks({ port: PORT, settingsPath: path, platform: 'win32', io: fake.io })
    ).rejects.toMatchObject({ code: 'EPERM', syscall: 'rename' });

    expect(fake.renames).toBe(RENAME_ATTEMPTS);
    // One wait between each pair of attempts, none after the last.
    expect(fake.sleeps).toHaveLength(RENAME_ATTEMPTS - 1);
    // The owner's file untouched, the temp file and the backup both cleaned up.
    expect(await readFile(path, 'utf8')).toBe(ORIGINAL);
    expect(await readdir(join(path, '..'))).toEqual(['settings.json']);
  });

  it.each(['ENOENT', 'EINVAL'])('does not retry %s', async (code) => {
    const path = await tempSettings(ORIGINAL);
    const fake = flakyIo(code, Number.POSITIVE_INFINITY);

    await expect(
      applyHooks({ port: PORT, settingsPath: path, platform: 'win32', io: fake.io })
    ).rejects.toMatchObject({ code });

    expect(fake.renames).toBe(1);
    expect(fake.sleeps).toEqual([]);
    expect(await readFile(path, 'utf8')).toBe(ORIGINAL);
    expect(await readdir(join(path, '..'))).toEqual(['settings.json']);
  });

  it('retries a removal the same way (row 7.9 shares the rename)', async () => {
    const path = await tempSettings(ORIGINAL);
    await applyHooks({ port: PORT, settingsPath: path, platform: 'win32' });
    const fake = flakyIo('EPERM', 2);
    const outcome = await applyHooks({
      port: PORT,
      settingsPath: path,
      platform: 'win32',
      remove: true,
      io: fake.io
    });
    expect(outcome.changed).toBe(true);
    expect(fake.renames).toBe(3);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ model: 'opus' });
  });
});
