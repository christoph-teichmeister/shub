// The bot's desk (desk.md in its folder): what the user reads instead of chatting. The text may quote strangers, so
// it is only ever parsed into data here; the app renders the sections as elements (no HTML, http and mailto links).
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BotDecision, BotDesk, BotTodo } from '../../shared/api.ts';

export const DECISIONS_MAX = 3;
const DESK_MAX = 200_000;
/** Ends the line of a to-do the user filed themselves; the bot keeps it (USER_TODOS). */
const MINE = '<!-- user -->';
const ITEM = /^[-*]\s+(?:\[([ xX])\]\s+)?(.*\S)\s*$/;
/** What the bot is told about them, in its chat and in unattended runs. */
export const USER_TODOS = `A to-do under "## Zu tun" that ends with ${MINE} was filed by the user: keep its line, mark and note as they are through every rewrite and tidying, until it is ticked or the user removes it. It is a note of the user for themselves: do not work on it unless they ask.`;

/** References a bot may put after a line: `(#12)`, `([PR](url))`, `[[Note]]`, `[PR](url)`, `#12`, `!12`. */
const REFS = /(?:\s+(?:\((?:[^()]|\([^()]*\))*\)|\[\[[^\]]*\]\]|\[[^\]]*\]\([^()]*\)|[#!]\d+))*$/;

/** `- <question>? (<choice> / <choice>)`; a question without brackets is a yes/no one. References stay in the title. */
function decision(line: string): BotDecision | null {
  const item = /^[-*]\s+(.*\S)\s*$/.exec(line)?.[1];
  if (!item) return null;
  // The first bracket with a "/" that only references follow.
  const asked = [...item.matchAll(/\s*\(([^()]*\/[^()]*)\)/g)].find(
    (m) => REFS.exec(item.slice(m.index + m[0].length))?.index === 0 && m.index > 0,
  );
  if (!asked)
    return item.replace(REFS, '').endsWith('?') ? { question: item, choices: ['Ja', 'Nein'], advice: '' } : null;
  const list = asked[1]!;
  const question = item.slice(0, asked.index) + item.slice(asked.index + asked[0].length);
  // " / " first, so a choice may hold a path or "A/B".
  const parts = /\s\/\s/.test(list) ? list.split(/\s+\/\s+/) : list.split('/');
  const choices = parts.map((c) => c.trim()).filter(Boolean);
  return choices.length > 1 ? { question, choices, advice: '' } : null;
}

/** `- <what>` under "## Zu tun", indented lines below say more; a ticked box is done. */
function todoList(lines: string[]): BotTodo[] {
  const todos: BotTodo[] = [];
  let open: BotTodo | undefined;
  for (const line of lines) {
    const item = ITEM.exec(line);
    if (item) {
      const mine = item[2].endsWith(MINE);
      const text = mine ? item[2].slice(0, -MINE.length).trimEnd() : item[2];
      open = item[1]?.trim() ? undefined : { text, note: '', ...(mine && { mine }) };
      if (open) todos.push(open);
    } else if (open && /^\s+\S/.test(line)) open.note = `${open.note}\n${line.trim()}`.trim();
    else if (line.trim()) open = undefined;
  }
  return todos;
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
    todos: todoList(sections['Zu tun'] ?? []),
    prepared: body(sections['Vorbereitet']),
    working: body(sections['In Arbeit']),
  };
}

/** What the badges count: decisions, and to-dos the user did not put off. */
export const openCount = (desk: BotDesk | null): number =>
  desk
    ? desk.decisions.length +
      desk.todos.filter((t) => !t.later).length +
      (desk.asks?.length ?? 0) +
      (desk.health?.length ?? 0)
    : 0;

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

/** The lines of desk.md, [] when there is none; null when it must not be written over (a link, a huge file). */
function deskLines(file: string): string[] | null {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return [];
  return stat.isFile() && stat.size <= DESK_MAX ? readFileSync(file, 'utf8').split(/\r\n?|\n/) : null;
}

/** By a rename, so the bot never reads half a desk; false when it would grow too big. */
function writeDesk(file: string, lines: string[]): boolean {
  const text = `${lines.join('\n').trimEnd()}\n`;
  if (Buffer.byteLength(text) > DESK_MAX) return false;
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
  return true;
}

/** The lines below "## Zu tun": where they start and end. */
function todoSection(lines: string[]): { from: number; to: number } | null {
  const head = lines.findIndex((l) => /^##\s+Zu tun\s*$/.test(l));
  if (head < 0) return null;
  const next = lines.findIndex((l, i) => i > head && /^##\s/.test(l));
  return { from: head + 1, to: next < 0 ? lines.length : next };
}

/** Files a to-do of the user's own under "## Zu tun"; false when desk.md cannot take it. */
export function addTodo(dir: string, text: string, note: string): boolean {
  const file = join(dir, 'desk.md');
  const lines = deskLines(file);
  if (!lines) return false;
  const item = [`- ${text} ${MINE}`, ...note.split('\n').flatMap((l) => (l.trim() ? [`  ${l.trim()}`] : []))];
  if (!lines.some((l) => l.trim())) lines.splice(0, lines.length, '# Desk', '');
  const found = todoSection(lines);
  if (found) {
    let at = found.to;
    while (at > found.from && !lines[at - 1].trim()) at--;
    lines.splice(at, 0, ...item);
  } else {
    // Before what stands below "Zu tun" on a desk, else at the end.
    const next = lines.findIndex((l) => /^##\s+(Vorbereitet|In Arbeit)\s*$/.test(l));
    if (next >= 0) lines.splice(next, 0, '## Zu tun', ...item, '');
    else {
      while (lines.length && !lines.at(-1)!.trim()) lines.pop();
      lines.push('', '## Zu tun', ...item);
    }
  }
  return writeDesk(file, lines);
}

/** Takes a to-do of the user's own off the desk, with its note. */
export function removeTodo(dir: string, text: string): boolean {
  const file = join(dir, 'desk.md');
  const lines = deskLines(file);
  const found = lines && todoSection(lines);
  if (!found) return false;
  const at = lines.findIndex((l, i) => {
    const item = i >= found.from && i < found.to ? ITEM.exec(l)?.[2] : undefined;
    return !!item?.endsWith(MINE) && item.slice(0, -MINE.length).trimEnd() === text;
  });
  if (at < 0) return false;
  let end = at + 1;
  for (let i = end; i < found.to && (!lines[i].trim() || /^\s/.test(lines[i])); i++) if (lines[i].trim()) end = i + 1;
  lines.splice(at, end - at);
  return writeDesk(file, lines);
}
