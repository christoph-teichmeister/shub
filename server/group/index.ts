// The device group's store: versioned items in shub.db. Settings, projects and (later) devices live here as one
// item each; every item carries a version vector (host id -> change counter) and a deleted flag (tombstone).
// Host-to-host sync, pairing and the conflict UI build on this; nothing here talks to the network.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { DatabaseSync } from 'node:sqlite';
import {
  ROUTES,
  type Config,
  type ConflictSide,
  type GroupConflict,
  type Session,
  type SyncCategory,
  type SyncSettings,
} from '../../shared/api.ts';
import type { IncomingMessage } from 'node:http';
import { HttpError, requireUser, type Caller } from '../api/router.ts';
import { publicUrl, syncFolder } from '../config/index.ts';
import type { Context } from '../context.ts';
import type { ShubModule } from '../module.ts';
import type { Services } from '../services.ts';
import { HostSync } from './sync.ts';
import { FolderSync } from './folder.ts';
import { Transcripts, continuable, handovers, takenOver, botElsewhere, remoteSessions, saidAt } from './transcripts.ts';

/** Host id -> how many changes that host made to the item. */
export type Version = Record<string, number>;

/** `kind:id`, kind being project, group, theme, plugin, device or setting. A removed item stays as a tombstone. */
export interface GroupItem {
  key: string;
  body: unknown;
  version: Version;
  deleted: boolean;
}

/** How a version relates to another: `newer` means it has seen everything the other has, and more. */
export type Order = 'newer' | 'older' | 'equal' | 'conflict';

export function compareVersions(a: Version, b: Version): Order {
  let ahead = false;
  let behind = false;
  for (const host of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const [x, y] = [a[host] ?? 0, b[host] ?? 0];
    if (x > y) ahead = true;
    if (x < y) behind = true;
  }
  return ahead && behind ? 'conflict' : ahead ? 'newer' : behind ? 'older' : 'equal';
}

function joinVersions(a: Version, b: Version): Version {
  const joined = { ...a };
  for (const [host, n] of Object.entries(b)) joined[host] = Math.max(joined[host] ?? 0, n);
  return joined;
}

export const kindOf = (key: string): string => key.slice(0, key.indexOf(':'));

/** Like compareVersions, but a revoked device always wins: a tombstone of a device is never a conflict. */
export function compareItems(a: GroupItem, b: GroupItem): Order {
  const order = compareVersions(a.version, b.version);
  if (order !== 'conflict' || kindOf(a.key) !== 'device' || a.deleted === b.deleted) return order;
  return a.deleted ? 'newer' : 'older';
}

/** The sync category an item belongs to; null for the devices, which always sync. */
export function categoryOf(key: string): SyncCategory | null {
  switch (kindOf(key)) {
    case 'project':
    case 'group':
      return 'projects';
    case 'session':
      return 'sessions';
    case 'theme':
      return 'themes';
    case 'plugin':
      return 'plugins';
    case 'setting':
      return (
        ({
          notifications: 'notifications',
          defaultPermissionMode: 'permissionMode',
          ui: 'themes',
        }[key.slice('setting:'.length)] as SyncCategory) ?? null
      );
    default:
      return null;
  }
}

/** Everything is on unless switched off, except the plugin env, which may hold secrets. */
export const syncOn = (sync: SyncSettings | undefined, category: SyncCategory): boolean =>
  sync?.[category] ?? category !== 'pluginEnv';

/**
 * What this host sends, and the only form it accepts: the item itself, null when its category is switched off,
 * a plugin without its `env` unless that switch is on.
 */
export function forSync(item: GroupItem, sync: SyncSettings | undefined): GroupItem | null {
  const category = categoryOf(item.key);
  if (category && !syncOn(sync, category)) return null;
  if (category === 'plugins' && !syncOn(sync, 'pluginEnv') && item.body && typeof item.body === 'object') {
    const { env: _env, ...body } = item.body as Record<string, unknown>;
    return { ...item, body };
  }
  return item;
}

/** Config settings that are one item each. */
const SINGLE = ['notifications', 'defaultPermissionMode'] as const;

/** The items the shared part of a config is made of. Built-in themes are code, not items. */
function itemsOf(c: Partial<Config>): Map<string, unknown> {
  const items = new Map<string, unknown>();
  for (const p of c.projects ?? []) items.set(`project:${p.id}`, p);
  (c.groups ?? []).forEach((name, order) => items.set(`group:${name}`, { name, order }));
  for (const t of c.themes ?? []) if (!t.builtIn) items.set(`theme:${t.id}`, t);
  for (const p of c.plugins ?? []) items.set(`plugin:${p.name}`, p);
  for (const key of SINGLE) if (c[key] !== undefined) items.set(`setting:${key}`, c[key]);
  if (c.activeTheme !== undefined || c.activeGroup !== undefined)
    items.set('setting:ui', { activeTheme: c.activeTheme, activeGroup: c.activeGroup });
  return items;
}

/** JSON with sorted keys, to compare bodies whatever order their fields were written in. */
const canon = (value: unknown): string =>
  JSON.stringify(value ?? null, (_k, v) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v,
  );

interface Row {
  key: string;
  body: string | null;
  version: string;
  deleted: number;
}

const toItem = (r: Row): GroupItem => ({
  key: r.key,
  body: r.body === null ? null : JSON.parse(r.body),
  version: JSON.parse(r.version),
  deleted: !!r.deleted,
});

export class GroupStore {
  #db: DatabaseSync;
  /** This host's id in every version vector. */
  readonly hostId: string;
  #listeners: ((key: string) => void)[] = [];

  constructor(db: DatabaseSync, migrate: (module: string, statements: string[]) => void) {
    migrate('group', [
      // theirs: the other side's item while a conflict is open; the item itself stays as it is until it is settled.
      `CREATE TABLE group_items (key TEXT PRIMARY KEY, body TEXT, version TEXT NOT NULL,
         deleted INTEGER NOT NULL DEFAULT 0, theirs TEXT)`,
      'CREATE TABLE group_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
    ]);
    this.#db = db;
    this.hostId = this.meta('host') ?? this.setMeta('host', randomUUID());
  }

  meta(key: string): string | null {
    return (
      (this.#db.prepare('SELECT value FROM group_meta WHERE key = ?').get(key) as { value: string } | undefined)
        ?.value ?? null
    );
  }

  setMeta(key: string, value: string): string {
    this.#db.prepare('INSERT OR REPLACE INTO group_meta (key, value) VALUES (?, ?)').run(key, value);
    return value;
  }

  #transaction<T>(fn: () => T): T {
    this.#db.exec('BEGIN');
    try {
      const result = fn();
      this.#db.exec('COMMIT');
      return result;
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  /** Called with the key of every item that changed, here or through a merge. */
  onChange(listener: (key: string) => void): void {
    this.#listeners.push(listener);
  }

  get(key: string): GroupItem | undefined {
    const row = this.#db.prepare('SELECT key, body, version, deleted FROM group_items WHERE key = ?').get(key);
    return row && toItem(row as unknown as Row);
  }

  /** Every item, tombstones included. */
  list(): GroupItem[] {
    return (
      this.#db.prepare('SELECT key, body, version, deleted FROM group_items ORDER BY key').all() as unknown as Row[]
    ).map(toItem);
  }

  /** Add or change an item as this host: its counter goes up by one. */
  put(key: string, body: unknown): GroupItem {
    // A revoke is final: a plain write never brings a revoked device back (a new key is a new device id).
    const have = this.get(key);
    if (have?.deleted && kindOf(key) === 'device') return have;
    return this.#write(key, body, false);
  }

  /** Remove an item: it stays as a tombstone so the removal syncs. For a device this is the revoke. */
  remove(key: string): GroupItem | undefined {
    const have = this.get(key);
    return have && !have.deleted ? this.#write(key, null, true) : undefined;
  }

  #write(key: string, body: unknown, deleted: boolean): GroupItem {
    const version = { ...this.get(key)?.version };
    version[this.hostId] = (version[this.hostId] ?? 0) + 1;
    // An open conflict stays open (theirs is kept) until it is settled.
    this.#db
      .prepare(
        `INSERT INTO group_items (key, body, version, deleted) VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET body = excluded.body, version = excluded.version, deleted = excluded.deleted`,
      )
      .run(key, deleted ? null : JSON.stringify(body), JSON.stringify(version), deleted ? 1 : 0);
    this.#listeners.forEach((l) => l(key));
    return { key, body: deleted ? null : body, version, deleted };
  }

  /**
   * Take an item from another host. Newer replaces ours, older and equal change nothing; a conflict keeps our item
   * and parks theirs until it is settled. Returns how the incoming item compares to ours.
   */
  merge(incoming: GroupItem): Order {
    const ours = this.get(incoming.key);
    if (ours && kindOf(incoming.key) === 'device' && !this.#deviceMayChange(ours, incoming)) return 'older';
    let order = ours ? compareItems(incoming, ours) : 'newer';
    // Two hosts wrote one conversation's item (the old owner came back before it saw the takeover): the latest
    // claim wins, nothing to ask the user.
    if (ours && order === 'conflict' && kindOf(incoming.key) === 'session') {
      // Two claims of the same rank (both hosts took it while apart): the host id settles it the same way on both.
      const claimed = (i: GroupItem) => {
        const b = i.body as { claim?: number; hostId?: string } | null;
        return b?.claim ? `${String(b.claim).padStart(9, '0')} ${b.hostId}` : '';
      };
      if (claimed(incoming) < claimed(ours)) return 'older';
      if (claimed(incoming) > claimed(ours)) {
        incoming = { ...incoming, version: joinVersions(ours.version, incoming.version) };
        order = 'newer';
      }
    }
    // Both hosts made the same change (e.g. imported the same config.json): not a conflict, the versions just join.
    if (
      ours &&
      order === 'conflict' &&
      ours.deleted === incoming.deleted &&
      canon(ours.body) === canon(incoming.body)
    ) {
      incoming = { ...incoming, version: joinVersions(ours.version, incoming.version) };
      order = 'newer';
    }
    if (order === 'newer') {
      this.#db
        .prepare('INSERT OR REPLACE INTO group_items (key, body, version, deleted, theirs) VALUES (?, ?, ?, ?, NULL)')
        .run(
          incoming.key,
          incoming.deleted ? null : JSON.stringify(incoming.body),
          JSON.stringify(incoming.version),
          incoming.deleted ? 1 : 0,
        );
      this.#listeners.forEach((l) => l(incoming.key));
    } else if (order === 'conflict') {
      this.#db.prepare('UPDATE group_items SET theirs = ? WHERE key = ?').run(JSON.stringify(incoming), incoming.key);
    }
    return order;
  }

  /** A device keeps its key (a new key is a new device) and a revoke is never undone; anything else is refused and logged. */
  #deviceMayChange(ours: GroupItem, incoming: GroupItem): boolean {
    const key = (i: GroupItem) => canon((i.body as { publicKey?: unknown } | null)?.publicKey);
    const refused =
      ours.deleted && !incoming.deleted
        ? 'revoked'
        : ours.body && incoming.body && key(ours) !== key(incoming)
          ? 'key'
          : '';
    if (refused)
      console.warn(
        `shub: refused ${incoming.key} from another host (${refused === 'key' ? 'different public key' : 'it was revoked here'})`,
      );
    return !refused;
  }

  /** Items with an open conflict, with the other side's version. */
  conflicts(): { ours: GroupItem; theirs: GroupItem }[] {
    const rows = this.#db.prepare('SELECT key, theirs FROM group_items WHERE theirs IS NOT NULL').all() as {
      key: string;
      theirs: string;
    }[];
    return rows.map((r) => ({ ours: this.get(r.key)!, theirs: JSON.parse(r.theirs) }));
  }

  /**
   * Settle an open conflict with one whole version. It is stored as a new version that has seen both, so it
   * supersedes them everywhere; returns false when the item has no open conflict.
   */
  resolve(key: string, pick: 'ours' | 'theirs'): boolean {
    const c = this.conflicts().find((x) => x.ours.key === key);
    if (!c) return false;
    const chosen = pick === 'ours' ? c.ours : c.theirs;
    const version = { ...c.ours.version };
    for (const [host, n] of Object.entries(c.theirs.version)) version[host] = Math.max(version[host] ?? 0, n);
    version[this.hostId] = (version[this.hostId] ?? 0) + 1;
    this.#db
      .prepare('INSERT OR REPLACE INTO group_items (key, body, version, deleted, theirs) VALUES (?, ?, ?, ?, NULL)')
      .run(key, chosen.deleted ? null : JSON.stringify(chosen.body), JSON.stringify(version), chosen.deleted ? 1 : 0);
    this.#listeners.forEach((l) => l(key));
    return true;
  }

  /** The synced part of a config (paths as stored, with `~`), built from the live items. */
  config(): Partial<Config> {
    const live = this.list().filter((i) => !i.deleted);
    const of = (kind: string) => live.filter((i) => kindOf(i.key) === kind).map((i) => i.body as never);
    const config: Record<string, unknown> = {
      projects: (of('project') as { order: number }[]).sort((a, b) => a.order - b.order),
      groups: (of('group') as { name: string; order: number }[]).sort((a, b) => a.order - b.order).map((g) => g.name),
      themes: of('theme'),
      plugins: of('plugin'),
    };
    for (const key of SINGLE) {
      const item = live.find((i) => i.key === `setting:${key}`);
      if (item) config[key] = item.body;
    }
    // Read only, for the migration into the active theme (server/config); never written back.
    const legacyTerminal = live.find((i) => i.key === 'setting:terminal');
    if (legacyTerminal) config.terminal = legacyTerminal.body;
    Object.assign(config, live.find((i) => i.key === 'setting:ui')?.body);
    return config as Partial<Config>;
  }

  /** Make the items match `config`: changed or new ones get a new version, missing ones become tombstones. */
  setConfig(config: Partial<Config>): void {
    const wanted = itemsOf(config);
    this.#transaction(() => {
      for (const [key, body] of wanted) {
        const have = this.get(key);
        if (!have || have.deleted || canon(have.body) !== canon(body)) this.put(key, body);
      }
      for (const item of this.list())
        if (!item.deleted && kindOf(item.key) !== 'device' && !wanted.has(item.key)) this.remove(item.key);
    });
  }

  /** First start: turn an existing config.json into items. Returns false when this was done before. */
  importConfig(config: Partial<Config>): boolean {
    if (this.imported()) return false;
    this.setConfig(config);
    this.setMeta('imported', '1');
    return true;
  }

  imported(): boolean {
    return this.meta('imported') !== null;
  }
}

/** The open conflicts as the UI shows them: each side with the hosts that made changes the other lacks. */
export function conflictViews(group: GroupStore): GroupConflict[] {
  const name = (id: string) => (group.get(`device:${id}`)?.body as { name?: string } | null)?.name ?? id;
  const side = (a: GroupItem, b: GroupItem): ConflictSide => ({
    hosts: Object.keys(a.version)
      .filter((h) => a.version[h] > (b.version[h] ?? 0))
      .map(name),
    body: a.body,
    deleted: a.deleted,
  });
  return group.conflicts().map(({ ours, theirs }) => ({
    key: ours.key,
    ours: side(ours, theirs),
    theirs: side(theirs, ours),
  }));
}

/**
 * How long a shutdown waits for the sync tool after writing the folder. A file takes 2 to 3 s to reach a Syncthing peer
 * on a LAN, and Ubuntu kills the whole user manager 5 s after it asked it to stop. shortcut: fixed; ask the tool when
 * one is known.
 */
const HANDOVER_WAIT_MS = 3_500;

/** systemd is taking the machine down (poweroff or reboot), not only this service. */
export function machineStopping(): boolean {
  try {
    return execFileSync('systemctl', ['is-system-running'], { encoding: 'utf8' }).trim() === 'stopping';
  } catch (err) {
    return String((err as { stdout?: string }).stdout ?? '').trim() === 'stopping'; // non-zero exit when not "running"
  }
}

export function create(ctx: Context, services: Services): { module: ShubModule; service: GroupStore } {
  const group = new GroupStore(services.state.db, services.state.migrate);
  // Hosts only trust each other's devices over the tailnet (sync.ts); everything else travels through the folder.
  const sync = new HostSync(group, {
    url: () => publicUrl(services.config.get()),
    onMerged: () => {
      services.auth.applyGroup();
      ctx.bus.emit({ type: 'conflicts.changed' });
    },
  });
  const moved = new Map<string, string>(); // session id -> the host its row last said it moved to
  const folder = new FolderSync(group, {
    folder: () => syncFolder(services.config.get()),
    sync: () => services.config.get().sync,
    onMerged: () => {
      services.config.reload();
      ctx.bus.emit({ type: 'conflicts.changed' });
    },
    onScan: async () => {
      // Another host took a conversation over: stop our process, or two Claudes write one transcript. Every scan,
      // not only after a merge: the claim may have arrived before a restart or a suspend.
      // A fork still carries the original's id until Claude reports its own.
      const own = services.sessions.list().filter((s) => !services.sessions.forking(s.id));
      for (const s of takenOver(group, own)) {
        console.log(`shub: handover ${s.claudeSessionId}: another host owns it now, pausing ${s.id}`);
        services.sessions.pause(s.id, 'group:take-over', false);
      }
      sleepOutdated();
      const said = JSON.stringify(
        remoteSessions(group)
          .filter((r) => r.bot)
          .map((r) => [r.bot, r.saidAt, r.running]),
      );
      if (said !== botItems) {
        botItems = said;
        ctx.bus.emit({ type: 'bots.changed' });
      }
      // A claim may reach a row that is paused already: send those whose movedTo changed.
      for (const s of services.sessions.list()) {
        if ((s.movedTo ?? '') === (moved.get(s.id) ?? '')) continue;
        moved.set(s.id, s.movedTo ?? '');
        services.sessions.refresh(s.id);
      }
      transcripts.publishSessions();
      await transcripts.sync();
      await adopt();
    },
  });
  const transcripts: Transcripts = new Transcripts(group, {
    folder: () => syncFolder(services.config.get()),
    sync: () => services.config.get().sync,
    projects: () => services.config.get().projects,
    sessions: () => services.sessions.list(),
    hostName: hostname(),
    stopping: machineStopping,
  });
  const localSize = (path: string, id: string) => transcripts.localSize(path, id);
  const offers = () =>
    syncOn(services.config.get().sync, 'sessions')
      ? continuable(group, services.config.get().projects, localSize, (id) => folder.owner(id)).filter(
          (o) => !liveHere(o.claudeSessionId),
        )
      : [];
  const liveHere = (claudeSessionId: string) =>
    services.sessions
      .list()
      .some((s) => s.claudeSessionId === claudeSessionId && !['paused', 'exited'].includes(s.status));
  const picking = new Set<string>(); // one start per conversation: a scan and a click may meet
  /** Start the conversation here; the old row (paused when another host took it over) gives way to the new one. */
  async function pickUp(
    r: { claudeSessionId: string; projectId: string; cwd: string; name: string },
    actor: string,
    takeOver: boolean,
  ): Promise<Session | undefined> {
    if (picking.has(r.claudeSessionId) || liveHere(r.claudeSessionId)) return;
    picking.add(r.claudeSessionId);
    try {
      const old = services.sessions.list().filter((s) => s.claudeSessionId === r.claudeSessionId);
      const session = await services.sessions.start(
        {
          kind: 'claude',
          projectId: r.projectId,
          cwd: r.cwd,
          resumeClaudeSessionId: r.claudeSessionId,
          name: r.name,
          takeOver,
        },
        actor,
      );
      // Only now: a start that fails leaves the row as it was.
      for (const s of old) if (s.status === 'paused' && s.id !== session.id) services.sessions.close(s.id, actor);
      console.log(`shub: handover ${r.claudeSessionId}: ${takeOver ? 'continued' : 'adopted'} as ${session.id}`);
      return session;
    } finally {
      picking.delete(r.claudeSessionId);
    }
  }
  /** Resume here what another host had open when its machine shut down (start() claims it and runs the guards). */
  async function adopt(): Promise<void> {
    if (!syncOn(services.config.get().sync, 'sessions')) return;
    for (const r of handovers(group, services.config.get().projects, localSize)) {
      // A bot has one chat: the newer of the two. Ours is, so theirs is only pointed to.
      const mine = r.bot ? botChat(r.bot) : undefined;
      if (mine && mine.claudeSessionId !== r.claudeSessionId && saidAt(mine) >= (r.saidAt ?? '')) {
        services.sessions.setOtherChat(mine.id, { claudeSessionId: r.claudeSessionId, host: r.host, replaced: false });
        continue;
      }
      await pickUp(r, 'shub:handover', false).catch((err) =>
        console.error(`shub: handover ${r.claudeSessionId}: adopt failed`, err),
      );
    }
  }
  /** The session that is this bot's chat on this host. */
  const botChat = (slug: string) =>
    services.sessions
      .list()
      .filter((s) => s.bot === slug && !s.parentId && s.status !== 'exited')
      .at(-1);
  /** Our idle bot chats that a newer one on another host replaces: asleep, so one chat is live. */
  function sleepOutdated(): void {
    for (const s of services.sessions.list()) {
      if (!s.bot || s.parentId || !['new', 'your-turn', 'waiting'].includes(s.status)) continue;
      if (botChat(s.bot)?.id === s.id && botElsewhere(group, s.bot, saidAt(s))?.running)
        services.sessions.pause(s.id, 'shub:handover', false);
    }
  }
  let botItems = ''; // what the group said about bot chats at the last scan
  const timers: ReturnType<typeof setInterval>[] = [];
  const actions = [
    ['challenge', ROUTES.groupChallenge],
    ['session', ROUTES.groupSession],
    ['pull', ROUTES.groupPull],
    ['push', ROUTES.groupPush],
  ] as const;
  return {
    module: {
      name: 'group',
      routes(router) {
        // Public: the hosts have no login, the handler checks the key and the group itself.
        for (const [action, spec] of actions)
          router.add(
            spec,
            async (req) =>
              sync.handle(action, await req.json(), /^Bearer\s+(\S+)$/i.exec(req.raw.headers.authorization ?? '')?.[1]),
            { public: true },
          );
        // The bodies may hold secrets and a pick rewrites config: only the user, never a session or plugin token.
        router.add(ROUTES.groupConflicts, (req) => {
          requireUser(req.caller);
          return conflictViews(group);
        });
        router.add(ROUTES.groupResolve, async (req) => {
          requireUser(req.caller);
          const { key, pick } = (await req.json()) as { key?: unknown; pick?: unknown };
          if (typeof key !== 'string' || (pick !== 'ours' && pick !== 'theirs'))
            throw new HttpError(400, 'bad request');
          // Host levels and names are settled on the machine itself, never from a phone (docs/SECURITY.md).
          if (kindOf(key) === 'device' && req.caller.level) throw new HttpError(403, 'only on the machine itself');
          if (!group.resolve(key, pick)) throw new HttpError(404, 'no open conflict for that item');
          services.config.reload();
          ctx.bus.emit({ type: 'conflicts.changed' });
          return { ok: true };
        });
        // The join: allowed to a trusted host or a browser approved here just now, never to a code alone.
        const joiner = (req: { caller: Caller; raw: IncomingMessage }) => {
          requireUser(req.caller);
          const kind = services.auth.joinKind(req.raw, req.caller);
          if (!kind) throw new HttpError(403, 'only possible on a trusted host or by a browser approved here');
          return kind;
        };
        router.add(ROUTES.groupJoinOffer, (req) => (joiner(req), sync.info()));
        router.add(ROUTES.groupJoin, async (req) => {
          const kind = joiner(req);
          sync.join((await req.json<{ host?: unknown }>()).host);
          if (kind === 'approved') services.auth.finishJoin(req.caller);
          return { ok: true };
        });
        router.add(ROUTES.groupPeers, (req) => {
          requireUser(req.caller);
          return sync.peers();
        });
        router.add(ROUTES.groupTranscripts, (req) => {
          requireUser(req.caller);
          return transcripts.progress();
        });
        router.add(ROUTES.groupHandovers, (req) => {
          requireUser(req.caller);
          return offers().map(({ cwd: _cwd, ...offer }) => offer);
        });
        router.add(ROUTES.groupContinue, async (req) => {
          requireUser(req.caller);
          const { claudeSessionId } = await req.json<{ claudeSessionId?: unknown }>();
          // Asked again here: the owner may have come back since the list was shown.
          const offer = offers().find((o) => o.claudeSessionId === claudeSessionId);
          if (!offer) throw new HttpError(409, 'not on offer any more: its machine is back, or it was picked up');
          const session = await pickUp(offer, 'shub:continue-here', true);
          if (!session) throw new HttpError(409, 'already being started');
          return session;
        });
        router.add(ROUTES.groupFolder, (req) => {
          requireUser(req.caller);
          return folder.status();
        });
      },
      start() {
        // A URL set later (phone setup) is published as soon as the config changes.
        ctx.bus.on((e) => e.type === 'config.changed' && sync.announce());
        sync.start();
        transcripts.watch();
        folder.start();
        // Another folder: read it at once, not at the next minute.
        let current = syncFolder(services.config.get());
        ctx.bus.on((e) => {
          if (e.type !== 'config.changed' || syncFolder(services.config.get()) === current) return;
          current = syncFolder(services.config.get());
          folder.scan();
        });
        // The list also follows renames and new activity between scans.
        const timer = setInterval(() => {
          transcripts.publishSessions();
          transcripts.watch();
        }, 60_000);
        timer.unref();
        timers.push(timer);
      },
      // Before any other module stops: at a poweroff there are only seconds.
      beforeStop: async () => {
        // Nothing may publish after the release and call the dying sessions running again.
        folder.stop();
        transcripts.unwatch();
        timers.forEach(clearInterval);
        // Machine shutdown, not just a shub restart (tmux keeps the sessions then): hand the open ones over.
        const down = machineStopping();
        console.log(`shub: handover: stopping, machine shutdown: ${down ? 'yes' : 'no'}`);
        if (!down) return;
        try {
          const released = await transcripts.release();
          folder.flush();
          folder.beat(true);
          console.log(`shub: handover: released ${released.length} conversations ${released.join(' ')}`);
          // The sync tool has to carry the files off before the machine goes: give it a moment.
          if (released.length) await new Promise((r) => setTimeout(r, HANDOVER_WAIT_MS));
        } catch (err) {
          console.error('shub: handover: release failed', err);
        }
      },
      stop: () => sync.stop(),
    },
    service: group,
  };
}
