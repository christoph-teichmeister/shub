// Remote work (docs/SECURITY.md): one shub host, the caller, starts Claude sessions on another, the machine. The
// caller pairs with a one-time code made on the machine, signs in with its host key and reaches the routes below and
// nothing else: its token is unknown to auth.resolve, so no other route or WebSocket takes it. The caller dials,
// never the machine.
import { createPrivateKey, createPublicKey, createHash, randomBytes, sign, verify } from 'node:crypto';
import { existsSync } from 'node:fs';
import { remoteChallengeMessage, ROUTES } from '../../shared/api.ts';
import type { RemoteCaller, RemoteMachine, RemoteStarted, Session, StartSessionRequest } from '../../shared/api.ts';
import { HttpError, requireUser, type Caller, type Request, type Router } from '../api/router.ts';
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
const PROMPT_MAX = 50_000;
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
];

const PICK_TIMEOUT_MS = 4_000;

/** What a crew on another machine must know: nothing reaches its orchestrator by itself. */
export const crewRules = (boss: string): string =>
  `You work for shub session ${boss} on ${machineName()}, your orchestrator. SendMessage does not reach it: ` +
  'your last message is your report and is passed to it, so say there what is done and what is not. ' +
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

  status() {
    return {
      accepting: this.accepting,
      full: this.#services.sessions.full(),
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
    const starting = this.#starting.get(caller.id) ?? 0;
    const open = starting + this.sessions(caller.id).filter((s) => !['exited', 'paused'].includes(s.status)).length;
    if (open >= REMOTE_OPEN_MAX) throw new HttpError(429, `${caller.name} has ${open} sessions open here already`);
    this.#services.sessions.requireRoom(startedBy(caller.id));
    this.#starting.set(caller.id, starting + 1);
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
    if (!res.ok) throw new HttpError(res.status === 401 ? 401 : 502, String(json?.error ?? res.statusText));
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

  /** The project there: same id (synced or cloned alike), else the same name. */
  async #projectThere(machine: RemoteMachine, projectId: string, mustBeFree: boolean): Promise<string> {
    const status = await this.call(machine, 'GET', '/api/remote/status', undefined, PICK_TIMEOUT_MS);
    if (!status.accepting) throw new HttpError(409, `${machine.name} takes no remote work`);
    if (mustBeFree && status.full) throw new HttpError(429, `${machine.name}: ${status.full}`);
    const name = this.#services.config.project(projectId)?.name;
    const projects = status.projects as { id: string; name: string }[];
    const there = projects.find((p) => p.id === projectId) ?? projects.find((p) => p.name === name);
    if (!there) throw new HttpError(404, `${machine.name} has no project "${name ?? projectId}"`);
    return there.id;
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
      const answers = await Promise.allSettled(machines.map((m) => this.#projectThere(m, projectId!, true)));
      return machines.find((_, i) => answers[i].status === 'fulfilled');
    }
    const machine = machines.find((m) => m.name.toLowerCase() === wanted.toLowerCase() || m.id === wanted);
    if (!machine) throw new HttpError(404, `no paired machine "${wanted}" (see shub remote)`);
    if (!sendable)
      throw new HttpError(400, 'a start on another machine takes a project and a prompt, and nothing else but a name');
    await this.#projectThere(machine, projectId!, true);
    return machine;
  }

  async startOn(machine: RemoteMachine, request: StartSessionRequest, caller: Caller): Promise<RemoteStarted> {
    const boss = sessionIdOf(caller);
    const projectId = await this.#projectThere(machine, request.projectId!, false);
    const prompt = boss ? `${crewRules(boss)}\n\n${request.prompt}` : request.prompt;
    const session = await this.call(machine, 'POST', '/api/remote/sessions', {
      projectId,
      prompt,
      name: request.name,
    });
    const name = cleanName(String(session.name));
    const id = String(session.id);
    if (!/^[\w-]{1,80}$/.test(id)) throw new HttpError(502, `${machine.name} answered with no session id`);
    this.#db
      .prepare(
        `INSERT OR REPLACE INTO remote_crews (machine_id, id, boss, name, project_id, started_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(machine.id, id, boss ?? null, name, request.projectId!, new Date().toISOString());
    this.#log(caller.id, 'session.start', `${crewId(machine.id, id)} on ${machine.name}: ${name}`);
    return { remote: { id: crewId(machine.id, id), machine: machine.name, name } };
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
  router.add(ROUTES.remoteStatus, (req) => (caller(req), remote.status()), open);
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
  return {
    module: { name: 'remote', routes: (router) => routes(remote, services, router) },
    service: remote,
  };
}
