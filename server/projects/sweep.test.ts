import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sweepWorktrees, type SweepDeps } from './sweep.ts';

const skip = process.platform !== 'linux';
test('sweepWorktrees removes only orphaned, clean worktrees with merged work', { skip }, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'shub-sweep-')));
  process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
  const remote = join(root, 'remote.git');
  const repo = join(root, 'repo');
  const at = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' })
      .toString()
      .trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'develop', remote]);
  execFileSync('git', ['clone', '-q', remote, repo], { stdio: 'pipe' });
  at(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  at(repo, 'push', '-q', 'origin', 'HEAD:develop');

  const wt = (name: string) => join(root, name);
  const add = (name: string) => at(repo, 'worktree', 'add', '-q', '-b', name, wt(name), 'origin/develop');
  const commit = (name: string) => at(wt(name), 'commit', '-q', '--allow-empty', '-m', name);
  // Each of these has one commit that reached develop.
  const merged = [
    'merged',
    'dirty',
    'untracked',
    'locked',
    'dead-lock',
    'session',
    'child',
    'process',
    'container',
    'nested',
    'database',
    'env',
    'repo-inside',
    'holds-project',
  ];
  for (const name of [...merged, 'project']) {
    add(name);
    commit(name);
    at(wt(name), 'push', '-q', 'origin', 'HEAD:develop');
    at(repo, 'pull', '-q', '--rebase', 'origin', 'develop');
  }
  for (const name of ['squashed', 'moved-on', 'local', 'pushed']) {
    add(name);
    commit(name);
  }
  add('fresh');
  const squashedHead = at(wt('squashed'), 'rev-parse', 'HEAD');
  const movedOnHead = at(wt('moved-on'), 'rev-parse', 'HEAD');
  commit('moved-on');
  at(wt('pushed'), 'push', '-q', '-u', 'origin', 'pushed');
  writeFileSync(join(wt('dirty'), 'x'), 'x');
  at(wt('dirty'), 'add', 'x');
  writeFileSync(join(wt('untracked'), 'x'), 'x');
  at(repo, 'config', 'status.showUntrackedFiles', 'no');
  at(repo, 'worktree', 'lock', wt('locked'));
  at(repo, 'worktree', 'lock', '--reason', 'claude session x (pid 999999999)', wt('dead-lock'));

  // Ignored, so `git status` calls these clean.
  writeFileSync(join(repo, '.git', 'info', 'exclude'), 'inner/\ndata/\n.env\n');
  at(repo, 'worktree', 'add', '-q', '-b', 'inner', join(wt('nested'), 'inner'), 'origin/develop');
  mkdirSync(join(wt('database'), 'data'));
  writeFileSync(join(wt('database'), 'data', 'app.db'), 'rows');
  writeFileSync(join(repo, '.env'), 'PORT=1');
  writeFileSync(join(wt('env'), '.env'), 'PORT=2');
  writeFileSync(join(wt('merged'), '.env'), 'PORT=1');
  execFileSync('git', ['init', '-q', join(wt('repo-inside'), 'data', 'other')]);

  const child = spawn('sleep', ['30'], { cwd: wt('process') });
  await new Promise((done) => child.once('spawn', done));
  const deps: SweepDeps = {
    projects: [{ id: 'p', path: repo }],
    keep: [repo, wt('project'), join(wt('holds-project'), 'app')],
    sessions: () => [
      { id: 's1', cwd: wt('session'), claudeSessionId: null },
      { id: 's2', cwd: repo, claudeSessionId: null },
    ],
    children: () => [{ worktree_path: wt('child'), origin_session_id: 's2' } as never],
    containerDirs: async () => [join(wt('container'), 'deploy')],
    mergedHeads: async (_repo, branch) =>
      ({ squashed: [squashedHead], 'moved-on': [movedOnHead] })[branch as 'squashed'] ?? [],
  };
  const removed = await sweepWorktrees(deps);
  child.kill();

  const gone = ['merged', 'squashed'];
  assert.deepEqual(removed.sort(), gone.map(wt));
  for (const name of gone) assert.ok(!existsSync(wt(name)), name);
  assert.deepEqual(
    at(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/merged', 'refs/heads/squashed'),
    '',
  );
  for (const name of [...merged.slice(1), 'project', 'moved-on', 'local', 'pushed', 'fresh'])
    if (!gone.includes(name)) assert.ok(existsSync(wt(name)), name);
  assert.ok(existsSync(join(repo, '.git')), 'main checkout');
  rmSync(root, { recursive: true, force: true });
});
