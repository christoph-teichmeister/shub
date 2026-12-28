// One job of a bot (jobs.ts), run inside its shub session: `node job-run.ts <spec.json> <claudeSessionId>`.
// `before` may call it off, headless claude does the work, `after` follows a clean run; what came of it goes into
// <spec.base>.exit for shub to collect. It survives a restart of shub, which only reads the files.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createWriteStream, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { createInterface } from 'node:readline';

/** `before` and `after` say "not now, try this state again later" with this exit code (EX_TEMPFAIL). */
export const SKIP = 75;

export interface JobSpec {
  /** Prefix of the run's files: .runner, .log, .pid, .exit. */
  base: string;
  botDir: string;
  stateDir: string;
  /** The project folder claude works in. */
  cwd: string;
  prompt: string;
  /** Model, budget, permission mode and tool rules. */
  flags: string[];
  /** For claude only; `before` and `after` keep the environment as it is. */
  env: Record<string, string>;
  unset: string[];
  path: string[];
  /** The planner's values as JOB_<NAME>, for `before` and `after`. */
  vars: Record<string, string>;
  before?: string;
  after?: string;
  /** A report matching this says the job could not be done. */
  fail?: string;
  timeoutMs: number;
}

export interface JobResult {
  outcome: 'ok' | 'failed' | 'skip';
  summary: string;
  questions: string[];
}

const ASK = /^[\s>*_#-]*(?:FRAGE|QUESTION|Blocker(?: for [^:\n]{1,40})?)[*_]*:[*_]*\s*(.*)$/i;

/** What the run asks the user: its `FRAGE:`, `QUESTION:` and `Blocker for …:` lines. */
export function questions(report: string): string[] {
  const lines = report.split('\n');
  return lines.flatMap((line, i) => {
    const found = ASK.exec(line);
    if (!found) return [];
    // A bare heading: the question is what follows it.
    const text = found[1].trim() || (lines.slice(i + 1).find((l) => l.trim()) ?? '').trim();
    return text ? [text] : [];
  });
}

/** A question for the user is never a failed run: it is an answer, waiting for theirs. */
export function judge(exit: number, event: any, fail?: string): JobResult & { clean: boolean } {
  const report = String(event?.result ?? '').trim();
  const asked = questions(report);
  const broken = exit !== 0 || !report || !!event?.is_error || event?.subtype !== 'success';
  const gaveUp = !!fail && new RegExp(fail, 'i').test(report);
  return {
    outcome: !asked.length && (broken || gaveUp) ? 'failed' : 'ok',
    summary: report.slice(-2000) || `claude exited with ${exit}, without a report`,
    questions: asked,
    clean: !broken && !gaveUp,
  };
}

/** Stopped by the usage gate right now. */
function stopped(pid: number): boolean {
  try {
    return execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' })
      .trim()
      .startsWith('T');
  } catch {
    return false;
  }
}

/** The process and everything it started. */
export function tree(pid: number): number[] {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=', '-o', 'ppid='], { encoding: 'utf8' })
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number));
  const all = [pid];
  for (const parent of all) for (const [child, of] of rows) if (of === parent) all.push(child);
  return all;
}

export function signal(pid: number, name: NodeJS.Signals): void {
  for (const p of tree(pid)) {
    try {
      process.kill(p, name);
    } catch {
      // already gone
    }
  }
}

function write(file: string, text: string): void {
  writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

export async function runJob(spec: JobSpec, claudeSessionId: string, env = process.env): Promise<JobResult> {
  const vars = Object.fromEntries(Object.entries(spec.vars).map(([k, v]) => [`JOB_${k.toUpperCase()}`, v]));
  const own = { ...env, ...vars, JOB_RUN: spec.base };
  const step = (command: string) =>
    spawnSync('sh', ['-c', command], { cwd: spec.botDir, env: own, encoding: 'utf8', timeout: 120_000 });
  const off = (status: number | null, out: string): JobResult => ({
    outcome: status === SKIP ? 'skip' : 'failed',
    summary: out.trim().slice(-2000) || `the command ended with ${status}`,
    questions: [],
  });

  // Says who runs this: shub takes a run whose runner is gone without a result for dead.
  write(`${spec.base}.runner`, `${process.pid} ${env.SHUB_SESSION_ID ?? ''}`);
  if (spec.before) {
    const r = step(spec.before);
    if (r.status !== 0) return off(r.status, `${r.stdout}${r.stderr}`);
  }
  const claudeEnv: NodeJS.ProcessEnv = { ...own, ...spec.env };
  claudeEnv.PATH = [...spec.path, claudeEnv.PATH].join(delimiter);
  for (const name of spec.unset) delete claudeEnv[name];
  const settings = join(spec.stateDir, 'sessions', env.SHUB_SESSION_ID ?? '', 'settings.json');
  const args = ['-p', spec.prompt, ...spec.flags, '--session-id', claudeSessionId, '--settings', settings];
  const child = spawn('claude', [...args, '--output-format', 'stream-json', '--verbose'], {
    cwd: spec.cwd,
    env: claudeEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (child.pid) write(`${spec.base}.pid`, String(child.pid));
  const log = createWriteStream(`${spec.base}.log`, { mode: 0o600 });
  // A full disk must not end the runner before it can say what happened.
  log.on('error', (err) => console.error(err.message));
  child.stderr.pipe(log, { end: false });
  let last: unknown;
  createInterface({ input: child.stdout }).on('line', (line) => {
    log.write(`${line}\n`);
    try {
      const event = JSON.parse(line);
      if (event.type === 'result') last = event;
      // So the session's terminal shows what goes on.
      for (const part of event.message?.role === 'assistant' ? event.message.content : [])
        if (part.type === 'text') console.log(part.text);
    } catch {
      // not an event
    }
  });
  // The cap counts the time it ran, not the time the usage gate held it.
  const stepMs = Math.min(60_000, spec.timeoutMs);
  let used = 0;
  const cap = setInterval(() => {
    if (stopped(child.pid!) || (used += stepMs) < spec.timeoutMs) return;
    signal(child.pid!, 'SIGKILL');
  }, stepMs);
  const exit = await new Promise<number>((resolve) => {
    child.on('error', () => resolve(127));
    child.on('close', (code) => resolve(code ?? 1));
  });
  clearInterval(cap);
  log.end();

  const { clean, ...result } = judge(exit, last, spec.fail);
  if (clean && spec.after) {
    const r = step(spec.after);
    if (r.status !== 0) {
      const failed = off(r.status, `${r.stdout}${r.stderr}`);
      // With a question for the user it stays a run that asked, not a failed one.
      if (failed.outcome === 'failed' && result.questions.length) return result;
      return { ...failed, questions: result.questions };
    }
  }
  return result;
}

if (process.argv[1] === import.meta.filename) {
  const spec = JSON.parse(readFileSync(process.argv[2], 'utf8')) as JobSpec;
  const result = await runJob(spec, process.argv[3]).catch((err): JobResult => ({
    outcome: 'failed',
    summary: String(err),
    questions: [],
  }));
  write(`${spec.base}.exit`, JSON.stringify(result));
  console.log(`\njob ${result.outcome}`);
}
