// The one contract between the shub server, the web app, the `shub` CLI and plugins.
// Server modules implement it, everyone else only talks to it over HTTP/WebSocket.
// Bump API_VERSION on any breaking change and note it in docs/API.md.

export const API_VERSION = 1;
/** Uploaded bot chat sounds: largest file, and the audio types by extension. */
export const SOUND_MAX = 2 * 1024 * 1024;
export const SOUND_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  webm: 'audio/webm',
};
/** From this many context tokens on, a session is offered /compact; idle ones (waiting, paused) get it automatically. */
export const COMPACT_AT = 160_000;
/** Orchestrators (they started sessions) are compacted from here on, after every turn: each report wakes them. */
export const ORCHESTRATOR_COMPACT_AT = 100_000;

// ---------- projects and config ----------

export type Visibility = 'pinned' | 'dormant';

export type ProjectIcon =
  | { kind: 'auto' } // detected from the git remote at read time
  | { kind: 'symbol'; symbol: string; color: string }
  | { kind: 'image'; path: string }; // data:image/... or https:// URL

export type ButtonAsk = 'nothing' | 'text' | 'number' | 'pick-worktree';

export interface ButtonDef {
  id: string;
  label: string;
  /** Slash command of a discovered skill, e.g. "/worktree-start"; or empty for a free prompt button. */
  skill?: string;
  /** Free prompt; `{input}` is replaced with what the button asks for. */
  prompt?: string;
  ask: ButtonAsk;
  confirm: boolean;
  /** Claude permission mode for sessions started by this button. Default: "default". */
  permissionMode?: PermissionMode;
  /** Locked buttons may never run in a prompt-skipping mode (e.g. reviews of other people's code). */
  lockDefaultMode?: boolean;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  group: string;
  visibility: Visibility;
  order: number;
  icon: ProjectIcon;
  buttons: ButtonDef[];
  /** `path` is the main checkout: shub fetches and fast-forwards it and, unless `protect` is false, sessions may not change it. */
  mainCheckout?: MainCheckout;
}

export interface MainCheckout {
  branch: string;
  /** Fetch (and fast-forward when clean) every n minutes; 0 = never. */
  updateMinutes: number;
  /** false = sessions may change the folder (only the fetch / fast-forward stays); absent = protected. */
  protect?: boolean;
}

export interface ResolvedIcon {
  kind: 'github' | 'gitlab' | 'symbol' | 'image' | 'none';
  symbol?: string;
  color?: string;
  path?: string;
  host?: string;
}

export interface ProjectView extends Project {
  resolvedIcon: ResolvedIcon;
  /** Underscore / cursor colour; project colour, default pink for auto icons. Never the status orange. */
  accent: string;
  /** The folder does not exist on this machine (the project list is synced between machines). */
  missing?: boolean;
  /** Browser URL of the `origin` remote (GitHub, GitLab, ...), when there is one. */
  remoteUrl?: string;
}

export interface ThemeDef {
  id: string;
  name: string;
  base?: string; // id of a built-in theme this one extends
  builtIn: boolean;
  /** Token name -> CSS colour. Only tokens listed in web/src/lib/tokens/tokens.ts are valid. */
  tokens: Record<string, string>;
  /** Terminal look of this theme; a missing field keeps its default (TERMINAL_SETTINGS_DEFAULTS). */
  terminal?: Partial<TerminalSettings>;
}

/** Any one limit reached locks the screen; thresholds default to 5 sessions, 10 decisions/h, 45 min. */
export interface BreaksSettings {
  enabled: boolean;
  /** Claude sessions working or waiting for you at the same time. */
  sessions: number;
  /** Permission prompts in the last hour. */
  decisionsPerHour: number;
  /** Minutes of desktop use without a 5 minute gap. */
  streakMinutes: number;
}

/** GET /api/breaks. `lockedUntil` (epoch ms) is set while the lock shows, `snoozeUntil` after an override. */
export interface BreaksState {
  lockedUntil: number | null;
  snoozeUntil: number | null;
  /** Why the lock came, e.g. "6 sessions at once". */
  reason: string[];
  /** Any limit is at 80 % or more: a soft warning. */
  near: boolean;
  load: { sessions: number; decisions: number; minutes: number };
  settings: BreaksSettings;
}

export interface Config {
  version: 1;
  groups: string[];
  projects: Project[];
  themes: ThemeDef[];
  activeTheme: string;
  notifications: {
    desktopNeedsYou: boolean;
    pushNeedsYou: boolean;
    pushYourTurn: boolean;
    noPushWhileDesktopFocused: boolean;
  };
  /** Break lock: shub locks the screen for 15 min when you carry too much at once. */
  breaks: BreaksSettings;
  plugins: {
    name: string;
    enabled: boolean;
    grantedRights: Right[];
    /** Git URL it was installed from; a machine without the plugin clones it from here on start. */
    source?: string;
    /** Extra environment for the plugin process, e.g. KB_CARD_URL. shub's own environment wins. */
    env?: Record<string, string>;
  }[];
  /** Sidebar shows an "Active" group on top: every project with a session, kept 10 minutes after its last one. */
  activeGroup?: boolean;
  /** Mode for sessions the user starts and the global Claude; a button's own mode wins. Default: "default". */
  defaultPermissionMode: LaunchPermissionMode;
  /** Release channel for updates. Absent: "beta" while a beta runs, else "stable". */
  updateChannel?: UpdateChannel;
  /** What happens when a newer release is out: "auto" installs it, "ask" shows it in
   *  Settings, "off" stops the hourly check ("Check now" still works). Absent: "ask". */
  updateMode?: UpdateMode;
  /** Project sessions may start sessions and change projects/buttons/links without asking (still one level deep,
   *  still rate limited); local.json. Absent: false. */
  trustSessions?: boolean;
  /** Paired hosts may start sessions on this one; off only when false. local.json. */
  acceptRemote?: boolean;
  /** Automatic session starts per rolling hour before an approval is needed; local.json. Absent: 5. */
  autoStartLimit?: number;
  /** Most crew sessions (started by another session) plus bot jobs that run at once on this machine; local.json.
   *  Absent: no limit. */
  sessionLimit?: number;
  /** https address the phone reaches shub at (the `tailscale serve` name); local.json. SHUB_PUBLIC_URL wins. */
  publicUrl?: string;
  /** Folder new projects are cloned into (its subfolders, e.g. private / work, are the choices); local.json. */
  projectsRoot?: string;
  /** Folder with one bot per subfolder (per machine, local.json). Default: <config dir>/bots. */
  botsDir?: string;
  /** What this host syncs through the sync folder; local.json. A missing category is on, except pluginEnv. */
  sync?: SyncSettings;
  /** The folder this host reads and writes its shared items and transcripts in; whatever syncs that folder between
   *  your machines (Syncthing, Google Drive, Dropbox, git) carries them. Absent: nothing is shared. local.json.
   *  SHUB_SYNC_FOLDER wins. */
  syncFolder?: string;
  /** Never stored: why config.json or local.json could not be read. shub then runs on the last good config and
   *  refuses changes until the file is fixed (it reloads on save). */
  problem?: string;
}

/** What can sync between the hosts of a device group; the devices themselves always sync. */
export const SYNC_CATEGORIES = [
  'projects',
  'themes',
  'notifications',
  'permissionMode',
  'plugins',
  'pluginEnv',
  'sessions',
  'transcripts',
] as const;
export type SyncCategory = (typeof SYNC_CATEGORIES)[number];
export type SyncSettings = Partial<Record<SyncCategory, boolean>>;

/** Another host of the device group, as Settings > Sync shows it. */
export interface HostPeer {
  id: string;
  name: string;
  /** Its tailnet address; absent while it has none (no public URL set there), so it cannot be dialed. */
  url?: string;
  state: 'in-sync' | 'catching-up' | 'offline' | 'conflict';
  /** When it first failed to answer, while state is offline. */
  since?: string;
}

/** What one host tells another to join its group: id, name, tailnet URL and public key (the host key never leaves). */
/** A paired host that may start Claude sessions on this one. */
export interface RemoteCaller {
  id: string;
  name: string;
  pairedAt: string;
  lastSeenAt?: string;
}

/** What a start on a paired machine answers, in place of a Session. */
export interface RemoteStarted {
  remote: { id: string; machine: string; name: string };
}

/** A host this one may start Claude sessions on. */
export interface RemoteMachine {
  id: string;
  name: string;
  url: string;
  pairedAt: string;
}

export interface HostInfo {
  id: string;
  name: string;
  url?: string;
  publicKey: { kty: string; crv: string; x: string; y: string };
}

/** One side of an open sync conflict: the version this host holds, or the one another host sent. */
export interface ConflictSide {
  /** Names of the hosts that made changes the other side lacks. */
  hosts: string[];
  body: unknown;
  /** The side removes the item. */
  deleted: boolean;
}
/** An item changed on two hosts while apart; the item stays as `ours` until the user picks. */
export interface GroupConflict {
  key: string;
  ours: ConflictSide;
  theirs: ConflictSide;
}

/** Settings > Sync: how the sync folder is doing. */
export interface FolderStatus {
  folder?: string;
  /** The folder cannot be read or written. */
  error?: string;
  items: number;
  /** When the last scan finished. */
  scannedAt?: string;
  conflicts: number;
}

/** Settings > Sync: the background copy of the other hosts' transcripts. */
export interface TranscriptProgress {
  running: boolean;
  /** Bytes copied and still to copy in this run. */
  done: number;
  total: number;
  /** What the synced projects' transcripts take on this host. */
  size: number;
}

type TerminalCursorStyle = 'underline' | 'block' | 'bar';
export interface TerminalSettings {
  /** CSS font-family list; fonts missing on a device fall back to the next one. */
  fontFamily: string;
  /** Used where none of `fontFamily` is installed (another machine, the phone); appended after it. */
  fallbackFont: string;
  /** px; split panes and the phone use one px less. */
  fontSize: number;
  /** Multiple of the font size. */
  lineHeight: number;
  /** Extra px between letters. */
  letterSpacing: number;
  fontWeight: 'normal' | 'bold';
  cursorStyle: TerminalCursorStyle;
  cursorBlink: boolean;
  /** Lines kept above the screen. */
  scrollback: number;
}
export const TERMINAL_SETTINGS_DEFAULTS: TerminalSettings = {
  fontFamily: "'JetBrains Mono'",
  fallbackFont: 'ui-monospace, monospace',
  fontSize: 15,
  lineHeight: 1,
  letterSpacing: 0,
  fontWeight: 'normal',
  cursorStyle: 'underline',
  cursorBlink: true,
  scrollback: 5000,
};

/** Why a terminal settings patch is invalid, or null. Unknown keys and out-of-range values are invalid (a bad font
 *  size would make every terminal unusable); null resets a field. */
export function terminalSettingsError(t: unknown): string | null {
  if (typeof t !== 'object' || t === null || Array.isArray(t)) return 'terminal must be an object';
  const num = (v: unknown, min: number, max: number) => typeof v === 'number' && v >= min && v <= max;
  const font = (v: unknown) => typeof v === 'string' && v.trim().length > 0 && v.length <= 200 && !/[;{}<>]/.test(v);
  const valid: Record<keyof TerminalSettings, (v: unknown) => boolean> = {
    fontFamily: font,
    fallbackFont: font,
    fontSize: (v) => num(v, 6, 40),
    lineHeight: (v) => num(v, 1, 2),
    letterSpacing: (v) => num(v, -2, 10),
    fontWeight: (v) => v === 'normal' || v === 'bold',
    cursorStyle: (v) => v === 'underline' || v === 'block' || v === 'bar',
    cursorBlink: (v) => typeof v === 'boolean',
    scrollback: (v) => Number.isInteger(v) && num(v, 0, 100_000),
  };
  for (const [k, v] of Object.entries(t)) {
    if (!(k in valid) || (v !== null && !valid[k as keyof TerminalSettings](v))) return `terminal.${k} is invalid`;
  }
  return null;
}

// ---------- sessions ----------

export type SessionKind = 'claude' | 'shell' | 'global';
/** "new": Claude is up but no prompt was sent yet. "waiting": parked until something outside happens (`waitingFor`). */
export type SessionStatus =
  | 'new'
  | 'working'
  | 'needs-you'
  | 'your-turn'
  /** Never stored: how a finished turn of a session that reported to its starter is shown (`shownStatus`). */
  | 'done'
  | 'waiting'
  | 'paused'
  /** Queued by a restore after a reboot; resumes shortly. */
  | 'starting'
  | 'exited';
/** "done" instead of "your turn" for a session that reported to its starter, unless it left the user a list. */
export const shownStatus = (s: Pick<Session, 'status' | 'reported' | 'todos'>): SessionStatus =>
  s.status === 'your-turn' && s.reported && !s.todos?.length ? 'done' : s.status;
export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions';
export const PROMPT_SKIPPING_MODES: PermissionMode[] = ['auto', 'bypassPermissions'];
export const PERMISSION_MODES: PermissionMode[] = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];
/** "inherit" passes no --permission-mode flag: Claude uses the user's own settings. */
export type LaunchPermissionMode = PermissionMode | 'inherit';

export interface SessionLink {
  /** Who added it, e.g. "plugin:kb-board". */
  source: string;
  label: string;
  url: string;
}

/** Progress of an orchestrator's work: groups (milestones) of items (tickets, steps). */
export interface Board {
  /** Stage names, in order: an item with a `stage` shows one dot per name. */
  stages: string[];
  groups: { title: string; items: BoardItem[] }[];
}

export const BOARD_STATES = ['wait', 'work', 'test', 'done', 'open'] as const;
export type BoardState = (typeof BOARD_STATES)[number];

export interface BoardItem {
  title: string;
  url?: string;
  /** Stages reached, 0 to `stages.length`. */
  stage?: number;
  /** Where it stands, a few words. */
  status?: string;
  /** Colour and grouping; absent: derived from `stage` (all reached: done, some: work, else open). */
  state?: BoardState;
}

export interface BotMessage {
  at: string;
  text: string;
  own: boolean;
}

/** A project chat partner: a folder (role, memory, avatar) in the bots folder plus a disposable Claude session. */
export interface Bot {
  slug: string;
  name: string;
  /** shub's project id, or null when bot.json names a project this machine does not have. */
  projectId: string | null;
  /** data: URL of the avatar file, if it has one. */
  avatar?: string;
  /** "#rrggbb" the user picked; without one the app takes the avatar's colour. */
  color?: string;
  /** What its heartbeat found and the user has not read: the bot needs you. */
  report?: { at: string; text: string };
  /** When the newest chat reply or report came that the user has not opened. */
  unread?: string;
  /** When the user marked the chat as unread by hand. Not `unread`: that rings. */
  marked?: string;
  /** The newest message of its chat or report, either way; `own`: the user wrote it. Missing on an older server. */
  last?: BotMessage;
  /** Open entries on its desk: decisions, and to-dos not put off. */
  decisions: number;
  /** Another host has a newer chat of this bot: that is its one chat, to be taken over here. */
  elsewhere?: { claudeSessionId: string; host: string };
  /** bot.json's `host` names another machine: heartbeat, chat and jobs run only there. */
  runsOn?: string;
  /** Every session that was ever this bot's, closed ones too: what they started is its crew. */
  sessionIds?: string[];
}

/** One open question under "## Für dich" of a bot's desk.md. */
export interface BotDecision {
  question: string;
  choices: string[];
  /** The indented lines below: the bot's recommendation. */
  advice: string;
}

/** One entry under "## Zu tun" of a bot's desk.md: something only the user can do. */
export interface BotTodo {
  text: string;
  /** The indented lines below. */
  note: string;
  /** The user filed it themselves; ticking it takes it off without waking the bot. */
  mine?: boolean;
  /** The user put it off (kept by this machine, not in desk.md). */
  later?: boolean;
}

/** A question a bot's job has for the user. The text may quote strangers. */
export interface BotAsk {
  key: string;
  text: string;
  url?: string;
  at: string;
  /** "run": asked at the end of a run, stays until answered or replaced by a newer run; "plan": goes when the planner drops it. */
  from: 'plan' | 'run';
}

/** `shub bot jobs`: what a bot's jobs.json allows and what goes on. */
export interface BotJobs {
  configured: boolean;
  on: boolean;
  /** On, but jobs.json, jobs/ or checks/ changed since: nothing starts until switched on again. */
  changed: boolean;
  /** jobs.json cannot be read. */
  error?: string;
  actions: string[];
  running: { action: string; lock: string; session: string; held: boolean }[];
  paused: string[];
  asks: BotAsk[];
  /** Questions the bot closed itself, newest first; missing from a machine on an older shub. */
  closed?: { key: string; text: string; reason: string; at: string }[];
  /** Per action its newest run; missing from a machine on an older shub, like `problems`. */
  last?: { action: string; lock: string; outcome: 'ok' | 'failed'; at: string }[];
  /** What is wrong, in German; also on the desk. */
  problems?: string[];
}

/** A bot's desk.md, taken apart. The strings are Markdown that may quote strangers. */
export interface BotDesk {
  /** The "Stand:" line. */
  updated?: string;
  decisions: BotDecision[];
  /** Open questions of the bot's jobs (not from desk.md). */
  asks?: BotAsk[];
  /** What is wrong with the bot's jobs (not from desk.md), shown under "Zu tun"; gone once fixed. */
  health?: { text: string; note: string }[];
  /** Whatever else stands under "Für dich". */
  notes: string;
  todos: BotTodo[];
  prepared: string;
  working: string;
}

/** What "New bot" sends. `id` is the folder name. */
export interface NewBot {
  id: string;
  name: string;
  projectId: string;
  role?: string;
}

/** A file of a bot's folder. `version` names what was read; a write must give it back. null: not there. */
export interface BotFile {
  path: string;
  text: string;
  version: string | null;
  /** Too long to show or edit. */
  tooLarge?: boolean;
}

export interface BotCheckEdit {
  name: string;
  command: string;
}

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/** When a bot works (bot.json `hours`, local time). */
export interface BotHours {
  days: (typeof WEEKDAYS)[number][];
  from: string;
  to: string;
}

export const DEFAULT_BOT_HOURS: BotHours = { days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '07:00', to: '17:00' };

/** What the profile page shows beyond `Bot`. */
export interface BotProfile {
  /** Only with a jobs.json. */
  jobs?: BotJobs;
  /** As written in bot.json. */
  project: string;
  /** Of bot.json. */
  version: string;
  /** Missing from a machine on an older shub. */
  name?: string;
  /** '' for none picked; missing from a machine on an older shub. */
  color?: string;
  role: BotFile;
  memory: BotFile[];
  /** As in bot.json, else the default. */
  hours: BotHours;
  /** `lines`: what the check last printed (null: nothing yet); `fails`: failures in a row. */
  checks: (BotCheckEdit & { fails: number; lines: string[] | null })[];
  wakesToday: number;
  /** Newest first. */
  reports: { at: string; text: string }[];
}

/** Claude's permission dialog as the terminal shows it; option `key` is the digit that picks it. */
export interface PermissionDialog {
  text: string;
  options: { key: string; label: string }[];
  /** Claude Code declines it by itself when this time ("1:57") is up. */
  blocksIn?: string;
}

export interface Session {
  /** Set when this session is a bot (its folder name). */
  bot?: string;
  id: string; // shub id, also used in the tmux session name
  kind: SessionKind;
  projectId: string | null; // null for the global Claude
  name: string;
  cwd: string;
  status: SessionStatus;
  /** Claude session UUID (passed as --session-id), for resume. Null for shells. */
  claudeSessionId: string | null;
  /** The host that took this paused conversation over: resume here needs a take over, a fork always works. */
  movedTo?: string;
  /** A bot had a chat on two devices and shows the newer one: the other, to open as a copy. `replaced`: it was
   *  this machine's chat, else it is `host`'s. */
  otherChat?: { claudeSessionId: string; host: string; replaced: boolean };
  /** "inherit" until the first hook reports the mode Claude actually runs in. */
  permissionMode: LaunchPermissionMode;
  /** "chris" or "session:<id>" or "plugin:<name>". */
  startedBy: string;
  /** Runs on its own (e.g. a plugin shows its work): never counts toward the break lock's sessions or decisions. */
  automated: boolean;
  /** The session this one is a pane of in the control center (a second Claude or a terminal). */
  parentId: string | null;
  /** A crew on a paired machine (GET /api/remote/crews only): no terminal here. `asleep`: unreachable for 5 min. */
  remote?: { machine: string; asleep?: boolean };
  links: SessionLink[];
  /** The "your turn" list an orchestrator wrote for the user (`shub session todo`), shown in its crew panel. */
  todos?: string[];
  /** The progress board an orchestrator wrote (`shub session board`), shown in its crew panel. */
  board?: Board | null;
  /** Set by the web app: its own turn is over, but sessions it started are still working. */
  crewWorking?: boolean;
  createdAt: string;
  lastActivityAt: string;
  /** When the session entered its current status; repeated writes of the same status keep it. */
  statusSince: string;
  /** Permission question waiting on the phone, if any. */
  /** `questions`: an AskUserQuestion's form for the phone (up to 4 questions of 2-9 options): option i is key i + 1,
   *  a multi-select takes the keys to toggle, then Right; the review step takes 1 to submit. */
  /** `description`: what the call says it does, in Claude's words; `command`: the whole command, path or address. */
  pendingPermission?: {
    tool: string;
    summary: string;
    description?: string;
    command?: string;
    questions?: AskedQuestion[];
  } | null;
  /** What the session waits for, e.g. "Kai's answer on the MR". While set, a finished turn lands on "waiting"
   *  instead of "your-turn"; cleared by the user or by the session (`shub session ready`). */
  waitingFor?: string | null;
  /** It messaged the session that started it and got no new input or question since. */
  reported?: boolean;
  /** Background check while waiting: a small model reads (never writes) whether it happened, every few minutes. */
  waitCheck?: WaitCheck | null;
  /** Pinned: place among the pinned sessions on top of its project's sidebar list; null sorts by status. */
  position?: number | null;
  /** Shell commands Claude asked you to run at the end of its turn (status needs-you until run or dismissed). */
  pendingCommands?: HandedCommand[] | null;
  /** Either/or answers Claude's last message ended on (`question? (A / B)`): buttons that type the pick into its prompt. */
  pendingChoices?: string[] | null;
  /** Background shells (servers, tests) still running after Claude's turn ended. */
  shells?: number;
  /** Claude's turn ended but background work (agents, shells) still runs: status stays working until it reports back. */
  background?: boolean;
  /** Subagents running inside the session (no pane of their own), from the SubagentStart/Stop hooks. */
  agents?: SubagentRun[];
  /** What the main thread's running tool call does, in plain words; unset between calls. */
  activity?: string;
  /** Background work other than subagents (shells, monitors, workflows), as last reported by the hooks. */
  tasks?: BackgroundRun[];
  /** How full Claude's context is, from the transcript after each turn and tool call; null before the first reply. */
  context?: ContextFill | null;
  /** Compacting before the pause: the pause follows once /compact is done (status still reads working or your turn). */
  pausing?: boolean;
  /** Started or resumed and Claude has not reported SessionStart yet: the terminal and the sidebar row show a boot-up animation. */
  booting?: boolean;
  /** The boot animation ended on its time cap: Claude has not reported SessionStart (yet). */
  bootSlow?: boolean;
}

/** Claude subscription limits from Claude Code's status line: percent used and when the window resets (epoch seconds). */
export interface UsageLimit {
  used: number;
  resetsAt?: number;
}
export interface Usage {
  fiveHour?: UsageLimit;
  sevenDay?: UsageLimit;
}

/** Token counts of one day, project or model. */
export interface TokenSums {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate: number;
}
/** GET /api/stats?days=N: everything the Stats tab draws. Times in ms, days as local YYYY-MM-DD. */
export interface StatsReport {
  days: number;
  daily: {
    day: string;
    workingMs: number;
    needsYouMs: number;
    yourTurnMs: number;
    sessions: number;
    tokens: TokenSums;
    /** USD at standard API rates (a yardstick on a subscription). */
    costUsd: number;
    commits: number;
    prs: number;
    compacts: number;
    /** Median ms a session waited in "needs you" (spans that ended that day). */
    medianNeedsYouMs: number;
  }[];
  projects: { projectId: string | null; workingMs: number; needsYouMs: number; tokens: number; costUsd: number }[];
  models: { model: string; tokens: TokenSums; costUsd: number }[];
  /** Calls per tool; `asked` = permission prompts, `denied` = refused ones. */
  tools: { tool: string; count: number; asked: number; denied: number }[];
  /** "Bash: git status"-style commands you were asked about most often: allowlist candidates. */
  asked: { command: string; count: number }[];
  limits: { ts: number; fiveHour?: number; sevenDay?: number }[];
  /** Samples at 100% used. */
  limitHits: number;
  /** `started`: sessions typed into (opened and closed untouched do not count); `byHour`: those by local hour 0..23, `byWeekday` by weekday, Monday first. */
  sessions: {
    started: number;
    medianMs: number;
    peakParallel: number;
    compactsPerSession: number;
    byHour: number[];
    byWeekday: number[];
  };
  topSessions: { sessionId: string; name: string; tokens: number; costUsd: number }[];
  /** Consecutive days with a commit, ending today or yesterday. */
  streak: number;
  /** Break lock in the window: locks shown, breaks taken to the end, overrides, voluntary breaks. */
  breaks: { locks: number; done: number; overrides: number; voluntary: number };
}

export interface ContextFill {
  /** Tokens the model saw on its last call. */
  tokens: number;
  /** The model's context window as Claude Code reports it to the status line, else guessed from the transcript. */
  window: number;
}

export interface BackgroundRun {
  /** Claude's background task id. */
  id: string;
  type: 'shell' | 'monitor' | 'workflow';
  /** Its description in Claude's words, else a generic name; never the raw command. */
  text: string;
}

export interface SubagentRun {
  /** Claude's agent_id. */
  id: string;
  /** agent_type, e.g. "Explore" or a forked skill's name. */
  type: string;
  /** Its last tool call in plain words, e.g. "Run the tests" or "Reading api.ts". */
  activity?: string;
}

/** A command Claude handed over; `session` or `cwd` (absolute) name where it belongs, none = the writing session. */
export interface HandedCommand {
  command: string;
  session?: string;
  cwd?: string;
}

export interface WaitCheck {
  /** What to look at and what counts as done, in the user's words. */
  prompt: string;
  everyMinutes: number;
  checkedAt: string | null;
  /** The last answer, e.g. "NOT YET: no new comment from Kai". */
  last: string | null;
  /** What shub types into the session once it happened (`{summary}` = the check's answer); null = only notify. */
  onDone?: string | null;
  /** Checks in a row that gave no answer; the user hears of it at the third. */
  failures?: number;
}

/** POST /api/projects. */
export type CreateProjectRequest = Partial<Omit<Project, 'id' | 'order'>> & {
  name: string;
  path: string;
  /** A missing `path` is created (mkdir -p) and gets `git init`, once the change is allowed. */
  create?: boolean;
};

export interface StartSessionRequest {
  projectId: string | null;
  /** Where it runs (server/remote): "local" (default), "auto" (the first paired machine with room, else here) or a
   *  machine's name. A bot's crew gets "auto" unless said otherwise. */
  machine?: string;
  kind: SessionKind;
  name?: string;
  /** Exactly one of buttonId (+ input) or prompt, or neither for an empty session. */
  buttonId?: string;
  input?: string;
  prompt?: string;
  parentId?: string; // a pane of that session (Claude or shell, cwd defaults to its folder); a shell without one is a session of its own (cwd defaults to the project folder)
  /** Defaults to the parent's cwd, else the project folder. Without a parent it must be one of the project's worktrees. */
  cwd?: string;
  /** kind "claude" only: reopen this old Claude conversation (from oldSessions) with `--resume`. */
  resumeClaudeSessionId?: string;
  /** With resumeClaudeSessionId: continue in a new conversation (`--fork-session`); the original stays untouched. */
  fork?: boolean;
  /**
   * With resumeClaudeSessionId of another host's conversation, no fork: continue it here and become its owner. Without
   * it such a resume is refused with 423 while the owner runs it or this host's transcript is behind the owner's.
   */
  takeOver?: boolean;
  /** The terminal it was started from ("Start Claude here", `shub claude`): a tab showing it jumps to the new one. */
  from?: string;
  /** Mark the session automated (see Session.automated). Only the user or a plugin may; a session may not. */
  automated?: boolean;
}

/** GET /api/projects/clone: where a clone can go and, for ?source=github|gitlab, the repos that login can see. */
export interface CloneOptions {
  root: string;
  folders: string[];
  repos: { name: string; url: string }[];
}

/** POST /api/projects/clone: `git clone url <root>/<folder>/<name>`; the response is the new folder. */
export interface CloneRequest {
  url: string;
  folder: string;
  name?: string;
}

/** First-run suggestion from ~/.claude/projects (GET /api/projects/import adds resolvedIcon). */
export interface ImportCandidate {
  path: string;
  name: string;
  sessions: number;
  lastUsedAt: string;
  suggested: Visibility;
}

export interface Worktree {
  path: string;
  branch: string; // short name, "" when detached
}

/** One state per worktree; see `classify` in server/projects/worktrees.ts for the order. */
export type WorktreeState =
  | 'active' // a shub session runs in it
  | 'folder-gone' // prunable
  | 'locked'
  | 'dirty' // uncommitted or untracked files, or an ignored env file or database only it has
  | 'merged' // HEAD is contained in origin/develop, main or master
  | 'remote-gone' // the branch's upstream was deleted, usually after a squash merge
  | 'not-pushed' // commits on no remote
  | 'detached'
  | 'open'; // clean, pushed, not merged yet

/** GET /api/worktrees: a project's worktrees for the cleanup section (main checkout left out). */
export interface WorktreeInfo {
  projectId: string;
  path: string;
  name: string; // folder name
  branch: string; // "" when detached
  state: WorktreeState;
  lastCommitAt: string | null; // ISO date of HEAD's commit
}

/** GET /api/worktrees/children: a worktree a Claude session created, shown under that session. */
export interface ChildWorktree extends WorktreeInfo {
  /** The shub session that created it; it may have closed since. */
  originSessionId: string;
  /** Newest Claude conversation kept for the folder that no live session holds: a click resumes it. */
  conversation: string | null;
  /** A Claude still writes there (a headless run): no resume until it is idle. */
  busy: boolean;
}

/** A conversation of a machine that is gone (off, asleep, crashed) that can be continued on this one. */
export interface HandoverOffer {
  claudeSessionId: string;
  projectId: string;
  name: string;
  host: string;
  lastAt: string;
  /** Last sign of life of that machine; missing when it never sent one. */
  seenAt?: string;
  /** False: the copy here lacks the last part of the conversation. */
  complete: boolean;
}

export interface OldSession {
  claudeSessionId: string;
  projectId: string;
  firstPrompt: string;
  turns: number;
  lastAt: string;
  /** Folder name of the worktree it ran in; absent for the project folder itself. */
  worktree?: string;
  /** Ran on this other host; resuming it forks. */
  host?: string;
  /** Its owner runs it right now: resuming here is refused unless taken over. */
  running?: boolean;
  /** False while the transcript or the project folder is missing on this host: shown dimmed. */
  resumable?: boolean;
}

// ---------- permissions, approvals, activity ----------

export type Right =
  | 'read'
  | 'projects.write'
  | 'sessions.start' // free prompt: asks unless the client is global Claude... see docs/SECURITY.md
  | 'sessions.start.button'
  | 'sessions.link'
  | 'buttons.write'
  | 'ui.contribute';

export const RIGHTS: Right[] = [
  'read',
  'projects.write',
  'sessions.start',
  'sessions.start.button',
  'sessions.link',
  'buttons.write',
  'ui.contribute',
];

export type ClientKind = 'user' | 'global-claude' | 'session' | 'spawned-session' | 'plugin' | 'cli';

export type Decision = { outcome: 'allow' } | { outcome: 'ask'; reason: string } | { outcome: 'deny'; reason: string };

export interface Approval {
  id: string;
  requestedBy: string;
  action: 'session.start' | 'session.close' | 'buttons.write' | 'projects.write';
  projectId: string | null;
  summary: string;
  /** Full prompt or a diff of button prompts; shown verbatim. */
  detail: string;
  createdAt: string;
  state: 'pending' | 'approved' | 'rejected';
}

export interface ActivityEntry {
  id: string;
  at: string;
  actor: string;
  action: string;
  detail: string;
  undo?: { kind: string; payload: unknown } | null;
}

// ---------- docker ----------

export interface ServiceContainer {
  id: string;
  name: string; // compose service name
  project: string; // compose project
  workingDir: string;
  image: string;
  kind: 'python' | 'postgres' | 'redis' | 'rabbitmq' | 'celery' | 'node' | 'nginx' | 'other';
  state: 'running' | 'exited' | 'restarting' | 'paused' | 'created' | 'dead';
  status: string; // human text from Docker, e.g. "Up 41 minutes (healthy)"
  ports: { host: number; container: number }[];
  cpuPercent?: number;
  memBytes?: number;
}

export interface LogLine {
  stream: 'stdout' | 'stderr';
  /** ISO timestamp from Docker, or null when the line had none. */
  at: string | null;
  text: string;
}

export interface ServiceInspect {
  env: { key: string; value: string; masked: boolean }[];
  mounts: { type: string; source: string; destination: string; rw: boolean }[];
  ports: { container: string; host: string[] }[];
}

// ---------- auth and devices ----------

/**
 * What a paired phone may do (docs/SECURITY.md): view = read + push, prompts = also answer approvals,
 * permission questions and Run chips, control = everything. Browsers are control.
 */
export type DeviceLevel = 'view' | 'prompts' | 'control';
export const DEVICE_LEVELS: DeviceLevel[] = ['view', 'prompts', 'control'];

export interface Device {
  id: string;
  name: string;
  /** desktop: the host's own browser (bootstrap); browser: a paired desktop browser; phone. */
  kind: 'desktop' | 'browser' | 'phone';
  pairedAt: string;
  lastSeenAt: string;
  push: boolean;
  level: DeviceLevel;
  /** pending: paired but not yet approved by a trusted host or a Control phone; it cannot sign in. */
  state: 'pending' | 'active';
  /** The host that made the pairing code this device redeemed. */
  host?: string;
  /** A passkey on this host brings this device back after its browser lost the key. */
  passkey?: boolean;
}

export interface PasskeyOptions {
  /** base64url, single use, 5 minutes. */
  challenge: string;
  rpId: string;
  /** Registration only: the device signs challengeMessage(hostId, challenge) too. */
  hostId?: string;
  userId?: string;
  userName?: string;
}

/**
 * Lowest level a device needs per route. Unlisted routes: GET needs view, everything else control.
 * The server gate (server/auth/levels.ts) enforces it; the web app only uses it to hide what would fail.
 */
export const ROUTE_LEVELS: Partial<Record<keyof typeof ROUTES, DeviceLevel>> = {
  logout: 'view',
  deviceDelete: 'view', // any device removes itself; removing another needs a trusted host or a Control phone
  passkeyRegisterOptions: 'view', // for itself: a passkey brings back the same level, never more
  passkeyRegister: 'view',
  passkeyDelete: 'view', // like deviceDelete
  pushSubscribe: 'view',
  pushTest: 'view',
  presence: 'view',
  pushViewing: 'view',
  breakOverride: 'view',
  breakStart: 'view',
  approvalDecide: 'prompts',
  sessionCommand: 'prompts', // by index: runs a command Claude handed over; the text sent along is only compared
  sessionChoice: 'prompts', // by index into pendingChoices: types that answer into the prompt; no free text
  sessionPermission: 'prompts', // the open permission dialog as text
  sessionPermissionAnswer: 'prompts', // one of its option digits; 409 when the dialog changed
  sessionTyping: 'prompts',
  sessionAnswer: 'prompts', // prompts: options only, no own text
  sessionStop: 'prompts', // no more than the Escape key
  sessionKeys: 'prompts', // prompts: named keys and single digits only, see sessions
  // A browser just approved here joins at Prompts; the real gate is the join mark set by that approval (server/group).
  groupJoinOffer: 'prompts',
  groupJoin: 'prompts',
};

// ---------- plugins ----------

export interface PluginManifest {
  name: string; // [a-z0-9-]+
  version: string;
  description?: string;
  /** Command run in the plugin folder, e.g. ["uv", "run", "plugin.py"]. */
  start: string[];
  rights: Right[];
  contributes?: {
    sidebarSections?: { id: string; title: string }[];
    sessionMenuActions?: { id: string; label: string }[];
    settingsActions?: { id: string; label: string }[];
  };
}

/** What a plugin pushes for one of its sidebar sections (PUT /api/plugins/:name/sections/:id). */
export interface SidebarSectionContent {
  badge?: { text: string; tone: 'needs-you' | 'working' | 'neutral' } | null;
  /** An entry may carry both `url` and `action` (a declared action id; clicking sends its `entryId`). */
  entries: {
    id: string;
    title: string;
    subtitle?: string;
    tone?: 'needs-you' | 'working' | 'done' | 'neutral';
    url?: string;
    action?: string;
    /** With a loopback `url`: clicking opens the page as a full tab inside shub (via the preview proxy) instead of a new browser tab. */
    embed?: boolean;
  }[];
}

export interface PluginInfo {
  name: string;
  version: string;
  description?: string;
  source: string; // git url
  /** The git source has a newer commit than the installed one (checked on start and every 6 h). */
  updateAvailable: boolean;
  enabled: boolean;
  running: boolean;
  requestedRights: Right[];
  grantedRights: Right[];
  sections: { id: string; title: string; content: SidebarSectionContent | null }[];
  sessionMenuActions: { id: string; label: string }[];
  settingsActions: { id: string; label: string }[];
}

// ---------- skills ----------

export interface SkillInfo {
  name: string; // without slash
  description: string;
  scope: 'project' | 'global' | 'plugin';
  path: string;
}

// ---------- phone setup ----------

/** GET /api/phone-setup: what the Settings wizard checks before pairing a phone. */
export interface PhoneSetup {
  tailscale: {
    /** The `tailscale` CLI exists. */
    installed: boolean;
    /** Logged in and connected. */
    running: boolean;
    /** This machine's tailnet name, e.g. "pc.tail1234.ts.net". */
    dnsName?: string;
    /** HTTPS certificates are on in the tailnet (needed for `tailscale serve` over https). */
    https: boolean;
    /** Online phones (iOS/Android) in the tailnet. */
    phones: string[];
    /** Phones known to the tailnet but offline (Tailscale app closed or VPN off). */
    offlinePhones: string[];
    /** `tailscale serve` forwards to shub's port. */
    served: boolean;
  };
  /** The address the phone uses, and where it comes from ("env" = SHUB_PUBLIC_URL, fixed). */
  publicUrl?: string;
  publicUrlSource?: 'env' | 'config';
}

// ---------- updates ----------

export type UpdateChannel = 'stable' | 'beta';
export type UpdateMode = 'auto' | 'ask' | 'off';

/**
 * GET /api/updates. Installing and rolling back are done by the shub launcher (launcher/), which verifies the
 * release, switches versions and restarts shub; a version that does not come up is rolled back automatically.
 */
export interface UpdateStatus {
  /** The version that is running. */
  current: string;
  channel: UpdateChannel;
  mode: UpdateMode;
  /** "git": shub runs from a checkout without the launcher, so git manages updates and the update routes refuse. */
  managedBy: 'launcher' | 'git';
  /** Newest release on the channel, only when it is newer than `current`. */
  latest?: string;
  /** Release notes (Markdown) of the releases after `current` up to `latest`. */
  changelog?: string;
  checkedAt: string | null;
  /** Why the last check failed. */
  checkError?: string;
  /** The version "roll back" switches to. */
  previous?: string;
  /** Downloaded and verified, not switched to yet: installing it is instant. */
  staged?: string;
  /** The launcher's last install, update or rollback, e.g. an automatic rollback and its reason. */
  last?: { at: string; from: string | null; to: string; ok: boolean; message: string };
}

/** One release of GET /api/updates/changelog. */
export interface ReleaseNotes {
  version: string;
  publishedAt: string;
  /** Markdown. */
  notes: string;
}

// ---------- HTTP routes ----------
// All under /api, JSON in and out, auth by cookie (browser) or `Authorization: Bearer <token>`.

/** What a device or host signs to sign in: bound to the host it signs in on, so a nonce relayed from another host is refused. */
export const challengeMessage = (hostId: string, nonce: string): string => `shub-login:${hostId}:${nonce}`;
/** What a paired host signs to work on `hostId` (server/remote). Its own prefix: no signature fits both. */
export const remoteChallengeMessage = (hostId: string, nonce: string): string => `shub-remote:${hostId}:${nonce}`;

export const ROUTES = {
  health: 'GET /api/health',
  stats: 'GET /api/stats', // ?days=30 (1..365) -> StatsReport
  usage: 'GET /api/usage', // -> Usage | {}: the last 5h/7d limits any session's status line reported
  bundle: 'GET /api/bundle', // { name, manifest, sums?, signature? } for a phone app's loader; 404 in dev builds
  bootstrap: 'POST /api/auth/bootstrap', // { token, deviceName, publicKey } -> { device } (active); loopback only
  logout: 'POST /api/auth/logout',
  me: 'GET /api/auth/me',
  pairingStart: 'POST /api/auth/pairing', // -> { code, url, qrSvg, expiresAt }
  pairingRedeem: 'POST /api/auth/pairing/redeem', // { code, deviceName, publicKey: JWK, kind?: 'browser' } -> { device } (pending)
  authChallenge: 'POST /api/auth/challenge', // { deviceId } -> { nonce, hostId }; sign challengeMessage(hostId, nonce); 409 while the device is pending
  authSession: 'POST /api/auth/session', // { deviceId, nonce, signature } -> { token, expiresAt }
  devices: 'GET /api/devices',
  deviceUpdate: 'PATCH /api/devices/:id', // { name } rename, { level } from a trusted host or a Control phone, never on itself -> Device
  deviceApprove: 'POST /api/devices/:id/approve', // { confirm: true } from a phone; trusted host or Control phone -> Device
  deviceDelete: 'DELETE /api/devices/:id',
  rotateToken: 'POST /api/auth/rotate',

  // Passkeys (server/auth/passkey.ts), only at the machine's own address; binary values are base64url.
  passkeyRegisterOptions: 'POST /api/auth/passkey/register/options', // signed-in device -> PasskeyOptions
  passkeyRegister: 'POST /api/auth/passkey/register', // { clientDataJSON, authenticatorData, publicKey: SPKI, deviceSignature } -> { ok }
  passkeyLoginOptions: 'POST /api/auth/passkey/options', // no login -> PasskeyOptions
  passkeyLogin: 'POST /api/auth/passkey', // { id, clientDataJSON, authenticatorData, signature, publicKey: JWK } -> { device } (active, replaces the passkey's device)
  passkeyDelete: 'DELETE /api/devices/:id/passkey', // own, else trusted host or Control phone

  // Host-to-host sync (server/group/sync.ts): no login, hosts sign a challenge with their key from the group.
  groupChallenge: 'POST /api/group/challenge', // { hostId } -> { nonce, hostId: the answering host }; 403 unless that host is in the group
  groupSession: 'POST /api/group/session', // { hostId, nonce, signature } -> { token }
  groupPull: 'POST /api/group/pull', // Bearer -> { items }
  groupPush: 'POST /api/group/push', // Bearer, { items } -> { changed, conflicts }
  // Join two hosts after a browser paired (see docs/SECURITY.md): the browser carries each host's info to the other.
  // Remote work (server/remote, docs/SECURITY.md). The first group is what a paired host calls with its own token.
  remotePair: 'POST /api/remote/pair', // { code, hostId, name, publicKey } -> { hostId, name }
  remoteChallenge: 'POST /api/remote/challenge', // { hostId } -> { nonce, hostId }; sign remoteChallengeMessage
  remoteSignIn: 'POST /api/remote/signin', // { hostId, nonce, signature } -> { token }
  remoteStatus: 'GET /api/remote/status', // -> { accepting, full, projects }
  remoteSessions: 'GET /api/remote/sessions', // -> Session[] this host started here
  remoteStart: 'POST /api/remote/sessions', // { projectId, prompt, name? } -> Session
  remoteMessages: 'GET /api/remote/sessions/:id/messages', // -> ChatMessage[]
  remotePermission: 'GET /api/remote/sessions/:id/permission', // -> { dialog }
  remotePermissionAnswer: 'POST /api/remote/sessions/:id/permission', // { key, text }; one yes or no only
  remoteAnswer: 'POST /api/remote/sessions/:id/answer', // { summary, answers }
  remoteChoice: 'POST /api/remote/sessions/:id/choice', // { index, choice }
  remoteClose: 'DELETE /api/remote/sessions/:id',
  // The user of this host.
  remoteCrews: 'GET /api/remote/crews', // -> Session[] started by this host on paired machines
  remoteCode: 'POST /api/remote/code', // -> { code, expiresAt, url? }; only on the machine itself
  remoteCallers: 'GET /api/remote/callers', // -> RemoteCaller[]
  remoteCallerDelete: 'DELETE /api/remote/callers/:id',
  remoteMachines: 'GET /api/remote/machines', // -> RemoteMachine[]
  remoteMachineAdd: 'POST /api/remote/machines', // { url, code } -> RemoteMachine
  remoteMachineDelete: 'DELETE /api/remote/machines/:id',
  groupJoinOffer: 'POST /api/group/join/offer', // -> HostInfo of this host; only a trusted host or a browser just approved here
  groupJoin: 'POST /api/group/join', // { host: HostInfo } -> { ok }; same checks, adds that host to the group and syncs
  groupPeers: 'GET /api/group/peers', // -> HostPeer[], user only
  groupConflicts: 'GET /api/group/conflicts', // -> GroupConflict[]; open ones, any level sees them
  groupResolve: 'POST /api/group/resolve', // { key, pick: 'ours' | 'theirs' } -> 204; control level
  groupFolder: 'GET /api/group/folder', // -> FolderStatus, user only
  groupHandovers: 'GET /api/group/handovers', // -> HandoverOffer[], user only
  groupContinue: 'POST /api/group/continue', // { claudeSessionId } -> Session, user only
  groupTranscripts: 'GET /api/group/transcripts', // -> TranscriptProgress, user only

  sounds: 'GET /api/sounds', // names of the uploaded bot chat sounds (string[])
  soundUpload: 'POST /api/sounds', // the file as body, its name in x-filename, at most SOUND_MAX
  soundFile: 'GET /api/sounds/:name',
  soundDelete: 'DELETE /api/sounds/:name',
  config: 'GET /api/config',
  projects: 'GET /api/projects',
  projectCreate: 'POST /api/projects',
  cloneOptions: 'GET /api/projects/clone', // ?source=github|gitlab -> CloneOptions, user only
  projectClone: 'POST /api/projects/clone', // CloneRequest -> { path }, user only; register it with projectCreate
  projectUpdate: 'PATCH /api/projects/:id',
  projectDelete: 'DELETE /api/projects/:id', // user only, never touches the folder
  projectsReorder: 'POST /api/projects/reorder',
  importCandidates: 'GET /api/projects/import', // first run suggestions
  folders: 'GET /api/folders', // ?path= (default home) -> { path, parent, folders }, user only
  themes: 'PUT /api/themes/:id',
  settings: 'PATCH /api/settings',

  skills: 'GET /api/projects/:id/skills',
  projectWorktrees: 'GET /api/projects/:id/worktrees', // -> Worktree[]
  worktrees: 'GET /api/worktrees', // ?projectId= one project, ?fetch=1 fetches first -> WorktreeInfo[] (every project without projectId)
  worktreeRemove: 'POST /api/worktrees/remove', // { projectId, path } -> { branchDeleted } (user only, plain git)
  worktreePrune: 'POST /api/worktrees/prune', // { projectId } -> { ok } (user only)
  worktreeChildren: 'GET /api/worktrees/children', // -> ChildWorktree[] (worktrees sessions created)

  sessions: 'GET /api/sessions',
  bots: 'GET /api/bots', // -> Bot[]
  botCreate: 'POST /api/bots', // NewBot, writes the bot folder; user only
  botDesk: 'GET /api/bots/:slug/desk', // -> { desk: BotDesk | null }; user only
  botTell: 'POST /api/bots/:slug/tell', // { message, files? } (chat box of a sleeping bot, typed as is; `files` as in sessionPaste), { text } (`shub bot tell`), { run: 'summary' | 'tidy' | 'open' } (a button of the bot page: a fixed message), { question, choice } or { question, answer } (free text), { ask, choice: 'done' | 'explain' } or { todo, choice: 'done' } (choice 'explain' on either asks about the card): typed into the bot's session; { todo, choice: 'later' | 'back' } puts a to-do off or back; { add, note? } files a to-do of the user's own in desk.md (bot not woken; 'done' on it takes it off, also without waking); user only, except { text } from another bot's chat session (typed in labelled with that bot)
  botSeen: 'POST /api/bots/:slug/seen', // ?at=<report.at>: the user read the report; ?unread=<Bot.unread>&marked=<Bot.marked>: opened the chat; user only
  botUnread: 'POST /api/bots/:slug/unread', // the user marks the chat as unread: sets Bot.marked, no sound, no push; user only
  botWake: 'POST /api/bots/:slug/wake', // -> Session: the bot's running session, resumed or started; user only
  botFresh: 'POST /api/bots/:slug/fresh', // -> the new Session at once; the old one writes memory/handoff.md, then is closed; user only
  botJobs: 'GET /api/bots/:slug/jobs', // -> { configured, on, changed, actions, running, paused, asks }; ?dryRun=1 -> { jobs, asks } the planner says now; user only
  botJobsSet: 'POST /api/bots/:slug/jobs', // { do: 'on' | 'off' } or { do: 'pause' | 'resume' | 'retry' | 'answered', arg }; user only, except { do: 'answered', arg, reason } from the bot's own chat (closes a question of its runs, logged in `closed`)
  botProfile: 'GET /api/bots/:slug/profile', // -> BotProfile; user only, as are the writes below
  botSave: 'PATCH /api/bots/:slug', // { base: BotProfile.version, name?, color?, hours?, checks? } writes bot.json
  botFileSave: 'PUT /api/bots/:slug/file', // { path: 'bot.md' | 'memory/…', text, base: BotFile.version | null }
  botFileDelete: 'DELETE /api/bots/:slug/file', // ?path=memory/…&base=
  botAvatar: 'PUT /api/bots/:slug/avatar', // the picture as body, its type as content-type, at most 256 KB
  sessionStart: 'POST /api/sessions', // StartSessionRequest -> Session | RemoteStarted | { approval: Approval }
  sessionUpdate: 'PATCH /api/sessions/:id', // { name } rename, { automated: boolean } (user only), { waitingFor: string | null, waitCheck?, waitEveryMinutes?, waitOnDone? } wait / stop
  sessionsReorder: 'POST /api/sessions/reorder', // { positions: { [id]: number | null } } -> Session[], user only
  sessionClose: 'DELETE /api/sessions/:id',
  sessionClaudeHere: 'POST /api/sessions/:id/claude-here', // shell id, { prompt? } -> Session | { approval }: Claude in the shell's current folder
  sessionWaitCheck: 'POST /api/sessions/:id/wait-check', // runs the waiting session's background check now (user only) -> Session
  sessionPause: 'POST /api/sessions/:id/pause',
  sessionResume: 'POST /api/sessions/:id/resume', // body {takeOver?}: take it from the host that has it
  sessionCommand: 'POST /api/sessions/:id/command', // { index, command?, action: 'run' | 'dismiss' } pendingCommands; 409 when command is no longer at index
  sessionChoice: 'POST /api/sessions/:id/choice', // { index, choice } pendingChoices; 409 when choice is no longer at index
  sessionStop: 'POST /api/sessions/:id/stop', // end the running turn from the chat
  sessionTyping: 'POST /api/sessions/:id/typing', // someone types in this bot's chat box: hold its auto /compact back
  sessionAnswer: 'POST /api/sessions/:id/answer', // { summary, answers: QuestionAnswer[] }; 409 = use the terminal
  sessionKeys: 'POST /api/sessions/:id/keys', // { keys: "1" | "Escape" | ... } phone quick keys
  sessionPermission: 'GET /api/sessions/:id/permission', // { dialog: PermissionDialog | null } read off the terminal
  sessionPermissionAnswer: 'POST /api/sessions/:id/permission', // { key, text }; 409 when the dialog no longer reads `text`
  sessionPaste: 'POST /api/sessions/:id/paste', // text (with `submit: true`: `files` (paths from pasteSave) are typed in front of it, pressed Enter, once more if a hook dropped it; wakes a paused session first) or multipart image -> path inserted
  pasteSave: 'POST /api/pastes', // a file body (X-Filename) -> { path }: saved like a session paste, nothing typed (new-session dialog, chat composers)
  sessionMessages: 'GET /api/sessions/:id/messages', // -> ChatMessage[]: the last messages of the Claude transcript (phone chat view); with ?after=<offset> (empty: first call) -> ChatDelta; with ?before=<start> the page of older messages -> ChatDelta
  sessionReact: 'POST /api/sessions/:id/reactions', // { message, emoji (null removes), quote, own } a bot chat; a new reaction is a turn for the bot
  sessionLink: 'POST /api/sessions/:id/links', // SessionLink
  sessionTodos: 'PUT /api/sessions/:id/todos', // { todos: string[] } replaces the list -> Session
  sessionBoard: 'PUT /api/sessions/:id/board', // { board: Board | null } replaces it -> Session
  sessionBudget: 'POST /api/sessions/:id/budget', // { starts }: that session asks to start so many without asking again
  notes: 'GET /api/sessions/:id/notes', // -> { path, text, rev }: the session's shared Markdown draft (a pane shares its session's), user only
  notesSave: 'PUT /api/sessions/:id/notes', // { text, rev } -> { rev }; 409 when the file changed since `rev` (Claude edits it too)
  image: 'GET /api/image', // ?path= an image under /tmp/claude-* or the pastes folder -> the file (terminal image viewer)
  markdownLink: 'GET /api/markdown-link', // ?path= a note inside the knowledge base -> { file, url } the real file and the KB app's URL (null without one), 404 if none
  noteFile: 'GET /api/note-file', // ?path= a knowledge base note (markdownLink's file) -> { text, rev }, user only
  noteFileSave: 'PUT /api/note-file', // ?path=, { text, rev } -> { rev }; 409 when the file changed since `rev`
  oldSessions: 'GET /api/projects/:id/old-sessions',
  restorable: 'GET /api/sessions/restorable', // after reboot
  restore: 'POST /api/sessions/restore',

  approvals: 'GET /api/approvals',
  approvalDecide: 'POST /api/approvals/:id', // { approve: boolean } user only
  activity: 'GET /api/activity',
  undo: 'POST /api/activity/:id/undo',

  services: 'GET /api/sessions/:id/services',
  serviceAction: 'POST /api/services/:containerId/:action', // start | stop | restart
  serviceLogs: 'GET /api/services/:containerId/logs',
  serviceInspect: 'GET /api/services/:containerId/inspect',
  sessionBrowser: 'POST /api/sessions/:id/browser', // { url } shows an http(s) page in the Chrome pane next to that session (desktop)
  chromeResync: 'POST /api/chrome/resync', // user only: next Chrome pane start copies the real Chrome profile again
  previewToken: 'GET /api/preview/token/:port', // -> { token } valid for that port only, for the session browser's p<port>-<token>.localhost hosts, user only

  hook: 'POST /api/hooks/:event', // Claude Code hooks, auth by per-session token
  guard: 'POST /api/guard', // PreToolUse hook: deny changes to a protected main checkout, per-session token

  plugins: 'GET /api/plugins',
  pluginUpdate: 'PATCH /api/plugins/:name', // enable/disable, grant rights (user or their Claude sessions)
  pluginSection: 'PUT /api/plugins/:name/sections/:sectionId', // SidebarSectionContent
  pluginAction: 'POST /api/plugins/:name/actions/:actionId', // user clicked an action -> forwarded as event
  pluginLogs: 'GET /api/plugins/:name/logs', // -> { lines: string[] } user only
  pluginRemove: 'DELETE /api/plugins/:name', // user only, deletes the plugin folder
  pluginUpgrade: 'POST /api/plugins/:name/upgrade', // user or their Claude sessions, pulls the newest commit and restarts it -> PluginInfo

  pushKey: 'GET /api/push/key',
  pushSubscribe: 'POST /api/push/subscribe',
  pushViewing: 'POST /api/push/viewing', // ?tab=&chats=<session ids on this screen>: those push no reply -> { ok }
  pushTest: 'POST /api/push/test',
  breaks: 'GET /api/breaks', // -> BreaksState
  breakOverride: 'POST /api/breaks/override', // ends the lock, snoozes 20 min -> BreaksState
  breakStart: 'POST /api/breaks/start', // lock now, by choice -> BreaksState
  presence: 'POST /api/presence', // the UI is in use right now: ?phone=1 only counts toward the break lock, else also no phone push for a while -> { ok }

  eventsStream: 'GET /api/events/stream', // Server-Sent Events twin of the /api/events WebSocket

  phoneSetup: 'GET /api/phone-setup', // -> PhoneSetup, user only
  phoneSetupServe: 'POST /api/phone-setup/serve', // runs `tailscale serve` and stores publicUrl -> PhoneSetup, user only

  updates: 'GET /api/updates', // -> UpdateStatus
  updateCheck: 'POST /api/updates/check', // -> UpdateStatus, the machine itself only
  updateInstall: 'POST /api/updates/install', // { version? } -> { ok, version }; the launcher restarts shub. The machine itself only (desktop browser on loopback)
  updateRollback: 'POST /api/updates/rollback', // -> { ok, version }, the machine itself only
  updateChannel: 'PATCH /api/updates/channel', // { channel } -> UpdateStatus, the machine itself only
  updateMode: 'PATCH /api/updates/mode', // { mode } -> UpdateStatus, the machine itself only
  changelog: 'GET /api/updates/changelog', // -> ReleaseNotes[], newest first, up to the running version
} as const;

// ---------- WebSockets ----------
// /api/events          JSON ServerEvent stream for every authenticated client.
// /api/terminals/:id   raw PTY bytes both ways; text frames starting with "\u0000" are control JSON (TerminalControl).

export type ServerEvent =
  | { type: 'hello'; apiVersion: number }
  /** Heartbeat every 20 s; the web app drops a socket that goes silent (browsers cannot see WebSocket pings). */
  | { type: 'ping' }
  | { type: 'session.started'; session: Session; from?: string }
  | { type: 'session.updated'; session: Session }
  /** statusSince missing from servers before it existed. */
  | { type: 'session.status'; sessionId: string; status: SessionStatus; statusSince?: string }
  | { type: 'session.closed'; sessionId: string }
  /** The turn about to end said nothing (a bot's "." to a reaction): not unread, no push. */
  | { type: 'session.silent'; sessionId: string }
  /** The transcript has new lines: refetch GET /api/sessions/:id/messages. */
  | { type: 'session.messages'; sessionId: string }
  /** The user sent a message from the chat, at `at`; the transcript may only have it later. */
  | { type: 'session.told'; sessionId: string; text: string; at: string }
  /** A bot's reply while Claude writes it: the next lines of message `messageId`, until the transcript has it. */
  | { type: 'session.stream'; sessionId: string; messageId: string; index: number; final: boolean; delta: string }
  | { type: 'projects.changed' }
  | { type: 'config.changed' }
  /** Lock, snooze or warning changed: refetch GET /api/breaks. */
  | { type: 'breaks.changed' }
  | { type: 'approval.created'; approval: Approval }
  | { type: 'approval.decided'; approval: Approval }
  | { type: 'activity'; entry: ActivityEntry }
  | { type: 'services.changed'; sessionId: string }
  /** Show `url` in the Chrome pane of this session (only the user's own web app acts on it). */
  | { type: 'browser.open'; sessionId: string; url: string }
  | { type: 'plugins.changed' }
  | { type: 'updates.changed' }
  | { type: 'devices.changed' }
  /** A crew on a paired machine changed (GET /api/remote/crews). */
  | { type: 'crews.changed' }
  | { type: 'conflicts.changed' }
  /** A session created a worktree (GET /api/worktrees/children). */
  | { type: 'worktrees.changed' }
  /** A bot's heartbeat report appeared or was read: refetch GET /api/bots. */
  | { type: 'bots.changed' }
  | { type: 'usage.updated'; usage: Usage }
  | {
      type: 'plugin.action';
      plugin: string;
      actionId: string;
      /** entryId: the sidebar section entry whose action was clicked. */
      context: { sessionId?: string; projectId?: string; entryId?: string };
    };

/** One question of an AskUserQuestion form, in full. */
export interface AskedQuestion {
  question: string;
  multiSelect: boolean;
  /** The labels, in the order of their digit keys. */
  options: string[];
  /** Same order as `options`, '' where one has none; absent when none has. */
  descriptions?: string[];
}

export interface QuestionAnswer {
  /** Option indexes, from 0. */
  picked: number[];
  /** Own text ("Type something"). */
  other?: string;
}

/** One line of the phone chat view. A tool message is updated in place (same id) when its result arrives. */

export type ChatMessage =
  // from: the bot that sent it with `shub bot tell`; images: paths of the pictures sent along; queued: typed while Claude worked, taken in mid-turn
  // at: when the transcript line was written (ISO)
  | { id: string; role: 'user'; text: string; images?: string[]; queued?: true; at?: string; from?: string }
  // quote: words of the earlier message a bot replies to; to: the folder name of the bot it sent this with `shub bot tell`
  | { id: string; role: 'assistant'; text: string; at?: string; quote?: string; to?: string }
  // The bot's emoji on the last user message before it, or on the one `quote` is from. Never a bubble of its own.
  | { id: string; role: 'reaction'; emoji: string; quote?: string }
  // Something Claude Code told Claude, not the user: a background task ended or a monitor saw something.
  | { id: string; role: 'event'; text: string; status?: string; at?: string }
  | { id: string; role: 'tool'; name: string; summary: string; status: 'running' | 'ok' | 'error'; result?: string };

/**
 * Answer to `sessionMessages?after=`: the messages since byte `offset` of the transcript, to merge by id (a tool message
 * with an empty name only updates status and result of the call the client has); `reset`: replace the list instead.
 * `start` (on `reset` and `?before=`): the byte where `messages` begin, 0 when nothing is older.
 */
export type ChatDelta = {
  messages: ChatMessage[];
  offset: number;
  reset: boolean;
  start?: number;
  /** A bot chat: the user's reactions by message id, all of them every time. */
  reactions?: Record<string, string>;
};

/**
 * resize: client to server. size: server to a `follow` client (query `follow=1`, `seed=1` replays recent output first).
 * ping: server heartbeat every 20 s; the web app drops a socket that goes silent (browsers cannot see WebSocket pings).
 */
export type TerminalControl = { type: 'resize' | 'size'; cols: number; rows: number } | { type: 'ping' };
