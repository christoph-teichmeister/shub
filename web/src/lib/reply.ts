/**
 * Replying to a chat message: the quote travels inside the prompt as one Markdown blockquote line, so Claude reads it
 * and the chat draws it back from the transcript.
 */
const MAX = 200;

/** A message as one line without its Markdown marks: what is quoted, and what a quote is looked up in. */
export const plain = (text: string): string =>
  text
    .replace(/\[Image #\d+\]/g, '')
    .replace(/```\w*|\*\*|~~|`|^\s*(#{1,6}|>)\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();

export function quoteOf(text: string): string {
  const line = plain(text) || 'Picture';
  return line.length > MAX ? `${line.slice(0, MAX).trimEnd()}…` : line;
}

export const withQuote = (quote: string, body: string): string => `> ${quote}\n\n${body}`;

/** A prompt split into its quote and the rest; "[Image #1]" of an attached picture may stand in front. */
export function splitQuote(prompt: string): { quote?: string; text: string } {
  const m = /^((?:\[Image #\d+\]\s*)*)> (.+)\n\n([\s\S]+)$/.exec(prompt);
  return m ? { quote: m[2], text: m[1] + m[3] } : { text: prompt };
}

/** Whether `text` (a message without its quote) is the one `quote` was taken from. */
export const isQuoted = (text: string, quote: string): boolean =>
  (plain(text) || 'Picture').includes(quote.replace(/…$/, ''));
