// Split, Notes and Services toggles per session. Module state, so opening Overview or Stats (which unmounts Main)
// and coming back finds them as they were.
import { store, storedJson } from '../stored.ts';
import type { noteFile } from './noteFile.svelte.ts';

export type Views = {
  split: boolean;
  splitIds: string[];
  panel: boolean;
  notes: boolean;
  chrome: boolean;
  note: typeof noteFile.target;
};

const KEY = 'shub.views';
const load = (): Record<string, Views> => {
  const v = storedJson(KEY);
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, Views>) : {};
};

// Also kept in localStorage: a reload or an app update would otherwise close every panel.
export const viewsOf = $state<Record<string, Views>>(load());
$effect.root(() => {
  $effect(() => store(KEY, JSON.stringify(viewsOf)));
});
