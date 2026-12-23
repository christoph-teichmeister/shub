// What a bot row shows and when "Fresh start" is offered.
import type { Bot, ContextFill, Session } from '../../../shared/api.ts';
import { blocksYou } from './status.ts';

export type BotState = 'asleep' | 'working' | 'needs-you' | 'awake';

export const BOT_STATE_LABEL: Record<BotState, string> = {
  asleep: 'Asleep',
  working: 'Working',
  'needs-you': 'Needs you',
  awake: 'Awake',
};

export function botState(bot: Pick<Bot, 'slug' | 'report'>, sessions: Session[]): BotState {
  if (bot.report) return 'needs-you';
  const session = sessions.filter((s) => s.bot === bot.slug).at(-1);
  if (!session || session.status === 'paused' || session.status === 'exited') return 'asleep';
  if (blocksYou(session)) return 'needs-you';
  return session.status === 'working' ? 'working' : 'awake';
}

/** The bot a session is, as the chat shows it: name and avatar. */
export const chatBot = (session: Session, bots: Bot[]): Pick<Bot, 'name' | 'avatar'> | undefined =>
  session.bot ? (bots.find((b) => b.slug === session.bot) ?? { name: session.name }) : undefined;

/** Past this a fresh start pays off: well before Claude Code compacts on its own (200k) or each turn gets dear (1M). */
export const contextLarge = (context: ContextFill | null | undefined): boolean =>
  !!context && context.tokens >= Math.min(150_000, context.window * 0.7);
