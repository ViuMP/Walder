/**
 * The release script's two decisions: which files go up, and what `gh` is told.
 *
 * Both are pure functions in `scripts/publish-release.ts`, and both are here
 * because a mistake in either is nearly invisible at the moment it is made:
 *
 *  - **The asset filter.** `release/` accumulates. A run that picked up last
 *    version's `.dmg` would attach it to this version's release — a download
 *    that installs the wrong build, with nothing on the page to say so. And
 *    `latest-mac.yml` is `electron-updater`'s feed file: publishing one would
 *    advertise an auto-update channel Walder does not have (an unsigned macOS
 *    app cannot usefully replace itself), so the app would be telling
 *    `electron-updater` clients something untrue.
 *  - **The argv.** `gh` is tolerant, so a misplaced flag lands as a release
 *    title rather than as an error, and nobody would notice until the page was
 *    read. In particular `--generate-notes` must never appear: it would build a
 *    changelog from the *release* repository's commits, which contains no code.
 *  - **The handbook.** The releases repository's README already promises the
 *    full guide ships inside each release, so leaving it off makes a live
 *    public page untrue — and it is untrue quietly, because a release with two
 *    installers on it looks complete. So the tests below pin three things: it
 *    is in the asset list, it reaches the argv, and a missing
 *    `docs/HANDBOOK.html` produces an instruction the owner can act on rather
 *    than a release published without it.
 *  - **What `--dry-run` runs.** A dry run that reached the network at all was a
 *    dry run that could fail on a missing login before printing the command it
 *    was asked about — and the flag exists precisely for the moment you are not
 *    sure. `ghPlan` is the decision, so the promise is checkable here.
 *
 * Nothing here runs `gh` or touches GitHub. The script itself only calls `main`
 * when it is the process entry point.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HANDBOOK_BUILD_COMMAND,
  HANDBOOK_SOURCE,
  chooseInstallers,
  differsFromBuild,
  ghPlan,
  handbookAsset,
  installerFacts,
  installerReport,
  handbookDisplayName,
  missingHandbookMessage,
  publishCalls,
  releaseArgs,
  refusedMessage,
  releaseAssets,
  splitReleaseNotes,
  stableAssetName,
  stableUploadArgs,
  uploadAssets
} from '../scripts/publish-release';
import type { InstallerFacts } from '../scripts/publish-release';
import { writeAsar } from './support/asar';
import { UPDATE_REPO } from '../src/core/update-check';

/** Metadata electron-builder writes beside the installers; none may go up. */
const NEVER_UPLOAD: readonly string[] = [
  'latest-mac.yml',
  'latest-linux.yml',
  'latest.yml',
  'builder-debug.yml',
  'builder-effective-config.yaml'
];

/** A `release/` directory as electron-builder leaves it after both builds. */
const DIRECTORY: readonly string[] = [
  '.icon-icns',
  'Walder-0.1.3-mac-arm64.dmg',
  'Walder-0.1.3-mac-arm64.dmg.blockmap',
  'Walder-0.1.3-mac-x64.dmg',
  'Walder-0.1.3-mac-x64.dmg.blockmap',
  'Walder-0.1.3-win-x64.exe',
  'Walder-0.1.3-win-x64.exe.blockmap',
  'builder-debug.yml',
  'builder-effective-config.yaml',
  'latest-mac.yml',
  'mac',
  'mac-arm64'
];

describe('releaseAssets', () => {
  it('takes the three installers and nothing else', () => {
    expect(releaseAssets(DIRECTORY, '0.1.3')).toEqual([
      'Walder-0.1.3-mac-arm64.dmg',
      'Walder-0.1.3-mac-x64.dmg',
      'Walder-0.1.3-win-x64.exe'
    ]);
  });

  it('never uploads the electron-updater feed or the build diagnostics', () => {
    const chosen = releaseAssets(DIRECTORY, '0.1.3');
    for (const name of NEVER_UPLOAD) expect(chosen).not.toContain(name);
  });

  it('leaves a previous version’s installer behind', () => {
    // The quiet disaster this prevents: `release/` accumulates, and an old .dmg
    // attached to a new release is a download that installs the wrong build.
    const mixed = [...DIRECTORY, 'Walder-0.1.2-mac-arm64.dmg', 'Walder-0.2.0-mac-arm64.dmg'];
    expect(releaseAssets(mixed, '0.1.3')).toEqual([
      'Walder-0.1.3-mac-arm64.dmg',
      'Walder-0.1.3-mac-x64.dmg',
      'Walder-0.1.3-win-x64.exe'
    ]);
  });

  it('ignores blockmaps, directories and anything that is not an installer', () => {
    expect(releaseAssets(DIRECTORY, '0.1.3').every((name) => /\.(dmg|exe)$/.test(name))).toBe(
      true
    );
  });

  it('is empty when nothing has been built for this version', () => {
    // Which is what makes the script say "run npm run dist:mac first" instead
    // of creating an empty release.
    expect(releaseAssets(DIRECTORY, '0.9.9')).toEqual([]);
    expect(releaseAssets([], '0.1.3')).toEqual([]);
  });

  it('takes just one installer when only one platform was built', () => {
    expect(releaseAssets(['Walder-0.1.3-mac-arm64.dmg', 'latest-mac.yml'], '0.1.3')).toEqual([
      'Walder-0.1.3-mac-arm64.dmg'
    ]);
  });

  it('takes only the exact names a build makes, not a prerelease or a copy', () => {
    // A prefix match took both as 0.1.3, under stable names of their own.
    const odd = ['Walder-0.1.3-rc.1-mac-arm64.dmg', 'Walder-0.1.3-mac-arm64 copy.dmg'];
    expect(releaseAssets([...DIRECTORY, ...odd], '0.1.3')).toEqual(releaseAssets(DIRECTORY, '0.1.3'));
  });
});

describe('chooseInstallers (2026-12-14)', () => {
  /** An installer made right after its unpack, from the current build. */
  const fresh: InstallerFacts = {
    mtimeMs: 2_000,
    unpacked: { version: '0.1.3', mtimeMs: 1_000, differsFromBuild: null }
  };
  const facts =
    (overrides: Record<string, InstallerFacts>) =>
    (name: string): InstallerFacts =>
      overrides[name] ?? fresh;

  it('uploads a correct set and lists other versions as left over', () => {
    const mixed = [...DIRECTORY, 'Walder-0.1.2-win-x64.exe', 'Walder-0.1.3-rc.1-mac-arm64.dmg'];
    expect(chooseInstallers(mixed, '0.1.3', facts({}))).toEqual({
      upload: ['Walder-0.1.3-mac-arm64.dmg', 'Walder-0.1.3-mac-x64.dmg', 'Walder-0.1.3-win-x64.exe'],
      accepted: [],
      refused: [],
      leftovers: ['Walder-0.1.2-win-x64.exe', 'Walder-0.1.3-rc.1-mac-arm64.dmg']
    });
  });

  it('still uploads a partial set', () => {
    const chosen = chooseInstallers(['Walder-0.1.3-mac-arm64.dmg', 'mac-arm64'], '0.1.3', facts({}));
    expect(chosen.upload).toEqual(['Walder-0.1.3-mac-arm64.dmg']);
    expect(chosen.refused).toEqual([]);
  });

  it('refuses a same-name installer built from older code', () => {
    // dist:win, a fix, then dist:mac alone: the .exe keeps its name and old code.
    const chosen = chooseInstallers(
      DIRECTORY,
      '0.1.3',
      facts({
        'Walder-0.1.3-win-x64.exe': {
          ...fresh,
          unpacked: { version: '0.1.3', mtimeMs: 1_000, differsFromBuild: 'out/main/index.js' }
        }
      })
    );
    expect(chosen.upload).toEqual(['Walder-0.1.3-mac-arm64.dmg', 'Walder-0.1.3-mac-x64.dmg']);
    expect(chosen.refused).toEqual([
      {
        name: 'Walder-0.1.3-win-x64.exe',
        reason:
          'it was packed from other code than the build in out/ (out/main/index.js differs); ' +
          'if out/ was rebuilt here since, `npm run build` on the release commit is enough; ' +
          'if it was built on another machine (the CI artifact, a PC), pass ' +
          '`-- --accept Walder-0.1.3-win-x64.exe`'
      }
    ]);
  });

  it('refuses an installer older than the app unpacked beside it', () => {
    // A dist:win that failed after unpacking leaves the previous .exe behind.
    const chosen = chooseInstallers(
      DIRECTORY,
      '0.1.3',
      facts({ 'Walder-0.1.3-win-x64.exe': { ...fresh, mtimeMs: 500 } })
    );
    expect(chosen.refused.map((r) => r.name)).toEqual(['Walder-0.1.3-win-x64.exe']);
    expect(chosen.refused[0]?.reason).toMatch(/older than the app in release\/win-unpacked/);
  });

  it('refuses an installer with no unpacked app, or one of another version', () => {
    const chosen = chooseInstallers(
      DIRECTORY,
      '0.1.3',
      facts({
        'Walder-0.1.3-mac-arm64.dmg': { mtimeMs: 2_000, unpacked: null },
        'Walder-0.1.3-mac-x64.dmg': {
          ...fresh,
          unpacked: { version: '0.1.2', mtimeMs: 1_000, differsFromBuild: null }
        }
      })
    );
    expect(chosen.upload).toEqual(['Walder-0.1.3-win-x64.exe']);
    expect(chosen.refused).toEqual([
      {
        name: 'Walder-0.1.3-mac-arm64.dmg',
        reason:
          'there is no unpacked app in release/mac-arm64 to check it against; if it was built ' +
          'on another machine (the CI artifact, a PC), pass `-- --accept Walder-0.1.3-mac-arm64.dmg`'
      },
      { name: 'Walder-0.1.3-mac-x64.dmg', reason: 'the app in release/mac is 0.1.2, not 0.1.3' }
    ]);
  });

  it('uploads an --accept installer without asking for its facts', () => {
    // The 0.4.0 route: the dmgs built here, the .exe from the CI artifact with
    // no win-unpacked/ beside it.
    const asked: string[] = [];
    const chosen = chooseInstallers(
      DIRECTORY,
      '0.1.3',
      (name) => {
        asked.push(name);
        return name.endsWith('.exe') ? { mtimeMs: 2_000, unpacked: null } : fresh;
      },
      ['Walder-0.1.3-win-x64.exe']
    );
    expect(chosen.upload).toEqual(releaseAssets(DIRECTORY, '0.1.3'));
    expect(chosen.accepted).toEqual(['Walder-0.1.3-win-x64.exe']);
    expect(chosen.refused).toEqual([]);
    expect(asked).not.toContain('Walder-0.1.3-win-x64.exe');
  });

  it('refuses an --accept name that is not this version’s exact installer here', () => {
    const entries = [...DIRECTORY, 'Walder-0.1.2-win-x64.exe', 'Walder-0.1.3-rc.1-win-x64.exe'];
    for (const name of ['Walder-0.1.2-win-x64.exe', 'Walder-0.1.3-rc.1-win-x64.exe', 'Walder-0.1.3-win-x64.exe']) {
      const present = name === 'Walder-0.1.3-win-x64.exe' ? DIRECTORY.filter((e) => e !== name) : entries;
      const chosen = chooseInstallers(present, '0.1.3', facts({}), [name]);
      expect(chosen.accepted).toEqual([]);
      expect(chosen.refused).toEqual([
        { name, reason: '--accept names no 0.1.3 installer in release/ by that exact name' }
      ]);
    }
  });

  it('says so when there is no build in out/ to compare with', () => {
    const chosen = chooseInstallers(
      ['Walder-0.1.3-win-x64.exe'],
      '0.1.3',
      facts({
        'Walder-0.1.3-win-x64.exe': {
          ...fresh,
          unpacked: { version: '0.1.3', mtimeMs: 1_000, differsFromBuild: 'out/' }
        }
      })
    );
    expect(chosen.refused[0]?.reason).toMatch(/^there is no build in out\/ to compare it with/);
  });

  it('stops on a refusal, and then lists nothing as "will upload"', () => {
    const chosen = chooseInstallers(
      DIRECTORY,
      '0.1.3',
      facts({ 'Walder-0.1.3-win-x64.exe': { mtimeMs: 2_000, unpacked: null } })
    );
    const report = installerReport('0.1.3', chosen);
    expect(report.stop).toBe(refusedMessage('0.1.3', chosen.refused));
    expect(report.lines).toEqual(['  refused      Walder-0.1.3-win-x64.exe']);
  });

  it('goes on with a clean set, and marks the accepted file', () => {
    const report = installerReport(
      '0.1.3',
      chooseInstallers([...DIRECTORY, 'Walder-0.1.2-win-x64.exe'], '0.1.3', facts({}), ['Walder-0.1.3-win-x64.exe'])
    );
    expect(report.stop).toBeNull();
    expect(report.lines).toEqual([
      '  will upload  Walder-0.1.3-mac-arm64.dmg',
      '  will upload  Walder-0.1.3-mac-x64.dmg',
      '  accepted by hand (no build to compare)  Walder-0.1.3-win-x64.exe',
      '  not uploaded Walder-0.1.2-win-x64.exe  (not a 0.1.3 installer)'
    ]);
  });

  it('stops with the build instruction when there is nothing at all', () => {
    expect(installerReport('0.1.3', chooseInstallers([], '0.1.3', facts({}))).stop).toMatch(
      /^no installers for 0\.1\.3 in release\/\.\n {2}Run `npm run dist:mac`/
    );
  });

  it('names each refused file, why, and the way out', () => {
    const text = refusedMessage('0.1.3', [{ name: 'Walder-0.1.3-win-x64.exe', reason: 'why' }]);
    expect(text).toContain('Walder-0.1.3-win-x64.exe: why');
    expect(text).toContain('npm run dist:win');
    expect(text).toContain('delete the file to publish without it');
    expect(text.split('\n')).toHaveLength(3);
  });
});

describe('reading out/ and release/ (2026-12-14)', () => {
  // A real archive and a real out/, with a byte that is not valid UTF-8, so a
  // comparison through text would call two different files the same.
  const wav = Buffer.from([0x52, 0x49, 0xff, 0xfe]);
  const build = (): string => {
    const out = join(mkdtempSync(join(tmpdir(), 'walder-out-')), 'out');
    mkdirSync(join(out, 'main'), { recursive: true });
    writeFileSync(join(out, 'main', 'index.js'), 'main();');
    writeFileSync(join(out, 'bark.wav'), wav);
    writeFileSync(join(out, 'main', 'index.js.map'), '{}');
    writeFileSync(join(out, '.DS_Store'), 'finder');
    return out;
  };
  const packed = (wavBytes: Buffer, extra: readonly string[] = []): string =>
    writeAsar(['package.json', 'out/main/index.js', 'out/bark.wav', ...extra], [], {
      'out/main/index.js': 'main();',
      'out/bark.wav': wavBytes
    });

  it('is null when the archive holds the same out/, maps and dotfiles aside', () => {
    expect(differsFromBuild(packed(wav), build())).toBeNull();
  });

  it('names the first file whose bytes differ, binary included', () => {
    expect(differsFromBuild(packed(Buffer.from([0x52, 0x49, 0xff, 0xfd])), build())).toBe(
      'out/bark.wav'
    );
  });

  it('names a file only one side has', () => {
    expect(differsFromBuild(packed(wav, ['out/main/extra.js']), build())).toBe('out/main/extra.js');
  });

  it('is out/ when there is no build', () => {
    expect(differsFromBuild(packed(wav), join(tmpdir(), 'walder-no-such-out'))).toBe('out/');
  });

  it('is what installerFacts reads from a real release/ for each installer name', () => {
    // The disk glue: each name finds its own unpacked app (`mac` for x64),
    // reads its version and mtime, and compares its out/.
    const out = build();
    const unpack = (dir: readonly string[], version: string): string =>
      writeAsar(['package.json', 'out/main/index.js', 'out/bark.wav'], [], {
        'package.json': JSON.stringify({ version }),
        'out/main/index.js': 'main();',
        'out/bark.wav': wav
      }, [], dir);
    const armAsar = unpack(['mac-arm64', 'Walder.app', 'Contents', 'Resources'], '0.1.3');
    const release = join(armAsar, '..', '..', '..', '..', '..');
    const x64Dir = join(release, 'mac', 'Walder.app', 'Contents', 'Resources');
    mkdirSync(x64Dir, { recursive: true });
    copyFileSync(unpack([], '0.1.2'), join(x64Dir, 'app.asar'));
    for (const name of ['Walder-0.1.3-mac-arm64.dmg', 'Walder-0.1.3-mac-x64.dmg', 'Walder-0.1.3-win-x64.exe']) {
      writeFileSync(join(release, name), 'x');
    }
    utimesSync(armAsar, 1_000, 1_000);
    utimesSync(join(release, 'Walder-0.1.3-mac-arm64.dmg'), 2_000, 2_000);

    expect(installerFacts(release, '0.1.3', 'Walder-0.1.3-mac-arm64.dmg', out)).toEqual({
      mtimeMs: 2_000_000,
      unpacked: { version: '0.1.3', mtimeMs: 1_000_000, differsFromBuild: null }
    });
    expect(installerFacts(release, '0.1.3', 'Walder-0.1.3-mac-x64.dmg', out).unpacked?.version).toBe('0.1.2');
    expect(installerFacts(release, '0.1.3', 'Walder-0.1.3-win-x64.exe', out).unpacked).toBeNull();
  });
});

describe('stableAssetName', () => {
  it('strips the version segment from an installer', () => {
    expect(stableAssetName('Walder-0.1.3-mac-arm64.dmg')).toBe('Walder-mac-arm64.dmg');
    expect(stableAssetName('Walder-0.1.3-mac-x64.dmg')).toBe('Walder-mac-x64.dmg');
    expect(stableAssetName('Walder-0.1.3-win-x64.exe')).toBe('Walder-win-x64.exe');
  });

  it('is null for a blockmap', () => {
    expect(stableAssetName('Walder-0.1.3-mac-arm64.dmg.blockmap')).toBeNull();
  });

  it('is null for the electron-updater feed and other never-upload files', () => {
    for (const name of NEVER_UPLOAD) expect(stableAssetName(name)).toBeNull();
  });

  it('is null for the handbook, which keeps its own version-carrying label', () => {
    // The handbook already names itself per version via `handbookDisplayName`
    // and a `#label`; it has no `Walder-<version>-` prefix to strip.
    expect(stableAssetName('Walder-0.1.3-HANDBOOK.html')).toBeNull();
  });

  it('is null for anything without the Walder-<version>- prefix', () => {
    expect(stableAssetName('README.md')).toBeNull();
    expect(stableAssetName('')).toBeNull();
  });
});

describe('the handbook asset', () => {
  it('names itself after the version, not just HANDBOOK.html', () => {
    // Every release would otherwise offer a file called `HANDBOOK.html`, with
    // nothing on the page saying which build it documents.
    expect(handbookDisplayName('0.1.3')).toBe('Walder-0.1.3-HANDBOOK.html');
    expect(handbookDisplayName('0.2.0')).toBe('Walder-0.2.0-HANDBOOK.html');
  });

  it('is the repository file plus a gh display label', () => {
    // `gh release create` reads `path#label`, so nothing is copied anywhere and
    // a dry run stays a read-only operation.
    expect(handbookAsset('0.1.3')).toBe('docs/HANDBOOK.html#Walder-0.1.3-HANDBOOK.html');
    expect(handbookAsset('0.1.3')).toBe(`${HANDBOOK_SOURCE}#${handbookDisplayName('0.1.3')}`);
  });

  it('carries whatever absolute path the script resolved', () => {
    // `main` passes the path it actually checked with existsSync, so the label
    // and the file cannot come from two different places.
    expect(handbookAsset('0.1.3', '/repo/docs/HANDBOOK.html')).toBe(
      '/repo/docs/HANDBOOK.html#Walder-0.1.3-HANDBOOK.html'
    );
  });

  it('splits into exactly one argv element, label and all', () => {
    // The `#` is data inside one argument, not a separator a shell would see —
    // which is only true because execFileSync is given an array.
    const asset = handbookAsset('0.1.3');
    expect(asset.split(' ')).toHaveLength(1);
    expect(asset).not.toContain('&&');
    expect(asset).not.toContain(';');
    expect(asset).not.toContain('|');
  });

  it('actually exists in the repository', () => {
    // The promise this whole change exists to keep: the releases repo's README
    // says the guide ships in every release, so the file has to be there to
    // ship. If this fails, run the build command the failure message names.
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');
    expect(existsSync(join(root, ...HANDBOOK_SOURCE.split('/')))).toBe(true);
  });
});

describe('uploadAssets', () => {
  const installers = ['release/Walder-0.1.3-mac-arm64.dmg', 'release/Walder-0.1.3-win-x64.exe'];

  it('is the installers plus the handbook, in that order', () => {
    expect(uploadAssets({ installers, version: '0.1.3' })).toEqual([
      ...installers,
      'docs/HANDBOOK.html#Walder-0.1.3-HANDBOOK.html'
    ]);
  });

  it('adds the handbook even when only one platform was built', () => {
    expect(uploadAssets({ installers: installers.slice(0, 1), version: '0.1.3' })).toHaveLength(
      2
    );
  });

  it('never drops or reorders the installers', () => {
    const list = uploadAssets({ installers, version: '0.1.3' });
    expect(list.slice(0, installers.length)).toEqual(installers);
  });

  it('composes with releaseAssets the way the script does', () => {
    // The real pairing: the directory listing decides the installers, and the
    // handbook is appended to whatever that produced.
    const list = uploadAssets({
      installers: releaseAssets(DIRECTORY, '0.1.3'),
      version: '0.1.3'
    });
    expect(list).toEqual([
      'Walder-0.1.3-mac-arm64.dmg',
      'Walder-0.1.3-mac-x64.dmg',
      'Walder-0.1.3-win-x64.exe',
      'docs/HANDBOOK.html#Walder-0.1.3-HANDBOOK.html'
    ]);
  });

  it('still keeps the never-upload files out', () => {
    const list = uploadAssets({
      installers: releaseAssets(DIRECTORY, '0.1.3'),
      version: '0.1.3'
    });
    for (const name of NEVER_UPLOAD) expect(list).not.toContain(name);
  });
});

describe('missingHandbookMessage', () => {
  it('tells the owner the command that regenerates it', () => {
    // He is not a programmer and does not read the script: "the handbook is
    // missing" on its own is a dead end.
    const message = missingHandbookMessage(HANDBOOK_SOURCE);
    expect(message).toContain('docs/HANDBOOK.html');
    expect(message).toContain('python3 docs/handbook/build_walder.py');
    expect(message).toContain(HANDBOOK_BUILD_COMMAND);
  });

  it('reads as plain English, not as a stack trace', () => {
    const message = missingHandbookMessage(HANDBOOK_SOURCE);
    expect(message).toMatch(/missing/i);
    expect(message).not.toMatch(/Error|ENOENT|undefined/);
  });
});

describe('releaseArgs', () => {
  const assets = ['release/Walder-0.1.3-mac-arm64.dmg', 'release/Walder-0.1.3-win-x64.exe'];

  it('builds the exact argv, with the tag prefixed and the title spelled out', () => {
    expect(releaseArgs({ version: '0.1.3', repo: UPDATE_REPO, assets })).toEqual([
      'release',
      'create',
      'v0.1.3',
      '--repo',
      'ViuMP/Walder',
      '--title',
      'Walder 0.1.3',
      '--verify-tag',
      '--notes',
      'Walder 0.1.3',
      ...assets
    ]);
  });

  it('prefers a notes file when there is one', () => {
    const args = releaseArgs({
      version: '0.1.3',
      repo: UPDATE_REPO,
      assets,
      notesFile: 'docs/release-notes/v0.1.3.md'
    });
    expect(args).toContain('--notes-file');
    expect(args[args.indexOf('--notes-file') + 1]).toBe('docs/release-notes/v0.1.3.md');
    expect(args).not.toContain('--notes');
  });

  it('uses a given title in place of the default (2026-11-17)', () => {
    const args = releaseArgs({
      version: '0.2.9',
      repo: UPDATE_REPO,
      assets,
      title: 'v0.2.9: fixes from the 0.2.8 qa passes',
      notesFile: '/tmp/walder-release-x/notes.md'
    });
    expect(args[args.indexOf('--title') + 1]).toBe('v0.2.9: fixes from the 0.2.8 qa passes');
    expect(args[args.indexOf('--notes-file') + 1]).toBe('/tmp/walder-release-x/notes.md');
  });

  it('never asks GitHub to generate the notes', () => {
    // The release repository holds installers and no code, so generated notes
    // would be an empty or nonsensical changelog on a page people are sent to.
    for (const options of [
      { version: '0.1.3', repo: UPDATE_REPO, assets },
      { version: '0.1.3', repo: UPDATE_REPO, assets, notesFile: 'notes.md' }
    ]) {
      expect(releaseArgs(options)).not.toContain('--generate-notes');
    }
  });

  it('never passes --clobber, which gh release create does not have', () => {
    // 2026-11-13: it used to append --clobber when asked, and gh 2.96 rejected
    // the unknown flag on every such run. Replacing files is an upload (below).
    const legacy = { version: '0.1.3', repo: UPDATE_REPO, assets, clobber: true };
    expect(releaseArgs(legacy)).not.toContain('--clobber');
  });

  it('refuses to make a tag GitHub would put on the wrong commit', () => {
    // 2026-11-13: without --verify-tag an unpushed v<version> is created by
    // GitHub from the default branch's head, not from the version bump.
    expect(releaseArgs({ version: '0.1.3', repo: UPDATE_REPO, assets })).toContain(
      '--verify-tag'
    );
  });

  it('puts the files last, after every flag', () => {
    const args = releaseArgs({ version: '0.1.3', repo: UPDATE_REPO, assets });
    expect(args.slice(-assets.length)).toEqual(assets);
  });

  it('names the same repository the app checks', () => {
    // Imported from core rather than written out here, so the app and the script
    // cannot drift apart.
    const args = releaseArgs({ version: '0.1.3', repo: UPDATE_REPO, assets });
    expect(args[args.indexOf('--repo') + 1]).toBe(UPDATE_REPO);
  });

  it('is exactly what the plan carries as its create step', () => {
    // The link between the two exported halves: whatever `releaseArgs` builds is
    // what the real plan carries as its `create` step, and nothing rewrites it
    // on the way.
    const release = releaseArgs({ version: '0.1.3', repo: UPDATE_REPO, assets });
    const real = ghPlan({ dryRun: false, repo: UPDATE_REPO, version: '0.1.3', release });
    expect(real.find((call) => call.step === 'create')?.args).toEqual(release);
  });

  it('keeps every argument as its own array element', () => {
    // The whole reason `execFileSync` is used with an argv array: a shell string
    // would put a version or a notes path through word-splitting.
    const args = releaseArgs({
      version: '0.1.3',
      repo: UPDATE_REPO,
      assets: ['release/Walder 0.1.3.dmg']
    });
    expect(args).toContain('release/Walder 0.1.3.dmg');
    expect(args.every((arg) => !arg.includes('&&') && !arg.includes(';'))).toBe(true);
  });

  it('carries the handbook through to the argv, last and unaltered', () => {
    // The end-to-end shape of the promise: what `uploadAssets` decides is what
    // `gh` is handed, with the `#` label intact and nothing after it.
    const upload = uploadAssets({ installers: assets, version: '0.1.3' });
    const args = releaseArgs({ version: '0.1.3', repo: UPDATE_REPO, assets: upload });
    expect(args).toContain('docs/HANDBOOK.html#Walder-0.1.3-HANDBOOK.html');
    expect(args[args.length - 1]).toBe('docs/HANDBOOK.html#Walder-0.1.3-HANDBOOK.html');
    expect(args.slice(-upload.length)).toEqual(upload);
  });

  it('keeps the handbook when a notes file is also in play', () => {
    // The flags go before the files, so no combination of them may push the
    // handbook out of the list.
    const upload = uploadAssets({ installers: assets, version: '0.1.3' });
    const args = releaseArgs({
      version: '0.1.3',
      repo: UPDATE_REPO,
      assets: upload,
      notesFile: 'docs/release-notes/v0.1.3.md'
    });
    expect(args).toContain(handbookAsset('0.1.3'));
    expect(args.indexOf(handbookAsset('0.1.3'))).toBeGreaterThan(args.indexOf('--notes-file'));
  });
});

describe('stableUploadArgs', () => {
  const paths = ['/tmp/scratch/Walder-mac-arm64.dmg', '/tmp/scratch/Walder-win-x64.exe'];

  it('uploads onto the tagged release, with --clobber', () => {
    expect(stableUploadArgs({ version: '0.1.3', repo: UPDATE_REPO, paths })).toEqual([
      'release',
      'upload',
      'v0.1.3',
      ...paths,
      '--repo',
      UPDATE_REPO,
      '--clobber'
    ]);
  });

  it('keeps every argument as its own array element', () => {
    const args = stableUploadArgs({ version: '0.1.3', repo: UPDATE_REPO, paths });
    expect(args.every((arg) => !arg.includes('&&') && !arg.includes(';'))).toBe(true);
  });
});

describe('publishCalls', () => {
  const uploads = uploadAssets({
    installers: ['release/Walder-0.1.3-mac-arm64.dmg', 'release/Walder-0.1.3-win-x64.exe'],
    version: '0.1.3'
  });
  const stablePaths = ['/tmp/scratch/Walder-mac-arm64.dmg', '/tmp/scratch/Walder-win-x64.exe'];
  const release = releaseArgs({ version: '0.1.3', repo: UPDATE_REPO, assets: uploads });
  const calls = (replacing: boolean, stable = stablePaths): readonly (readonly string[])[] =>
    publishCalls({
      replacing,
      version: '0.1.3',
      repo: UPDATE_REPO,
      release,
      uploads,
      stablePaths: stable
    });

  it('creates a fresh release, then uploads the stable-named copies', () => {
    expect(calls(false)).toEqual([
      release,
      stableUploadArgs({ version: '0.1.3', repo: UPDATE_REPO, paths: stablePaths })
    ]);
    expect(calls(false, [])).toEqual([release]);
  });

  it('replaces an existing release with one upload of every file, and no create', () => {
    // 2026-11-13: `npm run release -- --clobber` on an existing tag used to run
    // `gh release create`, which fails on a tag already released (and has no
    // --clobber). Everything — installers, labelled handbook, stable copies —
    // goes up in one `gh release upload --clobber` instead.
    expect(calls(true)).toEqual([
      stableUploadArgs({
        version: '0.1.3',
        repo: UPDATE_REPO,
        paths: [...uploads, ...stablePaths]
      })
    ]);
    expect(calls(true)[0]).toContain(handbookAsset('0.1.3'));
    expect(calls(true).some((args) => args[1] === 'create')).toBe(false);
  });
});

describe('ghPlan', () => {
  const release = releaseArgs({
    version: '0.1.3',
    repo: UPDATE_REPO,
    assets: ['release/Walder-0.1.3-mac-arm64.dmg']
  });
  const plan = (dryRun: boolean): readonly (readonly string[])[] =>
    ghPlan({ dryRun, repo: UPDATE_REPO, version: '0.1.3', release }).map((call) => call.args);

  /** Every argument of every planned call, flattened — the whole argv surface. */
  const words = (dryRun: boolean): string[] => plan(dryRun).flat();

  it('plans one local call for a dry run, and nothing that touches GitHub', () => {
    // `gh --version` asks a local binary for its version number: worth doing, so
    // a missing CLI is reported, and not a network step.
    expect(plan(true)).toEqual([['--version']]);
  });

  it('names no network verb at all in a dry run', () => {
    // Spelled out one by one, because each of these ran before `--dry-run` was
    // consulted and each could end the script with GitHub's own error instead of
    // the command the owner asked to see.
    const argv = words(true);
    expect(argv).not.toContain('api');
    expect(argv).not.toContain('auth');
    expect(argv).not.toContain('status');
    expect(argv).not.toContain('release');
    expect(argv).not.toContain('view');
    expect(argv).not.toContain('create');
    // And nothing carrying the repository, which is the shape of every remote
    // call in this script.
    expect(argv.some((word) => word.includes(UPDATE_REPO))).toBe(false);
    expect(plan(true).some((call) => call.join(' ').includes('release view'))).toBe(false);
    expect(plan(true).some((call) => call.join(' ').includes('release create'))).toBe(false);
    expect(plan(true).some((call) => call.join(' ').includes('auth status'))).toBe(false);
  });

  it('plans the whole dance for a real run, in the order it has to happen', () => {
    // The order is the point: the login before the repository probe, the
    // "already released?" look-up before the publish, the URL after it.
    expect(
      ghPlan({ dryRun: false, repo: UPDATE_REPO, version: '0.1.3', release }).map(
        (call) => call.step
      )
    ).toEqual(['version', 'auth', 'commits', 'existing', 'create', 'url']);
    expect(plan(false)[1]).toEqual(['auth', 'status']);
    expect(plan(false)[2]).toEqual(['api', 'repos/ViuMP/Walder/commits?per_page=1']);
    expect(plan(false)[3]).toEqual([
      'release',
      'view',
      'v0.1.3',
      '--repo',
      UPDATE_REPO
    ]);
  });

  it('probes the CLI in both modes, and only that in a dry run', () => {
    // A dry run is a strict subset of a real one: the same first call, then it
    // stops.
    expect(plan(true)[0]).toEqual(plan(false)[0]);
    expect(plan(true)).toHaveLength(1);
    expect(plan(false).length).toBeGreaterThan(1);
  });

  it('never asks a shell to interpret anything', () => {
    // The file's own rule: `execFileSync` with an argv array, so no element may
    // need quoting to be safe.
    for (const call of plan(false)) {
      for (const word of call) {
        expect(word).not.toContain('&&');
        expect(word).not.toContain(';');
        expect(word).not.toContain('|');
      }
    }
  });

  it('omits stableUpload when there was nothing to re-upload under a stable name', () => {
    expect(
      ghPlan({ dryRun: false, repo: UPDATE_REPO, version: '0.1.3', release }).map(
        (call) => call.step
      )
    ).not.toContain('stableUpload');
  });

  it('places stableUpload between create and url when there is one', () => {
    const upload = stableUploadArgs({
      version: '0.1.3',
      repo: UPDATE_REPO,
      paths: ['/tmp/scratch/Walder-mac-arm64.dmg']
    });
    const steps = ghPlan({
      dryRun: false,
      repo: UPDATE_REPO,
      version: '0.1.3',
      release,
      stableUpload: upload
    });
    expect(steps.map((call) => call.step)).toEqual([
      'version',
      'auth',
      'commits',
      'existing',
      'create',
      'stableUpload',
      'url'
    ]);
    expect(steps.find((call) => call.step === 'stableUpload')?.args).toEqual(upload);
  });

  it('never plans stableUpload for a dry run, only the version probe', () => {
    const upload = stableUploadArgs({
      version: '0.1.3',
      repo: UPDATE_REPO,
      paths: ['/tmp/scratch/Walder-mac-arm64.dmg']
    });
    expect(
      ghPlan({ dryRun: true, repo: UPDATE_REPO, version: '0.1.3', release, stableUpload: upload })
    ).toEqual([{ step: 'version', args: ['--version'] }]);
  });

  it('prints the handbook in what a dry run shows', () => {
    // A dry run prints `ghPlan({ dryRun: false, … })` verbatim, one line per
    // call, which is the only place the owner can check the handbook is going
    // up before it goes up. Rendered here exactly as the script renders it.
    const withHandbook = releaseArgs({
      version: '0.1.3',
      repo: UPDATE_REPO,
      assets: uploadAssets({ installers: ['release/Walder-0.1.3-mac-arm64.dmg'], version: '0.1.3' })
    });
    const printed = ghPlan({
      dryRun: false,
      repo: UPDATE_REPO,
      version: '0.1.3',
      release: withHandbook
    }).map((call) => `  gh ${call.args.join(' ')}`);
    expect(
      printed.some((line) => line.includes('docs/HANDBOOK.html#Walder-0.1.3-HANDBOOK.html'))
    ).toBe(true);
    expect(printed.find((line) => line.includes('release create'))).toContain(
      handbookAsset('0.1.3')
    );
  });
});

describe('splitReleaseNotes (2026-11-17)', () => {
  it('takes the `## ` heading as the title and the rest as the body', () => {
    expect(splitReleaseNotes('## v0.2.9: headline\n\n2026-10-06\n\nText.\n')).toEqual({
      title: 'v0.2.9: headline',
      body: '2026-10-06\n\nText.\n'
    });
    expect(splitReleaseNotes('## v1.0.0: crlf\r\n\r\nBody')).toEqual({
      title: 'v1.0.0: crlf',
      body: 'Body'
    });
  });

  it('returns null for a file without a heading first, so it is sent as it is', () => {
    expect(splitReleaseNotes('Plain notes.\n## later heading\n')).toBeNull();
    expect(splitReleaseNotes('### v0.2.9: too deep\n')).toBeNull();
    expect(splitReleaseNotes('')).toBeNull();
  });

  it('splits every shipped notes file, title first', () => {
    const dir = new URL('../docs/release-notes/', import.meta.url);
    for (const name of readdirSync(dir).filter((file) => file.endsWith('.md'))) {
      const split = splitReleaseNotes(readFileSync(new URL(name, dir), 'utf8'));
      expect(split?.title.startsWith(`${name.slice(0, -'.md'.length)}: `), name).toBe(true);
      expect(split?.body.startsWith('##'), name).toBe(false);
    }
  });
});
