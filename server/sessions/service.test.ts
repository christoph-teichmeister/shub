// Runs real tmux on a test-only socket (shub-test-<pid>) with bash instead of claude; kills only that server.
import { noteFile } from '../bots/files.ts';
import { after, before, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostname, homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { WebSocket } from 'ws';
import type { Config, Project, ServerEvent } from '../../shared/api.ts';
import { HttpError } from '../api/router.ts';
import { installUpgrades } from '../api/upgrade.ts';
import { EventBus, type Context } from '../context.ts';
import type { Services } from '../services.ts';
import { CHILD_MIGRATIONS, childRows, recordChildren } from '../projects/children.ts';
import { GroupStore } from '../group/index.ts';
import { openState } from '../state/index.ts';
import type { LaunchSpec } from './launch.ts';
import { encodeCwd } from './old.ts';
import { prunePastes, SessionsService, sessionPath, tmuxName } from './service.ts';
import { attachTerminals } from './terminal.ts';
import type { CheckResult } from './waitcheck.ts';
import type { TurnVerdict } from './turncheck.ts';

const root = mkdtempSync(join(tmpdir(), 'shub-sessions-'));
const projectDir = join(root, 'proj');
mkdirSync(projectDir);
const project: Project = {
  id: 'p1',
  name: 'One',
  path: projectDir,
  group: 'g',
  visibility: 'pinned',
  order: 0,
  icon: { kind: 'auto' },
  buttons: [
    { id: 'rev', label: 'Review', skill: '/review', ask: 'text', confirm: false, permissionMode: 'acceptEdits' },
  ],
};
const ctx: Context = {
  paths: {
    configDir: join(root, 'config'),
    stateDir: join(root, 'state'),
    dataDir: join(root, 'data'),
    appDir: process.cwd(),
  },
  host: '127.0.0.1',
  port: 1,
  tmuxSocket: `shub-test-${process.pid}`,
  bus: new EventBus(),
};
const events: ServerEvent[] = [];
ctx.bus.on((e) => events.push(e));
const issued: string[] = [];
const revoked: string[] = [];
const launches: LaunchSpec[] = [];
const state = openState(ctx.paths.stateDir);
let defaultPermissionMode: Config['defaultPermissionMode'] = 'default';
let sessionLimit: number | undefined;
const services = {
  state,
  group: new GroupStore(state.db, state.migrate),
  config: {
    get: () => ({ projects: [project], defaultPermissionMode, sessionLimit }) as unknown as Config,
    project: (id: string) => (id === 'p1' ? project : undefined),
  },
  auth: {
    issueClientToken: () => (issued.push(`tok-${issued.length + 1}`), issued.at(-1)!),
    revokeClientToken: (t: string) => revoked.push(t),
  },
  permissions: { log: () => ({}) },
  notify: {
    needsYou: (s: { id: string }, text: string) => notified.push(`${s.id}: ${text}`),
    yourTurn: (s: { id: string }) => notified.push(`${s.id}: your turn`),
  },
} as unknown as Services;
const notified: string[] = [];
/** The next this many claude checks fail (the tests have no claude of their own). */
let claudeMissing = 0;
let checkAnswer: CheckResult | null = null;
let turnVerdict: TurnVerdict | null = null;
let shellsAlive = 0;
let inputEmpty = true;
const checks: string[] = [];
const svc = new SessionsService(ctx, services, {
  restoreGapMs: 300,
  startedGapMs: 50,
  checkClaude: async () => {
    if (claudeMissing > 0) {
      claudeMissing--;
      throw new HttpError(503, 'Claude Code not found');
    }
  },
  launcher: (spec) => (launches.push(spec), ['bash', '--norc', '--noprofile']),
  titler: async (prompt) => (prompt === 'do the thing' ? 'Thing Doing' : null),
  mrLookup: async (ref) =>
    ref.number === 5 ? { title: 'Fix login', mine: false } : { title: '#12: Own work', mine: true },
  waitChecker: async (check) => (checks.push(check), checkAnswer),
  turnChecker: async () => turnVerdict,
  liveShells: () => shellsAlive,
  inputEmpty: () => inputEmpty,
});

async function waitFor(check: () => boolean, what: string, ms = 5000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
const pane = (id: string): string => svc.tmux.run(['capture-pane', '-p', '-t', `=${tmuxName(id)}:`]);

before(() => svc.init());
after(() => {
  svc.stop();
  svc.tmux.killServer();
  // kill-server leaves the socket file behind.
  const uid = process.getuid?.() ?? 0;
  rmSync(join(process.env.TMUX_TMPDIR ?? '/tmp', `tmux-${uid}`, ctx.tmuxSocket), { force: true });
  state.db.close();
  rmSync(root, { recursive: true, force: true });
});

test('button start: id, name, mode, prompt, env token', async () => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1', buttonId: 'rev', input: '#7' }, 'chris');
  assert.equal(s.id, 'p1-1');
  assert.equal(s.name, 'Review #7');
  assert.equal(s.permissionMode, 'acceptEdits');
  assert.equal(s.status, 'working');
  assert.equal(launches.at(-1)?.prompt, '/review #7');
  assert.ok(existsSync(join(ctx.paths.stateDir, 'sessions', 'p1-1', 'settings.json')));
  svc.sendKeys('p1-1', ['echo T=$SHUB_TOKEN:$SHUB_SESSION_ID', 'Enter']);
  await waitFor(() => pane('p1-1').includes('T=tok-1:p1-1'), 'token in env');
});

test('paste text and files', async () => {
  svc.pasteText('p1-1', 'hello paste');
  await waitFor(() => pane('p1-1').includes('hello paste'), 'pasted text');
  const body = (...chunks: string[]) => Readable.from(chunks.map((c) => Buffer.from(c)));
  const file = await svc.pasteFile('p1-1', 'image/png', body('p', 'ng'));
  assert.ok(file.startsWith(join(ctx.paths.stateDir, 'pastes')) && file.endsWith('.png') && existsSync(file));
  assert.equal(readFileSync(file, 'utf8'), 'png', 'streamed to disk chunk by chunk');
  await waitFor(() => pane('p1-1').replace(/\n/g, '').includes(file), 'pasted path');
  assert.ok((await svc.pasteFile('p1-1', 'video/mp4', body('mp4'), 'clip.MP4')).endsWith('.mp4'));
  assert.ok((await svc.pasteFile('p1-1', '', body('x'), 'a.sh;rm -rf')).endsWith('.bin'));
  await assert.rejects(svc.pasteFile('p1-1', 'image/png', body()), /1 byte to 500 MB/);
  assert.equal(readdirSync(join(ctx.paths.stateDir, 'pastes')).length, 3, 'an empty paste leaves no file');
  assert.throws(() => svc.sendKeys('p1-1', ['x'.repeat(2001)]), /keys must be/);
  svc.sendKeys('p1-1', ['C-c']);
  await waitFor(() => pane('p1-1').trimEnd().endsWith('$'), 'fresh prompt after C-c');
});

test('pasted files older than a week are deleted on start', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'shub-pastes-')), 'pastes');
  mkdirSync(dir);
  const [old, fresh] = [join(dir, 'old.png'), join(dir, 'fresh.png')];
  writeFileSync(old, 'x');
  writeFileSync(fresh, 'x');
  const eightDaysAgo = (Date.now() - 8 * 24 * 3600_000) / 1000;
  utimesSync(old, eightDaysAgo, eightDaysAgo);
  prunePastes(dirname(dir));
  assert.deepEqual(readdirSync(dir), ['fresh.png']);
  prunePastes(join(dir, 'missing')); // nothing pasted yet
  rmSync(dirname(dir), { recursive: true, force: true });
});

test('terminal websocket pipes bytes both ways', async () => {
  const server: Server = createServer();
  installUpgrades(
    server,
    () => null,
    () => ({ kind: 'user', id: 'chris', rights: [] }),
  );
  attachTerminals(server, svc);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const ws = new WebSocket(
    `ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/terminals/p1-1?cols=100&rows=30`,
  );
  let seen = '';
  ws.on('message', (d) => (seen += d.toString()));
  await new Promise((r) => ws.on('open', r));
  ws.send('\u0000' + JSON.stringify({ type: 'resize', cols: 90, rows: 25 }));
  // tmux flushes input typed before its client is up, so wait for the first screen.
  await waitFor(() => seen.includes('\u001b['), 'tmux screen');
  ws.send('echo ws$((40+2))\r');
  await waitFor(() => seen.includes('ws42'), 'output over websocket');
  ws.close();
  server.close();
});

test('shells belong to their parent and close with it', async () => {
  const sh = await svc.start({ kind: 'shell', projectId: null, parentId: 'p1-1' }, 'chris');
  assert.equal(sh.id, 'p1-sh1');
  assert.equal(sh.cwd, projectDir);
  assert.equal(sh.status, 'your-turn');
  svc.close('p1-1', 'chris');
  assert.equal(svc.get('p1-1')?.status, 'exited');
  assert.equal(svc.get('p1-sh1')?.status, 'exited');
  assert.ok(!svc.tmux.has(tmuxName('p1-sh1')));
  assert.deepEqual(revoked, ['tok-1']);
  assert.equal(events.filter((e) => e.type === 'session.closed').length, 2);
});

test('pause and resume', async () => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1', prompt: 'do the thing' }, 'session:x');
  assert.equal(s.id, 'p1-2');
  assert.equal(s.permissionMode, 'default');
  assert.equal(s.booting, true, 'a new session boots until SessionStart too');
  assert.equal(s.name, 'do the thing', 'first words until the title arrives');
  await new Promise((r) => setImmediate(r));
  assert.equal(svc.get(s.id)?.name, 'Thing Doing');
  svc.pause(s.id, 'chris');
  assert.equal(svc.get(s.id)?.status, 'paused');
  assert.ok(!svc.tmux.has(tmuxName(s.id)));
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(root, 'claude-resume');
  try {
    svc.resume(s.id, 'chris');
    assert.equal(svc.get(s.id)?.booting, true, 'booting until SessionStart');
    svc.started(s.id);
    assert.equal(svc.get(s.id)?.booting, false);
    assert.equal(svc.get(s.id)?.bootSlow, false);
    assert.equal(launches.at(-1)?.resume, false, 'no transcript yet: starts fresh with the same id');
    assert.equal(launches.at(-1)?.claudeSessionId, s.claudeSessionId);
    const dir = join(root, 'claude-resume', 'projects', encodeCwd(s.cwd));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${s.claudeSessionId}.jsonl`), '{}');
    svc.pause(s.id, 'chris');
    svc.resume(s.id, 'chris');
    assert.equal(launches.at(-1)?.resume, true);
    assert.ok(svc.tmux.has(tmuxName(s.id)));

    // Claude moved into a worktree: the transcript lives under the worktree's folder, so it resumes there.
    rmSync(join(dir, `${s.claudeSessionId}.jsonl`));
    const worktree = join(s.cwd, '.claude', 'worktrees', 'w1');
    mkdirSync(worktree, { recursive: true });
    const wtDir = join(root, 'claude-resume', 'projects', encodeCwd(worktree));
    mkdirSync(wtDir, { recursive: true });
    const lines = [s.cwd, worktree, join(worktree, 'sub')].map((cwd) => JSON.stringify({ cwd }));
    writeFileSync(join(wtDir, `${s.claudeSessionId}.jsonl`), lines.join('\n'));
    svc.pause(s.id, 'chris');
    svc.resume(s.id, 'chris');
    assert.equal(launches.at(-1)?.resume, true);
    assert.equal(svc.get(s.id)?.cwd, worktree);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  }
});

test('a Claude that never reports SessionStart: boot ends on the cap, marked slow, a late start clears it', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
    assert.equal(svc.get(s.id)?.booting, true);
    mock.timers.tick(8_000);
    assert.equal(svc.get(s.id)?.booting, false);
    assert.equal(svc.get(s.id)?.bootSlow, true);
    svc.started(s.id);
    assert.equal(svc.get(s.id)?.bootSlow, false);
    svc.close(s.id, 'chris');
  } finally {
    mock.timers.reset();
  }
});

test('sessionLimit refuses a crew session over it, never your own start', async () => {
  const request = { kind: 'claude', projectId: 'p1' } as const;
  const open = svc.list().length;
  assert.equal(svc.full(), null, 'no limit by default');
  const crew = await svc.start(request, 'session:x');
  try {
    sessionLimit = 1;
    await assert.rejects(svc.start(request, 'session:x'), { status: 429, message: /session limit/ });
    svc.close((await svc.start(request, 'chris')).id, 'chris');
  } finally {
    sessionLimit = undefined;
    svc.close(crew.id, 'chris');
  }
  assert.equal(svc.list().length, open);
});

test('a session whose process exits is marked exited', async () => {
  svc.sendKeys('p1-2', ['exit', 'Enter']);
  await waitFor(() => !svc.tmux.has(tmuxName('p1-2')), 'tmux session gone');
  svc.reconcile();
  assert.equal(svc.get('p1-2')?.status, 'exited');
});

test('after a reboot: restorable list, global Claude comes up, restore resumes', async () => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'session:x');
  assert.equal(s.status, 'new', 'no prompt yet');
  svc.tmux.killServer(); // the test socket's server only
  svc.startup();
  await waitFor(() => svc.get('global')?.status === 'new', 'global Claude');
  assert.equal(svc.get('global')?.cwd, process.env.HOME);
  assert.deepEqual(
    svc.restorable().map((r) => r.id),
    [s.id],
  );
  sessionLimit = 1;
  assert.equal(svc.full(), null, 'a crew that lost its terminal takes no place');
  sessionLimit = undefined;
  const second = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  svc.tmux.kill(tmuxName(second.id));
  svc.tmux.kill(tmuxName(s.id));
  svc.startup();
  const queued = svc.restore([s.id, second.id], 'chris');
  assert.deepEqual(
    queued.map((q) => q.status),
    ['starting', 'starting'],
  );
  await waitFor(() => svc.tmux.has(tmuxName(s.id)), 'first one resumes at once');
  assert.ok(!svc.tmux.has(tmuxName(second.id)), 'the next waits its turn');
  assert.equal(svc.get(second.id)?.status, 'starting');
  await waitFor(() => svc.tmux.has(tmuxName(second.id)), 'second resumes after the gap');
  assert.equal(svc.get(second.id)?.status, 'new');
  assert.deepEqual(svc.restorable(), []);
  const again = await svc.start({ kind: 'global', projectId: null }, 'chris');
  assert.equal(again.id, 'global', 'exactly one global Claude');
  await svc.start({ kind: 'global', projectId: null, prompt: 'echo timesheet-handover' }, 'chris');
  await waitFor(() => pane('global').includes('timesheet-handover'), 'prompt typed into the global Claude');
});

test('start can reopen an old conversation with --resume; /clear moves the id', async () => {
  const claudeId = '0b0e4c2a-6a39-4d55-9f7e-0c6a1d2c3b4a';
  const dir = join(root, 'claude', 'projects', encodeCwd(projectDir));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${claudeId}.jsonl`), JSON.stringify({ type: 'user', message: { content: 'fix login' } }));
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
  try {
    const req = { kind: 'claude' as const, projectId: 'p1', resumeClaudeSessionId: claudeId };
    const s = await svc.start(req, 'chris');
    assert.equal(s.claudeSessionId, claudeId);
    assert.equal(s.name, 'fix login');
    assert.equal(s.status, 'your-turn');
    assert.equal(launches.at(-1)?.resume, true);
    await assert.rejects(svc.start(req, 'chris'), /already open/);
    await assert.rejects(svc.start({ ...req, resumeClaudeSessionId: '../../x' }, 'chris'), /UUID/);
    await assert.rejects(
      svc.start({ ...req, resumeClaudeSessionId: '1b0e4c2a-6a39-4d55-9f7e-0c6a1d2c3b4a' }, 'chris'),
      /no such conversation/,
    );
    assert.equal(launches.at(-1)?.fork, false);
    const fresh = '2b0e4c2a-6a39-4d55-9f7e-0c6a1d2c3b4a';
    svc.setClaudeSessionId(s.id, fresh);
    assert.equal(svc.get(s.id)?.claudeSessionId, fresh);
    // A conversation another host owns is listed with its host and refused while it runs there; a fork or take-over goes.
    const theirs = '3b0e4c2a-6a39-4d55-9f7e-0c6a1d2c3b4a';
    writeFileSync(join(dir, `${theirs}.jsonl`), JSON.stringify({ type: 'user', message: { content: 'from laptop' } }));
    const item = {
      claudeSessionId: theirs,
      projectId: 'p1',
      rel: '',
      name: 'from laptop',
      lastAt: '2026-10-23T10:00:00.000Z',
      hostId: 'other',
      host: 'laptop',
    };
    services.group.put(`session:${theirs}`, { ...item, running: true });
    assert.equal(svc.oldSessions('p1').find((o) => o.claudeSessionId === theirs)?.host, 'laptop');
    await assert.rejects(
      svc.start({ kind: 'claude', projectId: 'p1', resumeClaudeSessionId: theirs }, 'chris'),
      /running on laptop/,
    );
    services.group.put(`session:${theirs}`, { ...item, running: false });
    await svc.start({ kind: 'claude', projectId: 'p1', resumeClaudeSessionId: theirs }, 'chris');
    assert.equal(launches.at(-1)?.fork, false);
    assert.equal((services.group.get(`session:${theirs}`)!.body as { hostId: string }).hostId, services.group.hostId);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  }
});

test('the default permission mode setting reaches user starts only; hooks update the mode', async () => {
  defaultPermissionMode = 'inherit';
  try {
    const mine = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris', true);
    assert.equal(mine.permissionMode, 'inherit');
    assert.equal(launches.at(-1)?.permissionMode, 'inherit');
    const theirs = await svc.start({ kind: 'claude', projectId: 'p1' }, 'plugin:x');
    assert.equal(theirs.permissionMode, 'default');
    const button = await svc.start({ kind: 'claude', projectId: 'p1', buttonId: 'rev', input: 'x' }, 'chris', true);
    assert.equal(button.permissionMode, 'acceptEdits');

    svc.setPermissionMode(mine.id, 'auto');
    assert.equal(svc.get(mine.id)?.permissionMode, 'auto');
    for (const s of [mine, theirs, button]) svc.close(s.id, 'chris');
  } finally {
    defaultPermissionMode = 'default';
  }
});

test('wait parks a session, ending the wait hands it back', async () => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  svc.setStatus(s.id, 'your-turn');
  const parked = svc.wait(s.id, "  Kai's answer on the MR ", 'chris');
  assert.equal(parked.status, 'waiting');
  assert.equal(parked.waitingFor, "Kai's answer on the MR");
  svc.setStatus(s.id, 'working');
  svc.wait(s.id, 'still Kai', 'chris');
  assert.equal(svc.get(s.id)?.status, 'working', 'mid-turn the Stop hook parks it');
  svc.setStatus(s.id, 'needs-you', { tool: 'Bash', summary: 'ls' });
  svc.wait(s.id, 'still Kai', 'chris');
  assert.equal(svc.get(s.id)?.status, 'needs-you', 'an open permission question stays');
  svc.setStatus(s.id, 'needs-you', null);
  svc.wait(s.id, 'still Kai', 'chris');
  assert.equal(svc.get(s.id)?.status, 'waiting', 'the idle reminder gives way');
  const back = svc.wait(s.id, null, `session:${s.id}`);
  assert.equal(back.status, 'your-turn');
  assert.equal(back.waitingFor, null);
  assert.throws(() => svc.wait(s.id, ' ', 'chris'), /must not be empty/);
});

test('a turn paused on background work falls back to your-turn after its fallback', async () => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  svc.setStatus(s.id, 'working', null, undefined, 90_000);
  const row = state.db.prepare('SELECT background_until FROM sessions WHERE id = ?').get(s.id);
  assert.ok(Number(row?.background_until) > Date.now(), 'the fallback is in the db, so a restart keeps it');
  svc.reconcile(Date.now() + 60_000);
  assert.equal(svc.get(s.id)?.status, 'working');
  svc.reconcile(Date.now() + 2 * 60_000);
  assert.equal(svc.get(s.id)?.status, 'working', 'due, but Claude gets a moment to wake itself');
  svc.reconcile(Date.now() + 2 * 60_000 + 20_000);
  assert.equal(svc.get(s.id)?.status, 'your-turn');
  assert.deepEqual(notified.splice(0), [`${s.id}: your turn`]);
  svc.setStatus(s.id, 'working', null, undefined, 90_000);
  svc.setStatus(s.id, 'working');
  svc.reconcile(Date.now() + 2 * 60_000);
  assert.equal(svc.get(s.id)?.status, 'working', 'a new hook clears the fallback');
  svc.keepBackground(s.id, 10 * 60_000);
  svc.reconcile(Date.now() + 2 * 60_000);
  assert.equal(svc.get(s.id)?.status, 'working', 'no fallback pending: nothing to push');
  svc.setStatus(s.id, 'working', null, undefined, 90_000);
  svc.keepBackground(s.id, 10 * 60_000);
  svc.reconcile(Date.now() + 5 * 60_000);
  assert.equal(svc.get(s.id)?.status, 'working', 'a busy agent pushes the fallback');
  svc.reconcile(Date.now() + 11 * 60_000);
  svc.reconcile(Date.now() + 11 * 60_000 + 20_000);
  assert.equal(svc.get(s.id)?.status, 'your-turn');
  notified.splice(0);
});

test('a small model tells once who has the ball, the process tree tells when the work is over', async () => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  const note = { message: 'Wait for the gate.', tasks: ['shell: claude -p review'] };
  const stop = async (verdict: TurnVerdict | null, alive = 1) => {
    turnVerdict = verdict;
    shellsAlive = alive;
    svc.setStatus(s.id, 'working', null, undefined, 90_000);
    svc.noteTurn(s.id, note);
    await new Promise((r) => setTimeout(r, 20));
  };
  notified.splice(0);
  await stop('working');
  assert.equal(svc.get(s.id)?.status, 'working', 'Claude waits on its agent: nobody is needed');
  svc.reconcile(Date.now() + 60 * 60_000);
  assert.equal(svc.get(s.id)?.status, 'working', 'still running: no timer hands it back, however late');
  assert.deepEqual(notified, []);
  shellsAlive = 0;
  svc.reconcile(Date.now() + 60 * 60_000);
  assert.equal(svc.get(s.id)?.status, 'working', 'the last task just ended: a grace for Claude to wake');
  svc.reconcile(Date.now() + 60 * 60_000 + 20_000);
  assert.equal(svc.get(s.id)?.status, 'your-turn');
  await stop('needs-you');
  assert.equal(svc.get(s.id)?.status, 'needs-you');
  await stop('your-turn');
  assert.equal(svc.get(s.id)?.status, 'your-turn');
  await stop(null);
  assert.equal(svc.get(s.id)?.status, 'working', 'no answer: the watcher decides');
  await stop('needs-you', 0);
  assert.equal(svc.get(s.id)?.status, 'working', 'nothing runs: no model call, the grace hands it back');
  shellsAlive = 0;
  notified.splice(0);
  turnVerdict = null;
});

test('a finished turn remembers its running shells until the next status', async () => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  svc.setStatus(s.id, 'your-turn', null, null, 0, 2);
  assert.equal(svc.get(s.id)?.shells, 2);
  svc.setStatus(s.id, 'working', null, null);
  assert.equal(svc.get(s.id)?.shells, 0);
});

test('stop hands back a turn that only waits; an interrupt note in the transcript ends the dots', async () => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  svc.setStatus(s.id, 'working', null, null, 60_000);
  svc.setLive(s.id, { tasks: [{ id: 'b1', type: 'shell', text: 'Search' }] });
  svc.stopTurn(s.id);
  assert.deepEqual([svc.get(s.id)?.status, svc.get(s.id)?.shells, svc.get(s.id)?.tasks?.length], ['your-turn', 1, 1]);

  svc.setStatus(s.id, 'working');
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(root, 'claude-stop');
  const dir = join(root, 'claude-stop', 'projects', encodeCwd(s.cwd));
  mkdirSync(dir, { recursive: true });
  const note = { type: 'user', message: { content: '[Request interrupted by user]' }, timestamp: '' };
  const write = (timestamp: string) =>
    writeFileSync(join(dir, `${s.claudeSessionId}.jsonl`), `${JSON.stringify({ ...note, timestamp })}\n`);
  write('2000-01-01T00:00:00.000Z'); // an earlier turn's
  svc.reconcile();
  assert.equal(svc.get(s.id)?.status, 'working');
  write(new Date(Date.now() + 1000).toISOString());
  svc.reconcile();
  assert.equal(svc.get(s.id)?.status, 'your-turn');
  if (configDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = configDir;
});

test('statusSince moves only when the status changes', async () => {
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  assert.equal(s.statusSince, s.createdAt);
  await tick();
  svc.setStatus(s.id, 'working');
  const since = svc.get(s.id)!.statusSince;
  assert.ok(since > s.statusSince);
  await tick();
  svc.setStatus(s.id, 'working');
  assert.equal(svc.get(s.id)?.statusSince, since);
  assert.ok(svc.get(s.id)!.lastActivityAt > since);
  await tick();
  svc.setStatus(s.id, 'your-turn');
  assert.ok(svc.get(s.id)!.statusSince > since);
});

test('a wait check runs at once, keeps waiting on NOT YET and hands back on DONE', async () => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  svc.setStatus(s.id, 'your-turn');
  const parked = svc.wait(s.id, 'Kai', 'chris', { prompt: 'Has Kai replied in MR !2213?', everyMinutes: 1 });
  assert.equal(parked.waitCheck?.everyMinutes, 5, 'at least 5 minutes apart');
  checkAnswer = { done: false, summary: 'no new comment' };
  await svc.checkWait(s.id);
  assert.deepEqual(checks, ['Has Kai replied in MR !2213?']);
  assert.equal(svc.get(s.id)?.status, 'waiting');
  assert.equal(svc.get(s.id)?.waitCheck?.last, 'NOT YET: no new comment');
  await svc.checkWait(s.id);
  assert.equal(checks.length, 1, 'not due again yet');
  checkAnswer = { done: true, summary: 'Kai approved the MR' };
  await svc.checkWait(s.id, true);
  assert.equal(svc.get(s.id)?.status, 'your-turn');
  assert.equal(svc.get(s.id)?.waitCheck, null);
  assert.deepEqual(notified.splice(0), [`${s.id}: Kai approved the MR`]);
});

test('a wait check with a follow-up types it into the session instead of notifying', async () => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  svc.started(s.id);
  svc.setStatus(s.id, 'your-turn');
  svc.wait(s.id, 'Kai', 'chris', { prompt: 'Kai?', onDone: '  echo wait-over-{summary}  ' });
  assert.equal(svc.get(s.id)?.waitCheck?.onDone, 'echo wait-over-{summary}');
  checkAnswer = { done: true, summary: 'approved' };
  await svc.checkWait(s.id, true);
  await waitFor(() => pane(s.id).includes('echo wait-over-approved'), 'follow-up typed into the session');
  assert.deepEqual(notified.splice(0), []);
});

test('the third failed wait check in a row notifies once, an answer resets the count', async () => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  svc.setStatus(s.id, 'your-turn');
  svc.wait(s.id, 'Kai', 'chris', { prompt: 'Kai?' });
  checkAnswer = null;
  for (let i = 0; i < 4; i++) await svc.checkWait(s.id, true);
  assert.equal(svc.get(s.id)?.waitCheck?.failures, 4);
  assert.deepEqual(notified.splice(0), [`${s.id}: Wait check failed 3 times in a row: Kai?`]);
  checkAnswer = { done: false, summary: 'not yet' };
  await svc.checkWait(s.id, true);
  assert.equal(svc.get(s.id)?.waitCheck?.failures, 0);
});

test('a handed-over command runs in the session it names, resuming it first', async () => {
  const writer = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  svc.started(writer.id);
  const target = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  svc.started(target.id);
  svc.setStatus(writer.id, 'needs-you', null, [
    { command: 'echo routed-1', session: target.id },
    { command: 'echo nowhere', session: 'nope' },
  ]);
  assert.throws(() => svc.answerCommand(writer.id, 1, 'run'), /Open in terminal/);
  // The list changed since the client showed it: index 0 holds another command now, so nothing runs.
  assert.throws(() => svc.answerCommand(writer.id, 0, 'run', 'echo unseen'), /other commands meanwhile/);
  assert.ok(svc.get(writer.id)?.pendingCommands, 'the list stays');
  svc.answerCommand(writer.id, 0, 'run', 'echo routed-1');
  await waitFor(() => pane(target.id).includes('echo routed-1'), 'command in the target');
  assert.ok(!pane(writer.id).includes('echo routed-1'), 'not in the writing session');
  assert.equal(svc.get(writer.id)?.pendingCommands, null);

  svc.pause(target.id, 'chris');
  svc.setStatus(writer.id, 'needs-you', null, [{ command: 'echo routed-2', session: target.id }]);
  svc.answerCommand(writer.id, 0, 'run');
  assert.ok(svc.tmux.has(tmuxName(target.id)), 'the closed target is resumed');
  svc.started(target.id);
  await waitFor(() => pane(target.id).includes('echo routed-2'), 'command once the target is up');
});

test('messages to a waking session wait for Claude and arrive in order', async () => {
  const session = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  svc.pause(session.id, 'chris');
  svc.tell(session.id, 'chris', 'echo first-wakes');
  assert.ok(svc.tmux.has(tmuxName(session.id)), 'the sleeping session is resumed');
  // A second message while Claude boots must not be typed into nothing.
  svc.tell(session.id, 'chris', 'echo second-waits');
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(!pane(session.id).includes('echo'), 'nothing is typed before SessionStart');
  svc.started(session.id);
  await waitFor(() => pane(session.id).includes('second-waits'), 'both messages');
  assert.ok(pane(session.id).indexOf('first-wakes') < pane(session.id).indexOf('second-waits'));
});

test('a handed-over command for a down shell is typed once the shell is up, without a SessionStart', async () => {
  const writer = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  const sh = await svc.start({ kind: 'shell', projectId: 'p1' }, 'chris');
  svc.tmux.kill(tmuxName(sh.id));
  svc.setStatus(writer.id, 'needs-you', null, [{ command: 'echo shell-routed', session: sh.id }]);
  svc.answerCommand(writer.id, 0, 'run');
  await waitFor(() => pane(sh.id).includes('echo shell-routed'), 'command in the resumed shell');
});

test('worktrees a session created stay linked to it after it closes, unlike its shells', async () => {
  const repo = join(root, 'repo');
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git('commit', '-q', '--allow-empty', '-m', 'init');
  git('worktree', 'add', '-q', '--detach', 'wt');
  state.migrate('worktrees', CHILD_MIGRATIONS);
  const creator = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  const payload = { tool_name: 'Bash', cwd: repo, tool_input: { command: 'git worktree add wt' } };
  await recordChildren(state, creator.id, [{ id: 'p1', path: repo }], payload);
  svc.close(creator.id, 'chris');
  assert.equal(svc.get(creator.id)?.status, 'exited');
  assert.deepEqual(
    childRows(state).map((r) => [r.worktree_path, r.origin_session_id]),
    [[join(repo, 'wt'), creator.id]],
  );
});

test('closedClaudeIds lists the conversations of closed sessions only', async () => {
  const live = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  const gone = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  const [a, b] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  svc.setClaudeSessionId(live.id, a);
  svc.setClaudeSessionId(gone.id, b);
  svc.close(gone.id, 'chris');
  assert.ok(svc.closedClaudeIds().has(b));
  assert.ok(!svc.closedClaudeIds().has(a));
  svc.close(live.id, 'chris');
});

test('an MR/PR link pins a chip and names a session shub named, never a given name', async () => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1', prompt: 'review it' }, 'chris');
  const mr = 'https://gitlab.example.com/ai/portal/-/merge_requests/5';
  svc.nameFromMr(s.id, `/mr-review ${mr}`);
  await waitFor(() => svc.get(s.id)?.name === '👀 MR !5: Fix login', 'MR name');
  assert.deepEqual(svc.get(s.id)?.links, [{ source: 'shub', url: mr, label: 'MR !5' }]);
  svc.nameFromMr(s.id, 'https://github.com/a/b/pull/6');
  await waitFor(() => svc.get(s.id)?.name === '🔨 #12: Own work', 'shub may rename its own MR name');
  svc.rename(s.id, 'mine', 'chris');
  svc.nameFromMr(s.id, 'https://github.com/a/b/pull/7');
  await new Promise((r) => setImmediate(r));
  assert.equal(svc.get(s.id)?.name, 'mine');
  assert.equal(svc.get(s.id)?.links.at(-1)?.label, 'PR #7', 'the chip still comes');
  svc.close(s.id, 'chris');
});

test('a title or MR name that arrives after the session closed is dropped', async () => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  svc.nameFromPrompt(s.id, 'do the thing');
  svc.nameFromMr(s.id, 'https://gitlab.example.com/ai/portal/-/merge_requests/5');
  svc.close(s.id, 'chris');
  await new Promise((r) => setImmediate(r));
  assert.equal(svc.get(s.id)?.name, 'do the thing');
});

test('pausing or waiting a full idle session compacts it first; a pause follows once the fill dropped', async () => {
  const full = { tokens: 170_000, window: 200_000 };
  const small = { tokens: 20_000, window: 200_000 };
  const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  svc.setStatus(s.id, 'your-turn');
  svc.setContext(s.id, small);
  svc.wait(s.id, 'a reply', 'chris');
  assert.ok(!pane(s.id).includes('/compact'), 'below the line nothing is sent');
  svc.wait(s.id, null, 'chris');

  svc.setContext(s.id, full);
  svc.wait(s.id, 'a reply', 'chris');
  await waitFor(() => pane(s.id).includes('/compact'), '/compact typed on wait');
  svc.setContext(s.id, small);
  assert.equal(svc.get(s.id)?.status, 'waiting', 'a wait stays a wait');

  svc.setContext(s.id, full);
  svc.wait(s.id, null, 'chris');
  svc.setStatus(s.id, 'working');
  svc.wait(s.id, 'a reply', 'chris'); // set mid-turn: parks on Stop
  svc.setStatus(s.id, 'waiting');
  svc.setContext(s.id, small);
  svc.setContext(s.id, full); // the fill read after Stop
  await waitFor(() => (pane(s.id).match(/\/compact/g)?.length ?? 0) >= 2, '/compact after a mid-turn wait');
  svc.setContext(s.id, small);
  svc.wait(s.id, null, 'chris');

  svc.setContext(s.id, full);
  svc.pause(s.id, 'chris');
  assert.notEqual(svc.get(s.id)?.status, 'paused', 'compacting first');
  svc.setContext(s.id, small);
  assert.equal(svc.get(s.id)?.status, 'paused', 'compacted: paused');
  svc.close(s.id, 'chris');
});

test('an orchestrator is compacted earlier, after every turn', async () => {
  const boss = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  svc.setStatus(boss.id, 'your-turn');
  svc.setContext(boss.id, { tokens: 120_000, window: 1_000_000 });
  assert.ok(!pane(boss.id).includes('/compact'), 'no crew yet: a normal session');

  const crew = await svc.start({ kind: 'claude', projectId: 'p1' }, `session:${boss.id}`);
  svc.setContext(boss.id, { tokens: 121_000, window: 1_000_000 });
  await waitFor(() => pane(boss.id).includes('/compact'), '/compact typed after the turn');
  svc.close(crew.id, 'chris');
  svc.close(boss.id, 'chris');
});

test('a pause still follows when the fill drops before the compact turn ends', async () => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  svc.setStatus(s.id, 'your-turn');
  svc.setContext(s.id, { tokens: 170_000, window: 200_000 });
  svc.pause(s.id, 'chris');
  svc.setStatus(s.id, 'working'); // /compact runs
  svc.setContext(s.id, { tokens: 20_000, window: 200_000 });
  assert.notEqual(svc.get(s.id)?.status, 'paused', 'compact turn not over yet');
  assert.equal(svc.get(s.id)?.pausing, true, 'the row shows the pending pause');
  svc.setStatus(s.id, 'your-turn'); // its Stop hook
  assert.equal(svc.get(s.id)?.status, 'paused', 'paused once the turn ended');
  assert.equal(svc.get(s.id)?.pausing, false, 'nothing pending any more');
  svc.close(s.id, 'chris');
});

test('the 5-minute compact cap of an earlier compact does not pause a later one', async () => {
  const full = { tokens: 170_000, window: 200_000 };
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
    svc.setStatus(s.id, 'your-turn');
    svc.setContext(s.id, full);
    svc.pause(s.id, 'chris'); // compact 1, cap at 5 min
    mock.timers.tick(60_000);
    svc.setContext(s.id, { tokens: 20_000, window: 200_000 });
    assert.equal(svc.get(s.id)?.status, 'paused');
    svc.resume(s.id, 'chris');
    svc.setStatus(s.id, 'your-turn');
    svc.setContext(s.id, full);
    const sent = mock.method(svc, 'sendKeys');
    svc.pause(s.id, 'chris'); // compact 2, cap at 6 min
    mock.timers.tick(4 * 60_000 + 1_000); // compact 1's cap would fire here and start a third compact
    assert.equal(sent.mock.calls.filter((c) => (c.arguments[1] as string[])[0] === '/compact').length, 1);
    sent.mock.restore();
    svc.close(s.id, 'chris');
  } finally {
    mock.timers.reset();
  }
});

test('sessionPath appends ~/.local/bin once when PATH lacks it', () => {
  const local = join(homedir(), '.local', 'bin');
  assert.equal(sessionPath('/b', '/usr/bin'), `/b:/usr/bin:${local}`);
  assert.equal(sessionPath('/b', `${local}:/usr/bin`), `/b:${local}:/usr/bin`);
});

test('stop clears the reconcile timer even after a second startup', () => {
  svc.stop(); // the real timer from the reboot test; the mocked clearInterval below cannot clear it
  mock.timers.enable({ apis: ['setInterval'] });
  const reconcile = mock.method(svc, 'reconcile', () => {});
  try {
    svc.startup();
    svc.startup();
    svc.stop();
    mock.timers.tick(10_000);
    assert.equal(reconcile.mock.callCount(), 0, 'no timer left running after stop');
  } finally {
    reconcile.mock.restore();
    mock.timers.reset();
  }
});

test('a missing claude: start is a 503 without leaving a row or launch; a resume queue keeps going', async () => {
  const before = svc.list().length;
  const launched = launches.length;
  claudeMissing = 1;
  await assert.rejects(
    svc.start({ kind: 'claude', projectId: 'p1' }, 'chris'),
    (err) => err instanceof HttpError && err.status === 503,
  );
  assert.equal(svc.list().length, before, 'no session row');
  assert.equal(launches.length, launched, 'nothing launched');
  assert.ok((await svc.start({ kind: 'shell', projectId: 'p1' }, 'chris')).id, 'shells need no claude');

  const a = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  const b = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  svc.tmux.kill(tmuxName(a.id));
  svc.tmux.kill(tmuxName(b.id));
  svc.startup();
  claudeMissing = 1; // the first resume fails, the second must still run
  svc.restore([a.id, b.id], 'chris');
  await waitFor(() => svc.tmux.has(tmuxName(b.id)), 'second resumes although the first failed');
  assert.equal(svc.get(a.id)?.status, 'paused');
  await svc.start({ kind: 'global', projectId: null }, 'chris');
  svc.tmux.killServer();
  claudeMissing = 1;
  svc.startup(); // restorable global with a missing claude: logged, never thrown
  await new Promise((r) => setTimeout(r, 100));
  assert.notEqual(svc.get('global')?.status, 'your-turn');
});

test('a failing list-sessions neither ends sessions on reconcile nor on a 409 resume', async (t) => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  t.mock.method(console, 'error', () => {});
  const sessions = t.mock.method(svc.tmux, 'sessions', () => {
    throw new Error('list-sessions timed out');
  });
  svc.reconcile();
  assert.equal(svc.get(s.id)?.status, 'new', 'reconcile skipped the tick');
  svc.startup(); // unknown liveness: restorable although tmux still runs it
  sessions.mock.restore();
  assert.ok(svc.restorable().some((r) => r.id === s.id));
  svc.restore([s.id], 'chris');
  await waitFor(() => svc.get(s.id)?.status === 'your-turn', 'the 409 keeps the session');
  assert.ok(svc.tmux.has(tmuxName(s.id)), 'tmux still running');
});

test('a missing claude right after boot leaves the restored session paused, not exited', async (t) => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  t.mock.method(console, 'error', () => {});
  svc.tmux.kill(tmuxName(s.id));
  svc.startup();
  claudeMissing = 1;
  svc.restore([s.id], 'chris');
  await waitFor(() => svc.get(s.id)?.status === 'paused', 'paused');
});

test('an outdated bot session is restarted on the same conversation, only when idle', async () => {
  const dir = join(ctx.paths.configDir, 'bots', 'ada');
  mkdirSync(join(dir, 'memory'), { recursive: true });
  writeFileSync(join(dir, 'bot.json'), JSON.stringify({ name: 'Ada', project: 'p1' }));
  const { id, claudeSessionId } = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris', true, 'ada');
  const stamp = join(ctx.paths.stateDir, 'sessions', id, 'bot-prompt.sha');
  svc.started(id);
  const later = () => Date.now() + 60_000;
  const count = launches.length;
  const restarted = () => launches.length - count;

  writeFileSync(join(dir, 'memory', 'note.md'), 'memory does not count');
  svc.reconcile(later());
  assert.equal(restarted(), 0, 'up to date');

  writeFileSync(join(dir, 'bot.md'), 'a new role');
  svc.reconcile();
  assert.equal(restarted(), 0, 'not quiet yet');
  svc.setStatus(id, 'working');
  svc.reconcile(later());
  svc.setStatus(id, 'needs-you', { tool: 'Bash', summary: 'ls' });
  svc.reconcile(later());
  svc.setStatus(id, 'your-turn', null, null, 0, 0, ['A', 'B']);
  svc.reconcile(later());
  svc.setStatus(id, 'new');
  inputEmpty = false;
  svc.reconcile(later());
  inputEmpty = true;
  shellsAlive = 1;
  svc.reconcile(later());
  shellsAlive = 0;
  assert.equal(restarted(), 0, 'busy');

  const seen = events.length;
  const token = state.db.prepare('SELECT token FROM sessions WHERE id = ?').get(id)!.token as string;
  svc.reconcile(later());
  assert.equal(restarted(), 1);
  assert.equal(launches.at(-1)!.claudeSessionId, claudeSessionId);
  assert.ok(revoked.includes(token));
  assert.equal(svc.get(id)!.status, 'new');
  assert.ok(!events.slice(seen).some((e) => e.type === 'session.status'));
  assert.throws(() => svc.pasteText(id, 'too early'), /restarting/);
  svc.started(id);
  await waitFor(() => {
    try {
      svc.pasteText(id, 'hi');
      return true;
    } catch {
      return false;
    }
  }, 'input after the restart');
  svc.reconcile(later());
  assert.equal(restarted(), 1, 'once');

  // Launched by an older shub: no stamp. With a conversation but no transcript it is left alone.
  rmSync(stamp);
  svc.setStatus(id, 'your-turn');
  svc.reconcile(later());
  assert.equal(restarted(), 1);
  svc.setStatus(id, 'new');
  svc.reconcile(later());
  assert.equal(restarted(), 2);
  svc.close(id, 'chris');
});

test('a sleeping bot wakes into a new chat that reads how the old one ended', async () => {
  const dir = join(ctx.paths.configDir, 'bots', 'cy');
  mkdirSync(join(dir, 'memory'), { recursive: true });
  writeFileSync(join(dir, 'bot.json'), JSON.stringify({ name: 'Cy', project: 'p1' }));
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(root, 'claude-wake');
  try {
    const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris', true, 'cy');
    svc.started(s.id);
    const transcripts = join(root, 'claude-wake', 'projects', encodeCwd(s.cwd));
    mkdirSync(transcripts, { recursive: true });
    writeFileSync(
      join(transcripts, `${s.claudeSessionId}.jsonl`),
      `${JSON.stringify({ type: 'user', uuid: 'u1', cwd: s.cwd, message: { role: 'user', content: 'ship it on Friday' } })}\n`,
    );
    svc.setStatus(s.id, 'your-turn');
    svc.setContext(s.id, { tokens: 300_000, window: 1_000_000 });
    assert.equal(svc.pause(s.id, 'chris').status, 'paused', 'no compact first: the chat is dropped anyway');

    const woken = svc.resume(s.id, 'chris');
    assert.equal(woken.id, s.id, 'same session: its crew still reaches it');
    assert.notEqual(woken.claudeSessionId, s.claudeSessionId);
    assert.equal(woken.status, 'new');
    assert.equal(woken.context, null);
    assert.equal(launches.at(-1)?.resume, false);
    assert.match(readFileSync(noteFile(ctx.paths.stateDir, s.id), 'utf8'), /new chat[^]*User: ship it on Friday/);
    svc.close(s.id, 'chris');
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  }
});

test('a full bot is compacted unseen once idle, and not again while the compact did not help', async () => {
  const dir = join(ctx.paths.configDir, 'bots', 'bo');
  mkdirSync(join(dir, 'memory'), { recursive: true });
  writeFileSync(join(dir, 'bot.json'), JSON.stringify({ name: 'Bo', project: 'p1' }));
  const { id } = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris', true, 'bo');
  svc.started(id);
  const full = (tokens = 155_000) => svc.setContext(id, { tokens, window: 1_000_000 });
  const sent = mock.method(svc, 'sendKeys');
  const compacts = () => sent.mock.calls.filter((c) => c.arguments[0] === id).length;
  const later = () => Date.now() + 5 * 60_000;

  full();
  svc.setStatus(id, 'working');
  svc.reconcile(later());
  svc.setStatus(id, 'needs-you', { tool: 'Bash', summary: 'ls' });
  svc.reconcile(later());
  svc.setStatus(id, 'your-turn', null, null, 0, 0, ['A', 'B']);
  svc.reconcile(later());
  svc.setStatus(id, 'your-turn', null, null);
  svc.reconcile();
  assert.equal(compacts(), 0, 'busy or not quiet yet');
  svc.typing(id);
  svc.reconcile(Date.now() + 60_000);
  inputEmpty = false;
  svc.reconcile(later());
  inputEmpty = true;
  assert.equal(compacts(), 0, 'someone types');

  svc.setStatus(id, 'waiting');
  full(175_000);
  assert.equal(compacts(), 0, 'a wait does not compact a bot at once');
  svc.reconcile(later());
  svc.reconcile(later());
  assert.equal(compacts(), 1);
  full(20_000); // the compact boundary
  full(160_000); // the next turn: still full
  svc.reconcile(later());
  assert.equal(compacts(), 1, 'it did not help: no loop');
  full(60_000);
  full(155_000);
  svc.reconcile(later());
  assert.equal(compacts(), 2);
  sent.mock.restore();
  svc.close(id, 'chris');
});

test('nothing types into a session while a dialog is on its screen', async () => {
  const s = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris');
  await waitFor(() => pane(s.id).includes('$'), 'shell prompt');
  svc.sendKeys(s.id, ["clear; printf 'Pick one\\n  enter to select - esc to cancel'; read -r x", 'Enter']);
  await waitFor(() => svc.dialogOpen(s.id), 'the dialog');
  assert.throws(() => svc.pasteText(s.id, 'a chat message'), /asking something/);
  assert.throws(() => svc.submitText(s.id, 'a chat message'), /asking something/);
  assert.throws(() => svc.sendKeys(s.id, ['/compact', 'Enter']), /asking something/);
  await assert.rejects(svc.pasteFile(s.id, 'image/png', Readable.from([Buffer.from('x')])), /asking something/);
  svc.setStatus(s.id, 'your-turn');
  svc.setContext(s.id, { tokens: 170_000, window: 200_000 });
  svc.wait(s.id, 'a reply', 'chris');
  assert.ok(!/chat message|compact/.test(pane(s.id)), 'nothing typed');
  svc.sendKeys(s.id, ['1', 'Enter']); // digits and named keys answer it
});

test('only a bot chat has SHUB_BOT, not the sessions it starts', async () => {
  const dir = join(ctx.paths.configDir, 'bots', 'bea');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'bot.json'), JSON.stringify({ name: 'Bea', project: 'p1' }));
  const env = (id: string) => svc.tmux.run(['show-environment', '-t', `=${tmuxName(id)}`]);
  const bot = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris', true, 'bea');
  assert.match(env(bot.id), /^SHUB_BOT=bea$/m);
  const child = await svc.start({ kind: 'claude', projectId: 'p1' }, `session:${bot.id}`);
  assert.doesNotMatch(env(child.id), /SHUB_BOT/);
});

test('no Claude of a bot starts or resumes on a machine its bot.json does not name', async (t) => {
  const dir = join(ctx.paths.configDir, 'bots', 'hal');
  mkdirSync(dir, { recursive: true });
  const write = (host?: string) =>
    writeFileSync(join(dir, 'bot.json'), JSON.stringify({ name: 'Hal', project: 'p1', host }));
  write();
  const { id } = await svc.start({ kind: 'claude', projectId: 'p1' }, 'chris', true, 'hal');
  svc.pause(id, 'chris', false);
  write(`not-${hostname()}`);
  const launched = launches.length;
  assert.throws(() => svc.resume(id, 'chris'), /Hal runs on not-/);
  await assert.rejects(svc.start({ kind: 'claude', projectId: 'p1' }, 'chris', true, 'hal'), /runs on/);
  const chat = svc.get(id)!.claudeSessionId!;
  const fork = { kind: 'claude', projectId: 'p1', resumeClaudeSessionId: chat, fork: true } as const;
  await assert.rejects(svc.start(fork, 'chris', true), /runs on/);
  assert.equal(launches.length, launched);

  // A chat that is up when bot.json gets another machine's name goes to sleep once idle.
  write();
  svc.resume(id, 'chris');
  svc.started(id);
  svc.setStatus(id, 'your-turn', null, null, 0, 0, ['A', 'B']);
  write(`not-${hostname()}`);
  await svc.reconcile(Date.now() + 3600_000);
  assert.equal(svc.get(id)!.status, 'paused');

  // A restore (after a reboot) leaves it asleep instead of ending it.
  write();
  svc.resume(id, 'chris');
  svc.tmux.kill(tmuxName(id));
  svc.startup();
  write(`not-${hostname()}`);
  t.mock.method(console, 'error', () => {});
  svc.restore([id], 'chris');
  await waitFor(() => svc.get(id)!.status !== 'starting', 'restore');
  assert.equal(svc.get(id)!.status, 'paused');
});
