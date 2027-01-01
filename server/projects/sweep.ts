// The hourly cleanup of a bot's project: removes the orphaned worktrees whose work is merged. Everything it is
// not sure about stays, silently.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Session } from '../../shared/api.ts';
import { claudeDir, encodeCwd, findTranscript } from '../sessions/old.ts';
import { processCwds, type ChildRow } from './children.ts';
import { NO_PROMPT } from './main-checkout.ts';
import { isDirty, PRECIOUS, worktreeOverview } from './worktrees.ts';

const run = promisify(execFile);
const git = async (dir: string, ...args: string[]) =>
  (await run('git', ['-C', dir, ...args], { timeout: 20_000, env: NO_PROMPT })).stdout.trim();

/** Long-lived branches: a worktree on one is a second checkout somebody keeps, not finished work. */
const BASES = ['develop', 'main', 'master'];

/** Head commits of the merged PRs/MRs of `branch` into a base branch. Empty when unknown. */
export type MergedHeads = (repo: string, branch: string) => Promise<string[]>;

export const mergedHeads: MergedHeads = async (repo, branch) => {
  try {
    const github = /github\.com[:/]/.test(await git(repo, 'remote', 'get-url', 'origin'));
    const [cmd, args] = github
      ? ['gh', ['pr', 'list', '--head', branch, '--state', 'merged', '--json', 'headRefOid,baseRefName']]
      : ['glab', ['mr', 'list', '--source-branch', branch, '--merged', '--output', 'json']];
    const env = { ...NO_PROMPT, GH_PROMPT_DISABLED: '1' };
    const { stdout } = await run(cmd as string, args as string[], { cwd: repo, timeout: 20_000, env });
    const found = JSON.parse(stdout) as Record<string, string>[];
    return found.filter((r) => BASES.includes(r.baseRefName ?? r.target_branch)).map((r) => r.headRefOid ?? r.sha);
  } catch {
    return [];
  }
};

export interface SweepDeps {
  /** The projects of bots. */
  projects: { id: string; path: string }[];
  /** Folders of all configured projects: never removed, even when one is a worktree of another. */
  keep: string[];
  /** Open and paused sessions. */
  sessions(): Pick<Session, 'id' | 'cwd' | 'claudeSessionId'>[];
  children(): ChildRow[];
  /** Folders of Docker Compose projects with containers, stopped ones included; throws when Docker cannot say. */
  containerDirs(): Promise<string[]>;
  mergedHeads?: MergedHeads;
}

const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** Whether a session, a process or a container still uses the worktree. */
async function inUse(path: string, deps: SweepDeps): Promise<boolean> {
  const sessions = deps.sessions();
  const open = new Set(sessions.map((s) => s.id));
  // Created by a session that is still open: it may come back, wherever its folder is right now.
  if (deps.children().some((r) => r.worktree_path === path && open.has(r.origin_session_id))) return true;
  const root = real(path);
  const dirs = [...processCwds(), ...(await deps.containerDirs())];
  for (const s of sessions) {
    dirs.push(s.cwd);
    if (!s.claudeSessionId) continue;
    // A session that moved into the worktree keeps its conversation under that folder.
    if (existsSync(join(claudeDir(), 'projects', encodeCwd(path), `${s.claudeSessionId}.jsonl`))) return true;
    const moved = findTranscript(s.claudeSessionId, s.cwd)?.cwd;
    if (moved) dirs.push(moved);
  }
  return dirs.some((d) => {
    const dir = real(d);
    return dir === root || dir.startsWith(`${root}/`);
  });
}

/** A stopped rebase, bisect or merge can be clean and still unfinished; `worktree remove` would not notice. */
async function midOperation(path: string): Promise<boolean> {
  const gitDir = await git(path, 'rev-parse', '--absolute-git-dir');
  return readdirSync(gitDir).some((f) =>
    /^(rebase-(merge|apply)|BISECT_LOG|MERGE_HEAD|CHERRY_PICK_HEAD|REVERT_HEAD|sequencer)$/.test(f),
  );
}

const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

/** No lock (a dead Claude session's counts too) and no other worktree inside: removing would take that one along. */
async function standsAlone(repo: string, path: string): Promise<boolean> {
  const blocks = (await git(repo, 'worktree', 'list', '--porcelain')).split(/\n\n+/);
  return blocks.every((b) => {
    const other = /^worktree (.*)$/m.exec(b)?.[1] ?? '';
    return other === path ? !/^locked\b/m.test(b) : !under(other, path);
  });
}

/**
 * Whether an ignored file is worth more than the folder: an env file or database the main checkout does not have
 * byte for byte, or a repository of its own. `worktree remove` deletes ignored files without a word.
 */
async function holdsData(path: string, main: string): Promise<boolean> {
  const args = ['-C', path, 'ls-files', '--others', '--ignored', '--exclude-standard', '-z'];
  const { stdout } = await run('git', args, { timeout: 60_000, maxBuffer: 256 * 1024 * 1024, env: NO_PROMPT });
  const same = (file: string) => {
    try {
      return readFileSync(join(path, file)).equals(readFileSync(join(main, file)));
    } catch {
      return false;
    }
  };
  return stdout.split('\0').some((file) => {
    if (!file || /(^|\/)(node_modules|\.venv|venv|\.mypy_cache|\.ruff_cache|\.pytest_cache)(\/|$)/.test(file))
      return false;
    // A trailing slash is a nested repository: git does not list what is in it.
    return file.endsWith('/') || (PRECIOUS.test(file) && !same(file));
  });
}

/** Deletes the branch only if it still is where it was checked and no other worktree has it checked out. */
async function deleteBranch(repo: string, branch: string, head: string): Promise<void> {
  const list = await git(repo, 'worktree', 'list', '--porcelain');
  if (list.split('\n').includes(`branch refs/heads/${branch}`)) return;
  await git(repo, 'update-ref', '-d', `refs/heads/${branch}`, head);
  await git(repo, 'config', '--remove-section', `branch.${branch}`).catch(() => {}); // it may have none
}

/**
 * Removes the worktrees of the given projects that no session, process or container uses, are clean and unlocked,
 * and whose commits are merged: into origin's default branch, or by a merged PR/MR (squash). Plain
 * `git worktree remove` without --force; the local branch goes with it. Returns the removed paths.
 */
export async function sweepWorktrees(deps: SweepDeps): Promise<string[]> {
  // Only /proc tells which folders terminals and other programs work in.
  if (process.platform !== 'linux') return [];
  const lookup = deps.mergedHeads ?? mergedHeads;
  const keep = deps.keep.map(real);
  const removed: string[] = [];
  for (const p of deps.projects) {
    if (!existsSync(p.path)) continue;
    const tracked = new Map(deps.children().map((r) => [r.worktree_path, r]));
    const all = await worktreeOverview(p.id, p.path, [], { fetch: true, tracked });
    for (const w of all) {
      try {
        if (!['merged', 'remote-gone', 'not-pushed', 'open'].includes(w.state)) continue;
        const root = real(w.path);
        if (keep.some((k) => under(k, root)) || BASES.includes(w.branch) || (await inUse(w.path, deps))) continue;
        const head = await git(w.path, 'rev-parse', 'HEAD');
        if (w.state !== 'merged' && (!w.branch || !(await lookup(p.path, w.branch)).includes(head))) continue;
        if ((await holdsData(w.path, p.path)) || (await midOperation(w.path))) continue;
        // Everything again: the lookups above take a while.
        if ((await inUse(w.path, deps)) || !(await standsAlone(p.path, w.path))) continue;
        if (await isDirty(w.path, p.path)) continue;
        if ((await git(w.path, 'rev-parse', 'HEAD')) !== head) continue;
        if ((await git(w.path, 'branch', '--show-current')) !== w.branch) continue;
        // The setting: with `no` in the user's config git would delete untracked files.
        await git(p.path, '-c', 'status.showUntrackedFiles=normal', 'worktree', 'remove', w.path);
        removed.push(w.path);
        // Only if the branch still is where it was checked.
        if (w.branch) await deleteBranch(p.path, w.branch, head);
      } catch (err) {
        console.warn('shub: worktree cleanup left one', err instanceof Error ? err.message : err);
      }
    }
  }
  return removed;
}
