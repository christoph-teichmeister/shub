import type { Block, Span } from './draft.ts';

/** How long a bot "reads" your message before its typing dots show, like a person would: 1 to 4 s, longer texts longer. */
export function readingMs(text: string, random = Math.random()): number {
  return Math.round(Math.min(4000, 1000 + text.length * 15 + random * 400));
}

const WORDS = /\S+\s*/g;
const sizeOf = (s: string) => s.match(WORDS)?.length ?? 0;

/** How many words of parsed Markdown there are to type. */
export function countWords(blocks: Block[]): number {
  return blocks.reduce((n, b) => {
    if (b.kind === 'rule') return n;
    if (b.kind === 'quote') return n + countWords(b.blocks);
    if (b.kind === 'code') return n + sizeOf(b.text);
    const parts =
      b.kind === 'list' ? b.items.flatMap((i) => i.text) : b.kind === 'table' ? [b.head, ...b.rows].flat(2) : b.text;
    return parts.reduce((m, p) => m + sizeOf(p.text), n);
  }, 0);
}

/** The first `n` words of parsed Markdown. Cut after parsing, so a half typed reply never breaks its Markdown. */
export function cutWords(blocks: Block[], n: number): Block[] {
  let left = n;
  const take = (text: string) => {
    const words = text.match(WORDS) ?? [];
    const got = words.length <= left ? text : words.slice(0, left).join('');
    left -= Math.min(left, words.length);
    return got;
  };
  const spans = (parts: Span[]) => parts.flatMap((p) => (left > 0 ? [{ ...p, text: take(p.text) }] : []));
  const cut = (all: Block[]) => {
    const out: Block[] = [];
    for (const b of all) {
      if (left <= 0) break;
      if (b.kind === 'rule') out.push(b);
      else if (b.kind === 'quote') out.push({ ...b, blocks: cut(b.blocks) });
      else if (b.kind === 'code') out.push({ ...b, text: take(b.text) });
      else if (b.kind === 'table') {
        // All columns from the start, so only the cells fill in; rows appear one by one.
        const head = b.head.map(spans);
        out.push({ ...b, head, rows: b.rows.flatMap((r) => (left > 0 ? [r.map(spans)] : [])) });
      } else if (b.kind === 'list')
        out.push({ ...b, items: b.items.flatMap((i) => (left > 0 ? [{ ...i, text: spans(i.text) }] : [])) });
      else out.push({ ...b, text: spans(b.text) });
    }
    return out;
  };
  return cut(blocks);
}

/** Words per second: brisk, and fast enough that no reply takes more than a few seconds. */
export const typeRate = (left: number) => Math.max(25, left / 3);
