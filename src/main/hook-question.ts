/**
 * The confirmation box for installing or removing the Claude Code and Codex
 * hooks, the one-dialog-at-a-time lock and the launch offer's last check,
 * built here rather than inline in `index.ts` so they can be tested without
 * Electron.
 *
 * Button 0 is always the action and button 1 Cancel: the callers read
 * `response === 0` as "do it". Only the default differs. Remove defaults to
 * Cancel, so an accidental Return does not take the hooks out; Install keeps
 * the action as the default (2026-11-18, owner's decision on the 0.2.8 QA
 * findings).
 *
 * On macOS, Remove's Return does nothing at all rather than choosing Cancel,
 * and no button is drawn as the default. Electron's message box gives the
 * `defaultId` button Return and then the `cancelId` button Esc, so when they are
 * the same button the Esc binding replaces the Return one. Esc and a click on
 * Cancel still cancel. `cancelId: -1` would make Return choose a blue Cancel but
 * leave Esc doing nothing, and leaving `cancelId` out infers 1 from the "Cancel"
 * label, so no setting gives all three (checked on Electron 45.3.4, Mac QA
 * 2026-11-19). Return removing nothing is what the owner asked for, so it stays.
 */
export interface HookQuestion {
  readonly type: 'question';
  readonly title: string;
  readonly message: string;
  readonly detail: string;
  readonly buttons: string[];
  readonly defaultId: number;
  readonly cancelId: number;
  readonly noLink: true;
}

export function hookQuestion(opts: {
  readonly remove: boolean;
  readonly verb: string;
  readonly cancel: string;
  readonly message: string;
  readonly detail: string;
}): HookQuestion {
  return {
    type: 'question',
    title: 'Walder',
    message: opts.message,
    detail: opts.detail,
    buttons: [opts.verb, opts.cancel],
    defaultId: opts.remove ? 1 : 0,
    cancelId: 1,
    noLink: true
  };
}

/**
 * One hook dialog at a time — a question and the report after it — for
 * `index.ts` (`oneHookDialogAtATime`). The synchronous box used to give that
 * for free, by stopping the main process; the non-blocking one does not.
 *
 * `run` from the tray finds a dialog up and does not queue: the request is a
 * second click on a menu whose first click is still being answered, and the
 * question he wanted is the one already in front of him, so `onBusy` brings it
 * forward. Cleared however `dialog` ends, so a throw that one day gets past the
 * callers cannot leave every hook menu item dead until a relaunch.
 *
 * `idle` is for the first-launch offer, which waits instead (2026-12-14): it
 * used to be dropped for good, its `hooksOffered` flag already written, when a
 * tray hook dialog was up. Bounded — it resolves when the open dialog closes,
 * and loops only while the owner opens another — never a timer or a poll.
 */
export interface HookDialogLock {
  run(what: string, dialog: () => Promise<void>): Promise<void>;
  idle(): Promise<void>;
}

export function hookDialogLock(onBusy: (what: string) => void): HookDialogLock {
  let open: Promise<void> | null = null;
  return {
    async run(what, dialog) {
      if (open !== null) {
        onBusy(what);
        return;
      }
      open = dialog().finally(() => {
        open = null;
      });
      await open;
    },
    async idle() {
      // `open` settles after its `finally`, so here it is null unless another dialog opened.
      while (open !== null) await open.catch(() => undefined);
    }
  };
}

/**
 * Is the first-launch install offer still due, asked at the moment it would
 * open (2026-12-14)? Once no hook dialog is up, the hook file is read again:
 * the tray dialog it waited for, a hand edit or another copy of Walder may
 * have installed the hooks since the launch check, and the offer must not ask
 * for an install already done. Due unless they are installed for the port
 * Walder listens on; installed for another port, the offer still repairs them.
 */
export async function hookOfferDue(
  dialogs: HookDialogLock,
  status: () => { readonly installedPort: number | null; readonly boundPort: number | null }
): Promise<boolean> {
  await dialogs.idle();
  const { installedPort, boundPort } = status();
  return installedPort === null || installedPort !== boundPort;
}
