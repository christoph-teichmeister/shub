// Claude's permission dialog, read off the pane: the hooks tell neither a PreToolUse hook's reason nor which
// options the dialog offers, and those differ ("2" is "No" in one dialog and "Yes, always" in another).
import type { PermissionDialog } from '../../shared/api.ts';
import { dialogOnScreen } from './answer.ts';

const OPTION = /^\s*(?:❯\s*)?([1-9])\.\s+(.*)$/;
// Claude Code declines some dialogs by itself after about two minutes and counts down in them. The ticking line
// stays out of `text`: an answer carries the text the user read, and a second later it would no longer match.
const COUNTDOWN =
  /\n?⚠?\s*Claude\s+Code\s+will\s+automatically\s+block\s+this\s+request\s+in\s+(\d[\d:]*s?)[^]*?unattended\s+session\.?/;

type Options = PermissionDialog['options'];

/** How much of an unreadable dialog the fallback shows. */
const TAIL_LINES = 40;

const clean = (lines: string[]): string =>
  lines
    .filter((l) => l.trim() && !/^\s*[╌▔]+\s*$/.test(l))
    .map((l) => l.replace(/^\s*(│ ?)?/, '').trimEnd())
    .join('\n');

// Esc is the one key that means "no" in every dialog, and needs no option row on screen.
const esc: Options[number] = { key: 'Escape', label: 'No (Esc)' };

/**
 * The text of a dialog taller than the pane: Claude's fullscreen view keeps no scrollback, so its header and the
 * start of the command are not on screen. `command` (from the hook) stands in for them when the command lines
 * still visible are part of it; otherwise it is named apart from the screen, and either way it is part of the text
 * an answer has to match.
 */
function cutText(above: string[], command: string | undefined): string {
  if (!command) return clean(above);
  const end = above.findLastIndex((l) => /^\s*╌+\s*$/.test(l));
  const solid = (text: string) => text.replace(/\s+/g, '');
  const shown = solid(clean(above.slice(0, Math.max(end, 0))));
  if (shown && solid(command).includes(shown)) return `${command}\n${clean(above.slice(end + 1))}`;
  return `The session asked for:\n${command}\nOn screen (the beginning is cut off):\n${clean(above)}`;
}

/**
 * The dialog at the bottom of `capture-pane -p -J` output, or null when none is on screen. A dialog on screen
 * always comes back with something to press, at worst only Esc. `command`: what the permission hook was told.
 */
export function parseDialog(screen: string, command?: string): PermissionDialog | null {
  const lines = screen.trimEnd().split('\n');
  const footer = lines.findLastIndex((l) => /esc to cancel/i.test(l));
  const atBottom = footer >= 0 && lines.slice(footer + 1).filter((l) => l.trim()).length <= 2;
  const options: Options = [];
  let cursor = false;
  let i = atBottom ? footer - 1 : -1;
  let wrapped = '';
  for (; i >= 0; i--) {
    const m = OPTION.exec(lines[i]);
    if (m) {
      options.unshift({ key: m[1], label: `${m[2].trim()} ${wrapped}`.trim() });
      cursor ||= lines[i].trimStart().startsWith('❯');
      wrapped = '';
      if (m[1] === '1') break;
    } else if (lines[i].startsWith('───')) {
      i = -1;
      break;
    } else if (/^\s{4,}\S/.test(lines[i])) wrapped = `${lines[i].trim()} ${wrapped}`.trim();
  }
  let text: string;
  if (i >= 0 && cursor) {
    // The plan approval has its only unindented rule in '▔'.
    const top = lines.slice(0, i).findLastIndex((l) => /^(───|▔▔▔)/.test(l));
    text = top < 0 ? cutText(lines.slice(0, i), command) : clean(lines.slice(top + 1, i));
  } else {
    if (!dialogOnScreen(screen)) return null;
    options.length = 0;
    text = clean(lines.slice(-TAIL_LINES));
  }
  // "Tell Claude what to change" opens a text field, which a button cannot fill.
  const offered = options.filter((o) => !/^tell claude\b/i.test(o.label));
  if (!offered.some((o) => /^no\b/i.test(o.label))) offered.push(esc);
  const blocksIn = COUNTDOWN.exec(text)?.[1];
  const dialog = { text: text.replace(COUNTDOWN, ''), options: offered };
  return blocksIn ? { ...dialog, blocksIn } : dialog;
}
