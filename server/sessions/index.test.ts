import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Caller } from '../api/router.ts';
import type { Services } from '../services.ts';
import { startRoute } from './index.ts';
import { encodeCwd, listOldSessions } from './old.ts';
import type { SessionsService } from './service.ts';

test('a start asks for its permission once: each ask counts against the budget and the hourly limit', async () => {
  let decided = 0;
  const sessions = { requireRoom: () => {}, start: async () => ({}) } as unknown as SessionsService;
  const services = {
    config: { project: () => undefined },
    permissions: { decide: () => (decided++, { outcome: 'allow' }) },
  } as unknown as Services;
  const caller = { id: 'session:x', kind: 'session' } as Caller;
  await startRoute(sessions, services, caller, { kind: 'claude', projectId: 'p1' }, {} as never);
  assert.equal(decided, 1);
});

test('resume without a cwd finds the folder of the conversation, a worktree too; an unknown id starts nothing', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'shub-resume-')));
  const repo = join(root, 'repo');
  const tree = join(root, 'wt-1926');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { env, stdio: 'ignore' });
  git('init', '-q');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x', '--allow-empty');
  git('worktree', 'add', '-q', '-b', 'b', tree);
  const id = '3f59675d-6a39-4d55-9f7e-0c6a1d2c3b4a';
  const claude = join(root, 'claude');
  mkdirSync(join(claude, 'projects', encodeCwd(tree)), { recursive: true });
  const said = { type: 'user', cwd: tree, message: { content: 'fix it' } };
  writeFileSync(join(claude, 'projects', encodeCwd(tree), `${id}.jsonl`), JSON.stringify(said));

  assert.equal(listOldSessions('p1', repo, new Set(), [repo, tree], claude)[0]?.worktree, 'wt-1926');

  const started: (string | undefined)[] = [];
  const sessions = { start: async (r: { cwd?: string }) => (started.push(r.cwd), {}) } as unknown as SessionsService;
  const services = {
    config: { project: () => ({ name: 'repo', path: repo, buttons: [] }) },
    permissions: { decide: () => ({ outcome: 'allow' }) },
  } as unknown as Services;
  const start = (resumeClaudeSessionId: string) =>
    startRoute(
      sessions,
      services,
      { id: 'cli', kind: 'cli' } as Caller,
      { kind: 'claude', projectId: 'p1', resumeClaudeSessionId },
      {} as never,
    );
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = claude;
  try {
    await start(id);
    await assert.rejects(start('1b0e4c2a-6a39-4d55-9f7e-0c6a1d2c3b4a'), /no such conversation/);
    await assert.rejects(start('../../x'), /UUID/);
    assert.deepEqual(started, [tree]);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  }
});
