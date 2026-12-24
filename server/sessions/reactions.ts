// The user's emoji reactions in a bot chat, and the turn that tells the bot about one. The bot's own reactions are
// marker lines in its transcript (shared/chat.ts).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REACTION_TAG } from '../../shared/chat.ts';

const file = (stateDir: string, sessionId: string) => join(stateDir, 'sessions', sessionId, 'reactions.json');

export function readReactions(stateDir: string, sessionId: string): Record<string, string> {
  try {
    return JSON.parse(readFileSync(file(stateDir, sessionId), 'utf8'));
  } catch {
    return {};
  }
}

export function setReaction(stateDir: string, sessionId: string, message: string, emoji: string | null): void {
  const all = readReactions(stateDir, sessionId);
  if (emoji) all[message] = emoji;
  else delete all[message];
  const path = file(stateDir, sessionId);
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(`${path}.tmp`, JSON.stringify(all), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

/** `own`: the message is one the user wrote. */
export function reactionPrompt(emoji: string, quote: string, own: boolean): string {
  const whose = own ? 'their own message' : 'your message';
  const said = quote.replace(/[<>\s]+/g, ' ').trim();
  return `<${REACTION_TAG}>\nThe user reacted ${emoji} to ${whose}: "${said}"\nAnswer only as far as it is worth it: a reaction marker alone, one short line, or a single ".".\n</${REACTION_TAG}>`;
}

/**
 * Turns waiting for a dialog to close: typing into a permission or question card would answer it.
 * ponytail: in memory, a restart of shub drops them (the reaction itself stays).
 */
export function waitingTurns(blocked: (sessionId: string) => boolean, send: (sessionId: string, text: string) => void) {
  const waiting = new Map<string, Map<string, string>>();
  const flush = (sessionId: string) => {
    const turns = waiting.get(sessionId);
    if (!turns || blocked(sessionId)) return;
    waiting.delete(sessionId);
    send(sessionId, [...turns.values()].join('\n\n'));
  };
  return {
    flush,
    /** `text` null: the reaction is gone again, so is its turn. */
    put(sessionId: string, message: string, text: string | null): void {
      const turns = waiting.get(sessionId) ?? new Map<string, string>();
      if (text) waiting.set(sessionId, turns.set(message, text));
      else turns.delete(message);
      if (!turns.size) waiting.delete(sessionId);
      else flush(sessionId);
    },
  };
}
