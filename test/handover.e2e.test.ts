// Session handover between two machines: two real servers (server/main.ts), each with its own config, state, Claude
// folder, tmux socket and a fake `claude`, sharing nothing but a temp sync folder. A fake `systemctl` says when a
// "machine" is shutting down. Stands in for: a crash/suspend (server killed, its sign of life gone old), the owner
// coming back, and a poweroff.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot, HandoverOffer, ProjectView, Session } from '../shared/api.ts';
import { encodeCwd } from '../server/sessions/old.ts';

const appDir = new URL('..', import.meta.url).pathname;
const root = realpathSync(mkdtempSync(join(tmpdir(), 'shub-handover-')));
const shared = join(root, 'sync');
const project = join(root, 'project');
const machines: Machine[] = [];

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  return port;
}

class Machine {
  server?: ChildProcess;
  log = '';
  token = '';
  base = '';
  readonly dir: string;
  readonly socket: string;
  readonly claude: string;

  constructor(name: string) {
    this.dir = join(root, name);
    this.socket = `shub-handover-${name}-${process.pid}`;
    this.claude = join(this.dir, 'claude-home');
    mkdirSync(join(this.dir, 'bin'), { recursive: true });
    mkdirSync(join(this.claude, 'projects', encodeCwd(project)), { recursive: true });
    const script = (file: string, text: string) => {
      writeFileSync(join(this.dir, 'bin', file), text);
      chmodSync(join(this.dir, 'bin', file), 0o755);
    };
    script('claude', '#!/bin/bash\nexec bash --norc --noprofile -i\n');
    script('notify-send', '#!/bin/sh\n');
    script('systemctl', `#!/bin/sh\ncat "${join(this.dir, 'system')}" 2>/dev/null || echo running\n`);
    machines.push(this);
  }

  async start(): Promise<void> {
    const port = await freePort();
    this.base = `http://127.0.0.1:${port}`;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      SHUB_CONFIG_DIR: join(this.dir, 'config'),
      SHUB_STATE_DIR: join(this.dir, 'state'),
      SHUB_PORT: String(port),
      SHUB_TMUX_SOCKET: this.socket,
      SHUB_SYNC_FOLDER: shared,
      CLAUDE_CONFIG_DIR: this.claude,
      DOCKER_SOCKET: join(root, 'no-docker.sock'),
      PATH: `${join(this.dir, 'bin')}:${process.env.PATH}`,
    };
    for (const key of ['SHUB_PUBLIC_URL', 'SHUB_TOKEN', 'SHUB_SESSION_ID', 'TMUX', 'TMUX_PANE']) delete env[key];
    this.server = spawn(process.execPath, [join(appDir, 'server', 'main.ts')], { cwd: appDir, env, stdio: 'pipe' });
    this.server.stdout!.on('data', (d) => (this.log += d));
    this.server.stderr!.on('data', (d) => (this.log += d));
    await this.waitFor(() => fetch(`${this.base}/api/health`).then((r) => r.ok), 'health');
    await this.signIn();
  }

  async stop(signal: NodeJS.Signals = 'SIGTERM'): Promise<void> {
    const server = this.server;
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const exited = new Promise((r) => server.once('exit', r));
    server.kill(signal);
    await exited;
  }

  async signIn(): Promise<void> {
    this.token = '';
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const boot = await this.api<{ device: { id: string } }>('POST', '/api/auth/bootstrap', {
      token: readFileSync(join(this.dir, 'state', 'token'), 'utf8').trim(),
      deviceName: 'e2e',
      publicKey: publicKey.export({ format: 'jwk' }),
    });
    const { nonce, hostId } = await this.api<{ nonce: string; hostId: string }>('POST', '/api/auth/challenge', {
      deviceId: boot.device.id,
    });
    const signature = sign('sha256', Buffer.from(`shub-login:${hostId}:${nonce}`), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    });
    const session = await this.api<{ token: string }>('POST', '/api/auth/session', {
      deviceId: boot.device.id,
      nonce,
      signature: signature.toString('base64url'),
    });
    this.token = session.token;
  }

  async api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(this.base + path, {
      method,
      headers: {
        ...(this.token && { authorization: `Bearer ${this.token}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.ok(res.ok, `${method} ${path}: ${res.status} ${await res.clone().text()}`);
    return (await res.json()) as T;
  }

  sessions = () => this.api<Session[]>('GET', '/api/sessions');
  offers = () => this.api<HandoverOffer[]>('GET', '/api/group/handovers');
  /** The session showing this conversation, if Claude is up for it here. */
  running = async (id: string) =>
    (await this.sessions()).find((s) => s.claudeSessionId === id && !['paused', 'exited'].includes(s.status));

  transcript(id: string): string {
    return join(this.claude, 'projects', encodeCwd(project), `${id}.jsonl`);
  }

  async waitFor<T>(check: () => T | Promise<T>, what: string, ms = 15_000): Promise<NonNullable<T>> {
    const until = Date.now() + ms;
    for (;;) {
      const value = await Promise.resolve()
        .then(check)
        .catch(() => undefined);
      if (value) return value as NonNullable<T>;
      if (Date.now() > until) assert.fail(`timed out waiting for ${what}\n--- server output ---\n${this.log}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

after(async () => {
  for (const m of machines) {
    await m.stop();
    try {
      execFileSync('tmux', ['-L', m.socket, 'kill-server'], { stdio: 'ignore' });
    } catch {
      // not running
    }
    rmSync(join(process.env.TMUX_TMPDIR ?? '/tmp', `tmux-${process.getuid?.() ?? 0}`, m.socket), { force: true });
  }
  rmSync(root, { recursive: true, force: true });
});

test('handover: owner gone, continue here, owner returns, shutdown release', { timeout: 400_000 }, async () => {
  mkdirSync(project, { recursive: true });
  const a = new Machine('a');
  const b = new Machine('b');
  await a.start();
  await b.start();
  const p = await a.api<ProjectView>('POST', '/api/projects', { name: 'Demo', path: project });
  await b.waitFor(
    async () => (await b.api<ProjectView[]>('GET', '/api/projects')).some((x) => x.id === p.id),
    'the project on b',
    70_000, // should arrive by the folder watch; the minute scan is the fallback
  );

  // A new project's transcript folder is watched from the next minute on; a restart does it now.
  for (const m of [a, b]) {
    await m.stop();
    await m.start();
  }

  const say = (m: Machine, id: string, text: string) =>
    writeFileSync(m.transcript(id), JSON.stringify({ type: 'user', cwd: project, text }) + '\n', { flag: 'a' });
  const open = async () => {
    const s = await a.api<Session>('POST', '/api/sessions', { kind: 'claude', projectId: p.id });
    say(a, s.claudeSessionId!, 'hello');
    await b.waitFor(() => readFileSync(b.transcript(s.claudeSessionId!), 'utf8').includes('hello'), 'the copy on b');
    return s.claudeSessionId!;
  };

  // ---------- the owner dies without a word (crash, suspend, power) ----------
  const first = await open();
  assert.deepEqual(await b.offers(), [], 'a is alive');
  await a.stop('SIGKILL'); // its tmux lives on, like a suspended machine's
  const beats = join(shared, 'hosts');
  assert.ok(readdirSync(beats).length >= 2);
  // Ten minutes pass for a.
  const owner = JSON.parse(readFileSync(join(shared, 'items', `session%3A${first}.json`), 'utf8')).body.hostId;
  writeFileSync(join(beats, `${owner}.json`), JSON.stringify({ at: new Date(Date.now() - 600_000), down: false }));
  const [offer] = await b.waitFor(async () => ((await b.offers()).length ? b.offers() : undefined), 'the offer');
  assert.equal(offer.claudeSessionId, first);
  assert.equal(offer.complete, true);
  assert.equal(await b.running(first), undefined, 'nothing starts without the click');

  await b.api('POST', '/api/group/continue', { claudeSessionId: first });
  assert.ok(await b.running(first));
  assert.deepEqual(await b.offers(), []);
  say(b, first, 'from b');

  // ---------- the owner comes back: its copy is paused, one writer ----------
  await a.start();
  await a.waitFor(async () => !(await a.running(first)), 'a to pause its copy');
  await a.waitFor(() => readFileSync(a.transcript(first), 'utf8').includes('from b'), "b's lines on a");
  const paused = (await a.sessions()).find((s) => s.claudeSessionId === first)!;
  const resumed = await fetch(`${a.base}/api/sessions/${paused.id}/resume`, {
    method: 'POST',
    headers: { authorization: `Bearer ${a.token}` },
  });
  assert.equal(resumed.status, 423, 'resume on a is refused while b runs it');
  assert.ok(await b.running(first), 'b keeps it');
  assert.ok(paused.movedTo, "a's row says where the conversation went");

  // a forks it: a copy of its own, b goes on
  const forked = await a.api<Session>('POST', '/api/sessions', {
    kind: 'claude',
    projectId: p.id,
    resumeClaudeSessionId: first,
    fork: true,
  });
  assert.ok(forked.id !== paused.id);
  await a.api('DELETE', `/api/sessions/${forked.id}`);
  assert.ok(await b.running(first), 'b keeps it after the fork');

  // a takes it back: b stops its copy
  const back = await a.api<Session>('POST', `/api/sessions/${paused.id}/resume`, { takeOver: true });
  assert.equal(back.movedTo, undefined);
  await b.waitFor(async () => !(await b.running(first)), 'b to pause its copy', 70_000);
  await b.waitFor(async () => (await b.sessions()).find((s) => s.claudeSessionId === first)?.movedTo, 'b to say so');
  assert.ok(await a.running(first));
  assert.deepEqual(await a.api('GET', '/api/group/conflicts'), []);

  // ---------- a bot has one chat across the machines ----------
  for (const m of [a, b]) {
    const dir = join(m.dir, 'config', 'bots', 'scout');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'bot.json'), JSON.stringify({ name: 'Scout', project: p.id }));
  }
  const chat = (m: Machine, id: string, text: string) =>
    writeFileSync(
      m.transcript(id),
      JSON.stringify({ type: 'user', cwd: project, timestamp: new Date().toISOString(), message: { content: text } }) +
        '\n',
      { flag: 'a' },
    );
  const scout = async (m: Machine) => (await m.api<Bot[]>('GET', '/api/bots')).find((x) => x.slug === 'scout')!;
  const bSide = await b.api<Session>('POST', '/api/bots/scout/wake');
  chat(b, bSide.claudeSessionId!, 'older, on b');
  await new Promise((r) => setTimeout(r, 20));
  const aSide = await a.api<Session>('POST', '/api/bots/scout/wake');
  chat(a, aSide.claudeSessionId!, 'newer, on a');

  const there = await b.waitFor(async () => (await scout(b)).elsewhere, 'b to see the newer chat', 70_000);
  assert.equal(there.claudeSessionId, aSide.claudeSessionId);
  await b.waitFor(async () => !(await b.running(bSide.claudeSessionId!)), 'b to put its older chat to sleep', 70_000);
  await b.waitFor(() => readFileSync(b.transcript(there.claudeSessionId), 'utf8').includes('newer'), 'the chat on b');
  const taken = await b.api<Session>('POST', '/api/sessions', {
    kind: 'claude',
    projectId: p.id,
    resumeClaudeSessionId: there.claudeSessionId,
    takeOver: true,
  });
  assert.equal(taken.id, bSide.id, "the bot's own session switches, no second one");
  assert.equal(taken.bot, 'scout');
  assert.equal(taken.otherChat?.claudeSessionId, bSide.claudeSessionId);
  assert.equal((await b.sessions()).filter((s) => s.bot === 'scout').length, 1);
  assert.equal((await scout(b)).elsewhere, undefined);
  await a.waitFor(
    async () => (await a.sessions()).find((s) => s.id === aSide.id)?.movedTo,
    'a to say it moved',
    70_000,
  );

  // ---------- poweroff: released, and the other machine takes it without a click ----------
  const second = await open();
  writeFileSync(join(a.dir, 'system'), 'stopping\n');
  await a.stop('SIGTERM');
  assert.match(a.log, /handover: stopping, machine shutdown: yes/);
  assert.match(a.log, new RegExp(`handover: released \\d+ conversations .*${second}`));
  await b.waitFor(() => b.running(second), 'b to adopt it');
  assert.match(b.log, new RegExp(`handover ${second}: adopted`));

  // b shuts down with the bot's chat open: a's bot session takes it over by itself, still the only one
  rmSync(join(a.dir, 'system'));
  await a.start();
  chat(b, aSide.claudeSessionId!, 'newest, on b');
  writeFileSync(join(b.dir, 'system'), 'stopping\n');
  await b.stop('SIGTERM');
  await a.waitFor(async () => (await a.running(aSide.claudeSessionId!))?.id === aSide.id, 'a to adopt the bot', 70_000);
  assert.equal((await a.sessions()).filter((s) => s.bot === 'scout').length, 1);
});
