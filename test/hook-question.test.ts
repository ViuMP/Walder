/**
 * The hook confirmation box: Remove defaults to Cancel, Install to the action.
 * And the one-dialog lock with the launch offer's last check (2026-12-14).
 */
import { describe, expect, it } from 'vitest';
import { hookDialogLock, hookOfferDue, hookQuestion } from '../src/main/hook-question';

const text = { cancel: 'Cancel', message: 'm', detail: 'd' };

describe('hookQuestion', () => {
  it('makes Cancel the default for Remove, so Return does not take the hooks out', () => {
    const q = hookQuestion({ ...text, remove: true, verb: 'Remove' });
    // Button 0 stays the action: the callers read `response === 0` as "do it".
    expect(q.buttons).toEqual(['Remove', 'Cancel']);
    expect(q.defaultId).toBe(1);
    expect(q.cancelId).toBe(1);
  });

  it('keeps the action as the default for Install', () => {
    const q = hookQuestion({ ...text, remove: false, verb: 'Install' });
    expect(q.buttons).toEqual(['Install', 'Cancel']);
    expect(q.defaultId).toBe(0);
    expect(q.cancelId).toBe(1);
  });
});

/** A dialog the test closes by hand. */
function openDialog(): { dialog: () => Promise<void>; close: () => void } {
  let close = (): void => undefined;
  return {
    dialog: () => new Promise<void>((resolve) => (close = resolve)),
    close: () => close()
  };
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('hookDialogLock', () => {
  it('does not stack a second tray dialog: it reports busy and returns', async () => {
    const busy: string[] = [];
    const lock = hookDialogLock((what) => busy.push(what));
    const first = openDialog();
    void lock.run('install-hooks', first.dialog);
    let ran = false;
    await lock.run('remove-hooks', async () => {
      ran = true;
    });
    expect(ran).toBe(false);
    expect(busy).toEqual(['remove-hooks']);
    first.close();
  });

  it('frees itself when a dialog throws', async () => {
    const lock = hookDialogLock(() => undefined);
    await expect(lock.run('x', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    let ran = false;
    await lock.run('y', async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });
});

describe('hookOfferDue: the launch offer, asked at the moment it opens', () => {
  const missing = { installedPort: null, boundPort: 47811 };
  const installed = { installedPort: 47811, boundPort: 47811 };

  it('is due when the hooks are still missing, or point at another port', async () => {
    const lock = hookDialogLock(() => undefined);
    expect(await hookOfferDue(lock, () => missing)).toBe(true);
    expect(await hookOfferDue(lock, () => ({ installedPort: 47812, boundPort: 47811 }))).toBe(true);
  });

  it('is not due when the file now reads installed for this port (by hand, or another copy)', async () => {
    const lock = hookDialogLock(() => undefined);
    expect(await hookOfferDue(lock, () => installed)).toBe(false);
  });

  it('waits for a tray hook dialog to close instead of being dropped', async () => {
    const lock = hookDialogLock(() => undefined);
    const tray = openDialog();
    void lock.run('install-hooks', tray.dialog);
    let due: boolean | undefined;
    void hookOfferDue(lock, () => missing).then((answer) => (due = answer));
    await settle();
    expect(due).toBeUndefined();

    tray.close();
    await settle();
    expect(due).toBe(true);
  });

  it('reads the file after the wait, so a tray install it waited for stands it down', async () => {
    const lock = hookDialogLock(() => undefined);
    const tray = openDialog();
    void lock.run('install-hooks', tray.dialog);
    let status: typeof missing | typeof installed = missing;
    const due = hookOfferDue(lock, () => status);
    await settle();
    // The tray dialog's Install writes the file, then the dialog closes.
    status = installed;
    tray.close();
    expect(await due).toBe(false);
  });
});
