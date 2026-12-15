/**
 * The packaging file list, kept to one copy.
 *
 * A platform section's `files` in `electron-builder.yml` REPLACES the top-level
 * list rather than extending it. The Windows section once held only
 * `'!node_modules/get-windows/**\/*'`, which electron-builder read as "the whole
 * project directory except that", so every Windows installer shipped `/src`,
 * `/test`, `/art`, `/design`, `/docs`, `/scripts`, the tsconfigs and the README
 * inside `app.asar`. Until 2026-11-29 the list was repeated under `win` for that
 * one exclusion; `get-windows` is no longer a dependency, so no platform has a
 * reason for a list of its own, and one appearing is the old fault on its way
 * back. This test is the cheap half of the guard (`npm run check:asar`, run by
 * `dist:mac`/`dist:win`, is the half that reads the archive that was really
 * built).
 *
 * The YAML is read with a five-line indentation-aware reader rather than a
 * library: the only structure needed is "the list items under this key", and
 * `js-yaml` exists in this tree solely as a transitive dependency of
 * electron-builder, which is not something a test should rely on.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readText } from './support/host';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = join(root, 'electron-builder.yml');

/**
 * The `- …` items directly under `key:` at `indent` spaces, comments and blank
 * lines dropped. Stops at the first line that is not an item, a comment or a
 * blank at that indentation — which is the next key at the same or lower level.
 */
function listUnder(yaml: string, key: string, indent: number): string[] {
  const lines = yaml.split('\n');
  const head = `${' '.repeat(indent)}${key}:`;
  const at = lines.indexOf(head);
  expect(at, `${key}: not found at indent ${indent}`).toBeGreaterThanOrEqual(0);

  const pad = ' '.repeat(indent + 2);
  const items: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === '') continue;
    if (line.startsWith(`${pad}#`)) continue;
    if (!line.startsWith(`${pad}- `)) break;
    items.push(line.slice(pad.length + 2).trim());
  }
  return items;
}

describe('electron-builder.yml', () => {
  // Line endings normalised: everything below compares whole lines, and a
  // Windows checkout ends each one with CRLF (`test/support/host.ts`).
  const yaml = readText(CONFIG);

  it('has one file list: no platform section replaces it with its own', () => {
    // Settings only, so the prose that explains the old `win` list cannot match.
    const settings = yaml.split('\n').filter((line) => !line.trim().startsWith('#'));
    expect(settings.filter((line) => line.trimEnd() === 'files:')).toEqual(['files:']);
    expect(settings.filter((line) => /^\s+files:/u.test(line))).toEqual([]);
    // And nothing is unpacked: the one package that needed it is gone.
    expect(settings.some((line) => line.trim().startsWith('asarUnpack'))).toBe(false);
  });

  it('ships each platform its fullscreen helper as an extra resource', () => {
    const settings = yaml.split('\n').filter((line) => !line.trim().startsWith('#'));
    const mac = settings.slice(settings.indexOf('mac:'), settings.indexOf('win:'));
    const win = settings.slice(settings.indexOf('win:'), settings.indexOf('nsis:'));
    expect(mac).toContain('    - from: src/main/fullscreen-mac.jxa');
    expect(mac).toContain('      to: fullscreen-mac.jxa');
    expect(win).toContain('    - from: src/main/fullscreen-win.ps1');
    expect(win).toContain('      to: fullscreen-win.ps1');
  });

  it('actually ships something, so the list cannot be emptied by accident', () => {
    const shared = listUnder(yaml, 'files', 0);
    expect(shared).toContain('out/**/*');
    expect(shared).toContain('package.json');
    expect(shared).toContain('node_modules/**/*');
  });

  /*
   * THE SIGNING PAIR, which is one fact spread over two files.
   *
   * `identity: null` makes electron-builder SKIP signing, and what ships then is
   * the Electron binary's own linker signature: `Identifier=Electron`, `Sealed
   * Resources=none`. A quarantined copy of that bundle — i.e. any download —
   * makes macOS report **"Walder is damaged"**, a dialog with no Open Anyway
   * button. Every release through 0.2.2 shipped that way.
   *
   * `"-"` (ad-hoc) confers no trust and is not a certificate; it makes the
   * bundle coherent, so Gatekeeper's refusal is the ordinary one that System
   * Settings ▸ Privacy & Security ▸ Open Anyway clears. It only signs successfully
   * because `dist:mac` packages outside
   * the iCloud-synced working tree — see `//dist-mac-tmpdir` in package.json.
   * Neither half is any use alone, so both are pinned here.
   */
  it('signs the mac bundle ad-hoc rather than skipping signing', () => {
    // Settings only. The prose above `identity` quotes the old value, so a plain
    // substring search over the file would match its own explanation.
    const settings = yaml.split('\n').filter((line) => !line.trim().startsWith('#'));
    expect(settings).toContain('  identity: "-"');
    expect(settings.join('\n')).not.toContain('identity: null');
    // The hardened runtime is a notarisation requirement; with an ad-hoc
    // signature electron-builder warns it can stop the app launching.
    expect(settings).toContain('  hardenedRuntime: false');
  });

  /*
   * THE SIGNED OVERLAY (P1-14), prepared before a certificate existed. It must
   * extend the default rather than copy it — a second file list would drift —
   * and it must turn on exactly the signing half. The entitlements it names are
   * committed (the only thing in build/ that is) and hold the two JIT keys the
   * hardened runtime demands of Electron, and no sandbox.
   */
  it('has a signed overlay that extends the default and turns the signing half on', () => {
    const signed = readText(join(root, 'electron-builder.signed.yml'))
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'));
    expect(signed).toContain('extends: ./electron-builder.yml');
    expect(signed).toContain('  identity: Developer ID Application');
    expect(signed).toContain('  hardenedRuntime: true');
    expect(signed).toContain('  notarize: true');
    expect(signed).toContain('  entitlements: build/entitlements.mac.plist');
    expect(signed.join('\n')).not.toContain('files:');

    // Keys only: the plist's own comment names the sandbox key to say why it
    // is absent, which a whole-file search would read as its presence.
    const keys = Array.from(
      readFileSync(join(root, 'build/entitlements.mac.plist'), 'utf8').matchAll(/<key>([^<]+)<\/key>/g),
      (m) => m[1]
    );
    expect(keys).toEqual([
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.allow-unsigned-executable-memory'
    ]);

    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const signedScript: string = pkg.scripts['dist:mac:signed'];
    expect(signedScript).toContain('--config electron-builder.signed.yml');
    expect(signedScript).not.toContain('CSC_IDENTITY_AUTO_DISCOVERY=false');
    expect(pkg.scripts['postdist:mac:signed']).toContain('check:signed');
    for (const tool of ['codesign --verify --deep --strict', 'spctl --assess --type execute', 'stapler validate']) {
      expect(pkg.scripts['check:signed']).toContain(tool);
    }
  });

  it('packages macOS outside the working tree, where nothing re-stamps FinderInfo', () => {
    const pkg = readFileSync(join(root, 'package.json'), 'utf8');
    expect(JSON.parse(pkg).scripts['dist:mac']).toBe('npm run build && tsx scripts/dist-mac.ts');
    const distMac = readFileSync(join(root, 'scripts', 'dist-mac.ts'), 'utf8');
    // The output directory must be an absolute path outside the repository —
    // inside it, iCloud's file provider re-stamps `com.apple.FinderInfo` on every
    // `.app` within a second, and `codesign` refuses to sign through it.
    expect(distMac).toContain("join(tmpdir(), 'walder-dist')");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the script's literal source text is what is asserted
    expect(distMac).toContain('`--config.directories.output=${staging}`');
    // …and the artifacts must come back, to `release/` (where `npm run release`
    // reads them) or the caller's override, and be checked there.
    expect(distMac).toContain("spawnSync('ditto', [staging, out]");
    expect(distMac).toContain('runCheck(out)');
    // Both unpacks are cleared, the Apple Silicon one and the x64 one (PR #27).
    // Merging #27: keep this `dist:mac`, cut its "clears both unpacks" loop to
    // `dist:mac:signed`, and let this line cover `dist:mac`.
    expect(distMac).toContain("for (const app of ['mac-arm64', 'mac'])");
  });

  it('builds a dmg for Apple Silicon and one for Intel, and clears both unpacks', () => {
    const settings = yaml.split('\n').filter((line) => !line.trim().startsWith('#'));
    const mac = settings.slice(settings.indexOf('mac:'), settings.indexOf('win:'));
    expect(mac).toContain('        - arm64');
    expect(mac).toContain('        - x64');
    // The x64 app unpacks to release/mac; `ditto` merges, so a stale one would
    // otherwise survive a rebuild next to the fresh dmg.
    const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
    expect(scripts['dist:mac:signed']).toContain('rm -rf release/mac-arm64 release/mac &&');
    // dist:mac moved into scripts/dist-mac.ts (2026-11-19), which clears both unpacks in its output dir.
    expect(readFileSync(join(root, 'scripts/dist-mac.ts'), 'utf8')).toContain("['mac-arm64', 'mac']");
    expect(scripts['check:signed']).toContain('release/mac/Walder.app');
  });

  it('removes the Launch at login Run value on uninstall, but never on an update', () => {
    // 2026-11-13: the NSIS uninstaller left HKCU\...\Run\electron.app.Walder
    // behind. An update runs the old uninstaller with --updated, so without the
    // guard every update would switch Launch at login off.
    expect(yaml.split('\n')).toContain('  include: build/installer.nsh');
    const nsh = readText(join(root, 'build/installer.nsh'));
    expect(nsh).toMatch(
      /!macro customUnInstall\n\s*\$\{ifNot\} \$\{isUpdated\}\n\s*DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "com\.victorprehn\.walder"\n\s*DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "electron\.app\.Walder"\n\s*\$\{endIf\}\n!macroend/
    );
  });

  it("removes the Run value under the AppUserModelID the packaged app sets (Windows QA 2026-12-15)", () => {
    // Electron names the Run value after the AppUserModelID. The packaged
    // Windows build sets it to `appId`, so that is the name the uninstaller
    // must delete; deleting only `electron.app.Walder` left it behind.
    const nsh = readText(join(root, 'build/installer.nsh'));
    const appId = /^appId: (\S+)$/m.exec(yaml)?.[1];
    expect(appId).toBe('com.victorprehn.walder');
    expect(readText(join(root, 'src/main/index.ts'))).toContain(`app.setAppUserModelId('${appId}')`);
    expect(nsh).toContain(`DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "${appId}"`);
  });
});
