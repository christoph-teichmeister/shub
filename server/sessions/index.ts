// Sessions module: HTTP routes, terminal WebSockets and startup restore around SessionsService.
import { parseBoard } from './board.ts';
import { existsSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { ROUTES, type SessionKind, type SessionLink, type StartSessionRequest } from '../../shared/api.ts';
import { HttpError, isUser, requireRight, requireUser, sendJson, type Caller, type Router } from '../api/router.ts';
import type { Context } from '../context.ts';
import type { ShubModule } from '../module.ts';
import { approvalGate } from '../permissions/gate.ts';
import { decide, GRANT_MAX, GRANT_TTL_MS } from '../permissions/rules.ts';
import type { Services } from '../services.ts';
import { insideWorktree, listWorktrees } from '../projects/worktrees.ts';
import { chatBefore, chatSince, followTranscript } from './chat.ts';
import { readReactions, reactionPrompt, setReaction, waitingTurns } from './reactions.ts';
import { isEmoji } from '../../shared/chat.ts';
import { sendImage, viewableImage } from './image.ts';
import { buttonPrompt, isSimpleInput } from './launch.ts';
import { noteFile, noteUrl } from './markdown.ts';
import { findTranscript, UUID } from './old.ts';
import { checkFiles } from './paste.ts';
import { NAMED_KEYS, SessionsService, type SessionsOptions } from './service.ts';
import { attachTerminals } from './terminal.ts';

const KINDS: SessionKind[] = ['claude', 'shell', 'global'];
const optionalString = (v: unknown): boolean => v === undefined || typeof v === 'string';

function parseStart(body: Partial<StartSessionRequest>): StartSessionRequest {
  const fields = [
    body.name,
    body.buttonId,
    body.input,
    body.prompt,
    body.parentId,
    body.cwd,
    body.resumeClaudeSessionId,
    body.machine,
  ];
  if (!KINDS.includes(body.kind as SessionKind) || !fields.every(optionalString)) {
    throw new HttpError(400, 'invalid session request');
  }
  if (![body.fork, body.takeOver, body.automated].every((v) => v === undefined || typeof v === 'boolean'))
    throw new HttpError(400, 'invalid session request');
  if (body.buttonId && body.prompt) throw new HttpError(400, 'give either buttonId or prompt');
  if (body.kind === 'shell' && !body.parentId && !body.cwd && !body.projectId) {
    throw new HttpError(400, 'shells need a parentId, a cwd or a project');
  }
  if (body.cwd && body.kind === 'global') throw new HttpError(400, 'the global Claude takes no cwd');
  if (body.resumeClaudeSessionId !== undefined) {
    if (body.kind !== 'claude') throw new HttpError(400, 'only claude sessions can resume a conversation');
    if (body.buttonId || body.prompt || body.input) throw new HttpError(400, 'a resumed session takes no prompt');
  }
  return { ...body, projectId: typeof body.projectId === 'string' ? body.projectId : null } as StartSessionRequest;
}

export async function startRoute(
  sessions: SessionsService,
  services: Services,
  caller: Caller,
  body: unknown,
  res: ServerResponse,
) {
  const request = parseStart(body as Partial<StartSessionRequest>);
  if (request.automated && !isUser(caller) && !caller.id.startsWith('plugin:'))
    throw new HttpError(403, 'only the user or a plugin starts automated sessions');
  if (request.takeOver && !isUser(caller)) throw new HttpError(403, 'only the user takes a conversation over');
  const project = request.projectId ? services.config.project(request.projectId) : undefined;
  const button = request.buttonId ? project?.buttons.find((b) => b.id === request.buttonId) : undefined;
  // A resume without a cwd runs where the conversation belongs (a worktree, say): `claude --resume` finds it only there.
  if (request.resumeClaudeSessionId !== undefined && !request.cwd && !request.parentId && project) {
    if (!UUID.test(request.resumeClaudeSessionId)) throw new HttpError(400, 'resumeClaudeSessionId must be a UUID');
    const found = findTranscript(request.resumeClaudeSessionId, project.path);
    if (!found) throw new HttpError(404, 'no such conversation in this project');
    if (found.cwd !== project.path) request.cwd = found.cwd;
  }
  // A cwd must lie inside one of the project's worktrees (the main checkout included); a pane's project is its
  // parent's. Only the user opens a pane in any folder (a command handed over in the chat may name one).
  if (request.cwd && !(request.parentId && isUser(caller))) {
    const parent = request.parentId ? sessions.get(request.parentId) : undefined;
    const homeId = parent?.projectId ?? request.projectId;
    const home = homeId ? services.config.project(homeId) : undefined;
    if (!home) throw new HttpError(400, 'a cwd needs a project');
    if (!insideWorktree(request.cwd, await listWorktrees(home.path)))
      throw new HttpError(400, `not inside a worktree of ${home.name}: ${request.cwd}`);
  }
  const action = {
    kind: 'session.start' as const,
    request,
    viaButton: !!request.buttonId,
    simpleInput: isSimpleInput(request.input),
  };
  // Nothing goes out for a caller the gate below refuses anyway.
  const refused = decide(caller, action, { recentAutoStarts: 0, button }).outcome === 'deny';
  const machine = refused ? undefined : await services.remote?.pick(request, caller);
  /** A machine that refuses after it was picked leaves "auto" to start here; a named one does not. */
  const start = async (byUser: boolean, fallback: boolean) => {
    if (!machine) return sessions.start(request, caller.id, byUser);
    try {
      return await services.remote!.startOn(machine, request, caller);
    } catch (err) {
      const named = request.machine && request.machine !== 'auto';
      // An approval named the machine, so it does not cover a start here.
      if (!fallback || named || !(err as { notStarted?: boolean }).notStarted) throw err;
      console.warn(`shub: ${machine.name} did not take a session, starting it here: ${(err as Error).message}`);
      sessions.requireRoom(caller.id);
      return sessions.start(request, caller.id, byUser);
    }
  };
  // Before an approval is asked for something that could not start anyway. A spawned session never starts one and
  // hears that instead; a resume may only switch a chat that is open already, so start() decides on it.
  if (!machine && request.kind === 'claude' && !request.resumeClaudeSessionId && caller.kind !== 'spawned-session')
    sessions.requireRoom(caller.id);
  const approval = approvalGate(
    services.permissions,
    caller,
    [action],
    (reason) => ({
      action: 'session.start',
      projectId: request.projectId,
      summary: `Start ${button ? `"${button.label}"` : 'a session'} in ${project?.name ?? 'global'}${machine ? ` on ${machine.name}` : ''} (${reason})`,
      detail: button
        ? buttonPrompt(button, request.input)
        : (request.prompt ?? (request.resumeClaudeSessionId ? `resume ${request.resumeClaudeSessionId}` : '')),
    }),
    () =>
      start(false, false).catch((err) => {
        // Approved, then the machine is full (or gone): the caller went on waiting, so it and the user hear of it.
        if (err.status === 429 || machine) {
          const which = (request.name || request.prompt || request.input || '').trim().slice(0, 80);
          const what = `Approved, but not started${which ? ` ("${which}")` : ''}: ${approval!.summary}. ${err.message}`;
          services.notify.info('Session not started', what, '/', `session-limit-${approval!.id}`);
          try {
            if (caller.id.startsWith('session:')) sessions.tell(caller.id.slice('session:'.length), 'shub', what);
          } catch (cause) {
            console.error(`shub: ${caller.id} did not get the refused start`, cause);
          }
        }
        throw err;
      }),
  );
  if (!approval) return start(isUser(caller), true);
  sendJson(res, 202, { approval });
}

function routes(sessions: SessionsService, services: Services, router: Router, ctx: Context): void {
  /** A crew on a paired machine (server/remote): the request goes on to that machine. */
  const crew = (req: { params: Record<string, string> }) => services.remote?.crew(req.params.id);
  router.add(ROUTES.sessions, (req) => {
    requireRight(req.caller, 'read');
    return sessions.list();
  });
  router.add(ROUTES.restorable, (req) => {
    requireRight(req.caller, 'read');
    return sessions.restorable();
  });
  router.add(ROUTES.restore, async (req) => {
    requireUser(req.caller);
    const { ids } = await req.json<{ ids?: unknown }>();
    if (!Array.isArray(ids) || !ids.every((i) => typeof i === 'string')) throw new HttpError(400, 'ids: string[]');
    return sessions.restore(ids, req.caller.id);
  });
  router.add(ROUTES.sessionStart, async (req, res) =>
    startRoute(sessions, services, req.caller, await req.json(), res),
  );
  router.add(ROUTES.sessionClaudeHere, async (req, res) => {
    const shell = sessions.get(req.params.id);
    if (shell?.kind !== 'shell') throw new HttpError(404, 'no such terminal');
    const cwd = sessions.currentPath(shell.id);
    const { prompt } = await req.json<{ prompt?: unknown }>();
    if (prompt !== undefined && typeof prompt !== 'string') throw new HttpError(400, 'prompt: string');
    return startRoute(
      sessions,
      services,
      req.caller,
      { projectId: shell.projectId, kind: 'claude', cwd, from: shell.id, ...(prompt ? { prompt } : {}) },
      res,
    );
  });
  router.add(ROUTES.sessionUpdate, async (req) => {
    // The user, or a session changing itself.
    if (!isUser(req.caller) && req.caller.id !== `session:${req.params.id}`) throw new HttpError(403, 'not yours');
    const body = await req.json<{
      automated?: unknown;
      name?: unknown;
      waitingFor?: unknown;
      waitCheck?: unknown;
      waitEveryMinutes?: unknown;
      waitOnDone?: unknown;
    }>();
    if ('automated' in body) {
      requireUser(req.caller);
      if (typeof body.automated !== 'boolean') throw new HttpError(400, 'automated: boolean');
      return sessions.setAutomated(req.params.id, body.automated, req.caller.id);
    }
    if ('waitingFor' in body) {
      const { waitingFor, waitCheck, waitEveryMinutes, waitOnDone } = body;
      if (waitingFor !== null && typeof waitingFor !== 'string') throw new HttpError(400, 'waitingFor: string | null');
      if (waitCheck !== undefined && typeof waitCheck !== 'string') throw new HttpError(400, 'waitCheck: string');
      if (waitEveryMinutes !== undefined && typeof waitEveryMinutes !== 'number') {
        throw new HttpError(400, 'waitEveryMinutes: number');
      }
      if (waitOnDone !== undefined && waitOnDone !== null && typeof waitOnDone !== 'string') {
        throw new HttpError(400, 'waitOnDone: string | null');
      }
      const before = sessions.get(req.params.id);
      const check = waitCheck ? { prompt: waitCheck, everyMinutes: waitEveryMinutes, onDone: waitOnDone } : undefined;
      const session = sessions.wait(req.params.id, waitingFor, req.caller.id, check);
      // The session ending its own wait means what it waited for happened: tell the user like a question.
      if (body.waitingFor === null && before?.status === 'waiting' && !isUser(req.caller)) {
        services.notify.needsYou(session, `Done waiting: ${before.waitingFor}`);
      }
      return session;
    }
    if (typeof body.name !== 'string') throw new HttpError(400, 'name: string');
    return sessions.rename(req.params.id, body.name, req.caller.id);
  });
  router.add(ROUTES.sessionsReorder, async (req) => {
    requireUser(req.caller);
    const { positions } = await req.json<{ positions?: unknown }>();
    const ok =
      positions &&
      typeof positions === 'object' &&
      Object.values(positions).every((v) => v === null || (Number.isInteger(v) && (v as number) >= 0));
    if (!ok) throw new HttpError(400, 'positions: { [id]: number | null }');
    return sessions.reorder(positions as Record<string, number | null>);
  });
  router.add(ROUTES.sessionClose, (req, res) => {
    // You close any session; a session closes itself directly and another one after your OK.
    const id = req.params.id;
    const there = crew(req);
    const startedBy = there ? there.startedBy : sessions.get(id)?.startedBy;
    const decision = services.permissions.decide(req.caller, { kind: 'session.close', sessionId: id, startedBy });
    if (decision.outcome === 'deny') throw new HttpError(403, decision.reason);
    if (there) {
      // No approval for a close on another machine: the user or its own orchestrator, else nobody.
      if (decision.outcome !== 'allow') throw new HttpError(403, 'only its orchestrator or you close it');
      return services.remote!.forward(id, 'DELETE', '');
    }
    if (decision.outcome === 'allow') {
      sessions.close(id, req.caller.id);
      return { ok: true };
    }
    const target = sessions.get(id);
    if (!target) throw new HttpError(404, 'no such session');
    const approval = services.permissions.requestApproval({
      requestedBy: req.caller.id,
      action: 'session.close',
      projectId: target.projectId,
      summary: `Close "${target.name}" (${id})`,
      detail: `${id}: ${target.name}`,
    });
    services.permissions
      .waitForDecision(approval.id)
      .then((approved) => {
        if (approved && sessions.get(id)) sessions.close(id, req.caller.id);
      })
      .catch((err) => console.error('shub: approved session close failed', err));
    sendJson(res, 202, { approval });
  });
  router.add(ROUTES.sessionWaitCheck, async (req) => {
    requireUser(req.caller);
    if (!sessions.get(req.params.id)?.waitCheck) throw new HttpError(409, 'no wait check to run');
    await sessions.checkWait(req.params.id, true);
    return sessions.require(req.params.id);
  });
  router.add(ROUTES.sessionPause, (req) => {
    requireUser(req.caller);
    return sessions.pause(req.params.id, req.caller.id);
  });
  router.add(ROUTES.sessionResume, async (req) => {
    requireUser(req.caller);
    const { takeOver } = await req.json<{ takeOver?: unknown }>();
    await sessions.ensureClaude(req.params.id);
    return sessions.resume(req.params.id, req.caller.id, takeOver === true);
  });
  router.add(ROUTES.sessionCommand, async (req) => {
    requireUser(req.caller);
    const { index, action, command } = await req.json<{ index?: unknown; action?: unknown; command?: unknown }>();
    if (
      typeof index !== 'number' ||
      (action !== 'run' && action !== 'dismiss') ||
      (command !== undefined && typeof command !== 'string')
    ) {
      throw new HttpError(400, "index: number, action: 'run' | 'dismiss', command?: string");
    }
    sessions.answerCommand(req.params.id, index, action, command);
    return { ok: true };
  });
  router.add(ROUTES.sessionChoice, async (req) => {
    requireUser(req.caller);
    const { index, choice } = await req.json<{ index?: unknown; choice?: unknown }>();
    if (typeof index !== 'number' || typeof choice !== 'string')
      throw new HttpError(400, 'index: number, choice: string');
    if (crew(req)) return services.remote!.forward(req.params.id, 'POST', '/choice', { index, choice });
    await sessions.ensureClaude(req.params.id);
    sessions.answerChoice(req.params.id, index, choice);
    return { ok: true };
  });
  router.add(ROUTES.sessionPermission, (req) => {
    requireUser(req.caller);
    if (crew(req)) return services.remote!.forward(req.params.id, 'GET', '/permission');
    return { dialog: sessions.permissionDialog(req.params.id) };
  });
  router.add(ROUTES.sessionPermissionAnswer, async (req) => {
    requireUser(req.caller);
    const { key, text } = await req.json<{ key?: unknown; text?: unknown }>();
    if (crew(req)) return services.remote!.forward(req.params.id, 'POST', '/permission', { key, text });
    const dialog = sessions.permissionDialog(req.params.id);
    // The text the user read: another dialog by now must not get their answer.
    if (!dialog || dialog.text !== text || !dialog.options.some((o) => o.key === key)) {
      throw new HttpError(409, 'Claude asks something else by now: look again');
    }
    sessions.sendKeys(req.params.id, [key as string]);
    sessions.setStatus(req.params.id, 'working', null, null);
    return { ok: true };
  });
  router.add(ROUTES.sessionAnswer, async (req) => {
    requireUser(req.caller);
    const { summary, answers } = await req.json<{ summary?: unknown; answers?: unknown }>();
    if (crew(req)) {
      // The same as here: a prompts-level phone picks options, it does not type.
      if (req.caller.level === 'prompts' && Array.isArray(answers) && answers.some((a) => a?.other))
        throw new HttpError(403, 'this device may not type own answers');
      return services.remote!.forward(req.params.id, 'POST', '/answer', { summary, answers });
    }
    await sessions.answerQuestions(req.params.id, summary, answers, req.caller.level !== 'prompts');
    return { ok: true };
  });
  router.add(ROUTES.sessionStop, (req) => {
    requireUser(req.caller);
    sessions.stopTurn(req.params.id);
    return { ok: true };
  });
  router.add(ROUTES.sessionTyping, (req) => {
    requireUser(req.caller);
    sessions.typing(req.params.id);
    return { ok: true };
  });
  router.add(ROUTES.sessionKeys, async (req) => {
    requireUser(req.caller);
    const { keys } = await req.json<{ keys?: unknown }>();
    const list = (Array.isArray(keys) ? keys : [keys]) as string[];
    // A prompts-level phone answers questions (1, 2, 3, Enter, Escape), it does not type text.
    if (req.caller.level === 'prompts' && !list.every((k) => NAMED_KEYS.has(k) || /^[0-9]$/.test(k))) {
      throw new HttpError(403, 'this device may only send named keys and single digits');
    }
    // A digit with no dialog open stays in Claude's input box and glues onto the next message: leave a trace.
    const before = sessions.get(req.params.id);
    if (before?.kind !== 'shell' && !before?.pendingPermission && list.some((k) => /^[0-9]$/.test(k))) {
      console.warn(`shub: digit key to ${req.params.id} with no dialog open (${req.raw.headers['user-agent']})`);
    }
    sessions.sendKeys(req.params.id, list);
    // Answering a permission dialog (1 allow, 2 always, 3 deny) hands the turn back to Claude now: PostToolUse
    // only fires when the tool ends, and never after a deny.
    const session = sessions.get(req.params.id);
    // A question dialog takes several keys: it stays pending until its PostToolUse, or until Esc.
    if (session?.status === 'needs-you' && session.pendingPermission) {
      // Esc is the one "No" every dialog knows; it ends the turn.
      if (list.includes('Escape')) sessions.setStatus(req.params.id, 'your-turn', null, null);
      else if (session.pendingPermission.tool !== 'AskUserQuestion' && list.some((k) => /^[1-3]$/.test(k)))
        sessions.setStatus(req.params.id, 'working', null, null);
    }
    return { ok: true };
  });
  router.add(ROUTES.sessionPaste, async (req) => {
    requireUser(req.caller);
    const type = req.raw.headers['content-type'] ?? '';
    if (type.startsWith('application/json')) {
      const { text, submit, files } = await req.json<{ text?: unknown; submit?: unknown; files?: unknown }>();
      if (typeof text !== 'string') throw new HttpError(400, 'text: string');
      // A sent message wakes a sleeping session; a mere paste needs a running one.
      if (submit === true) {
        const at = new Date().toISOString();
        await sessions.ensureClaude(req.params.id);
        sessions.tell(req.params.id, req.caller.id, text, checkFiles(files));
        ctx.bus.emit({ type: 'session.told', sessionId: req.params.id, text, at });
      } else sessions.pasteText(req.params.id, text);
      return { ok: true };
    }
    if (type.startsWith('text/plain')) {
      sessions.pasteText(req.params.id, (await req.body()).toString('utf8'));
      return { ok: true };
    }
    const name = decodeURIComponent(String(req.raw.headers['x-filename'] ?? ''));
    return { path: await sessions.pasteFile(req.params.id, type, req.raw, name) };
  });
  router.add(ROUTES.pasteSave, async (req) => {
    requireUser(req.caller);
    const type = req.raw.headers['content-type'] ?? '';
    const name = decodeURIComponent(String(req.raw.headers['x-filename'] ?? ''));
    return { path: await sessions.savePaste(type, req.raw, name) };
  });
  const transcripts = new Map<string, string>();
  router.add(ROUTES.sessionMessages, (req) => {
    requireRight(req.caller, 'read');
    if (crew(req)) return services.remote!.forward(req.params.id, 'GET', '/messages');
    const s = sessions.require(req.params.id);
    if (!s.claudeSessionId) return [];
    // The scan for a transcript outside the session's cwd reads whole files: do it once per conversation.
    let file = transcripts.get(s.claudeSessionId);
    if (!file || !existsSync(file)) {
      file = findTranscript(s.claudeSessionId, s.cwd)?.file;
      if (file) transcripts.set(s.claudeSessionId, file);
    }
    try {
      if (file) followTranscript(file, () => ctx.bus.emit({ type: 'session.messages', sessionId: s.id }));
      if (!file) return [];
      const after = req.query.get('after');
      const before = Number(req.query.get('before'));
      const reactions = s.bot ? { reactions: readReactions(ctx.paths.stateDir, s.id) } : {};
      if (before > 0) return chatBefore(file, before, !s.bot);
      // Without `after`: the plain list, where a result without its call says nothing.
      if (after === null)
        return chatSince(file, undefined, !s.bot).messages.filter((m) =>
          m.role === 'tool' ? m.name : m.role !== 'reaction',
        );
      const at = after === '' || isNaN(Number(after)) ? undefined : Number(after);
      return { ...chatSince(file, at, !s.bot), ...reactions };
    } catch {
      return []; // removed since it was found
    }
  });
  const turns = waitingTurns(
    (id) => !!sessions.get(id)?.pendingPermission,
    (id, text) => {
      // Asleep: resumed, and typed once Claude is up.
      void sessions
        .ensureClaude(id)
        .then(() => sessions.tell(id, 'shub:reactions', text))
        .catch((err: unknown) => console.warn('shub: telling a bot about a reaction failed', err));
    },
  );
  ctx.bus.on((e) => {
    if (e.type === 'session.status') turns.flush(e.sessionId);
  });
  router.add(ROUTES.sessionReact, async (req) => {
    requireUser(req.caller);
    const s = sessions.require(req.params.id);
    const { message, emoji, quote, own } = await req.json<Record<string, unknown>>();
    if (!s.bot) throw new HttpError(400, 'reactions are for bot chats');
    if (typeof message !== 'string' || !/^[\w:-]{1,100}$/.test(message)) throw new HttpError(400, 'message: id');
    if (emoji !== null && !(typeof emoji === 'string' && isEmoji(emoji)))
      throw new HttpError(400, 'emoji: one emoji or null');
    setReaction(ctx.paths.stateDir, s.id, message, emoji);
    ctx.bus.emit({ type: 'session.messages', sessionId: s.id });
    const said = typeof quote === 'string' ? quote.slice(0, 300) : '';
    turns.put(s.id, message, emoji && reactionPrompt(emoji, said, own === true));
    return { ok: true };
  });
  router.add(ROUTES.sessionLink, async (req) => {
    const decision = services.permissions.decide(req.caller, { kind: 'session.link', sessionId: req.params.id });
    if (decision.outcome !== 'allow') throw new HttpError(403, decision.reason);
    const link = await req.json<Partial<SessionLink>>();
    if (typeof link.label !== 'string' || typeof link.url !== 'string' || !/^https?:\/\//.test(link.url)) {
      throw new HttpError(400, 'link needs label and an http(s) url');
    }
    return sessions.addLink(req.params.id, { source: req.caller.id, label: link.label.slice(0, 100), url: link.url });
  });
  // Same rule as a link: a session writes its own list, others need the right.
  router.add(ROUTES.sessionTodos, async (req) => {
    const decision = services.permissions.decide(req.caller, { kind: 'session.link', sessionId: req.params.id });
    if (decision.outcome !== 'allow') throw new HttpError(403, decision.reason);
    const { todos } = await req.json<{ todos?: unknown }>();
    if (!Array.isArray(todos) || todos.length > 20 || !todos.every((t) => typeof t === 'string' && t.length <= 500)) {
      throw new HttpError(400, 'todos needs up to 20 texts of up to 500 characters');
    }
    return sessions.setTodos(req.params.id, todos.map((t: string) => t.trim()).filter(Boolean));
  });
  router.add(ROUTES.sessionBoard, async (req) => {
    const decision = services.permissions.decide(req.caller, { kind: 'session.link', sessionId: req.params.id });
    if (decision.outcome !== 'allow') throw new HttpError(403, decision.reason);
    const { board } = await req.json<{ board?: unknown }>();
    if (board === null) return sessions.setBoard(req.params.id, null);
    let parsed;
    try {
      parsed = parseBoard(board);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    return sessions.setBoard(req.params.id, parsed);
  });
  router.add(ROUTES.sessionBudget, async (req, res) => {
    const id = req.params.id;
    if (req.caller.id !== `session:${id}` || req.caller.kind !== 'session') {
      throw new HttpError(403, 'only a session you started asks for its own start budget');
    }
    const session = sessions.get(id);
    if (!session?.projectId) throw new HttpError(404, 'no such project session');
    const { starts } = await req.json<{ starts?: unknown }>();
    if (!Number.isInteger(starts) || (starts as number) < 1 || (starts as number) > GRANT_MAX) {
      throw new HttpError(400, `starts: a whole number from 1 to ${GRANT_MAX}`);
    }
    if (services.permissions.grantOpen(req.caller.id)) {
      throw new HttpError(409, 'this session already has a start budget, or one waits for approval');
    }
    const project = services.config.project(session.projectId);
    // The id leads: a session may rename itself.
    const summary = `Let ${id} "${session.name.slice(0, 60)}" start up to ${starts} sessions in ${project?.name} for ${GRANT_TTL_MS / 3_600_000} hours`;
    const approval = services.permissions.requestApproval({
      requestedBy: req.caller.id,
      action: 'session.start',
      projectId: session.projectId,
      summary,
      detail: `${id} may then start them without asking again, each with any prompt, in the default permission mode.`,
    });
    services.permissions
      .waitForDecision(approval.id)
      .then((ok) => {
        if (!ok) return;
        services.permissions.grantStarts(req.caller.id, session.projectId!, starts as number);
        services.permissions.log({ actor: req.caller.id, action: 'session.budget', detail: summary });
      })
      .catch((err) => console.error('shub: approved start budget failed', err));
    sendJson(res, 202, { approval });
  });
  router.add(ROUTES.image, (req, res) => {
    requireRight(req.caller, 'read');
    const image = viewableImage(req.query.get('path') ?? '', ctx.paths.stateDir);
    if (!image) throw new HttpError(404, 'no image shub may show');
    sendImage(res, image);
  });
  router.add(ROUTES.markdownLink, (req) => {
    requireRight(req.caller, 'read');
    const path = req.query.get('path') ?? '';
    const note = noteFile(path);
    if (!note) throw new HttpError(404, 'no note in the knowledge base');
    return { file: note.file, url: noteUrl(path) };
  });
  router.add(ROUTES.oldSessions, async (req) => {
    requireRight(req.caller, 'read');
    const project = services.config.project(req.params.id);
    const trees = project ? (await listWorktrees(project.path)).map((w) => w.path) : [];
    return sessions.oldSessions(req.params.id, trees);
  });
}

export function create(
  ctx: Context,
  services: Services,
  options: SessionsOptions = {},
): { module: ShubModule; service: SessionsService } {
  const sessions = new SessionsService(ctx, services, options);
  sessions.init();
  return {
    module: {
      name: 'sessions',
      routes: (router) => routes(sessions, services, router, ctx),
      attach: (server) => attachTerminals(server, sessions),
      start: () => sessions.startup(),
      stop: () => sessions.stop(),
    },
    service: sessions,
  };
}
