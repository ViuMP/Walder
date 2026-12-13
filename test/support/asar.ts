/** A tiny real asar for the tests that read archives (check-asar, publish-release). */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Write a real (if tiny) asar containing exactly `paths`, so the checks are
 * exercised through the same header parser the script uses rather than through a
 * stubbed entry list. A file is empty unless `contents` gives it text or bytes.
 *
 * The format is four little-endian `uint32`s — 4, the pickle size, the header
 * string's pickle size, the header string's length — then the JSON, then the
 * concatenated file bodies.
 */
export function writeAsar(
  paths: readonly string[],
  unpacked: readonly string[] = [],
  contents: Readonly<Record<string, string | Buffer>> = {},
  /** Files written next to the archive: by default the Windows fullscreen helper. */
  beside: readonly string[] = ['fullscreen-win.ps1'],
  resources: readonly string[] = []
): string {
  interface Node {
    files: Record<string, Node | { size: number; offset: string; unpacked?: boolean }>;
  }
  const tree: Node = { files: {} };
  const bodies: Buffer[] = [];
  let offset = 0;
  for (const path of paths) {
    const parts = path.split('/');
    let node = tree;
    for (const part of parts.slice(0, -1)) {
      const existing = node.files[part];
      if (existing === undefined || !('files' in existing)) {
        const made: Node = { files: {} };
        node.files[part] = made;
        node = made;
      } else {
        node = existing;
      }
    }
    const leaf = parts[parts.length - 1] as string;
    const given = contents[path] ?? '';
    const body = typeof given === 'string' ? Buffer.from(given, 'utf8') : given;
    node.files[leaf] = {
      size: body.length,
      offset: String(offset),
      ...(unpacked.includes(path) ? { unpacked: true } : {})
    };
    bodies.push(body);
    offset += body.length;
  }

  const json = Buffer.from(JSON.stringify(tree), 'utf8');
  // The header string is padded to a multiple of four inside its pickle.
  const padding = (4 - (json.length % 4)) % 4;
  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(json.length + padding + 8, 4);
  prefix.writeUInt32LE(json.length + padding + 4, 8);
  prefix.writeUInt32LE(json.length, 12);

  // `resources` is the directory the archive sits in; a temp path has no
  // `.app/Contents/Resources`, so the default reads as a Windows archive.
  const dir = join(mkdtempSync(join(tmpdir(), 'walder-asar-')), ...resources);
  mkdirSync(dir, { recursive: true });
  for (const name of beside) writeFileSync(join(dir, name), '');
  const file = join(dir, 'app.asar');
  writeFileSync(file, Buffer.concat([prefix, json, Buffer.alloc(padding), ...bodies]));
  return file;
}
