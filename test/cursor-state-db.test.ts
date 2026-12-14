/**
 * Cursor's sign-in, read out of a real SQLite file (row 41, 03b row 2).
 *
 * `test/credentials.test.ts` drives `readCursorCredentials` through an
 * injected `readSqliteValue`, so the one piece that touches another program's
 * file — `sqliteValueViaNode`: the `node:sqlite` import, the read-only open,
 * the query — had never run against a database. Here the default reader runs
 * against a `state.vscdb` built in a temp home with the schema VS Code (and so
 * Cursor) creates its two key/value tables with. Every value is invented.
 *
 * The positive case comes first on purpose: the reader turns every failure into
 * `null`, so a `node:sqlite` that failed to load would otherwise pass every
 * "answers null" case below.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { CURSOR_TOKEN_KEY, cursorStatePath, readCursorCredentials } from '../src/providers/credentials';

// Loaded, not imported: `node:sqlite` is Node 22.13+, and on the 22.12 floor
// (`engines`) this file skips instead of failing to load. The reader under
// test imports it lazily for the same reason.
const sqlite = await import('node:sqlite').catch(() => null);

/** The schema VS Code's storage service gives both tables in `state.vscdb`. */
const TABLE_SQL = (table: string): string =>
  `CREATE TABLE ${table} (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)`;

const FAKE_TOKEN = 'eyJfake-cursor-token.not-a-real-one.0000';

const homes: string[] = [];
const open: DatabaseSync[] = [];

afterEach(() => {
  for (const db of open.splice(0)) db.close();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** A fake home and where Cursor's state file would sit in it (the Linux layout). */
function fakeHome(): { home: string; path: string } {
  // A space and a `#` in the path, as the real one has "Application Support":
  // the reader opens some files by `file:` URL, where both must be escaped.
  const home = mkdtempSync(join(tmpdir(), 'walder-cursor-db #'));
  homes.push(home);
  const path = cursorStatePath({ platform: 'linux', homedir: () => home });
  if (path === null) throw new Error('no Cursor state path for linux');
  mkdirSync(dirname(path), { recursive: true });
  return { home, path };
}

/** A state database with these tables, each holding these rows. */
function stateDb(
  path: string,
  tables: Record<string, Record<string, string>>,
  opts: { wal?: boolean; keepOpen?: boolean } = {}
): void {
  if (sqlite === null) throw new Error('node:sqlite did not load');
  const db = new sqlite.DatabaseSync(path);
  if (opts.wal === true) db.exec('PRAGMA journal_mode=WAL');
  for (const [table, rows] of Object.entries(tables)) {
    db.exec(TABLE_SQL(table));
    const insert = db.prepare(`INSERT INTO ${table} (key, value) VALUES (?, ?)`);
    for (const [key, value] of Object.entries(rows)) insert.run(key, value);
  }
  if (opts.keepOpen === true) open.push(db);
  else db.close();
}

const hash = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

function nodeAtLeast(major: number, minor: number): boolean {
  const [ma = 0, mi = 0] = process.versions.node.split('.').map(Number);
  return ma > major || (ma === major && mi >= minor);
}

const read = (home: string): ReturnType<typeof readCursorCredentials> =>
  readCursorCredentials({ platform: 'linux', homedir: () => home });

describe.skipIf(sqlite === null)('readCursorCredentials against a real state.vscdb', () => {
  it('reads the token out of ItemTable', async () => {
    const { home, path } = fakeHome();
    stateDb(path, { ItemTable: { 'some/other.key': 'x', [CURSOR_TOKEN_KEY]: FAKE_TOKEN } });
    expect(await read(home)).toEqual({ accessToken: FAKE_TOKEN });
  });

  it('unwraps a value stored as a JSON string literal', async () => {
    const { home, path } = fakeHome();
    stateDb(path, { ItemTable: { [CURSOR_TOKEN_KEY]: JSON.stringify(FAKE_TOKEN) } });
    expect(await read(home)).toEqual({ accessToken: FAKE_TOKEN });
  });

  it('falls back to cursorDiskKV when ItemTable has no row', async () => {
    const { home, path } = fakeHome();
    stateDb(path, { ItemTable: { 'some/other.key': 'x' }, cursorDiskKV: { [CURSOR_TOKEN_KEY]: FAKE_TOKEN } });
    expect(await read(home)).toEqual({ accessToken: FAKE_TOKEN });
  });

  it('falls back to cursorDiskKV when ItemTable does not exist at all', async () => {
    const { home, path } = fakeHome();
    stateDb(path, { cursorDiskKV: { [CURSOR_TOKEN_KEY]: FAKE_TOKEN } });
    expect(await read(home)).toEqual({ accessToken: FAKE_TOKEN });
  });

  it('reads a WAL-mode database while Cursor still holds it open', async () => {
    // Cursor keeps its state file open while it runs; the poll lands whenever
    // it lands. The committed row sits in the -wal file, not yet checkpointed.
    const { home, path } = fakeHome();
    stateDb(path, { ItemTable: { [CURSOR_TOKEN_KEY]: FAKE_TOKEN } }, { wal: true, keepOpen: true });
    const filesBefore = readdirSync(dirname(path)).sort();
    expect(await read(home)).toEqual({ accessToken: FAKE_TOKEN });
    expect(readdirSync(dirname(path)).sort()).toEqual(filesBefore);
  });

  it('leaves a rollback-journal database byte-identical, with nothing new beside it', async () => {
    // Rollback-journal mode, so any write at all would leave the main file
    // changed or a -journal beside it.
    const { home, path } = fakeHome();
    stateDb(path, { ItemTable: { [CURSOR_TOKEN_KEY]: FAKE_TOKEN } });
    const before = hash(path);
    const filesBefore = readdirSync(dirname(path)).sort();

    expect(await read(home)).toEqual({ accessToken: FAKE_TOKEN });
    expect(hash(path)).toBe(before);
    expect(readdirSync(dirname(path)).sort()).toEqual(filesBefore);
  });

  // Node takes a `file:` URL here from 22.15; before that the reader falls back
  // to the plain read-only open, which leaves the two files this case looks for.
  it.runIf(nodeAtLeast(22, 15))(
    'leaves a WAL database whose editor has closed byte-identical, with no -wal or -shm beside it',
    async () => {
      // Cursor's own file is WAL. A plain read-only open of one with no writer
      // left creates `-wal` and `-shm` beside it and leaves them there.
      const { home, path } = fakeHome();
      stateDb(path, { ItemTable: { [CURSOR_TOKEN_KEY]: FAKE_TOKEN } }, { wal: true });
      const before = hash(path);
      const filesBefore = readdirSync(dirname(path)).sort();
      expect(filesBefore).toEqual(['state.vscdb']);

      expect(await read(home)).toEqual({ accessToken: FAKE_TOKEN });
      expect(hash(path)).toBe(before);
      expect(readdirSync(dirname(path)).sort()).toEqual(filesBefore);
    }
  );

  it('is null with neither table, a missing row, an empty value, or a file that is not SQLite', async () => {
    const neither = fakeHome();
    stateDb(neither.path, { SomethingElse: { [CURSOR_TOKEN_KEY]: FAKE_TOKEN } });
    expect(await read(neither.home)).toBeNull();

    const noRow = fakeHome();
    stateDb(noRow.path, { ItemTable: { 'some/other.key': 'x' }, cursorDiskKV: {} });
    expect(await read(noRow.home)).toBeNull();

    const empty = fakeHome();
    stateDb(empty.path, { ItemTable: { [CURSOR_TOKEN_KEY]: '' } });
    expect(await read(empty.home)).toBeNull();

    const garbage = fakeHome();
    writeFileSync(garbage.path, 'this is not an SQLite database, only some text\n');
    expect(await read(garbage.home)).toBeNull();
  });
});
