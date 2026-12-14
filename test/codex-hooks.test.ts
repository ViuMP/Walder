/**
 * The `~/.codex/hooks.json` merge.
 *
 * Almost everything here is `claude-hooks.ts`'s code reached through a different
 * door, and that is the point of the file: the tests pin the four things that
 * *are* Codex's — the path (including `$CODEX_HOME`), the event names, the
 * source header on the command, and the fact that none of the never-lose-a-
 * setting behaviour was lost on the way through. If a future edit copies the
 * merge instead of calling it, the "other people's hooks survive" cases below
 * are what notice.
 */
import { describe, expect, it } from 'vitest';
import { chmod, mkdtemp, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HOOK_MARKER,
  HOOK_TIMEOUT_S,
  RENAME_ATTEMPTS,
  RENAME_RETRY_STEP_MS,
  hookCommand
} from '../src/main/claude-hooks';
import {
  CODEX_HOOK_EVENTS,
  CODEX_SOURCE_HEADER,
  applyCodexHooks,
  codexHome,
  codexHooksPath,
  installedCodexHookPort,
  installedCodexHooksOutdated
} from '../src/main/codex-hooks';
import { native } from './support/host';

const PORT = 47_811;

type Json = Record<string, unknown>;

/** Our hook entry inside `hooks[event]`, or `undefined`. */
function ourHook(settings: Json, event: string): Json | undefined {
  const groups = (settings['hooks'] as Json | undefined)?.[event] as unknown[] | undefined;
  for (const group of groups ?? []) {
    for (const hook of (group as { hooks?: unknown[] }).hooks ?? []) {
      const command = (hook as { command?: unknown }).command;
      if (typeof command === 'string' && command.includes(HOOK_MARKER)) return hook as Json;
    }
  }
  return undefined;
}

async function tempHooks(contents?: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'walder-codex-'));
  const path = join(dir, 'hooks.json');
  if (contents !== undefined) await writeFile(path, contents, 'utf8');
  return path;
}

async function read(path: string): Promise<Json> {
  return JSON.parse(await readFile(path, 'utf8')) as Json;
}

describe('codexHome', () => {
  // Joined paths are expected in the host's spelling, because they are built
  // with the host's `path.join` (`test/support/host.ts`). `$CODEX_HOME` itself
  // is handed back exactly as the environment spelled it.
  it('is ~/.codex by default', () => {
    expect(codexHome({}, '/Users/someone')).toBe(native('/Users/someone/.codex'));
    expect(codexHooksPath({}, '/Users/someone')).toBe(native('/Users/someone/.codex/hooks.json'));
  });

  it('obeys $CODEX_HOME, which is how a second profile is kept apart', () => {
    expect(codexHome({ CODEX_HOME: '/tmp/cx' }, '/Users/someone')).toBe('/tmp/cx');
    expect(codexHooksPath({ CODEX_HOME: '/tmp/cx' }, '/Users/someone')).toBe(
      native('/tmp/cx/hooks.json')
    );
  });

  it('treats an exported-but-empty value as unset', () => {
    // `export CODEX_HOME=` leaves an empty string, and joining onto it would
    // install into `/hooks.json`.
    expect(codexHome({ CODEX_HOME: '' }, '/Users/someone')).toBe(native('/Users/someone/.codex'));
  });
});

describe('the Codex events', () => {
  it('replaces Notification with Codex’s approval event', () => {
    // `PermissionRequest` fires before Codex asks to run a command or apply a
    // patch. There is no Codex event for a plan-mode question at all — see the
    // note on `CODEX_HOOK_EVENTS`.
    expect(CODEX_HOOK_EVENTS).toEqual([
      'Stop',
      'PermissionRequest',
      'UserPromptSubmit',
      // 0.2.7: the event that says an approved command has *run*, which is
      // what lets the grace throw away a `PermissionRequest` Codex fired
      // without ever intending to ask.
      'PostToolUse'
    ]);
  });
});

describe('the command', () => {
  it('carries the source header, so the listener can name the tool', () => {
    const command = hookCommand(PORT, 'darwin', CODEX_SOURCE_HEADER);
    expect(command).toContain("-H 'X-Walder-Source: codex'");
    // And everything the Claude command does: stdin forwarded, never fatal,
    // marked as ours.
    expect(command).toContain('--data-binary @-');
    expect(command).toContain('--noproxy 127.0.0.1');
    expect(command).toContain(`http://127.0.0.1:${PORT}/event`);
    expect(command).toContain('|| true');
    expect(command).toContain(HOOK_MARKER);
  });

  it('adds the header to the PowerShell hashtable, and stays $-free', () => {
    const command = hookCommand(PORT, 'win32', CODEX_SOURCE_HEADER);
    expect(command).toContain("-Headers @{'X-Walder-Source'='codex'}");
    // W3: the UTF-8 byte read survives the header slot in front of it.
    expect(command).toContain('[IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)');
    expect(command).not.toContain('[Console]::In');
    expect(command).not.toContain('$');
    expect(command).toContain(HOOK_MARKER);
  });

  /** QA row 7.8, through the shared builder: Codex fails a non-zero hook too. */
  it('always exits 0 on Windows, with the marker still last, and the header kept', () => {
    const command = hookCommand(PORT, 'win32', CODEX_SOURCE_HEADER);
    expect(command.endsWith(`} catch {}; exit 0 # ${HOOK_MARKER}"`)).toBe(true);
    expect(command).toBe(
      `powershell -NoProfile -Command "try { Invoke-RestMethod -Uri http://127.0.0.1:47811/event ` +
        `-Method Post -ContentType 'application/json; charset=utf-8' -Headers @{'X-Walder-Source'='codex'} ` +
        `-Body ([Text.Encoding]::UTF8.GetBytes([IO.StreamReader]::new([Console]::OpenStandardInput(), ` +
        `[Text.Encoding]::UTF8).ReadToEnd())) -TimeoutSec 1 | Out-Null } catch {}; exit 0 # walder-hook"`
    );
    expect(hookCommand(PORT, 'darwin', CODEX_SOURCE_HEADER).endsWith(`|| true # ${HOOK_MARKER}`)).toBe(
      true
    );
  });
});

describe('applyCodexHooks (on disk)', () => {
  // Audit H1 (2026-11): an unreadable hooks.json was replaced, not refused.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'leaves a hooks.json it cannot read alone',
    async () => {
      const path = await tempHooks('{"hooks":{}}');
      await chmod(path, 0o000);
      try {
        const outcome = await applyCodexHooks({ port: PORT, hooksPath: path, platform: 'darwin' });
        expect(outcome.changed).toBe(false);
        expect(outcome.summary).toContain('EACCES');
      } finally {
        await chmod(path, 0o600);
      }
      expect(await readFile(path, 'utf8')).toBe('{"hooks":{}}');
    }
  );

  it('creates the file as { "hooks": … } when there is none', async () => {
    const path = await tempHooks();
    const outcome = await applyCodexHooks({ port: PORT, hooksPath: path, platform: 'darwin' });
    expect(outcome.changed).toBe(true);
    expect(outcome.backupPath).toBeNull();
    expect(outcome.touched).toEqual([...CODEX_HOOK_EVENTS]);
    expect(outcome.summary).toContain('Codex picks them up');

    const written = await read(path);
    expect(Object.keys(written)).toEqual(['hooks']);
    for (const event of CODEX_HOOK_EVENTS) {
      expect(ourHook(written, event), event).toEqual({
        type: 'command',
        command: hookCommand(PORT, 'darwin', CODEX_SOURCE_HEADER),
        timeout: HOOK_TIMEOUT_S
      });
    }
    // Claude Code's event is *not* written here: Codex would never fire it.
    expect(ourHook(written, 'Notification')).toBeUndefined();
    // Four of them since 0.2.7, not three.
    expect(Object.keys(written['hooks'] as object)).toHaveLength(4);
  });

  it('still reads a three-entry file, written before PostToolUse joined', async () => {
    // Every Codex install out there has three entries and works. Losing the
    // status line over the missing fourth would send the owner looking for a
    // break that is not there — and re-trusting hooks in Codex is manual.
    const path = await tempHooks();
    await applyCodexHooks({ port: PORT, hooksPath: path, platform: 'darwin' });
    const written = (await read(path))['hooks'] as Record<string, unknown>;
    const older = await tempHooks(
      JSON.stringify({
        hooks: {
          Stop: written['Stop'],
          PermissionRequest: written['PermissionRequest'],
          UserPromptSubmit: written['UserPromptSubmit']
        }
      })
    );
    expect(installedCodexHookPort(older)).toBe(PORT);
  });

  it('merges into a hooks.json that already has other hooks', async () => {
    const before = {
      hooks: {
        // Somebody else's hook on an event we also want, and a whole event we
        // do not touch.
        Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }],
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }]
      },
      // An unknown top-level key, which is the owner's and none of our business.
      notes: 'mine'
    };
    const path = await tempHooks(JSON.stringify(before, null, 2));
    await applyCodexHooks({ port: PORT, hooksPath: path, platform: 'darwin' });

    const after = await read(path);
    expect(after['notes']).toBe('mine');
    const hooks = after['hooks'] as Json;
    expect(hooks['PreToolUse']).toEqual(before.hooks.PreToolUse);
    const stop = hooks['Stop'] as unknown[];
    expect(stop).toHaveLength(2);
    expect(stop[0]).toEqual(before.hooks.Stop[0]);
    expect(ourHook(after, 'Stop')).toBeDefined();
  });

  it('is idempotent, and backs the original up before a real change', async () => {
    const path = await tempHooks(JSON.stringify({ notes: 'mine' }, null, 2));
    const first = await applyCodexHooks({ port: PORT, hooksPath: path, platform: 'darwin' });
    expect(first.backupPath).not.toBeNull();
    expect(await readFile(first.backupPath as string, 'utf8')).toBe(
      JSON.stringify({ notes: 'mine' }, null, 2)
    );
    const written = await readFile(path, 'utf8');

    const second = await applyCodexHooks({ port: PORT, hooksPath: path, platform: 'darwin' });
    expect(second.changed).toBe(false);
    expect(second.backupPath).toBeNull();
    expect(second.summary).toContain('Already installed');
    expect(await readFile(path, 'utf8')).toBe(written);
    // One backup from the first run, and no temp file from either.
    const files = await readdir(join(path, '..'));
    expect(files.filter((name) => name.includes('walder-backup'))).toHaveLength(1);
    expect(files.filter((name) => name.includes('walder-tmp'))).toEqual([]);
  });

  /** An install from before QA row 7.8's `; exit 0` is rewritten, not doubled. */
  it('upgrades a pre-exit-0 Windows install in place (QA row 7.8)', async () => {
    const before =
      `powershell -NoProfile -Command "try { Invoke-RestMethod -Uri http://127.0.0.1:${PORT}/event ` +
      `-Method Post -ContentType 'application/json' -Headers @{'X-Walder-Source'='codex'} ` +
      `-Body ([Console]::In.ReadToEnd()) -TimeoutSec 1 | Out-Null } catch {} # ${HOOK_MARKER}"`;
    const old = { type: 'command', command: before, timeout: HOOK_TIMEOUT_S };
    const path = await tempHooks(
      JSON.stringify({
        hooks: Object.fromEntries(CODEX_HOOK_EVENTS.map((event) => [event, [{ hooks: [old] }]]))
      })
    );
    expect(installedCodexHookPort(path)).toBe(PORT);

    const outcome = await applyCodexHooks({ port: PORT, hooksPath: path, platform: 'win32' });
    expect(outcome.changed).toBe(true);
    const written = await read(path);
    for (const event of CODEX_HOOK_EVENTS) {
      const groups = (written['hooks'] as Json)[event] as { hooks: unknown[] }[];
      // Replaced, not appended beside.
      expect(groups, event).toHaveLength(1);
      expect(groups[0]?.hooks, event).toEqual([
        { ...old, command: hookCommand(PORT, 'win32', CODEX_SOURCE_HEADER) }
      ]);
    }
    expect(installedCodexHookPort(path)).toBe(PORT);

    const second = await applyCodexHooks({ port: PORT, hooksPath: path, platform: 'win32' });
    expect(second.changed).toBe(false);
    expect(second.summary).toContain('is up to date');
  });

  it('removes only ours, and leaves the rest of the file as it was', async () => {
    const before = {
      notes: 'mine',
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] }
    };
    const path = await tempHooks(JSON.stringify(before));
    await applyCodexHooks({ port: PORT, hooksPath: path, platform: 'darwin' });

    const outcome = await applyCodexHooks({
      port: PORT,
      hooksPath: path,
      platform: 'darwin',
      remove: true
    });
    expect(outcome.changed).toBe(true);
    expect(await read(path)).toEqual(before);
    expect(installedCodexHookPort(path)).toBeNull();
  });

  /**
   * Windows QA row 7.1, for the Codex file: `hooks.json` is written by the same
   * `applyHooks`, so a running Codex holding it open for a moment gets the same
   * bounded rename retry — and a lock that never lets go the same honest
   * failure, with the file untouched and nothing left beside it.
   */
  it('retries the final rename on a Windows sharing violation, then gives up cleanly', async () => {
    const original = JSON.stringify({ notes: 'mine' });
    const path = await tempHooks(original);
    let renames = 0;
    const sleeps: number[] = [];
    const busy = (failures: number) => ({
      rename: async (from: string, to: string) => {
        renames += 1;
        if (renames <= failures) {
          throw Object.assign(new Error(`EBUSY: resource busy or locked, rename '${from}'`), {
            code: 'EBUSY'
          });
        }
        await rename(from, to);
      },
      sleep: async (ms: number) => {
        sleeps.push(ms);
      }
    });

    const outcome = await applyCodexHooks({
      port: PORT,
      hooksPath: path,
      platform: 'win32',
      io: busy(2)
    });
    expect(outcome.changed).toBe(true);
    expect(renames).toBe(3);
    expect(sleeps).toEqual([RENAME_RETRY_STEP_MS, 2 * RENAME_RETRY_STEP_MS]);
    expect(ourHook(await read(path), 'Stop')).toBeDefined();

    const stuck = await tempHooks(original);
    renames = 0;
    await expect(
      applyCodexHooks({
        port: PORT,
        hooksPath: stuck,
        platform: 'win32',
        io: busy(Number.POSITIVE_INFINITY)
      })
    ).rejects.toMatchObject({ code: 'EBUSY' });
    expect(renames).toBe(RENAME_ATTEMPTS);
    expect(await readFile(stuck, 'utf8')).toBe(original);
    expect(await readdir(join(stuck, '..'))).toEqual(['hooks.json']);
  });
});

describe('installedCodexHooksOutdated', () => {
  it.each(['darwin', 'win32'] as const)('reads current right after an install on %s', async (platform) => {
    const path = await tempHooks();
    await applyCodexHooks({ port: PORT, hooksPath: path, platform });
    expect(installedCodexHooksOutdated(PORT, path, platform)).toBe(false);
  });

  it.each([
    { file: 'a plain file', bom: '' },
    { file: 'a file that starts with a byte-order mark', bom: '\uFEFF' }
  ])('reads out of date when the command lacks the Codex header, in $file', async ({ bom }) => {
    // The Claude command under Codex's events: same marker and port, wrong header.
    const command = hookCommand(PORT, 'darwin');
    const hooks: Json = {};
    for (const event of CODEX_HOOK_EVENTS) {
      hooks[event] = [{ hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_S }] }];
    }
    const path = await tempHooks(`${bom}${JSON.stringify({ hooks })}`);
    expect(installedCodexHookPort(path)).toBe(PORT);
    expect(installedCodexHooksOutdated(PORT, path, 'darwin')).toBe(true);
  });
});

describe('installedCodexHookPort', () => {
  it('reads the port out of the installed command', async () => {
    const path = await tempHooks();
    await applyCodexHooks({ port: 47_813, hooksPath: path, platform: 'darwin' });
    expect(installedCodexHookPort(path)).toBe(47_813);
  });

  it('is null for an absent, empty or unparseable file, and for a stranger’s hooks', async () => {
    expect(installedCodexHookPort(join(tmpdir(), 'walder-nope', 'hooks.json'))).toBeNull();
    expect(installedCodexHookPort(await tempHooks(''))).toBeNull();
    expect(installedCodexHookPort(await tempHooks('{ not json'))).toBeNull();
    expect(installedCodexHookPort(await tempHooks('{"hooks":"off"}'))).toBeNull();
    expect(
      installedCodexHookPort(
        await tempHooks(
          JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } })
        )
      )
    ).toBeNull();
  });

  /**
   * It reads the *Codex* events only. A `~/.claude/settings.json` handed to it
   * by mistake has our hook under `Notification`, and reporting that as a Codex
   * install would show a green status line for hooks Codex will never run.
   */
  it('ignores a Walder hook sitting under Claude Code’s event', async () => {
    const path = await tempHooks(
      JSON.stringify({
        hooks: {
          Notification: [
            { hooks: [{ type: 'command', command: hookCommand(PORT, 'darwin') }] }
          ]
        }
      })
    );
    expect(installedCodexHookPort(path)).toBeNull();
  });

  it('defaults to the real path without throwing', () => {
    // No assertion on the value: the machine running the tests may or may not
    // have Codex hooks installed.
    expect(() => installedCodexHookPort()).not.toThrow();
  });
});

describe('a hooks.json that starts with a byte-order mark', () => {
  it('is read by the probes and the installer alike', async () => {
    const path = await tempHooks(`\uFEFF${JSON.stringify({ hooks: {} })}`);
    expect(installedCodexHookPort(path)).toBeNull();
    const outcome = await applyCodexHooks({ port: PORT, hooksPath: path, platform: 'darwin' });
    expect(outcome.changed).toBe(true);
    expect(installedCodexHookPort(path)).toBe(PORT);
    expect(installedCodexHooksOutdated(PORT, path, 'darwin')).toBe(false);
  });
});
