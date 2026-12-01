// Split, Notes and Services toggles per session. Module state, so opening Overview or Stats (which unmounts Main)
// and coming back finds them as they were.
import type { noteFile } from './noteFile.svelte.ts';

export type Views = {
  split: boolean;
  splitIds: string[];
  panel: boolean;
  notes: boolean;
  chrome: boolean;
  note: typeof noteFile.target;
};

export const viewsOf = $state<Record<string, Views>>({});
