// Break lock: when you carry too much at once (sessions in parallel, permission prompts per hour, time without a
// pause) shub puts a full-screen lock in front of the web app for 15 minutes. An override ends it and snoozes 20.
import { ROUTES, type BreaksSettings, type BreaksState } from '../../shared/api.ts';
import { requireUser } from '../api/router.ts';
import type { Context } from '../context.ts';
import type { ShubModule } from '../module.ts';
import type { Breaks, Services } from '../services.ts';

const TICK_MS = 30_000;
/** No desktop use for this long counts as a pause. */
const GAP_MS = 5 * 60_000;
const PAUSE_MS = 15 * 60_000;
const SNOOZE_MS = 20 * 60_000;
const NEAR = 0.8;

type Load = BreaksState['load'];

/** Which limits the load reached, as short sentences for the lock screen. */
export function reasons(load: Load, s: BreaksSettings): string[] {
  const out: string[] = [];
  if (load.sessions >= s.sessions) out.push(`${load.sessions} sessions running at once`);
  if (load.decisions >= s.decisionsPerHour) out.push(`${load.decisions} decisions to make in the last hour`);
  if (load.minutes >= s.streakMinutes) out.push(`${load.minutes} minutes of work without a pause`);
  return out;
}

/** A session you carry: Claude, busy or asking. Sessions shub started itself (worktree-close) and automated ones need nothing from you. */
export const carriesLoad = (s: { kind: string; status: string; startedBy: string; automated?: boolean }): boolean =>
  s.kind === 'claude' &&
  s.startedBy !== 'system' &&
  !s.automated &&
  (s.status === 'working' || s.status === 'needs-you');

/** Orchestration runs itself: the started sessions and their orchestrators (they started one, or have a board). */
export function orchestration(list: { id: string; startedBy: string; board?: unknown }[]): Set<string> {
  const ids = new Set<string>();
  for (const s of list) {
    if (s.board) ids.add(s.id);
    if (s.startedBy.startsWith('session:')) ids.add(s.id).add(s.startedBy.slice('session:'.length));
  }
  return ids;
}

export const isNear = (load: Load, s: BreaksSettings): boolean =>
  load.sessions >= s.sessions * NEAR ||
  load.decisions >= s.decisionsPerHour * NEAR ||
  load.minutes >= s.streakMinutes * NEAR;

export function create(ctx: Context, services: Services): { module: ShubModule; service: Breaks } {
  const { db, migrate } = services.state;
  // Lock, snooze and the work streak survive a restart (an update must not be a way out of the lock).
  migrate('breaks', ['CREATE TABLE breaks_state (key TEXT PRIMARY KEY, val TEXT NOT NULL)']);
  const saved = new Map(
    (db.prepare('SELECT key, val FROM breaks_state').all() as { key: string; val: string }[]).map((r) => [
      r.key,
      r.val,
    ]),
  );
  const num = (key: string): number => Number(saved.get(key)) || 0;
  let lockedUntil = num('lockedUntil');
  let snoozeUntil = num('snoozeUntil');
  let reason: string[] = saved.get('reason') ? (JSON.parse(saved.get('reason')!) as string[]) : [];
  let streakStart = num('streakStart');
  let lastSeen = num('lastSeen');
  /** End of the last pause: decisions before it are spent, so one lock cannot chain into the next. */
  let decisionsSince = num('decisionsSince');
  const persist = (): void => {
    const put = db.prepare(
      'INSERT INTO breaks_state (key, val) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET val = excluded.val',
    );
    for (const [k, v] of Object.entries({
      lockedUntil,
      snoozeUntil,
      streakStart,
      lastSeen,
      decisionsSince,
      reason: JSON.stringify(reason),
    }))
      put.run(k, String(v));
  };
  let announced = '';
  let timer: NodeJS.Timeout | undefined;
  let lockTimer: NodeJS.Timeout | undefined;

  const record = (kind: 'lock' | 'done' | 'override' | 'voluntary', why = ''): void => {
    try {
      db.prepare(
        "INSERT INTO stats_events (ts, session, project, kind, a, b, n) VALUES (?, '', NULL, 'break', ?, ?, 0)",
      ).run(Date.now(), kind, why);
    } catch (err) {
      console.warn('shub: recording a break failed', err);
    }
  };

  const load = (now: number): Load => {
    const list = services.sessions.list();
    const skip = orchestration(list);
    for (const s of list) if (s.automated) skip.add(s.id);
    return {
      sessions: list.filter((s) => !skip.has(s.id) && carriesLoad(s)).length,
      decisions: (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM stats_events WHERE kind = 'asked' AND ts >= ?
             AND session NOT IN (SELECT value FROM json_each(?))`,
          )
          .get(Math.max(now - 3600_000, decisionsSince), JSON.stringify([...skip])) as { n: number }
      ).n,
      minutes: lastSeen && now - lastSeen <= GAP_MS ? Math.floor((now - streakStart) / 60_000) : 0,
    };
  };

  const state = (now = Date.now()): BreaksState => {
    const settings = services.config.get().breaks;
    const l = load(now);
    return {
      lockedUntil: lockedUntil > now ? lockedUntil : null,
      snoozeUntil: snoozeUntil > now ? snoozeUntil : null,
      reason,
      near: settings.enabled && isNear(l, settings),
      load: l,
      settings,
    };
  };

  /** Tell the web app when lock, snooze or warning changed (the load numbers are fetched on demand). */
  const announce = (): void => {
    const s = state();
    const key = `${s.lockedUntil}|${!!s.snoozeUntil}|${s.near}`;
    if (key === announced) return;
    announced = key;
    ctx.bus.emit({ type: 'breaks.changed' });
  };

  const lock = (why: string[], kind: 'lock' | 'voluntary'): void => {
    lockedUntil = Date.now() + PAUSE_MS;
    reason = why;
    record(kind, why.join(', '));
    clearTimeout(lockTimer);
    lockTimer = setTimeout(tick, PAUSE_MS + 100);
    persist();
    announce();
  };

  const tick = (): void => {
    const now = Date.now();
    if (lockedUntil && now >= lockedUntil) {
      // The pause is over: the next stretch of work starts counting from zero.
      lockedUntil = 0;
      streakStart = 0;
      lastSeen = 0;
      decisionsSince = now;
      record('done');
      persist();
    }
    if (lockedUntil) return;
    const settings = services.config.get().breaks;
    if (settings.enabled && now >= snoozeUntil) {
      const why = reasons(load(now), settings);
      if (why.length) return lock(why, 'lock');
    }
    announce();
  };

  const service: Breaks = {
    presence() {
      if (lockedUntil > Date.now()) return;
      const now = Date.now();
      if (!lastSeen || now - lastSeen > GAP_MS) streakStart = now;
      lastSeen = now;
      persist();
    },
    locked: () => lockedUntil > Date.now(),
  };

  return {
    service,
    module: {
      name: 'breaks',
      start() {
        timer = setInterval(tick, TICK_MS);
        // A lock that was up when shub stopped keeps its end time; tick ends it on time (or right away if it passed).
        if (lockedUntil) lockTimer = setTimeout(tick, Math.max(0, lockedUntil - Date.now()) + 100);
      },
      stop() {
        clearInterval(timer);
        clearTimeout(lockTimer);
      },
      routes(router) {
        router.add(ROUTES.breaks, (req) => (requireUser(req.caller), state()));
        router.add(ROUTES.breakOverride, (req) => {
          requireUser(req.caller);
          if (lockedUntil > Date.now()) {
            lockedUntil = 0;
            snoozeUntil = Date.now() + SNOOZE_MS;
            clearTimeout(lockTimer);
            record('override', reason.join(', '));
            persist();
            announce();
          }
          return state();
        });
        router.add(ROUTES.breakStart, (req) => {
          requireUser(req.caller);
          if (lockedUntil <= Date.now()) lock(['you asked for a break'], 'voluntary');
          return state();
        });
      },
    },
  };
}
