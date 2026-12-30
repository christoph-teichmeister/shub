// What a bot row shows.
import type { Bot, ProjectView, Session } from '../../../shared/api.ts';
import { type Nap, napFor, napping } from './nap.ts';
import { blocksYou, bossOf } from './status.ts';

export type BotState = 'asleep' | 'working' | 'needs-you' | 'awake';

export const BOT_STATE_LABEL: Record<BotState, string> = {
  asleep: 'Asleep',
  working: 'Working',
  'needs-you': 'Needs you',
  awake: 'Awake',
};

export function botState(bot: Pick<Bot, 'slug' | 'report' | 'sessionIds'>, sessions: Session[]): BotState {
  // What the bot's chat shows a card for, also a crew's question while the bot itself is asleep.
  if (botAsking(bot.slug, bot.sessionIds ?? [], sessions).length) return 'needs-you';
  const own = sessions.filter((s) => s.bot === bot.slug);
  const session = own.at(-1);
  // Put to sleep stays asleep, whatever its crew does or a heartbeat run reports (that shows as unread).
  if (session?.status === 'paused') return 'asleep';
  if (bot.report) return 'needs-you';
  const up = !!session && session.status !== 'exited';
  if (up && blocksYou(session)) return 'needs-you';
  // Its crew counts as the bot at work, also those an earlier chat of the bot started.
  const crewWorking = sessions.some((c) => c.status === 'working' && own.some((s) => s.id === bossOf(c, sessions)));
  if (crewWorking || session?.status === 'working') return 'working';
  return up ? 'awake' : 'asleep';
}

/** How a bot's avatar poses: at work, in one of the sleep looks, or just there. */
export type BotLook = 'working' | Nap | '';

export function botLook(bot: Pick<Bot, 'slug' | 'report' | 'sessionIds'>, sessions: Session[]): BotLook {
  const state = botState(bot, sessions);
  if (state === 'working') return 'working';
  if (state !== 'asleep') return '';
  // Since when its newest session is down: a new seed, maybe another look, with every sleep.
  return napFor(bot.slug + (sessions.findLast((s) => s.bot === bot.slug)?.statusSince ?? ''));
}

/** The look of the bot a session is: the same answer as for its row in the bot list. */
export const sessionLook = (session: Session, bots: Bot[], sessions: Session[]): BotLook =>
  session.bot ? botLook(bots.find((b) => b.slug === session.bot) ?? { slug: session.bot }, sessions) : '';

/** When something last happened in a bot's chat; "" if never. */
const touched = (bot: Bot): string =>
  [bot.last?.at, bot.unread, bot.report?.at].reduce<string>((a, b) => (b && b > a ? b : a), '');

/** What a `BotList` shows, the latest chat first, as in a messenger. */
export const botRows = (bots: Bot[], sessions: Session[], projects: ProjectView[]) =>
  bots
    .toSorted((a, b) => touched(b).localeCompare(touched(a)))
    .map((bot) => ({
      bot,
      state: botState(bot, sessions),
      look: botLook(bot, sessions),
      project: projects.find((p) => p.id === bot.projectId)?.name,
    }));

/** What the "Bots" entry counts: open decisions, and whether anything there is unread or blocked. */
export function botsBadge(bots: Bot[], sessions: Session[]): { decisions: number; unread: boolean } {
  return {
    decisions: bots.reduce((n, b) => n + b.decisions, 0),
    unread: bots.some((b) => !!b.unread || !!b.marked || botState(b, sessions) === 'needs-you'),
  };
}

/** An SVG avatar animates itself at work (it matches `#working:target`) and gets its sleep drawn in. Other pictures
 * stay as they are. */
export const avatarSrc = (avatar: string, look: BotLook): string => {
  if (look === 'working') return avatar.startsWith('data:image/svg+xml') ? `${avatar}#working` : avatar;
  return look ? napping(avatar, look) : avatar;
};

/** A folder name for a bot, from what it is called. */
export const botId = (name: string): string =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40)
    .replace(/-+$/, '');

/** The session that replaced this bot session (a fresh start), if one did. */
export function replacedBy(session: Session, sessions: Session[]): Session | undefined {
  if (!session.bot) return;
  const newest = sessions.filter((s) => s.bot === session.bot && s.status !== 'exited').at(-1);
  return newest && newest.id !== session.id ? newest : undefined;
}

/** The bot a session is, as the chat shows it: name and avatar. */
export const chatBot = (
  session: Session,
  bots: Bot[],
):
  | Pick<Bot, 'name' | 'avatar' | 'color' | 'projectId'>
  | { name: string; avatar?: undefined; color?: undefined; projectId?: undefined }
  | undefined => (session.bot ? (bots.find((b) => b.slug === session.bot) ?? { name: session.name }) : undefined);

/** Sessions that wait on the user, for the bot's chat: its own with a dialog or question, and whatever any session
 *  they started (in any project) waits for. */
export function botAsking(slug: string, sessionIds: string[], sessions: Session[]): Session[] {
  const ids = new Set([...sessionIds, ...sessions.filter((s) => s.bot === slug).map((s) => s.id)]);
  for (let size = -1; size !== ids.size;) {
    size = ids.size;
    for (const s of sessions) {
      const starter = s.startedBy.replace(/^session:/, '');
      if ((!s.bot || s.bot === slug) && (ids.has(s.parentId ?? '') || ids.has(starter))) ids.add(s.id);
    }
  }
  return sessions.filter(
    (s) =>
      ids.has(s.id) &&
      !['paused', 'exited'].includes(s.status) &&
      (s.pendingPermission || (s.bot !== slug && s.status === 'needs-you')),
  );
}
