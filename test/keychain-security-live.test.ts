/**
 * The macOS keychain read, through a real child process (row 41, 03b row 1).
 *
 * Every macOS case in `test/credentials.test.ts` injects `keychain`, so the
 * default reader — `keychainViaSecurity`: `execFile('security', …)`, its
 * argument vector, the exit code, the trimming of stdout — had never run. Here
 * it runs for real, against a stub `security` that the test puts on `PATH`.
 *
 * **The real keychain is never reachable from this file.** `PATH` is replaced
 * (not prepended) with the stub's own directory for the length of each case,
 * so no other `security` can be found; the stub uses only shell built-ins and
 * absolute paths; and every case checks that the stub itself answered. The
 * stub answers only the exact argument vector Walder must send, so an argument
 * slip shows up as "missing" rather than as a pass. Every value is invented.
 *
 * What a stub cannot say is how the real `security` prints the item Claude
 * Code writes today: that stays a manual check on a Mac with Claude Code.
 *
 * Skipped on Windows, where the reader is never used and a shell script
 * cannot stand in for an executable.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CLAUDE_KEYCHAIN_SERVICE,
  readClaudeCodeCredentials,
  type ClaudeCredentialShape
} from '../src/providers/credentials';

const LIVE = process.platform !== 'win32';

const NOW = Date.parse('2026-12-14T09:00:00Z');
const FAKE_TOKEN = 'sk-ant-oat01-FAKE-not-a-real-token-0000';

/**
 * Answers `find-generic-password -s <service> -w` with the file `answer` and
 * the exit code in `code`; anything else is "no such item" (44, as `security`
 * says). Records its argv either way, one argument per line.
 */
const STUB = `#!/bin/sh
dir="\${0%/*}"
: > "$dir/argv"
for arg in "$@"; do printf '%s\\n' "$arg" >> "$dir/argv"; done
if [ "$#" -eq 4 ] && [ "$1" = find-generic-password ] && [ "$2" = -s ] \\
  && [ "$3" = '${CLAUDE_KEYCHAIN_SERVICE}' ] && [ "$4" = -w ]; then
  while IFS= read -r line || [ -n "$line" ]; do printf '%s\\n' "$line"; done < "$dir/answer"
  read -r code < "$dir/code"
  exit "$code"
fi
printf 'security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\\n' >&2
exit 44
`;

let dir = '';
let savedPath: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'walder-keychain-'));
  const stub = join(dir, 'security');
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  savedPath = process.env['PATH'];
  process.env['PATH'] = dir;
});

afterEach(() => {
  if (savedPath === undefined) delete process.env['PATH'];
  else process.env['PATH'] = savedPath;
  rmSync(dir, { recursive: true, force: true });
});

/** What the stub prints and exits with on the right arguments. */
function answer(text: string, code = 0): void {
  writeFileSync(join(dir, 'answer'), text);
  writeFileSync(join(dir, 'code'), `${code}\n`);
}

/** The real reader, as macOS runs it, with only the clock fixed. */
async function read(): Promise<{
  result: Awaited<ReturnType<typeof readClaudeCodeCredentials>>;
  shapes: ClaudeCredentialShape[];
  argv: string[];
}> {
  // The guard this file depends on: nothing but the stub can be found.
  expect(process.env['PATH']).toBe(dir);
  const shapes: ClaudeCredentialShape[] = [];
  const result = await readClaudeCodeCredentials({ platform: 'darwin', now: () => NOW }, (shape) =>
    shapes.push(shape)
  );
  // And it was the stub that answered.
  expect(existsSync(join(dir, 'argv'))).toBe(true);
  const argv = readFileSync(join(dir, 'argv'), 'utf8').split('\n').slice(0, -1);
  return { result, shapes, argv };
}

describe.runIf(LIVE)('keychainViaSecurity, through a stub security on PATH', () => {
  it('sends the exact arguments and reads the JSON it prints, trailing newline and all', async () => {
    const expiresAt = NOW + 3_600_000;
    answer(
      `${JSON.stringify({
        claudeAiOauth: {
          accessToken: FAKE_TOKEN,
          refreshToken: 'sk-ant-ort01-FAKE-never-read',
          expiresAt,
          subscriptionType: 'pro'
        }
      })}\n`
    );

    const { result, shapes, argv } = await read();

    expect(argv).toEqual(['find-generic-password', '-s', CLAUDE_KEYCHAIN_SERVICE, '-w']);
    expect(result).toEqual({
      expired: false,
      accessToken: FAKE_TOKEN,
      expiresAt,
      subscriptionType: 'pro'
    });
    expect(shapes).toEqual([]);
  });

  it('reports an expired token as expired, with its expiry', async () => {
    const expiresAt = NOW - 1_000;
    answer(`${JSON.stringify({ claudeAiOauth: { accessToken: FAKE_TOKEN, expiresAt } })}\n`);
    expect((await read()).result).toEqual({ expired: true, expiresAt });
  });

  it('is missing, not an error, when security exits non-zero (no item, or access denied)', async () => {
    // Printed but not trusted: the stdout of a failed run is never parsed.
    answer('{"claudeAiOauth":{"accessToken":"sk-ant-oat01-FAKE-ignored","expiresAt":9e15}}\n', 44);
    const { result, shapes } = await read();
    expect(result).toBeNull();
    expect(shapes).toEqual([{ source: 'keychain', reason: 'missing', keys: [], keyCount: 0 }]);
  });

  it('is missing when security answers with nothing but whitespace', async () => {
    answer('\n  \n');
    const { result, shapes } = await read();
    expect(result).toBeNull();
    expect(shapes).toEqual([{ source: 'keychain', reason: 'missing', keys: [], keyCount: 0 }]);
  });

  it('reports a logged-out item (Claude Code emptied it) as logged out', async () => {
    answer(`${JSON.stringify({ claudeAiOauth: { accessToken: '', expiresAt: 0 } })}\n`);
    const { result, shapes } = await read();
    expect(result).toEqual({ expired: true, expiresAt: null, loggedOut: true });
    expect(shapes[0]).toMatchObject({ source: 'keychain', reason: 'empty-oauth-block' });
  });
});
