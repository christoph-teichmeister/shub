// The bot's desk (desk.md in its folder): what the user reads instead of chatting. The text may quote strangers, so
// it is only ever parsed into data here; the app renders the sections as elements (no HTML, http and mailto links).
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BotDecision, BotDesk } from '../../shared/api.ts';

export const DECISIONS_MAX = 3;
const DESK_MAX = 200_000;

/** `- <question>? (<choice> / <choice>)`; a question without brackets is a yes/no one. */
function decision(line: string): BotDecision | null {
  const item = /^[-*]\s+(.*\S)\s*$/.exec(line)?.[1];
  if (!item) return null;
  const asked = /^(.*\S)\s*\(([^()]*\/[^()]*)\)$/.exec(item);
  if (!asked) return item.endsWith('?') ? { question: item, choices: ['Ja', 'Nein'], advice: '' } : null;
  const [, question, list] = asked;
  // " / " first, so a choice may hold a path or "A/B".
  const parts = /\s\/\s/.test(list) ? list.split(/\s+\/\s+/) : list.split('/');
  const choices = parts.map((c) => c.trim()).filter(Boolean);
  return choices.length > 1 ? { question, choices, advice: '' } : null;
}

export function parseDesk(text: string): BotDesk {
  const sections: Record<string, string[]> = {};
  let section: string[] | undefined;
  let updated: string | undefined;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const heading = /^##\s+(.*?)\s*$/.exec(line)?.[1];
    if (heading) section = sections[heading] ??= [];
    else if (section) section.push(line);
    else updated ??= /^Stand:\s*(.+?)\s*$/.exec(line)?.[1];
  }
  const decisions: BotDecision[] = [];
  const rest: string[] = [];
  let open: BotDecision | undefined;
  for (const line of sections['Für dich'] ?? []) {
    const found = decisions.length < DECISIONS_MAX ? decision(line) : null;
    if (found) decisions.push((open = found));
    else if (open && /^\s+\S/.test(line)) open.advice = `${open.advice}\n${line.trim()}`.trim();
    else {
      open = undefined;
      rest.push(line);
    }
  }
  const body = (lines: string[] = []) => lines.join('\n').trim();
  return {
    updated,
    decisions,
    notes: body(rest),
    prepared: body(sections['Vorbereitet']),
    working: body(sections['In Arbeit']),
    calls: body(sections['Zurufe']),
  };
}

/** null when there is no desk yet; a symlink or a huge file counts as none. */
export function readDesk(dir: string): BotDesk | null {
  try {
    const file = join(dir, 'desk.md');
    const stat = lstatSync(file);
    return stat.isFile() && stat.size <= DESK_MAX ? parseDesk(readFileSync(file, 'utf8')) : null;
  } catch {
    return null;
  }
}
