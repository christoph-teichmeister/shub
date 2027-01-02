// Bots module: lists the bot folders, wakes a bot's session, replaces it on "Fresh start" and runs the heartbeats.
// Fresh start: the new session is there at once; the old one writes its handoff unseen and is closed then.
import { mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ROUTES, type Bot, type BotJobs, type Session, type SessionStatus } from '../../shared/api.ts';
import { HttpError, isUser, requireRight, requireUser } from '../api/router.ts';
import { checkFiles } from '../sessions/paste.ts';
import type { Context } from '../context.ts';
import { botMessage, DESK_RUNS, isSilent, type DeskRun } from '../../shared/chat.ts';
import { stripInline } from '../../shared/inline.ts';
import { chatBefore, chatSince, lastSaid } from '../sessions/chat.ts';
import { findTranscript } from '../sessions/old.ts';
import { childRows, forgetChild } from '../projects/children.ts';
import { sweepWorktrees } from '../projects/sweep.ts';
import { botElsewhere, saidAt } from '../group/transcripts.ts';
import type { ShubModule } from '../module.ts';
import type { Services } from '../services.ts';
import {
  avatarUrl,
  AVATAR_MAX,
  botProject,
  botsDir,
  inHours,
  listBots,
  noteFile,
  otherMachine,
  readBot,
  writeNote,
  type BotFolder,
} from './files.ts';
import { addTodo, openCount, readDesk, removeTodo } from './desk.ts';
import { jobProblems, Jobs, JOBS_EVERY_MS, pin, readJobs, readJobsState, CLOSED_MAX, writeJobsState } from './jobs.ts';
import { botProfile, createBot, deleteFile, saveAvatar, saveFile, saveSettings } from './profile.ts';
import { Heartbeat, HEARTBEAT_EVERY_MS, readState, writeState, type Runner } from './heartbeat.ts';

/** An old session that has not written its handoff by then is kept for the user. */
const HANDOFF_MS = 5 * 60_000;
/** Claude Code cuts longer hook output down to a preview. */
const HANDOFF_MAX = 9_000;

/** A turn is over (or never began). "needs you" without a permission question is one too (a handed-over command). */
const idle = (s: Session): boolean =>
  s.status === 'new' ||
  s.status === 'your-turn' ||
  s.status === 'waiting' ||
  (s.status === 'needs-you' && !s.pendingPermission);

export const HANDOFF_PROMPT =
  'Fresh start: your session will be replaced. Save what you learned into memory/ now, and write memory/handoff.md (rewrite it): where we stand, what is open, what comes next. Say nothing else afterwards.';

/** So many messages from bots a chat takes until the user writes there again: two bots cannot go on for ever. */
const BOT_MESSAGES_MAX = 20;

const PREVIEW_MAX = 160;

/** A message as one line of plain text, for the bot list. */
const preview = (text: string): string =>
  stripInline(text.slice(0, 2 * PREVIEW_MAX).replace(/```\w*|^\s*(#{1,6}|>)\s+/gm, ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, PREVIEW_MAX);

/** The last thing typed into a session, from its transcript. */
function lastPrompt(session: Session): string {
  const found = session.claudeSessionId ? findTranscript(session.claudeSessionId, session.cwd) : null;
  const prompt =
    found &&
    chatSince(found.file, undefined, true, 2 * 1024 * 1024).messages.findLast((m) => m.role === 'user' && !m.queued);
  return prompt && 'text' in prompt ? prompt.text : '';
}

export function create(
  ctx: Context,
  services: Services,
  prompted = lastPrompt,
  runner?: Runner,
): { module: ShubModule } {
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

  async function start(slug: string, actor: string, from?: string, prompt?: string): Promise<Session> {
    const { name, project } = bot(slug);
    const found = botProject(bot(slug), services.config.get().projects);
    if (!found) throw new HttpError(409, `${name}: no project "${project}" on this machine`);
    mkdirSync(join(dir(), slug, 'memory'), { recursive: true });
    return services.sessions.start({ projectId: found.id, kind: 'claude', name, from, prompt }, actor, true, slug);
  }

  /** Before anything that types into or starts the chat of a bot that belongs to another machine. */
  function refuseElsewhere(slug: string): void {
    const found = bot(slug);
    if (otherMachine(found)) throw new HttpError(421, `${found.name} runs on ${found.host}`);
  }

  /** The newer chat of the bot on another host, if there is one: then that is its chat, not ours. */
  function elsewhere(slug: string): Bot['elsewhere'] {
    const mine = sessionOf(slug);
    const found = botElsewhere(services.group, slug, mine ? saidAt(mine) : '');
    return found && { claudeSessionId: found.claudeSessionId, host: found.host };
  }

  // Two clicks (or desktop and phone) must not start two sessions of one bot.
  const waking = new Map<string, Promise<Session>>();
  async function wake(slug: string, actor: string, prompt?: string): Promise<Session> {
    refuseElsewhere(slug);
    const session = sessionOf(slug);
    if (session && services.sessions.isRunning(session.id)) return session;
    // Waking would make a second chat of the bot.
    const other = elsewhere(slug);
    if (other) throw new HttpError(423, `${bot(slug).name} chats on ${other.host}: take that chat over`);
    if (!session) return start(slug, actor, undefined, prompt);
    await services.sessions.ensureClaude(session.id);
    return services.sessions.resume(session.id, actor);
  }

  function wakeOnce(slug: string, actor: string, prompt?: string): Promise<Session> {
    let running = waking.get(slug);
    if (!running) {
      running = wake(slug, actor, prompt).finally(() => waking.delete(slug));
      waking.set(slug, running);
    }
    return running;
  }

  /** What the user says at the desk, typed into the bot's session; a sleeping bot starts with it. */
  async function tell(slug: string, actor: string, text: string, files: string[] = []): Promise<Session> {
    refuseElsewhere(slug);
    const before = sessionOf(slug);
    // Enter would answer the dialog instead.
    if (before?.pendingPermission) throw new HttpError(409, 'the bot waits for a permission: open the chat first');
    // A wake under way does not carry this text.
    await waking.get(slug);
    const running = sessionOf(slug);
    // A chat that starts with its prompt gets the files as paths in it (Claude reads them from there).
    if (!running) return wakeOnce(slug, actor, [...files, text].join(' ').trim());
    // Resuming here would make a second chat of the bot.
    const other = !services.sessions.isRunning(running.id) && elsewhere(slug);
    if (other) throw new HttpError(423, `${bot(slug).name} chats on ${other.host}: take that chat over`);
    await services.sessions.ensureClaude(running.id);
    services.sessions.tell(running.id, actor, text, files);
    return running;
  }

  /** How many messages from bots the chat got since the user last wrote into it. */
  function unanswered(session: Session | undefined): number {
    const found = session?.claudeSessionId ? findTranscript(session.claudeSessionId, session.cwd) : null;
    if (!found) return 0;
    let page = chatSince(found.file, undefined, false);
    let count = 0;
    // Long answers push older messages off the last page: read back until the user's, or enough from bots.
    for (;;) {
      const said = page.messages.filter((m) => m.role === 'user');
      const mine = said.findLastIndex((m) => !m.from);
      count += said.length - 1 - mine;
      if (mine >= 0 || count >= BOT_MESSAGES_MAX || !page.start) return count;
      page = chatBefore(found.file, page.start, false);
    }
  }

  const ownChat = (callerId: string, slug: string): boolean => {
    const id = /^session:(.+)$/.exec(callerId)?.[1];
    return !!id && services.sessions.get(id)?.bot === slug;
  };

  /** `shub bot tell` from inside a session: only a bot's chat may, not its jobs, its crew or any other session. */
  async function fromBot(callerId: string, slug: string, body: Told): Promise<void> {
    const id = /^session:(.+)$/.exec(callerId)?.[1];
    const sender = id ? services.sessions.get(id)?.bot : undefined;
    if (!sender) throw new HttpError(403, 'only the user and the chat of a bot may do this');
    if (sender === slug) throw new HttpError(400, 'that is you');
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (Object.keys(body).length !== 1 || !text || text.length > 4000)
      throw new HttpError(400, 'a bot sends only { text } of 1 to 4000 characters');
    if (unanswered(sessionOf(slug)) >= BOT_MESSAGES_MAX)
      throw new HttpError(
        429,
        `${bot(slug).name} got ${BOT_MESSAGES_MAX} messages from bots and none from the user since: stop here and tell the user`,
      );
    // Not "session:…" as actor: the woken chat would count as that session's crew.
    await tell(slug, `shub:bot:${sender}`, botMessage(bot(sender).name, text));
  }

  type Told = {
    text?: unknown;
    message?: unknown;
    answer?: unknown;
    question?: unknown;
    todo?: unknown;
    add?: unknown;
    note?: unknown;
    ask?: unknown;
    choice?: unknown;
    run?: unknown;
    files?: unknown;
  };
  const changedDesk = () => new HttpError(409, 'the desk changed meanwhile: look again');

  /** The desk with the to-dos the user put off marked. */
  function deskOf(found: BotFolder) {
    const { slug, dir } = found;
    const state = readJobsState(ctx.paths.stateDir, slug);
    const asks = Object.values(state.asks);
    const health = jobProblems(found, state, !!botProject(found, services.config.get().projects));
    let desk = readDesk(dir);
    if (health.length) {
      desk ??= { decisions: [], todos: [], notes: '', prepared: '', working: '' };
      desk.health = health;
    }
    // Questions of its jobs are on the desk too, also before the bot wrote one.
    if (asks.length) {
      desk ??= { decisions: [], todos: [], notes: '', prepared: '', working: '' };
      desk.asks = asks.map(({ key, text, url, at, from }) => ({ key, text, url, at, from }));
    }
    const later = new Set(readState(ctx.paths.stateDir, slug).later);
    for (const t of desk?.todos ?? []) if (later.has(t.text)) t.later = true;
    return desk;
  }

  /** "Später" and back again: the bot is not woken for it, the to-do stays on its desk. */
  function park(slug: string, todo: unknown, later: boolean): void {
    const todos = deskOf(bot(slug))?.todos ?? [];
    const found = todos.find((t) => t.text === todo);
    if (!found) throw changedDesk();
    found.later = later;
    writeState(ctx.paths.stateDir, slug, {
      ...readState(ctx.paths.stateDir, slug),
      later: todos.filter((t) => t.later).map((t) => t.text),
    });
    changed();
  }

  /** A to-do the user files for themselves: straight into desk.md, the bot is not woken. */
  function add(slug: string, body: Told): void {
    const { dir } = bot(slug);
    // One line, and no ticked box of its own that would hide it.
    const text =
      typeof body.add === 'string'
        ? body.add
            .replace(/\s+/g, ' ')
            .replace(/^\s*(\[[ xX]?\]\s*)+/, '')
            .trim()
        : '';
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (!text || text.length > 500 || note.length > 2000)
      throw new HttpError(400, 'a to-do has 1 to 500 characters, its note up to 2000');
    // A to-do is known by its text.
    if (readDesk(dir)?.todos.some((t) => t.text === text))
      throw new HttpError(409, 'that to-do is on the desk already');
    if (!addTodo(dir, text, note)) throw new HttpError(409, 'desk.md cannot be written: too big, or a link');
    changed();
  }

  /** True when it was a to-do of the user's own: taken off here, nothing the bot has to hear of. */
  function tickOwn(slug: string, todo: unknown): boolean {
    const { dir } = bot(slug);
    const found = readDesk(dir)?.todos.find((t) => t.text === todo);
    if (!found?.mine) return false;
    if (!removeTodo(dir, found.text)) throw changedDesk();
    changed();
    return true;
  }

  const explain = (title: string) => `Erklär mir den Zettel: "${title}"`;

  /** A chat message to a sleeping bot (as typed), `shub bot tell` text, or the answer to a question or to-do that still stands on the desk. */
  function said(slug: string, body: Told): string {
    if (body.message !== undefined) {
      // Attached files may stand alone.
      const files = checkFiles(body.files);
      if (typeof body.message !== 'string' || (!body.message.trim() && !files.length))
        throw new HttpError(400, 'message: text');
      return body.message.trim() ? body.message : ' ';
    }
    if (body.run !== undefined) {
      if (!Object.hasOwn(DESK_RUNS, body.run as string)) throw new HttpError(400, 'run: summary, tidy or open');
      return DESK_RUNS[body.run as DeskRun].prompt;
    }
    if (body.ask !== undefined) {
      const found = readJobsState(ctx.paths.stateDir, slug).asks[body.ask as string];
      if (!found || body.choice !== 'explain') throw changedDesk();
      return explain(found.text);
    }
    if (body.todo !== undefined) {
      const found = readDesk(bot(slug).dir)?.todos.find((t) => t.text === body.todo);
      if (!found || (body.choice !== 'done' && body.choice !== 'explain')) throw changedDesk();
      if (body.choice === 'explain') return explain(found.text);
      return `Erledigt am Desk: "${found.text}"`;
    }
    if (typeof body.question !== 'string') {
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > 4000) throw new HttpError(400, 'a call-in has 1 to 4000 characters');
      // The prefix also keeps a leading "/" or "!" from being a command.
      return `Zuruf: ${text}`;
    }
    const found = readDesk(bot(slug).dir)?.decisions.find((d) => d.question === body.question);
    if (found && body.choice === 'explain') return explain(found.question);
    // In the user's own words, or one of the choices.
    const own = typeof body.answer === 'string' ? body.answer.trim() : '';
    if (own.length > 4000) throw new HttpError(400, 'an answer has 1 to 4000 characters');
    if (!found || (!own && !found.choices.includes(body.choice as string))) throw changedDesk();
    return `Antwort vom Desk auf "${found.question}": ${own || body.choice}`;
  }

  const changed = () => ctx.bus.emit({ type: 'bots.changed' });

  /** Keeps the bot's newest chat message from its sessions; true when there is a newer one. */
  function remember(slug: string): boolean {
    const state = readState(ctx.paths.stateDir, slug);
    // A lone "." stored as the preview before it counted as silence.
    let last = state.last && !state.last.own && isSilent(state.last.text) ? undefined : state.last;
    for (const s of services.sessions.list()) {
      // The old chat of a fresh start only talks about its handoff.
      if (s.bot !== slug || !s.claudeSessionId || leaving.has(s.id)) continue;
      const found = findTranscript(s.claudeSessionId, s.cwd);
      const said = found && lastSaid(found.file);
      if (said && !said.text.startsWith(HANDOFF_PROMPT.slice(0, 40)) && said.at > (last?.at ?? ''))
        last = { ...said, text: preview(said.text) };
    }
    if (last === state.last) return false;
    writeState(ctx.paths.stateDir, slug, { ...state, last });
    return true;
  }
  /** What the user sends counts at once: Claude writes it to the transcript only when it takes it up, which in a
   *  busy or sleeping chat can be minutes later. */
  function wrote(slug: string, text: string, at: string): void {
    const state = readState(ctx.paths.stateDir, slug);
    if (at <= (state.last?.at ?? '')) return;
    writeState(ctx.paths.stateDir, slug, {
      ...state,
      last: { at, text: preview(text) || (state.last?.text ?? ''), own: true },
    });
    changed();
  }
  ctx.bus.on((e) => {
    if (e.type !== 'session.told') return;
    const slug = services.sessions.list().find((s) => s.id === e.sessionId)?.bot;
    if (slug) wrote(slug, e.text, e.at);
  });
  ctx.bus.on((e) => {
    if (e.type !== 'session.status' && e.type !== 'session.messages') return;
    const slug = services.sessions.list().find((s) => s.id === e.sessionId)?.bot;
    if (slug && remember(slug)) changed();
  });

  /** The chat's newest message, or the heartbeat's report when that is newer. */
  function lastOf(slug: string): Bot['last'] {
    remember(slug);
    const { last, report } = readState(ctx.paths.stateDir, slug);
    return report && report.at > (last?.at ?? '') ? { at: report.at, text: preview(report.text), own: false } : last;
  }

  // Bot turns under way: one that ends is a message the user has not seen.
  const turns = new Set<string>();
  ctx.bus.on((e) => {
    if (e.type === 'session.silent') return void turns.delete(e.sessionId);
    if (e.type !== 'session.status') return;
    if (e.status === 'working') return void turns.add(e.sessionId);
    if (!turns.delete(e.sessionId) || !['your-turn', 'waiting', 'needs-you'].includes(e.status)) return;
    const slug = services.sessions.list().find((s) => s.id === e.sessionId)?.bot;
    // The answer to a fresh start's handoff request says nothing to the user.
    if (!slug || leaving.has(e.sessionId)) return;
    writeState(ctx.paths.stateDir, slug, { ...readState(ctx.paths.stateDir, slug), unread: new Date().toISOString() });
    changed();
  });

  // Old sessions writing their handoff, by id.
  interface Leaving {
    slug: string;
    next: string;
    at: number;
    actor: string;
    busy: boolean;
    timer: NodeJS.Timeout;
  }
  const leaving = new Map<string, Leaving>();
  const note = (sessionId: string, text: string) => writeNote(noteFile(ctx.paths.stateDir, sessionId), text);

  /** Out of the bot, into the project's list: nothing may get lost, and nothing may be out of sight. */
  function keep(id: string, actor: string): boolean {
    const session = services.sessions.list().find((s) => s.id === id);
    if (session) services.sessions.unbot(id, `${session.name} (old chat)`, actor);
    return !!session;
  }

  const handoffFile = (slug: string) => join(dir(), slug, 'memory', 'handoff.md');
  const changedSince = (file: string, at: number) =>
    (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? -Infinity) >= at;

  /** The new session reads this with its next message. */
  function handOver(pending: Leaving): void {
    const text = readFileSync(handoffFile(pending.slug), 'utf8');
    // The handoff request asks for the rest of memory/ too, and the new session's prompt was built before that.
    const folder = join(dir(), pending.slug, 'memory');
    const also = readdirSync(folder).filter(
      (f) => f.endsWith('.md') && f !== 'handoff.md' && changedSince(join(folder, f), pending.at),
    );
    note(
      pending.next,
      [
        'Your previous session just finished its handoff (memory/handoff.md, newer than what your memory above says):',
        text.slice(0, HANDOFF_MAX),
        text.length > HANDOFF_MAX && '(cut here: read memory/handoff.md for the rest)',
        also.length && `It also changed these, read them: ${also.map((f) => `memory/${f}`).join(', ')}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
  }

  /** The old session's part is over: with its handoff it is closed, without one it is kept. */
  function settle(id: string, written: boolean): void {
    const pending = leaving.get(id);
    if (!pending) return;
    // Before anything else: closing the session below comes back here as session.closed.
    leaving.delete(id);
    clearTimeout(pending.timer);
    if (written) {
      handOver(pending);
      if (services.sessions.list().some((s) => s.id === id)) services.sessions.close(id, pending.actor);
      return;
    }
    const kept = keep(id, pending.actor);
    note(
      pending.next,
      `Your previous session wrote no handoff, do not rely on memory/handoff.md being current. Its conversation ${kept ? `is kept as session ${id}` : `(session ${id}) was closed`}.`,
    );
    services.notify.info(
      'No handoff written',
      kept ? 'The old chat of the bot is kept in its project.' : 'The old chat of the bot was closed before it saved.',
      '/',
      `bot-${pending.slug}`,
      pending.slug,
    );
  }

  ctx.bus.on((e) => {
    if (e.type !== 'session.status' && e.type !== 'session.closed') return;
    const pending = leaving.get(e.sessionId);
    if (!pending) return;
    // Gone by itself (Claude or its terminal died, or somebody closed it): a note it wrote still counts.
    if (e.type === 'session.closed') return settle(e.sessionId, changedSince(handoffFile(pending.slug), pending.at));
    if (e.status === 'working') pending.busy = true;
    const session = services.sessions.list().find((s) => s.id === e.sessionId);
    if (!session) return;
    // A question, a handed-over command or a stopped Claude: nobody would see it in a session that is out of sight.
    const asks = session.status === 'needs-you' && (session.pendingPermission || session.pendingCommands?.length);
    if (asks || session.status === 'paused') return settle(e.sessionId, false);
    if (!idle(session)) return;
    // Only the turn that answered the handoff request counts.
    const asked = prompted(session).startsWith(HANDOFF_PROMPT.slice(0, 40));
    const written = asked && changedSince(handoffFile(pending.slug), pending.at);
    if (written || pending.busy) settle(e.sessionId, written);
  });

  /** Old sessions a restart of shub left behind: still the bot's, but never to be seen as such again. */
  function tidy(slug: string): void {
    const all = services.sessions.list().filter((s) => s.bot === slug);
    const newest = all.pop();
    for (const s of all) {
      if (leaving.has(s.id) || !keep(s.id, 'shub:bots')) continue;
      note(
        newest!.id,
        `shub restarted while your previous session was saving: read memory/handoff.md, it may be newer than what your memory above says. That conversation is kept as session ${s.id}.`,
      );
    }
  }

  async function fresh(slug: string, actor: string): Promise<Session> {
    refuseElsewhere(slug);
    const session = sessionOf(slug);
    if (!session || !services.sessions.isRunning(session.id)) throw new HttpError(409, 'the bot is asleep');
    if (!idle(session)) throw new HttpError(409, 'the bot is busy, try again when it is done');
    // Its crew reports to this session's id: a replacement would never hear from them.
    // ponytail: refuse; hand the crew over to the new session if this gets in the way.
    if (services.sessions.list().some((s) => s.startedBy === `session:${session.id}`))
      throw new HttpError(409, 'close the sessions the bot started first, they report back to this one');
    // Nothing was said yet: nothing to remember.
    if (session.status === 'new') return session;
    // Two would write memory/handoff.md over each other.
    if ([...leaving.values()].some((p) => p.slug === slug))
      throw new HttpError(409, 'the last chat is still saving its notes, try again in a moment');
    // New first: a failed start keeps the old one as it is.
    const next = await start(slug, actor, session.id);
    note(
      next.id,
      'Your previous session is still writing memory/handoff.md. What your memory above says there may be outdated; you get the new one with a later message.',
    );
    const timer = setTimeout(() => settle(session.id, false), HANDOFF_MS);
    timer.unref();
    leaving.set(session.id, { slug, next: next.id, at: Date.now() - 1000, actor, busy: false, timer });
    try {
      services.sessions.submitText(session.id, HANDOFF_PROMPT);
    } catch (err) {
      console.error(`shub: asking bot ${slug} for its handoff failed`, err);
      settle(session.id, false);
    }
    return next;
  }

  const heartbeat = new Heartbeat(
    {
      stateDir: ctx.paths.stateDir,
      projectPath: (b) => botProject(b, services.config.get().projects)?.path ?? null,
      jobs: (b) => jobReport(b.slug),
      changed: (b, message, failed) => {
        changed();
        // A run can end after the shift did: no push then, the report waits above the chat. Failures are only
        // raised in working hours, and only once.
        if (!failed && !inHours(b.hours)) return;
        // A report stays above the chat; a failure is only ever said once, so the break lock does not eat it.
        if (!failed && services.breaks?.locked()) return;
        // Check names only: what they found may be confidential and a push shows on the lock screen.
        services.notify.info(b.name, message, failed ? '/' : `/?bot=${b.slug}`, `bot-${b.slug}`, b.slug);
      },
    },
    runner,
  );
  const beat = () => {
    // In a timer: an unreadable bots folder must not end shub.
    try {
      for (const b of listBots(dir())) {
        tidy(b.slug);
        heartbeat.beat(b).catch((err) => console.error(`shub: heartbeat of bot ${b.slug}`, err));
      }
    } catch (err) {
      console.error('shub: heartbeat', err);
    }
  };
  const jobs = new Jobs({
    stateDir: ctx.paths.stateDir,
    botsDir: dir,
    projectPath: (b) => botProject(b, services.config.get().projects)?.path ?? null,
    full: () => services.sessions.full(),
    async start(b, name, run) {
      const project = botProject(b, services.config.get().projects)!;
      // Not a session of the bot: that one is its chat.
      const request = { projectId: project.id, kind: 'claude', name, automated: true } as const;
      return (await services.sessions.start(request, 'shub:jobs', false, undefined, run)).id;
    },
    sessions: {
      exists: (id) => !!services.sessions.get(id) && services.sessions.get(id)!.status !== 'exited',
      close: (id) => services.sessions.close(id, 'shub:jobs'),
      rename: (id, name) => void services.sessions.rename(id, name, 'shub:jobs'),
      hold: (id) => services.sessions.setStatus(id, 'waiting'),
    },
    notify(b, message) {
      changed();
      services.notify.info(b.name, message, `/?bot=${b.slug}`, `bot-jobs-${b.slug}`, b.slug);
    },
    changed,
  });
  const work = () => {
    try {
      jobs.tick(listBots(dir())).catch((err) => console.error('shub: bot jobs', err));
    } catch (err) {
      console.error('shub: bot jobs', err);
    }
  };

  /** What `shub bot jobs|pause|resume|retry` shows and changes. */
  function jobStatus(slug: string): BotJobs {
    const found = bot(slug);
    const state = readJobsState(ctx.paths.stateDir, slug);
    let actions: string[] | undefined;
    let error: string | undefined;
    try {
      const config = readJobs(found);
      actions = config ? Object.keys(config.actions) : undefined;
      if (config && otherMachine(config)) error = `jobs.json: these jobs run on ${config.host} only`;
      if (actions && otherMachine(found)) error = `bot.json: this bot runs on ${found.host} only`;
    } catch (err) {
      error = (err as Error).message;
    }
    return {
      configured: !!actions || !!error,
      on: !!state.on,
      changed: !!state.on && state.on !== pin(found.dir),
      error,
      actions: actions ?? [],
      running: state.running.map(({ action, lock, session, held }) => ({ action, lock, session, held: !!held })),
      paused: state.paused,
      asks: Object.values(state.asks).map(({ key, text, url, at, from }) => ({ key, text, url, at, from })),
      closed: [...(state.closed ?? [])].reverse(),
      last: Object.entries(state.last ?? {}).map(([action, { lock, outcome, at }]) => ({ action, lock, outcome, at })),
      problems: jobProblems(found, state, !!botProject(found, services.config.get().projects)).map((p) => p.text),
    };
  }

  /** The job state as an unattended run reads it: it has no Bash to ask with. */
  function jobReport(slug: string): string {
    const s = jobStatus(slug);
    if (!s.configured) return '';
    return [
      `Jobs: ${!s.on ? 'off (only the user switches them on)' : s.changed ? 'stopped (jobs.json, jobs/ or checks/ changed)' : 'on'}`,
      ...(s.error ? [s.error] : []),
      ...(s.last ?? []).map((r) => `Last run of ${r.action}: ${r.outcome}, ${r.lock}, ${r.at}`),
      ...(s.problems ?? []).map((p) => `Problem: ${p}`),
      `Open questions of runs or the planner: ${s.asks.length}`,
    ].join('\n');
  }

  /**
   * The bot's chat may take a question of its own runs off the list, with a reason. It only removes the card: nothing
   * is typed or started, and a planner's question would be back with the next plan.
   */
  function closeAsk(slug: string, body: { do?: unknown; arg?: unknown; reason?: unknown }): void {
    if (body.do !== 'answered') throw new HttpError(403, 'only the user may do this');
    const reason = typeof body.reason === 'string' ? body.reason.replace(/[\s\p{Cc}]+/gu, ' ').trim() : '';
    if (!reason || reason.length > 500) throw new HttpError(400, 'reason: 1 to 500 characters');
    const state = readJobsState(ctx.paths.stateDir, slug);
    const ask = typeof body.arg === 'string' ? state.asks[body.arg] : undefined;
    if (ask?.from !== 'run') throw new HttpError(404, 'no question of a run with that key');
    delete state.asks[ask.key];
    const closed = { key: ask.key, text: ask.text, reason, at: new Date().toISOString() };
    state.closed = [...(state.closed ?? []), closed].slice(-CLOSED_MAX);
    writeJobsState(ctx.paths.stateDir, slug, state);
    changed();
  }

  function setJobs(slug: string, body: { do?: unknown; arg?: unknown }): void {
    const found = bot(slug);
    const state = readJobsState(ctx.paths.stateDir, slug);
    const arg = typeof body.arg === 'string' ? body.arg.trim() : '';
    if (body.do === 'on') {
      if (!readJobs(found)) throw new HttpError(409, `${found.name} has no jobs.json`);
      state.on = pin(found.dir);
      delete state.pinTold;
      delete state.plannedAt;
      delete state.stuck;
      delete state.fullSince;
      delete state.fullTold;
    } else if (body.do === 'off') {
      delete state.on;
      // Nobody asks the planner any more: its questions would stay for good.
      state.asks = Object.fromEntries(Object.entries(state.asks).filter(([, a]) => a.from === 'run'));
    } else if (arg && body.do === 'pause') state.paused = [...new Set([...state.paused, arg])];
    else if (arg && body.do === 'resume') state.paused = state.paused.filter((l) => l !== arg);
    else if (arg && body.do === 'answered') {
      if (state.asks[arg]?.from !== 'run') throw new HttpError(404, 'no question of a run with that key');
      delete state.asks[arg];
    } else if (arg && body.do === 'retry') {
      if (!state.handled.includes(arg)) throw new HttpError(404, 'no run with that key');
      state.handled = state.handled.filter((k) => k !== arg);
      state.stuck = state.stuck?.filter((s) => s.key !== arg);
      for (const run of Object.values(state.last ?? {})) if (run.key === arg) run.gone = true;
      for (const key of Object.keys(state.asks)) if (key.startsWith(`run:${arg}:`)) delete state.asks[key];
    } else throw new HttpError(400, 'do: on, off, or pause, resume, retry, answered with arg');
    writeJobsState(ctx.paths.stateDir, slug, state);
    changed();
  }
  let sweeping = false;
  /** Removes the orphaned, merged worktrees of the bots' projects (server/projects/sweep.ts). */
  async function sweep(): Promise<void> {
    if (sweeping) return;
    sweeping = true;
    try {
      const { projects } = services.config.get();
      const ofBots = new Set(listBots(dir()).flatMap((b) => botProject(b, projects) ?? []));
      const removed = await sweepWorktrees({
        projects: [...ofBots],
        keep: projects.map((p) => p.path),
        sessions: () => services.sessions.list(),
        children: () => childRows(services.state),
        containerDirs: () => services.docker.workingDirs(),
      });
      for (const path of removed) {
        forgetChild(services.state, path);
        console.log(`shub: removed the merged worktree ${path}`);
      }
      if (removed.length) ctx.bus.emit({ type: 'worktrees.changed' });
    } catch (err) {
      console.error('shub: worktree cleanup', err);
    } finally {
      sweeping = false;
    }
  }
  let timers: NodeJS.Timeout[] = [];

  return {
    module: {
      name: 'bots',
      start() {
        // The first beat soon after start, not only ten minutes later.
        timers = [
          setTimeout(beat, 30_000),
          setInterval(beat, HEARTBEAT_EVERY_MS),
          setTimeout(work, 60_000),
          setInterval(work, JOBS_EVERY_MS),
          // Late enough that restored sessions are back in their folders.
          setTimeout(() => void sweep(), 5 * 60_000),
          setInterval(() => void sweep(), 60 * 60_000),
        ];
        for (const t of timers) t.unref();
      },
      stop: () => timers.forEach((t) => clearTimeout(t)),
      routes: (router) => {
        router.add(ROUTES.bots, (req): Bot[] => {
          requireRight(req.caller, 'read');
          const projects = services.config.get().projects;
          return listBots(dir()).map((b) => ({
            slug: b.slug,
            name: b.name,
            projectId: botProject(b, projects)?.id ?? null,
            avatar: avatarUrl(b),
            color: b.color,
            report: readState(ctx.paths.stateDir, b.slug).report,
            unread: readState(ctx.paths.stateDir, b.slug).unread,
            marked: readState(ctx.paths.stateDir, b.slug).marked,
            last: lastOf(b.slug),
            decisions: openCount(deskOf(b)),
            sessionIds: services.sessions.idsOfBot(b.slug),
            elsewhere: elsewhere(b.slug),
            runsOn: otherMachine(b) ? b.host : undefined,
          }));
        });
        router.add(ROUTES.botCreate, async (req) => {
          requireUser(req.caller);
          const body = (await req.json<object | null>()) ?? {};
          const slug = createBot(dir(), body, services.config.get().projects);
          changed();
          return { slug };
        });
        router.add(ROUTES.botDesk, (req) => {
          requireUser(req.caller);
          return { desk: deskOf(bot(req.params.slug)) };
        });
        router.add(ROUTES.botTell, async (req) => {
          const { slug } = bot(req.params.slug);
          const body: Told = (await req.json<object | null>()) ?? {};
          if (!isUser(req.caller)) {
            await fromBot(req.caller.id, slug, body);
            return { ok: true };
          }
          if (body.add !== undefined) add(slug, body);
          else if (body.todo !== undefined && body.choice === 'done' && tickOwn(slug, body.todo)) return { ok: true };
          else if (body.ask !== undefined && body.choice === 'done') setJobs(slug, { do: 'answered', arg: body.ask });
          else if (body.todo !== undefined && (body.choice === 'later' || body.choice === 'back'))
            park(slug, body.todo, body.choice === 'later');
          else {
            const text = said(slug, body);
            const at = new Date().toISOString();
            await tell(slug, req.caller.id, text, checkFiles(body.files));
            wrote(slug, text, at);
          }
          return { ok: true };
        });
        router.add(ROUTES.botWake, (req) => {
          requireUser(req.caller);
          return wakeOnce(req.params.slug, req.caller.id);
        });
        router.add(ROUTES.botSeen, (req) => {
          requireUser(req.caller);
          const { slug } = bot(req.params.slug);
          const state = readState(ctx.paths.stateDir, slug);
          // Only what the user saw: a report that arrived meanwhile stays.
          const report = state.report && state.report.at === req.query.get('at');
          const unread = state.unread && state.unread === req.query.get('unread');
          const marked = state.marked && state.marked === req.query.get('marked');
          if (report || unread || marked) {
            writeState(ctx.paths.stateDir, slug, {
              ...state,
              report: report ? undefined : state.report,
              unread: unread ? undefined : state.unread,
              marked: marked ? undefined : state.marked,
            });
            changed();
          }
          return { ok: true };
        });
        router.add(ROUTES.botUnread, (req) => {
          requireUser(req.caller);
          const { slug } = bot(req.params.slug);
          const state = readState(ctx.paths.stateDir, slug);
          writeState(ctx.paths.stateDir, slug, { ...state, marked: new Date().toISOString() });
          changed();
          return { ok: true };
        });
        // The user, and the bot's own chat reading (never a dry run, which runs the planner).
        router.add(ROUTES.botJobs, async (req) => {
          const own = ownChat(req.caller.id, req.params.slug) && !req.query.has('dryRun');
          if (!own) requireUser(req.caller);
          if (!req.query.has('dryRun')) return jobStatus(req.params.slug);
          try {
            return await jobs.dryRun(bot(req.params.slug), listBots(dir()));
          } catch (err) {
            if (err instanceof HttpError) throw err;
            throw new HttpError(409, (err as Error).message);
          }
        });
        router.add(ROUTES.botJobsSet, async (req) => {
          const own = !isUser(req.caller) && ownChat(req.caller.id, req.params.slug);
          if (!own) requireUser(req.caller);
          const body = (await req.json<object | null>()) ?? {};
          if (own) closeAsk(req.params.slug, body);
          else setJobs(req.params.slug, body);
          return jobStatus(req.params.slug);
        });
        router.add(ROUTES.botProfile, (req) => {
          requireUser(req.caller);
          const jobs = jobStatus(req.params.slug);
          return { ...botProfile(bot(req.params.slug), ctx.paths.stateDir), ...(jobs.configured && { jobs }) };
        });
        // Writes: not GET, so a paired phone needs Control, as for typing into a terminal.
        router.add(ROUTES.botSave, async (req) => {
          requireUser(req.caller);
          saveSettings(bot(req.params.slug), (await req.json<object | null>()) ?? {});
          changed();
          return { ok: true };
        });
        router.add(ROUTES.botFileSave, async (req) => {
          requireUser(req.caller);
          const body = await req.json<{ path: string; text: string; base: string | null } | null>();
          const { path, text, base } = body ?? ({} as NonNullable<typeof body>);
          saveFile(bot(req.params.slug), path, text, base);
          return { ok: true };
        });
        router.add(ROUTES.botFileDelete, (req) => {
          requireUser(req.caller);
          deleteFile(bot(req.params.slug), req.query.get('path'), req.query.get('base'));
          return { ok: true };
        });
        router.add(ROUTES.botAvatar, async (req) => {
          requireUser(req.caller);
          const data = await req.body(AVATAR_MAX);
          saveAvatar(bot(req.params.slug), req.raw.headers['content-type'], data);
          changed();
          return { ok: true };
        });
        router.add(ROUTES.botFresh, (req) => {
          requireUser(req.caller);
          const { slug } = req.params;
          // Shared with botWake: a second click or an opening device must not start a second new session.
          let running = waking.get(slug);
          if (!running) {
            running = fresh(slug, req.caller.id).finally(() => waking.delete(slug));
            waking.set(slug, running);
          }
          return running;
        });
      },
    },
  };
}
