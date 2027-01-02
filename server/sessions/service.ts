// Session records in sqlite plus their tmux sessions. One tmux session `shub-<id>` per shub session.
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import type {
  ClientKind,
  ContextFill,
  OldSession,
  PermissionMode,
  Board,
  Session,
  SessionLink,
  SessionStatus,
  StartSessionRequest,
  SubagentRun,
  PermissionDialog,
} from '../../shared/api.ts';
import { COMPACT_AT, ORCHESTRATOR_COMPACT_AT } from '../../shared/api.ts';
import { commandTarget } from '../../shared/commands.ts';
import { HttpError } from '../api/router.ts';
import type { Context } from '../context.ts';
import { hookSettings, userStatusLine } from '../hooks/index.ts';
import type { Live } from '../hooks/transition.ts';
import type { Services, Sessions } from '../services.ts';
import { defaultMrLookup, type MrLookup } from './mr.ts';
import { AutoNamer } from './naming.ts';
import { checkKeys, checkText, NAMED_KEYS, pastedPath, prunePastes, savePaste } from './paste.ts';
import { MIGRATIONS, toSession, type Row } from './rows.ts';
import { defaultTitler, type Titler } from './title.ts';
import { newWaitCheck, WaitChecks } from './wait.ts';
import { answerQuestions, checkAnswers, dialogOnScreen } from './answer.ts';
import { emptyInput, hasInputBox, livePaneShells } from './liveness.ts';
import { parseDialog } from './dialog.ts';
import { defaultTurnChecker, type TurnChecker, type TurnNote } from './turncheck.ts';
import { defaultWaitChecker, type WaitChecker } from './waitcheck.ts';
import {
  autoName,
  buttonPrompt,
  defaultLauncher,
  requireClaude,
  permissionModeFor,
  LEFT_OPTION,
  shellQuote,
  shellRc,
  slugify,
  withToken,
  type Launcher,
  RUN_HINT,
  bossHint,
} from './launch.ts';
import {
  botPrompt,
  botsDir,
  listBots,
  noteFile,
  otherMachine,
  readBot,
  withBotAccess,
  writeNote,
  type BotFolder,
} from '../bots/files.ts';
import { reportsDir } from '../bots/heartbeat.ts';
import { readJobsState } from '../bots/jobs.ts';
import { chatSince } from './chat.ts';
import { claudeDir, encodeCwd, findTranscript, listOldSessions, summarizeTranscript, UUID } from './old.ts';
import { Tmux } from './tmux.ts';
import { claimSession, remoteSessions, resumeGuard } from '../group/transcripts.ts';

export { FILE_PASTE_MAX, NAMED_KEYS, prunePastes } from './paste.ts';

const COMPACT_PAUSE_CAP_MS = 5 * 60_000;

const GLOBAL_ID = 'global';
const LIVE: SessionStatus[] = ['new', 'working', 'needs-you', 'your-turn', 'waiting'];
const RECONCILE_MS = 3000;
/** How long after a Stop from the chat the pane is read. */
const STOP_CHECK_MS = 1500;
const TAIL_BYTES = 64 * 1024;

/** The last user or assistant line of a transcript, from its end only.
 *  ponytail: a last message over 64 KB is not found; an interrupt note is tiny. */
function lastMessage(file: string): string | undefined {
  const fd = openSync(file, 'r');
  try {
    const { size } = fstatSync(fd);
    const tail = Buffer.alloc(Math.min(size, TAIL_BYTES));
    readSync(fd, tail, 0, tail.length, size - tail.length);
    return tail
      .toString('utf8')
      .split('\n')
      .findLast((line) => /"type":"(user|assistant)"/.test(line) && line.startsWith('{') && line.endsWith('}'));
  } finally {
    closeSync(fd);
  }
}
/** After the last background task ended: how long Claude gets to wake itself before the session is handed back. */
const DEAD_GRACE_MS = 15_000;
/** Gap between sessions a restore brings back: all Claudes at once freeze the machine and the window. */
const RESTORE_GAP_MS = 4000;
const DIALOG_DRAW_MS = 5000;
/** After SessionStart, until Claude's input box takes keys. */
const STARTED_GAP_MS = 1500;
/** An outdated bot session is restarted only after this long without a status change. */
const REFRESH_QUIET_MS = 30_000;
/** A full bot is compacted only after this long without a status change or typing: the chat may go on. */
const BOT_COMPACT_QUIET_MS = 2 * 60_000;
/** How much of a sleeping bot's last chat its next one reads, in characters. */
const WAKE_TAIL = 6_000;
/** From here on (or 70 % of a smaller window) a bot is compacted, before Claude Code does it mid-turn. */
const BOT_COMPACT_AT = 150_000;

/** Started by a session of this host or by a paired one (server/remote). */
const isCrew = (startedBy: string): boolean => /^(session|remote):/.test(startedBy);

export const tmuxName = (id: string): string => `shub-${id}`;
const BOOT_CAP_MS = 8_000;
const AFTER_START_TTL_MS = 120_000;
const now = (): string => new Date().toISOString();

export interface SessionsOptions {
  launcher?: Launcher;
  /** Rejects with a 503 when Claude Code is missing; tests pass a no-op. */
  checkClaude?: () => Promise<void>;
  titler?: Titler;
  mrLookup?: MrLookup;
  waitChecker?: WaitChecker;
  turnChecker?: TurnChecker;
  /** Background shells still running for a session; tests pass a stub. */
  liveShells?: (id: string) => number;
  /** Nothing typed and unsent in Claude's input box; tests pass a stub. */
  inputEmpty?: (id: string) => boolean;
  restoreGapMs?: number;
  startedGapMs?: number;
}

/** shub's bin dir first, then PATH, with ~/.local/bin appended when missing: a bare systemd PATH hides `claude` there. */
export function sessionPath(binDir: string, path = '/usr/bin:/bin'): string {
  const local = join(homedir(), '.local', 'bin');
  const parts = path.split(':');
  return [binDir, ...parts, ...(parts.includes(local) ? [] : [local])].join(':');
}

export class SessionsService implements Sessions {
  #ctx: Context;
  #services: Services;
  #launcher: Launcher;
  #checkClaude: () => Promise<void>;
  #naming: AutoNamer;
  #waits: WaitChecks;
  #tmux!: Tmux;
  #binDir: string;
  #shellRc: string;
  #restorable = new Set<string>();
  /** Resumed Claudes whose SessionStart hook has not fired yet. */
  #booting = new Set<string>();
  /** Booting ended on the cap, not on SessionStart: Claude did not report back (yet). */
  #bootSlow = new Set<string>();
  #timer: NodeJS.Timeout | undefined;
  #restoreGapMs: number;
  #forking = new Set<string>();
  #startedGapMs: number;
  /** Commands to type once their resumed session's Claude is up (SessionStart). */
  #afterStart = new Map<string, { type: () => void }>();
  /** Sessions being compacted before they park -> whether they pause once the fill drops. */
  #compacting = new Map<string, boolean>();
  /** Sessions whose question dialog is being answered from the chat right now. */
  #answering = new Set<string>();
  #compactCaps = new Map<string, NodeJS.Timeout>();
  /** Bots compacted and not seen below their line since: a compact that did not help is not repeated. */
  #botCompacted = new Set<string>();
  /** When someone last typed into a session's chat box. */
  #typed = new Map<string, number>();
  #turnChecker: TurnChecker;
  #liveShells: (id: string) => number;
  #inputEmpty: (id: string) => boolean;
  /** Bot sessions being restarted for a newer prompt: input sent now would be lost. */
  #refreshing = new Set<string>();
  /** Transcript file by Claude session id, once found. */
  #transcripts = new Map<string, string>();
  /** Per session: since when a due background fallback sees nothing running. */
  #dead = new Map<string, number>();

  constructor(ctx: Context, services: Services, options: SessionsOptions = {}) {
    this.#ctx = ctx;
    this.#services = services;
    this.#launcher = options.launcher ?? defaultLauncher;
    this.#checkClaude = options.checkClaude ?? requireClaude;
    this.#naming = new AutoNamer(this, options.titler ?? defaultTitler, options.mrLookup ?? defaultMrLookup);
    this.#waits = new WaitChecks(
      {
        get: (id) => this.get(id),
        endWait: (id) => this.wait(id, null, 'shub:wait-check'),
        saveCheck: (id, check) =>
          this.#db.prepare('UPDATE sessions SET wait_check = ? WHERE id = ?').run(JSON.stringify(check), id),
        emitUpdated: (id) => this.#emitUpdated(id),
        typeInto: (id, type) => this.#typeInto(id, 'shub:wait-check', type),
        pasteText: (id, text) => this.pasteText(id, text),
        sendKeys: (id, keys) => this.sendKeys(id, keys),
        resendIfDropped: (id) => this.#resendIfDropped(id),
        notify: () => this.#services.notify,
      },
      options.waitChecker ?? defaultWaitChecker,
    );
    this.#turnChecker = options.turnChecker ?? defaultTurnChecker;
    this.#liveShells =
      options.liveShells ??
      ((id) =>
        livePaneShells(() => Number(this.#tmux.run(['list-panes', '-t', `=${tmuxName(id)}:`, '-F', '#{pane_pid}']))));
    this.#inputEmpty =
      options.inputEmpty ??
      ((id) => emptyInput(this.#tmux.run(['capture-pane', '-p', '-e', '-t', `=${tmuxName(id)}:`])));
    this.#restoreGapMs = options.restoreGapMs ?? RESTORE_GAP_MS;
    this.#startedGapMs = options.startedGapMs ?? STARTED_GAP_MS;
    this.#binDir = join(ctx.paths.stateDir, 'bin');
    this.#shellRc = join(ctx.paths.stateDir, 'shell.bashrc');
  }

  get tmux(): Tmux {
    return this.#tmux;
  }

  init(): void {
    // shub started from a bot's shell must not hand that on to every session (the tmux server inherits it).
    delete process.env.SHUB_BOT;
    this.#services.state.migrate('sessions', MIGRATIONS);
    mkdirSync(this.#binDir, { recursive: true, mode: 0o700 });
    const wrapper = join(this.#binDir, 'shub');
    const cli = join(this.#ctx.paths.appDir, 'cli', 'shub.ts');
    writeFileSync(wrapper, `#!/bin/sh\nexec node ${shellQuote(cli)} "$@"\n`, { mode: 0o755 });
    chmodSync(wrapper, 0o755);
    writeFileSync(this.#shellRc, shellRc(shellQuote(wrapper)));
    this.#tmux = new Tmux(this.#ctx.tmuxSocket, join(this.#ctx.paths.stateDir, 'tmux.conf'));
  }

  get #db() {
    return this.#services.state.db;
  }

  #row(id: string): Row | undefined {
    return this.#db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Row | undefined;
  }

  #rows(): Row[] {
    return this.#db
      .prepare(`SELECT * FROM sessions WHERE status != 'exited' ORDER BY created_at`)
      .all() as unknown as Row[];
  }

  /** Sends the row again; for what another module changed about it (movedTo follows the group). */
  refresh(id: string): void {
    this.#emitUpdated(id);
  }

  #emitUpdated(id: string): Session {
    const session = this.get(id)!;
    this.#ctx.bus.emit({ type: 'session.updated', session });
    return session;
  }

  /** Claude conversation id -> the host that has it now, for those another host of the group owns. */
  #elsewhere(): Map<string, string> {
    return new Map(remoteSessions(this.#services.group).map((r) => [r.claudeSessionId, r.host]));
  }

  /** Set on a stopped row only: a live process here is the owner until the claim has paused it. */
  #movedTo(r: Row, elsewhere: Map<string, string>): string | undefined {
    return r.status === 'paused' && r.claude_session_id ? elsewhere.get(r.claude_session_id) : undefined;
  }

  list(): Session[] {
    const elsewhere = this.#elsewhere();
    return this.#rows().map((r) => ({
      ...toSession(r),
      movedTo: this.#movedTo(r, elsewhere),
      booting: this.#booting.has(r.id),
      bootSlow: this.#bootSlow.has(r.id),
      pausing: this.#compacting.get(r.id) === true,
    }));
  }

  /** Claude conversations of closed sessions: killed with the session, so their last write is no sign of work. */
  closedClaudeIds(): Set<string> {
    const rows = this.#db
      .prepare(`SELECT claude_session_id AS id FROM sessions WHERE status = 'exited' AND claude_session_id IS NOT NULL`)
      .all() as { id: string }[];
    return new Set(rows.map((r) => r.id));
  }

  get(id: string): Session | undefined {
    const row = this.#row(id);
    return (
      row && {
        ...toSession(row),
        movedTo: row.status === 'paused' ? this.#movedTo(row, this.#elsewhere()) : undefined,
        booting: this.#booting.has(id),
        bootSlow: this.#bootSlow.has(id),
        pausing: this.#compacting.get(id) === true,
      }
    );
  }

  /** Must exist and not be exited. */
  require(id: string): Session {
    const session = this.get(id);
    if (!session || session.status === 'exited') throw new HttpError(404, 'no such session');
    return session;
  }

  isRunning(id: string): boolean {
    return this.#tmux.has(tmuxName(id));
  }

  #requireRunning(id: string): Session {
    const session = this.require(id);
    if (!this.#tmux.has(tmuxName(id))) throw new HttpError(409, 'session is not running');
    if (this.#refreshing.has(id)) throw new HttpError(409, 'the bot is restarting, send again in a moment');
    return session;
  }

  #nextNumber(prefix: string): number {
    const ids = this.#db.prepare('SELECT id FROM sessions').all() as { id: string }[];
    const pattern = new RegExp(`^${prefix.replace(/[^a-z0-9]/g, '\\$&')}(\\d+)$`);
    return 1 + Math.max(0, ...ids.map((r) => Number(pattern.exec(r.id)?.[1] ?? 0)));
  }

  /** 503 when Claude Code is missing. Async, so callers run it before the sync #launch/resume. */
  async ensureClaude(id?: string): Promise<void> {
    if (id && this.get(id)?.kind === 'shell') return;
    await this.#checkClaude();
  }

  /** Why no further crew session or bot job fits on this machine (local.json `sessionLimit`); null while one does. */
  full(): string | null {
    const config = this.#services.config.get();
    const limit = config.sessionLimit;
    if (!limit) return null;
    const crews = (
      this.#db
        .prepare(
          `SELECT id FROM sessions WHERE kind = 'claude' AND bot IS NULL AND (started_by LIKE 'session:%' OR started_by LIKE 'remote:%')
           AND status NOT IN ('exited', 'paused')`,
        )
        .all() as { id: string }[]
    ).filter((r) => !this.#restorable.has(r.id)).length; // those lost their terminal, nothing of them runs
    // Jobs count by their runs, not their sessions: a failed job's terminal stays open after it ended.
    const jobs = listBots(botsDir(config, this.#ctx.paths.configDir)).flatMap(
      (b) => readJobsState(this.#ctx.paths.stateDir, b.slug).running,
    ).length;
    if (crews + jobs < limit) return null;
    return `session limit of this machine reached (crew sessions: ${crews}, bot jobs: ${jobs}, sessionLimit in local.json: ${limit})`;
  }

  /** 429 when a session may not start another one now. */
  requireRoom(startedBy: string): void {
    const full = isCrew(startedBy) && this.full();
    if (full) throw new HttpError(429, `${full}. Close a session or wait, then start again.`);
  }

  /** `bot`: the slug of the bot this session is; `run`: what the terminal runs instead of Claude, with the Claude
   *  session id appended (a bot's job). Only the bots module passes either. */
  async start(
    request: StartSessionRequest,
    startedBy: string,
    byUser = false,
    bot?: string,
    run?: string[],
  ): Promise<Session> {
    if (request.kind !== 'shell') await this.#checkClaude();
    if (request.kind === 'global') {
      const existing = this.get(GLOBAL_ID);
      if (existing && existing.status !== 'exited') {
        // The global Claude runs all the time, so a prompt (already approved by the caller) is typed into it.
        // ponytail: a paused global Claude keeps the prompt out; resume first if plugins need that.
        if (request.prompt && existing.status !== 'paused') {
          this.#refuseInDialog(GLOBAL_ID);
          this.#tmux.paste(tmuxName(GLOBAL_ID), request.prompt);
          this.#tmux.sendKey(tmuxName(GLOBAL_ID), 'Enter');
        }
        return existing;
      }
      this.#db.prepare('DELETE FROM sessions WHERE id = ?').run(GLOBAL_ID);
    }
    const parent = request.kind !== 'global' && request.parentId ? this.require(request.parentId) : undefined;
    const projectId = request.kind === 'global' ? null : (parent?.projectId ?? request.projectId);
    const project = projectId ? this.#services.config.project(projectId) : undefined;
    if (request.kind === 'claude' && !project) throw new HttpError(404, 'no such project');
    const button = request.buttonId ? project?.buttons.find((b) => b.id === request.buttonId) : undefined;
    if (request.buttonId && !button) throw new HttpError(404, 'no such button');

    const cwd = request.cwd ?? parent?.cwd ?? project?.path ?? homedir();
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new HttpError(400, `no such folder: ${cwd}`);
    const resumeId = request.kind === 'claude' ? request.resumeClaudeSessionId : undefined;
    // Continuing a bot's conversation from another host continues the bot: it has one chat, so the session it has
    // here switches to that conversation instead of a second one starting beside it.
    const item =
      resumeId && !request.fork
        ? remoteSessions(this.#services.group).find((r) => r.claudeSessionId === resumeId)
        : undefined;
    if (!bot && item?.bot && readBot(botsDir(this.#services.config.get(), this.#ctx.paths.configDir), item.bot))
      bot = item.bot;
    // A fork is a chat of that bot too.
    const source =
      bot ??
      (resumeId &&
        (remoteSessions(this.#services.group).find((r) => r.claudeSessionId === resumeId)?.bot ??
          this.list().find((s) => s.claudeSessionId === resumeId && s.bot)?.bot));
    if (source) this.#refuseElsewhere(source);
    // The same for the row a conversation left behind when it moved away: it comes back, instead of a second one.
    const mine =
      item &&
      ((bot
        ? this.list()
            .filter((s) => s.bot === bot && !s.parentId && s.status !== 'exited')
            .at(-1)
        : undefined) ??
        this.list().find((s) => s.claudeSessionId === resumeId && s.movedTo));
    const resumed = resumeId ? this.#resumable(cwd, resumeId, !!request.fork, mine?.id) : undefined;
    // What another host owns is resumed in place only when its owner is done with it and our copy is whole, or the
    // user takes it over; a fork always works and leaves the original alone.
    const remote = !!resumeId && remoteSessions(this.#services.group).some((r) => r.claudeSessionId === resumeId);
    if (resumeId && remote && !request.fork) {
      const file = join(claudeDir(), 'projects', encodeCwd(cwd), `${resumeId}.jsonl`);
      const refused = resumeGuard(
        this.#services.group,
        resumeId,
        statSync(file, { throwIfNoEntry: false })?.size ?? 0,
        request.takeOver,
      );
      if (refused) throw new HttpError(423, refused);
    }
    if (mine) return this.#switchChat(mine, resumeId!, cwd, item!.host, startedBy);
    if (request.kind === 'claude' && !bot) this.requireRoom(startedBy);
    const fork = !!request.fork;
    const slug = project ? slugify(project.id) : GLOBAL_ID;
    const prefix = request.kind === 'shell' ? `${slug}-sh` : `${slug}-`;
    const n = request.kind === 'global' ? 1 : this.#nextNumber(prefix);
    const id = request.kind === 'global' ? GLOBAL_ID : `${prefix}${n}`;
    const prompt = button ? buttonPrompt(button, request.input) : request.prompt?.trim() || undefined;
    const namePrompt =
      request.name?.trim() || request.kind !== 'claude' || button ? undefined : (prompt ?? resumed?.firstPrompt);
    const name =
      request.name?.trim() ||
      (request.kind === 'global'
        ? 'Global Claude'
        : request.kind === 'shell'
          ? `Terminal ${n}`
          : autoName({ button, input: request.input, prompt: namePrompt, n }));

    const at = now();
    this.#db
      .prepare(
        `INSERT INTO sessions (id, kind, project_id, name, cwd, status, claude_session_id, permission_mode, started_by,
         parent_id, links, created_at, last_activity_at, status_since, pending_permission, token, automated, bot)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        request.kind,
        projectId ?? null,
        name.slice(0, 200),
        cwd,
        prompt || run ? 'working' : request.kind === 'shell' || resumed ? 'your-turn' : 'new',
        request.kind === 'shell' ? null : (resumeId ?? randomUUID()),
        request.kind === 'shell'
          ? 'default'
          : permissionModeFor(
              button,
              this.#services.config.get().defaultPermissionMode,
              byUser || request.kind === 'global',
              !!this.#services.config.get().trustSessions && isCrew(startedBy),
            ),
        startedBy,
        parent?.id ?? null,
        '[]',
        at,
        at,
        at,
        null,
        null,
        request.automated ? 1 : 0,
        bot ?? null,
      );
    try {
      this.#launch(this.#row(id)!, { prompt, resume: !!resumeId, fork: fork, run });
    } catch (err) {
      const token = this.#row(id)?.token;
      if (token) this.#services.auth.revokeClientToken(token);
      this.#db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
      throw err;
    }
    if (resumeId && fork) this.#forking.add(id);
    if (resumeId && remote && !fork) claimSession(this.#services.group, resumeId, hostname());
    if (request.kind !== 'shell' && !run) this.#boot(id);
    const session = this.get(id)!;
    this.#ctx.bus.emit({ type: 'session.started', session, from: request.from });
    this.#services.permissions.log({ actor: startedBy, action: 'session.start', detail: `${id}: ${session.name}` });
    if (namePrompt) this.#naming.retitle(id, namePrompt, session.name);
    return session;
  }

  nameFromPrompt(id: string, prompt: string): void {
    this.#naming.nameFromPrompt(id, prompt);
  }

  nameFromMr(id: string, prompt: string): void {
    this.#naming.nameFromMr(id, prompt);
  }

  /** An old conversation of this folder that no live shub session holds. */
  #resumable(cwd: string, claudeSessionId: string, fork: boolean, switching?: string): { firstPrompt: string } {
    if (!UUID.test(claudeSessionId)) throw new HttpError(400, 'resumeClaudeSessionId must be a UUID');
    // The row of a conversation that moved to another host still holds its id: a fork of it leaves it alone.
    if (this.list().some((s) => s.claudeSessionId === claudeSessionId && s.id !== switching && !(fork && s.movedTo))) {
      throw new HttpError(409, 'that conversation is already open in a session');
    }
    const file = join(claudeDir(), 'projects', encodeCwd(cwd), `${claudeSessionId}.jsonl`);
    let jsonl: string;
    try {
      jsonl = readFileSync(file, 'utf8');
    } catch {
      throw new HttpError(404, 'no such conversation in this project');
    }
    return summarizeTranscript(jsonl);
  }

  #clientKind(row: Row): ClientKind {
    if (row.id === GLOBAL_ID) return 'global-claude';
    return isCrew(row.started_by) ? 'spawned-session' : 'session';
  }

  #bot(row: Row): BotFolder | null {
    return row.bot ? readBot(botsDir(this.#services.config.get(), this.#ctx.paths.configDir), row.bot) : null;
  }

  /** For a bot whose bot.json names another machine: no Claude of it starts here. Not 423, which offers a fork. */
  #refuseElsewhere(slug: string): void {
    const bot = readBot(botsDir(this.#services.config.get(), this.#ctx.paths.configDir), slug);
    if (bot && otherMachine(bot)) throw new HttpError(421, `${bot.name} runs on ${bot.host}`);
  }

  /** The bot's appended system prompt, and a hash of it without the memory, which changes all the time. */
  #botSystemPrompt(row: Row, bot: BotFolder): { file: string; text: string; stamp: string; stampFile: string } {
    const dir = join(this.#ctx.paths.stateDir, 'sessions', row.id);
    const boss = this.#boss(row);
    const hint = boss ? `${RUN_HINT}\n\n${bossHint(boss)}` : RUN_HINT;
    const reports = reportsDir(this.#ctx.paths.stateDir, bot.slug);
    const text = (memory?: string) => `${botPrompt(bot, row.project_id!, reports, memory)}\n\n${hint}`;
    return {
      file: join(dir, 'bot-prompt.md'),
      text: text(),
      stamp: createHash('sha256').update(text('')).digest('hex'),
      stampFile: join(dir, 'bot-prompt.sha'),
    };
  }

  #boss(row: Row): string | undefined {
    return row.started_by.startsWith('session:') && row.started_by !== `session:${GLOBAL_ID}`
      ? row.started_by.slice('session:'.length)
      : undefined;
  }

  #launch(
    row: Row,
    opts: { prompt?: string; resume: boolean; fork?: boolean; respawn?: boolean; run?: string[] },
  ): void {
    const env: Record<string, string> = {
      SHUB_URL: `http://127.0.0.1:${this.#ctx.port}`,
      // Shells get it too (no token: the CLI there signs in as you), so `shub claude` knows its terminal.
      SHUB_SESSION_ID: row.id,
      PATH: sessionPath(this.#binDir, process.env.PATH),
      // So the user's own Claude Code sound hooks can stay quiet in a bot chat: shub rings for those.
      ...(row.bot && row.kind !== 'shell' ? { SHUB_BOT: row.bot } : {}),
    };
    const settingsFile = join(this.#ctx.paths.stateDir, 'sessions', row.id, 'settings.json');
    let tokenFile: string | undefined;
    let botPromptFile: string | undefined;
    const boss = this.#boss(row);
    if (row.kind !== 'shell') {
      mkdirSync(join(settingsFile, '..'), { recursive: true, mode: 0o700 });
      // Read anew on every launch, so a resume picks up the role and memory of today.
      const bot = this.#bot(row);
      if (bot) {
        const prompt = this.#botSystemPrompt(row, bot);
        botPromptFile = prompt.file;
        writeFileSync(prompt.file, prompt.text, { mode: 0o600 });
        writeFileSync(prompt.stampFile, prompt.stamp, { mode: 0o600 });
      }
      const settings = hookSettings(this.#ctx.paths.appDir, this.#ctx.paths.stateDir, userStatusLine(row.cwd), !!bot);
      writeFileSync(
        settingsFile,
        JSON.stringify(
          bot
            ? withBotAccess(
                settings,
                bot,
                reportsDir(this.#ctx.paths.stateDir, bot.slug),
                noteFile(this.#ctx.paths.stateDir, row.id),
              )
            : settings,
          null,
          2,
        ),
      );
      // Stored in clear (stateDir is 0700) so it can be revoked after a restart; auth only keeps its hash.
      let token = row.token;
      if (!token) {
        token = this.#services.auth.issueClientToken({
          kind: this.#clientKind(row),
          id: `session:${row.id}`,
          rights: [],
        });
        this.#db.prepare('UPDATE sessions SET token = ? WHERE id = ?').run(token, row.id);
      }
      tokenFile = join(settingsFile, '..', 'token');
      writeFileSync(tokenFile, token, { mode: 0o600 });
    }
    let argv = opts.run
      ? // Like Claude's own launch: a shell stays when it is over.
        ['sh', '-c', '"$@"; exec "${SHELL:-/bin/bash}" -l', 'sh', ...opts.run, row.claude_session_id!]
      : this.#launcher({
          kind: row.kind,
          claudeSessionId: row.claude_session_id,
          settingsFile,
          shellRc: this.#shellRc,
          permissionMode: row.permission_mode,
          prompt: opts.prompt,
          resume: opts.resume,
          fork: opts.fork,
          boss,
          botPromptFile,
        });
    // The token goes through a file, never tmux's argv (visible to other local users in `ps`).
    if (tokenFile) argv = withToken(argv, tokenFile);
    this.#tmux.newSession(tmuxName(row.id), row.cwd, env, argv, opts.respawn);
  }

  /** A turn is over and nothing is open or running in the background for `ms`. */
  #quiet(row: Row, at: number, ms: number): boolean {
    return !(
      !['new', 'your-turn', 'waiting', 'needs-you'].includes(row.status) ||
      row.pending_permission ||
      row.pending_commands ||
      row.pending_choices ||
      row.background_until !== null ||
      row.agents ||
      row.shells ||
      this.#booting.has(row.id) ||
      this.#compacting.has(row.id) ||
      this.#afterStart.has(row.id) ||
      at - Date.parse(row.last_activity_at) < ms
    );
  }

  /** The chat box of a bot is being typed in: hold its compact back. */
  typing(id: string): void {
    this.require(id);
    this.#typed.set(id, Date.now());
  }

  #botCompactAt(id: string, window: number): number {
    return Math.min(this.#isOrchestrator(id) ? ORCHESTRATOR_COMPACT_AT : BOT_COMPACT_AT, window * 0.7);
  }

  /** A full bot session is compacted unseen once it sits idle: nobody has to watch its context. */
  #compactBot(row: Row, at: number): void {
    const context = this.get(row.id)?.context;
    if (!context || context.tokens < this.#botCompactAt(row.id, context.window) || this.#botCompacted.has(row.id))
      return;
    if (!this.#quiet(row, at, BOT_COMPACT_QUIET_MS)) return;
    if (at - (this.#typed.get(row.id) ?? 0) < BOT_COMPACT_QUIET_MS) return;
    try {
      // Half-typed input in the terminal would swallow the command.
      if (this.#liveShells(row.id) > 0 || !this.#inputEmpty(row.id)) return;
      this.#botCompacted.add(row.id);
      this.#compacting.set(row.id, false);
      this.sendKeys(row.id, ['/compact', 'Enter']);
      // A /compact that never reports back must not block the session's next refresh or pause.
      this.#compactCaps.set(row.id, setTimeout(() => this.#endCompact(row.id), COMPACT_PAUSE_CAP_MS).unref());
    } catch (err) {
      console.error(`shub: compact bot session ${row.id}`, err);
    }
  }

  /** A running bot session keeps the system prompt it started with: once it is truly idle, restart it on the same
   *  conversation. The status stays, so nobody is notified. The launch stores the new stamp before anything can
   *  fail, so a failed resume is not retried. */
  #refreshBot(row: Row, at: number): void {
    if (!this.#quiet(row, at, REFRESH_QUIET_MS)) return;
    try {
      const bot = this.#bot(row);
      if (!bot) return;
      const { stamp, stampFile } = this.#botSystemPrompt(row, bot);
      if (existsSync(stampFile) && readFileSync(stampFile, 'utf8') === stamp) return;
      const transcript = row.claude_session_id ? findTranscript(row.claude_session_id, row.cwd) : null;
      // No transcript after a conversation: a restart would begin an empty one.
      if (!transcript && row.status !== 'new') return;
      if (this.#liveShells(row.id) > 0 || !this.#inputEmpty(row.id)) return;
      // The dying Claude reports SessionEnd, which puts a bot to sleep: its token has to be void by then.
      if (row.token) this.#services.auth.revokeClientToken(row.token);
      this.#db
        .prepare('UPDATE sessions SET token = NULL, cwd = ? WHERE id = ?')
        .run(transcript?.cwd ?? row.cwd, row.id);
      this.#refreshing.add(row.id);
      this.#boot(row.id);
      this.#launch(this.#row(row.id)!, { resume: !!transcript, respawn: true });
      this.#emitUpdated(row.id);
    } catch (err) {
      console.error(`shub: restarting bot session ${row.id}`, err);
    }
  }

  /** Kill tmux, revoke the token, mark exited, close child shells. */
  #end(row: Row): void {
    for (const child of this.#rows().filter((r) => r.parent_id === row.id)) this.#end(child);
    this.#tmux.kill(tmuxName(row.id));
    if (row.token) this.#services.auth.revokeClientToken(row.token);
    this.#db
      .prepare(
        `UPDATE sessions SET status = 'exited', token = NULL, pending_permission = NULL, pending_commands = NULL, pending_choices = NULL WHERE id = ?`,
      )
      .run(row.id);
    this.#restorable.delete(row.id);
    this.#booting.delete(row.id);
    this.#bootSlow.delete(row.id);
    this.#afterStart.delete(row.id);
    this.#endCompact(row.id);
    this.#naming.forget(row.id);
    this.#ctx.bus.emit({ type: 'session.closed', sessionId: row.id });
  }

  close(id: string, actor: string): void {
    const session = this.require(id);
    this.#end(this.#row(id)!);
    this.#services.permissions.log({ actor, action: 'session.close', detail: `${id}: ${session.name}` });
  }

  rename(id: string, name: string, actor: string): Session {
    const before = this.require(id);
    const clean = name.trim().slice(0, 200);
    if (!clean) throw new HttpError(400, 'name must not be empty');
    this.#db.prepare('UPDATE sessions SET name = ? WHERE id = ?').run(clean, id);
    this.#services.permissions.log({ actor, action: 'session.rename', detail: `${id}: ${before.name} -> ${clean}` });
    return this.#emitUpdated(id);
  }

  idsOfBot(slug: string): string[] {
    const rows = this.#db.prepare('SELECT id FROM sessions WHERE bot = ?').all(slug) as { id: string }[];
    return rows.map((r) => r.id);
  }

  /** A bot's replaced session that could not be closed: it stays as an ordinary session of the project. */
  unbot(id: string, name: string, actor: string): Session {
    this.require(id);
    this.#db.prepare('UPDATE sessions SET bot = NULL, name = ? WHERE id = ?').run(name.slice(0, 200), id);
    this.#services.permissions.log({ actor, action: 'session.unbot', detail: `${id}: ${name}` });
    return this.#emitUpdated(id);
  }

  setAutomated(id: string, automated: boolean, actor: string): Session {
    this.require(id);
    this.#db.prepare('UPDATE sessions SET automated = ? WHERE id = ?').run(automated ? 1 : 0, id);
    this.#services.permissions.log({ actor, action: 'session.automated', detail: `${id}: ${automated}` });
    return this.#emitUpdated(id);
  }

  /** Parks the session until `reason` happens, or (null) ends the wait: back to "your-turn".
   *  With `check`, a small model looks every `everyMinutes` and ends the wait once it happened: it then types
   *  `onDone` into the session, or (none) notifies the user. */
  wait(
    id: string,
    reason: string | null,
    actor: string,
    check?: { prompt: string; everyMinutes?: number; onDone?: string | null },
  ): Session {
    const session = this.require(id);
    if (session.kind === 'shell') throw new HttpError(400, 'shells cannot wait');
    const clean = reason?.trim().slice(0, 200) || null;
    if (reason !== null && !clean) throw new HttpError(400, 'waitingFor must not be empty');
    const waitCheck = newWaitCheck(clean, check);
    this.#db
      .prepare('UPDATE sessions SET waiting_for = ?, wait_check = ? WHERE id = ?')
      .run(clean, waitCheck && JSON.stringify(waitCheck), id);
    // Mid-turn (working, or a permission question open) the status follows on the turn's Stop hook.
    // "needs-you" without a question is Claude's idle reminder after the turn: no Stop follows, park now.
    const idle =
      ['your-turn', 'new'].includes(session.status) || (session.status === 'needs-you' && !session.pendingPermission);
    if (clean && idle) this.setStatus(id, 'waiting');
    if (clean && idle && session.kind === 'claude' && !session.bot) this.#compactParking(id, false);
    if (!clean && session.status === 'waiting') this.setStatus(id, 'your-turn');
    this.#services.permissions.log({
      actor,
      action: clean ? 'session.wait' : 'session.ready',
      detail: `${id}: ${clean ?? session.waitingFor ?? ''}`,
    });
    return this.#emitUpdated(id);
  }

  /** Pins sessions to a place in their project's sidebar list (drag and drop); null hands one back to the default order. */
  reorder(positions: Record<string, number | null>): Session[] {
    for (const [id, position] of Object.entries(positions)) {
      this.require(id);
      this.#db.prepare(`UPDATE sessions SET position = ? WHERE id = ?`).run(position, id);
    }
    return Object.keys(positions).map((id) => this.#emitUpdated(id));
  }

  setStatus(
    id: string,
    status: SessionStatus,
    pendingPermission?: Session['pendingPermission'],
    pendingCommands?: Session['pendingCommands'],
    background = 0,
    shells = 0,
    choices: string[] = [],
  ): void {
    const session = this.get(id);
    if (!session || session.status === 'exited') return;
    const keep = status === 'needs-you';
    const pending = pendingPermission !== undefined ? pendingPermission : keep ? session.pendingPermission : null;
    const commands = pendingCommands !== undefined ? pendingCommands : keep ? session.pendingCommands : null;
    this.#dead.delete(id);
    // A question or a permission prompt: it is no longer done.
    if (keep) this.setReported(id, false);
    const at = now();
    const since = status === session.status ? session.statusSince : at;
    this.#db
      .prepare(
        'UPDATE sessions SET status = ?, status_since = ?, pending_permission = ?, pending_commands = ?, pending_choices = ?, shells = ?, background_until = ?, last_activity_at = ? WHERE id = ?',
      )
      .run(
        status,
        since,
        pending ? JSON.stringify(pending) : null,
        commands?.length ? JSON.stringify(commands) : null,
        choices.length ? JSON.stringify(choices) : null,
        shells,
        background ? Date.now() + background : null,
        at,
        id,
      );
    this.#ctx.bus.emit({ type: 'session.status', sessionId: id, status, statusSince: since });
    this.#emitUpdated(id);
    // The compact turn ended after the fill had already dropped: the pending pause follows now.
    if (
      this.#compacting.get(id) &&
      ['waiting', 'your-turn'].includes(status) &&
      (session.context?.tokens ?? 0) < this.#compactAt(id)
    ) {
      this.#endCompact(id);
      this.pause(id, 'shub:auto-compact');
    }
  }

  setReported(id: string, reported: boolean): void {
    const session = this.get(id);
    if (!session || session.status === 'exited' || !!session.reported === reported) return;
    this.#db.prepare('UPDATE sessions SET reported = ? WHERE id = ?').run(reported ? 1 : 0, id);
    this.#emitUpdated(id);
  }

  keepBackground(id: string, ms: number): void {
    this.#db
      .prepare('UPDATE sessions SET background_until = ? WHERE id = ? AND background_until IS NOT NULL')
      .run(Date.now() + ms, id);
  }

  /** The turn ended with background work: once, a small model reads the last message to tell whether the user is
   *  needed (a question, a decision) or Claude just waits on work that wakes it. Whether that work still runs is
   *  the process tree's job (reconcile), not the model's. */
  noteTurn(id: string, note: TurnNote): void {
    void this.#judge(id, note);
  }

  #until(id: string): number | null | undefined {
    return this.#rows().find((r) => r.id === id)?.background_until;
  }

  /** A subagent or a background shell still runs. */
  #alive(id: string): boolean {
    return !!this.get(id)?.agents?.length || this.#liveShells(id) > 0;
  }

  async #judge(id: string, note: TurnNote): Promise<void> {
    if (!this.#alive(id)) return; // nothing to wait for: reconcile hands it back after its grace
    const until = this.#until(id);
    const verdict = await this.#turnChecker(note).catch(() => null);
    const session = this.get(id);
    // A new event moved the deadline meanwhile: that turn is the news now.
    if (!session || !verdict || verdict === 'working' || this.#until(id) !== until) return;
    if (verdict === 'needs-you') {
      this.setStatus(id, 'needs-you', null, null);
      this.#services.notify.needsYou(this.get(id) ?? session, 'Claude needs you');
    } else this.#handBack(id);
  }

  /** The turn's background work is over (or never will be): the ball is with the user again. */
  #handBack(id: string): void {
    const session = this.get(id);
    if (!session) return;
    const waiting = !!session.waitingFor;
    this.setStatus(id, waiting ? 'waiting' : 'your-turn', null);
    if (!waiting) this.#services.notify.yourTurn(this.get(id) ?? session);
  }

  setLive(id: string, live: Live): void {
    const session = this.get(id);
    if (!session || session.status === 'exited') return;
    const json = live.activity || live.tasks.length ? JSON.stringify(live) : null;
    if (json === (this.#row(id)!.live ?? null)) return;
    this.#db.prepare('UPDATE sessions SET live = ? WHERE id = ?').run(json, id);
    this.#emitUpdated(id);
  }

  /** Stop from the chat. A turn that only waits on background work is handed back (that work keeps running: Claude
   *  Code offers no way to end it from outside); a running turn gets Esc, which fires no hook. */
  stopTurn(id: string): void {
    const session = this.#requireRunning(id);
    if (session.status !== 'working') return;
    if (session.background) return this.#interrupted(id);
    this.sendKeys(id, ['Escape']);
    setTimeout(() => {
      // Esc before the first reply leaves no transcript marker, only the input box: a narrow pane cuts the hint off,
      // so the screen only counts when wide.
      const row = this.#row(id);
      if (row?.status !== 'working' || !this.#tmux.has(tmuxName(id))) return;
      const screen = this.#tmux.run(['capture-pane', '-p', '-t', `=${tmuxName(id)}:`]);
      const wide = screen.split('\n').some((line) => line.length >= 60);
      if (this.#interruptedInTranscript(row) || (wide && !screen.includes('esc to interrupt'))) this.#interrupted(id);
    }, STOP_CHECK_MS).unref();
  }

  /** The turn ended without a Stop hook: hand it back, the user did it, so no notification. */
  #interrupted(id: string): void {
    const session = this.get(id);
    if (!session) return;
    const shells = session.tasks?.filter((t) => t.type === 'shell').length ?? 0;
    this.setLive(id, { tasks: session.tasks ?? [] });
    this.setStatus(id, session.waitingFor ? 'waiting' : 'your-turn', null, null, 0, shells);
  }

  /** The transcript's last message is Claude Code's "interrupted" note, newer than the session's last status write
   *  (a prompt sent right after it is not in the transcript yet). */
  #interruptedInTranscript(row: Row): boolean {
    const id = row.claude_session_id;
    if (!id) return false;
    // Kept: finding a transcript that moved to a worktree reads all of it, too much for every reconcile.
    const file = this.#transcripts.get(id) ?? findTranscript(id, row.cwd)?.file;
    if (!file || !existsSync(file)) return false;
    this.#transcripts.set(id, file);
    const last = lastMessage(file);
    if (!last?.includes('[Request interrupted by user')) return false;
    const { type, message, timestamp } = JSON.parse(last);
    const text = typeof message?.content === 'string' ? message.content : message?.content?.[0]?.text;
    return (
      type === 'user' &&
      !!text?.startsWith('[Request interrupted by user') &&
      Date.parse(timestamp) > Date.parse(row.last_activity_at)
    );
  }

  setAgents(id: string, agents: SubagentRun[]): void {
    const session = this.get(id);
    if (!session || session.status === 'exited') return;
    this.#db
      .prepare('UPDATE sessions SET agents = ? WHERE id = ?')
      .run(agents.length ? JSON.stringify(agents) : null, id);
    this.#emitUpdated(id);
  }

  setContext(id: string, context: ContextFill | null): void {
    const session = this.get(id);
    if (!session || session.status === 'exited') return;
    if (JSON.stringify(session.context ?? null) === JSON.stringify(context)) return;
    this.#db.prepare('UPDATE sessions SET context = ? WHERE id = ?').run(context && JSON.stringify(context), id);
    this.#emitUpdated(id);
    // Not the reading that ends the compact: its size leaves out the system prompt. The next turn's one tells.
    if (context && !this.#compacting.has(id) && context.tokens < this.#botCompactAt(id, context.window))
      this.#botCompacted.delete(id);
    const wasPaused = this.#compacting.get(id);
    // Status still "working": the compact turn has not reported its Stop yet; setStatus pauses then.
    if (
      wasPaused !== undefined &&
      (context?.tokens ?? 0) < this.#compactAt(id) &&
      !(wasPaused && session.status === 'working')
    ) {
      this.#endCompact(id);
      // The user may have taken the session over meanwhile.
      if (wasPaused && ['waiting', 'your-turn'].includes(session.status)) this.pause(id, 'shub:auto-compact');
      else if (wasPaused) this.#emitUpdated(id);
    }
    // A wait set mid-turn parks on the Stop hook; its fill arrives here a moment later.
    // An orchestrator needs no wait: every ended turn counts.
    else if (
      session.kind === 'claude' &&
      !session.bot &&
      (session.status === 'waiting' || (session.status === 'your-turn' && this.#isOrchestrator(id)))
    )
      this.#compactParking(id, false);
  }

  #isOrchestrator(id: string): boolean {
    // A board counts too: the crew may all be closed (and gone) between two batches.
    return !!this.#db
      .prepare('SELECT 1 FROM sessions WHERE started_by = ? OR (id = ? AND board IS NOT NULL) LIMIT 1')
      .get(`session:${id}`, id);
  }

  #compactAt(id: string): number {
    return this.#isOrchestrator(id) ? ORCHESTRATOR_COMPACT_AT : COMPACT_AT;
  }

  /** Ends a compact and cancels its pause cap, so the cap cannot fire into a later compact of the same session. */
  #endCompact(id: string): boolean {
    clearTimeout(this.#compactCaps.get(id));
    this.#compactCaps.delete(id);
    return this.#compacting.delete(id);
  }

  /** An idle, full session is compacted as it parks (pause, wait); `thenPause` pauses once the fill dropped. */
  #compactParking(id: string, thenPause: boolean): boolean {
    const session = this.get(id);
    const idle = session && ['your-turn', 'waiting'].includes(session.status);
    if (!idle || !this.#tmux.has(tmuxName(id)) || (session.context?.tokens ?? 0) < this.#compactAt(id)) return false;
    if (this.#compacting.has(id)) return true;
    if (this.dialogOpen(id)) return false;
    this.#compacting.set(id, thenPause);
    this.#emitUpdated(id);
    this.sendKeys(id, ['/compact', 'Enter']);
    // ponytail: fixed 5 min cap; a /compact that never reports back pauses anyway
    if (thenPause) {
      const cap = setTimeout(() => {
        if (this.#endCompact(id) && this.get(id)?.status !== 'paused') this.pause(id, 'shub:auto-compact');
      }, COMPACT_PAUSE_CAP_MS);
      this.#compactCaps.set(id, cap.unref());
    }
    return true;
  }

  setClaudeSessionId(id: string, claudeSessionId: string): void {
    const session = this.get(id);
    if (!session || session.status === 'exited' || session.kind === 'shell') return;
    this.#db.prepare('UPDATE sessions SET claude_session_id = ? WHERE id = ?').run(claudeSessionId, id);
    this.#forking.delete(id);
    this.#emitUpdated(id);
  }

  /** A fork whose own conversation id Claude has not reported yet. */
  forking(id: string): boolean {
    return this.#forking.has(id);
  }

  setPermissionMode(id: string, mode: PermissionMode): void {
    const session = this.get(id);
    if (!session || session.status === 'exited' || session.permissionMode === mode) return;
    this.#db.prepare('UPDATE sessions SET permission_mode = ? WHERE id = ?').run(mode, id);
    this.#emitUpdated(id);
  }

  /** A bot's session goes on with a conversation from `host`; its crew, waits and links stay with it. */
  #switchChat(mine: Session, claudeSessionId: string, cwd: string, host: string, actor: string): Session {
    const old = mine.claudeSessionId;
    const kept = old && old !== claudeSessionId && findTranscript(old, mine.cwd);
    this.pause(mine.id, actor, false);
    this.#db
      .prepare(
        'UPDATE sessions SET claude_session_id = ?, cwd = ?, context = NULL, todos = NULL, other_chat = ? WHERE id = ?',
      )
      .run(claudeSessionId, cwd, kept ? JSON.stringify({ claudeSessionId: old, host, replaced: true }) : null, mine.id);
    return this.resume(mine.id, actor, true);
  }

  setOtherChat(id: string, other: NonNullable<Session['otherChat']>): void {
    const json = JSON.stringify(other);
    if (this.#row(id)?.other_chat === json) return;
    this.#db.prepare('UPDATE sessions SET other_chat = ? WHERE id = ?').run(json, id);
    this.#emitUpdated(id);
  }

  pause(id: string, actor: string, compact = true): Session {
    const session = this.require(id);
    if (session.kind === 'shell') throw new HttpError(400, 'shells cannot be paused');
    // Full and idle: compact first, so the resume later does not carry 160k+ tokens; the pause follows.
    // A bot wakes into a new chat: nothing to shrink.
    if (compact && session.kind === 'claude' && !session.bot && this.#compactParking(id, true)) return session;
    this.#endCompact(id);
    this.#tmux.kill(tmuxName(id));
    this.#restorable.delete(id);
    this.setStatus(id, 'paused', null);
    this.#services.permissions.log({ actor, action: 'session.pause', detail: `${id}: ${session.name}` });
    return this.get(id)!;
  }

  /** Paused or restorable sessions: Claude resumes its conversation, shells start fresh. A sleeping bot gets a new
   *  chat in the same session, so its crew, waits and links stay with it. */
  resume(id: string, actor: string, takeOver = false): Session {
    const session = this.require(id);
    if (this.#tmux.has(tmuxName(id))) throw new HttpError(409, 'session is already running');
    if (session.bot) this.#refuseElsewhere(session.bot);
    // A conversation without a prompt has no transcript, and `claude --resume` would exit at once: start it fresh.
    const transcript = session.claudeSessionId ? findTranscript(session.claudeSessionId, session.cwd) : null;
    // A conversation another host runs (or finished further than our copy) is not resumed in place here, unless
    // the user takes it over. Checked before a bot's fresh chat drops the old one.
    if (session.kind === 'claude' && session.claudeSessionId) {
      const size = transcript ? statSync(transcript.file).size : 0;
      const refused = resumeGuard(this.#services.group, session.claudeSessionId, size, takeOver);
      if (refused) throw new HttpError(423, refused);
    }
    // Taking over continues that conversation, so a bot gets no fresh chat then.
    const woken = !!session.bot && session.status === 'paused' && !!transcript && !takeOver;
    if (woken) this.#newChat(session, transcript.file);
    const hasTranscript = !!transcript && !woken;
    // It moved into a worktree: resume it there, or Claude starts an empty conversation under the old id.
    if (hasTranscript && transcript.cwd !== session.cwd) {
      this.#db.prepare('UPDATE sessions SET cwd = ? WHERE id = ?').run(transcript.cwd, id);
    }
    this.#launch(this.#row(id)!, { resume: hasTranscript });
    // After the launch: a failed one must not take the conversation from whoever has it.
    if (session.kind === 'claude' && session.claudeSessionId)
      claimSession(this.#services.group, session.claudeSessionId, hostname());
    this.#restorable.delete(id);
    if (session.kind !== 'shell') this.#boot(id);
    this.setStatus(
      id,
      session.waitingFor ? 'waiting' : hasTranscript || session.kind === 'shell' ? 'your-turn' : 'new',
      null,
    );
    this.#services.permissions.log({ actor, action: 'session.resume', detail: `${id}: ${session.name}` });
    return this.#emitUpdated(id);
  }

  /** Drops a bot's conversation (its transcript stays on disk). What was said last goes along with the first
   *  message of the new one, so nothing said just before the sleep is gone. */
  #newChat(session: Session, transcript: string): void {
    const said = chatSince(transcript, undefined, false)
      .messages.flatMap((m) =>
        m.role === 'user' || m.role === 'assistant'
          ? [`${m.role === 'assistant' ? 'You' : m.from ? `Bot ${m.from}` : 'User'}: ${m.text}`]
          : [],
      )
      .join('\n\n')
      .slice(-WAKE_TAIL);
    if (said)
      writeNote(
        noteFile(this.#ctx.paths.stateDir, session.id),
        `You slept, this is a new chat. Below is how your previous one ended (all of it: ${transcript}). It is context only: answer the new message, not these.\n\n${said}`,
      );
    const home = this.#services.config.project(session.projectId!)?.path ?? session.cwd;
    this.#db
      .prepare(
        'UPDATE sessions SET claude_session_id = ?, cwd = ?, context = NULL, todos = NULL, other_chat = NULL WHERE id = ?',
      )
      .run(randomUUID(), home, session.id);
    this.#botCompacted.delete(session.id);
  }

  restorable(): Session[] {
    return [...this.#restorable].map((id) => this.get(id)!).filter(Boolean);
  }

  /**
   * Resumes the chosen ones one after another (status `starting` until their turn); the rest of the
   * restorable list is given up (marked exited). Returns the queued sessions.
   */
  restore(ids: string[], actor: string): Session[] {
    const chosen = new Set(ids);
    for (const id of [...this.#restorable]) {
      if (!chosen.has(id)) this.#end(this.#row(id)!);
    }
    // Parents before their shells, so a shell's parent is running when it comes back.
    const queue = [...this.#restorable].sort(
      (a, b) => Number(!!this.get(a)?.parentId) - Number(!!this.get(b)?.parentId),
    );
    for (const id of queue) {
      this.#restorable.delete(id);
      this.setStatus(id, 'starting', null);
    }
    const queued = queue.map((id) => this.get(id)!);
    void this.#resumeQueue(queue, actor);
    return queued;
  }

  async #resumeQueue(queue: string[], actor: string): Promise<void> {
    for (const [i, id] of queue.entries()) {
      if (i > 0) await new Promise((r) => setTimeout(r, this.#restoreGapMs));
      // Closed or paused while it waited its turn.
      if (this.get(id)?.status !== 'starting') continue;
      try {
        await this.ensureClaude(id);
        this.resume(id, actor);
      } catch (err) {
        console.error(`shub: resume ${id}`, err);
        const status = err instanceof HttpError ? err.status : 0;
        // 409: its tmux is still running; 503: claude is missing right after boot. Neither may end the session.
        if (status === 409) this.setStatus(id, 'your-turn', null);
        else if (status === 503 || status === 421 || status === 423) this.setStatus(id, 'paused', null);
        else this.#end(this.#row(id)!);
      }
    }
  }

  /**
   * The permission dialog on the session's screen. A "No" or Esc in the terminal fires no hook: when the input box
   * is back instead of the dialog, the question was answered there and shub lets go of it.
   */
  permissionDialog(id: string): PermissionDialog | null {
    this.#requireRunning(id);
    const target = `=${tmuxName(id)}:`;
    const session = this.get(id)!;
    const dialog = parseDialog(
      this.#tmux.run(['capture-pane', '-p', '-J', '-S', '-200', '-t', target]),
      session.pendingPermission?.command,
    );
    // The hook fires a moment before the dialog is drawn: give it time.
    if (!dialog && session.pendingPermission && Date.now() - Date.parse(session.statusSince) > DIALOG_DRAW_MS) {
      const screen = this.#tmux.run(['capture-pane', '-p', '-e', '-t', target]);
      if (emptyInput(screen)) {
        this.setStatus(id, screen.includes('esc to interrupt') ? 'working' : 'your-turn', null);
      }
    }
    return dialog;
  }

  sendKeys(id: string, keys: string[]): void {
    this.#requireRunning(id);
    checkKeys(keys);
    // Named keys and digits drive a dialog; text would land in its text row.
    if (keys.some((k) => !NAMED_KEYS.has(k) && !/^[0-9]$/.test(k))) this.#refuseInDialog(id);
    for (const key of keys) {
      if (NAMED_KEYS.has(key)) this.#tmux.sendKey(tmuxName(id), key);
      else this.#tmux.sendLiteral(tmuxName(id), key);
    }
  }

  /** Whether a dialog waits for keys in this Claude session: the screen tells, the hooks lag and miss some. */
  dialogOpen(id: string): boolean {
    const session = this.get(id);
    if (!session || session.kind === 'shell') return false;
    if (this.#answering.has(id)) return true;
    // The hook fires a moment before the dialog is drawn.
    if (session.pendingPermission && Date.now() - Date.parse(session.statusSince) < DIALOG_DRAW_MS) return true;
    return dialogOnScreen(this.#tmux.run(['capture-pane', '-p', '-t', `=${tmuxName(id)}:`]));
  }

  #refuseInDialog(id: string): void {
    if (this.dialogOpen(id)) {
      throw new HttpError(409, 'Claude is asking something: answer that first (or in the terminal), then send again');
    }
  }

  /** Answers the AskUserQuestion on screen. `summary` is the question the client showed. */
  async answerQuestions(id: string, summary: unknown, answers: unknown, mayType: boolean): Promise<void> {
    this.#requireRunning(id);
    const pending = this.get(id)!.pendingPermission;
    if (!pending?.questions || pending.summary !== summary) {
      throw new HttpError(409, 'Claude asks something else by now: look again');
    }
    const checked = checkAnswers(pending.questions, answers);
    if (!mayType && checked.some((a) => a.other)) throw new HttpError(403, 'this device may not type own answers');
    if (this.#answering.has(id)) throw new HttpError(409, 'an answer is being sent already');
    this.#answering.add(id);
    const name = tmuxName(id);
    try {
      await answerQuestions(
        {
          capture: () => this.#tmux.run(['capture-pane', '-p', '-J', '-S', '-200', '-t', `=${name}:`]),
          key: (key) => (/^[0-9]$/.test(key) ? this.#tmux.sendLiteral(name, key) : this.#tmux.sendKey(name, key)),
          type: (text) => this.#tmux.sendLiteral(name, text),
        },
        pending.questions,
        checked,
      );
    } finally {
      this.#answering.delete(id);
    }
    this.setStatus(id, 'working', null, null);
  }

  /**
   * A command Claude handed over: "run" types `!` (Claude's bash mode), pastes it and presses Enter, in
   * the session it names (resumed first when it is down) or else this one; both actions clear the list and hand
   * the turn back. `command` is the text the client showed at `index`: another one there means the list changed
   * since, so nothing unseen runs.
   */
  answerCommand(id: string, index: number, action: 'run' | 'dismiss', command?: string): void {
    const handed = this.get(id)?.pendingCommands?.[index];
    if (handed === undefined) throw new HttpError(404, 'no such command waiting');
    if (command !== undefined && command !== handed.command) {
      throw new HttpError(409, 'Claude handed over other commands meanwhile: look again');
    }
    if (action === 'run') {
      const target = commandTarget(handed, this.list(), id);
      if (target.kind === 'folder' || target.kind === 'unknown') {
        throw new HttpError(409, 'no session to run it in: use Open in terminal');
      }
      const into = target.kind === 'session' ? target.session.id : id;
      this.#typeInto(into, 'shub:command', () => {
        this.sendKeys(into, ['!']);
        this.pasteText(into, handed.command);
        this.sendKeys(into, ['Enter']);
      });
    }
    this.setStatus(id, 'your-turn', null, null);
  }

  /** An either/or answer Claude's last message offered: typed into the prompt like the user would. `choice` is the
   *  text the client showed at `index`; another one there means the list changed since. */
  answerChoice(id: string, index: number, choice: string): void {
    const offered = this.get(id)?.pendingChoices?.[index];
    if (offered === undefined) throw new HttpError(404, 'no such choice waiting');
    if (offered !== choice) throw new HttpError(409, 'Claude asked something else meanwhile: look again');
    const running = this.#tmux.has(tmuxName(id));
    // The choices outlive Claude: never type one into the shell it leaves behind, or into a menu.
    if (running && !this.#booting.has(id) && !this.#afterStart.has(id) && !this.#atPrompt(id))
      throw new HttpError(409, 'Claude is not at its prompt: answer in the terminal');
    this.tell(id, 'shub:choice', offered);
    // A woken session keeps the status its resume set until the prompt hook reports.
    if (running) this.setStatus(id, 'working');
  }

  /** The launcher's mark on the session's pane; "" without one (a shell, or started by an older shub). */
  #mark(id: string): string {
    if (!this.#tmux.has(tmuxName(id))) return '';
    return this.#tmux.run(['display-message', '-p', '-t', `=${tmuxName(id)}:`, `#{${LEFT_OPTION}}`]).trim();
  }

  /** True only where the mark says so: without one, nothing may be assumed. */
  claudeRunning(id: string): boolean {
    return this.#mark(id) === '0';
  }

  #atPrompt(id: string): boolean {
    return this.#mark(id) !== '1' && hasInputBox(this.#tmux.run(['capture-pane', '-p', '-t', `=${tmuxName(id)}:`]));
  }

  /** Types into the session now, or once its Claude is up: a sleeping one is resumed first. */
  #typeInto(id: string, actor: string, type: () => void): void {
    const running = this.#tmux.has(tmuxName(id));
    const waiting = this.#afterStart.get(id);
    // Keys sent to a Claude that still boots are lost.
    if (running && !waiting && !this.#booting.has(id)) return type();
    const { kind, status } = this.require(id);
    // A shell has no SessionStart hook: type once its shell is up.
    if (kind === 'shell') {
      if (running) return type();
      if (status === 'starting') throw new HttpError(409, 'that session is still starting');
      this.resume(id, actor);
      return this.#typeLater(id, type);
    }
    // `starting` without a terminal: the restore queue brings it up.
    if (!running && status !== 'starting') this.resume(id, actor);
    if (!waiting) return this.#queue(id, type);
    const first = waiting.type;
    waiting.type = () => {
      first();
      this.#typeLater(id, type);
    };
  }

  #queue(id: string, type: () => void): void {
    const entry = { type };
    this.#afterStart.set(id, entry);
    // What waits for a start that never comes must not run into a much later one.
    setTimeout(() => {
      if (this.#afterStart.get(id) !== entry) return;
      this.#afterStart.delete(id);
      this.#undelivered(id, 'Claude did not start');
    }, AFTER_START_TTL_MS).unref();
  }

  /** The sender was told it went through: say that it did not. */
  #undelivered(id: string, why: string): void {
    const name = this.get(id)?.name ?? id;
    this.#services.notify.info(
      `Not delivered: ${name}`,
      why,
      `/?session=${encodeURIComponent(id)}`,
      `undelivered-${id}`,
    );
  }

  // ponytail: fixed pause for the input box after SessionStart; wait for the prompt if keys get lost
  #typeLater(id: string, type: () => void): void {
    setTimeout(() => {
      try {
        type();
      } catch (err) {
        console.error(`shub: command for ${id}`, err);
        this.#undelivered(id, (err as Error).message);
      }
    }, this.#startedGapMs).unref();
  }

  /** Until Claude's SessionStart hook: the terminal and the sidebar row show a boot-up animation. */
  #boot(id: string): void {
    this.#booting.add(id);
    // ponytail: fixed cap so a hook that never arrives cannot leave the overlay up
    setTimeout(() => this.#unboot(id, true), BOOT_CAP_MS).unref();
  }

  #unboot(id: string, slow = false): void {
    // The input box takes keys a moment after SessionStart.
    if (this.#refreshing.has(id)) setTimeout(() => this.#refreshing.delete(id), this.#startedGapMs).unref();
    const was = this.#booting.delete(id);
    // A late SessionStart clears the "no response" mark again.
    const cleared = !slow && this.#bootSlow.delete(id);
    if (slow && was) this.#bootSlow.add(id);
    if (was || cleared) this.#emitUpdated(id);
  }

  /** Claude's SessionStart hook: it is up, so a command waiting for this session goes in now. */
  started(id: string): void {
    this.#unboot(id);
    const entry = this.#afterStart.get(id);
    if (!entry) return;
    // Stays queued until it is typed, so what is sent meanwhile lines up behind it.
    this.#typeLater(id, () => {
      if (this.#afterStart.get(id) !== entry) return;
      this.#afterStart.delete(id);
      entry.type();
    });
  }

  /** Where a running session's shell is now; for "Start Claude here" in a terminal. */
  currentPath(id: string): string {
    this.#requireRunning(id);
    return this.#tmux.currentPath(tmuxName(id));
  }

  pasteText(id: string, text: string): void {
    this.#requireRunning(id);
    checkText(text);
    this.#refuseInDialog(id);
    this.#tmux.paste(tmuxName(id), text);
  }

  /** A message from the phone chat: pasted, submitted, and submitted again once if a hook handed the text back.
   *  One call, so a failed second request cannot leave the text sitting in the prompt. */
  submitText(id: string, text: string, files: string[] = []): void {
    // Each attached file as its own paste, so Claude Code takes a picture path for a picture.
    for (const file of files) this.pasteText(id, pastedPath(file));
    this.pasteText(id, text);
    this.sendKeys(id, ['Enter']);
    this.#resendIfDropped(id);
  }

  /** A message for a session that may be asleep: typed now, or once it is resumed and Claude is up. */
  tell(id: string, actor: string, text: string, files: string[] = []): void {
    checkText(text);
    this.#typeInto(id, actor, () => this.submitText(id, text, files));
  }

  /** Streams any file to <stateDir>/pastes and returns its path, without typing it anywhere. */
  savePaste(contentType: string, body: Readable, name = ''): Promise<string> {
    return savePaste(this.#ctx.paths.stateDir, contentType, body, name);
  }

  /** Streams any file to <stateDir>/pastes and pastes its absolute path (Claude picks up image paths). */
  async pasteFile(id: string, contentType: string, body: Readable, name = ''): Promise<string> {
    this.#requireRunning(id);
    const file = await this.savePaste(contentType, body, name);
    this.#refuseInDialog(id);
    this.#tmux.paste(tmuxName(id), pastedPath(file));
    return file;
  }

  addLink(id: string, link: SessionLink): Session {
    const session = this.require(id);
    const links = [...session.links.filter((l) => l.url !== link.url), link];
    this.#db.prepare('UPDATE sessions SET links = ? WHERE id = ?').run(JSON.stringify(links), id);
    return this.#emitUpdated(id);
  }

  setBoard(id: string, board: Board | null): Session {
    this.require(id);
    this.#db.prepare('UPDATE sessions SET board = ? WHERE id = ?').run(board && JSON.stringify(board), id);
    return this.#emitUpdated(id);
  }

  setTodos(id: string, todos: string[]): Session {
    this.require(id);
    this.#db.prepare('UPDATE sessions SET todos = ? WHERE id = ?').run(JSON.stringify(todos), id);
    return this.#emitUpdated(id);
  }

  oldSessions(projectId: string, worktrees?: string[]): OldSession[] {
    const project = this.#services.config.project(projectId);
    if (!project) return [];
    const live = new Set(this.list().flatMap((s) => (s.claudeSessionId ? [s.claudeSessionId] : [])));
    const old = listOldSessions(projectId, project.path, live, worktrees);
    // The sessions other hosts ran: marked with their host; one whose transcript has not arrived (or whose folder
    // is missing here) shows dimmed.
    const remote = remoteSessions(this.#services.group).filter(
      (r) => r.projectId === projectId && !live.has(r.claudeSessionId),
    );
    const usable = !!statSync(project.path, { throwIfNoEntry: false })?.isDirectory();
    const copied = new Set(old.map((o) => o.claudeSessionId));
    for (const o of old) {
      const r = remote.find((x) => x.claudeSessionId === o.claudeSessionId);
      if (r) Object.assign(o, { host: r.host, running: r.running, resumable: usable });
    }
    for (const r of remote)
      if (!copied.has(r.claudeSessionId))
        old.push({
          claudeSessionId: r.claudeSessionId,
          projectId,
          firstPrompt: r.name,
          turns: 0,
          lastAt: r.lastAt,
          host: r.host,
          running: r.running,
          resumable: false,
        });
    return old.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  }

  /** At startup: sessions whose tmux died with the machine become restorable; the global Claude comes back on its own. */
  startup(): void {
    prunePastes(this.#ctx.paths.stateDir);
    let running: Set<string>;
    try {
      running = this.#tmux.sessions();
    } catch (err) {
      console.error('shub: tmux list-sessions', err);
      running = new Set(); // unknown: all become restorable, a still-running one answers 409 on resume and is kept
    }
    for (const row of this.#rows()) {
      // `starting`: shub stopped before its restore queue reached it.
      const live = LIVE.includes(row.status) || row.status === 'starting';
      if (live && !running.has(tmuxName(row.id))) this.#restorable.add(row.id);
    }
    const global = this.get(GLOBAL_ID);
    if (global && this.#restorable.has(GLOBAL_ID)) {
      // A missing claude must not crash startup: the global Claude just stays down.
      this.ensureClaude()
        .then(() => this.resume(GLOBAL_ID, 'shub'))
        .catch((err) => console.error('shub: global Claude', err));
    } else if (!global || global.status === 'exited') {
      this.start({ kind: 'global', projectId: null }, 'shub').catch((err) => console.error('shub: global Claude', err));
    }
    this.stop(); // a second startup must not leave the first timer running past stop()
    this.#timer = setInterval(() => this.reconcile(), RECONCILE_MS);
    this.#timer.unref();
  }

  /** Claude or the shell exited on its own: the tmux session is gone. Also starts due wait checks and hands
   *  back sessions whose background work has run past its fallback (kept in the db, so it survives a restart). */
  reconcile(at = Date.now()): void {
    for (const { id } of this.#rows().filter(
      (r) => r.background_until !== null && r.background_until <= at && !this.#restorable.has(r.id),
    )) {
      // Past the minimum wait, a running subagent or shell keeps the session working; once nothing runs, Claude gets
      // a moment to wake itself before the session is handed back.
      if (this.#alive(id)) {
        this.#dead.delete(id);
        continue;
      }
      const since = this.#dead.get(id) ?? at;
      this.#dead.set(id, since);
      if (at - since >= DEAD_GRACE_MS) this.#handBack(id);
    }
    let running: Set<string>;
    try {
      running = this.#tmux.sessions();
    } catch (err) {
      console.error('shub: tmux list-sessions, skipping reconcile', err);
      return;
    }
    const rows = this.#rows();
    for (const row of rows) {
      if (LIVE.includes(row.status) && !this.#restorable.has(row.id) && !running.has(tmuxName(row.id))) {
        this.#end(row);
        continue;
      }
      // Only the bot's newest session: an older one is on its way out (fresh start).
      if (row.bot && running.has(tmuxName(row.id)) && rows.findLast((r) => r.bot === row.bot) === row) {
        const bot = this.#bot(row);
        if (bot && otherMachine(bot)) {
          // bot.json got another machine's name while the chat was up: it goes to sleep once it is idle. Offered
          // commands and choices do not hold it up: answering them would feed it here.
          if (this.#quiet({ ...row, pending_commands: null, pending_choices: null }, at, REFRESH_QUIET_MS))
            this.pause(row.id, 'shub:bots', false);
        } else {
          this.#compactBot(row, at);
          this.#refreshBot(row, at);
        }
      }
      if (row.status === 'waiting' && row.wait_check) void this.checkWait(row.id);
      // Esc in the terminal fires no hook either: without this the chat's typing dots run forever.
      if (row.status === 'working' && row.background_until === null && this.#interruptedInTranscript(row))
        this.#interrupted(row.id);
    }
  }

  /** Runs the session's background check when it is due (or `force`); ends the wait once it happened. */
  checkWait(id: string, force = false): Promise<void> {
    return this.#waits.check(id, force);
  }

  /** The cache-tax mod drops the first send into a cold cache and keeps the text in the input box: nobody is there
   *  to resend a wake-up, so press Enter again once. */
  #resendIfDropped(id: string): void {
    // ponytail: fixed pause, then a look at the last screen lines; poll if the hook ever answers slower
    setTimeout(() => {
      try {
        const tail = this.#tmux
          .run(['capture-pane', '-p', '-t', `=${tmuxName(id)}:`])
          .trimEnd()
          .split('\n')
          .slice(-25);
        const dropped = tail.some((l) => l.includes('Prompt dropped by a hook: cache-tax'));
        if (dropped && !this.dialogOpen(id)) this.sendKeys(id, ['Enter']);
      } catch {
        // session gone
      }
    }, 3000).unref();
  }

  stop(): void {
    clearInterval(this.#timer);
  }
}
