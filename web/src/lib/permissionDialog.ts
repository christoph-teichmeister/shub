import type { PermissionDialog } from '../../../shared/api.ts';

/** The option that allows this and everything like it, if the dialog has one. "Switch to auto mode" is not it. */
export const alwaysOption = (dialog: PermissionDialog): PermissionDialog['options'][number] | undefined =>
  dialog.options.find((o) => /^yes\b.*(don[’']t ask again|always allow|allow all\b.*\bsession)/i.test(o.label));
