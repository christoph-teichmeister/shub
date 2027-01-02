// Pure mapping from a Claude Code hook event to a session status change.
//
// Payload facts (Claude Code 2.1.303, checked with a real `claude -p` run plus the CLI's bundled zod schema).
// Every event carries: session_id, transcript_path, cwd, hook_event_name, and mostly permission_mode, prompt_id.
//   UserPromptSubmit: { prompt, source?: 'user'|'sdk'|'system'|... }
//   Stop:             { stop_hook_active, last_assistant_message, background_tasks, ... }  the message is
//                     raw Markdown, so code fences survive (the terminal render drops them).
//   Notification:     { message, title?, notification_type }  types seen in the CLI: permission_prompt,
//                     idle_prompt, elicitation_dialog, auth_success
//   PermissionRequest:{ tool_name, tool_input, permission_suggestions?, mcp_server? }
//   PostToolUse:      { tool_name, tool_input, tool_response }  the tool ran, so any permission question was
//                     answered (in the terminal or by the auto mode classifier).
//                     Its permission_mode also lets a shift+tab switch show during a turn.
//   SessionStart:     { source: 'startup'|'resume'|'clear'|'compact' }  no status meaning, but /clear (and
//                     compact, or a fresh start) can bring a new session_id: see newClaudeSessionId.
//   SubagentStart:    { agent_id, agent_type }   SubagentStop: { agent_id, agent_type, agent_transcript_path, ... }
//                     (2.1.306). Tool events from inside a subagent carry its agent_id; the main thread's do not.
import { homedir } from 'node:os';
import type {
  AskedQuestion,
  BackgroundRun,
  HandedCommand,
  Session,
  SessionStatus,
  SubagentRun,
} from '../../shared/api.ts';
import { RUN_MARKER } from '../sessions/launch.ts';
import { UUID } from '../sessions/old.ts';

export const HOOK_EVENTS = [
  'UserPromptSubmit',
  'Stop',
  'Notification',
  'PermissionRequest',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'SessionStart',
  'SubagentStart',
  'SubagentStop',
  'PostCompact',
] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

/**
 * Every event a session hooks at launch, beyond the ones shub handles today. Claude Code reads its hooks once
 * at startup, so a session only reports an event that a later shub version handles if it hooked it from the
 * start. The event list of Claude Code 2.1.306, minus WorktreeCreate/WorktreeRemove (a hook there replaces
 * git's own worktree handling), MessageDisplay and FileChanged (not lifecycle events).
 */
export const LAUNCH_HOOK_EVENTS: readonly string[] = [
  ...HOOK_EVENTS,
  'PostToolBatch',
  'UserPromptExpansion',
  'SessionEnd',
  'StopFailure',
  'PreCompact',
  'PreModelSwitch',
  'PostModelSwitch',
  'PermissionDenied',
  'Setup',
  'TeammateIdle',
  'TaskCreated',
  'TaskCompleted',
  'Elicitation',
  'ElicitationResult',
  'ConfigChange',
  'InstructionsLoaded',
  'CwdChanged',
  'DirectoryAdded',
];

export interface Transition {
  status: SessionStatus;
  /** undefined = leave as is. */
  pendingPermission?: Session['pendingPermission'];
  /** undefined = leave as is. */
  pendingCommands?: Session['pendingCommands'];
  /** undefined = none. */
  pendingChoices?: string[];
  notify?: { kind: 'yourTurn' } | { kind: 'needsYou'; text: string };
  /** The turn ended but background work still runs; shub falls back to your-turn after this many ms
   *  if nothing follows. */
  background?: number;
  /** Background shells still running at the end of the turn (0 or undefined: none). */
  shells?: number;
}

const SUMMARY_MAX = 200;
const COMMAND_MAX = 8_000;
// The question form shows its texts in full; these only stop a huge payload from reaching the clients.
const QUESTION_MAX = 4000;
const LABEL_MAX = 500;
const DESCRIPTION_MAX = 1000;
const NEEDS_YOU_NOTIFICATIONS = new Set(['permission_prompt', 'idle_prompt', 'elicitation_dialog']);

export function isHookEvent(name: string): name is HookEvent {
  return (HOOK_EVENTS as readonly string[]).includes(name);
}

function cap(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

/** One line for notifications, cards and lists. */
function truncate(text: string): string {
  return cap(text.replace(/\s+/g, ' ').trim(), SUMMARY_MAX);
}

/** The one line the phone shows for a permission question. */
export function summarizeTool(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const fields = input as Record<string, unknown>;
  const question = summarizeQuestions(fields.questions);
  if (question) return question;
  for (const key of ['command', 'file_path', 'url', 'pattern', 'path', 'query', 'description']) {
    if (typeof fields[key] === 'string') return truncate(fields[key]);
  }
  return truncate(JSON.stringify(input));
}

/** What a permission card shows beside the one-line summary: the call's own description and what it acts on. */
function permissionDetail(input: unknown): { description?: string; command?: string } {
  const fields = (input ?? {}) as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? cap(v.trim(), max) : undefined);
  const description = text(fields.description, SUMMARY_MAX);
  const command = text(fields.command ?? fields.file_path ?? fields.url, COMMAND_MAX);
  return { ...(description && { description }), ...(command && { command }) };
}

/** AskUserQuestion: "Question? (A / B)", plus how many more follow. */
function summarizeQuestions(questions: unknown): string {
  if (!Array.isArray(questions) || typeof questions[0]?.question !== 'string') return '';
  const [first, ...rest] = questions as { question: string; options?: { label?: unknown }[] }[];
  const labels = (first.options ?? []).map((o) => o?.label).filter((l) => typeof l === 'string');
  const more = rest.length ? ` +${rest.length} more` : '';
  return truncate(`${first.question}${labels.length ? ` (${labels.join(' / ')})` : ''}${more}`);
}

/** An AskUserQuestion the phone can answer with digit keys: every question has 2-9 options (the form's own "Type
 *  something" is not one of them), at most 4 questions. Otherwise undefined and the terminal does it. */
export function askedQuestions(input: unknown): AskedQuestion[] | undefined {
  const raw = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 4) return undefined;
  const out: AskedQuestion[] = [];
  for (const q of raw) {
    const options = (Array.isArray(q?.options) ? q.options : []).filter(
      (o: { label?: unknown }) => typeof o?.label === 'string',
    ) as { label: string; description?: unknown }[];
    if (typeof q?.question !== 'string' || options.length < 2 || options.length > 9) return undefined;
    const descriptions = options.map((o) =>
      typeof o.description === 'string' ? cap(o.description.trim(), DESCRIPTION_MAX) : '',
    );
    out.push({
      question: cap(q.question.trim(), QUESTION_MAX),
      multiSelect: !!q.multiSelect,
      options: options.map((o) => cap(o.label.trim(), LABEL_MAX)),
      ...(descriptions.some(Boolean) && { descriptions }),
    });
  }
  return out;
}

/** Shell commands that run until stopped (servers, watchers, log tails): Claude does not wait for them. */
export const ENDLESS_COMMANDS = [
  /\b(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|start|serve|preview|watch)\b/,
  /\bvite\b(?!\s+build)/,
  /\b(nodemon|uvicorn|gunicorn|http-server|live-server)\b/,
  /\bmanage\.py\s+runserver\b/,
  /\bpython3?\s+-m\s+http\.server\b/,
  /--watch\b/,
  /\b(tail|journalctl|logs)\b.*\s(-f|--follow)\b/,
  /\bdocker[\s-]compose\s+up\b(?!.*\s(-d|--detach)\b)/,
];
/** Task types that end on their own, unless one hangs or never wakes Claude: they get the long fallback. */
const ENDING_TASKS = new Set(['subagent', 'workflow']);
/** Task types that may end (or never do): they get the fallback timer. Any other type (artifact watches,
 *  teammates, remote agents) only listens for events, so Claude is done with the turn. */
const OPEN_TASKS = new Set(['shell', 'monitor']);
/** How long a finished turn waits on its background work before shub hands the session back anyway. */
export const SHELL_FALLBACK_MS = 90_000;
export const AGENT_FALLBACK_MS = 10 * 60_000;

interface BackgroundTask {
  type?: unknown;
  command?: unknown;
}

/** What a Stop's background tasks mean: nothing to wait for, work that ends, or work that may never end. */
function backgroundWork(tasks: unknown): 'none' | 'ending' | 'open' {
  if (!Array.isArray(tasks)) return 'none';
  const types = (tasks as BackgroundTask[])
    .filter((t) => !(t?.type === 'shell' && ENDLESS_COMMANDS.some((re) => re.test(String(t.command ?? '')))))
    .map((t) => String(t?.type));
  if (types.some((type) => OPEN_TASKS.has(type))) return 'open';
  return types.some((type) => ENDING_TASKS.has(type)) ? 'ending' : 'none';
}

/** How many background shells still run, servers included. */
function runningShells(tasks: unknown): number {
  return Array.isArray(tasks) ? tasks.filter((t) => (t as BackgroundTask)?.type === 'shell').length : 0;
}

/** The last message ends on a question (choices in brackets may follow): Claude waits for the user,
 *  whatever still runs in the background. */
export function endsWithQuestion(message: unknown): boolean {
  if (typeof message !== 'string') return false;
  const last = message.trimEnd().split('\n').pop() ?? '';
  return /\?(\s*\([^)]*\))?[\s*_)\]"'`]*$/.test(last);
}

/** Buttons for a closing either/or question: `Keep it, or add a toggle? (Always on / Toggle)` gives both choices. */
export function choicesOf(message: unknown): string[] {
  if (typeof message !== 'string') return [];
  const last = message.trimEnd().split('\n').pop() ?? '';
  const m = /\?\s*\(([^()]+)\)[\s*_\]"'`]*$/.exec(last);
  // Typed into the prompt later: an Esc in it would end the paste early and the rest would arrive as keys.
  const choices = m ? m[1].split(' / ').map((c) => c.replace(/\p{Cc}/gu, '').trim()) : [];
  return choices.length >= 2 && choices.length <= 4 && choices.every((c) => c && c.length <= 40) ? choices : [];
}

const FENCE = /^```([^\n]*)\n([\s\S]*?)^```[ \t]*$/gm;
const COMMANDS_MAX = 5;

/**
 * Shell commands Claude hands over in its last message: only fenced blocks whose info string carries RUN_MARKER
 * (shub's sessions are told so at launch), so examples and commands Claude ran stay quiet. A leading "$ " goes.
 * `session=<id>` or `cwd=<folder>` in the info string names where it belongs (```bash shub-run session=p1-2).
 */
export function handedOverCommands(message: unknown, home = homedir()): HandedCommand[] {
  if (typeof message !== 'string') return [];
  return [...message.matchAll(FENCE)]
    .flatMap((m) => {
      const words = m[1].trim().split(/\s+/);
      const command = m[2].replace(/^\$ /gm, '').trim();
      if (!words.includes(RUN_MARKER) || !command) return [];
      const handed: HandedCommand = { command };
      for (const [, key, value] of words.map((w) => /^(session|cwd)=(.+)$/.exec(w)).filter((w) => w !== null)) {
        if (key === 'session') handed.session = value;
        else handed.cwd = value.replace(/^~(?=\/|$)/, home).replace(/(.)\/+$/, '$1');
      }
      return [handed];
    })
    .slice(0, COMMANDS_MAX);
}

const NEW_ID_SOURCES = new Set(['clear', 'compact', 'startup', 'fork']);

/** The Claude session id to remember after a SessionStart, or null when it stays the same. */
export function newClaudeSessionId(current: string | null, payload: Record<string, unknown>): string | null {
  const id = payload.session_id;
  if (!NEW_ID_SOURCES.has(String(payload.source)) || typeof id !== 'string' || !UUID.test(id)) return null;
  return id === current ? null : id;
}

/** `waiting`: the session has a `waitingFor`, so a finished turn parks it again instead of "your-turn". */
export function transition(
  current: SessionStatus,
  event: HookEvent,
  payload: Record<string, unknown>,
  waiting = false,
): Transition | null {
  switch (event) {
    case 'UserPromptSubmit':
      return { status: 'working', pendingPermission: null, pendingCommands: null };
    case 'Stop': {
      // A background shell or agent still runs and wakes Claude when it ends: the turn is not over.
      // Servers and watchers never end, so they do not count; other shells get the fallback timer.
      // A closing question hands the turn over anyway: Claude waits for the answer, not for the shell.
      const work = endsWithQuestion(payload.last_assistant_message) ? 'none' : backgroundWork(payload.background_tasks);
      if (work === 'ending') return { status: 'working', pendingPermission: null, background: AGENT_FALLBACK_MS };
      if (work === 'open') return { status: 'working', pendingPermission: null, background: SHELL_FALLBACK_MS };
      const shells = runningShells(payload.background_tasks);
      const commands = handedOverCommands(payload.last_assistant_message);
      if (commands.length) {
        // Commands win over a wait: they need the user now.
        const more = commands.length > 1 ? ` (+${commands.length - 1} more)` : '';
        return {
          status: 'needs-you',
          pendingPermission: null,
          pendingCommands: commands,
          shells,
          notify: { kind: 'needsYou', text: `Run: ${truncate(commands[0].command)}${more}` },
        };
      }
      if (waiting) return { status: 'waiting', pendingPermission: null, pendingCommands: null, shells };
      return {
        status: 'your-turn',
        pendingPermission: null,
        pendingCommands: null,
        pendingChoices: choicesOf(payload.last_assistant_message),
        shells,
        notify: { kind: 'yourTurn' },
      };
    }
    case 'PermissionRequest': {
      const tool = String(payload.tool_name ?? 'tool');
      const summary = summarizeTool(payload.tool_input);
      const questions = tool === 'AskUserQuestion' ? askedQuestions(payload.tool_input) : undefined;
      return {
        status: 'needs-you',
        pendingPermission: questions
          ? { tool, summary, questions }
          : { tool, summary, ...permissionDetail(payload.tool_input) },
        notify: {
          kind: 'needsYou',
          text: tool === 'AskUserQuestion' && summary ? summary : summary ? `${tool}: ${summary}` : tool,
        },
      };
    }
    case 'Notification': {
      const type = String(payload.notification_type ?? '');
      const message = String(payload.message ?? '');
      const needsYou = NEEDS_YOU_NOTIFICATIONS.has(type) || /permission|waiting for your input/i.test(message);
      // Claude's idle reminder means nothing before the first prompt, while the session waits on purpose,
      // nor while it is still working (it fires after a Stop that left background tasks running).
      // After a finished turn it is no news either: "your-turn" already says the ball is with the user, and
      // "needs-you" is for real blockers (permission, question, commands), not for a result to read.
      const idleIgnored = current === 'new' || current === 'working' || current === 'your-turn' || waiting;
      if (!needsYou || (type === 'idle_prompt' && idleIgnored)) return null;
      // PermissionRequest usually fired just before for the same prompt; do not notify twice.
      if (current === 'needs-you') return { status: 'needs-you' };
      return { status: 'needs-you', notify: { kind: 'needsYou', text: message || 'Claude needs you' } };
    }
    case 'PostToolUse':
      // A subagent's tool ran: that says nothing about the main thread's permission question.
      return current === 'needs-you' && !payload.agent_id
        ? { status: 'working', pendingPermission: null, pendingCommands: null }
        : null;
    case 'PreToolUse':
    case 'PostToolUseFailure':
    case 'SessionStart':
    case 'SubagentStart':
    case 'SubagentStop':
    case 'PostCompact':
      return null;
  }
}

const ACTIVITY_MAX = 80;

const TOOL_PHRASES: Record<string, string> = {
  Bash: 'Running a command',
  Read: 'Reading',
  Edit: 'Editing',
  MultiEdit: 'Editing',
  NotebookEdit: 'Editing',
  Write: 'Writing',
  Grep: 'Searching the files',
  Glob: 'Searching the files',
  WebSearch: 'Searching the web',
  WebFetch: 'Reading a web page',
  Agent: 'Waiting for a helper',
  Task: 'Waiting for a helper',
  Skill: 'Using a skill',
};

/** A tool call in plain words for the chat: Claude's own description of it, else what it does. No raw input. */
export function describeTool(name: unknown, input: unknown): string {
  const tool = String(name ?? '');
  const fields = (input ?? {}) as Record<string, unknown>;
  const described = typeof fields.description === 'string' ? fields.description.trim() : '';
  const file = String(fields.file_path ?? fields.notebook_path ?? '')
    .split('/')
    .pop();
  const phrase = TOOL_PHRASES[tool] ?? (tool.startsWith('mcp__') ? `Using ${tool.split('__')[1]}` : `Using ${tool}`);
  const text = described ? (tool === 'Agent' || tool === 'Task' ? `${phrase}: ${described}` : described) : phrase;
  return cap(file && !described ? `${text} ${file}` : text, ACTIVITY_MAX);
}

const TASK_NAMES = { shell: 'Shell command', monitor: 'Monitor', workflow: 'Workflow' } as const;

function backgroundRun(id: unknown, type: unknown, description: unknown): BackgroundRun[] {
  if (typeof id !== 'string' || !Object.hasOwn(TASK_NAMES, String(type))) return [];
  const kind = type as BackgroundRun['type'];
  const text = typeof description === 'string' && description.trim() ? truncate(description) : TASK_NAMES[kind];
  return [{ id, type: kind, text }];
}

export interface Live {
  activity?: string;
  tasks: BackgroundRun[];
}

/** The main thread's running call and the background work after a hook event, or null when nothing changes.
 *  ponytail: one activity slot, so of parallel calls the last one started shows and the first to end clears it. */
export function nextLive(live: Live, event: HookEvent, payload: Record<string, unknown>): Live | null {
  const { activity, tasks } = live;
  const idle = activity ? { tasks } : null;
  switch (event) {
    case 'PreToolUse':
      return payload.agent_id ? null : { tasks, activity: describeTool(payload.tool_name, payload.tool_input) };
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      // A shell started in the background (by any thread) shows at once, not only after the turn.
      const id = (payload.tool_response as { backgroundTaskId?: unknown } | undefined)?.backgroundTaskId;
      const description = (payload.tool_input as { description?: unknown } | undefined)?.description;
      const started = backgroundRun(id, 'shell', description).filter((t) => !tasks.some((o) => o.id === t.id));
      if (payload.agent_id) return started.length ? { activity, tasks: [...tasks, ...started] } : null;
      return started.length ? { tasks: [...tasks, ...started] } : idle;
    }
    case 'UserPromptSubmit': {
      const done = /^<task-notification>[\s\S]*?<task-id>([^<]+)<\/task-id>/.exec(String(payload.prompt ?? ''))?.[1];
      const left = tasks.filter((t) => t.id !== done);
      return activity || left.length !== tasks.length ? { tasks: left } : null;
    }
    // The full list of what still runs.
    case 'Stop': {
      const all = Array.isArray(payload.background_tasks) ? payload.background_tasks : [];
      const left = all.flatMap((t) => backgroundRun(t?.id, t?.type, t?.description));
      return left.length || tasks.length ? { tasks: left } : idle;
    }
    case 'SessionStart':
      // /clear and compact keep the process, so its background work too.
      return ['clear', 'compact'].includes(String(payload.source)) || !tasks.length ? idle : { tasks: [] };
    default:
      return null;
  }
}

/** The subagents still running after a hook event, or null when the list stays as it is. */
export function nextAgents(
  agents: SubagentRun[],
  event: HookEvent,
  payload: Record<string, unknown>,
): SubagentRun[] | null {
  const id = typeof payload.agent_id === 'string' ? payload.agent_id : '';
  switch (event) {
    case 'SubagentStart':
      if (!id || agents.some((a) => a.id === id)) return null;
      return [...agents, { id, type: String(payload.agent_type || 'agent') }];
    case 'SubagentStop':
      return agents.some((a) => a.id === id) ? agents.filter((a) => a.id !== id) : null;
    case 'PostToolUse': {
      const agent = agents.find((a) => a.id === id);
      if (!agent) return null;
      const activity = describeTool(payload.tool_name, payload.tool_input);
      return agents.map((a) => (a === agent ? { ...a, activity } : a));
    }
    // A new conversation, or a turn that ended with no agent left in the background: a missed SubagentStop
    // must not leave a row behind.
    case 'SessionStart':
      return agents.length ? [] : null;
    case 'Stop':
      return agents.length && backgroundWork(payload.background_tasks) === 'none' ? [] : null;
    default:
      return null;
  }
}
