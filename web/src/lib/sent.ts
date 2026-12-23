const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Is the transcript prompt `got` the copy of the chat message `sent`? Claude Code's input box can hold leftovers
 * that the paste is appended to ("1hello"), and an attached picture's "[Image #1]" sits beside the text.
 */
export function isSent(got: string, sent: string): boolean {
  const want = flat(sent);
  if (!want) return true; // pictures only
  const have = flat(got.replace(/\[Image #\d+\]/g, ''));
  if (!have.endsWith(want)) return false;
  // A long text is unmistakable with anything in front of it; a short one ("ja" in "naja") only after a space
  // or a single stray digit.
  return want.length >= 12 || /(^|\s)\d?$/.test(have.slice(0, -want.length));
}
