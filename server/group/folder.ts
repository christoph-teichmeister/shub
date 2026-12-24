// Sync of the shared items (settings, projects, themes, the session list) through a plain folder. shub only reads
// and writes files there; whatever syncs the folder between the machines (Syncthing, Google Drive, Dropbox, git, a
// NAS) does the transport, so no machine has to be on when another one is. One file per item, `items/<key>.json`,
// holding the whole item with its version vector: the store's merge settles which side is newer and parks a real
// conflict. Devices never go through the folder: a leaked folder must not admit a device (docs/SECURITY.md).
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  watch,
  writeFileSync,
} from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { join } from 'node:path';
import type { SyncSettings } from '../../shared/api.ts';
import { categoryOf, forSync, kindOf, syncOn, type GroupItem, type GroupStore } from './index.ts';

export const SCAN_MS = 60_000;
/** A host whose sign of life is older than this is gone: suspended, off, crashed or without power. */
export const GONE_MS = 5 * 60_000;
const WRITE_DELAY_MS = 300;
const SCAN_DELAY_MS = 500;

export interface FolderDeps {
  /** The sync folder of this machine (local.json); read per call, the user can change it any time. */
  folder(): string | undefined;
  sync(): SyncSettings | undefined;
  /** Items from the folder were merged: reload what is built from them. */
  onMerged(): void;
  /** After every scan: the work that needs the folder's new files (transcript copy, picking up sessions). */
  onScan?(): void | Promise<void>;
}

export interface FolderStatus {
  folder?: string;
  /** The folder cannot be read or written. */
  error?: string;
  items: number;
  /** When the last scan finished. */
  scannedAt?: string;
  conflicts: number;
}

const fileOf = (dir: string, key: string): string => join(dir, `${encodeURIComponent(key)}.json`);

/** A plugin source git may clone: https, ssh or scp-style; never `ext::` helpers, `file:` or an option. */
export const GIT_SOURCE_RE = /^(https:\/\/|ssh:\/\/|git@)[\w.@:/~+-]+$/;

/**
 * A plugin item from the folder is untrusted (anyone who can write the folder can add one, and every host would clone
 * and run it). Its `source` must be a plain git URL, and it can only narrow what this host already allows: `enabled` and
 * `grantedRights` are kept only as far as our own item (same source) has them, else off and none. The user enables and
 * grants locally. Undefined: not a valid plugin item.
 */
export function pluginFromFolder(item: GroupItem, ours: GroupItem | undefined): GroupItem | undefined {
  const b = item.body as Record<string, unknown> | null;
  if (!b || typeof b !== 'object' || b.name !== item.key.slice('plugin:'.length)) return;
  if (b.source !== undefined && (typeof b.source !== 'string' || !GIT_SOURCE_RE.test(b.source))) return;
  const mine = ours && !ours.deleted ? (ours.body as Record<string, unknown> | null) : null;
  const known = !!mine && mine.source === b.source;
  const rights = known && Array.isArray(mine.grantedRights) ? (mine.grantedRights as unknown[]) : [];
  const theirs = Array.isArray(b.grantedRights) ? b.grantedRights : [];
  return {
    ...item,
    body: {
      ...b,
      enabled: known && mine.enabled === true && b.enabled === true,
      grantedRights: theirs.filter((r) => rights.includes(r)),
    },
  };
}

export class FolderSync {
  #group: GroupStore;
  #deps: FolderDeps;
  #dirty = new Set<string>();
  #seen = new Map<string, string>(); // file -> "mtime:size" of the last read, to skip what did not change
  #watched?: { dir: string; watcher: FSWatcher };
  #write?: ReturnType<typeof setTimeout>;
  #scan?: ReturnType<typeof setTimeout>;
  #timer?: ReturnType<typeof setInterval>;
  #status: FolderStatus = { items: 0, conflicts: 0 };

  constructor(group: GroupStore, deps: FolderDeps) {
    this.#group = group;
    this.#deps = deps;
    group.onChange((key) => {
      this.#dirty.add(key);
      if (this.#write) return;
      this.#write = setTimeout(() => {
        this.#write = undefined;
        this.flush();
      }, WRITE_DELAY_MS);
      this.#write.unref();
    });
  }

  #dir(): string | undefined {
    const folder = this.#deps.folder();
    return folder && join(folder, 'items');
  }

  /**
   * This host's sign of life, `hosts/<id>.json`: one writer per file, so sync tools never conflict on it.
   * `down` says goodbye at a machine shutdown.
   */
  beat(down = false): void {
    const folder = this.#deps.folder();
    if (!folder) return;
    try {
      mkdirSync(join(folder, 'hosts'), { recursive: true });
      const file = join(folder, 'hosts', `${this.#group.hostId}.json`);
      writeFileSync(`${file}.tmp`, JSON.stringify({ at: new Date().toISOString(), down }));
      renameSync(`${file}.tmp`, file);
    } catch (err) {
      this.#status.error = (err as Error).message;
    }
  }

  /**
   * Whether another host is gone, and when it was last seen. One that never wrote a sign of life (an older shub)
   * counts as gone: continuing its conversations is always the user's click.
   */
  owner(hostId: string, now = Date.now()): { gone: boolean; at?: string } {
    const folder = this.#deps.folder();
    if (!folder) return { gone: false };
    try {
      const { at, down } = JSON.parse(
        readFileSync(join(folder, 'hosts', `${encodeURIComponent(hostId)}.json`), 'utf8'),
      );
      return { gone: !!down || !(now - Date.parse(at) <= GONE_MS), at };
    } catch {
      return { gone: true };
    }
  }

  start(): void {
    this.beat();
    this.scan();
    this.#timer = setInterval(() => {
      this.beat();
      this.scan();
    }, SCAN_MS);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
    clearTimeout(this.#write);
    clearTimeout(this.#scan);
    this.#write = this.#scan = undefined;
    this.#watched?.watcher.close();
    this.#watched = undefined;
  }

  status(): FolderStatus {
    return { ...this.#status, folder: this.#deps.folder(), conflicts: this.#group.conflicts().length };
  }

  /** Write the changed items (all of them when `all`) that this machine is willing to share. */
  flush(all = false): void {
    const dir = this.#dir();
    const keys = all ? this.#group.list().map((i) => i.key) : [...this.#dirty];
    this.#dirty.clear();
    if (!dir) return;
    try {
      mkdirSync(dir, { recursive: true });
      const sync = this.#deps.sync();
      for (const key of keys) {
        const item = this.#group.get(key);
        const out = item && kindOf(key) !== 'device' ? forSync(item, sync) : null;
        if (!out) continue;
        const file = fileOf(dir, key);
        const text = JSON.stringify(out);
        if (existsSync(file) && readFileSync(file, 'utf8') === text) continue;
        // Whole file or none: the other machine's sync tool must never pick up half an item.
        writeFileSync(`${file}.tmp`, text);
        renameSync(`${file}.tmp`, file);
      }
      this.#status.error = undefined;
    } catch (err) {
      this.#status.error = (err as Error).message;
    }
  }

  /** Read every item file that is new or changed and merge it; then write what the folder lacks. */
  scan(): void {
    const dir = this.#dir();
    if (!dir) return void (this.#status = { items: 0, conflicts: 0 });
    let changed = 0;
    let conflicts = 0;
    try {
      mkdirSync(dir, { recursive: true });
      this.#watch(dir);
      const sync = this.#deps.sync();
      const names = readdirSync(dir).filter((n) => n.endsWith('.json'));
      for (const name of names) {
        const file = join(dir, name);
        const st = statSync(file, { throwIfNoEntry: false });
        if (!st) continue;
        const stamp = `${st.mtimeMs}:${st.size}`;
        if (this.#seen.get(file) === stamp) continue;
        this.#seen.set(file, stamp);
        const order = this.#take(readFileSync(file, 'utf8'), sync);
        if (order === 'newer') changed++;
        if (order === 'conflict') conflicts++;
        // A copy a sync tool set aside (Syncthing `.sync-conflict-`): its version is merged now, the file is done.
        if (name.includes('.sync-conflict-') && order) unlinkSync(file);
      }
      this.#status.items = names.length;
      this.#status.error = undefined;
    } catch (err) {
      this.#status.error = (err as Error).message;
    }
    this.#status.scannedAt = new Date().toISOString();
    this.flush(true); // what the folder lacks (first start, a new folder)
    if (changed || conflicts) this.#deps.onMerged();
    void this.#deps.onScan?.();
  }

  /** Merge one item file; returns how it compares to ours, undefined when it is not a valid shareable item. */
  #take(text: string, sync: SyncSettings | undefined): ReturnType<GroupStore['merge']> | undefined {
    let raw: GroupItem;
    try {
      raw = JSON.parse(text);
    } catch {
      return; // half written by a sync tool: the next scan sees the whole file
    }
    const valid =
      typeof raw?.key === 'string' &&
      raw.key.includes(':') &&
      kindOf(raw.key) !== 'device' &&
      typeof raw.deleted === 'boolean' &&
      raw.version &&
      Object.values(raw.version).every((n) => Number.isInteger(n));
    if (!valid) return;
    let item = forSync(raw, sync);
    if (!item) return;
    // The writer's plugin has no env (switched off here): the env we have stays.
    const ours = this.#group.get(item.key)?.body as { env?: unknown } | null | undefined;
    if (categoryOf(item.key) === 'plugins' && !item.deleted) {
      const safe = pluginFromFolder(item, this.#group.get(item.key));
      if (!safe) return;
      item = safe;
    }
    if (categoryOf(item.key) === 'plugins' && !syncOn(sync, 'pluginEnv') && ours?.env && item.body)
      item = { ...item, body: { ...(item.body as object), env: ours.env } };
    return this.#group.merge(item);
  }

  #watch(dir: string): void {
    if (this.#watched?.dir === dir) return;
    this.#watched?.watcher.close();
    this.#watched = undefined;
    try {
      const watcher = watch(dir, () => {
        if (this.#scan) return;
        this.#scan = setTimeout(() => {
          this.#scan = undefined;
          this.scan();
        }, SCAN_DELAY_MS);
        this.#scan.unref();
      });
      watcher.unref();
      watcher.on('error', () => (this.#watched = undefined));
      this.#watched = { dir, watcher };
    } catch {
      // the minute timer still scans
    }
  }
}
