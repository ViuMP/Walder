/**
 * The log redaction filter.
 *
 * From M4 the main process handles OAuth access tokens and `sessionKey`
 * cookies. They are read at poll time and never written anywhere — but a stray
 * `vlog(response)`, or a `fetch` error whose message quotes the request, would
 * put one on stdout and from there into a crash report or a screenshot. This
 * filter is the backstop, so every case it must catch is pinned here.
 *
 * It is also tested for what it must *not* destroy: a filter that mangles every
 * file path makes the diagnostics useless, and whoever is debugging turns it
 * off.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  REDACTED,
  info,
  redact,
  redactArgs,
  setLogSink,
  setVerbose,
  vlog,
  warn
} from '../src/main/log';

describe('redact', () => {
  it('masks a JWT-shaped access token', () => {
    // `eyJ` is the base64url of `{"` and starts every JWT — Claude's OAuth token
    // and Codex's id_token both look like this.
    const jwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const out = redact(`Authorization: Bearer ${jwt}`);
    expect(out).not.toContain('eyJhbGci');
    expect(out).toContain(REDACTED);
  });

  it('masks an sk- style key', () => {
    const out = redact('key=sk-proj-abcdefghijklmnopqrstuvwxyz0123');
    expect(out).not.toContain('abcdefghij');
    expect(out).toContain(REDACTED);
  });

  it('masks a sessionKey cookie, prefix and all', () => {
    const out = redact('Cookie: sessionKey=sk-ant-sid01-AbCdEfGhIjKlMnOpQrStUv; other=1');
    expect(out).not.toContain('AbCdEfGh');
    expect(out).toContain(REDACTED);
  });

  it('masks a long base64-ish run with no recognisable prefix', () => {
    // The catch-all, for a token shape we have not seen.
    const out = redact('token: QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo');
    expect(out).toContain(REDACTED);
    expect(out).not.toContain('QUJDREVG');
  });

  it('masks every occurrence, not just the first', () => {
    const out = redact('a=eyJhbGciOiJIUzI1NiJ9 b=eyJzdWIiOiIxMjM0NTYifQ');
    expect(out).toBe(`a=${REDACTED} b=${REDACTED}`);
  });

  it('leaves ordinary diagnostics alone', () => {
    // Everything the logger actually prints on a normal run must survive, or the
    // filter would be turned off the first time someone had to debug something.
    for (const line of [
      'ignoreMouseEvents -> true',
      'window created 128x128 at (1232, 691), scale 2',
      'poll claude: auth-needed via claude-oauth (0 buckets)',
      'panel placed left of the dog at (920, 640) 300x246',
      'palette "chocolate" is not in the sheet'
    ]) {
      expect(redact(line)).toBe(line);
    }
  });

  it('leaves a file path readable', () => {
    // The reason `/` and `.` are not in the base64-ish character class: with
    // them, every path in the log is one long "token" and gets masked.
    const path = '/Users/me/Library/Application Support/walder/walder.json';
    expect(redact(path)).toBe(path);
  });

  it('keeps key names readable: snake_case and camelCase identifiers (audit S4)', () => {
    expect(redact('settings: ignoring an invalid chatgptDiscoveredEndpoints')).toBe(
      'settings: ignoring an invalid chatgptDiscoveredEndpoints'
    );
    expect(redact('keys: additional_rate_limits, code_review_rate_limit')).toBe(
      'keys: additional_rate_limits, code_review_rate_limit'
    );
    // Token shapes are still masked: digits, mixed runs, short words.
    expect(redact('abcdEFGHijklMNOPqrstUV')).toBe(REDACTED);
    expect(redact('a1b2c3d4e5f6g7h8i9j0k1')).toBe(REDACTED);
    expect(redact('aB_cD_eF_gH_iJ_kL_mN_oP')).toBe(REDACTED);
  });

  /**
   * Row 41's log note: a credential shorter than 20 characters, or one split
   * by `.` or `/` into runs that short, slipped past both patterns. Where it
   * sits after a name that says what it is — a `Bearer` scheme, a header, a
   * JSON key, a query parameter — the name is enough, whatever the value's
   * length or alphabet. A bare short value with nothing naming it stays
   * undetectable without masking every path, which the filter must not do.
   */
  it('masks a short or punctuated credential that follows its name', () => {
    for (const [line, leak] of [
      ['Authorization: Bearer gho_short9', 'gho_short9'],
      ['request failed: Bearer abc.def/ghi', 'abc.def/ghi'],
      ['{"headers":{"Authorization":"Bearer xY9/aB3+cD7/eF1="}}', 'xY9/aB3'],
      ['{"accessToken":"xY9/aB3+cD7/eF1=","expiresAt":1}', 'xY9/aB3'],
      ['{"access_token":"tok.12/34","account_id":null}', 'tok.12/34'],
      ['GET https://example.test/api?access_token=short1&x=1', 'short1'],
      ['x-codeium-csrf-token: 1a2b3c4d', '1a2b3c4d'],
      ["refresh_token='r3fr/esh'", 'r3fr/esh'],
      ['client_secret = s3cr.et', 's3cr.et'],
      ['password: hunter2', 'hunter2'],
      ['Authorization: token gho_short9', 'gho_short9'],
      ['Authorization: Basic dXNlcjpwYXNz', 'dXNlcjpwYXNz'],
      ['MY_GH_TOKEN=abc', 'abc'],
      ['{"user_access_token":"a/b"}', 'a/b'],
      ['{"token":"ab cd"}', 'cd'],
      ["api_key='with a space'", 'space']
    ] as const) {
      const out = redact(line);
      expect(out, line).not.toContain(leak);
      expect(out, line).toContain(REDACTED);
    }
    // The name stays, so the line still says what was there.
    expect(redact('Authorization: Bearer gho_short9')).toBe(`Authorization: Bearer ${REDACTED}`);
    expect(redact('?access_token=short1&x=1')).toBe(`?access_token=${REDACTED}&x=1`);
    expect(redact('Authorization: token gho_short9')).toBe(`Authorization: token ${REDACTED}`);
    expect(redact('{"token":"ab cd","n":1}')).toBe(`{"token":"${REDACTED}","n":1}`);
    // An unclosed quote still masks the value up to the next delimiter.
    expect(redact('{"token":"abc')).toBe(`{"token":"${REDACTED}`);
  });

  it('leaves lines that only mention a credential by name alone', () => {
    for (const line of [
      'claude token renewal: renewed',
      'claude credential: keychain item present, keys: accessToken,expiresAt — no claudeAiOauth block',
      'no accessToken field',
      'usage keys: output_tokens, input_tokens, cache_read_input_tokens',
      '{"tokens":{"total":76659}}',
      'no login window for cursor — it reads the editor’s own token',
      'Tokens today: 123',
      'tray: Tokens today: 4.2M',
      'reading /Users/me/.config/token-cache/state.json',
      'hook server listening on 127.0.0.1:47811',
      'walder 0.4.1 (electron 44.2.0, node 24.18.0)',
      'usage: output_tokens: 4096',
      'authorization header present, 3 tokens: input'
    ]) {
      expect(redact(line)).toBe(line);
    }
  });

  it('is idempotent', () => {
    const once = redact('Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');
    expect(redact(once)).toBe(once);
  });
});

describe('redactArgs', () => {
  it('renders every argument as a string so the filter can see all of it', () => {
    // A live object handed to `console` is formatted by the console — after the
    // filter could have looked at it. So everything becomes a string here.
    expect(redactArgs(['x', 1, true, null, undefined])).toEqual([
      'x',
      '1',
      'true',
      'null',
      'undefined'
    ]);
  });

  it('redacts inside a nested object', () => {
    const out = redactArgs([{ headers: { Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9' } }]);
    expect(out[0]).toContain(REDACTED);
    expect(out[0]).not.toContain('eyJhbGci');
  });

  it('keeps an Error stack but redacts it', () => {
    const error = new Error('failed for sessionKey=AbCdEfGhIjKlMnOpQrStUv');
    const out = redactArgs([error]);
    expect(out[0]).toContain('Error');
    expect(out[0]).toContain(REDACTED);
    expect(out[0]).not.toContain('AbCdEfGh');
  });

  it('survives a cyclic object rather than throwing', () => {
    const cyclic: Record<string, unknown> = { name: 'walder' };
    cyclic['self'] = cyclic;
    expect(() => redactArgs([cyclic])).not.toThrow();
  });
});

/**
 * The three levels, and which of them survive to the file.
 *
 * `info` was added for the fullscreen transitions: the owner has no terminal,
 * and asking him to have ticked **Verbose log** *before* the thing he is
 * reporting happened is asking for the impossible. So a state change is recorded
 * whatever the setting, without printing anything at him — and it is still
 * redacted, like every other level.
 */
describe('the log levels', () => {
  /** Capture what reaches the file sink and the console for one call. */
  function capture(call: () => void, verbose: boolean): { file: string[]; console: number } {
    const file: string[] = [];
    let printed = 0;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {
      printed++;
    });
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {
      printed++;
    });
    setLogSink((line) => file.push(line));
    setVerbose(verbose);
    try {
      call();
    } finally {
      setVerbose(false);
      setLogSink(null);
      log.mockRestore();
      warned.mockRestore();
    }
    return { file, console: printed };
  }

  it('writes info to the file even when diagnostics are off', () => {
    const quiet = capture(() => info('fullscreen entered'), false);
    expect(quiet.file).toHaveLength(1);
    expect(quiet.file[0]).toContain('INFO fullscreen entered');
    expect(quiet.console, 'printed at the owner with nothing wrong').toBe(0);
  });

  it('echoes info to the console once diagnostics are on', () => {
    expect(capture(() => info('fullscreen left'), true).console).toBe(1);
  });

  it('keeps vlog out of the file when diagnostics are off', () => {
    // The difference between the two levels: vlog is a diagnostic and costs
    // nothing when nobody asked for it.
    expect(capture(() => vlog('mouse moved'), false).file).toHaveLength(0);
    expect(capture(() => vlog('mouse moved'), true).file).toHaveLength(1);
  });

  it('always writes warn, and redacts every level', () => {
    expect(capture(() => warn('broken'), false).file).toHaveLength(1);
    for (const line of [
      capture(() => info('token', 'eyJhbGciOiJIUzI1NiJ9'), false).file[0],
      capture(() => warn('token', 'eyJhbGciOiJIUzI1NiJ9'), false).file[0],
      capture(() => vlog('token', 'eyJhbGciOiJIUzI1NiJ9'), true).file[0]
    ]) {
      expect(line).toContain(REDACTED);
      expect(line).not.toContain('eyJhbGci');
    }
  });
});
