/** How long a bot "reads" your message before its typing dots show, like a person would: 1 to 4 s, longer texts longer. */
export function readingMs(text: string, random = Math.random()): number {
  return Math.round(Math.min(4000, 1000 + text.length * 15 + random * 400));
}
