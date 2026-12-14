/**
 * Fix main's language before the rest of main is evaluated.
 *
 * About three dozen constants in core call `t()` at import and are frozen from
 * then on (`core/strings.ts` has the list of reasons). Main is one entry and one
 * chunk, where evaluation order is import order, so this module is the FIRST
 * import of `index.ts` and calls `setLanguage` as it is evaluated.
 * `test/language-boot.test.ts` fails if it stops being first, or if it starts
 * importing anything that could itself call `t()` first.
 *
 * Read straight from `walder.json` at `walderStorePath()`, not through the
 * store: the store is built later, in `index.ts`, and this module runs before
 * anything. `walderStorePath()` is the store's own location for an app named
 * `walder` (the hook installer reads the same file the same way), so it stays
 * right only while nothing renames the app or calls `setPath('userData')`; if
 * that ever changes, this reads nothing and `System` applies, never a crash.
 * A missing or unreadable file, or a value that is not one of ours, means `system`.
 *
 * shortcut: `app.getPreferredSystemLanguages()` is asked before `ready`; if
 * Electron ever refuses that, `System` falls back to English (an explicit
 * choice still works). Check on the first packaged run of each Electron major.
 */
import { app } from 'electron';
import { readFileSync } from 'node:fs';
import { walderStorePath } from './store-path';
import { withoutBom } from '../core/bom';
import { setLanguage } from '../core/strings';
import { resolveLanguage } from '../core/i18n';

let stored: unknown;
try {
  // The store strips a byte-order mark, so this must too, or one launch is in the system language.
  stored = (JSON.parse(withoutBom(readFileSync(walderStorePath(), 'utf8'))) as { language?: unknown }).language;
} catch {
  // First run, or a file the store will repair: System.
}
let preferred: string[] = [];
try {
  preferred = app.getPreferredSystemLanguages();
} catch {
  // English.
}
setLanguage(resolveLanguage(stored, preferred));
