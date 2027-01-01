// Claude Code hooks: the per-session settings file and the route the hook script reports to.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { ROUTES, type Usage, type UsageLimit } from '../../shared/api.ts';
import { isSilent } from '../../shared/chat.ts';
import { HttpError } from '../api/router.ts';
import type { Context } from '../context.ts';
import type { ShubModule } from '../module.ts';
import type { Services } from '../services.ts';
import { guard, type GuardInput } from '../projects/main-checkout.ts';
import { childCandidates, recordChildren } from '../projects/children.ts';
import { listWorktrees } from '../projects/worktrees.ts';
import { contextFill } from '../sessions/context.ts';
import { isPermissionMode, shellQuote } from '../sessions/launch.ts';
import { claudeDir } from '../sessions/old.ts';
import { isBoss } from '../sessions/report.ts';
import { unwrapPaste } from '../sessions/chat.ts';
import {
  AGENT_FALLBACK_MS,
  LAUNCH_HOOK_EVENTS,
  isHookEvent,
  newClaudeSessionId,
  nextAgents,
  nextLive,
  transition,
} from './transition.ts';

/** Events after which the transcript has a new usage line or compact boundary. */
const CONTEXT_EVENTS = new Set<string>(['Stop', 'PostToolUse', 'SessionStart', 'PostCompact']);
const CONTEXT_DELAY_MS = 1000;
/** Events after which the transcript has new lines the phone chat view shows. */
const CHAT_EVENTS = new Set<string>([...CONTEXT_EVENTS, 'UserPromptSubmit']);

/** The fill of a transcript under Claude's own folder; a session cannot point shub at other files. */
function readContext(path: unknown, knownWindow?: number) {
  if (typeof path !== 'string' || !path.endsWith('.jsonl')) return null;
  const file = resolve(path);
  if (!file.startsWith(join(claudeDir(), 'projects') + '/')) return null;
  try {
    return contextFill(file, knownWindow);
  } catch {
    return null; // not written yet, or gone
  }
}

/**
 * An installed app lives in <home>/versions/<version>/ next to <home>/current. Hooks go through current, so a
 * session started before an update keeps working after the update removes its old version.
 */
export function stableAppDir(appDir: string): string {
  const dir = resolve(appDir);
  const current = join(dir, '..', '..', 'current');
  return basename(dirname(dir)) === 'versions' && existsSync(current) ? current : dir;
}

/** The user's own statusLine, from the settings Claude Code would load for `cwd` (the most specific wins). */
export function userStatusLine(cwd: string, home = homedir()): Record<string, unknown> | undefined {
  const dir = process.env.CLAUDE_CONFIG_DIR ?? join(home, '.claude');
  const files = [
    join(cwd, '.claude', 'settings.local.json'),
    join(cwd, '.claude', 'settings.json'),
    join(dir, 'settings.json'),
  ];
  for (const file of files) {
    try {
      const line = JSON.parse(readFileSync(file, 'utf8')).statusLine;
      if (line && typeof line === 'object') return line;
    } catch {
      // missing or broken: Claude Code skips it too
    }
  }
  return undefined;
}

/**
 * Content of `--settings <file>`: shub's hooks, so the user's own settings stay untouched, plus deny rules
 * that keep Claude's file tools out of stateDir (access token, client tokens, VAPID key). An Edit rule covers
 * Write too; a separate Write rule never matches and Claude Code warns about it at startup.
 */
export function hookSettings(
  appDir: string,
  stateDir: string,
  statusLine?: Record<string, unknown>,
  /** A bot's chat shows the reply while Claude writes it. Only there: the terminal waits for this hook on each batch. */
  stream = false,
): { permissions: { deny: string[] }; [key: string]: any } {
  appDir = stableAppDir(appDir);
  const script = shellQuote(join(appDir, 'server', 'hooks', 'report.sh'));
  const hooks: Record<string, object[]> = Object.fromEntries(
    [...LAUNCH_HOOK_EVENTS, ...(stream ? ['MessageDisplay'] : [])].map((event) => [
      event,
      [{ hooks: [{ type: 'command', command: `sh ${script} ${event}`, timeout: 5 }] }],
    ]),
  );
  // Asks shub on every call, so a main checkout protected after the session started is covered too.
  const guard = shellQuote(join(appDir, 'server', 'hooks', 'guard.sh'));
  hooks.PreToolUse = [
    ...(hooks.PreToolUse as object[]),
    {
      matcher: 'Bash|Edit|Write|MultiEdit|NotebookEdit',
      hooks: [{ type: 'command', command: `sh ${guard}`, timeout: 5 }],
    },
  ];
  // "//" marks an absolute path in Claude's permission rules. Reading stays allowed for the rest of
  // stateDir, because pasted images live in <stateDir>/pastes and Claude reads them from there.
  const dir = `/${stateDir.replace(/\/+$/, '')}`;
  const deny = [...['token', 'shub.db*', 'vapid.json'].map((file) => `Read(${dir}/${file})`), `Edit(${dir}/**)`];
  // The status line is the only place Claude Code tells the real context window; it wraps the user's own one.
  const own = typeof statusLine?.command === 'string' ? ` ${shellQuote(statusLine.command)}` : '';
  const line = `sh ${shellQuote(join(appDir, 'server', 'hooks', 'statusline.sh'))}${own}`;
  return {
    hooks,
    permissions: { deny },
    statusLine: { ...statusLine, type: 'command', command: line },
  };
}

function limit(raw: unknown): UsageLimit | undefined {
  const { used_percentage: used, resets_at: resetsAt } = (raw ?? {}) as Record<string, unknown>;
  if (typeof used !== 'number') return undefined;
  return { used, ...(typeof resetsAt === 'number' && { resetsAt }) };
}

export function create(ctx: Context, services: Services): { module: ShubModule } {
  // The limits belong to the account, not a session: keep the newest report of any session.
  let usage: Usage = {};
  const nudges = new Map<string, ReturnType<typeof setTimeout>>();
  return {
    module: {
      name: 'hooks',
      routes(router) {
        router.add(ROUTES.usage, () => usage);
        router.add(ROUTES.guard, async (req) => {
          const sessionId = /^session:(.+)$/.exec(req.caller.id)?.[1];
          const session = sessionId ? services.sessions.get(sessionId) : undefined;
          if (!session) throw new HttpError(403, 'the guard only answers shub sessions');
          const project = session.projectId ? services.config.project(session.projectId) : undefined;
          if (!project?.mainCheckout || project.mainCheckout.protect === false) return {};
          const input = await req.json<GuardInput>();
          const trees = (await listWorktrees(project.path)).map((w) => w.path);
          const reason = guard(project.path, trees, project.mainCheckout.branch, input);
          if (!reason) return {};
          return {
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              permissionDecisionReason: reason,
            },
          };
        });
        router.add(ROUTES.hook, async (req) => {
          const sessionId = /^session:(.+)$/.exec(req.caller.id)?.[1];
          const session = sessionId ? services.sessions.get(sessionId) : undefined;
          if (!session) throw new HttpError(403, 'hooks only come from shub sessions');
          if (req.params.event === 'StatusLine') {
            const input = await req.json<{
              context_window?: { context_window_size?: unknown };
              rate_limits?: { five_hour?: unknown; seven_day?: unknown };
            }>();
            const window = input.context_window?.context_window_size;
            const fiveHour = limit(input.rate_limits?.five_hour);
            const sevenDay = limit(input.rate_limits?.seven_day);
            if (
              (fiveHour || sevenDay) &&
              JSON.stringify([fiveHour, sevenDay]) !== JSON.stringify([usage.fiveHour, usage.sevenDay])
            ) {
              usage = { fiveHour, sevenDay };
              ctx.bus.emit({ type: 'usage.updated', usage });
            }
            if (session.context && typeof window === 'number' && window > 0)
              services.sessions.setContext(session.id, { ...session.context, window });
            return { ok: true };
          }
          if (req.params.event === 'MessageDisplay') {
            const {
              message_id: messageId,
              index,
              final,
              delta,
            } = await req.json<{ message_id?: unknown; index?: unknown; final?: unknown; delta?: unknown }>();
            // The final batch may be empty and still has to arrive: it is what ends the message.
            if (session.bot && typeof messageId === 'string' && typeof index === 'number' && typeof delta === 'string')
              ctx.bus.emit({
                type: 'session.stream',
                sessionId: session.id,
                messageId,
                index,
                final: final === true,
                delta,
              });
            return { ok: true };
          }
          if (!isHookEvent(req.params.event)) {
            if (LAUNCH_HOOK_EVENTS.includes(req.params.event)) {
              if (req.params.event === 'PermissionDenied')
                services.stats.hook(session, req.params.event, await req.json<Record<string, unknown>>());
              // Claude quit inside a bot: what is left is a shell the chat would type into, so the bot goes to sleep.
              if (req.params.event === 'SessionEnd' && session.bot) {
                const { reason } = await req.json<{ reason?: string }>();
                const now = services.sessions.get(session.id)?.status;
                if (!['clear', 'resume'].includes(reason!) && now && !['paused', 'exited'].includes(now))
                  services.sessions.pause(session.id, 'shub:bot-exit', false);
              }
              return { ok: true };
            }
            throw new HttpError(404, 'unknown hook event');
          }
          const payload = await req.json<Record<string, unknown>>();
          if (isPermissionMode(payload.permission_mode)) {
            services.sessions.setPermissionMode(session.id, payload.permission_mode);
          }
          services.stats.hook(session, req.params.event, payload);
          // Another hook may have changed the session while the body was read: use its current agents.
          const agents = nextAgents(
            services.sessions.get(session.id)?.agents ?? session.agents ?? [],
            req.params.event,
            payload,
          );
          if (agents) services.sessions.setAgents(session.id, agents);
          const now = services.sessions.get(session.id);
          const live = nextLive({ activity: now?.activity, tasks: now?.tasks ?? [] }, req.params.event, payload);
          if (live) services.sessions.setLive(session.id, live);
          // A subagent's events prove it still works: the fallback only fires after 10 minutes of silence.
          if (payload.agent_id) services.sessions.keepBackground(session.id, AGENT_FALLBACK_MS);
          // New input ends "done". A background task finishing is not input: the report still stands.
          if (req.params.event === 'UserPromptSubmit' && !String(payload.prompt).startsWith('<task-notification>')) {
            services.sessions.setReported(session.id, false);
          }
          if (req.params.event === 'PostToolUse' && payload.tool_name === 'SendMessage' && !payload.agent_id) {
            const boss = !session.parentId && /^session:(.+)$/.exec(session.startedBy)?.[1];
            const sent = (payload.tool_response as { success?: unknown } | undefined)?.success !== false;
            const to = (payload.tool_input as { to?: unknown } | undefined)?.to;
            if (boss && sent && isBoss(to, boss)) services.sessions.setReported(session.id, true);
          }
          if (CONTEXT_EVENTS.has(req.params.event) && !payload.agent_id) {
            // Stop fires before Claude writes its last reply to the transcript: read a moment later.
            // ponytail: fixed delay; a reply flushed later than this shows on the next event.
            setTimeout(() => {
              const known = services.sessions.get(session.id)?.context?.window;
              const context = readContext(payload.transcript_path, known);
              // /clear starts an empty transcript: no reply yet, so no fill.
              if (context || payload.source === 'clear') services.sessions.setContext(session.id, context);
            }, CONTEXT_DELAY_MS);
          }
          if (CHAT_EVENTS.has(req.params.event) && !payload.agent_id) {
            // A nudge, not the lines: the view refetches. Same fixed delay, the transcript is written a moment later.
            // One pending nudge per session: events inside the delay share it.
            if (!nudges.has(session.id)) {
              nudges.set(
                session.id,
                setTimeout(() => {
                  nudges.delete(session.id);
                  ctx.bus.emit({ type: 'session.messages', sessionId: session.id });
                }, CONTEXT_DELAY_MS),
              );
            }
          }
          if (req.params.event === 'SessionStart') {
            const claudeSessionId = newClaudeSessionId(session.claudeSessionId, payload);
            if (claudeSessionId) services.sessions.setClaudeSessionId(session.id, claudeSessionId);
            services.sessions.started(session.id);
            return { ok: true };
          }
          if (req.params.event === 'PostToolUse' && childCandidates(payload).length) {
            // Off the hook's path: git may take longer than the hook script waits.
            void recordChildren(services.state, session.id, services.config.get().projects, payload)
              .then((added) => added.length && ctx.bus.emit({ type: 'worktrees.changed' }))
              .catch((err: unknown) => console.warn('shub: recording a worktree failed', err));
          }
          // A session started without a prompt is "Session N" until its first prompt names it.
          const typed = typeof payload.prompt === 'string' ? unwrapPaste(payload.prompt).trim() : '';
          // A reaction quotes a message, a bot's message and a task notification are not the user's: neither a name nor
          // a link of this session.
          const prompt = /^<(shub-reaction>|shub-bot |task-notification>)/.test(typed) ? '' : typed;
          const fromUser = payload.source === undefined || payload.source === 'user';
          if (req.params.event === 'UserPromptSubmit' && fromUser && prompt && /^Session \d+$/.test(session.name)) {
            services.sessions.nameFromPrompt(session.id, prompt);
          }
          if (req.params.event === 'UserPromptSubmit' && fromUser && prompt) {
            // A link in the prompt names the session but does not pop the Chrome pane open: click the link instead.
            services.sessions.nameFromMr(session.id, prompt);
          }
          // A prompt queued mid-turn (a bot's message, a finished task) is submitted while a question or permission
          // dialog still waits: it answers nothing, so the card stays.
          if (
            req.params.event === 'UserPromptSubmit' &&
            services.sessions.get(session.id)?.pendingPermission &&
            services.sessions.dialogOpen(session.id)
          )
            return { ok: true };
          const change = transition(session.status, req.params.event, payload, !!session.waitingFor);
          if (!change) return { ok: true };
          const silent = req.params.event === 'Stop' && isSilent(String(payload.last_assistant_message ?? ''));
          if (silent) ctx.bus.emit({ type: 'session.silent', sessionId: session.id });
          services.sessions.setStatus(
            session.id,
            change.status,
            change.pendingPermission,
            change.pendingCommands,
            change.background,
            change.shells,
            change.pendingChoices,
          );
          if (req.params.event === 'Stop' && change.background) {
            const tasks = Array.isArray(payload.background_tasks) ? payload.background_tasks : [];
            services.sessions.noteTurn(session.id, {
              message: String(payload.last_assistant_message ?? ''),
              tasks: tasks
                .slice(0, 8)
                .map((t: { type?: unknown; command?: unknown; description?: unknown }) =>
                  `${String(t?.type)}: ${String(t?.command ?? t?.description ?? '')}`.slice(0, 150),
                ),
            });
          }
          const updated = services.sessions.get(session.id) ?? session;
          // A listener may have closed it on this very status (a bot's replaced session): nothing to point to.
          const gone = services.sessions.get(session.id)?.status === 'exited';
          if (!gone && !silent && change.notify?.kind === 'yourTurn') services.notify.yourTurn(updated);
          if (!gone && change.notify?.kind === 'needsYou') services.notify.needsYou(updated, change.notify.text);
          return { ok: true };
        });
      },
    },
  };
}
