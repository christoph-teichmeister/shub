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
