// Bot jobs: a bot's planner (no model) says what there is to do, shub runs each as a session with headless claude.
//
// What may run, and with which rights, comes only from the bot folder's jobs.json, which no unattended run may
// write. The planner reads text strangers wrote, so of its output only listed actions and values of a strict
// character set get through: no free text ever reaches a prompt. Switching a bot's jobs on pins jobs.json, jobs/ and
// checks/; a change to any of them stops the jobs until the user switches them on again.
//
// The planner prints one JSON object per line, `key` and `lock` of the strict character set:
//   {"type":"job","action":…,"key":…,"lock"?:…,"vars"?:{…}}
//   {"type":"ask","key":…,"text":…,"url"?:<http url>}: on the desk while the planner keeps saying it.
//   {"type":"answered","key":<any>,"url":<http url>,"at":<ISO time of the answer>}: removes the questions of runs
//   that name exactly this url and are older than `at`.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { uptime } from 'node:os';
import { join, resolve } from 'node:path';
import { signal, type JobResult, type JobSpec } from './job-run.ts';
import { inHours, otherMachine, type BotFolder } from './files.ts';

export const JOBS_EVERY_MS = 2 * 60_000;
const PLAN_EVERY_MS = 10 * 60_000;
export const MAX_RUNNING = 3;
const RUN_CAP_MS = 8 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** Failed plans in a row before the user hears of it. */
const FAILS_NOTIFY = 3;
const HANDLED_MAX = 2000;
const ASKS_MAX = 50;
export const CLOSED_MAX = 50;
const TEXT_MAX = 2000;
const NAME = /^[a-z][a-z0-9_-]{0,39}$/;
/** Keys, locks and values: no spaces, no quotes, nothing that starts like a flag. */
const VALUE = /^[A-Za-z0-9#!][A-Za-z0-9._/@:#!-]{0,199}$/;
const URL_VALUE = /^https?:\/\/\S{1,500}$/;
/** With a zone: a local time would mean something else on another machine. */
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/;

/** No job may do these, whatever its jobs.json says. */
export const floorDeny = (dirs: string[]): string[] => [
  'Bash(sudo *)',
  'Bash(git push*develop*)',
  // main itself, not every branch with "main" in its name (maintenance/…).
  ...['* main', '*:main', '*/main', '*"main"', "*'main'"].flatMap((to) => [
    `Bash(git push${to})`,
    `Bash(git push${to} *)`,
  ]),
  'Bash(git push* +*)',
  'Bash(git push*--force*)',
  'Bash(shub *)',
  ...dirs.map((d) => `Edit(/${d}/**)`),
];

export interface JobAction {
  prompt: string;
  model: string;
  budget: number;
  allow: string[];
  deny: string[];
  env: Record<string, string>;
  unset: string[];
  path: string[];
  before?: string;
  after?: string;
  fail?: string;
  maxPerDay?: number;
}

export interface JobsConfig {
  plan: string;
  /** The one machine that runs them: the bots folder may be synced, what already ran is known per machine. */
  host?: string;
  /** Exit code other than 0: no new jobs, running ones are held. */
  gate?: string;
  actions: Record<string, JobAction>;
}

export interface Job {
  action: string;
  /** One state of one thing: never run twice. */
  key: string;
  /** The thing: one job at a time. */
  lock: string;
  vars: Record<string, string>;
  prompt: string;
}

export interface Ask {
  key: string;
  text: string;
  url?: string;
}

export interface Answered {
  url: string;
  /** When it was answered, in ms. */
  at: number;
}

/** Whether `said` names exactly this url: only punctuation may follow, so #note_12 is not found in #note_123. */
const names = (said: string, url: string): boolean =>
  said
    .split(url)
    .slice(1)
    .some((rest) => /^[.,;:!?)\]}>"'`*_|]*(\s|$)/.test(rest));

interface Running {
  action: string;
  key: string;
  lock: string;
  session: string;
  base: string;
  at: number;
  /** The approved gate command of this run: jobs.json may change or vanish while it runs. */
  gate?: string;
  held?: boolean;
}

export interface JobsState {
  /** The pinned config's hash while the jobs are on. */
  on?: string;
  paused: string[];
  handled: string[];
  running: Running[];
  /** Starts of the last day, for maxPerDay. */
  starts: { action: string; lock: string; at: number }[];
  /** Open questions by key: from the planner while it keeps saying them, from a run until answered. */
  asks: Record<string, Ask & { from: 'plan' | 'run'; at: string; lock?: string; told?: boolean }>;
  failed: { lock: string; session: string; at: number }[];
  /** Questions of runs the bot closed itself, newest last, for the user to look up. */
  closed?: { key: string; text: string; reason: string; at: string }[];
  /** Per action, its newest run that was not called off. `gone`: the planner no longer lists a failed one. */
  last?: Record<string, { key: string; lock: string; outcome: 'ok' | 'failed'; at: string; gone?: boolean }>;
  /** Planned, not running, yet never to start again: it ran for this state already. */
  stuck?: { action: string; lock: string; key: string }[];
  plannedAt?: number;
  planFails?: number;
  planTold?: boolean;
  pinTold?: boolean;
  /** Since when a job waits for room on this machine. */
  fullSince?: number;
  fullTold?: boolean;
}

/** A job waiting this long for room is said once: idle crew sessions hold their place until closed. */
const FULL_TELL_MS = 60 * 60_000;

const stateFile = (stateDir: string, slug: string) => join(stateDir, 'bot-jobs', `${slug}.json`);

export function readJobsState(stateDir: string, slug: string): JobsState {
  const empty: JobsState = { paused: [], handled: [], running: [], starts: [], asks: {}, failed: [] };
  try {
    return { ...empty, ...JSON.parse(readFileSync(stateFile(stateDir, slug), 'utf8')) };
  } catch {
    return empty;
  }
}

export function writeJobsState(stateDir: string, slug: string, state: JobsState): void {
  const file = stateFile(stateDir, slug);
  mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.tmp`, JSON.stringify(state), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/** Tool rules and folders; nothing that claude would read as a flag. */
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s) => typeof s === 'string' && !!s && !s.startsWith('-')) : [];
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

/** null when the bot has no jobs; throws on a jobs.json that cannot be read as one. */
export function readJobs(bot: BotFolder): JobsConfig | null {
  let raw: any;
  try {
    raw = JSON.parse(readFileSync(join(bot.dir, 'jobs.json'), 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`jobs.json: ${(err as Error).message}`);
  }
  if (!text(raw?.plan)) throw new Error('jobs.json: no "plan" command');
  const actions: JobsConfig['actions'] = {};
  for (const [name, a] of Object.entries<any>(raw.actions ?? {})) {
    if (!NAME.test(name) || !text(a?.prompt)) throw new Error(`jobs.json: action "${name}" needs a name and a prompt`);
    actions[name] = {
      prompt: a.prompt,
      model: text(a.model) ?? 'sonnet',
      budget: Number(a.budget) > 0 ? Number(a.budget) : 5,
      // Nothing listed: it may look, and do nothing else.
      allow: a.allow === undefined ? ['Read', 'Glob', 'Grep'] : strings(a.allow),
      deny: strings(a.deny),
      env: Object.fromEntries(Object.entries(a.env ?? {}).filter((e): e is [string, string] => !!text(e[1]))),
      unset: strings(a.unset),
      path: strings(a.path).map((p) => resolve(bot.dir, p)),
      before: text(a.before),
      after: text(a.after),
      fail: text(a.fail),
      ...(Number.isInteger(a.maxPerDay) && a.maxPerDay >= 0 && { maxPerDay: a.maxPerDay }),
    };
  }
  return { plan: raw.plan, host: text(raw.host), gate: text(raw.gate), actions };
}

/** What switching on agrees to: jobs.json and everything under jobs/ and checks/. */
export function pin(botDir: string): string {
  const hash = createHash('sha256');
  const add = (path: string) => {
    const stat = statSync(join(botDir, path), { throwIfNoEntry: false });
    if (stat?.isDirectory()) {
      for (const name of readdirSync(join(botDir, path)).sort()) if (name !== '__pycache__') add(`${path}/${name}`);
    } else if (stat?.isFile()) {
      hash.update(`${path}\0`).update(
        createHash('sha256')
          .update(readFileSync(join(botDir, path)))
          .digest(),
      );
    }
  };
  for (const path of ['jobs.json', 'jobs', 'checks']) add(path);
  return hash.digest('hex');
}

/** The planner's lines. What names no listed action or holds a value outside the character set is dropped. */
export function parsePlan(out: string, config: JobsConfig): { jobs: Job[]; asks: Ask[]; answered: Answered[] } {
  const jobs: Job[] = [];
  const answered: Answered[] = [];
  const asks = new Map<string, Ask>();
  for (const line of out.split('\n')) {
    let raw: any;
    try {
      raw = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof raw?.key !== 'string' || !VALUE.test(raw.key)) continue;
    const url = typeof raw.url === 'string' && URL_VALUE.test(raw.url) ? raw.url : undefined;
    if (raw.type === 'answered') {
      const at = typeof raw.at === 'string' && ISO_TIME.test(raw.at) ? Date.parse(raw.at) : NaN;
      if (url && !Number.isNaN(at)) answered.push({ url, at });
      continue;
    }
    if (raw.type === 'ask') {
      const said = text(raw.text)?.slice(0, TEXT_MAX);
      if (said && asks.size < ASKS_MAX) asks.set(raw.key, { key: raw.key, text: said, url });
      continue;
    }
    if (raw.type !== 'job' || !Object.hasOwn(config.actions, raw.action)) continue;
    const lock = raw.lock ?? raw.key;
    const vars = Object.entries<unknown>(raw.vars ?? {});
    if (typeof lock !== 'string' || !VALUE.test(lock)) continue;
    if (!vars.every(([k, v]) => NAME.test(k) && typeof v === 'string' && VALUE.test(v))) continue;
    const values = Object.fromEntries(vars) as Record<string, string>;
    let missing = false;
    const prompt = config.actions[raw.action].prompt.replace(/\{([a-z][a-z0-9_-]*)\}/g, (_, name) => {
      if (!Object.hasOwn(values, name)) missing = true;
      return values[name];
    });
    if (!missing) jobs.push({ action: raw.action, key: raw.key, lock, vars: values, prompt });
  }
  return { jobs, asks: [...asks.values()], answered };
}

/**
 * What is wrong with a bot's jobs, in German for its desk; gone by itself once fixed. Jobs the user switched off
 * are no problem.
 */
export function jobProblems(bot: BotFolder, state: JobsState, hasProject: boolean): { text: string; note: string }[] {
  if (!state.on || otherMachine(bot)) return [];
  let config: JobsConfig | null;
  try {
    config = readJobs(bot);
  } catch (err) {
    const note = `Bis die Datei wieder lesbar ist, startet nichts. Fehler: ${(err as Error).message}`;
    return [{ text: 'Die Job-Einstellungen (jobs.json) sind kaputt.', note }];
  }
  if (!config || otherMachine(config)) return [];
  const found: { text: string; note: string }[] = [];
  let pinned = '';
  try {
    pinned = pin(bot.dir);
  } catch {
    // A file that cannot be read is not what was agreed to either: the bot list must still load.
  }
  if (state.on !== pinned)
    found.push({
      text: 'Die Jobs stehen still, weil sich ihre Dateien geändert haben.',
      note: 'jobs.json, jobs/ oder checks/ ist anders als beim Einschalten. Prüfe die Änderung und schalte die Jobs im Profil des Bots (Reiter Jobs) wieder ein.',
    });
  if (!hasProject)
    found.push({
      text: 'Die Jobs sind an, aber das Projekt des Bots fehlt auf diesem Rechner.',
      note: 'Ohne Projektordner startet hier kein Job.',
    });
  if ((state.planFails ?? 0) >= FAILS_NOTIFY)
    found.push({
      text: 'Die Jobs finden keine neue Arbeit, weil die Planung fehlschlägt.',
      note: `Der Befehl "plan" aus jobs.json ist ${state.planFails}-mal in Folge abgebrochen. Die Ursache steht im Log von shub.`,
    });
  // ponytail: a planner that stops listing what a failed run had claimed takes the card along.
  for (const [action, run] of Object.entries(state.last ?? {}))
    if (run.outcome === 'failed' && !run.gone)
      found.push({
        text: `Der letzte Lauf des Jobs "${action}" für ${run.lock} ist fehlgeschlagen.`,
        note: `shub versucht denselben Stand nicht von selbst erneut. Sieh dir die Session "⚠ failed" an oder starte neu mit: shub bot retry ${bot.slug} ${run.key}`,
      });
  for (const { action, lock, key } of (state.stuck ?? []).filter((s) => !state.paused.includes(s.lock)))
    found.push({
      text: `Für ${lock} gibt es noch etwas zu tun, aber der Job "${action}" startet nicht.`,
      note: `Er lief für genau diesen Stand schon einmal, ohne dass die Arbeit verschwunden ist. Erneut starten: shub bot retry ${bot.slug} ${key}`,
    });
  return found;
}

/** A run that never did anything: free to be tried again, and not counted. */
function forget(state: JobsState, run: Running): void {
  state.handled = state.handled.filter((k) => k !== run.key);
  state.starts = state.starts.filter((s) => s.action !== run.action || s.lock !== run.lock || s.at !== run.at);
}

/** Why a planned job does not start now; null when it may. */
export function blocked(
  job: Job,
  state: JobsState,
  config: JobsConfig,
  locks: Set<string>,
  now: number,
  full: string | null = null,
): string | null {
  if (state.paused.includes(job.lock)) return 'paused';
  if (state.handled.includes(job.key)) return 'already run for this state';
  if (locks.has(job.lock)) return 'running';
  const max = config.actions[job.action].maxPerDay;
  const today = state.starts.filter((s) => s.action === job.action && s.lock === job.lock && now - s.at < DAY_MS);
  return max !== undefined && today.length >= max ? `already ${max} runs today` : full;
}

export function jobSpec(
  job: Job,
  action: JobAction,
  at: Omit<JobSpec, 'prompt' | 'flags' | 'env' | 'unset' | 'path' | 'vars' | 'before' | 'after' | 'fail' | 'timeoutMs'>,
  denied: string[],
): JobSpec {
  return {
    ...at,
    prompt: job.prompt,
    flags: [
      '--model',
      action.model,
      '--max-budget-usd',
      String(action.budget),
      // Never the user's default mode, which may skip prompts: what is not allowed here is refused.
      '--permission-mode',
      'default',
      // Without a value the flag would take the next one, and the deny list would turn into the allow list.
      ...(action.allow.length ? ['--allowedTools', ...action.allow] : []),
      '--disallowedTools',
      ...floorDeny(denied),
      ...action.deny,
    ],
    env: action.env,
    unset: action.unset,
    path: action.path,
    vars: job.vars,
    before: action.before,
    after: action.after,
    fail: action.fail,
    timeoutMs: RUN_CAP_MS,
  };
}

export interface JobsHost {
  stateDir: string;
  botsDir(): string;
  projectPath(bot: BotFolder): string | null;
  /** Why this machine takes no further session or job now; null while it does. */
  full(): string | null;
  /** A shub session that runs `argv` (plus the claude session id); its id. */
  start(bot: BotFolder, name: string, argv: string[]): Promise<string>;
  sessions: {
    exists(id: string): boolean;
    close(id: string): void;
    rename(id: string, name: string): void;
    hold(id: string): void;
  };
  notify(bot: BotFolder, message: string): void;
  /** What the desk shows may differ now. */
  changed?(): void;
}

/** A runner that never wrote its pid by then did not start. */
const START_MS = 2 * 60_000;

/** The pid and session a run's runner wrote, and whether it still runs. */
function runner(run: { base: string; at: number }, now: number): { session: string; alive: boolean } {
  try {
    const file = `${run.base}.runner`;
    const [pid, session = ''] = readFileSync(file, 'utf8').trim().split(' ');
    // From before the last boot the pid means someone else.
    if (statSync(file).mtimeMs < Date.now() - uptime() * 1000) return { session, alive: false };
    process.kill(Number(pid), 0);
    return { session, alive: true };
  } catch {
    return { session: '', alive: !existsSync(`${run.base}.runner`) && now - run.at < START_MS };
  }
}

const RUNNER = join(import.meta.dirname, 'job-run.ts');

/** Runs a command of jobs.json in the bot folder: its output, null when it failed. */
function command(line: string, cwd: string, env: Record<string, string> = {}): Promise<string | null> {
  return new Promise((done) => {
    const options = { cwd, env: { ...process.env, ...env }, timeout: 5 * 60_000, maxBuffer: 4 * 1024 * 1024 };
    execFile('sh', ['-c', line], options, (err, stdout, stderr) => {
      if (err) console.error(`shub: bot job command in ${cwd} failed: ${line}`, stderr || err.message);
      done(err ? null : String(stdout));
    });
  });
}

export class Jobs {
  #host: JobsHost;
  #busy = false;

  constructor(host: JobsHost) {
    this.#host = host;
  }

  /** One beat for every bot: collect finished runs, hold or go on by the gate, plan and start in working hours. */
  async tick(bots: BotFolder[], now = new Date()): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      for (const bot of bots) {
        try {
          this.#collect(bot, now);
          await this.#beat(bot, bots, now);
        } catch (err) {
          console.error(`shub: jobs of bot ${bot.slug}`, err);
        }
      }
    } finally {
      this.#busy = false;
    }
  }

  async #beat(bot: BotFolder, bots: BotFolder[], now: Date): Promise<void> {
    const { stateDir } = this.#host;
    const open = inHours(bot.hours, now);
    let state = readJobsState(stateDir, bot.slug);
    if (open) this.#tell(bot, state);
    await this.#brake(bot);
    state = readJobsState(stateDir, bot.slug);
    const cwd = this.#host.projectPath(bot);
    // The night, switched off and pinned elsewhere are no waiting time.
    if (!open || !state.on || otherMachine(bot)) this.#noWait(bot);
    if (!open || !cwd || !state.on || otherMachine(bot)) return;
    // Before anything of jobs.json runs: only what the user switched on.
    if (state.on !== pin(bot.dir)) {
      if (state.pinTold) return;
      writeJobsState(stateDir, bot.slug, { ...state, pinTold: true });
      return this.#host.notify(bot, 'Jobs stopped: jobs.json, jobs/ or checks/ changed. Switch them on again.');
    }
    const config = readJobs(bot);
    if (!config || otherMachine(config)) return;
    if (now.getTime() - (state.plannedAt ?? 0) < PLAN_EVERY_MS) return;
    const out = await command(config.plan, bot.dir);
    // No await between a read and its write: the user may switch off at any await.
    state = readJobsState(stateDir, bot.slug);
    state.plannedAt = now.getTime();
    if (out === null) {
      state.planFails = (state.planFails ?? 0) + 1;
      if (state.planFails >= FAILS_NOTIFY && !state.planTold) {
        state.planTold = true;
        this.#host.notify(bot, `The job planner failed ${FAILS_NOTIFY} times in a row`);
      }
      return writeJobsState(stateDir, bot.slug, state);
    }
    delete state.planFails;
    delete state.planTold;
    const plan = parsePlan(out, config);
    const kept = Object.entries(state.asks).filter(
      ([, a]) => a.from === 'run' && !plan.answered.some((d) => Date.parse(a.at) < d.at && names(a.text, d.url)),
    );
    state.asks = Object.fromEntries([
      ...kept,
      ...plan.asks.map((a) => [
        a.key,
        { ...a, from: 'plan', at: state.asks[a.key]?.at ?? now.toISOString(), told: state.asks[a.key]?.told },
      ]),
    ]);
    const planned = new Set(plan.jobs.map((j) => j.key));
    for (const run of Object.values(state.last ?? {})) run.gone = !planned.has(run.key);
    // A run that asked a question, or failed, is on the desk already.
    const said = new Set([
      ...state.running.map((r) => r.lock),
      ...state.paused,
      ...Object.values(state.last ?? {}).flatMap((r) => (r.outcome === 'failed' ? [r.lock] : [])),
    ]);
    state.stuck = plan.jobs
      .filter((j) => state.handled.includes(j.key) && !said.has(j.lock))
      .filter((j) => !Object.keys(state.asks).some((k) => k.startsWith(`run:${j.key}:`)))
      .map(({ action, lock, key }) => ({ action, lock, key }));
    writeJobsState(stateDir, bot.slug, state);
    this.#tell(bot, state);
    this.#host.changed?.();
    if (plan.jobs.length && config.gate && (await command(config.gate, bot.dir)) === null) return this.#noWait(bot);
    let waited = false;
    for (const job of plan.jobs) waited = (await this.#start(bot, bots, config, job, cwd, now)) || waited;
    if (!waited) this.#noWait(bot);
  }

  async #start(
    bot: BotFolder,
    bots: BotFolder[],
    config: JobsConfig,
    job: Job,
    cwd: string,
    now: Date,
  ): Promise<boolean> {
    const { stateDir } = this.#host;
    const running = bots.flatMap((b) => readJobsState(stateDir, b.slug).running);
    const state = readJobsState(stateDir, bot.slug);
    const locks = new Set(running.map((r) => r.lock));
    if (!state.on || running.length >= MAX_RUNNING || blocked(job, state, config, locks, now.getTime())) return false;
    // Not recorded as started, so the next plan tries it again.
    const full = this.#host.full();
    if (full) return this.#waits(bot, state, full, now.getTime());
    const dir = join(stateDir, 'bot-jobs', 'runs');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const base = join(dir, `${bot.slug}-${now.getTime().toString(36)}-${running.length}`);
    const botsDir = this.#host.botsDir();
    const denied = [...new Set([botsDir, realpathSync(botsDir), stateDir])];
    const spec = jobSpec(job, config.actions[job.action], { base, botDir: bot.dir, stateDir, cwd }, denied);
    writeFileSync(`${base}.json`, JSON.stringify(spec), { mode: 0o600 });
    const at = now.getTime();
    const { action, key, lock } = job;
    const run: Running = { action, key, lock, session: '', base, at, gate: config.gate };
    state.running.push(run);
    state.handled = [...state.handled, job.key].slice(-HANDLED_MAX);
    state.starts = [
      ...state.starts.filter((s) => now.getTime() - s.at < DAY_MS),
      { action: job.action, lock: job.lock, at: now.getTime() },
    ];
    writeJobsState(stateDir, bot.slug, state);
    let session = '';
    try {
      session = await this.#host.start(bot, `Job ${job.action} ${job.lock}`, [
        process.execPath,
        RUNNER,
        `${base}.json`,
      ]);
    } catch (err) {
      console.error(`shub: starting job ${job.key} of bot ${bot.slug}`, err);
    }
    const after = readJobsState(stateDir, bot.slug);
    const found = after.running.find((r) => r.base === base);
    if (!found) return false;
    if (session) found.session = session;
    else {
      // Never started: free to be tried again.
      after.running = after.running.filter((r) => r !== found);
      forget(after, found);
      after.last = { ...after.last, [action]: { key, lock, outcome: 'failed', at: new Date(at).toISOString() } };
    }
    writeJobsState(stateDir, bot.slug, after);
    return false;
  }

  /** No job waits for room any more: the next wait counts from its own start. */
  #noWait(bot: BotFolder): void {
    const state = readJobsState(this.#host.stateDir, bot.slug);
    if (!state.fullSince) return;
    delete state.fullSince;
    delete state.fullTold;
    writeJobsState(this.#host.stateDir, bot.slug, state);
  }

  /** True: the job waits. */
  #waits(bot: BotFolder, state: JobsState, full: string, now: number): boolean {
    if (!state.fullSince) console.log(`shub: jobs of bot ${bot.slug} wait, ${full}`);
    state.fullSince ??= now;
    const tell = !state.fullTold && now - state.fullSince >= FULL_TELL_MS;
    if (tell) state.fullTold = true;
    writeJobsState(this.#host.stateDir, bot.slug, state);
    if (tell) this.#host.notify(bot, `Jobs wait: ${full}`);
    return true;
  }

  /** Finished runs, and those whose session is gone without a word. */
  #collect(bot: BotFolder, now: Date): void {
    const { stateDir, sessions } = this.#host;
    const state = readJobsState(stateDir, bot.slug);
    if (!state.running.length && !state.failed.length) return;
    const stale = state.failed.filter((f) => now.getTime() - f.at >= DAY_MS);
    for (const run of [...state.running]) {
      const exit = (): JobResult | null => {
        try {
          return JSON.parse(readFileSync(`${run.base}.exit`, 'utf8'));
        } catch {
          return null;
        }
      };
      let result = exit();
      if (!result) {
        const { session, alive } = runner(run, now.getTime());
        run.session ||= session;
        if (alive) continue;
        // Read again: it may have written and ended in between.
        result = exit() ?? { outcome: 'failed', summary: 'ended without a result', questions: [] };
      }
      state.running.splice(state.running.indexOf(run), 1);
      const there = !!run.session && sessions.exists(run.session);
      // A real result says all that is open about its thing: older runs' questions go.
      if (result.outcome === 'ok')
        for (const [key, a] of Object.entries(state.asks)) if (a.lock === run.lock) delete state.asks[key];
      result.questions.forEach((said, i) => {
        const key = `run:${run.key}:${i}`;
        const { lock } = run;
        state.asks[key] = { key, text: said.slice(0, TEXT_MAX), from: 'run', at: now.toISOString(), lock };
      });
      if (result.outcome === 'skip') forget(state, run);
      else {
        const { key, lock } = run;
        state.last = { ...state.last, [run.action]: { key, lock, outcome: result.outcome, at: now.toISOString() } };
      }
      if (result.outcome === 'failed') {
        // Also when the session is gone: a crash of its terminal looks no different.
        if (there) {
          state.failed.push({ lock: run.lock, session: run.session, at: now.getTime() });
          sessions.rename(run.session, `⚠ failed: Job ${run.action} ${run.lock}`);
        }
        this.#host.notify(bot, `Job ${run.action} ${run.lock} failed`);
      } else {
        stale.push(...state.failed.filter((f) => f.lock === run.lock));
        if (there) sessions.close(run.session);
      }
    }
    for (const f of new Set(stale)) if (sessions.exists(f.session)) sessions.close(f.session);
    state.failed = state.failed.filter((f) => !stale.includes(f));
    writeJobsState(stateDir, bot.slug, state);
    this.#host.changed?.();
    if (inHours(bot.hours, now)) this.#tell(bot, state);
  }

  /** New questions, once each. Only that there is one: a push shows on the lock screen. */
  #tell(bot: BotFolder, state: JobsState): void {
    const fresh = Object.values(state.asks).filter((a) => !a.told);
    if (!fresh.length) return;
    for (const a of fresh) a.told = true;
    writeJobsState(this.#host.stateDir, bot.slug, state);
    this.#host.notify(bot, fresh.length === 1 ? 'A job has a question for you' : `Jobs have ${fresh.length} questions`);
  }

  /** Holds the running jobs whose gate says no, and lets them go on once it says yes. */
  async #brake(bot: BotFolder): Promise<void> {
    const { stateDir, sessions } = this.#host;
    const gates = new Set(readJobsState(stateDir, bot.slug).running.flatMap((r) => r.gate ?? []));
    const shut = new Set<string>();
    for (const gate of gates) if ((await command(gate, bot.dir)) === null) shut.add(gate);
    const state = readJobsState(stateDir, bot.slug);
    let changed = false;
    for (const run of state.running) {
      const hold = !!run.gate && shut.has(run.gate);
      if (!!run.held === hold) continue;
      try {
        signal(Number(readFileSync(`${run.base}.pid`, 'utf8')), hold ? 'SIGSTOP' : 'SIGCONT');
      } catch {
        // No claude yet (or no longer): the next beat looks again.
        continue;
      }
      run.held = hold;
      changed = true;
      if (hold && run.session) sessions.hold(run.session);
    }
    if (changed) writeJobsState(stateDir, bot.slug, state);
  }

  /** What the planner would start now and why the rest would not; writes nothing. */
  async dryRun(bot: BotFolder, bots: BotFolder[], now = new Date()) {
    const config = readJobs(bot);
    if (!config) throw new Error('this bot has no jobs.json');
    const away = [bot, config].find(otherMachine);
    if (away) throw new Error(`these jobs run on ${away.host} only`);
    const out = await command(config.plan, bot.dir, { SHUB_DRY_RUN: '1' });
    if (out === null) throw new Error('the planner failed, see the log of shub');
    const plan = parsePlan(out, config);
    const state = readJobsState(this.#host.stateDir, bot.slug);
    const locks = new Set(bots.flatMap((b) => readJobsState(this.#host.stateDir, b.slug).running).map((r) => r.lock));
    return {
      jobs: plan.jobs.map((j) => ({
        action: j.action,
        key: j.key,
        lock: j.lock,
        prompt: j.prompt,
        blocked: blocked(j, state, config, locks, now.getTime(), this.#host.full()) ?? undefined,
      })),
      asks: plan.asks,
    };
  }
}
