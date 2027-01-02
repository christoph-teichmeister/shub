// Remote work (docs/SECURITY.md): one shub host, the caller, starts Claude sessions on another, the machine. The
// caller pairs with a one-time code made on the machine, signs in with its host key and reaches the routes below and
// nothing else: its token is unknown to auth.resolve, so no other route or WebSocket takes it. The caller dials,
// never the machine.
import { createPrivateKey, createPublicKey, createHash, randomBytes, sign, verify } from 'node:crypto';
import { existsSync } from 'node:fs';
import { remoteChallengeMessage, ROUTES } from '../../shared/api.ts';
import type {
  AskedQuestion,
  RemoteCaller,
  RemoteMachine,
  RemoteStarted,
  Session,
  SessionStatus,
  StartSessionRequest,
} from '../../shared/api.ts';
import { HttpError, requireRight, requireUser, type Caller, type Request, type Router } from '../api/router.ts';
import { publicUrl } from '../config/index.ts';
import type { Context } from '../context.ts';
import type { ShubModule } from '../module.ts';
import { machineName } from '../notify/index.ts';
import type { Remote, Services } from '../services.ts';
import { chatSince } from '../sessions/chat.ts';
import { findTranscript } from '../sessions/old.ts';

const CODE_TTL_MS = 5 * 60_000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CHALLENGE_TTL_MS = 60_000;
const TOKEN_TTL_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
// Room for the caller's own limit and the orders it adds.
const PROMPT_MAX = 60_000;
const CHALLENGES_MAX = 100;
// shortcut: fixed cap of open sessions per caller, on top of the machine's sessionLimit; a setting when it is too low.
export const REMOTE_OPEN_MAX = 5;

const MIGRATIONS = [
  `CREATE TABLE remote_callers (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, public_key TEXT NOT NULL, paired_at TEXT NOT NULL, last_seen_at TEXT)`,
  `CREATE TABLE remote_machines (id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, paired_at TEXT NOT NULL)`,
  // The sessions this host started on a machine: `id` is the machine's, `boss` the session here that asked for it.
  `CREATE TABLE remote_crews (
     machine_id TEXT NOT NULL, id TEXT NOT NULL, boss TEXT, name TEXT NOT NULL, project_id TEXT NOT NULL,
     started_at TEXT NOT NULL, PRIMARY KEY (machine_id, id))`,
  // The boss's bot, what it was last told (a question, a report), so nothing is said twice.
  `ALTER TABLE remote_crews ADD COLUMN bot TEXT`,
  `ALTER TABLE remote_crews ADD COLUMN asked TEXT`,
  `ALTER TABLE remote_crews ADD COLUMN reported TEXT`,
];

export const POLL_MS = 15_000;
const POLL_TIMEOUT_MS = 8_000;
const ASLEEP_AFTER_MS = 5 * 60_000;
const REPORT_MAX = 20_000;
const STATUSES: SessionStatus[] = [
  'new',
  'starting',
  'working',
  'needs-you',
  'your-turn',
  'waiting',
  'paused',
  'exited',
];

interface CrewRow {
  machine_id: string;
  id: string;
  boss: string | null;
  name: string;
  project_id: string;
  started_at: string;
  bot: string | null;
  asked: string | null;
  reported: string | null;
}

/** One short line of another host's, fit for an error message. */
const theirLine = (text: unknown): string => theirText(String(text)).replace(/\n/g, ' ').slice(0, 200);

/** Text another host sent, fit to be typed into a Claude here: no control characters but breaks, no mention. */
export const theirText = (text: string): string => noMentions(text.replace(/[^\P{Cc}\n\t]/gu, ''));

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const isQuestion = (q: any): boolean =>
  typeof q?.question === 'string' && Array.isArray(q.options) && q.options.every((o: unknown) => typeof o === 'string');

/** A transcript from another host: the fields shub reads, nothing else, fit to be printed and typed. */
export const theirMessages = (list: unknown) =>
  (Array.isArray(list) ? list : []).flatMap((m: any) =>
    (m?.role === 'user' || m?.role === 'assistant') && typeof m.text === 'string'
      ? [{ id: String(m.id), role: m.role as 'user' | 'assistant', at: str(m.at) ?? '', text: theirText(m.text) }]
      : [],
  );

/** Its permission dialog, likewise. `text` goes back unchanged with the answer, which the machine compares. */
export function theirDialog(dialog: any) {
  if (typeof dialog?.text !== 'string' || !Array.isArray(dialog.options)) return null;
  const options = dialog.options.filter((o: any) => typeof o?.key === 'string' && typeof o.label === 'string');
  return {
    text: dialog.text,
    options: options.map((o: any) => ({ key: o.key, label: o.label })),
    blocksIn: str(dialog.blocksIn),
  };
}

const theirQuestions = (list: any[]): AskedQuestion[] =>
  list.map((q) => ({
    question: q.question,
    multiSelect: q.multiSelect === true,
    options: q.options,
    ...(Array.isArray(q.descriptions) && { descriptions: q.descriptions.map((d: unknown) => str(d) ?? '') }),
  }));

/** A crew as this host shows it, built field by field: nothing else the machine says gets in. */
export function crewView(machine: RemoteMachine, row: CrewRow, theirs: any): Session {
  const pending = theirs?.pendingPermission;
  const questions = Array.isArray(pending?.questions) && pending.questions.every(isQuestion);
  return {
    id: crewId(machine.id, row.id),
    kind: 'claude',
    projectId: row.project_id,
    name: row.name,
    cwd: '',
    status: STATUSES.includes(theirs?.status) ? theirs.status : 'working',
    statusSince: str(theirs?.statusSince) ?? row.started_at,
    lastActivityAt: str(theirs?.lastActivityAt) ?? row.started_at,
    createdAt: row.started_at,
    claudeSessionId: null,
    permissionMode: 'default',
    startedBy: row.boss ? `session:${row.boss}` : 'chris',
    automated: false,
    parentId: null,
    links: [],
    pendingPermission:
      typeof pending?.tool === 'string' && typeof pending.summary === 'string'
        ? {
            tool: pending.tool,
            summary: pending.summary,
            description: str(pending.description),
            command: str(pending.command),
            ...(questions && { questions: theirQuestions(pending.questions) }),
          }
        : null,
    pendingChoices: Array.isArray(theirs?.pendingChoices)
      ? theirs.pendingChoices.filter((c: unknown) => typeof c === 'string')
      : null,
    remote: { machine: machine.name },
  };
}

const PICK_TIMEOUT_MS = 4_000;

/** What a crew on another machine must know: nothing reaches its orchestrator by itself. */
export const crewRules = (boss: string): string =>
  `You work for shub session ${boss} on ${machineName()}, your orchestrator. SendMessage does not reach it: ` +
  'your last message is your report and is passed to it, so say there what is done and what is not. Do not close ' +
  'your own session: your orchestrator does that. ' +
  'Work in your own worktree from the pushed branch, commit and push often: nothing uncommitted leaves this ' +
  "machine, and your orchestrator's memory is not here.";

const sessionIdOf = (caller: Caller): string | undefined => /^session:(.+)$/.exec(caller.id)?.[1];

/** This host's name for a session on another one: the route says which machine, the rest is that machine's id. */
export const crewId = (machineId: string, id: string): string => `remote-${machineId.slice(0, 8)}-${id}`;

interface CallerRow {
  id: string;
  name: string;
  public_key: string;
  paired_at: string;
  last_seen_at: string | null;
}

const sha256 = (v: string): string => createHash('sha256').update(v).digest('hex');
const normalizeCode = (v: unknown): string => (typeof v === 'string' ? v.toUpperCase().replace(/[^A-Z0-9]/g, '') : '');
const startedBy = (callerId: string): string => `remote:${callerId}`;

/**
 * Where another host may be dialled: https (the tailnet name), or http on this machine only. Returns the origin.
 */
export function machineUrl(value: unknown): string {
  let url: URL | undefined;
  try {
    url = new URL(String(value));
  } catch {}
  const local = url && ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (!url || (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)))
    throw new HttpError(400, 'url: the https address of the other shub');
  return url.origin;
}

/**
 * The permission options a caller may press: a plain yes for this one call, and any no. Never one that widens what
 * Claude may do from then on ("don't ask again", "auto-accept edits").
 */
export const remoteMayPress = (label: string): boolean =>
  /^(yes|yes, proceed|yes, manually approve edits)$/i.test(label.trim()) ||
  (/^no\b/i.test(label.trim()) && !/\bexit\b/i.test(label));

/**
 * A typed line that Claude Code would not take as a plain message: shell, slash command, memory, background, a word
 * that quits it, or an `@` mention, which attaches a file without asking.
 */
export const isCommandLine = (text: string): boolean => /^\s*[!/#&]|@|\p{Cc}|^\s*(exit|quit|:w?q!?)\s*$/iu.test(text);

/** A name another host gave itself: one line, no control characters, no mention. */
const cleanName = (name: string): string =>
  name
    .replace(/[\p{Cc}\s@]+/gu, ' ')
    .trim()
    .slice(0, 60) || 'a shub host';

/** Claude Code reads a file for every `@path` it is sent, with no permission prompt: no mention survives this. */
export const noMentions = (text: string): string => text.replace(/@/g, '@\u200B');

export class RemoteService implements Remote {
  #ctx: Context;
  #services: Services;
  #code?: { code: string; expires: number };
  #starting = new Map<string, number>(); // caller -> starts under way
  #crews = new Map<string, Session>(); // crew id -> as last polled
  #lost = new Map<string, { since: number; told: boolean }>(); // machines that did not answer
  #seen = new Map<string, string>(); // crew id -> statusSince of the turn already reported
  #polling = false;
  #challenges = new Map<string, { callerId: string; expires: number }>(); // nonce -> caller
  #tokens = new Map<string, { callerId: string; expires: number }>(); // token hash -> caller
  #out = new Map<string, string>(); // tokens we hold for machines, by their id

  constructor(ctx: Context, services: Services) {
    this.#ctx = ctx;
    this.#services = services;
    services.state.migrate('remote', MIGRATIONS);
  }

  get #db() {
    return this.#services.state.db;
  }

  #log(actor: string, action: string, detail: string): void {
    this.#services.permissions.log({ actor, action, detail });
  }

  #changed(): void {
    this.#ctx.bus.emit({ type: 'devices.changed' });
  }

  // ---------- this host as the machine ----------

  get accepting(): boolean {
    return this.#services.config.get().acceptRemote !== false;
  }

  /** One code at a time, single use, 5 minutes. Only whoever is on this machine makes one. */
  newCode(): { code: string; expiresAt: string; url?: string } {
    const code = Array.from(randomBytes(8), (b) => CODE_ALPHABET[b % 32]).join('');
    const expires = Date.now() + CODE_TTL_MS;
    this.#code = { code, expires };
    return { code, expiresAt: new Date(expires).toISOString(), url: publicUrl(this.#services.config.get()) };
  }

  /** The caller redeems the code with its host id and key; that is the consent, so it may work here from now on. */
  pair(body: Record<string, unknown>): { hostId: string; name: string } {
    const pairing = this.#code;
    if (!pairing || pairing.expires < Date.now() || normalizeCode(body.code) !== pairing.code) {
      throw new HttpError(401, 'unknown or used code');
    }
    const { hostId, name, publicKey } = body;
    const key = publicKey as { kty?: unknown; crv?: unknown; x?: unknown; y?: unknown; d?: unknown } | undefined;
    if (typeof hostId !== 'string' || !/^[\w-]{8,64}$/.test(hostId) || typeof name !== 'string' || !name.trim())
      throw new HttpError(400, 'bad caller');
    if (key?.kty !== 'EC' || key.crv !== 'P-256' || 'd' in key) throw new HttpError(400, 'bad caller key');
    const jwk = { kty: 'EC', crv: 'P-256', x: String(key.x), y: String(key.y) };
    try {
      createPublicKey({ key: jwk, format: 'jwk' });
    } catch {
      throw new HttpError(400, 'bad caller key');
    }
    this.#code = undefined;
    // The name goes into every prompt and into messages: one line, no mention.
    const label = cleanName(name);
    this.#db
      .prepare('INSERT OR REPLACE INTO remote_callers (id, name, public_key, paired_at) VALUES (?, ?, ?, ?)')
      .run(hostId, label, JSON.stringify(jwk), new Date().toISOString());
    this.#log(startedBy(hostId), 'remote.pair', `${label} may start sessions here`);
    this.#services.notify.info(
      'A shub host may work here',
      `${label} can now start Claude sessions on this machine. Remove it under Settings > Devices.`,
      '/#/settings/devices',
      `remote-pair-${hostId}`,
    );
    this.#changed();
    return { hostId: this.#services.group.hostId, name: machineName() };
  }

  callers(): RemoteCaller[] {
    const rows = this.#db.prepare('SELECT * FROM remote_callers ORDER BY paired_at').all() as unknown as CallerRow[];
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      pairedAt: r.paired_at,
      lastSeenAt: r.last_seen_at ?? undefined,
    }));
  }

  /** Its sessions stay; it can no longer reach them. */
  removeCaller(id: string, actor: string): void {
    const gone = this.#db.prepare('DELETE FROM remote_callers WHERE id = ?').run(id).changes;
    if (!Number(gone)) throw new HttpError(404, 'no such host');
    for (const [h, t] of this.#tokens) if (t.callerId === id) this.#tokens.delete(h);
    this.#log(actor, 'remote.remove', id);
    this.#changed();
  }

  #caller(id: unknown): CallerRow | undefined {
    return typeof id === 'string'
      ? (this.#db.prepare('SELECT * FROM remote_callers WHERE id = ?').get(id) as CallerRow | undefined)
      : undefined;
  }

  challenge(body: Record<string, unknown>): { nonce: string; hostId: string } {
    const caller = this.#caller(body.hostId);
    if (!caller) throw new HttpError(403, 'not paired with this machine');
    const now = Date.now();
    for (const [n, c] of this.#challenges) if (c.expires < now) this.#challenges.delete(n);
    if (this.#challenges.size >= CHALLENGES_MAX) this.#challenges.delete(this.#challenges.keys().next().value!);
    const nonce = randomBytes(32).toString('base64url');
    this.#challenges.set(nonce, { callerId: caller.id, expires: now + CHALLENGE_TTL_MS });
    return { nonce, hostId: this.#services.group.hostId };
  }

  signIn(body: Record<string, unknown>): { token: string } {
    const nonce = typeof body.nonce === 'string' ? body.nonce : '';
    const challenge = this.#challenges.get(nonce);
    this.#challenges.delete(nonce);
    const caller = this.#caller(body.hostId);
    const now = Date.now();
    if (!challenge || challenge.expires < now || challenge.callerId !== body.hostId || !caller)
      throw new HttpError(401, 'unknown or expired challenge');
    const ok =
      typeof body.signature === 'string' &&
      verify(
        'sha256',
        Buffer.from(remoteChallengeMessage(this.#services.group.hostId, nonce)),
        { key: createPublicKey({ key: JSON.parse(caller.public_key), format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
        Buffer.from(body.signature, 'base64url'),
      );
    if (!ok) throw new HttpError(401, 'bad signature');
    for (const [h, t] of this.#tokens) if (t.expires < now) this.#tokens.delete(h);
    const token = randomBytes(32).toString('hex');
    this.#tokens.set(sha256(token), { callerId: caller.id, expires: now + TOKEN_TTL_MS });
    return { token };
  }

  /** The paired host behind a request's token; 401 without one. A removed host is out at once. */
  authenticate(authorization: string | undefined): { id: string; name: string } {
    const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? '')?.[1];
    const entry = token ? this.#tokens.get(sha256(token)) : undefined;
    const caller = entry && entry.expires >= Date.now() ? this.#caller(entry.callerId) : undefined;
    if (!caller) throw new HttpError(401, 'sign in first');
    this.#db
      .prepare('UPDATE remote_callers SET last_seen_at = ? WHERE id = ?')
      .run(new Date().toISOString(), caller.id);
    return { id: caller.id, name: caller.name };
  }

  #projects(): { id: string; name: string }[] {
    return this.#services.config
      .get()
      .projects.filter((p) => existsSync(p.path))
      .map((p) => ({ id: p.id, name: p.name }));
  }

  /** Open sessions of that caller here, starts under way included. */
  #open(callerId: string): number {
    const running = this.sessions(callerId).filter((s) => !['exited', 'paused'].includes(s.status)).length;
    return running + (this.#starting.get(callerId) ?? 0);
  }

  status(callerId: string) {
    const open = this.#open(callerId);
    return {
      accepting: this.accepting,
      full:
        this.#services.sessions.full() ??
        (open >= REMOTE_OPEN_MAX ? `${open} sessions of yours are open there already` : null),
      projects: this.#projects(),
    };
  }

  /** The sessions this caller started that are not closed. */
  sessions(callerId: string): Session[] {
    return this.#services.sessions.list().filter((s) => s.startedBy === startedBy(callerId));
  }

  #own(callerId: string, id: string): Session {
    const session = this.sessions(callerId).find((s) => s.id === id);
    if (!session) throw new HttpError(404, 'no such session of yours');
    return session;
  }

  /** A plain new Claude session in a known project: no folder, button, resume, pane or shell. */
  async start(caller: { id: string; name: string }, body: Record<string, unknown>): Promise<Session> {
    if (!this.accepting) throw new HttpError(403, 'this machine takes no remote work (switched off in its settings)');
    const { projectId, prompt, name } = body;
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > PROMPT_MAX)
      throw new HttpError(400, `prompt: 1 to ${PROMPT_MAX} characters`);
    if (name !== undefined && typeof name !== 'string') throw new HttpError(400, 'name: string');
    if (!this.#projects().some((p) => p.id === projectId)) throw new HttpError(404, 'no such project on this machine');
    const open = this.#open(caller.id);
    if (open >= REMOTE_OPEN_MAX) throw new HttpError(429, `${caller.name} has ${open} sessions open here already`);
    this.#services.sessions.requireRoom(startedBy(caller.id));
    this.#starting.set(caller.id, (this.#starting.get(caller.id) ?? 0) + 1);
    try {
      return await this.#services.sessions.start(
        {
          kind: 'claude',
          projectId: projectId as string,
          name: (name as string | undefined)?.replace(/[\p{Cc}\s]+/gu, ' ').trim(),
          // The first line keeps the prompt from starting like a command, and says it is not the user typing.
          prompt: `Task from ${caller.name}, a paired shub host:\n\n${noMentions(prompt)}`,
        },
        startedBy(caller.id),
      );
    } finally {
      this.#starting.set(caller.id, this.#starting.get(caller.id)! - 1);
    }
  }

  messages(callerId: string, id: string) {
    const s = this.#own(callerId, id);
    if (!s.claudeSessionId) return [];
    const file = findTranscript(s.claudeSessionId, s.cwd)?.file;
    if (!file) return [];
    return chatSince(file, undefined, true).messages.filter((m) => m.role === 'user' || m.role === 'assistant');
  }

  async answer(callerId: string, id: string, body: Record<string, unknown>): Promise<void> {
    this.#inClaude(callerId, id);
    const answers = Array.isArray(body.answers)
      ? body.answers.map((a) => (typeof a?.other === 'string' ? { ...a, other: noMentions(a.other) } : a))
      : body.answers;
    await this.#services.sessions.answerQuestions(id, body.summary, answers, true);
    this.#log(startedBy(callerId), 'remote.answer', id);
  }

  /** An own session whose Claude still runs: once it quit, the terminal is a shell. */
  #inClaude(callerId: string, id: string): Session {
    const session = this.#own(callerId, id);
    if (!this.#services.sessions.claudeRunning(id)) throw new HttpError(409, 'Claude is not running in that session');
    return session;
  }

  /** Only what a hook reported as a permission request: not a question, not the dialogs of Claude Code's own setup. */
  #dialog(callerId: string, id: string) {
    const pending = this.#inClaude(callerId, id).pendingPermission;
    return pending && !pending.questions ? this.#services.sessions.permissionDialog(id) : null;
  }

  permission(callerId: string, id: string) {
    const dialog = this.#dialog(callerId, id);
    return { dialog: dialog && { ...dialog, options: dialog.options.filter((o) => remoteMayPress(o.label)) } };
  }

  answerPermission(callerId: string, id: string, body: Record<string, unknown>): void {
    const dialog = this.#dialog(callerId, id);
    const option = dialog?.options.find((o) => o.key === body.key);
    if (!dialog || dialog.text !== body.text || !option)
      throw new HttpError(409, 'Claude asks something else by now: look again');
    if (!remoteMayPress(option.label)) throw new HttpError(403, 'only a single yes, or no, from another host');
    this.#services.sessions.sendKeys(id, [option.key]);
    this.#services.sessions.setStatus(id, 'working', null, null);
    this.#log(startedBy(callerId), 'remote.permission', `${id}: ${option.label}`);
  }

  async choice(callerId: string, id: string, body: Record<string, unknown>): Promise<void> {
    this.#own(callerId, id);
    const { index, choice } = body;
    if (typeof index !== 'number' || typeof choice !== 'string')
      throw new HttpError(400, 'index: number, choice: string');
    // The choices are Claude's own words, typed into its prompt: one shaped like a command would run as one.
    if (isCommandLine(choice)) throw new HttpError(403, 'this choice reads as a command: answer it on the machine');
    // A sleeping session is not woken: that would start a Claude past the switch and the limits.
    if (!this.#services.sessions.isRunning(id)) throw new HttpError(409, 'that session is not running');
    this.#inClaude(callerId, id);
    this.#services.sessions.answerChoice(id, index, choice);
    this.#log(startedBy(callerId), 'remote.choice', id);
  }

  close(callerId: string, id: string): void {
    this.#own(callerId, id);
    this.#services.sessions.close(id, startedBy(callerId));
  }

  // ---------- this host as the caller ----------

  machines(): RemoteMachine[] {
    return this.#db
      .prepare('SELECT id, name, url, paired_at AS pairedAt FROM remote_machines ORDER BY paired_at')
      .all() as unknown as RemoteMachine[];
  }

  async #post(
    url: string,
    path: string,
    init: { method: string; body?: unknown; token?: string; timeout?: number },
  ): Promise<any> {
    let res: Response;
    try {
      res = await fetch(url + path, {
        method: init.method,
        headers: {
          'content-type': 'application/json',
          ...(init.token && { authorization: `Bearer ${init.token}` }),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        redirect: 'error',
        signal: AbortSignal.timeout(init.timeout ?? REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new HttpError(502, `cannot reach ${url}`);
    }
    const json = (await res.json().catch(() => null)) as any;
    // Its refusals keep their status ("not allowed", "look again"); anything else is a bad gateway.
    const status = res.status >= 400 && res.status < 500 ? res.status : 502;
    // Its words end up in messages shub types into a Claude here.
    if (!res.ok) throw new HttpError(status, theirLine(json?.error ?? res.statusText));
    return json;
  }

  /** Pair with a machine using the code made there. */
  async addMachine(url: unknown, code: unknown, actor: string): Promise<RemoteMachine> {
    const origin = machineUrl(url);
    const key = createPublicKey(createPrivateKey(this.#services.group.meta('hostKey')!)).export({ format: 'jwk' });
    const { hostId, name } = await this.#post(origin, '/api/remote/pair', {
      method: 'POST',
      body: {
        code: normalizeCode(code),
        hostId: this.#services.group.hostId,
        name: machineName(),
        publicKey: { kty: key.kty, crv: key.crv, x: key.x, y: key.y },
      },
    });
    if (typeof hostId !== 'string' || typeof name !== 'string') throw new HttpError(502, 'that is no shub');
    // Another address claiming a known id could relay our sign-in to the host that really has it.
    if (this.machines().some((m) => m.id === hostId && m.url !== origin))
      throw new HttpError(409, 'that machine is paired under another address: remove it first');
    const machine = { id: hostId, name: cleanName(name), url: origin, pairedAt: new Date().toISOString() };
    this.#db
      .prepare('INSERT OR REPLACE INTO remote_machines (id, name, url, paired_at) VALUES (?, ?, ?, ?)')
      .run(machine.id, machine.name, machine.url, machine.pairedAt);
    this.#out.delete(machine.id);
    this.#log(actor, 'remote.machine.add', `${machine.name} (${machine.url})`);
    return machine;
  }

  removeMachine(id: string, actor: string): void {
    const gone = this.#db.prepare('DELETE FROM remote_machines WHERE id = ?').run(id).changes;
    if (!Number(gone)) throw new HttpError(404, 'no such machine');
    this.#out.delete(id);
    for (const row of this.#rows().filter((r) => r.machine_id === id)) this.#forget(row);
    this.#log(actor, 'remote.machine.remove', id);
  }

  /** A signed-in request to a paired machine; signs in first, and again once when the token ran out. */
  async call(machine: RemoteMachine, method: string, path: string, body?: unknown, timeout?: number): Promise<any> {
    for (let retry = 0; ; retry++) {
      let token = this.#out.get(machine.id);
      if (!token) {
        const hostId = this.#services.group.hostId;
        const challenge = await this.#post(machine.url, '/api/remote/challenge', {
          method: 'POST',
          body: { hostId },
          timeout,
        });
        // An answer from another host would be a relay.
        if (challenge.hostId !== machine.id) throw new HttpError(502, `another host answers at ${machine.url}`);
        const signature = sign('sha256', Buffer.from(remoteChallengeMessage(machine.id, challenge.nonce)), {
          key: createPrivateKey(this.#services.group.meta('hostKey')!),
          dsaEncoding: 'ieee-p1363',
        }).toString('base64url');
        const session = await this.#post(machine.url, '/api/remote/signin', {
          method: 'POST',
          body: { hostId, nonce: challenge.nonce, signature },
          timeout,
        });
        token = String(session.token);
        this.#out.set(machine.id, token);
      }
      try {
        return await this.#post(machine.url, path, { method, body, token, timeout });
      } catch (err) {
        if ((err as HttpError).status !== 401 || retry) throw err;
        this.#out.delete(machine.id);
      }
    }
  }

  // ---------- crews on paired machines ----------

  /** That the machine takes it: it accepts, has the project (same id: synced or cloned alike) and, if asked, room. */
  async #check(machine: RemoteMachine, projectId: string, mustBeFree: boolean): Promise<void> {
    const status = await this.call(machine, 'GET', '/api/remote/status', undefined, PICK_TIMEOUT_MS);
    if (!Array.isArray(status?.projects)) throw new HttpError(502, `${machine.name} answered with no status`);
    if (!status.accepting) throw new HttpError(409, `${machine.name} takes no remote work`);
    if (mustBeFree && status.full) throw new HttpError(429, `${machine.name}: ${theirLine(status.full)}`);
    if (!status.projects.some((p: { id?: unknown }) => p?.id === projectId))
      throw new HttpError(404, `${machine.name} has no project "${projectId}"`);
  }

  /**
   * Where a start goes. Only a plain new Claude session with a prompt leaves this host; "auto" stays here for
   * anything else and when no machine can take it. Machines are asked in the order they were paired.
   */
  async pick(request: StartSessionRequest, caller: Caller): Promise<RemoteMachine | undefined> {
    const boss = sessionIdOf(caller);
    const wanted = request.machine ?? (boss && this.#services.sessions.get(boss)?.bot ? 'auto' : 'local');
    if (wanted === 'local') return;
    const { kind, projectId, prompt, cwd, parentId, buttonId, resumeClaudeSessionId, automated } = request;
    const plain = kind === 'claude' && !!projectId && !!prompt?.trim();
    const sendable = plain && !cwd && !parentId && !buttonId && !resumeClaudeSessionId && !automated;
    const machines = this.machines();
    if (wanted === 'auto') {
      if (!sendable) return;
      const answers = await Promise.allSettled(machines.map((m) => this.#check(m, projectId!, true)));
      return machines.find((_, i) => answers[i].status === 'fulfilled');
    }
    const machine = machines.find((m) => m.name.toLowerCase() === wanted.toLowerCase() || m.id === wanted);
    if (!machine) throw new HttpError(404, `no paired machine "${wanted}" (see shub remote)`);
    if (!sendable)
      throw new HttpError(400, 'a start on another machine takes a project and a prompt, and nothing else but a name');
    await this.#check(machine, projectId!, true);
    return machine;
  }

  async startOn(machine: RemoteMachine, request: StartSessionRequest, caller: Caller): Promise<RemoteStarted> {
    const boss = sessionIdOf(caller);
    const prompt = boss ? `${crewRules(boss)}\n\n${request.prompt}` : request.prompt;
    // `notStarted`: certainly nothing runs there, so the caller may start it elsewhere.
    const notStarted = (err: unknown) => Object.assign(err as HttpError, { notStarted: true });
    await this.#check(machine, request.projectId!, false).catch((err) => {
      throw notStarted(err);
    });
    const session = await this.call(machine, 'POST', '/api/remote/sessions', {
      projectId: request.projectId,
      prompt,
      name: request.name,
    }).catch((err: HttpError) => {
      if (err.status < 500) throw notStarted(err);
      throw new HttpError(
        502,
        `${machine.name} did not answer: the session may have started there, look before retrying`,
      );
    });
    const name = cleanName(String(session?.name));
    const id = String(session?.id);
    if (!/^[\w-]{1,80}$/.test(id)) throw new HttpError(502, `${machine.name} answered with no session id`);
    this.#db
      .prepare(
        `INSERT OR REPLACE INTO remote_crews (machine_id, id, boss, name, project_id, started_at, bot)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        machine.id,
        id,
        boss ?? null,
        name,
        request.projectId!,
        new Date().toISOString(),
        (boss && this.#services.sessions.get(boss)?.bot) || null,
      );
    this.#log(caller.id, 'session.start', `${crewId(machine.id, id)} on ${machine.name}: ${name}`);
    return { remote: { id: crewId(machine.id, id), machine: machine.name, name } };
  }

  #rows(): CrewRow[] {
    return this.#db.prepare('SELECT * FROM remote_crews ORDER BY started_at').all() as unknown as CrewRow[];
  }

  #find(id: string): { row: CrewRow; machine: RemoteMachine } | undefined {
    const row = this.#rows().find((r) => crewId(r.machine_id, r.id) === id);
    const machine = row && this.machines().find((m) => m.id === row.machine_id);
    return row && machine ? { row, machine } : undefined;
  }

  #forget(row: CrewRow): void {
    this.#db.prepare('DELETE FROM remote_crews WHERE machine_id = ? AND id = ?').run(row.machine_id, row.id);
    if (this.#crews.delete(crewId(row.machine_id, row.id))) this.#ctx.bus.emit({ type: 'crews.changed' });
  }

  crews(): Session[] {
    return [...this.#crews.values()];
  }

  /** The session a crew answers to: its boss, or the new chat of a bot that started over. */
  #boss(row: CrewRow) {
    const boss = row.boss ? this.#services.sessions.get(row.boss) : undefined;
    if ((boss && boss.status !== 'exited') || !row.bot) return boss;
    return this.#services.sessions
      .list()
      .filter((s) => s.bot === row.bot && !s.parentId && s.status !== 'exited')
      .at(-1);
  }

  crew(id: string): { startedBy: string } | undefined {
    const found = this.#find(id);
    if (!found) return;
    const boss = this.#boss(found.row)?.id ?? found.row.boss;
    return { startedBy: boss ? `session:${boss}` : 'chris' };
  }

  async forward(id: string, method: string, path: string, body?: unknown): Promise<unknown> {
    const found = this.#find(id);
    if (!found) throw new HttpError(404, 'no such session');
    const { row, machine } = found;
    const result = await this.call(machine, method, `/api/remote/sessions/${row.id}${path}`, body);
    if (method === 'DELETE') this.#forget(row);
    if (method === 'GET' && path === '/messages') return theirMessages(result);
    if (method === 'GET' && path === '/permission') return { dialog: theirDialog((result as any)?.dialog) };
    return result;
  }

  /** Types into the boss's chat, waking it. False: it cannot take it now, try at the next poll. */
  async #tellBoss(row: CrewRow, text: string): Promise<boolean> {
    const boss = this.#boss(row);
    if (!boss || boss.status === 'exited') {
      const url = row.bot ? `/?bot=${row.bot}` : '/';
      this.#services.notify.info('A crew reported', row.name, url, `crew-${row.machine_id}-${row.id}`);
      return true;
    }
    try {
      await this.#services.sessions.ensureClaude(boss.id);
      this.#services.sessions.tell(boss.id, 'shub:remote', text);
      return true;
    } catch (err) {
      console.warn(`shub: ${boss.id} did not get the word of crew ${row.id}:`, (err as Error).message);
      return false;
    }
  }

  #set(row: CrewRow, column: 'asked' | 'reported', value: string | null): void {
    this.#db
      .prepare(`UPDATE remote_crews SET ${column} = ? WHERE machine_id = ? AND id = ?`)
      .run(value, row.machine_id, row.id);
  }

  /** What one crew's new state means: a question reaches the user, a finished turn reaches the boss. */
  async #follow(machine: RemoteMachine, row: CrewRow, view: Session): Promise<void> {
    const pending = view.status === 'needs-you' ? JSON.stringify(view.pendingPermission) : null;
    if (pending !== row.asked) {
      this.#set(row, 'asked', pending);
      if (pending)
        this.#services.notify.needsYou(
          view,
          theirText(view.pendingPermission?.summary ?? `Waits for you on ${machine.name}`),
        );
    }
    if (view.status === 'exited') {
      const word = `[shub] Your crew ${row.name} on ${machine.name} stopped: Claude exited there. Look: shub session read ${view.id}`;
      if (row.reported !== 'exited' && (await this.#tellBoss(row, word))) this.#set(row, 'reported', 'exited');
      return;
    }
    if (view.status !== 'your-turn' && view.status !== 'waiting') return;
    // One transcript fetch per finished turn.
    if (this.#seen.get(view.id) === view.statusSince) return;
    const messages = (await this.call(
      machine,
      'GET',
      `/api/remote/sessions/${row.id}/messages`,
      undefined,
      POLL_TIMEOUT_MS,
    )) as { id?: unknown; role?: unknown; text?: unknown }[];
    const last = messages.at(-1);
    if (last?.role !== 'assistant' || typeof last.text !== 'string') return;
    // Closed while the transcript was on its way.
    if (!this.#find(view.id)) return;
    if (String(last.id) === row.reported) return void this.#seen.set(view.id, view.statusSince);
    const said = theirText(last.text);
    const report =
      `[Crew report, not from the user] ${row.name} on ${machine.name} (${view.id}) ended its turn. ` +
      `Its own words:\n${said.slice(0, REPORT_MAX)}${said.length > REPORT_MAX ? '\n(cut here: shub session read)' : ''}`;
    if (await this.#tellBoss(row, report)) this.#set(row, 'reported', String(last.id));
  }

  async #lose(machine: RemoteMachine, rows: CrewRow[]): Promise<void> {
    const lost = this.#lost.get(machine.id) ?? { since: Date.now(), told: false };
    this.#lost.set(machine.id, lost);
    if (lost.told || Date.now() - lost.since < ASLEEP_AFTER_MS) return;
    lost.told = true;
    for (const row of rows) {
      const view = this.#crews.get(crewId(row.machine_id, row.id));
      if (view) view.remote = { machine: machine.name, asleep: true };
    }
    this.#ctx.bus.emit({ type: 'crews.changed' });
    // Once for each orchestrator with work under way there; finished ones have reported.
    const busy = rows.filter((r) => !r.reported && this.#crews.get(crewId(r.machine_id, r.id))?.status !== 'your-turn');
    for (const boss of new Set(busy.map((r) => r.boss))) {
      const own = busy.filter((r) => r.boss === boss);
      await this.#tellBoss(
        own[0],
        `[shub] ${machine.name} has not answered for 5 minutes (asleep or offline), with your crew ` +
          `${own.map((r) => r.name).join(', ')} on it. It goes on when the machine wakes; nothing takes it over ` +
          'by itself. Start one here from the pushed branch only if the user asks.',
      );
    }
  }

  /** The only way back: this host asks each machine about the crews it started there. */
  async poll(): Promise<void> {
    if (this.#polling) return;
    this.#polling = true;
    try {
      const rows = this.#rows();
      await Promise.all(
        this.machines().map(async (machine) => {
          const own = rows.filter((r) => r.machine_id === machine.id);
          if (!own.length) return;
          let theirs: any[];
          try {
            theirs = await this.call(machine, 'GET', '/api/remote/sessions', undefined, POLL_TIMEOUT_MS);
            if (!Array.isArray(theirs)) throw new HttpError(502, 'not a list');
          } catch {
            return this.#lose(machine, own);
          }
          this.#lost.delete(machine.id);
          for (const row of own) {
            // Closed while the list was on its way: its row is gone, so it must not come back.
            if (!this.#find(crewId(row.machine_id, row.id))) continue;
            const found = theirs.find((s) => s?.id === row.id);
            try {
              if (!found) {
                const word = `[shub] Your crew ${row.name} on ${machine.name} was closed there without a report.`;
                if (row.reported || (await this.#tellBoss(row, word))) this.#forget(row);
                continue;
              }
              const view = crewView(machine, row, found);
              const boss = this.#boss(row)?.id;
              if (boss) view.startedBy = `session:${boss}`;
              if (JSON.stringify(this.#crews.get(view.id)) !== JSON.stringify(view)) {
                this.#crews.set(view.id, view);
                this.#ctx.bus.emit({ type: 'crews.changed' });
              }
              await this.#follow(machine, row, view);
            } catch (err) {
              console.warn(`shub: crew ${row.id} on ${machine.name}:`, (err as Error).message);
            }
          }
        }),
      );
    } finally {
      this.#polling = false;
    }
  }
}

const object = async (req: Request): Promise<Record<string, unknown>> =>
  (await req.json<Record<string, unknown> | null>()) ?? {};

export function routes(remote: RemoteService, services: Services, router: Router): void {
  // ---- called by the paired host: public to the user login, each handler checks the host's own token ----
  const open = { public: true };
  router.add(ROUTES.remotePair, async (req) => remote.pair(await object(req)), open);
  router.add(ROUTES.remoteChallenge, async (req) => remote.challenge(await object(req)), open);
  router.add(ROUTES.remoteSignIn, async (req) => remote.signIn(await object(req)), open);
  const caller = (req: Request) => remote.authenticate(req.raw.headers.authorization);
  router.add(ROUTES.remoteStatus, (req) => remote.status(caller(req).id), open);
  router.add(ROUTES.remoteSessions, (req) => remote.sessions(caller(req).id), open);
  router.add(
    ROUTES.remoteStart,
    async (req) => {
      const body = await object(req);
      return remote.start(caller(req), body);
    },
    open,
  );
  router.add(ROUTES.remoteMessages, (req) => remote.messages(caller(req).id, req.params.id), open);
  router.add(ROUTES.remotePermission, (req) => remote.permission(caller(req).id, req.params.id), open);
  router.add(
    ROUTES.remotePermissionAnswer,
    async (req) => {
      const body = await object(req);
      remote.answerPermission(caller(req).id, req.params.id, body);
      return { ok: true };
    },
    open,
  );
  router.add(
    ROUTES.remoteAnswer,
    async (req) => {
      const body = await object(req);
      await remote.answer(caller(req).id, req.params.id, body);
      return { ok: true };
    },
    open,
  );
  router.add(
    ROUTES.remoteChoice,
    async (req) => {
      const body = await object(req);
      await remote.choice(caller(req).id, req.params.id, body);
      return { ok: true };
    },
    open,
  );
  router.add(
    ROUTES.remoteClose,
    (req) => {
      remote.close(caller(req).id, req.params.id);
      return { ok: true };
    },
    open,
  );

  // ---- the user of this host ----
  router.add(ROUTES.remoteCrews, (req) => {
    requireRight(req.caller, 'read');
    return remote.crews();
  });
  router.add(ROUTES.remoteCode, (req) => {
    // A code lets another host run Claude here: made on the machine itself, never from a phone or another browser.
    if (req.caller.kind !== 'cli' && !services.auth.isMachine(req.raw, req.caller))
      throw new HttpError(403, 'only possible in shub on the machine itself');
    return remote.newCode();
  });
  router.add(ROUTES.remoteCallers, (req) => {
    requireUser(req.caller);
    return remote.callers();
  });
  router.add(ROUTES.remoteCallerDelete, (req) => {
    requireUser(req.caller);
    remote.removeCaller(req.params.id, req.caller.id);
    return { ok: true };
  });
  router.add(ROUTES.remoteMachines, (req) => {
    requireUser(req.caller);
    return remote.machines();
  });
  router.add(ROUTES.remoteMachineAdd, async (req) => {
    requireUser(req.caller);
    const { url, code } = await object(req);
    return remote.addMachine(url, code, req.caller.id);
  });
  router.add(ROUTES.remoteMachineDelete, (req) => {
    requireUser(req.caller);
    remote.removeMachine(req.params.id, req.caller.id);
    return { ok: true };
  });
}

export function create(ctx: Context, services: Services): { module: ShubModule; service: RemoteService } {
  const remote = new RemoteService(ctx, services);
  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    module: {
      name: 'remote',
      routes: (router) => routes(remote, services, router),
      start: () => {
        timer = setInterval(() => void remote.poll(), POLL_MS);
        timer.unref();
      },
      stop: () => clearInterval(timer),
    },
    service: remote,
  };
}
