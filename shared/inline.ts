// Inline Markdown (`code`, **bold**, *italic*, _italic_, ~~strike~~, links) as spans: the chat, the notes panel
// and the one-line previews read a line the same way. Globs, paths and snake_case names are no emphasis.

export interface Span {
  text: string;
  code?: boolean;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  /** Only http(s) and mailto links; anything else stays plain text. */
  href?: string;
}
// A bare URL: brackets only in pairs, and the punctuation that ends a sentence stays outside.
export const URL = String.raw`https?:\/\/(?:\([^\s<>()]*\)|[^\s<>()\x60])*(?:\([^\s<>()]*\)|[^\s<>().,;:!?'"\]\x60])`;

const INLINE = new RegExp(
  [
    /`([^`\n]+)`/,
    // A "/" or space just inside the stars is a glob such as **/*.ts.
    /(?<![/\\])\*\*(?![\s/])(.+?)(?<![\s/\\])\*\*/,
    /~~(?!\s)(.+?)(?<!\s)~~/,
    /(?<![\w/\\.*])\*([^*\s](?:[^*\n]*[^*\s/\\])?)\*(?![\w*])/,
    /(?<![\w/\\.])_([^_\s](?:[^_\n]*[^_\s/\\])?)_(?![\w/\\])/,
    /\[([^\]]+)\]\(((?:\([^\s()]*\)|[^\s()])+)\)/,
  ]
    .map((r) => r.source)
    .join('|') + `|(${URL})`,
  'g',
);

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

/** Text without its inline marks, line by line. */
export const stripInline = (md: string): string =>
  md
    .split('\n')
    .map((line) =>
      spans(line)
        .map((s) => s.text)
        .join(''),
    )
    .join('\n');
