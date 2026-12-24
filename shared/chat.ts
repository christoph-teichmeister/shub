import type { ChatMessage } from './api.ts';

/**
 * `older` in front of `newer`, two adjacent stretches of one transcript: a result in `newer` whose call is in `older`
 * (a nameless tool message) goes into that call.
 */
export function prependChat(older: ChatMessage[], newer: ChatMessage[]): ChatMessage[] {
  const out = [...older];
  const at = new Map(out.map((m, i) => [m.id, i]));
  for (const m of newer) {
    const i = at.get(m.id);
    if (i === undefined) out.push(m);
    else if (m.role === 'tool' && out[i].role === 'tool') out[i] = { ...out[i], status: m.status, result: m.result };
  }
  return out;
}

/** Exactly one emoji: what a reaction may be. */
// Built at run time: the `v` flag is newer than the compile target.
const ONE_EMOJI = new RegExp('^\\p{RGI_Emoji}$', 'v');
export const isEmoji = (text: string): boolean => ONE_EMOJI.test(text);

/** A bot's reaction, alone on a line of its reply: `[react 🎉]` or `[react 🎉 to "words of that message"]`. */
const MARKER = new RegExp('^[ \\t]*\\[react (\\p{RGI_Emoji})(?: to "([^"\\n]*)")?\\][ \\t]*$', 'gmv');

/** A bot's way to answer a reaction with nothing: a lone ".", never shown and no news. */
export const isSilent = (text: string): boolean => text.trim() === '.';

/** A reply without its reaction markers (empty when all that is left says nothing), and the reactions they ask for. */
export function takeReactions(text: string): { text: string; reactions: { emoji: string; quote?: string }[] } {
  const reactions: { emoji: string; quote?: string }[] = [];
  const rest = text.replace(MARKER, (_, emoji: string, quote?: string) => {
    reactions.push({ emoji, ...(quote && { quote }) });
    return '';
  });
  return { text: isSilent(rest) ? '' : rest.trim(), reactions };
}

/** The tag around the turn that tells a bot about a reaction: never shown in the chat. */
export const REACTION_TAG = 'shub-reaction';
