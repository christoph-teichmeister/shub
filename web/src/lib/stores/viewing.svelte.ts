/** The sessions whose chat is on screen (ChatView registers itself). */
export const viewed = $state<string[]>([]);

/** For an `$effect`: adds the chat, returns what takes it out again. */
export function viewing(sessionId: string): () => void {
  viewed.push(sessionId);
  return () => viewed.splice(viewed.indexOf(sessionId), 1);
}
