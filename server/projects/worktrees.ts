// Git worktrees of a project folder: the list for buttons that ask "pick-worktree", and the
// cleanup overview (state per worktree, remove, prune).
import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { NO_PROMPT } from './main-checkout.ts';
import type { Worktree, WorktreeInfo, WorktreeState } from '../../shared/api.ts';

const run = promisify(execFile);
const git = async (dir: string, ...args: string[]) =>
  (await run('git', ['-C', dir, ...args], { timeout: 20_000, env: NO_PROMPT })).stdout.trim();

interface Entry {
  path: string;
  head: string;
  branch: string; // short name, "" when detached
  bare: boolean;
  locked: boolean;
  prunable: boolean;
}

/** Claude Code locks its agent worktrees with "claude session <name> (pid N ...)"; once N is gone nobody holds it. */
export function deadClaudeLock(line: string): boolean {
  const pid = /^locked claude session .*\(pid (\d+)/.exec(line)?.[1];
  if (!pid) return false;
  try {
    process.kill(Number(pid), 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

function parseEntries(porcelain: string): Entry[] {
  return porcelain
    .split(/\n\n+/)
    .map((block) => {
      const lines = block.split('\n');
      const value = (key: string) => lines.find((l) => l.startsWith(`${key} `))?.slice(key.length + 1);
      const has = (key: string) => lines.some((l) => l === key || l.startsWith(`${key} `));
      return {
        path: value('worktree') ?? '',
        head: value('HEAD') ?? '',
        branch: (value('branch') ?? '').replace(/^refs\/heads\//, ''),
        bare: has('bare'),
        locked: has('locked') && !deadClaudeLock(lines.find((l) => l.startsWith('locked')) ?? ''),
        prunable: has('prunable'),
      };
    })
    .filter((e) => e.path);
}

/** Parses `git worktree list --porcelain`; bare and prunable (folder gone) entries are left out. */
export function parseWorktrees(porcelain: string): Worktree[] {
  return parseEntries(porcelain)
    .filter((e) => !e.bare && !e.prunable)
    .map(({ path, branch }) => ({ path, branch }));
}

/** Whether `dir` is one of the worktrees or inside one, with `..` and symlinks resolved; a missing folder is not. */
export function insideWorktree(dir: string, worktrees: Worktree[]): boolean {
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return null;
    }
  };
  const cwd = real(dir);
  return (
    !!cwd &&
    worktrees.some((w) => {
      const root = real(w.path) ?? w.path;
      return cwd === root || cwd.startsWith(`${root}/`);
    })
  );
}

/** Empty when the folder is no git repository (or git is missing). */
export async function listWorktrees(dir: string): Promise<Worktree[]> {
  try {
    return parseWorktrees(await git(dir, 'worktree', 'list', '--porcelain'));
  } catch {
    return [];
  }
}

/** origin/develop, main and master, those that exist. */
export async function defaultBases(dir: string): Promise<string[]> {
  return (
    await git(
      dir,
      'for-each-ref',
      '--format=%(refname)',
      'refs/remotes/origin/develop',
      'refs/remotes/origin/main',
      'refs/remotes/origin/master',
    )
  )
    .split('\n')
    .filter(Boolean);
}

/** What shub saw when a session created the worktree (session_worktrees). */
export interface Tracked {
  head_at_creation: string;
  in_default_at_creation: number;
}

export interface OverviewOptions {
  fetch?: boolean;
  tracked?: Map<string, Tracked>;
  onlyTracked?: boolean;
}

export interface Facts {
  active: boolean;
  prunable: boolean;
  locked: boolean;
  dirty: boolean;
  merged: boolean;
  /** Nothing happened here since it was created, so being in origin's default branch says nothing: for a tracked
   *  worktree, HEAD is the one shub first saw and was already in the default branch then; for any other, its HEAD
   *  reflog only holds the current commit. */
  fresh: boolean;
  gone: boolean;
  unpushed: boolean;
  detached: boolean;
}

/** One state per worktree; the first that applies wins, so a state that blocks closing beats one that invites it. */
export function classify(f: Facts): WorktreeState {
  if (f.active) return 'active';
  if (f.prunable) return 'folder-gone';
  if (f.locked) return 'locked';
  if (f.dirty) return 'dirty';
  if (f.merged && !f.fresh) return 'merged';
  if (f.gone) return 'remote-gone';
  if (f.unpushed) return 'not-pushed';
  if (f.detached) return 'detached';
  return 'open';
}

/** Ignored files nothing can rebuild: env files and local databases. */
export const PRECIOUS = /(^|\/)\.env(\.[^/]+)?$|\.(db|sqlite3?)$/;

/**
 * Uncommitted changes, or an ignored env file or local database the main checkout has no file for: `git worktree
 * remove` deletes ignored files without a word. Other ignored files (caches, build output, copies from the main
 * checkout) do not count. Git lists an ignored folder as one entry, so a database inside one is not seen.
 * A git error counts as dirty, because then nobody knows.
 */
export async function isDirty(path: string, main: string): Promise<boolean> {
  try {
    const entries = (await git(path, 'status', '--porcelain', '--ignored', '--untracked-files=normal', '-z'))
      .split('\0')
      .filter(Boolean);
    return entries.some((e) => {
      if (!e.startsWith('!! ')) return true;
      const file = e.slice(3);
      return PRECIOUS.test(file) && !existsSync(join(main, file));
    });
  } catch {
    return true;
  }
}

/**
 * Every worktree of the repo at `dir` except the main checkout, with its state.
 * `fetch` runs `git fetch --prune` first so squash-merged branches show as remote gone.
 * `activeCwds` are the folders shub sessions run in. Empty when `dir` is no git repository.
 * `tracked` are the worktrees sessions created (by path); `onlyTracked` leaves the others out.
 */
export async function worktreeOverview(
  projectId: string,
  dir: string,
  activeCwds: string[],
  { fetch = false, tracked = new Map(), onlyTracked = false }: OverviewOptions = {},
): Promise<WorktreeInfo[]> {
  let entries: Entry[];
  try {
    entries = parseEntries(await git(dir, 'worktree', 'list', '--porcelain'));
  } catch {
    return [];
  }
  const [main, ...rest] = entries.filter((e) => !e.bare);
  const others = rest.filter((e) => e.path !== dir && (!onlyTracked || tracked.has(e.path)));
  if (!main || !others.length) return [];
  if (fetch) await git(dir, 'fetch', '--prune', '--quiet').catch(() => {});
  const bases = await defaultBases(dir);
  const gone = new Set(
    (await git(dir, 'for-each-ref', '--format=%(refname:short)\t%(upstream:track)', 'refs/heads'))
      .split('\n')
      .filter((l) => l.endsWith('\t[gone]'))
      .map((l) => l.split('\t')[0]),
  );
  const within = (cwd: string, path: string) => cwd === path || cwd.startsWith(`${path}/`);
  return Promise.all(
    others.map(async (e) => {
      const ok = async (...args: string[]) =>
        git(dir, ...args).then(
          () => true,
          () => false,
        );
      const live = !e.prunable;
      const first = tracked.get(e.path);
      const [dirty, unpushed, lastCommitAt, mergedInto, fresh] = await Promise.all([
        live ? isDirty(e.path, main.path) : false,
        // A git error (timeout, index.lock) leaves the state unknown: treat it as unpushed so nothing is lost.
        live
          ? git(e.path, 'rev-list', '--count', 'HEAD', '--not', '--remotes').then(
              (n) => n !== '0',
              () => true,
            )
          : false,
        git(dir, 'log', '-1', '--format=%cI', e.head).catch(() => ''),
        Promise.all(bases.map((b) => ok('merge-base', '--is-ancestor', e.head, b))),
        // A worktree cut from develop without a commit of its own would otherwise count as merged. The reflog
        // never lets a detached review checkout (one entry) count as merged, so tracked ones use what shub saw.
        first
          ? first.in_default_at_creation === 1 && first.head_at_creation === e.head
          : live
            ? git(e.path, 'reflog', '--format=%H', 'HEAD').then(
                (log) => log.split('\n').every((h) => h === e.head),
                () => false,
              )
            : false,
      ]);
      const state = classify({
        active: activeCwds.some((c) => within(c, e.path)),
        prunable: e.prunable,
        locked: e.locked,
        dirty,
        merged: e.head !== '' && mergedInto.some(Boolean),
        fresh,
        gone: gone.has(e.branch),
        unpushed,
        detached: !e.branch,
      });
      return {
        projectId,
        path: e.path,
        name: basename(e.path),
        branch: e.branch,
        state,
        lastCommitAt: lastCommitAt || null,
      };
    }),
  );
}

/** States "Close" refuses: closing would lose work, git would refuse anyway, or the folder is already gone (prune). */
export const KEEP: WorktreeState[] = ['active', 'folder-gone', 'locked', 'dirty', 'not-pushed'];

/**
 * Plain git close: `git worktree remove` (never --force) and, only when merged, the branch.
 * Returns whether the branch was deleted.
 */
export async function removeWorktree(dir: string, w: WorktreeInfo, keep = KEEP): Promise<boolean> {
  if (keep.includes(w.state)) throw new Error(`${w.name} is ${w.state.replace('-', ' ')}; not closed`);
  await git(dir, 'worktree', 'unlock', w.path).catch(() => {}); // a dead Claude session's lock; not locked is fine
  await git(dir, 'worktree', 'remove', w.path);
  if (w.state !== 'merged' || !w.branch) return false;
  await git(dir, 'branch', '-D', w.branch);
  return true;
}

/** Forgets worktrees whose folder is gone. */
export async function pruneWorktrees(dir: string): Promise<void> {
  await git(dir, 'worktree', 'prune');
}
