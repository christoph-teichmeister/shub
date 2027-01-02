// End to end: the real server/main.ts as a child process, with temp config/state dirs, its own tmux socket
// (shub-e2e-<pid>) and a fake `claude` on PATH. Never touches the default tmux server, ~/.claude or Docker.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
import type { Bot, Approval, ProjectView, Session } from '../shared/api.ts';

const appDir = new URL('..', import.meta.url).pathname;
const root = mkdtempSync(join(tmpdir(), 'shub-e2e-'));
const dirs = {
  config: join(root, 'config'),
  state: join(root, 'state'),
  bin: join(root, 'bin'),
  out: join(root, 'out'),
  project: join(root, 'project'),
  claude: join(root, 'claude-home'),
};
const socket = `shub-e2e-${process.pid}`;
let server: ChildProcess;
let base = '';
let browserToken = ''; // the host browser's device token
let log = '';

// Fake claude: records its argv and the session token, then idles as a plain interactive shell.
const FAKE_CLAUDE = `#!/bin/bash
echo "$*" > "$SHUB_E2E_OUT/$SHUB_SESSION_ID.args"
printf '%s' "$SHUB_TOKEN" > "$SHUB_E2E_OUT/$SHUB_SESSION_ID.token"
exec bash --norc --noprofile -i
`;

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  return port;
}

async function waitFor<T>(check: () => T | Promise<T>, what: string, ms = 10_000): Promise<NonNullable<T>> {
  const until = Date.now() + ms;
  for (;;) {
    const value = await Promise.resolve(check()).catch(() => undefined);
    if (value) return value as NonNullable<T>;
    if (Date.now() > until) assert.fail(`timed out waiting for ${what}\n--- server output ---\n${log}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function api(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(base + path, {
    method,
    headers: {
      ...(browserToken && !headers.authorization && { authorization: `Bearer ${browserToken}` }),
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function json<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  const res = await api(method, path, body, headers);
  assert.ok(res.ok, `${method} ${path}: ${res.status} ${await res.clone().text()}`);
  return (await res.json()) as T;
}

const session = async (id: string) => (await json<Session[]>('GET', '/api/sessions')).find((s) => s.id === id);
const tmuxHas = (name: string): boolean => {
  try {
    execFileSync('tmux', ['-L', socket, 'has-session', '-t', `=${name}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

before(async () => {
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dirs.bin, 'claude'), FAKE_CLAUDE);
  chmodSync(join(dirs.bin, 'claude'), 0o755);
  // Shadow the real notify-send: the test server must not pop desktop notifications on the dev's screen.
  writeFileSync(join(dirs.bin, 'notify-send'), '#!/bin/sh\n');
  chmodSync(join(dirs.bin, 'notify-send'), 0o755);
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SHUB_CONFIG_DIR: dirs.config,
    SHUB_STATE_DIR: dirs.state,
    SHUB_PORT: String(port),
    SHUB_TMUX_SOCKET: socket,
    SHUB_E2E_OUT: dirs.out,
    CLAUDE_CONFIG_DIR: dirs.claude,
    DOCKER_SOCKET: join(root, 'no-docker.sock'),
    PATH: `${dirs.bin}:${process.env.PATH}`,
  };
  // This suite may itself run inside a shub session: its token and id must not reach the test server's shells.
  for (const key of ['SHUB_PUBLIC_URL', 'SHUB_TOKEN', 'SHUB_SESSION_ID', 'TMUX', 'TMUX_PANE']) delete env[key];
  server = spawn(process.execPath, [join(appDir, 'server', 'main.ts')], { cwd: appDir, env, stdio: 'pipe' });
  server.stdout!.on('data', (d) => (log += d));
  server.stderr!.on('data', (d) => (log += d));
  await waitFor(() => fetch(`${base}/api/health`).then((r) => r.ok), 'server health');
});

after(async () => {
  if (server.exitCode === null) {
    const exited = new Promise((r) => server.once('exit', r));
    server.kill('SIGTERM');
    await exited;
  }
  // Only this test's tmux server; kill-server leaves the socket file behind.
  try {
    execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' });
  } catch {
    // not running
  }
  const uid = process.getuid?.() ?? 0;
  rmSync(join(process.env.TMUX_TMPDIR ?? '/tmp', `tmux-${uid}`, socket), { force: true });
  rmSync(root, { recursive: true, force: true });
});

test('health, bootstrap login, project, session, terminal, hooks, close', { timeout: 60_000 }, async () => {
  const health = await json<{ ok: boolean; apiVersion: number }>('GET', '/api/health');
  assert.equal(health.ok, true);
  assert.equal((await api('GET', '/api/sessions')).status, 401, 'login required');

  // Bootstrap the first browser with the token file the server created, then sign in by key.
  const token = readFileSync(join(dirs.state, 'token'), 'utf8').trim();
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  assert.equal((await api('POST', '/api/auth/bootstrap', { token: 'wrong', publicKey: jwk })).status, 401);
  const boot = await json<{ device: { id: string } }>('POST', '/api/auth/bootstrap', {
    token,
    deviceName: 'e2e',
    publicKey: jwk,
  });
  const { nonce, hostId } = await json<{ nonce: string; hostId: string }>('POST', '/api/auth/challenge', {
    deviceId: boot.device.id,
  });
  const signature = sign('sha256', Buffer.from(`shub-login:${hostId}:${nonce}`), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  browserToken = (
    await json<{ token: string }>('POST', '/api/auth/session', {
      deviceId: boot.device.id,
      nonce,
      signature: signature.toString('base64url'),
    })
  ).token;
  const me = await json<{ caller: { kind: string; deviceId?: string } }>('GET', '/api/auth/me');
  assert.equal(me.caller.kind, 'user');
  assert.ok(me.caller.deviceId);

  const project = await json<ProjectView>('POST', '/api/projects', { name: 'E2E', path: dirs.project });
  assert.equal(project.path, dirs.project);
  assert.deepEqual(await json('GET', `/api/projects/${project.id}/worktrees`), [], 'not a git repo');
  const outside = { kind: 'claude', projectId: project.id, cwd: dirs.state };
  assert.equal((await api('POST', '/api/sessions', outside)).status, 400, 'cwd must be a worktree of the project');

  const started = await json<Session>('POST', '/api/sessions', { kind: 'claude', projectId: project.id });
  assert.equal(started.status, 'new');
  assert.ok(tmuxHas(`shub-${started.id}`));
  const tokenFile = join(dirs.out, `${started.id}.token`);
  const sessionToken = await waitFor(() => existsSync(tokenFile) && readFileSync(tokenFile, 'utf8'), 'fake claude');
  const args = readFileSync(join(dirs.out, `${started.id}.args`), 'utf8');
  assert.match(
    args,
    new RegExp(
      `--session-id ${started.claudeSessionId} --settings \\S+ --append-system-prompt .*shub-run.* --permission-mode default`,
    ),
  );
  const settings = JSON.parse(readFileSync(join(dirs.state, 'sessions', started.id, 'settings.json'), 'utf8'));
  assert.ok(settings.permissions.deny.includes(`Read(/${dirs.state}/token)`));

  // Terminal WebSocket: what we type comes back through tmux.
  const ws = new WebSocket(`${base.replace('http', 'ws')}/api/terminals/${started.id}?cols=100&rows=30`, [
    'shub',
    `bearer.${browserToken}`,
  ]);
  let seen = '';
  ws.on('message', (d) => (seen += d.toString()));
  await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
  await waitFor(() => seen.includes('\u001b['), 'tmux screen');
  ws.send('echo e2e$((40+2))\r');
  await waitFor(() => seen.includes('e2e42'), 'echo over the terminal');
  ws.close();

  // A pasted file is streamed from the request to <stateDir>/pastes.
  const pasted = await fetch(`${base}/api/sessions/${started.id}/paste`, {
    method: 'POST',
    headers: { authorization: `Bearer ${browserToken}`, 'content-type': 'image/png' },
    body: 'png',
  });
  const { path } = (await pasted.json()) as { path: string };
  assert.ok(path.startsWith(join(dirs.state, 'pastes')) && readFileSync(path, 'utf8') === 'png');

  // Hooks with the session's own token move the status.
  const bearer = { authorization: `Bearer ${sessionToken}` };
  const pane = { kind: 'shell', parentId: started.id, cwd: dirs.state };
  assert.equal((await api('POST', '/api/sessions', pane, bearer)).status, 400, "a session's pane stays in the project");
  await json('POST', '/api/hooks/UserPromptSubmit', { prompt: 'hi' }, bearer);
  assert.equal((await session(started.id))?.status, 'working');
  await json('POST', '/api/hooks/Stop', { stop_hook_active: false }, bearer);
  const cleared = '7f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';
  await json('POST', '/api/hooks/SessionStart', { source: 'clear', session_id: cleared }, bearer);
  assert.equal((await api('POST', '/api/hooks/Stop', {}, { authorization: 'Bearer nope' })).status, 401);
  const after = await session(started.id);
  assert.equal(after?.status, 'your-turn');
  assert.equal(after?.claudeSessionId, cleared, '/clear moved the Claude session id');

  // Close: a session closes itself directly and another one after your OK; you close any.
  const other = await json<Session>('POST', '/api/sessions', { kind: 'claude', projectId: project.id });
  // Rename follows the same rule (`shub session rename` from inside a skill).
  assert.equal((await api('PATCH', `/api/sessions/${other.id}`, { name: 'x' }, bearer)).status, 403);
  assert.equal((await json<Session>('PATCH', `/api/sessions/${started.id}`, { name: ' Mine ' }, bearer)).name, 'Mine');
  const closeOther = () => json<{ approval: Approval }>('DELETE', `/api/sessions/${other.id}`, undefined, bearer);
  const rejected = await closeOther();
  assert.equal(rejected.approval.action, 'session.close');
  await json('POST', `/api/approvals/${rejected.approval.id}`, { approve: false });
  assert.ok(await session(other.id), 'a rejected close keeps the session');
  const approved = await closeOther();
  await json('POST', `/api/approvals/${approved.approval.id}`, { approve: true });
  await waitFor(async () => (await session(other.id)) === undefined, 'the approved close');
  const last = await json<Session>('POST', '/api/sessions', { kind: 'claude', projectId: project.id });
  await json('DELETE', `/api/sessions/${last.id}`);
  assert.equal(await session(last.id), undefined);
  // Closing itself: tmux session gone, token revoked.
  await json('DELETE', `/api/sessions/${started.id}`, undefined, bearer);
  assert.equal(await session(started.id), undefined);
  assert.ok(!tmuxHas(`shub-${started.id}`));
  assert.equal((await api('POST', '/api/hooks/Stop', {}, bearer)).status, 401, 'session token revoked');
});

test('a terminal tab starts Claude in the folder it was cd-ed to, inside the project only', async () => {
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'web'), { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  const project = await json<ProjectView>('POST', '/api/projects', { name: 'Repo', path: repo });

  const shell = await json<Session>('POST', '/api/sessions', { kind: 'shell', projectId: project.id });
  assert.equal(shell.cwd, repo, 'a terminal tab opens in the project folder');
  assert.equal(shell.name, 'Terminal 1');
  const cd = async (dir: string) => {
    await json('POST', `/api/sessions/${shell.id}/keys`, { keys: [`cd ${dir}`, 'Enter'] });
    await waitFor(
      () =>
        execFileSync(
          'tmux',
          ['-L', socket, 'display-message', '-p', '-t', `=shub-${shell.id}:`, '#{pane_current_path}'],
          {
            encoding: 'utf8',
          },
        ).trim() === dir,
      `shell in ${dir}`,
    );
  };

  await cd(join(repo, 'web'));
  const claude = await json<Session>('POST', `/api/sessions/${shell.id}/claude-here`);
  assert.equal(claude.kind, 'claude');
  assert.equal(claude.projectId, project.id);
  assert.equal(claude.cwd, join(repo, 'web'));

  // Bare `claude` typed in the terminal goes through `shub claude`.
  await cd(repo);
  await json('POST', `/api/sessions/${shell.id}/keys`, { keys: ['claude', 'Enter'] });
  const typed = await waitFor(
    async () =>
      (await json<Session[]>('GET', '/api/sessions')).find(
        (s) => s.kind === 'claude' && s.projectId === project.id && s.cwd === repo,
      ),
    'claude typed in the terminal',
  );
  await json('DELETE', `/api/sessions/${typed.id}`);

  // `claude "a prompt"` too, with that prompt (it names the session).
  await json('POST', `/api/sessions/${shell.id}/keys`, { keys: ['claude "fix the login bug"', 'Enter'] });
  const prompted = await waitFor(
    async () =>
      (await json<Session[]>('GET', '/api/sessions')).find(
        (s) => s.kind === 'claude' && s.projectId === project.id && s.name === 'fix the login bug',
      ),
    'claude "prompt" typed in the terminal',
  );
  assert.equal(prompted.cwd, repo);
  await json('DELETE', `/api/sessions/${prompted.id}`);
  assert.equal(
    (await api('POST', `/api/sessions/${shell.id}/claude-here`, { prompt: 42 })).status,
    400,
    'prompt must be a string',
  );

  await cd(dirs.state);
  assert.equal((await api('POST', `/api/sessions/${shell.id}/claude-here`)).status, 400, 'outside the project');
  assert.equal((await api('POST', `/api/sessions/${claude.id}/claude-here`)).status, 404, 'terminals only');
  await json('DELETE', `/api/sessions/${claude.id}`);
  await json('DELETE', `/api/sessions/${shell.id}`);
});

test("terminal links open Markdown drafts from Claude's scratchpad, not other files in tmp", async () => {
  const scratch = join(tmpdir(), `claude-${process.getuid?.()}`, `shub-e2e-${process.pid}`, 'scratchpad');
  mkdirSync(scratch, { recursive: true });
  try {
    const draft = join(scratch, '1968-description.md');
    writeFileSync(draft, '# Draft\n');
    const link = await json<{ file: string; url: string | null }>(
      'GET',
      `/api/markdown-link?path=${encodeURIComponent(draft)}`,
    );
    assert.equal(link.file, draft);
    assert.equal(link.url, null, 'no KB app URL for a scratchpad file');
    const note = await json<{ text: string }>('GET', `/api/note-file?path=${encodeURIComponent(link.file)}`);
    assert.equal(note.text, '# Draft\n');

    const outside = join(root, 'other.md');
    writeFileSync(outside, 'x');
    assert.equal((await api('GET', `/api/markdown-link?path=${encodeURIComponent(outside)}`)).status, 404);
    assert.equal((await api('GET', `/api/note-file?path=${encodeURIComponent(outside)}`)).status, 404);
  } finally {
    rmSync(join(scratch, '..'), { recursive: true, force: true });
  }
});

test('a session writes its own "your turn" list with the CLI, not another one', async () => {
  const dir = join(root, 'todo');
  mkdirSync(dir);
  const project = await json<ProjectView>('POST', '/api/projects', { name: 'Todo', path: dir });
  const start = () => json<Session>('POST', '/api/sessions', { kind: 'claude', projectId: project.id });
  const [own, other] = [await start(), await start()];
  const tokenFile = join(dirs.out, `${own.id}.token`);
  const token = await waitFor(() => existsSync(tokenFile) && readFileSync(tokenFile, 'utf8'), 'fake claude');
  const env = { ...process.env, SHUB_URL: base, SHUB_TOKEN: String(token), SHUB_SESSION_ID: own.id };
  const cli = async (...args: string[]) => {
    const argv = [join(appDir, 'cli', 'shub.ts'), 'session', 'todo', ...args];
    return promisify(execFile)(process.execPath, argv, { env }).then(
      () => 0,
      () => 1,
    );
  };
  assert.equal(await cli('Review MR !5', '  Pick a name  '), 0);
  assert.deepEqual((await session(own.id))?.todos, ['Review MR !5', 'Pick a name']);
  assert.notEqual(await cli(), 0, 'no text and no --clear keeps the list');
  assert.notEqual(await cli('x', '--id', other.id), 0, "another session's list");
  assert.equal((await api('PUT', `/api/sessions/${own.id}/todos`, { todos: [1] })).status, 400);
  assert.equal(await cli('--clear'), 0);
  assert.deepEqual((await session(own.id))?.todos, []);
  for (const s of [own, other]) await json('DELETE', `/api/sessions/${s.id}`);
});

test('bot fresh start: the new session is there at once, the old one hands off and is closed', async () => {
  const dir = join(root, 'botproject');
  mkdirSync(dir);
  const project = await json<ProjectView>('POST', '/api/projects', { name: 'Botty', path: dir });
  const botDir = join(dirs.config, 'bots', 'ada');
  mkdirSync(join(botDir, 'memory'), { recursive: true });
  writeFileSync(join(botDir, 'bot.json'), JSON.stringify({ name: 'Ada', project: project.id }));

  const old = await json<Session>('POST', '/api/bots/ada/wake');
  const hook = async (id: string, event: string, body: object = {}) => {
    const tokenFile = join(dirs.out, `${id}.token`);
    const token = await waitFor(() => existsSync(tokenFile) && readFileSync(tokenFile, 'utf8'), 'fake claude');
    await json('POST', `/api/hooks/${event}`, body, { authorization: `Bearer ${token}` });
  };
  await hook(old.id, 'UserPromptSubmit', { prompt: 'hi' });
  await hook(old.id, 'Stop');

  const next = await json<Session>('POST', '/api/bots/ada/fresh');
  assert.notEqual(next.id, old.id);
  assert.equal((await json<Session>('POST', '/api/bots/ada/wake')).id, next.id);
  // What the new session's hook prints along with a message.
  const settings = JSON.parse(readFileSync(join(dirs.state, 'sessions', next.id, 'settings.json'), 'utf8'));
  const command = settings.hooks.UserPromptSubmit.at(-1).hooks[0].command;
  const said = () => execFileSync('sh', ['-c', command]).toString();
  assert.match(said(), /still writing/);

  // The old one answers the handoff request.
  const transcripts = join(dirs.claude, 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(transcripts, { recursive: true });
  const asked = {
    type: 'user',
    uuid: 'u1',
    message: { role: 'user', content: 'Fresh start: your session will be replaced. Save' },
  };
  writeFileSync(join(transcripts, `${old.claudeSessionId}.jsonl`), `${JSON.stringify(asked)}\n`);
  await hook(old.id, 'UserPromptSubmit', { prompt: 'Fresh start' });
  writeFileSync(join(botDir, 'memory', 'handoff.md'), 'we were at the release');
  await hook(old.id, 'Stop');
  await waitFor(async () => !(await session(old.id)) || (await session(old.id))!.status === 'exited', 'old closed');
  assert.ok(!tmuxHas(`shub-${old.id}`));
  assert.match(said(), /we were at the release/);
  // The chat box: the bot list has the message at once, though no transcript line exists yet.
  await json('POST', `/api/sessions/${next.id}/paste`, { text: 'are you there?', submit: true });
  const [ada] = await json<Bot[]>('GET', '/api/bots');
  assert.deepEqual([ada.last?.text, ada.last?.own], ['are you there?', true]);
  await json('DELETE', `/api/sessions/${next.id}`);
});

test('session start --resume runs claude --resume in the worktree the conversation belongs to', async () => {
  const repo = join(root, 'resume-repo');
  const tree = join(root, 'resume-wt');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { env, stdio: 'ignore' });
  git('init', '-q');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x', '--allow-empty');
  git('worktree', 'add', '-q', '-b', 'b', tree);
  const id = '3f59675d-6a39-4d55-9f7e-0c6a1d2c3b4a';
  const folder = join(dirs.claude, 'projects', tree.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(folder, { recursive: true });
  const said = { type: 'user', cwd: tree, message: { content: 'fix it' } };
  writeFileSync(join(folder, `${id}.jsonl`), JSON.stringify(said));

  const project = await json<ProjectView>('POST', '/api/projects', { name: 'Resume', path: repo });
  const old = await json<{ worktree?: string }[]>('GET', `/api/projects/${project.id}/old-sessions`);
  assert.equal(old[0]?.worktree, 'resume-wt');

  const cli = (resume: string) =>
    promisify(execFile)(
      process.execPath,
      [join(appDir, 'cli', 'shub.ts'), 'session', 'start', project.id, '--resume', resume, '--json'],
      { env: { ...env, SHUB_URL: base, SHUB_TOKEN: readFileSync(join(dirs.state, 'token'), 'utf8').trim() } },
    );
  const before = (await json<Session[]>('GET', '/api/sessions')).length;
  await assert.rejects(cli('1b0e4c2a-6a39-4d55-9f7e-0c6a1d2c3b4a'), /no such conversation/);
  assert.equal((await json<Session[]>('GET', '/api/sessions')).length, before);
  const started = JSON.parse((await cli(id)).stdout) as Session;
  assert.equal(started.cwd, tree);
  const args = join(dirs.out, `${started.id}.args`);
  const argv = await waitFor(() => existsSync(args) && readFileSync(args, 'utf8'), 'fake claude');
  assert.match(String(argv), new RegExp(`--resume ${id}`));
});
