/**
 * The Claude Code renewal, with a real child process (row 41, 03b row 3).
 *
 * `test/claude-renew-main.test.ts` drives every branch with a fake child and a
 * fake "after" read, so the two defaults that meet the outside world —
 * `defaultSpawn` (argv, cwd, the stdin that makes `-p` an empty prompt) and
 * `defaultReadExpiresAt` (the same credential read every poll makes) — had
 * never run. Here they both do, against stubs:
 *
 *  - a stub `claude`, passed as `binary`, that records what it was started
 *    with and then either moves the credential's expiry (a renewal), leaves it
 *    alone, or hangs;
 *  - a fake credential in a temp `HOME`, read by the real reader — directly on
 *    Linux, and through a stub `security` on macOS.
 *
 * **Nothing real is reachable.** `PATH` is *replaced* by the stub directory
 * and `HOME` by a temp one for each case, both checked before anything runs,
 * so neither the real `claude`, the real `security` nor the owner's keychain
 * or `~/.claude` can be found. The stubs use shell built-ins and absolute
 * paths only. Every value is invented.
 *
 * What a stub cannot say is whether the real CLI renews on an empty `-p`: that
 * stays the manual check described in `src/main/claude-renew.ts`.
 *
 * Skipped on Windows, where a shell script cannot stand in for `claude.exe`.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RENEW_ARGS, RENEW_KILL_MS, createClaudeRenew, type ClaudeRenew } from '../src/main/claude-renew';
import { CLAUDE_KEYCHAIN_SERVICE } from '../src/providers/credentials';
import { setVerbose } from '../src/main/log';

const LIVE = process.platform !== 'win32';

/**
 * The stub CLI. Records argv (one per line), its cwd, and whether stdin was at
 * EOF, then does what `mode` says: `renew` writes the credential with the
 * expiry in `new-expiry`, `noop` exits, `hang` becomes a long `sleep` (same
 * pid, so a signal to the child reaches it).
 */
const CLAUDE_STUB = `#!/bin/sh
dir="\${0%/*}"
: > "$dir/argv"
for arg in "$@"; do printf '%s\\n' "$arg" >> "$dir/argv"; done
pwd > "$dir/cwd"
if IFS= read -r line; then echo data > "$dir/stdin"; else echo eof > "$dir/stdin"; fi
echo "$$" > "$dir/pid"
read -r mode < "$dir/mode"
case "$mode" in
  renew)
    read -r exp < "$dir/new-expiry"
    printf '{"claudeAiOauth":{"accessToken":"sk-ant-oat01-FAKE-renewed","expiresAt":%s}}\\n' "$exp" \\
      > "$HOME/.claude/.credentials.json"
    exit 1 ;;
  hang) exec /bin/sleep 60 ;;
esac
exit 1
`;

/** The stub keychain: prints the fake credential file for the one item Walder reads. */
const SECURITY_STUB = `#!/bin/sh
if [ "$#" -eq 4 ] && [ "$3" = '${CLAUDE_KEYCHAIN_SERVICE}' ]; then
  while IFS= read -r line || [ -n "$line" ]; do printf '%s\\n' "$line"; done < "$HOME/.claude/.credentials.json"
  exit 0
fi
exit 44
`;

let root = '';
let bin = '';
let home = '';
let scratch = '';
let renew: ClaudeRenew | null = null;
let logged: string[] = [];
const saved: { PATH?: string | undefined; HOME?: string | undefined } = {};

function writeScript(path: string, body: string): void {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'walder-renew-')));
  bin = join(root, 'bin');
  home = join(root, 'home');
  scratch = join(root, 'scratch');
  for (const dir of [bin, join(home, '.claude'), scratch]) mkdirSync(dir, { recursive: true });
  writeScript(join(bin, 'claude'), CLAUDE_STUB);
  writeScript(join(bin, 'security'), SECURITY_STUB);

  saved.PATH = process.env['PATH'];
  saved.HOME = process.env['HOME'];
  process.env['PATH'] = bin;
  process.env['HOME'] = home;

  logged = [];
  setVerbose(true);
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(' '));
  });
});

afterEach(() => {
  renew?.stop();
  renew = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  setVerbose(false);
  for (const key of ['PATH', 'HOME'] as const) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  // A hung stub that outlived its case is killed, never left behind.
  const pidFile = join(bin, 'pid');
  if (existsSync(pidFile)) {
    const pid = Number(readFileSync(pidFile, 'utf8'));
    if (alive(pid)) process.kill(pid, 'SIGKILL');
  }
  rmSync(root, { recursive: true, force: true });
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The fake credential as Claude Code would have left it. */
function credential(expiresAt: number): void {
  writeFileSync(
    join(home, '.claude', '.credentials.json'),
    `${JSON.stringify({ claudeAiOauth: { accessToken: 'sk-ant-oat01-FAKE-stale', expiresAt } })}\n`
  );
}

/** The guard this file depends on: only the stubs and the temp home are reachable. */
function assertIsolated(): void {
  expect(process.env['PATH']).toBe(bin);
  expect(homedir()).toBe(home);
}

/** Wait on real events without touching timers (a case below fakes `setTimeout`). */
async function until(condition: () => boolean, ms = 8_000): Promise<void> {
  const deadline = performance.now() + ms;
  while (!condition()) {
    if (performance.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const said = (verdict: string): boolean =>
  logged.some((line) => line.includes(`claude token renewal: ${verdict}`));

describe.runIf(LIVE)('createClaudeRenew with the real spawn and the real credential read', () => {
  it('starts the CLI with the renewal arguments, the scratch cwd and stdin at EOF, and sees the renewal', async () => {
    const now = Date.now();
    const stale = now - 1_000;
    credential(stale);
    writeFileSync(join(bin, 'mode'), 'renew\n');
    writeFileSync(join(bin, 'new-expiry'), `${now + 8 * 3_600_000}\n`);
    assertIsolated();

    renew = createClaudeRenew({ binary: join(bin, 'claude'), scratchDir: scratch, now: () => now });
    renew.observe(stale);
    await until(() => said('renewed') || said('no change'));

    expect(said('renewed')).toBe(true);
    expect(readFileSync(join(bin, 'argv'), 'utf8').split('\n').slice(0, -1)).toEqual([...RENEW_ARGS]);
    expect(readFileSync(join(bin, 'cwd'), 'utf8').trim()).toBe(scratch);
    // `-p` with an EOF on stdin is the empty prompt; a pipe left open would hang the CLI.
    expect(readFileSync(join(bin, 'stdin'), 'utf8').trim()).toBe('eof');
    expect(renew.ownsPid(Number(readFileSync(join(bin, 'pid'), 'utf8')))).toBe(true);
  });

  it('says "no change" when the CLI exits without moving the expiry', async () => {
    const now = Date.now();
    const stale = now - 1_000;
    credential(stale);
    writeFileSync(join(bin, 'mode'), 'noop\n');
    assertIsolated();

    renew = createClaudeRenew({ binary: join(bin, 'claude'), scratchDir: scratch, now: () => now });
    renew.observe(stale);
    await until(() => said('renewed') || said('no change'));

    expect(said('no change')).toBe(true);
    expect(said('renewed')).toBe(false);
  });

  it('ends a CLI that never exits when the kill timer fires', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const now = Date.now();
    const stale = now - 1_000;
    credential(stale);
    writeFileSync(join(bin, 'mode'), 'hang\n');
    assertIsolated();

    renew = createClaudeRenew({ binary: join(bin, 'claude'), scratchDir: scratch, now: () => now });
    renew.observe(stale);
    // The stub writes its pid last, just before it becomes the `sleep`.
    await until(() => existsSync(join(bin, 'pid')) && readFileSync(join(bin, 'pid'), 'utf8').endsWith('\n'));
    const pid = Number(readFileSync(join(bin, 'pid'), 'utf8'));
    expect(alive(pid)).toBe(true);

    vi.advanceTimersByTime(RENEW_KILL_MS);
    await until(() => !alive(pid) && said('no change'));
    expect(said('renewed')).toBe(false);
  }, 15_000);

  it('stop() ends a running CLI', async () => {
    const now = Date.now();
    const stale = now - 1_000;
    credential(stale);
    writeFileSync(join(bin, 'mode'), 'hang\n');
    assertIsolated();

    renew = createClaudeRenew({ binary: join(bin, 'claude'), scratchDir: scratch, now: () => now });
    renew.observe(stale);
    await until(() => existsSync(join(bin, 'pid')) && readFileSync(join(bin, 'pid'), 'utf8').endsWith('\n'));
    const pid = Number(readFileSync(join(bin, 'pid'), 'utf8'));

    renew.stop();
    await until(() => !alive(pid));
  });
});
