/**
 * The packaged archive, checked from the test suite.
 *
 * `scripts/check-asar.ts` is the real gate — `dist:mac` and `dist:win` run it on
 * their output, so a packaging run cannot finish with the wrong contents. This
 * file exists for the other half of the problem: the *rules* are code, and code
 * that only ever runs at the end of a fifteen-minute packaging run is code nobody
 * exercises. So the rule engine is unit-tested against synthetic entry lists here
 * (fast, always run), and then applied to whatever real archive happens to be
 * lying in `release/` (skipped when there is none, because a clean checkout has
 * no build).
 *
 * The synthetic half is the part that catches the regression this was written
 * for: `win.files` in `electron-builder.yml` replaces the top-level list rather
 * than extending it, and the Windows installer shipped `/src`, `/test`, `/art`,
 * `/design`, `/docs`, `/scripts`, the tsconfigs and the README inside `app.asar`.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { asarEntries, checkAsar, findAsars, platformOf, runtimeClosure,
  asarPackageVersion, packedWithGetWindows, runCheck
} from '../scripts/check-asar';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const NODE_MODULES = join(root, 'node_modules');

/**
 * Write a real (if tiny) asar containing exactly `paths`, so the checks are
 * exercised through the same header parser the script uses rather than through a
 * stubbed entry list. Every file is empty: nothing here reads contents.
 *
 * The format is four little-endian `uint32`s — 4, the pickle size, the header
 * string's pickle size, the header string's length — then the JSON, then the
 * concatenated file bodies.
 */
function writeAsar(
  paths: readonly string[],
  unpacked: readonly string[] = [],
  contents: Readonly<Record<string, string>> = {},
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
    const body = Buffer.from(contents[path] ?? '', 'utf8');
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

/** The minimum a passing archive contains, so a test can add one bad entry to it. */
function goodEntries(): string[] {
  return [
    'package.json',
    'out/main/index.js',
    'out/renderer/assets/bark-test.wav',
    'out/preload/index.js',
    'build/trayTemplate.png',
    ...runtimeClosure(NODE_MODULES, ['electron-store']).map(
      (pkg) => `node_modules/${pkg}/package.json`
    )
  ];
}

describe('the asar header reader', () => {
  it('lists every file and no directories', () => {
    const file = writeAsar(['package.json', 'out/main/index.js', 'node_modules/x/index.js']);
    expect(asarEntries(file).sort()).toEqual([
      'node_modules/x/index.js',
      'out/main/index.js',
      'package.json'
    ]);
  });

  it('refuses a file that is not an asar', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'walder-asar-')), 'app.asar');
    writeFileSync(file, Buffer.from('this is not an archive at all', 'utf8'));
    expect(() => asarEntries(file)).toThrow(/does not look like an asar/u);
  });
});

describe('runtimeClosure', () => {
  it("finds electron-store's real dependencies, not just the top level", () => {
    const closure = runtimeClosure(NODE_MODULES, ['electron-store']);
    // `conf` is a direct dependency; `ajv` is two levels down. Both must be in
    // the archive, and the second is the one a hand-maintained list forgets.
    expect(closure).toContain('electron-store');
    expect(closure).toContain('conf');
    expect(closure).toContain('ajv');
  });

  it('ignores a package that is not installed rather than throwing', () => {
    expect(runtimeClosure(NODE_MODULES, ['nothing-is-called-this'])).toEqual([]);
  });
});

describe('platformOf', () => {
  it('reads the platform off the path electron-builder produced', () => {
    expect(platformOf(join('release', 'mac-arm64', 'Walder.app', 'Contents', 'Resources', 'app.asar'))).toBe('mac');
    expect(platformOf(join('release', 'win-unpacked', 'resources', 'app.asar'))).toBe('win');
  });
});

describe('checkAsar', () => {
  it('passes an archive with only the packaged product in it', () => {
    const report = checkAsar(writeAsar(goodEntries()), NODE_MODULES);
    expect(report.platform).toBe('win');
    expect(report.problems).toEqual([]);
  });

  it('passes a mac archive with its fullscreen helper beside it', () => {
    const file = writeAsar(goodEntries(), [], {}, ['fullscreen-mac.jxa'], ['Walder.app', 'Contents', 'Resources']);
    const report = checkAsar(file, NODE_MODULES);
    expect(report.platform).toBe('mac');
    expect(report.problems).toEqual([]);
  });

  // The helper is an extraResource, so it is beside the archive and no rule
  // about the archive's contents can see it go missing. Without it the watch
  // never arms: this is the guard `get-windows` on mac had until 2026-11-29.
  it.each([
    ['win', 'fullscreen-win.ps1', [] as string[]],
    ['mac', 'fullscreen-mac.jxa', ['Walder.app', 'Contents', 'Resources']]
  ])('rejects a %s archive without %s beside it', (platform, helper, resources) => {
    // The other platform's script does not count.
    const other = helper === 'fullscreen-win.ps1' ? 'fullscreen-mac.jxa' : 'fullscreen-win.ps1';
    const report = checkAsar(writeAsar(goodEntries(), [], {}, [other], resources), NODE_MODULES);
    expect(report.platform).toBe(platform);
    expect(report.problems).toEqual([
      `missing ${helper} beside app.asar — the fullscreen watch cannot start its helper`
    ]);
  });

  /*
   * The C1 regression itself, entry by entry: each of these was in every Windows
   * installer built before 2026-09-08.
   */
  it.each([
    ['src/main/index.ts', 'src/'],
    ['test/behaviour.test.ts', 'test/'],
    ['art/walder.json', 'art/'],
    ['design/references/pose.png', 'design/'],
    ['docs/QA-CHECKLIST.md', 'docs/'],
    ['scripts/sync-sheet.ts', 'scripts/'],
    ['README.md', 'README.md'],
    ['tsconfig.node.json', 'tsconfig*.json'],
    ['vitest.config.ts', '*.config.ts'],
    ['electron-builder.yml', 'electron-builder.yml'],
    ['out/main/index.js.map', 'a source map']
  ])('rejects %s', (entry, label) => {
    const report = checkAsar(writeAsar([...goodEntries(), entry]), NODE_MODULES);
    expect(report.problems.some((p) => p.includes(label))).toBe(true);
  });

  it('rejects the native build tooling, hoisted or nested', () => {
    for (const entry of [
      'node_modules/@mapbox/node-pre-gyp/lib/main.js',
      'node_modules/node-gyp/bin/node-gyp.js',
      'node_modules/some-addon/node_modules/node-gyp/bin/node-gyp.js',
      'node_modules/node-addon-api/napi.h'
    ]) {
      const report = checkAsar(writeAsar([...goodEntries(), entry]), NODE_MODULES);
      expect(report.problems.some((p) => p.includes('native build tooling')), entry).toBe(true);
    }
  });

  it('rejects an archive missing a runtime dependency', () => {
    const without = goodEntries().filter((entry) => !entry.startsWith('node_modules/conf/'));
    const report = checkAsar(writeAsar(without), NODE_MODULES);
    expect(report.problems.some((p) => p.includes('node_modules/conf'))).toBe(true);
  });

  it('rejects an archive with no main entry point', () => {
    const without = goodEntries().filter((entry) => entry !== 'out/main/index.js');
    expect(checkAsar(writeAsar(without), NODE_MODULES).problems).toContain('missing out/main/index.js');
  });

  it('rejects an archive missing the opt-in bark asset', () => {
    const without = goodEntries().filter((entry) => entry !== 'out/renderer/assets/bark-test.wav');
    expect(checkAsar(writeAsar(without), NODE_MODULES).problems).toContain('missing bundled bark sound');
  });
});

/*
 * The real thing, when there is one. `--dir` builds leave `app.asar` behind;
 * `release/` is gitignored, so this is skipped in a clean checkout and on any
 * machine that has not packaged.
 */
describe('asarPackageVersion', () => {
  it('reads the packaged version out of the archive, and null when it cannot', () => {
    const entries = goodEntries();
    const versioned = writeAsar(entries, [], {
      'out/main/index.js': 'console.log(1)',
      'package.json': JSON.stringify({ name: 'walder', version: '9.9.9' })
    });
    expect(asarPackageVersion(versioned)).toBe('9.9.9');
    // An empty package.json, or one left unpacked beside the archive.
    expect(asarPackageVersion(writeAsar(entries))).toBeNull();
    expect(asarPackageVersion(writeAsar(entries, ['package.json']))).toBeNull();
  });
});

describe('the check:asar CLI', () => {
  it('skips an archive of another version instead of failing on it', () => {
    // 2026-11-13: `dist:mac` leaves the last Windows unpack in release/, and
    // the CLI used to check it too. A copy of the script in a scratch root, so
    // its `release/` and `package.json` are ours to arrange.
    const scratch = mkdtempSync(join(tmpdir(), 'walder-check-asar-cli-'));
    mkdirSync(join(scratch, 'scripts'));
    copyFileSync(join(root, 'scripts', 'check-asar.ts'), join(scratch, 'scripts', 'check-asar.ts'));
    writeFileSync(join(scratch, 'package.json'), JSON.stringify({ version: '9.9.9' }));
    const stale = join(scratch, 'release', 'win-unpacked', 'resources');
    mkdirSync(stale, { recursive: true });
    copyFileSync(
      writeAsar(['package.json'], [], { 'package.json': JSON.stringify({ version: '1.0.0' }) }),
      join(stale, 'app.asar')
    );
    const run = spawnSync(
      process.execPath,
      [join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(scratch, 'scripts', 'check-asar.ts')],
      { encoding: 'utf8' }
    );
    expect(run.stdout).toMatch(/skip\s+release[\\/]win-unpacked[\\/]resources[\\/]app\.asar\s+\(not 9\.9\.9\)/);
    expect(run.stderr).not.toContain('FAIL');
    expect(run.stderr).toContain('no app.asar of 9.9.9');
    expect(run.status).toBe(1);
  });

  it('checks the directory a dist script packaged into, not release/ (2026-11-19)', () => {
    const version = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string })
      .version;
    const out = mkdtempSync(join(tmpdir(), 'walder-dist-out-'));
    expect(runCheck(out)).toBe(1);
    const resources = join(out, 'mac-arm64', 'Walder.app', 'Contents', 'Resources');
    mkdirSync(resources, { recursive: true });
    copyFileSync(
      writeAsar(goodEntries(), [], { 'package.json': JSON.stringify({ version }) }),
      join(resources, 'app.asar')
    );
    // Without the helper beside it the archive is checked and fails.
    expect(runCheck(out)).toBe(1);
    writeFileSync(join(resources, 'fullscreen-mac.jxa'), '');
    expect(runCheck(out)).toBe(0);

    // An unpack of the same version packed before 2026-11-29 (it still ships
    // `get-windows` and has no helper) is skipped, not failed: with it beside a
    // good archive the run passes, and on its own there is nothing to check.
    const old = join(out, 'mac', 'Walder.app', 'Contents', 'Resources');
    mkdirSync(old, { recursive: true });
    copyFileSync(
      writeAsar([...goodEntries(), 'node_modules/get-windows/main'], [], {
        'package.json': JSON.stringify({ version })
      }),
      join(old, 'app.asar')
    );
    expect(runCheck(out)).toBe(0);
    expect(runCheck(join(out, 'mac'))).toBe(1);
  });
});

describe('the archives actually in release/', () => {
  const all = existsSync(join(root, 'release')) ? findAsars(join(root, 'release')) : [];
  // Only archives of *this* version: `release/` keeps the unpacked app of the
  // last `dist:*` run, and an archive built before a contract existed (the
  // bark asset, 2026-09-20) cannot satisfy it and should not fail a fresh
  // suite. A stale unpack is rebuilt by the next dist run, not by this test.
  const current = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string })
    .version;
  // And built from the same dependencies: the closure is read from today's
  // node_modules, so an archive packed with another electron-store (the
  // published 0.2.9 one, before the electron-store 12 update) cannot match it.
  const store = (
    JSON.parse(readFileSync(join(NODE_MODULES, 'electron-store', 'package.json'), 'utf8')) as {
      version: string;
    }
  ).version;
  const found = all.filter(
    (path) =>
      asarPackageVersion(path) === current &&
      asarPackageVersion(path, 'node_modules/electron-store/package.json') === store &&
      // …and after `get-windows` went (2026-11-29): the released 0.4.0 unpacks
      // are this version and predate the helper-beside-the-archive rule.
      !packedWithGetWindows(path)
  );

  it.runIf(found.length > 0)('every one of them satisfies the packaging contract', () => {
    for (const path of found) {
      const report = checkAsar(path, NODE_MODULES);
      expect(report.problems, `${path}\n${report.problems.join('\n')}`).toEqual([]);
    }
  });
});
