/**
 * Replying to a chat message: each quote travels inside the prompt as a Markdown blockquote line, so Claude reads it
 * and the chat draws it back from the transcript.
 */
import { stripInline } from '../../../shared/inline.ts';

const MAX = 200;

/** A message as one line without its Markdown marks: what is quoted, and what a quote is looked up in. */
export const plain = (text: string): string =>
  stripInline(text.replace(/\[Image #\d+\]/g, '').replace(/```\w*|^\s*(#{1,6}|>)\s+/gm, ''))
    .replace(/\s+/g, ' ')
    .trim();

export function quoteOf(text: string): string {
  const line = plain(text) || 'Picture';
  return line.length > MAX ? `${line.slice(0, MAX).trimEnd()}…` : line;
}

/** A quote (none for text in front of the first one) and what is written under it. */
export type Block = { quote?: string; text: string };

export const withQuotes = (blocks: Block[]): string =>
  blocks
    .flatMap((b) => [b.quote && `> ${b.quote}`, b.text.trim()])
    .filter(Boolean)
    .join('\n\n');

/** A prompt split at its "> " lines (not inside code fences); "[Image #1]" of an attached picture may stand in front. */
export function splitQuotes(prompt: string): Block[] {
  const [, images, rest] = /^((?:\[Image #\d+\]\s*)*)([\s\S]*)$/.exec(prompt)!;
  const blocks: Block[] = [{ text: '' }];
  let fenced = false;
  let quoting = false;
  for (const line of rest.split('\n')) {
    const last = blocks[blocks.length - 1];
    if (!fenced && /^>( |$)/.test(line)) {
      if (quoting) last.quote += `\n${line.slice(2)}`;
      else blocks.push({ quote: line.slice(2), text: '' });
      quoting = true;
    } else {
      if (/^\s*```/.test(line)) fenced = !fenced;
      last.text += `${line}\n`;
      quoting = false;
    }
  }
  const out = blocks
    .map((b) => ({ ...b, text: b.text.replace(/^\n+|\n+$/g, '') }))
    .filter((b) => b.quote?.trim() || b.text);
  if (images) out.length ? (out[0].text = images + out[0].text) : out.push({ text: images });
  return out;
}

/** A prompt without its quotes (all of it when it is nothing else). */
export const unquoted = (prompt: string): string =>
  splitQuotes(prompt)
    .map((b) => b.text)
    .filter(Boolean)
    .join('\n\n') || prompt;

/** Whether `text` (a message without its quote) is the one `quote` was taken from. */
export const isQuoted = (text: string, quote: string): boolean =>
  (plain(text) || 'Picture').includes(quote.replace(/…$/, ''));
