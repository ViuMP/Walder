/**
 * `npm run release` — publish the installers in `release/` and the user
 * handbook (`docs/HANDBOOK.html`) to the public releases repository, so the
 * app's update check can find the builds and a reader can find the guide.
 *
 * ## Why this script exists at all
 *
 * Releases are published on Walder's own public repo (`UPDATE_REPO`, imported
 * from `core/update-check.ts` so the app and this script cannot possibly name different ones). Publishing is therefore a
 * multi-step `gh` dance, and the steps that go wrong are exactly the ones that
 * are easy to get wrong by hand: forgetting to build first, uploading the
 * electron-builder metadata files, tagging a version that already has a
 * release, or running it against an empty repository that has no commit to tag.
 * Each of those has a check below with a message that says what to do next.
 *
 * ## The rules in the implementation
 *
 * **`execFileSync` with an argv array, never a shell string.** The version, the
 * notes and the file names all reach a command line, and a shell string would
 * put them through word-splitting and metacharacter expansion. There is no
 * `shell: true` anywhere in this file.
 *
 * **`--dry-run` is decided before anything reaches the network.** The steps are
 * planned up front by the pure `ghPlan`, and a dry run's plan holds one local
 * call (`gh --version`) — so the flag you type when you are *not* sure cannot
 * fail on a missing login or an absent repository before it has printed the
 * command you asked about.
 *
 * **`latest-mac.yml` and `builder-debug.yml` are never uploaded.** electron-vite
 * writes them next to the installers; the first is `electron-updater`'s feed and
 * Walder has no auto-updater (an unsigned macOS app cannot usefully replace
 * itself — see `core/update-check.ts`), so publishing one would advertise an
 * update channel that does not work. The second is build diagnostics about the
 * machine it was built on and belongs in no public place at all. Neither is
 * an installer name `releaseAssets` takes, so neither can go up.
 *
 * **Only this build's installers go up (2026-12-14).** The name has to be one
 * `electron-builder.yml` produces for this exact version, and the unpacked app
 * beside it has to be that version, no newer than the installer, and packed
 * from the same `out/` as the current build (`chooseInstallers`). A file named
 * for this version that fails stops the run, naming why; other versions'
 * installers are listed as not uploaded. A partial set is still a release.
 * An installer built on another machine (the Windows CI artifact, a PC) has no
 * build here to compare with, and a Windows host builds different `out/` bytes
 * (CRLF line endings, other hashed asset names), so it goes up only when named
 * with `-- --accept <file name>`; it must still be this version's exact name.
 *
 * **The handbook is required, not optional.** The releases repository's README
 * already tells people the full guide ships inside each release, so a release
 * published without `docs/HANDBOOK.html` makes a live public page lie. It is
 * therefore checked and reported exactly like a missing installer — the run
 * stops with the command that regenerates it — rather than being attached only
 * when it happens to be lying around.
 *
 * **Every installer also goes up under a version-less name.** `Walder-0.2.6-
 * mac-arm64.dmg` becomes `Walder-mac-arm64.dmg` too (`stableAssetName`; the Intel
 * `-mac-x64.dmg` likewise), copied
 * into a scratch directory first because a GitHub asset is named after the file
 * it was given — there is no separate "label" for an upload the way the
 * handbook gets one. That second copy is what lets the README and INSTALL.md
 * point at `.../releases/latest/download/Walder-mac-arm64.dmg`
 * once and never edit it again: "latest" always follows the newest tag, and the
 * file name under it never changes even though the version inside it does. It is uploaded with a `#` display label
 * (`gh release create` reads `path#label`) so the release page names it per
 * version, `Walder-<version>-HANDBOOK.html`, instead of showing the same bare
 * `HANDBOOK.html` on every release with nothing to say which build it documents.
 *
 * Usage:
 *   npm run release
 *   npm run release -- --notes-file docs/release-notes/v0.1.3.md
 *   npm run release -- --clobber          # replace an existing release's files
 *   npm run release -- --dry-run          # print the gh commands and stop,
 *                                         # without asking GitHub anything
 *   npm run release -- --accept Walder-1.0.0-win-x64.exe
 *                                         # upload an installer built on another
 *                                         # machine without the build check
 */
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join } from 'node:path';
import { UPDATE_REPO } from '../src/core/update-check';
import { asarEntries, asarFileBytes, asarPackageVersion } from './check-asar';
import { flag } from './cli';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Installer extensions worth publishing. */
const INSTALLER_EXTENSIONS: readonly string[] = ['.dmg', '.exe'];

/**
 * Every installer a build makes, by the part of its name after the version,
 * and where electron-builder leaves the unpacked app it was made from (the
 * Intel app goes to `mac`, not `mac-x64`: see `electron-builder.yml`).
 */
export const UNPACKED_ASAR: Readonly<Record<string, readonly string[]>> = {
  'mac-arm64.dmg': ['mac-arm64', 'Walder.app', 'Contents', 'Resources', 'app.asar'],
  'mac-x64.dmg': ['mac', 'Walder.app', 'Contents', 'Resources', 'app.asar'],
  'win-x64.exe': ['win-unpacked', 'resources', 'app.asar']
};

/**
 * The installers for `version` among `entries`, sorted.
 *
 * Only the exact names `artifactName` in `electron-builder.yml` produces for
 * this version. A prefix match let `Walder-1.0.0-rc.1-mac-arm64.dmg` or a
 * hand-made `Walder-1.0.0-mac-arm64 copy.dmg` go up as 1.0.0, under a stable
 * name of its own; and a `release/` directory still holding last version's
 * `.dmg` cannot have it attached to this version's release — which would be a
 * download that installs the wrong build, and the least visible possible
 * mistake.
 *
 * Pure, so the rule is unit-tested rather than discovered during a release.
 */
export function releaseAssets(entries: readonly string[], version: string): string[] {
  const names = Object.keys(UNPACKED_ASAR).map((rest) => `Walder-${version}-${rest}`);
  return entries.filter((name) => names.includes(name)).sort();
}

/**
 * What the script knows about one installer on disk. `unpacked` is the app
 * electron-builder unpacked beside it, or `null` when there is none.
 */
export interface InstallerFacts {
  readonly mtimeMs: number;
  readonly unpacked: {
    /** The `version` in its `app.asar`, `null` when unreadable. */
    readonly version: string | null;
    readonly mtimeMs: number;
    /** The first `out/` file that differs from the current build, `'out/'`
     *  when there is no build on disk, or `null` when they match. */
    readonly differsFromBuild: string | null;
  } | null;
}

export interface Refusal {
  readonly name: string;
  readonly reason: string;
}

/**
 * Why an installer named for this version is not this build's, or `null`.
 *
 * The name alone cannot say: a rebuild of one platform without `npm version`
 * (which CONTRIBUTING forbids, and nothing else stops) leaves the other
 * platform's installer from older code under the same name, and a `dist:win`
 * that fails after unpacking leaves the previous `.exe` beside a new unpack.
 * The installer itself cannot be opened cheaply, but the unpacked app it was
 * made from can, so it is checked against that: the same version, an
 * installer no older than it, and the same `out/` bytes as the current build.
 * Every `dist:*` runs `npm run build` first, and on one machine that build is
 * reproducible (the same bytes in two runs here, and in the 0.3.0 mac and
 * Windows pair, both built on the Mac), so `dist:mac` then `dist:win` passes
 * and a stale half fails. A build on another host is not comparable: the
 * 0.4.0 CI `.exe` differs in 12 of 21 `out/` files. That case is `--accept`.
 */
function staleReason(name: string, version: string, facts: InstallerFacts): string | null {
  const rest = name.slice(`Walder-${version}-`.length);
  const dir = `release/${UNPACKED_ASAR[rest]?.[0] ?? '?'}`;
  const { unpacked } = facts;
  const elsewhere = `if it was built on another machine (the CI artifact, a PC), pass \`-- --accept ${name}\``;
  if (unpacked === null) return `there is no unpacked app in ${dir} to check it against; ${elsewhere}`;
  if (unpacked.version !== version) {
    return `the app in ${dir} is ${unpacked.version ?? 'unreadable'}, not ${version}`;
  }
  if (facts.mtimeMs < unpacked.mtimeMs) {
    return `it is older than the app in ${dir}: a later build stopped before making a new installer`;
  }
  if (unpacked.differsFromBuild === 'out/') {
    return 'there is no build in out/ to compare it with: run `npm run build` on the release commit';
  }
  if (unpacked.differsFromBuild !== null) {
    return (
      `it was packed from other code than the build in out/ (${unpacked.differsFromBuild} differs); ` +
      `if out/ was rebuilt here since, \`npm run build\` on the release commit is enough; ${elsewhere}`
    );
  }
  return null;
}

/** What `chooseInstallers` decided; `accepted` is a subset of `upload`. */
export interface Chosen {
  readonly upload: string[];
  readonly accepted: string[];
  readonly refused: Refusal[];
  readonly leftovers: string[];
}

/**
 * Sort `release/` into what goes up, what is refused, and the other installers
 * left there.
 *
 * `refused` are this version's names that are not this build (`staleReason`),
 * and stop the run: publishing the rest without them would be the same silent
 * mistake one step removed. `leftovers` are other versions' installers, which
 * `release/` accumulates: listed, not uploaded, and not a reason to stop. A
 * partial set (only `dist:mac`, or only `dist:win`) is still a release.
 * `accept` are the `--accept` names: uploaded unchecked (and in `accepted`),
 * but only if each is this version's exact installer name in `release/`;
 * any other name is refused, so a typo cannot pass quietly.
 *
 * Pure: the facts are passed in, so the tests need no real installer.
 */
export function chooseInstallers(
  entries: readonly string[],
  version: string,
  facts: (name: string) => InstallerFacts,
  accept: readonly string[] = []
): Chosen {
  const named = releaseAssets(entries, version);
  const upload: string[] = [];
  const refused: Refusal[] = [];
  for (const name of accept) {
    if (!named.includes(name)) {
      refused.push({ name, reason: `--accept names no ${version} installer in release/ by that exact name` });
    }
  }
  const accepted = named.filter((name) => accept.includes(name));
  for (const name of named) {
    const reason = accepted.includes(name) ? null : staleReason(name, version, facts(name));
    if (reason === null) upload.push(name);
    else refused.push({ name, reason });
  }
  const leftovers = entries
    .filter((name) => name.startsWith('Walder-') && !named.includes(name))
    .filter((name) => INSTALLER_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext)))
    .sort();
  return { upload, accepted, refused, leftovers };
}

/**
 * The installer lines to print, and the message to stop with (`null` to go on).
 *
 * With a refusal nothing is listed as "will upload", since nothing will be;
 * the run still goes on to the handbook check before it stops, so one dry run
 * names every problem. Pure, so the stop itself is a unit test.
 */
export function installerReport(version: string, chosen: Chosen): { lines: string[]; stop: string | null } {
  const stopping = chosen.refused.length > 0;
  const lines = [
    ...(stopping ? [] : chosen.upload.filter((name) => !chosen.accepted.includes(name)))
      .map((name) => `  will upload  ${name}`),
    ...chosen.accepted.map((name) => `  accepted by hand (no build to compare)  ${name}`),
    ...chosen.refused.map(({ name }) => `  refused      ${name}`),
    ...chosen.leftovers.map((name) => `  not uploaded ${name}  (not a ${version} installer)`)
  ];
  if (stopping) return { lines, stop: refusedMessage(version, chosen.refused) };
  if (chosen.upload.length > 0) return { lines, stop: null };
  return {
    lines,
    stop:
      `no installers for ${version} in release/.\n` +
      '  Run `npm run dist:mac` (and/or `npm run dist:win`) first — the files are\n' +
      `  named Walder-${version}-mac-arm64.dmg, Walder-${version}-mac-x64.dmg and Walder-${version}-win-x64.exe.`
  };
}

/**
 * What to print when an installer is refused. Exported so the wording is
 * pinned by a test: it names each file, why, and the two ways out.
 */
export function refusedMessage(version: string, refused: readonly Refusal[]): string {
  return (
    `${refused.length === 1 ? 'an installer' : 'installers'} named for ${version} ` +
    `${refused.length === 1 ? 'is' : 'are'} not from this build:\n` +
    refused.map((r) => `  ${r.name}: ${r.reason}\n`).join('') +
    '  Rebuild with `npm run dist:mac` / `npm run dist:win`, or delete the file to publish without it.'
  );
}

/**
 * `Walder-0.2.6-mac-arm64.dmg` -> `Walder-mac-arm64.dmg`; `null` for anything
 * that is not an installer — a blockmap, an update-feed yml, the handbook.
 *
 * Pure, so the rule that decides what a stable download link points at is a
 * unit test rather than something you find out by refreshing a release page.
 */
export function stableAssetName(fileName: string): string | null {
  const match = /^Walder-\d+\.\d+\.\d+-(.+)$/.exec(fileName);
  const rest = match?.[1];
  if (rest === undefined) return null;
  if (!INSTALLER_EXTENSIONS.some((ext) => rest.toLowerCase().endsWith(ext))) return null;
  return `Walder-${rest}`;
}

/**
 * The handbook, as a path relative to the repository root.
 *
 * Written out once and exported so the script, the failure message and the test
 * cannot disagree about which file the release is promising.
 */
export const HANDBOOK_SOURCE = 'docs/HANDBOOK.html';

/** The command that rebuilds the handbook, named in the failure message. */
export const HANDBOOK_BUILD_COMMAND = 'python3 docs/handbook/build_walder.py';

/**
 * What the handbook is called *on the release page*.
 *
 * The file on disk is version-less — it is the current handbook, rebuilt in
 * place — but a release page is a permanent record of one build, and three
 * releases each offering a file called `HANDBOOK.html` gives a reader no way to
 * tell which one belongs to the version they are running. So the display name
 * carries the version, matching `artifactName` in `electron-builder.yml` and
 * putting the handbook next to its installers in the listing.
 */
export function handbookDisplayName(version: string): string {
  return `Walder-${version}-HANDBOOK.html`;
}

/**
 * The handbook as one `gh` asset argument: `path#display-name`.
 *
 * `gh release create` documents this form ("To define a display label for an
 * asset, append text starting with `#` after the file name"), which is why
 * nothing is copied into `release/` first: a copy would be a write performed
 * during `--dry-run` — or, if skipped on a dry run, a printed command naming a
 * file that does not exist — and a stale copy left behind from the previous
 * version is precisely the class of mistake `releaseAssets` exists to prevent.
 *
 * The `#` never reaches a shell: like every other argument here it is one
 * element of an `execFileSync` argv array.
 */
export function handbookAsset(version: string, path: string = HANDBOOK_SOURCE): string {
  return `${path}#${handbookDisplayName(version)}`;
}

/**
 * Everything a release uploads: the installers first, the handbook last.
 *
 * Kept separate from `releaseAssets` because the two answer different
 * questions. `releaseAssets` reads a directory listing and decides which of
 * those files belong to this version; the handbook is not in that directory and
 * is not optional, so it is composed on afterwards rather than filtered in.
 *
 * Pure, so "every release carries the handbook" is a unit test and not a thing
 * anyone has to remember at release time.
 */
export function uploadAssets(options: {
  readonly installers: readonly string[];
  readonly version: string;
  readonly handbookPath?: string;
}): string[] {
  return [...options.installers, handbookAsset(options.version, options.handbookPath)];
}

/**
 * What to print when the handbook is not there.
 *
 * Exported so the wording is pinned by a test: it is the only instruction the
 * owner gets, he does not read this file, and "regenerate it" without the
 * command is not an instruction.
 */
export function missingHandbookMessage(path: string): string {
  return (
    `the handbook ${path} is missing, and every release ships it.\n` +
    `  Regenerate it with \`${HANDBOOK_BUILD_COMMAND}\`, then run this again.`
  );
}

/**
 * The argv for `gh release create`.
 *
 * `--notes-file` or `--notes`, and **never `--generate-notes`**: that asks
 * GitHub to write the notes from the commits of the *release repository*, which
 * contains no code and no history — it would produce an empty or nonsensical
 * changelog on a page the owner points people at.
 *
 * `--verify-tag` (2026-11-13): without it, a tag that was never pushed is made
 * by GitHub from the default branch's latest commit, not the version bump, and
 * since 0.2.8 this repository is the code repository, so that is the public
 * source tag. With it, gh stops and says the tag is missing: push first
 * (`git push --follow-tags`).
 *
 * No `--clobber` here (2026-11-13): `gh release create` has no such flag and
 * rejected every run that passed it. Replacing the files on an existing release
 * is an upload, which `main` does with `stableUploadArgs`.
 *
 * Pure and exported so the exact argv is pinned by a test. Getting this wrong is
 * not something a dry run would necessarily show: `gh` is tolerant, and a
 * misplaced flag can end up as a release title.
 */
export function releaseArgs(options: {
  readonly version: string;
  readonly repo: string;
  readonly assets: readonly string[];
  /** From the notes file's `## ` heading (`splitReleaseNotes`); `Walder <version>` without one. */
  readonly title?: string;
  readonly notesFile?: string;
  readonly notes?: string;
}): string[] {
  const args = [
    'release',
    'create',
    `v${options.version}`,
    '--repo',
    options.repo,
    '--title',
    options.title ?? `Walder ${options.version}`,
    '--verify-tag'
  ];
  if (options.notesFile !== undefined) args.push('--notes-file', options.notesFile);
  else args.push('--notes', options.notes ?? `Walder ${options.version}`);
  args.push(...options.assets);
  return args;
}

/**
 * Split a release-notes file into the release title and its body.
 *
 * The notes in `docs/release-notes/` open with `## v0.2.9: headline`. That line
 * becomes the release title (the text after `## `) and the rest the body, so the
 * release page does not print the headline twice. A file without such a first
 * line (a hand-written `--notes-file`) returns `null`: the default title, and
 * the file sent as it is.
 */
export function splitReleaseNotes(text: string): { title: string; body: string } | null {
  const match = /^## (.+)\r?\n?/u.exec(text);
  const title = match?.[1]?.trim();
  if (match === null || title === undefined || title === '') return null;
  return { title, body: text.slice(match[0].length).replace(/^\s*\n/u, '') };
}

/**
 * The `gh` invocations a run makes, and the step each one is.
 *
 * `version` is `gh --version`, which is a local capability probe and reaches no
 * network. Of the rest, `auth` is `gh auth status`, `commits` the
 * empty-repository probe, `existing` the "is this version already released"
 * look-up, `create` the publish itself, `stableUpload` the second, version-less
 * copy of each installer (absent when there is nothing to re-upload under a
 * stable name), and `url` the tidy link printed at the end.
 */
export type GhStep = 'version' | 'auth' | 'commits' | 'existing' | 'create' | 'stableUpload' | 'url';

export interface GhCall {
  readonly step: GhStep;
  readonly args: readonly string[];
}

/**
 * The argv for `gh release upload`: the stable-named copies, filed onto the
 * release `create` just made.
 *
 * `--clobber` because the whole point of the stable name is that every release
 * reuses it — this call is expected to overwrite whatever the previous release
 * left under the same name, on a *different* tag where it is otherwise a no-op.
 *
 * Pure and exported for the same reason as `releaseArgs`: the argv is pinned by
 * a test rather than discovered by reading what actually got published.
 */
export function stableUploadArgs(options: {
  readonly version: string;
  readonly repo: string;
  readonly paths: readonly string[];
}): string[] {
  return [
    'release',
    'upload',
    `v${options.version}`,
    ...options.paths,
    '--repo',
    options.repo,
    '--clobber'
  ];
}

/**
 * Which `gh` calls a run will make, in order — the whole of the `--dry-run`
 * promise, as data.
 *
 * **A dry run must decide it is a dry run before it touches the network.** It
 * did not: `gh auth status`, the empty-repo `gh api` probe and `gh release view`
 * all ran first, and only then was `--dry-run` consulted. So `npm run release --
 * --dry-run` — the thing you type when you are *not* sure, on a machine that may
 * not be logged in, against a repository that may not exist — could fail with
 * "you are not signed in to GitHub" and never print the command it was asked
 * about. It also meant the flag's promise ("prints the command without
 * publishing", README) was true only of the last step.
 *
 * So the plan is computed once, from local inputs, and `main` runs exactly what
 * it names — with one exception (2026-11-13): `--clobber` on a release that
 * already exists swaps `create` and `stableUpload` for the single upload
 * `publishCalls` returns, which a dry run cannot predict because it never asks
 * GitHub whether the release exists. A dry run names one call, `gh --version`:
 * it is worth telling someone the CLI is missing, and asking a local binary for
 * its version number is not a network step.
 *
 * Pure and exported so the promise is a unit test rather than a thing you find
 * out by watching `gh` in a process monitor.
 */
export function ghPlan(options: {
  readonly dryRun: boolean;
  readonly repo: string;
  readonly version: string;
  readonly release: readonly string[];
  /** `stableUploadArgs(...)` output, or `null`/omitted when there is nothing
   *  to re-upload under a stable name (no installer matched one). */
  readonly stableUpload?: readonly string[] | null;
}): readonly GhCall[] {
  const probe: GhCall = { step: 'version', args: ['--version'] };
  if (options.dryRun) return [probe];

  const tag = `v${options.version}`;
  const view = ['release', 'view', tag, '--repo', options.repo];
  const calls: GhCall[] = [
    probe,
    { step: 'auth', args: ['auth', 'status'] },
    { step: 'commits', args: ['api', `repos/${options.repo}/commits?per_page=1`] },
    { step: 'existing', args: view },
    { step: 'create', args: options.release }
  ];
  if (options.stableUpload !== undefined && options.stableUpload !== null) {
    calls.push({ step: 'stableUpload', args: options.stableUpload });
  }
  calls.push({ step: 'url', args: [...view, '--json', 'url', '--jq', '.url'] });
  return calls;
}

/**
 * The publishing `gh` calls `main` runs once the `existing` probe has answered,
 * in order.
 *
 * A fresh release is the plan's own two steps: `create` (`release`), then the
 * stable-named copies when there are any. Replacing — `--clobber` on a version
 * that is already released (2026-11-13) — is one `gh release upload --clobber`
 * of every file instead: there is nothing to create, `gh release create` has no
 * `--clobber`, and `gh release upload` reads the handbook's `path#label` form
 * just the same.
 *
 * Pure and exported so both branches are pinned by a test; `main` only loops.
 */
export function publishCalls(options: {
  readonly replacing: boolean;
  readonly version: string;
  readonly repo: string;
  readonly release: readonly string[];
  /** `uploadAssets(...)` output: the installers and the labelled handbook. */
  readonly uploads: readonly string[];
  readonly stablePaths: readonly string[];
}): readonly (readonly string[])[] {
  const { version, repo, stablePaths } = options;
  if (options.replacing) {
    return [stableUploadArgs({ version, repo, paths: [...options.uploads, ...stablePaths] })];
  }
  if (stablePaths.length === 0) return [options.release];
  return [options.release, stableUploadArgs({ version, repo, paths: stablePaths })];
}

/* ------------------------------------------------------------------ script */

/** Run `gh` and return its stdout, or `null` when it exited non-zero. */
function gh(args: readonly string[]): string | null {
  try {
    return execFileSync('gh', [...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    return null;
  }
}

/** Print `message` and stop, without a stack trace the owner cannot use. */
function fail(message: string): never {
  console.error(`\nnpm run release: ${message}\n`);
  process.exit(1);
}

function appVersion(): string {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    version?: unknown;
  };
  if (typeof pkg.version !== 'string' || pkg.version.length === 0) {
    fail('package.json has no version. Run `npm version patch` first.');
  }
  return pkg.version;
}

/**
 * Is the release repository empty?
 *
 * `gh release create` needs a commit to hang a tag on, and a repository created
 * through the web UI with no README has none — the failure it produces
 * ("Reference does not exist") explains nothing. So it is detected up front and
 * the fix is printed as two commands.
 */
function repoIsEmpty(args: readonly string[]): boolean {
  const commits = gh(args);
  if (commits === null) return true;
  try {
    return (JSON.parse(commits) as unknown[]).length === 0;
  } catch {
    return true;
  }
}

/** The files under `dir`, `/`-separated and relative to it. */
function filesUnder(dir: string, prefix = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? filesUnder(join(dir, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`]
  );
}

/**
 * The first `out/` file in which `asar` and the build in `outDir` differ,
 * `'out/'` when there is no build, or `null` when they match. Source maps and
 * dotfiles (a Finder `.DS_Store`) are never packaged, so they are not compared.
 *
 * shortcut: only `out/` is compared, so a same-version installer that differs
 * only in dependencies, the Electron runtime, the tray images or the fullscreen
 * helper still passes; compare those too if that ever happens.
 */
export function differsFromBuild(asar: string, outDir: string = join(root, 'out')): string | null {
  if (!existsSync(outDir)) return 'out/';
  const compared = (file: string): boolean =>
    !file.endsWith('.map') && !file.split('/').some((part) => part.startsWith('.'));
  const packed = asarEntries(asar).filter((entry) => entry.startsWith('out/') && compared(entry));
  const built = filesUnder(outDir, 'out/').filter(compared);
  for (const file of new Set([...packed, ...built])) {
    const disk = built.includes(file) ? readFileSync(join(outDir, ...file.split('/').slice(1))) : null;
    const inside = packed.includes(file) ? asarFileBytes(asar, file) : null;
    if (disk === null || inside === null || !disk.equals(inside)) return file;
  }
  return null;
}

/** `InstallerFacts` for `<releaseDir>/<name>`, read from disk. */
export function installerFacts(
  releaseDir: string,
  version: string,
  name: string,
  outDir: string = join(root, 'out')
): InstallerFacts {
  const mtimeMs = statSync(join(releaseDir, name)).mtimeMs;
  const parts = UNPACKED_ASAR[name.slice(`Walder-${version}-`.length)];
  const asar = parts === undefined ? null : join(releaseDir, ...parts);
  if (asar === null || !existsSync(asar)) return { mtimeMs, unpacked: null };
  return {
    mtimeMs,
    unpacked: {
      version: asarPackageVersion(asar),
      mtimeMs: statSync(asar).mtimeMs,
      differsFromBuild: differsFromBuild(asar, outDir)
    }
  };
}

/**
 * Every step is local until the plan is built, and after that the script only
 * ever runs what the plan names. The two halves in order:
 *
 *  1. **local** — the version in `package.json`, the installers in `release/`,
 *     the notes file. All three can fail, and none of them needs GitHub to say
 *     so, which is what makes `--dry-run` an offline operation.
 *  2. **the plan** (`ghPlan`) — one call for a dry run, six or seven for a real
 *     one (`stableUpload` only when an installer had a stable name to take),
 *     and the dry run stops right after printing them. The one departure
 *     (2026-11-13): `--clobber` on a release that already exists runs the
 *     single upload `publishCalls` returns in place of `create` and
 *     `stableUpload`, which the dry run's printout does not show.
 */
function main(): void {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes('--dry-run');
  const clobber = argv.includes('--clobber');
  const version = appVersion();
  const releaseDir = join(root, 'release');

  console.log(`Walder ${version} -> ${UPDATE_REPO}`);

  /* 1. The installers. */
  if (!existsSync(releaseDir)) {
    fail('there is no release/ directory yet. Run `npm run dist:mac` (and/or `dist:win`) first.');
  }
  const accept: string[] = [];
  argv.forEach((arg, at) => {
    if (arg !== '--accept') return;
    const value = argv[at + 1];
    if (value === undefined || value.startsWith('--')) fail('--accept needs an installer file name.');
    accept.push(basename(value));
  });
  const chosen = chooseInstallers(
    readdirSync(releaseDir),
    version,
    (name) => installerFacts(releaseDir, version, name),
    accept
  );
  const assets = chosen.upload;
  const report = installerReport(version, chosen);
  for (const line of report.lines) console.log(line);

  /* 2. The handbook, which every release promises and none may omit. Checked
     before an installer refusal stops the run, so one run names both. */
  const handbookPath = join(root, ...HANDBOOK_SOURCE.split('/'));
  const handbookMissing = !existsSync(handbookPath);
  const stops = [report.stop, handbookMissing ? missingHandbookMessage(HANDBOOK_SOURCE) : null];
  if (stops.some((stop) => stop !== null)) fail(stops.filter((stop) => stop !== null).join('\n\n'));
  console.log(`  will upload  ${handbookDisplayName(version)}  (from ${HANDBOOK_SOURCE})`);

  /* 3. Notes: a file if there is one, otherwise one plain line. */
  const givenNotes = flag(argv, 'notes-file');
  const conventional = join(root, 'docs', 'release-notes', `v${version}.md`);
  const notesFile =
    givenNotes !== null ? givenNotes : existsSync(conventional) ? conventional : null;
  if (notesFile !== null && !existsSync(notesFile)) {
    fail(`the notes file ${notesFile} does not exist.`);
  }

  /* 4. A second, version-less copy of each installer, so
     releases/latest/download/… never changes between releases. Copied into a
     scratch directory — never into release/, which stays exactly what
     electron-builder wrote — because a GitHub asset is named after the file it
     was given. A dry run copies nothing and names a placeholder directory
     (2026-11-17, audit B6), and a real run removes its copies on every exit:
     an exit hook rather than `finally`, because `fail()` calls process.exit,
     which skips `finally`. */
  const scratch = dryRun
    ? join(tmpdir(), 'walder-release-XXXXXX')
    : mkdtempSync(join(tmpdir(), 'walder-release-'));
  if (!dryRun) process.once('exit', () => rmSync(scratch, { recursive: true, force: true }));
  const stablePaths = assets.flatMap((name) => {
    const stable = stableAssetName(name);
    if (stable === null) return [];
    const dest = join(scratch, stable);
    if (!dryRun) copyFileSync(join(releaseDir, name), dest);
    console.log(`  will upload  ${stable}  (stable name for ${name})`);
    return [dest];
  });

  /* 4b. The notes' `## ` heading is the release title, and the rest the body
     (2026-11-17). The body goes up as a file in the scratch directory. */
  const split = notesFile === null ? null : splitReleaseNotes(readFileSync(notesFile, 'utf8'));
  const bodyFile = split === null ? notesFile : join(scratch, 'notes.md');
  if (split !== null && !dryRun && bodyFile !== null) writeFileSync(bodyFile, split.body);

  /* 5. The one command that does the publishing, and the plan around it. */
  const uploads = uploadAssets({
    installers: assets.map((name) => join(releaseDir, name)),
    version,
    handbookPath
  });
  const release = releaseArgs({
    version,
    repo: UPDATE_REPO,
    assets: uploads,
    ...(split === null ? {} : { title: split.title }),
    ...(bodyFile === null ? {} : { notesFile: bodyFile })
  });
  const stableUpload =
    stablePaths.length === 0
      ? null
      : stableUploadArgs({ version, repo: UPDATE_REPO, paths: stablePaths });
  const plan = ghPlan({ dryRun, repo: UPDATE_REPO, version, release, stableUpload });
  const step = (name: GhStep): readonly string[] | null =>
    plan.find((call) => call.step === name)?.args ?? null;

  /* 6. A dry run prints the plan and stops, having asked GitHub nothing. */
  if (dryRun) {
    console.log('\n--dry-run, so nothing was published. A real run would be:\n');
    for (const call of ghPlan({
      dryRun: false,
      repo: UPDATE_REPO,
      version,
      release,
      stableUpload
    })) {
      console.log(`  gh ${call.args.join(' ')}`);
    }
    console.log('');
    return;
  }

  /* 7. The gh CLI, and a login. */
  const versionProbe = step('version');
  if (versionProbe !== null && gh(versionProbe) === null) {
    fail(
      'the GitHub CLI (gh) is not installed.\n' +
        '  Install it with `brew install gh`, then run `gh auth login`.'
    );
  }
  const auth = step('auth');
  if (auth !== null && gh(auth) === null) {
    fail('you are not signed in to GitHub. Run `gh auth login`, then try again.');
  }

  /* 8. The release repository has to exist and have a commit. */
  const commits = step('commits');
  if (commits !== null && repoIsEmpty(commits)) {
    fail(
      `the release repository ${UPDATE_REPO} is empty or unreachable.\n` +
        '  A release needs something to attach a tag to, so give it one commit:\n' +
        `    gh repo create ${UPDATE_REPO} --public --description "Walder installers"\n` +
        `    gh api -X PUT repos/${UPDATE_REPO}/contents/README.md \\\n` +
        '      -f message="First commit" -f content="$(printf \'# Walder releases\' | base64)"'
    );
  }

  /* 9. Refuse to publish over an existing release unless told to. */
  const existingArgs = step('existing');
  const existing = existingArgs === null ? null : gh(existingArgs);
  if (existing !== null && !clobber) {
    fail(
      `v${version} is already released in ${UPDATE_REPO}.\n` +
        '  Bump the version with `npm version patch` and rebuild, or pass\n' +
        '  `-- --clobber` to replace the files on the existing release.'
    );
  }

  /* 10. Create, then the stable-named copies — or, with --clobber on a release
     that exists, one upload of every file (2026-11-13; see publishCalls). */
  const replacing = existing !== null;
  console.log(replacing ? '\nReplacing the files on the existing release…' : '\nPublishing…');
  const calls = publishCalls({
    replacing,
    version,
    repo: UPDATE_REPO,
    release,
    uploads,
    stablePaths
  });
  calls.forEach((args, index) => {
    try {
      execFileSync('gh', [...args], { stdio: 'inherit' });
    } catch {
      const what =
        index > 0
          ? 'publish the stable-named copies'
          : replacing
            ? 'replace the files'
            : 'create the release';
      fail(`gh could not ${what}. Its own message is above.`);
    }
  });

  const urlArgs = step('url');
  const url = urlArgs === null ? null : gh(urlArgs);
  console.log(`\nDone. ${url === null ? `See https://github.com/${UPDATE_REPO}/releases` : url.trim()}`);
  console.log("Walder's update check will find it within six hours.");
}

// Only when run as a script; the test imports the pure helpers above.
if (process.argv[1]?.endsWith('publish-release.ts')) main();
