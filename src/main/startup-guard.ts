/**
 * What happens when start-up throws.
 *
 * The process-level handlers in `index.ts` only log. Without this, a throw in
 * `start()` (a settings file that cannot be read, an overlay that cannot be
 * built) left a process with no dog, no tray and no message, still holding the
 * single-instance lock, so the next launch quit quietly too.
 *
 * So: write the log line, show a native error box that names the log file,
 * then end the process. The caller passes `app.exit`, not `app.quit`: exit
 * skips `before-quit` and `will-quit`, so no teardown runs on half-built state
 * and nothing writes the settings file on the way out. The raw error goes to
 * the log only; the box carries translated text.
 *
 * Electron-free (deps injected) so `test/startup-guard.test.ts` can run it
 * under plain node. Only synchronous throws are caught: a promise started by
 * `start()` that rejects later still goes to the `unhandledRejection` log line.
 */
import { t } from '../core/strings';

export interface StartupGuardDeps {
  /** Called first, before the box: the box can be up while a second launch arrives. */
  onFailure(): void;
  warn(message: string, error: unknown): void;
  showErrorBox(title: string, body: string): void;
  exit(code: number): void;
  /** The log file as shown to the owner, or undefined when only the console is logging. */
  logPath: string | undefined;
}

export function runStartup(start: () => void, deps: StartupGuardDeps): void {
  try {
    start();
  } catch (error) {
    deps.onFailure();
    deps.warn('start-up failed:', error);
    const body = t('startup.failedBody');
    try {
      deps.showErrorBox(
        t('startup.failedTitle'),
        deps.logPath === undefined ? body : `${body}\n\n${t('startup.failedLog', { path: deps.logPath })}`
      );
    } catch (boxError) {
      // Still exit below: a process left running is the bug this guards against.
      deps.warn('could not show the start-up error box:', boxError);
    }
    deps.exit(1);
  }
}
