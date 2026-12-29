import type { PermissionDialog } from '../../../shared/api.ts';

/** The option that allows this and everything like it, if the dialog has one. "Switch to auto mode" is not it. */
export const alwaysOption = (dialog: PermissionDialog): PermissionDialog['options'][number] | undefined =>
  dialog.options.find((o) => /^yes\b.*(don[’']t ask again|always allow|allow all\b.*\bsession)/i.test(o.label));

/** What a permission question is about, in words, for one without a description of its own. */
export function asksTo(tool: string): string {
  if (tool === 'Bash') return 'Wants to run a shell command';
  if (tool === 'Edit' || tool === 'Write' || tool === 'NotebookEdit') return 'Wants to change a file';
  if (tool === 'Read') return 'Wants to read a file';
  if (tool === 'WebFetch' || tool === 'WebSearch') return 'Wants to go online';
  if (tool.startsWith('mcp__')) return 'Wants to use a connected service';
  return `Wants to use ${tool}`;
}

/** Whether the dialog on screen is the one this description came with: a newer one must not wear an old title. */
export const describes = (dialog: PermissionDialog, description: string): boolean =>
  dialog.text.replace(/\s+/g, '').includes(description.replace(/\s+/g, ''));
