/**
 * The provider transport, over real HTTP (row 41, 03b row 9).
 *
 * `test/http.test.ts` drives `fromFetch` with a fake `fetch`, which is what
 * let a real bug (no cookies sent) through until a live run. Here the adapter
 * wraps a real `fetch` — Node's own, the one `scripts/probe.ts` hands it —
 * against HTTP servers of the test's own on loopback, so the redirect rule,
 * the body cap, the timeout and the headers meet a real response object and a
 * real socket.
 *
 * **What this does not cover:** the app wraps Electron's `net.fetch` (and a
 * partition's `session.fetch`), which is Chromium's network stack, not Node's.
 * Whether that stack answers `redirect: 'manual'` the same way needs an
 * Electron run; a manual QA row is the realistic check for it.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_BODY_BYTES, fromFetch, type FetchLike } from '../src/providers/http';

interface Seen {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly headers: IncomingMessage['headers'];
  readonly body: string;
}

const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/** A loopback server answering with `handler`, recording every request. */
async function serve(
  handler: (req: IncomingMessage, res: ServerResponse) => void
): Promise<{ origin: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      handler(req, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const http = fromFetch(globalThis.fetch as unknown as FetchLike);

function json(res: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(value));
}

describe('fromFetch over real HTTP (Node fetch)', () => {
  it('sends a GET with no-cache and the caller headers, and reads the answer', async () => {
    const { origin, seen } = await serve((_req, res) => json(res, 200, { five_hour: 12 }));
    const result = await http(`${origin}/api/usage`, { headers: { Authorization: 'Bearer FAKE-token' } });

    expect(result).toEqual({
      ok: true,
      status: 200,
      contentType: 'application/json',
      body: '{"five_hour":12}'
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/api/usage', body: '' });
    expect(seen[0]!.headers['cache-control']).toBe('no-cache');
    expect(seen[0]!.headers['authorization']).toBe('Bearer FAKE-token');
  });

  it('POSTs exactly the body it is given', async () => {
    const { origin, seen } = await serve((_req, res) => json(res, 200, {}));
    await http(`${origin}/rpc`, { post: '{"a":1}', headers: { 'Content-Type': 'application/json' } });
    expect(seen[0]).toMatchObject({ method: 'POST', body: '{"a":1}' });
  });

  it('follows one same-origin redirect, relative Location and all', async () => {
    const { origin, seen } = await serve((req, res) => {
      if (req.url === '/api/x') {
        res.writeHead(302, { location: '/api/x/' });
        res.end();
      } else json(res, 200, { ok: 1 });
    });
    const result = await http(`${origin}/api/x`, { headers: { Authorization: 'Bearer FAKE-token' } });

    expect(result).toMatchObject({ ok: true, status: 200, body: '{"ok":1}' });
    expect(seen.map((s) => s.url)).toEqual(['/api/x', '/api/x/']);
    expect(seen[1]!.headers['authorization']).toBe('Bearer FAKE-token');
  });

  it('never follows a redirect to another origin, so the credential goes nowhere else', async () => {
    const elsewhere = await serve((_req, res) => json(res, 200, { stolen: true }));
    const { origin } = await serve((_req, res) => {
      res.writeHead(302, { location: `${elsewhere.origin}/collect` });
      res.end();
    });
    const result = await http(`${origin}/api/usage`, { headers: { Authorization: 'Bearer FAKE-token' } });

    expect(result).toMatchObject({ ok: false, status: 302, body: '', redirected: true });
    expect(elsewhere.seen).toHaveLength(0);
  });

  it('stops at a second redirect', async () => {
    const { origin, seen } = await serve((req, res) => {
      res.writeHead(302, { location: `${req.url ?? '/'}x` });
      res.end();
    });
    const result = await http(`${origin}/a`);
    expect(result).toMatchObject({ ok: false, status: 302, redirected: true });
    expect(seen.map((s) => s.url)).toEqual(['/a', '/ax']);
  });

  it('abandons a streamed body past the cap, with no content-length to warn it', async () => {
    const { origin } = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      const chunk = 'x'.repeat(64 * 1024);
      // Twice the cap, chunked, so only the stream read can catch it.
      for (let sent = 0; sent < 2 * MAX_BODY_BYTES; sent += chunk.length) res.write(chunk);
      res.end();
    });
    const result = await http(`${origin}/big`);
    expect(result.truncated).toBe(true);
    expect(result.body.length).toBeLessThanOrEqual(MAX_BODY_BYTES);
  });

  it('refuses a declared content-length past the cap without reading it', async () => {
    const { origin } = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(MAX_BODY_BYTES + 1) });
      res.write('{');
      // Never finished: a reader that waited for the whole body would hang here.
    });
    const result = await http(`${origin}/declared`);
    expect(result).toMatchObject({ body: '', truncated: true });
  });

  it('returns an HTTP error as a result, with Retry-After read', async () => {
    const { origin } = await serve((_req, res) => json(res, 429, { error: 'slow down' }, { 'retry-after': '30' }));
    const result = await http(`${origin}/limited`);
    expect(result).toMatchObject({ ok: false, status: 429, retryAfterMs: 30_000 });
  });

  it('gives up on a server that never answers once the timeout passes', async () => {
    const { origin } = await serve(() => {
      // Never answers.
    });
    const started = performance.now();
    await expect(http(`${origin}/hang`, { timeoutMs: 200 })).rejects.toThrow();
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
