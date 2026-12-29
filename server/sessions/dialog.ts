// Claude's permission dialog, read off the pane: the hooks tell neither a PreToolUse hook's reason nor which
// options the dialog offers, and those differ ("2" is "No" in one dialog and "Yes, always" in another).
import type { PermissionDialog } from '../../shared/api.ts';

const OPTION = /^\s*(?:❯\s*)?([1-9])\.\s+(.*)$/;
// Claude Code declines some dialogs by itself after about two minutes and counts down in them. The ticking line
// stays out of `text`: an answer carries the text the user read, and a second later it would no longer match.
const COUNTDOWN =
  /\n?⚠?\s*Claude\s+Code\s+will\s+automatically\s+block\s+this\s+request\s+in\s+(\d[\d:]*s?)[^]*?unattended\s+session\.?/;

/** The dialog at the bottom of `capture-pane -p -J` output, or null when none is on screen. */
export function parseDialog(screen: string): PermissionDialog | null {
  const lines = screen.trimEnd().split('\n');
  const footer = lines.findLastIndex((l) => /esc to cancel/i.test(l));
  if (footer < 0 || lines.slice(footer + 1).filter((l) => l.trim()).length > 2) return null;
  const options: PermissionDialog['options'] = [];
  let i = footer - 1;
  let wrapped = '';
  for (; i >= 0; i--) {
    const m = OPTION.exec(lines[i]);
    if (m) {
      options.unshift({ key: m[1], label: `${m[2].trim()} ${wrapped}`.trim() });
      wrapped = '';
      if (m[1] === '1') break;
    } else if (lines[i].startsWith('───')) return null;
    else if (/^\s{4,}\S/.test(lines[i])) wrapped = `${lines[i].trim()} ${wrapped}`.trim();
  }
  const top = lines.slice(0, Math.max(i, 0)).findLastIndex((l) => l.startsWith('───'));
  if (i < 0 || options.length < 2 || top < 0) return null;
  const text = lines
    .slice(top + 1, i)
    .filter((l) => l.trim() && !/^\s*╌+\s*$/.test(l))
    .map((l) => l.replace(/^\s*(│ ?)?/, '').trimEnd())
    .join('\n');
  const blocksIn = COUNTDOWN.exec(text)?.[1];
  return blocksIn ? { text: text.replace(COUNTDOWN, ''), options, blocksIn } : { text, options };
}
