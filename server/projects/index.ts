// Project, theme and settings routes on top of the config store, gated by the permission model.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  ROUTES,
  SYNC_CATEGORIES,
  terminalSettingsError,
  type ButtonDef,
  type ChildWorktree,
  type Config,
  type CloneRequest,
  type CreateProjectRequest,
  type MainCheckout,
  type Project,
  type ProjectIcon,
  type TerminalSettings,
  type ThemeDef,
  type Visibility,
  type WorktreeState,
} from '../../shared/api.ts';
import { expandHome, remoteIcon, setThemeTerminal } from '../config/index.ts';
import type { Context } from '../context.ts';
import type { ShubModule } from '../module.ts';
import { HttpError, requireRight, requireUser, type Request, type Router } from '../api/router.ts';
import { gate } from '../permissions/gate.ts';
import type { PermissionAction, Services } from '../services.ts';
import { cloneOptions, cloneRepo } from './clone.ts';
import { importCandidates } from './import.ts';
import { updateMainCheckout } from './main-checkout.ts';
import {
  BUSY_MS,
  CHILD_MIGRATIONS,
  childRows,
  processCwds,
  forgetChild,
  newestTranscript,
  type ChildRow,
} from './children.ts';
import { KEEP, listWorktrees, pruneWorktrees, removeWorktree, worktreeOverview } from './worktrees.ts';
import { isLaunchPermissionMode, isPermissionMode } from '../sessions/launch.ts';

const VISIBILITIES: Visibility[] = ['pinned', 'dormant'];
const ASKS: ButtonDef['ask'][] = ['nothing', 'text', 'number', 'pick-worktree'];

function bad(message: string): never {
  throw new HttpError(400, message);
}

function str(value: unknown, field: string, max = 200): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) bad(`${field} must be a non-empty string`);
  return value.trim();
}

/** `missingOk`: a path that does not exist yet passes (projectCreate with `create: true` makes it later). */
function dirPath(value: unknown, missingOk = false): string {
  const path = str(value, 'path', 4096);
  if (!isAbsolute(path)) bad('path must be absolute');
  const stat = statSync(path, { throwIfNoEntry: false });
  if (stat ? !stat.isDirectory() : !missingOk) bad('path is not a directory');
  return resolve(path);
}

function icon(value: unknown): ProjectIcon {
  const v = value as ProjectIcon;
  if (v?.kind === 'auto') return { kind: 'auto' };
  if (v?.kind === 'symbol')
    return { kind: 'symbol', symbol: str(v.symbol, 'icon.symbol', 8), color: str(v.color, 'icon.color', 40) };
  if (v?.kind === 'image') {
    const path = str(v.path, 'icon.path', 4096);
    if (!/^(data:image\/|https:\/\/)/.test(path)) bad('icon.path must be a data:image URL or an https:// URL');
    return { kind: 'image', path };
  }
  bad('icon.kind must be auto, symbol or image');
}

/** Whitelists the known keys: nothing else reaches the config, the launch argv or buttonPrompt. */
export function buttons(value: unknown): ButtonDef[] {
  if (!Array.isArray(value)) bad('buttons must be an array');
  return value.map((b: ButtonDef, i) => {
    if (!ASKS.includes(b?.ask)) bad(`buttons[${i}].ask is invalid`);
    if (typeof b.confirm !== 'boolean') bad(`buttons[${i}].confirm must be a boolean`);
    const out: ButtonDef = {
      id: str(b.id, `buttons[${i}].id`, 64),
      label: str(b.label, `buttons[${i}].label`, 80),
      ask: b.ask,
      confirm: b.confirm,
    };
    for (const key of ['skill', 'prompt'] as const) {
      if (b[key] === undefined) continue;
      if (typeof b[key] !== 'string') bad(`buttons[${i}].${key} must be a string`);
      out[key] = b[key];
    }
    if (b.permissionMode !== undefined) {
      if (!isPermissionMode(b.permissionMode)) bad(`buttons[${i}].permissionMode is invalid`);
      out.permissionMode = b.permissionMode;
    }
    if (b.lockDefaultMode !== undefined) {
      if (typeof b.lockDefaultMode !== 'boolean') bad(`buttons[${i}].lockDefaultMode must be a boolean`);
      out.lockDefaultMode = b.lockDefaultMode;
    }
    return out;
  });
}

function mainCheckout(value: unknown): MainCheckout | undefined {
  if (value === null) return undefined;
  const v = value as MainCheckout;
  const minutes = v?.updateMinutes;
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) bad('mainCheckout.updateMinutes must be 0 to 1440');
  return {
    branch: str(v.branch, 'mainCheckout.branch', 200),
    updateMinutes: minutes,
    ...(v.protect === false && { protect: false }),
  };
}

function slug(name: string, taken: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'project';
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

function addGroup(config: Config, group: string): void {
  if (group && !config.groups.includes(group)) config.groups.push(group);
}

type ProjectInput = Partial<Omit<Project, 'id' | 'order'>>;

function parseProject(body: ProjectInput, partial: boolean, create = false): ProjectInput {
  const out: ProjectInput = {};
  if (!partial || body.name !== undefined) out.name = str(body.name, 'name', 80);
  if (!partial || body.path !== undefined) out.path = dirPath(body.path, create);
  if (body.group !== undefined)
    out.group = typeof body.group === 'string' ? body.group.trim() : bad('group must be a string');
  if (body.visibility !== undefined) {
    out.visibility = VISIBILITIES.includes(body.visibility) ? body.visibility : bad('visibility is invalid');
  }
  if (body.icon !== undefined) out.icon = icon(body.icon);
  if (body.buttons !== undefined) out.buttons = buttons(body.buttons);
  // null switches the protection off; Object.assign then leaves `mainCheckout: undefined`, which JSON drops.
  if (body.mainCheckout !== undefined) out.mainCheckout = mainCheckout(body.mainCheckout);
  return out;
}

/** Buttons can start sessions in any permission mode, so creating a project with buttons needs the buttons approval too. */
export function createActions(input: ProjectInput): PermissionAction[] {
  const actions: PermissionAction[] = [{ kind: 'projects.write', projectId: null }];
  if (input.buttons) {
    actions.push({ kind: 'buttons.write', projectId: null, diff: `+ ${JSON.stringify(input.buttons, null, 2)}` });
  }
  return actions;
}

function projectRoutes(services: Services, router: Router): void {
  const config = services.config;
  const existing = (id: string): Project =>
    config.project(id) ??
    (() => {
      throw new HttpError(404, 'no such project');
    })();

  router.add(ROUTES.config, (req) => {
    requireRight(req.caller, 'read');
    const c = config.get();
    // A plugin's env may hold secrets: only the user sees it, not sessions or plugins.
    if (req.caller.kind === 'user' || req.caller.kind === 'cli') return c;
    return { ...c, plugins: c.plugins.map(({ env: _, ...p }) => p) };
  });
  router.add(ROUTES.projects, (req) => {
    requireRight(req.caller, 'read');
    return config.projectViews();
  });

  router.add(ROUTES.projectCreate, async (req) => {
    const body = await req.json<CreateProjectRequest>();
    if (body.create !== undefined && typeof body.create !== 'boolean') bad('create must be a boolean');
    const input = parseProject(body, false, body.create);
    const actions = createActions(input);
    return gate(
      services,
      req.caller,
      actions,
      {
        action: input.buttons ? 'buttons.write' : 'projects.write',
        projectId: null,
        summary: `Add project ${input.name}`,
        detail: JSON.stringify(input, null, 2),
      },
      () => {
        // Only once the change is allowed: a new folder with an empty git repository.
        if (body.create && !existsSync(input.path!)) {
          mkdirSync(input.path!, { recursive: true });
          execFileSync('git', ['init', '-q'], { cwd: input.path, stdio: 'pipe' });
        }
        let id = '';
        config.update((c) => {
          if (c.projects.some((p) => p.path === input.path)) throw new HttpError(409, 'project with this path exists');
          id = slug(input.name!, new Set(c.projects.map((p) => p.id)));
          const order = Math.max(-1, ...c.projects.map((p) => p.order)) + 1;
          c.projects.push({
            id,
            name: input.name!,
            path: input.path!,
            group: input.group ?? '',
            visibility: input.visibility ?? 'pinned',
            order,
            icon: input.icon ?? { kind: 'auto' },
            buttons: input.buttons ?? [],
            ...(input.mainCheckout && { mainCheckout: input.mainCheckout }),
          });
          addGroup(c, input.group ?? '');
        }, req.caller.id);
        return config.projectView(id)!;
      },
    );
  });

  router.add(ROUTES.projectUpdate, async (req) => {
    const before = existing(req.params.id);
    const patch = parseProject(await req.json<ProjectInput>(), true);
    const actions: PermissionAction[] = [{ kind: 'projects.write', projectId: before.id }];
    if (patch.buttons) {
      const diff = `- ${JSON.stringify(before.buttons, null, 2)}\n+ ${JSON.stringify(patch.buttons, null, 2)}`;
      actions.push({ kind: 'buttons.write', projectId: before.id, diff });
    }
    return gate(
      services,
      req.caller,
      actions,
      {
        action: patch.buttons ? 'buttons.write' : 'projects.write',
        projectId: before.id,
        summary: `Change project ${before.name}`,
        detail: JSON.stringify(patch, null, 2),
      },
      () => {
        config.update((c) => {
          const project = c.projects.find((p) => p.id === before.id);
          if (!project) throw new HttpError(404, 'no such project');
          Object.assign(project, patch);
          addGroup(c, project.group);
        }, req.caller.id);
        return config.projectView(before.id)!;
      },
    );
  });

  router.add(ROUTES.projectDelete, (req) => {
    const project = existing(req.params.id);
    return gate(
      services,
      req.caller,
      [{ kind: 'projects.delete', projectId: project.id }],
      {
        action: 'projects.write',
        projectId: project.id,
        summary: `Remove project ${project.name}`,
        detail: project.path,
      },
      () => {
        // Only the config entry goes; the folder on disk is never touched.
        config.update((c) => void (c.projects = c.projects.filter((p) => p.id !== project.id)), req.caller.id);
        return { ok: true };
      },
    );
  });

  router.add(ROUTES.projectsReorder, async (req) => {
    const { ids } = await req.json<{ ids?: unknown }>();
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) bad('ids must be a list of project ids');
    return gate(
      services,
      req.caller,
      [{ kind: 'projects.write', projectId: null }],
      { action: 'projects.write', projectId: null, summary: 'Reorder projects', detail: ids.join('\n') },
      () => {
        config.update((c) => {
          const rank = (p: Project) => (ids.includes(p.id) ? ids.indexOf(p.id) : ids.length + p.order);
          c.projects.sort((a, b) => rank(a) - rank(b)).forEach((p, i) => (p.order = i));
        }, req.caller.id);
        return config.projectViews();
      },
    );
  });

  router.add(ROUTES.projectWorktrees, (req) => {
    requireRight(req.caller, 'read');
    return listWorktrees(existing(req.params.id).path);
  });

  // Cleanup section: every project's worktrees with their state. Writes are user only and plain git;
  // projects with a /worktree-close button close through a Claude session instead (web side).
  const sessionCwds = () => services.sessions.list().map((s) => s.cwd);
  const trackedMap = () => new Map(childRows(services.state).map((r) => [r.worktree_path, r]));
  const overview = (p: Project, fetch = false) =>
    worktreeOverview(p.id, p.path, sessionCwds(), { fetch, tracked: trackedMap() });
  router.add(ROUTES.worktrees, async (req) => {
    requireRight(req.caller, 'read');
    const fetch = req.query.get('fetch') === '1';
    const only = req.query.get('projectId');
    const projects = config.get().projects.filter((p) => existsSync(p.path) && (!only || p.id === only));
    const seen = new Set<string>();
    return (await Promise.all(projects.map((p) => overview(p, fetch))))
      .flat()
      .filter((w) => !seen.has(w.path) && seen.add(w.path));
  });

  // Worktrees sessions created, with what a click does there: resume the newest conversation, or start fresh.
  router.add(ROUTES.worktreeChildren, async (req): Promise<ChildWorktree[]> => {
    requireRight(req.caller, 'read');
    const fetch = req.query.get('fetch') === '1';
    const live = services.sessions.list();
    const held = new Set(live.flatMap((s) => (s.claudeSessionId ? [s.claudeSessionId] : [])));
    const procs = processCwds('claude');
    const closed = services.sessions.closedClaudeIds();
    const byProject = new Map<string, ChildRow[]>();
    for (const r of childRows(services.state))
      byProject.set(r.project_id ?? '', [...(byProject.get(r.project_id ?? '') ?? []), r]);
    const out: ChildWorktree[] = [];
    for (const [projectId, rows] of byProject) {
      const p = config.project(projectId);
      if (!p || !existsSync(p.path)) continue;
      const tracked = new Map<string, ChildRow>(rows.map((r) => [r.worktree_path, r]));
      const infos = await worktreeOverview(p.id, p.path, sessionCwds(), { fetch, tracked, onlyTracked: true });
      // Removed (closed) worktrees leave the list for good.
      for (const r of rows)
        if (!infos.some((i) => i.path === r.worktree_path) && !existsSync(r.worktree_path))
          forgetChild(services.state, r.worktree_path);
      for (const info of infos) {
        const newest = newestTranscript(info.path, held);
        out.push({
          ...info,
          originSessionId: tracked.get(info.path)!.origin_session_id,
          conversation: newest?.claudeSessionId ?? null,
          busy:
            procs.has(info.path) ||
            (!!newest && !closed.has(newest.claudeSessionId) && Date.now() - newest.mtime < BUSY_MS),
        });
      }
    }
    return out;
  });

  router.add(ROUTES.worktreeRemove, async (req) => {
    requireUser(req.caller);
    const { projectId, path } = await req.json<{ projectId?: unknown; path?: unknown }>();
    const project = existing(String(projectId));
    const w = (await overview(project)).find((x) => x.path === path);
    if (!w) throw new HttpError(404, 'no such worktree');
    try {
      return { branchDeleted: await removeWorktree(project.path, w) };
    } catch (err) {
      throw new HttpError(409, err instanceof Error ? err.message : String(err));
    }
  });

  router.add(ROUTES.worktreePrune, async (req) => {
    requireUser(req.caller);
    const { projectId } = await req.json<{ projectId?: unknown }>();
    await pruneWorktrees(existing(String(projectId)).path);
    return { ok: true };
  });

  // Folder browser for the project form: browsers never hand out real paths, so the server lists its own folders.
  router.add(ROUTES.folders, (req) => {
    requireUser(req.caller);
    const path = dirPath(req.query.get('path') || homedir());
    const folders = readdirSync(path, { withFileTypes: true })
      .filter((d) => !d.name.startsWith('.') && statSync(join(path, d.name), { throwIfNoEntry: false })?.isDirectory())
      .map((d) => d.name)
      .sort((x, y) => x.localeCompare(y));
    return { path, parent: path === '/' ? null : dirname(path), folders };
  });

  router.add(ROUTES.cloneOptions, async (req) => {
    requireUser(req.caller);
    return cloneOptions(config.get().projectsRoot, req.query.get('source'));
  });

  router.add(ROUTES.projectClone, async (req) => {
    requireUser(req.caller);
    return { path: await cloneRepo(config.get().projectsRoot, await req.json<CloneRequest>()) };
  });

  router.add(ROUTES.importCandidates, (req) => {
    requireUser(req.caller);
    const known = new Set(config.get().projects.map((p) => p.path));
    return importCandidates(undefined, known).map((c) => ({ ...c, resolvedIcon: remoteIcon(c.path) }));
  });
}

function settingsRoutes(services: Services, router: Router): void {
  const config = services.config;
  router.add(ROUTES.themes, async (req: Request) => {
    requireUser(req.caller);
    const id = req.params.id;
    if (!/^[a-z0-9-]{1,40}$/.test(id)) bad('theme id must match [a-z0-9-]');
    const body = await req.json<Partial<ThemeDef>>();
    if (config.get().themes.some((t) => t.id === id && t.builtIn)) bad('built-in themes cannot be changed');
    const tokens = body.tokens ?? {};
    if (typeof tokens !== 'object' || !Object.values(tokens).every((v) => typeof v === 'string')) {
      bad('tokens must map token names to CSS colours');
    }
    const theme: ThemeDef = { id, name: str(body.name, 'name', 60), builtIn: false, tokens };
    if (body.base !== undefined) theme.base = str(body.base, 'base', 40);
    if (body.terminal !== undefined) {
      const error = terminalSettingsError(body.terminal);
      if (error) bad(error);
      theme.terminal = body.terminal;
    } else {
      // Editing the colours keeps the theme's terminal look.
      const old = config.get().themes.find((t) => t.id === id)?.terminal;
      if (old) theme.terminal = old;
    }
    config.update((c) => {
      c.themes = [...c.themes.filter((t) => t.id !== id), theme];
    }, req.caller.id);
    return theme;
  });

  router.add(ROUTES.settings, async (req) => {
    requireUser(req.caller);
    const body =
      await req.json<
        Partial<
          Pick<
            Config,
            | 'activeTheme'
            | 'notifications'
            | 'breaks'
            | 'groups'
            | 'defaultPermissionMode'
            | 'activeGroup'
            | 'sync'
            | 'syncFolder'
            | 'projectsRoot'
            | 'trustSessions'
            | 'autoStartLimit'
            | 'acceptRemote'
          > & { terminal: Partial<TerminalSettings> }
        >
      >();
    const current = config.get();
    if (body.activeTheme !== undefined && !current.themes.some((t) => t.id === body.activeTheme)) bad('unknown theme');
    if (body.groups !== undefined && !(Array.isArray(body.groups) && body.groups.every((g) => typeof g === 'string'))) {
      bad('groups must be a list of strings');
    }
    if (body.defaultPermissionMode !== undefined && !isLaunchPermissionMode(body.defaultPermissionMode)) {
      bad('unknown permission mode');
    }
    if (body.trustSessions !== undefined && typeof body.trustSessions !== 'boolean')
      bad('trustSessions must be true or false');
    if (body.autoStartLimit !== undefined && !(Number.isInteger(body.autoStartLimit) && body.autoStartLimit >= 1))
      bad('autoStartLimit must be a whole number, 1 or more');
    if (body.acceptRemote !== undefined && typeof body.acceptRemote !== 'boolean')
      bad('acceptRemote must be true or false');
    if (body.syncFolder !== undefined) {
      if (typeof body.syncFolder !== 'string') bad('syncFolder must be a string');
      const path = body.syncFolder.trim() && expandHome(body.syncFolder.trim(), homedir());
      if (path && (!isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isDirectory()))
        bad('syncFolder must be an existing folder (absolute path or ~/...)');
    }
    if (body.projectsRoot !== undefined) {
      if (typeof body.projectsRoot !== 'string') bad('projectsRoot must be a string');
      const path = body.projectsRoot.trim() && expandHome(body.projectsRoot.trim(), homedir());
      if (path && (!isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isDirectory()))
        bad('projectsRoot must be an existing folder (absolute path or ~/...)');
    }
    if (body.activeGroup !== undefined && typeof body.activeGroup !== 'boolean')
      bad('activeGroup must be true or false');
    if (body.terminal !== undefined) {
      const error = terminalSettingsError(body.terminal);
      if (error) bad(error);
    }
    const isObject = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
    if (body.sync !== undefined) {
      if (!isObject(body.sync)) bad('sync must be an object');
      for (const [k, v] of Object.entries(body.sync)) {
        if (!(SYNC_CATEGORIES as readonly string[]).includes(k) || typeof v !== 'boolean') bad(`sync.${k} is invalid`);
      }
    }
    if (body.notifications !== undefined) {
      if (!isObject(body.notifications)) bad('notifications must be an object');
      const known = Object.keys(current.notifications);
      for (const [k, v] of Object.entries(body.notifications)) {
        if (!known.includes(k) || typeof v !== 'boolean') bad(`notifications.${k} is invalid`);
      }
    }
    if (body.breaks !== undefined) {
      if (!isObject(body.breaks)) bad('breaks must be an object');
      for (const [k, v] of Object.entries(body.breaks)) {
        if (
          k === 'enabled' ? typeof v !== 'boolean' : !(k in current.breaks) || !Number.isInteger(v) || (v as number) < 1
        )
          bad(`breaks.${k} is invalid`);
      }
    }
    return config.update((c) => {
      if (body.breaks !== undefined) Object.assign(c.breaks, body.breaks);
      if (body.activeTheme !== undefined) c.activeTheme = body.activeTheme;
      if (body.groups !== undefined) c.groups = body.groups;
      if (body.notifications !== undefined) Object.assign(c.notifications, body.notifications);
      if (body.defaultPermissionMode !== undefined) c.defaultPermissionMode = body.defaultPermissionMode;
      if (body.activeGroup !== undefined) c.activeGroup = body.activeGroup;
      if (body.trustSessions !== undefined) c.trustSessions = body.trustSessions;
      if (body.autoStartLimit !== undefined) c.autoStartLimit = body.autoStartLimit;
      if (body.acceptRemote !== undefined) c.acceptRemote = body.acceptRemote;
      if (body.sync !== undefined) c.sync = { ...c.sync, ...body.sync };
      if (body.syncFolder !== undefined) c.syncFolder = body.syncFolder.trim() || undefined;
      if (body.projectsRoot !== undefined) c.projectsRoot = body.projectsRoot.trim() || undefined;
      // Terminal settings belong to the active theme; null resets a field to its default.
      if (body.terminal !== undefined) setThemeTerminal(c, body.terminal);
    }, req.caller.id);
  });
}

/** Every minute: update each protected main checkout whose interval is over (one git run per project at a time). */
function mainCheckoutUpdates(services: Services): { start(): void; stop(): void } {
  const last = new Map<string, number>();
  const busy = new Set<string>();
  const tick = () => {
    for (const p of services.config.get().projects) {
      const minutes = p.mainCheckout?.updateMinutes ?? 0;
      if (!minutes || busy.has(p.id) || !existsSync(p.path) || Date.now() - (last.get(p.id) ?? 0) < minutes * 60_000)
        continue;
      busy.add(p.id);
      last.set(p.id, Date.now());
      updateMainCheckout(p.path, p.mainCheckout!.branch)
        .then((result) => result.includes('instead of') && console.warn(`shub: ${p.name} main checkout ${result}`))
        .catch((err: Error) => console.error(`shub: updating ${p.name} main checkout failed:`, err.message))
        .finally(() => busy.delete(p.id));
    }
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    start() {
      tick();
      timer = setInterval(tick, 60_000);
      timer.unref();
    },
    stop: () => clearInterval(timer),
  };
}

/** What closing a session still keeps: uncommitted files and worktrees in use. Unpushed commits stay on their branch. */
const KEEP_ON_CLOSE: WorktreeState[] = KEEP.filter((s) => s !== 'not-pushed');

/**
 * Closing a session closes the worktrees it created, like the Cleanup section: plain `git worktree remove`
 * (never --force), or, with a /worktree-close button, that skill in a new session of the project.
 */
export async function closeChildrenOf(services: Services, sessionId: string): Promise<void> {
  const tracked = new Map(childRows(services.state).map((r) => [r.worktree_path, r]));
  for (const r of tracked.values()) {
    if (r.origin_session_id !== sessionId) continue;
    const p = services.config.project(r.project_id ?? '');
    if (!p || !existsSync(p.path)) continue;
    const cwds = services.sessions.list().map((s) => s.cwd);
    const w = (await worktreeOverview(p.id, p.path, cwds, { tracked, onlyTracked: true })).find(
      (x) => x.path === r.worktree_path,
    );
    if (!w || KEEP_ON_CLOSE.includes(w.state)) continue;
    const button = p.buttons.find((b) => b.skill === '/worktree-close');
    if (button) {
      await services.sessions
        .start({ projectId: p.id, kind: 'claude', buttonId: button.id, input: w.path }, 'system', true)
        .catch(() => undefined);
    } else {
      await removeWorktree(p.path, w, KEEP_ON_CLOSE).then(
        () => forgetChild(services.state, w.path),
        () => undefined,
      );
    }
  }
}

export function create(ctx: Context, services: Services): { module: ShubModule } {
  services.state.migrate('worktrees', CHILD_MIGRATIONS);
  ctx.bus.on((e) => {
    if (e.type === 'session.closed') void closeChildrenOf(services, e.sessionId).catch(() => undefined);
  });
  const updates = mainCheckoutUpdates(services);
  return {
    module: {
      name: 'projects',
      routes: (router) => {
        projectRoutes(services, router);
        settingsRoutes(services, router);
      },
      start: updates.start,
      stop: updates.stop,
    },
  };
}
