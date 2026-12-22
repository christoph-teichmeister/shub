// Split, Notes, Crew and Services toggles per session. Module state, so opening Overview or Stats (which unmounts Main)
// and coming back finds them as they were.
import { store, storedJson } from '../stored.ts';
import type { noteFile } from './noteFile.svelte.ts';

export type Views = {
  split: boolean;
  splitIds: string[];
  panel: boolean;
  notes: boolean;
  chrome: boolean;
  /** The crew panel shows on its own once there is something in it. */
  crewHidden?: boolean;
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

/** Drops the panel states and chat drafts of sessions that no longer exist; each closed session left a key behind. */
export function pruneSessionKeys(live: Set<string>): void {
  for (const id of Object.keys(viewsOf)) if (!live.has(id)) delete viewsOf[id];
  const PREFIX = 'shub.chatDraft.';
  try {
    for (const key of Object.keys(localStorage))
      if (key.startsWith(PREFIX) && !live.has(key.slice(PREFIX.length))) store(key, null);
  } catch {
    // storage blocked: nothing was kept
  }
}
