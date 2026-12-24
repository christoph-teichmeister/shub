// Has a crew session reported to the session that started it? Told from its SendMessage calls.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { claudeDir } from './old.ts';

/**
 * Whether `to` (SendMessage's recipient) is the shub session `boss`: its tmux name ("tmux shub-p1-2:"), or the name,
 * socket or session id Claude Code lists for the Claude running in that tmux (~/.claude/sessions/<pid>.json, not a
 * documented format: if it changes, only the tmux form is left and a report goes unnoticed).
 */
export function isBoss(to: unknown, boss: string, dir = join(claudeDir(), 'sessions')): boolean {
  if (typeof to !== 'string') return false;
  if (new RegExp(`(^|\\s)shub-${boss}(:|$)`).test(to)) return true;
  const target = to.replace(/ \[[0-9a-f]+\]$/, '');
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return false;
  }
  return files.some((file) => {
    try {
      const c = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      if (!String(c.tmux).startsWith(`shub-${boss}:`)) return false;
      return [c.name, `uds:${c.messagingSocketPath}`, c.sessionId].includes(target);
    } catch {
      return false;
    }
  });
}
