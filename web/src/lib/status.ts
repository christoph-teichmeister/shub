import { COMPACT_AT, shownStatus, type Session, type SessionStatus } from '../../../shared/api.ts';

export const STATUS_LABEL: Record<SessionStatus, string> = {
  new: 'not started',
  'needs-you': 'needs you',
  working: 'working',
  'your-turn': 'your turn',
  waiting: 'waiting',
  done: 'done',
  paused: 'paused',
  starting: 'starting…',
  exited: 'exited',
};

/** What each status means, one plain sentence: tooltips and the legends read from here. */
export const STATUS_HELP: Record<SessionStatus, string> = {
  'needs-you': 'Claude is blocked on a permission or a question',
  'your-turn': 'Claude finished and waits for your next prompt',
  working: 'Claude is working on your last prompt',
  waiting: 'Parked until something outside happens',
  done: 'Reported to the session that started it, nothing left to do',
  paused: 'Claude is stopped, the conversation is kept',
  new: 'Claude is up but got no prompt yet',
  starting: 'Claude is starting',
  exited: 'The process ended',
};

/** The states the legends explain, in the order of the sidebar. */
export const LEGEND_STATES = ['needs-you', 'your-turn', 'working', 'waiting', 'done', 'paused'] as const;

/** The turn is over and only background agents still run: working underneath, but nothing is typing. */
export const idleWithAgents = (s: Session): boolean => s.status === 'working' && !!s.background && !!s.agents?.length;

/** /compact typed into a running turn would queue as a prompt: only offered once the turn is over.
 *  A needs-you without an open permission question is Claude's idle reminder, so it counts. */
export const canCompact = (s: Session): boolean =>
  s.status === 'your-turn' || s.status === 'done' || (s.status === 'needs-you' && !s.pendingPermission);

/** A needs-you that really blocks: the global Claude is a side channel, so only an open permission question or handed-over
 *  commands count for it, not Claude's idle reminder. */
export const blocksYou = (s: Session): boolean =>
  s.status === 'needs-you' && (s.kind !== 'global' || !!s.pendingPermission || !!s.pendingCommands?.length);

const commandCount = (n: number) => `${n} ${n === 1 ? 'command' : 'commands'}`;

/** Status text of one session: a needs-you that waits for commands Claude handed over says so,
 *  a finished turn names the background shells still running. */
export function statusLabel(s: Session): string {
  if (s.pausing) return 'pausing…';
  if (s.movedTo) return `on ${s.movedTo}`;
  if (s.crewWorking) return 'crew working';
  if (s.status === 'needs-you' && s.pendingCommands?.length) return `▶ ${commandCount(s.pendingCommands.length)}`;
  const agents = s.agents?.length ?? 0;
  if (idleWithAgents(s)) return `idle · ${agents} ${agents === 1 ? 'agent' : 'agents'}`;
  const shells = s.status !== 'working' && s.shells ? ` · ${s.shells} ${s.shells === 1 ? 'shell' : 'shells'}` : '';
  return STATUS_LABEL[shownStatus(s)] + shells;
}

/** Sidebar badge for projects and groups: needs-you wins (commands only, if that is all it is), then working. */
export function projectBadge(sessions: Session[]): { text: string; tone: 'needs-you' | 'working' } | null {
  const needs = sessions.filter((s) => s.status === 'needs-you');
  if (needs.length) {
    const text = needs.every((s) => s.pendingCommands?.length)
      ? commandCount(needs.length)
      : `${needs.length} ${needs.length === 1 ? 'needs' : 'need'} you`;
    return { text, tone: 'needs-you' };
  }
  const working = sessions.filter((s) => s.status === 'working' && !idleWithAgents(s)).length;
  return working ? { text: `${working} working`, tone: 'working' } : null;
}

/** Tooltip for a waiting session: what for, and the background check's last answer. */
export function waitTitle(s: Session): string | undefined {
  if (!s.waitingFor) return undefined;
  const check = s.waitCheck;
  if (!check) return `Waiting for: ${s.waitingFor}`;
  const last = check.last ?? 'first check running…';
  const then = check.onDone ? `Then sends: ${check.onDone}` : 'Then notifies you.';
  return `Waiting for: ${s.waitingFor}\nA small Claude model checks every ${check.everyMinutes} min. ${then} Last: ${last}`;
}

/** Default order of a project's sessions in the sidebar; everything else after these, oldest first. */
const RANK: Partial<Record<SessionStatus, number>> = { 'needs-you': 0, 'your-turn': 1, working: 2 };

/** Sidebar order: pinned sessions (`position`) on top in their pinned order, then the rest by status. */
export function placeSessions<S extends { status: SessionStatus; position?: number | null }>(list: S[]): S[] {
  const pinned = list.filter((s) => s.position != null).sort((a, b) => a.position! - b.position!);
  const free = list.filter((s) => s.position == null).sort((a, b) => (RANK[a.status] ?? 3) - (RANK[b.status] ?? 3));
  return [...pinned, ...free];
}

/** The session that started this one, if it is still around (a pane or the global Claude is never a crew boss). */
export function bossOf(
  s: { startedBy: string; parentId: string | null },
  all: { id: string; kind: string }[],
): string | null {
  const id = !s.parentId && s.startedBy.startsWith('session:') ? s.startedBy.slice('session:'.length) : null;
  return id && all.some((x) => x.id === id && x.kind === 'claude') ? id : null;
}

/** "2 working · 1 needs you": an orchestrator's crew in one line. */
export function crewLabel(statuses: SessionStatus[]): string {
  const counts = new Map<SessionStatus, number>();
  for (const s of statuses) counts.set(s, (counts.get(s) ?? 0) + 1);
  return [...counts]
    .map(([s, n]) => `${n} ${s === 'needs-you' ? (n === 1 ? 'needs you' : 'need you') : s.replace('-', ' ')}`)
    .join(' · ');
}

/**
 * Positions to save after dragging `id` before `beforeId` (null: to the end) in the shown `list`:
 * the moved session and every pinned one (`position` set), or with `all` every session (tab order).
 */
export function dropPositions<S extends { id: string; position?: number | null }>(
  list: S[],
  id: string,
  beforeId: string | null,
): Record<string, number> {
  const moving = list.find((s) => s.id === id);
  if (!moving || id === beforeId) return {};
  const rest = list.filter((s) => s !== moving);
  const at = beforeId ? rest.findIndex((s) => s.id === beforeId) : -1;
  rest.splice(at < 0 ? rest.length : at, 0, moving);
  return Object.fromEntries(rest.flatMap((s, i) => (s === moving || s.position != null ? [[s.id, i] as const] : [])));
}

// Colour by tokens, not percent: a 1M window would stay quiet far past the point where a session gets slow and
// expensive. These are 60 % and 80 % of a 200k window.
const WARN_AT = 120_000;

const tokensLabel = (n: number) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}k`);

/** How full a session's context is: percent of the window, colour level by tokens, tooltip line, and whether to
 *  offer /compact. */
export function contextFill(
  s: Session,
): { pct: number; level: 'low' | 'mid' | 'high'; title: string; compact: boolean } | null {
  if (!s.context) return null;
  const { tokens, window } = s.context;
  const pct = Math.min(100, Math.round((tokens / window) * 100));
  const compact = tokens >= COMPACT_AT;
  const level = compact ? 'high' : tokens >= WARN_AT ? 'mid' : 'low';
  return { pct, level, compact, title: `Context ${tokensLabel(tokens)} / ${tokensLabel(window)} · ${pct} %` };
}
