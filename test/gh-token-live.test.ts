/**
 * The GitHub CLI token read, through a real child process (row 41, 03b row 4).
 *
 * `test/credentials.test.ts` checks `ghTokenViaCli`'s arguments on a mocked
 * `execFile` and drives `readCopilotCredentials` with an injected `ghToken`, so
 * the default path — finding `gh`, starting it, the exit code, the trim — had
 * never run. Here it runs against a stub `gh`.
 *
 * **The real `gh` and its token are never reachable from this file.** The
 * binary is resolved once per process and cached (`ghBinary`), PATH first, so
 * `PATH` is replaced by the stub's directory for the whole file, before the
 * first read, and the file checks that `findGhBinary()` picks the stub before
 * anything runs. The stub uses shell built-ins only and answers only
 * `auth token`. Every value is invented.
 *
 * Skipped on Windows, which looks for `gh.exe`.
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findGhBinary, readCopilotCredentials } from '../src/providers/credentials';

const LIVE = process.platform !== 'win32';

/** Prints `answer` and exits with `code` for `auth token`; anything else fails. */
const STUB = `#!/bin/sh
dir="\${0%/*}"
if [ "$#" -eq 2 ] && [ "$1" = auth ] && [ "$2" = token ]; then
  while IFS= read -r line || [ -n "$line" ]; do printf '%s\\n' "$line"; done < "$dir/answer"
  read -r code < "$dir/code"
  exit "$code"
fi
exit 2
`;

let dir = '';
let savedPath: string | undefined;

function answer(text: string, code = 0): void {
  writeFileSync(join(dir, 'answer'), text);
  writeFileSync(join(dir, 'code'), `${code}\n`);
}

describe.runIf(LIVE)('ghTokenViaCli, through a stub gh on PATH', () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'walder-gh-'));
    writeFileSync(join(dir, 'gh'), STUB);
    chmodSync(join(dir, 'gh'), 0o755);
    savedPath = process.env['PATH'];
    process.env['PATH'] = dir;
    // The guard: the binary the reader will cache is the stub.
    expect(findGhBinary()).toBe(join(dir, 'gh'));
  });

  afterAll(() => {
    if (savedPath === undefined) delete process.env['PATH'];
    else process.env['PATH'] = savedPath;
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads the token gh prints, without its newline', async () => {
    answer('gho_FAKEnotARealToken000000000000000000\n');
    expect(await readCopilotCredentials()).toEqual({ accessToken: 'gho_FAKEnotARealToken000000000000000000' });
  });

  it('is null when gh is logged out (non-zero exit), whatever it printed', async () => {
    answer('gho_FAKEprintedBeforeFailing0000000000\n', 1);
    expect(await readCopilotCredentials()).toBeNull();
  });

  it('is null when gh answers with nothing', async () => {
    answer('\n');
    expect(await readCopilotCredentials()).toBeNull();
  });
});
