// Bots module: lists the bot folders, wakes a bot's session and replaces it on "Fresh start".
import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ROUTES, type Bot, type Session, type SessionStatus } from '../../shared/api.ts';
import { HttpError, requireRight, requireUser } from '../api/router.ts';
import type { Context } from '../context.ts';
import type { ShubModule } from '../module.ts';
import type { Services } from '../services.ts';
import { avatarUrl, botProject, botsDir, listBots, readBot } from './files.ts';

/** A turn is over (or never began): the bot can be handed a new task or be replaced. */
const IDLE: SessionStatus[] = ['new', 'your-turn', 'waiting'];

export const HANDOFF_PROMPT =
  'Fresh start: your session will be replaced. Save what you learned into memory/ now, and write memory/handoff.md (rewrite it): where we stand, what is open, what comes next. Say nothing else afterwards.';

export function create(ctx: Context, services: Services): { module: ShubModule } {
  const dir = () => botsDir(services.config.get(), ctx.paths.configDir);
  const bot = (slug: string) => {
    const found = readBot(dir(), slug);
    if (!found) throw new HttpError(404, 'no such bot');
    return found;
  };
  /** The newest session of a bot that is not closed. */
  const sessionOf = (slug: string) =>
    services.sessions
      .list()
      .filter((s) => s.bot === slug)
      .at(-1);

  async function start(slug: string, actor: string, from?: string): Promise<Session> {
    const { name, project } = bot(slug);
    const found = botProject(bot(slug), services.config.get().projects);
    if (!found) throw new HttpError(409, `${name}: no project "${project}" on this machine`);
    mkdirSync(join(dir(), slug, 'memory'), { recursive: true });
    return services.sessions.start({ projectId: found.id, kind: 'claude', name, from }, actor, true, slug);
  }

  // Two clicks (or desktop and phone) must not start two sessions of one bot.
  const waking = new Map<string, Promise<Session>>();
  async function wake(slug: string, actor: string): Promise<Session> {
    const session = sessionOf(slug);
    if (!session) return start(slug, actor);
    if (services.sessions.isRunning(session.id)) return session;
    await services.sessions.ensureClaude(session.id);
    return services.sessions.resume(session.id, actor);
  }

  // Bots writing their handoff: session id -> when asked, and whether the turn began.
  const leaving = new Map<string, { slug: string; at: number; actor: string; busy: boolean }>();
  ctx.bus.on((e) => {
    if (e.type !== 'session.status') return;
    const pending = leaving.get(e.sessionId);
    if (!pending) return;
    if (e.status === 'working') pending.busy = true;
    if (!IDLE.includes(e.status)) return;
    const handoff = statSync(join(dir(), pending.slug, 'memory', 'handoff.md'), { throwIfNoEntry: false });
    const written = !!handoff && handoff.mtimeMs >= pending.at;
    // A turn that ended without the note (interrupted, refused) keeps the session: nothing may get lost.
    if (!written && !pending.busy) return;
    leaving.delete(e.sessionId);
    if (!written) return;
    // New first: a failed start keeps the old one.
    start(pending.slug, pending.actor, e.sessionId)
      .then(() => services.sessions.close(e.sessionId, pending.actor))
      .catch((err) => console.error(`shub: fresh start of bot ${pending.slug} failed`, err));
  });

  async function fresh(slug: string, actor: string): Promise<Session> {
    bot(slug);
    const session = sessionOf(slug);
    if (!session || !services.sessions.isRunning(session.id)) throw new HttpError(409, 'the bot is asleep');
    if (!IDLE.includes(session.status)) throw new HttpError(409, 'the bot is busy, try again when it is done');
    // Nothing was said yet: nothing to remember.
    if (session.status === 'new') return session;
    leaving.set(session.id, { slug, at: Date.now() - 1000, actor, busy: false });
    services.sessions.submitText(session.id, HANDOFF_PROMPT);
    return session;
  }

  return {
    module: {
      name: 'bots',
      routes: (router) => {
        router.add(ROUTES.bots, (req): Bot[] => {
          requireRight(req.caller, 'read');
          const projects = services.config.get().projects;
          return listBots(dir()).map((b) => ({
            slug: b.slug,
            name: b.name,
            projectId: botProject(b, projects)?.id ?? null,
            avatar: avatarUrl(b),
          }));
        });
        router.add(ROUTES.botWake, (req) => {
          requireUser(req.caller);
          const { slug } = req.params;
          let running = waking.get(slug);
          if (!running) {
            running = wake(slug, req.caller.id).finally(() => waking.delete(slug));
            waking.set(slug, running);
          }
          return running;
        });
        router.add(ROUTES.botFresh, (req) => {
          requireUser(req.caller);
          return fresh(req.params.slug, req.caller.id);
        });
      },
    },
  };
}
