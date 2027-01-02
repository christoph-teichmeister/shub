// Reactive app state, loaded over HTTP and kept fresh by the /api/events WebSocket.
import type { Confirm } from '../views/Main/ConfirmDialog.svelte';
import { replacedBy } from '../bots.ts';
import { cacheNotificationAvatars } from '../notifyAvatars.ts';
import { newsIn, ring, unlockSound } from '../sound.ts';
import type {
  Bot,
  BreaksState,
  Approval,
  ChildWorktree,
  Config,
  Device,
  GroupConflict,
  DeviceLevel,
  PluginInfo,
  ProjectView,
  ServerEvent,
  Session,
  SessionStatus,
  StartSessionRequest,
  TerminalSettings,
  UpdateStatus,
  Usage,
} from '../../../../shared/api.ts';
import { API_VERSION, TERMINAL_SETTINGS_DEFAULTS, shownStatus, terminalSettingsError } from '../../../../shared/api.ts';
import { childStart } from '../children.ts';
import { blocksYou, placeSessions, bossOf } from '../status.ts';
import { store, stored, storedJson } from '../stored.ts';
import { pruneSessionKeys } from './views.svelte.ts';
import { applyTheme, findTheme } from '../tokens/tokens.ts';
import { api, ApiError, wsTarget, loadSound } from './api.ts';
import { requestChrome } from './chromePane.svelte.ts';
import { href } from './router.svelte.ts';
import { toast, toastError } from './toasts.svelte.ts';
import { canReloadNow, checkAppUpdate, idleState, markTerminalUse } from './loader.ts';
import { onResume } from './resume.ts';

export const app = $state({
  ready: false,
  /** True after a 401: the login / pairing view (not built yet) takes over. */
  authRequired: false,
  connected: false,
  /** The shown machine did not answer at all (network error, not an HTTP status). */
  unreachable: false,
  /** The events socket dropped and is trying again. */
  reconnecting: false,
  /** When the shown machine last answered a call: "Showing data from HH:MM" in the connection banner. */
  lastOkAt: null as number | null,
  /** API version of the shown machine when it differs from this app's (an older or newer shub there). */
  apiMismatch: null as number | null,
  config: null as Config | null,
  bots: [] as Bot[],
  projects: [] as ProjectView[],
  sessions: [] as Session[],
  /** GET /api/remote/crews: sessions this host started on paired machines. No terminal or page here. */
  crews: [] as Session[],
  /** Worktrees sessions created (GET /api/worktrees/children). */
  children: [] as ChildWorktree[],
  /** A session started from a terminal (`shub claude`): Main jumps there when that terminal is the open tab. */
  jump: null as { from: string; to: Session } | null,
  approvals: [] as Approval[],
  /** GET /api/group/conflicts: items changed on two machines while apart (header badge, Settings > Sync). */
  conflicts: [] as GroupConflict[],
  plugins: [] as PluginInfo[],
  /** GET /api/usage: the 5h/7d subscription limits for the sidebar footer. */
  usage: {} as Usage,
  /** GET /api/breaks: the break lock (full-screen lock, soft warning, live load). */
  breaks: null as BreaksState | null,
  /** GET /api/updates: the Settings notice and the dot on the user chip. */
  update: null as UpdateStatus | null,
  /** GET /api/auth/me: `{caller, device, local}`; `name` if the server ever sends one. */
  me: null as {
    name?: string;
    caller?: { kind: string; id: string; level?: DeviceLevel };
    device?: Device | null;
    /** A trusted machine or a Control phone: only here can devices be approved or raised. */
    local?: boolean;
    /** The host's own browser on loopback: only here can an update be installed or rolled back. */
    machine?: boolean;
  } | null,
  /** Bumped on devices.changed so Settings > Devices refetches. */
  devicesVersion: 0,
  /** Bumped per session on services.changed so views can refetch. */
  servicesVersion: {} as Record<string, number>,
  /** Bumped per session on session.messages so the chat view refetches. */
  messagesVersion: {} as Record<string, number>,
  /** Per bot session: the reply Claude is writing (session.stream), dropped by the chat once the transcript has it. */
  streams: {} as Record<string, { id: string; next: number; final: boolean; text: string } | undefined>,
  /** Sessions on their way out: tab and sidebar row fade and say "Closing" until they are dropped. */
  closing: {} as Record<string, boolean>,
  /** Bumped whenever the theme is re-applied (canvas consumers re-read tokens). */
  themeVersion: 0,
  /** Version an update just installed: the update curtain shows while the page reloads into it. */
  reloadingTo: null as string | null,
});

/** Overlays that any view can open (search, drawer, shortcuts) and the phone layout switch. */
export const ui = $state({
  search: false,
  drawer: false,
  shortcuts: false,
  legend: false,
  /** Sidebar folded to its rail (Alt B); the usage meters then move into the tab bar. */
  sidebarCollapsed: stored('shub.sidebar.collapsed') === '1',
  /** Set by the overview while open: search shows a session as a pane there instead of navigating away. */
  showInGrid: null as ((s: Session) => void) | null,
  /** Set by the overview while open: reserves an empty pane for a session that is about to start; call the result to release it. */
  reserveInGrid: null as ((label: string, accent?: string) => () => void) | null,
  phone: matchMedia('(max-width: 699px)').matches,
});
matchMedia('(max-width: 699px)').addEventListener('change', (e) => (ui.phone = e.matches));

const DEVICE_TERMINAL_KEY = 'shub.terminal.device';
function readDeviceTerminal(): Partial<TerminalSettings> | null {
  const v = storedJson(DEVICE_TERMINAL_KEY);
  return v && !terminalSettingsError(v) ? (v as Partial<TerminalSettings>) : null;
}
/** This browser's own terminal settings over the active theme's (Settings > Terminal); null follows the theme. */
export const deviceTerminal = $state({ value: readDeviceTerminal() });
export function setDeviceTerminal(value: Partial<TerminalSettings> | null): void {
  deviceTerminal.value = value;
  // No storage (private window): keeps working until reload.
  store(DEVICE_TERMINAL_KEY, value ? JSON.stringify(value) : null);
}
/** Terminal settings the active theme sets itself. */
export const themeTerminal = (): Partial<TerminalSettings> =>
  app.config?.themes.find((t) => t.id === app.config?.activeTheme)?.terminal ?? {};
/** The terminal look in effect here: defaults, then the active theme's, then this device's own settings. */
export function terminalSettings(): TerminalSettings {
  return { ...TERMINAL_SETTINGS_DEFAULTS, ...themeTerminal(), ...deviceTerminal.value };
}

export const sessionHref = (s: Session) => (s.projectId ? href('p', s.projectId, s.id) : href('g'));

/** Starts a session; an approval answer only toasts (the approval dialog takes over). */
export async function startSession(req: StartSessionRequest): Promise<Session | undefined> {
  return added(
    await api<Session | { approval: Approval }>('sessionStart', { body: req }).catch((err: unknown) => {
      if (!isElsewhere(err) || !req.resumeClaudeSessionId || req.fork || req.takeOver) return toastError(err);
      const retry = async (how: Partial<StartSessionRequest>) => show(await startSession({ ...req, ...how }));
      askElsewhere(
        err.message,
        () => void retry({ takeOver: true }),
        () => void retry({ fork: true }),
      );
    }),
  );
}

/** A conversation another host has: the question <TakeOver> asks, with both ways on. */
export const elsewhere = $state<{ ask: { body: string; takeOver(): void; fork(): void } | null }>({ ask: null });
const askElsewhere = (body: string, takeOver: () => void, fork: () => void) =>
  (elsewhere.ask = { body, takeOver, fork });
/** The server's answer to a resume of a conversation that is somewhere else. */
const isElsewhere = (err: unknown): err is ApiError => err instanceof ApiError && err.status === 423;
const show = (s: Session | undefined) => s && (location.hash = sessionHref(s));

/** Resume here and stop it on the host that has it. */
export async function takeOver(s: Session): Promise<void> {
  const back = await api<Session>('sessionResume', { params: { id: s.id }, body: { takeOver: true } }).catch(
    toastError,
  );
  if (back) upsert(app.sessions, back);
}

/** Continue in a copy of the conversation; the original stays where it is. */
export async function forkSession(s: Session): Promise<void> {
  const { projectId, name, cwd, parentId, claudeSessionId: resumeClaudeSessionId } = s;
  if (!resumeClaudeSessionId) return;
  show(
    await startSession({
      projectId,
      kind: 'claude',
      name,
      cwd,
      parentId: parentId ?? undefined,
      resumeClaudeSessionId,
      fork: true,
    }),
  );
}

/** A resume of `s` that failed: elsewhere asks what to do, anything else is a toast. */
export function resumeRefused(err: unknown, s: Session | undefined): undefined {
  if (!s || !isElsewhere(err)) return toastError(err);
  askElsewhere(
    err.message,
    () => void takeOver(s),
    () => void forkSession(s),
  );
}

/** Resumes a paused session; one that moved to another host asks first. */
export async function resumeSession(s: Session): Promise<void> {
  if (s.movedTo)
    return void askElsewhere(
      `That conversation moved to ${s.movedTo}.`,
      () => void takeOver(s),
      () => void forkSession(s),
    );
  await api('sessionResume', { params: { id: s.id } }).catch((err: unknown) => resumeRefused(err, s));
}

/** A copy of the bot chat that is not shown, in a session of its own (the bot keeps one chat). */
export async function openOtherChat(s: Session): Promise<void> {
  if (!s.otherChat) return;
  show(
    await startSession({
      projectId: s.projectId,
      kind: 'claude',
      name: `${s.name} (other chat)`,
      cwd: s.cwd,
      resumeClaudeSessionId: s.otherChat.claudeSessionId,
      fork: true,
    }),
  );
}

/** The session a bot's page shows: its newest one. */
export const botSession = (slug: string) =>
  app.sessions.filter((s) => s.bot === slug && !s.parentId && s.status !== 'exited').at(-1);

/** A Claude session in the folder a terminal is in right now. */
export async function startClaudeHere(shellId: string): Promise<Session | undefined> {
  const res = api<Session | { approval: Approval }>('sessionClaudeHere', { params: { id: shellId } });
  return added(await res.catch(toastError));
}

function added(res: Session | { approval: Approval } | void): Session | undefined {
  if (!res) return;
  if ('approval' in res) {
    toast(`Waiting for your approval: ${res.approval.summary}`, 'needs-you');
    return;
  }
  if (!app.sessions.some((s) => s.id === res.id)) app.sessions.push(res);
  return res;
}

/** How long a closed session stays on screen fading out; matches --duration-slow. */
const CLOSE_FADE_MS = 400;

/** Closes a session; it shows as closing until session.closed drops it. */
/** A dormant child worktree row: its newest conversation resumed there, else a fresh Claude in it, then opened. */
export async function openChild(w: ChildWorktree): Promise<void> {
  const request = childStart(w);
  const s = request && (await startSession(request));
  if (s) location.hash = sessionHref(s);
}

/** A Claude conversation survives the close: the toast brings it back. Shown for every close (this tab, the CLI, another device). */
function toastResume(s: Session | undefined): void {
  if (s?.kind !== 'claude' || !s.claudeSessionId || !s.projectId) return;
  const { projectId, name, cwd, parentId, claudeSessionId: resumeClaudeSessionId } = s;
  const resume = async () => {
    const back = await startSession({
      projectId,
      kind: 'claude',
      name,
      cwd,
      parentId: parentId ?? undefined,
      resumeClaudeSessionId,
    });
    if (back) location.hash = sessionHref(back);
  };
  toast(`Closed ${name}.\nYou can resume the conversation.`, 'neutral', 10000, undefined, {
    label: 'Resume',
    run: resume,
  });
}

export async function closeSession(id: string): Promise<void> {
  app.closing[id] = true;
  await api('sessionClose', { params: { id } }).then(
    () => undefined,
    (err: unknown) => {
      delete app.closing[id];
      toastError(err);
    },
  );
}

/** Sends tmux keys: named keys (Escape, C-c, Up, Down, Tab, Enter) or literal text; false (toasted) when they failed. */
export const sendKeys = (id: string, keys: string[]): Promise<boolean> => (
  markTerminalUse(),
  api('sessionKeys', { params: { id }, body: { keys } }).then(
    () => true,
    (err: unknown) => (toastError(err), false),
  )
);

/** Sends /compact; the sidebar menu offers it from COMPACT_AT, on your turn. */
export const compact = (s: Session) => void sendKeys(s.id, ['/compact', 'Enter']);

export const needsYouCount = (sessions: Session[] = app.sessions): number => sessions.filter(blocksYou).length;

export function sessionsOf(projectId: string | null): Session[] {
  // Only top-level sessions: panes (a second Claude, a terminal) live in their parent's control center.
  // A bot's session is one of them: its row carries the bot's avatar.
  return app.sessions.filter((s) => s.projectId === projectId && !s.parentId);
}

export function childrenOf(sessionId: string): Session[] {
  return app.sessions.filter((s) => s.parentId === sessionId);
}

/** The session with its panes' attention folded in: a pane that needs you makes the sidebar row need you. */
export function rolledUp(s: Session): Session {
  const kids = childrenOf(s.id);
  const hot =
    kids.find((k) => k.status === 'needs-you') ??
    (s.status !== 'needs-you' && s.status !== 'working' ? kids.find((k) => k.status === 'working') : undefined);
  return turnOf(hot ? { ...s, status: hot.status } : s);
}

/** The sessions here and the crews on paired machines. */
export const allSessions = (): Session[] => (app.crews.length ? [...app.sessions, ...app.crews] : app.sessions);

/** Whose turn a finished turn is: a crew member's goes to its orchestrator, and an orchestrator (it has a board)
 *  or a starter with a working crew only hands it to you when it left something on your list. */
export function turnOf(own: Session): Session {
  // 'waiting' too: an orchestrator that sleeps on `shub session wait` still has its crew working.
  // A finished turn with something on your list stays yours; a sleeping one with a busy crew does not.
  const waiting = own.status === 'waiting';
  if (!waiting && (own.status !== 'your-turn' || own.todos?.length)) return own;
  if (allSessions().some((c) => c.status === 'working' && bossOf(c, app.sessions) === own.id))
    return { ...own, status: 'working', crewWorking: true };
  if (shownStatus(own) === 'done') return { ...own, status: 'done' };
  return own.board || bossOf(own, app.sessions) ? { ...own, status: 'waiting' } : own;
}

/** Sidebar order, where a pane that needs you counts for its session; the sessions themselves stay as they are. */
export const placeRolled = (list: Session[]) =>
  placeSessions(list.map(rolledUp)).map((r) => list.find((s) => s.id === r.id)!);

/** Pins a session below the project's pinned ones. */
export function pinSession(s: Session) {
  const last = Math.max(-1, ...sessionsOf(s.projectId).map((x) => x.position ?? -1));
  s.position = last + 1;
  void api('sessionsReorder', { body: { positions: { [s.id]: s.position } } }).catch(toastError);
}
export function unpinSession(s: Session) {
  s.position = null;
  void api('sessionsReorder', { body: { positions: { [s.id]: null } } }).catch(toastError);
}

let signedOutShown = false;
const toasted = new Set<string>(); // each failure text toasts once per session, a reload repeating it stays quiet
let netFailed = false; // a call in the current loadAll did not get through
function guard<T>(p: Promise<T>): Promise<T | undefined> {
  return p.then(
    (v) => {
      app.lastOkAt = Date.now();
      return v;
    },
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) {
        app.authRequired = true;
        if (!signedOutShown) toast('Signed out. Sign in again.', 'error');
        signedOutShown = true;
      }
      // The machine is off or out of reach: fetch failed or timed out, or `tailscale serve` answers 502/504 for a stopped shub.
      else if (
        err instanceof TypeError ||
        (err instanceof DOMException && err.name === 'TimeoutError') ||
        (err instanceof ApiError && [502, 503, 504].includes(err.status))
      ) {
        app.unreachable = true;
        netFailed = true;
      } else {
        console.warn(err);
        // An older or newer shub on the other side answers some endpoints with 4xx: the banner already says so.
        const text = err instanceof Error ? err.message : String(err);
        if (app.apiMismatch === null && !toasted.has(text)) {
          toasted.add(text);
          toastError(err);
        }
      }
      return undefined;
    },
  );
}

let reconnectEvents: (() => void) | null = null;

/** Asks again now instead of waiting for the next backoff: reloads everything and nudges the events socket. */
export function retryNow(): void {
  void loadAll();
  if (!app.connected) reconnectEvents?.(); // a healthy socket (and the terminals) stay as they are
}

function themeFromConfig(): void {
  const c = app.config;
  applyTheme(findTheme(c?.themes ?? [], c?.activeTheme));
  app.themeVersion++;
}

let shownProblem: string | undefined;
export async function loadConfig(): Promise<void> {
  const config = await guard(api<Config>('config'));
  if (config) app.config = config;
  themeFromConfig();
  if (config?.problem && config.problem !== shownProblem) toast(config.problem, 'error', 15_000);
  shownProblem = config?.problem;
}
export const loadBreaks = async () => (app.breaks = (await guard(api<BreaksState>('breaks'))) ?? app.breaks);
// An older server (another machine) has no bots: none, silently.
/** What rang or was there already, per bot; emptied on a reconnect, so what came meanwhile stays quiet. */
const heard = new Map<string, string>();
export const loadBots = async () => {
  app.bots = await api<Bot[]>('bots').then(
    (bots) => {
      const news = newsIn(heard, bots);
      if (!app.breaks?.lockedUntil) ring(news, loadSound);
      return bots;
    },
    (err) => (err instanceof ApiError && err.status === 404 ? [] : app.bots),
  );
  void cacheNotificationAvatars(app.bots);
};

/** Opens a bot: its running session, else one the server resumes or starts. */
export async function openBot(bot: Bot): Promise<void> {
  const session = await api<Session>('botWake', { params: { slug: bot.slug } }).catch((err: unknown) =>
    resumeRefused(err, botSession(bot.slug)),
  );
  if (!session) return;
  upsert(app.sessions, session);
}

export const readReport = (slug: string, at: string) =>
  api('botSeen', { params: { slug }, query: { at } }).catch(toastError);
// Silent: it runs by itself when a chat is on screen, and the next open tries again.
export const openedChat = (slug: string, unread = '', marked = '') =>
  api('botSeen', { params: { slug }, query: { unread, marked } }).catch(() => {});
export const markUnread = (slug: string) => api('botUnread', { params: { slug } }).catch(toastError);

/** The question before a fresh start, for every menu that offers one. */
export const askFreshStart = (s: Session): Confirm => ({
  title: `Are you sure you want a fresh start for ${s.name}?`,
  body: 'This conversation does not carry over, only what gets saved to memory does.',
  action: 'Fresh start',
  danger: true,
  run: () => void freshStart(s),
});

async function freshStart(s: Session): Promise<void> {
  const next = await api<Session>('botFresh', { params: { slug: s.bot! } }).catch(toastError);
  if (!next) return;
  upsert(app.sessions, next);
  // The bot page shows the bot's newest session by itself.
  if (!location.hash.startsWith('#/bot/')) location.hash = sessionHref(next);
  if (next.id !== s.id) toast(`${s.name} starts fresh; the old chat saves its notes in the background`);
}

export const loadProjects = async () => (app.projects = (await guard(api<ProjectView[]>('projects'))) ?? app.projects);
let prunedKeys = false;
async function loadSessions(): Promise<void> {
  const list = await guard(api<Session[]>('sessions'));
  if (!list) return;
  app.sessions = list;
  // Once per page load, and only from a real answer: an empty or failed load must never wipe what the user kept.
  if (!prunedKeys && list.length) {
    prunedKeys = true;
    pruneSessionKeys(new Set(list.map((x) => x.id)));
  }
}
export async function loadChildren(fetch = false): Promise<void> {
  const list = await guard(api<ChildWorktree[]>('worktreeChildren', { query: fetch ? { fetch: '1' } : undefined }));
  if (!list) return;
  app.children = list;
}
export const loadApprovals = async () => (app.approvals = (await guard(api<Approval[]>('approvals'))) ?? app.approvals);
export const loadConflicts = async () =>
  (app.conflicts = (await guard(api<GroupConflict[]>('groupConflicts'))) ?? app.conflicts);
export const loadCrews = async () => (app.crews = (await guard(api<Session[]>('remoteCrews'))) ?? app.crews);
export const loadPlugins = async () => (app.plugins = (await guard(api<PluginInfo[]>('plugins'))) ?? app.plugins);
let pendingVersion: string | undefined;
/** Tells once that an update is downloaded, then reloads into it on the next focus move (see canReloadNow). */
export function reloadForUpdate(version: string): void {
  if (version === loadedVersion) return; // the loader announces its own activation too: nothing new to load
  const waiting = pendingVersion;
  pendingVersion = version; // a newer one while waiting replaces it; the pending check reads this
  if (waiting) return;
  toast(`shub ${version} is downloaded.\nIt applies when you switch away from the app.`, 'neutral', 15_000);
  const tryNow = () => {
    if (!canReloadNow(idleState())) return;
    window.removeEventListener('blur', tryNow);
    document.removeEventListener('visibilitychange', tryNow);
    app.reloadingTo = pendingVersion ?? version;
    store('shub-updated', app.reloadingTo, 'session');
    location.reload(); // the user just looked away: no wait, no freeze
  };
  window.addEventListener('blur', tryNow);
  document.addEventListener('visibilitychange', tryNow);
}

/** The server version this page's code came with; another one means an update ran, so reload to get its frontend. */
let loadedVersion: string | undefined;
let announced: string | undefined;
export async function loadUpdate(): Promise<void> {
  app.update = (await guard(api<UpdateStatus>('updates'))) ?? app.update;
  // The restart toast below is for the machine itself only; loadAll fetches `me` in parallel, so make sure it is here.
  app.me ??= (await guard(api<NonNullable<typeof app.me>>('me'))) ?? null;
  const current = app.update?.current;
  loadedVersion ??= current;
  if (current && current !== loadedVersion && current !== pendingVersion && !app.reloadingTo) {
    // The app may run from the loader's cached bundle: let it fetch the new one before reloading.
    void checkAppUpdate([]).then(() => reloadForUpdate(current));
  }
  // "Ask me first": the launcher downloads in the background; only the restart waits for the user.
  const staged = app.update?.mode === 'ask' && app.me?.machine ? app.update.staged : undefined;
  if (staged && staged !== announced)
    toast(`shub ${staged} is downloaded.\nRestart into it when it suits you.`, 'needs-you', 0, undefined, {
      label: 'Restart now',
      run: () => void api('updateInstall', { body: { version: staged } }).catch(toastError),
    });
  announced = staged ?? announced;
}

export async function loadAll(): Promise<void> {
  netFailed = false;
  await Promise.all([
    loadConfig(),
    loadProjects(),
    loadBots(),
    loadSessions(),
    loadChildren(),
    loadApprovals(),
    loadPlugins(),
    loadCrews(),
    loadConflicts(),
    loadUpdate(),
    loadBreaks(),
    guard(api<Usage>('usage')).then((u) => (app.usage = u ?? {})),
    guard(api<{ name?: string }>('me')).then((me) => (app.me = me ?? null)),
    guard(api<{ apiVersion: number }>('health')).then((h) => {
      app.apiMismatch = h && h.apiVersion !== API_VERSION ? h.apiVersion : null;
    }),
  ]);
  app.unreachable = netFailed; // set once all calls are in: one answer must not hide another's failure
  app.ready = true;
}

export function upsert<T extends { id: string }>(list: T[], item: T): void {
  const i = list.findIndex((x) => x.id === item.id);
  if (i >= 0) list[i] = item;
  else list.push(item);
}

function setStatus(sessionId: string, status: SessionStatus, statusSince?: string): void {
  const s = app.sessions.find((x) => x.id === sessionId);
  if (!s || s.status === status) return;
  // A new turn, or one that ended with the reply cut off: what was streamed is over.
  if (status === 'working' || !app.streams[sessionId]?.final) delete app.streams[sessionId];
  s.status = status;
  // Older servers send no statusSince: the change happened just now.
  s.statusSince = statusSince ?? new Date().toISOString();
}

function handleEvent(e: ServerEvent): void {
  switch (e.type) {
    case 'session.started':
      if (e.from) app.jump = { from: e.from, to: e.session };
      return upsert(app.sessions, e.session);
    case 'session.updated':
      if (e.session.bootSlow && !app.sessions.find((s) => s.id === e.session.id)?.bootSlow) {
        toast(`${e.session.name}: Claude did not report back`, 'needs-you');
      }
      return upsert(app.sessions, e.session);
    case 'browser.open':
      return requestChrome(e.sessionId);
    case 'session.status':
      return setStatus(e.sessionId, e.status, e.statusSince);
    case 'session.closed':
      void loadChildren();
      // Also for closes from the CLI or another device: let the fade-out play before the session goes.
      {
        // A bot's replaced chat closes in the background: nothing to offer back.
        const closed = app.sessions.find((s) => s.id === e.sessionId);
        if (closed && !replacedBy(closed, app.sessions)) toastResume(closed);
      }
      app.closing[e.sessionId] = true;
      setTimeout(() => {
        app.sessions = app.sessions.filter((s) => s.id !== e.sessionId);
        delete app.closing[e.sessionId];
      }, CLOSE_FADE_MS);
      return;
    case 'projects.changed':
      void loadProjects();
      void loadBots();
      return;
    case 'config.changed':
      void loadConfig();
      void loadProjects();
      void loadBots();
      return;
    case 'approval.created':
    case 'approval.decided':
      return upsert(app.approvals, e.approval);
    case 'bots.changed':
      void loadBots();
      return;
    case 'services.changed':
      app.servicesVersion[e.sessionId] = (app.servicesVersion[e.sessionId] ?? 0) + 1;
      return;
    case 'session.stream': {
      const s = app.streams[e.sessionId];
      const text = e.index === 0 ? '' : s?.id === e.messageId && s.next === e.index ? s.text : null;
      // A batch got lost (or the page opened mid-reply): show nothing rather than a garbled reply.
      if (text === null) delete app.streams[e.sessionId];
      else app.streams[e.sessionId] = { id: e.messageId, next: e.index + 1, final: e.final, text: text + e.delta };
      return;
    }
    case 'session.messages':
      app.messagesVersion[e.sessionId] = (app.messagesVersion[e.sessionId] ?? 0) + 1;
      return;
    case 'breaks.changed':
      void loadBreaks();
      return;
    case 'usage.updated':
      app.usage = e.usage;
      return;
    case 'worktrees.changed':
      void loadChildren();
      return;
    case 'conflicts.changed':
      void loadConflicts();
      return;
    case 'crews.changed':
      void loadCrews();
      return;
    case 'plugins.changed':
      void loadPlugins();
      return;
    case 'updates.changed':
      void loadUpdate();
      return;
    case 'devices.changed':
      app.devicesVersion++;
      if (app.me?.local) void announcePending();
      return;
    default:
      return; // hello, activity, plugin.action: nothing to keep in state yet
  }
}

const announcedDevices = new Set<string>();

/** On the machine itself: say once per device when a phone waits for approval. */
async function announcePending(): Promise<void> {
  const list = await api<Device[]>('devices').catch(() => []);
  for (const d of list) {
    if (d.state !== 'pending' || announcedDevices.has(d.id)) continue;
    announcedDevices.add(d.id);
    toast(`${d.name} wants to pair. Approve it in Settings > Devices.`, 'neutral', 10_000);
  }
}

const RETRY_MAX_MS = 5000;
const SILENT_MS = 50_000; // the server beats every 20 s

/** Connects /api/events and reconnects with backoff (1 s .. 5 s). Reloads everything after a reconnect. */
export function connectEvents(): () => void {
  let ws: WebSocket | null = null;
  let delay = 1000;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let everOpen = false;
  let retried = false; // the last socket did not stay up: its token may be void (server restart)
  let gen = 0; // a resume while a connect is in flight must not leave two sockets

  const retry = () => {
    app.connected = false;
    if (stopped || app.authRequired) return;
    retried = true;
    app.reconnecting = true;
    clearTimeout(timer);
    timer = setTimeout(() => void open(), delay);
    delay = Math.min(delay * 2, RETRY_MAX_MS);
  };
  // Armed by the first server heartbeat (older servers send none): a socket silent for too long is dead, drop it.
  const arm = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => ws?.close(), SILENT_MS);
  };

  const open = async () => {
    const mine = ++gen;
    let target: Awaited<ReturnType<typeof wsTarget>>;
    try {
      target = await wsTarget('/api/events', retried);
    } catch {
      if (!stopped && mine === gen) retry(); // sign-in failed (network): without this the badge stays Offline for good
      return;
    }
    if (stopped || mine !== gen) return;
    const sock = new WebSocket(target.url, target.protocols);
    ws = sock;
    sock.onopen = () => {
      app.connected = true;
      app.reconnecting = false;
      retried = false;
      delay = 1000;
      // Batches missed while away cannot be caught up: the transcript has the reply.
      app.streams = {};
      if (everOpen) {
        heard.clear();
        void loadAll();
      }
      everOpen = true;
    };
    sock.onmessage = (msg) => {
      try {
        const event = JSON.parse(String(msg.data)) as ServerEvent;
        if (event.type === 'ping' || watchdog) arm();
        handleEvent(event);
      } catch (err) {
        console.warn('Bad event', err);
      }
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      clearTimeout(watchdog);
      watchdog = undefined;
      retry();
    };
  };
  void open();
  addEventListener('pointerup', unlockSound, true);
  addEventListener('keydown', unlockSound, true);
  // Back from sleep or offline: drop the (possibly dead) socket and connect now instead of waiting out the backoff.
  const reconnect = () => {
    if (stopped || app.authRequired) return;
    clearTimeout(timer);
    clearTimeout(watchdog);
    watchdog = undefined;
    if (ws) ws.onclose = null;
    ws?.close();
    delay = 1000;
    void open();
  };
  const off = onResume(reconnect);
  reconnectEvents = reconnect;
  return () => {
    stopped = true;
    reconnectEvents = null;
    removeEventListener('pointerup', unlockSound, true);
    removeEventListener('keydown', unlockSound, true);
    off();
    clearTimeout(timer);
    clearTimeout(watchdog);
    ws?.close();
  };
}
