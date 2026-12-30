// The Markdown of a notes draft: headings, paragraphs, lists (nested by indent, task items), quotes, fenced code,
// rules, GFM tables, and inline `code`, **bold**, *italic*, ~~strike~~ and [links](https://…). Parsed into blocks the view
// renders as elements, so nothing goes through {@html}. Unlike markdown.ts (release notes) "#58" is no PR link.

export interface Span {
  text: string;
  code?: boolean;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  /** Only http(s) and mailto links; anything else stays plain text. */
  href?: string;
}
export interface Item {
  text: Span[];
  depth: number;
  /** Task items: the box is ticked. */
  checked?: boolean;
  /** Task items: index of the source line, for `toggleTask`. */
  line?: number;
}
export type Block =
  | { kind: 'heading'; level: number; text: Span[] }
  | { kind: 'p'; text: Span[] }
  | { kind: 'quote'; blocks: Block[] }
  | { kind: 'code'; text: string; lang: string }
  /** `start`: the number an ordered list begins at, when it is not 1. */
  | { kind: 'list'; ordered: boolean; start?: number; items: Item[] }
  | { kind: 'table'; align: Align[]; head: Span[][]; rows: Span[][][] }
  | { kind: 'rule' };
export type Align = 'left' | 'center' | 'right' | undefined;

// A bare URL: brackets only in pairs, and the punctuation that ends a sentence stays outside.
const URL = String.raw`https?:\/\/(?:\([^\s<>()]*\)|[^\s<>()\x60])*(?:\([^\s<>()]*\)|[^\s<>().,;:!?'"\]\x60])`;

const INLINE = new RegExp(
  /`([^`]+)`|\*\*(.+?)\*\*|~~(.+?)~~|\*([^*\s](?:[^*]*[^*\s])?)\*|(?<![\w])_([^_\s](?:[^_]*[^_\s])?)_(?![\w])|\[([^\]]+)\]\(([^)\s]+)\)/
    .source + `|(${URL})`,
  'g',
);

const LINKS = new RegExp(String.raw`\[([^\]]+)\]\((https?:\/\/(?:\([^\s()]*\)|[^\s()])+)\)|${URL}`, 'gi');

/** Only the links of a text, http(s) alone; everything else stays as written (commands, dialog text). */
export function linkify(text: string): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const m of text.matchAll(LINKS)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    at = m.index + m[0].length;
    out.push({ text: m[1] ?? m[0], href: m[2] ?? m[0] });
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

export function spans(line: string, flags: Omit<Span, 'text'> = {}): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const m of line.matchAll(INLINE)) {
    if (m.index > at) out.push({ text: line.slice(at, m.index), ...flags });
    at = m.index + m[0].length;
    if (m[1] !== undefined) out.push({ text: m[1], ...flags, code: true });
    else if (m[2] !== undefined) out.push(...spans(m[2], { ...flags, bold: true }));
    else if (m[3] !== undefined) out.push(...spans(m[3], { ...flags, strike: true }));
    else if (m[4] !== undefined || m[5] !== undefined) out.push(...spans(m[4] ?? m[5], { ...flags, italic: true }));
    else if (m[8] !== undefined) out.push({ text: m[8], ...flags, href: flags.href ?? m[8] });
    else if (/^(https?:\/\/|mailto:)/i.test(m[7])) out.push(...spans(m[6], { ...flags, href: m[7] }));
    else out.push({ text: m[0], ...flags });
  }
  if (at < line.length) out.push({ text: line.slice(at), ...flags });
  return out;
}

/** The cells of a table line; the outer pipes are optional, `\|` is a pipe inside a cell. */
const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replaceAll('\\|', '|'));

/** A table starts where a line with a pipe is followed by a `|---|` row with as many cells; else null. */
function tableAlign(head: string, rule = ''): Align[] | null {
  if (!head.includes('|') || !rule.includes('|')) return null;
  const marks = cells(rule);
  if (marks.length !== cells(head).length || !marks.every((c) => /^:?-+:?$/.test(c))) return null;
  return marks.map((c) =>
    c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : c[0] === ':' ? 'left' : undefined,
  );
}

/** `first`: the source line `md` starts at (inside a quote). */
export function parseDraft(md: string, first = 0): Block[] {
  const blocks: Block[] = [];
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();
    const last = blocks.at(-1);
    // The block before any blank lines: a list stays one list across them.
    const open = blocks.findLast((b) => b.kind !== 'p' || b.text.length);
    const fence = /^```\s*([\w+-]*)/.exec(line);
    const heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(raw);
    const align = tableAlign(line, lines[i + 1]);
    if (fence) {
      const body: string[] = [];
      while (++i < lines.length && !lines[i].trim().startsWith('```')) body.push(lines[i]);
      blocks.push({ kind: 'code', text: body.join('\n'), lang: fence[1] });
    } else if (align) {
      const row = (text: string) => {
        const found = cells(text);
        return align.map((_, c) => spans(found[c] ?? ''));
      };
      const rows: Span[][][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(row(lines[i]));
      i--;
      blocks.push({ kind: 'table', align, head: row(line), rows });
    } else if (!line) blocks.push({ kind: 'p', text: [] });
    else if (heading) blocks.push({ kind: 'heading', level: heading[1].length, text: spans(heading[2]) });
    else if (/^([-*_])(\s*\1){2,}$/.test(line)) blocks.push({ kind: 'rule' });
    else if (line.startsWith('>')) {
      // The whole run of ">" lines is a document of its own.
      const start = i;
      const inner = [];
      for (; lines[i]?.trim().startsWith('>'); i++) inner.push(lines[i].trimStart().replace(/^> ?/, ''));
      i--;
      blocks.push({ kind: 'quote', blocks: parseDraft(inner.join('\n'), first + start) });
    } else if (item) {
      const ordered = /\d/.test(item[2]);
      const task = /^\[([ xX])\]\s+(.*)$/.exec(item[3]);
      const next: Item = {
        text: spans(task ? task[2] : item[3]),
        depth: Math.min(3, Math.floor(item[1].replace(/\t/g, '  ').length / 2)),
        ...(task && { checked: task[1] !== ' ', line: first + i }),
      };
      const start = ordered ? parseInt(item[2], 10) : 1;
      if (open?.kind === 'list' && open.ordered === ordered) {
        open.items.push(next);
        blocks.length = blocks.lastIndexOf(open) + 1; // drop the blank lines between them
      } else blocks.push({ kind: 'list', ordered, ...(start !== 1 && { start }), items: [next] });
    } else if (open?.kind === 'list' && /^(\t| {2})/.test(raw)) {
      // An indented line goes on with the last item; after a blank line it starts a new line there.
      open.items.at(-1)!.text.push({ text: last === open ? ' ' : '\n' }, ...spans(line));
      blocks.length = blocks.lastIndexOf(open) + 1;
    } else if (last?.kind === 'p' && last.text.length) last.text.push({ text: ' ' }, ...spans(line));
    else if (last?.kind === 'p') last.text = spans(line);
    else blocks.push({ kind: 'p', text: spans(line) });
  }
  return blocks.filter((b) => b.kind !== 'p' || b.text.length);
}

/** Flips the box of the task line `line` (0-based); anything that is not a task line comes back unchanged. */
export function toggleTask(md: string, line: number): string {
  const lines = md.split('\n');
  const m = /^((?:\s*>)*\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s)/.exec(lines[line] ?? '');
  if (!m) return md;
  lines[line] = m[1] + (m[2] === ' ' ? 'x' : ' ') + lines[line].slice(m[0].length - 2);
  return lines.join('\n');
}
