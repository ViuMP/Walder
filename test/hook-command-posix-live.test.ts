/**
 * The macOS/Linux hook command, run for real (row 41, 03b row 6).
 *
 * `install-hooks.test.ts` and `codex-hooks.test.ts` pin the exact `curl …
 * # walder-hook` string, and `hook-command-win-live.test.ts` runs the Windows
 * variant through PowerShell. The POSIX variant was only ever compared as text,
 * so a quoting slip or a wrong flag would have left every hook silently doing
 * nothing with the suite green. Here the string `hookCommand` builds is run the
 * way Claude Code and Codex run it — `sh -c`, the event JSON on stdin — against
 * listeners of our own on loopback, never Walder's port.
 *
 * What each case holds the command to is the promise in the `hookCommand`
 * header: the body arrives byte for byte, the Codex header rides along, a
 * proxy in the environment is bypassed (`--noproxy`), a listener that never
 * answers costs at most about a second (`-m 1`), and a hook never fails —
 * exit 0 and no output, whether or not anything is listening.
 *
 * Skipped on Windows, which runs the other variant.
 */
import { spawn } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createTcpServer, type AddressInfo, type Server as TcpServer, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { hookCommand } from '../src/main/claude-hooks';
import { CODEX_SOURCE_HEADER } from '../src/main/codex-hooks';
import { startHookServer, type HookEvent, type HookServer } from '../src/main/hook-server';

const LIVE = process.platform !== 'win32';

const PAYLOAD = Buffer.from(
  JSON.stringify({
    hook_event_name: 'UserPromptSubmit',
    session_id: 'row41-posix-live',
    cwd: '/Users/x/Skrivebord/Blåbær Æble',
    prompt: "it's \"quoted\" $HOME `date` ø 日本語"
  }),
  'utf8'
);

interface Received {
  readonly body: Buffer;
  readonly contentType: string | undefined;
  readonly source: string | undefined;
}

interface Run {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly ms: number;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Run the command the way a host does: `sh -c`, the payload on stdin. */
function run(command: string, env: NodeJS.ProcessEnv = process.env): Promise<Run> {
  const started = Date.now();
  const child = spawn('/bin/sh', ['-c', command], { env });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  child.stdin.end(PAYLOAD);
  return new Promise((resolve) =>
    child.on('close', (code) => resolve({ code, stdout, stderr, ms: Date.now() - started }))
  );
}

/** An HTTP listener on an ephemeral loopback port that records every request. */
async function recorder(): Promise<{ port: number; received: Received[] }> {
  const received: Received[] = [];
  const server: Server = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const source = req.headers['x-walder-source'];
      received.push({
        body: Buffer.concat(chunks),
        contentType: req.headers['content-type'],
        source: Array.isArray(source) ? source[0] : source
      });
      res.statusCode = 204;
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
  return { port: (server.address() as AddressInfo).port, received };
}

/** A TCP listener that accepts and never answers, counting connections. */
async function silent(): Promise<{ port: number; connections: () => number }> {
  let count = 0;
  const sockets: Socket[] = [];
  const server: TcpServer = createTcpServer((socket) => {
    count += 1;
    sockets.push(socket);
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(
    () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      })
  );
  return { port: (server.address() as AddressInfo).port, connections: () => count };
}

/** A loopback port nothing is listening on (bound, then released). */
async function closedPort(): Promise<number> {
  const server = createTcpServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe.runIf(LIVE)('the POSIX hook command, live', () => {
  it('delivers the body byte for byte, silently, and exits 0', async () => {
    const { port, received } = await recorder();
    const result = await run(hookCommand(port, process.platform));

    expect(result).toMatchObject({ code: 0, stdout: '', stderr: '' });
    expect(received).toHaveLength(1);
    expect(received[0]!.body.equals(PAYLOAD)).toBe(true);
    expect(received[0]!.contentType).toBe('application/json');
    expect(received[0]!.source).toBeUndefined();
  });

  it('carries the Codex source header when built with it', async () => {
    const { port, received } = await recorder();
    const result = await run(hookCommand(port, process.platform, CODEX_SOURCE_HEADER));

    expect(result.code).toBe(0);
    expect(received).toHaveLength(1);
    expect(received[0]!.body.equals(PAYLOAD)).toBe(true);
    expect(received[0]!.source).toBe(CODEX_SOURCE_HEADER.value);
  });

  it('reaches the real hook listener, which reads the event', async () => {
    const events: HookEvent[] = [];
    let server: HookServer | null = null;
    // A random high port well away from 47811 and the two it walks to.
    for (let tries = 0; tries < 5 && server?.port == null; tries++) {
      server = await startHookServer({
        port: 41_000 + Math.floor(Math.random() * 6_000),
        attempts: 1,
        onEvent: (event) => events.push(event)
      });
    }
    const started = server;
    if (started?.port == null) throw new Error('could not bind a test port');
    cleanups.push(() => started.close());

    const result = await run(hookCommand(started.port, process.platform, CODEX_SOURCE_HEADER));

    expect(result.code).toBe(0);
    expect(events).toEqual([
      expect.objectContaining({
        kind: 'prompt',
        source: 'codex',
        sessionId: 'row41-posix-live',
        cwd: '/Users/x/Skrivebord/Blåbær Æble'
      })
    ]);
  });

  it('bypasses a proxy set in the environment', async () => {
    // Without `--noproxy 127.0.0.1` curl hands the post — prompt and all, in
    // clear HTTP — to whatever proxy the owner's shell exports.
    const { port, received } = await recorder();
    const proxy = await silent();
    const proxyUrl = `http://127.0.0.1:${proxy.port}`;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      http_proxy: proxyUrl,
      HTTP_PROXY: proxyUrl,
      all_proxy: proxyUrl,
      ALL_PROXY: proxyUrl,
      no_proxy: '',
      NO_PROXY: ''
    };

    const result = await run(hookCommand(port, process.platform), env);

    expect(result.code).toBe(0);
    expect(proxy.connections()).toBe(0);
    expect(received).toHaveLength(1);
    expect(received[0]!.body.equals(PAYLOAD)).toBe(true);
  });

  it('gives up on a listener that never answers after about a second, still exiting 0', async () => {
    const hung = await silent();
    const result = await run(hookCommand(hung.port, process.platform));

    expect(hung.connections()).toBe(1);
    expect(result).toMatchObject({ code: 0, stdout: '', stderr: '' });
    // `-m 1`: one second plus process start-up, with room for a loaded runner.
    expect(result.ms).toBeLessThan(3_000);
  });

  it('exits 0 with no output when nothing is listening (Walder quit)', async () => {
    const result = await run(hookCommand(await closedPort(), process.platform));
    expect(result).toMatchObject({ code: 0, stdout: '', stderr: '' });
  });
});
