// Desktop notifications (notify-send) and web push (VAPID keys in <stateDir>/vapid.json, subscriptions in sqlite).
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import webpush from 'web-push';
import { ROUTES, type Approval, type ChatMessage, type Session } from '../../shared/api.ts';
import { HttpError, requireUser, type Router } from '../api/router.ts';
import { avatarFile, botsDir, readBot } from '../bots/files.ts';
import { publicUrl } from '../config/index.ts';
import type { Context } from '../context.ts';
import type { ShubModule } from '../module.ts';
import type { Notify, Services } from '../services.ts';
import { chatSince, followTranscript } from '../sessions/chat.ts';
import { findTranscript } from '../sessions/old.ts';

const MIGRATIONS = [
  `CREATE TABLE push_subscriptions (
     endpoint TEXT PRIMARY KEY, device_id TEXT, subscription TEXT NOT NULL, created_at TEXT NOT NULL)`,
  // A phone app that knows several machines owns its VAPID pair and hands it to each; null = this machine's.
  `ALTER TABLE push_subscriptions ADD COLUMN vapid TEXT`,
];

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  /** Slug of the bot it is from: sw.js shows that bot's avatar. */
  bot?: string;
  /** This machine's public URL, so an app that knows several opens the right one. */
  origin?: string;
  /** This machine's name (as in GET /api/health), shown in the title on another machine's app. */
  machine?: string;
}

interface Vapid {
  publicKey: string;
  privateKey: string;
}

function loadVapid(stateDir: string): Vapid {
  const file = join(stateDir, 'vapid.json');
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (err) {
    // Only a missing file means "first run"; any other error must not rotate the pair (all phones would break).
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const keys = webpush.generateVAPIDKeys();
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(keys), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
    return keys;
  }
  return JSON.parse(raw) as Vapid;
}

/** How this computer is called in a phone app that knows several (SHUB_MACHINE_NAME overrides the hostname). */
export const machineName = (): string => process.env.SHUB_MACHINE_NAME || hostname();

/** `icon` is the sender shown in the header, `picture` the notification's image (GNOME reads the image-path hint). */
export const notifySendArgs = (title: string, body: string, icon: string, picture = icon): string[] => [
  '-a',
  'shub',
  '-n',
  icon,
  '-h',
  `string:image-path:${picture}`,
  // `--` keeps a title like `--help` or `-u critical` from being read as an option.
  '--',
  title,
  body,
];

/** Heartbeats come every 30 s; one missed beat is still "in use". */
const DESKTOP_ACTIVE_MS = 75_000;

/** A push body holds about this much; the notification shows less anyway. */
const BODY_MAX = 500;

/** A chat reply as a notification shows it: markdown signs gone, one stretch of text. */
export const plainBody = (text: string): string => {
  const plain = text
    .replace(/^[ \t]*```.*$/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]*(#{1,6}|>)[ \t]*/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\n{2,}/g, '\n')
    .trim();
  return plain.length > BODY_MAX ? `${plain.slice(0, BODY_MAX - 1)}…` : plain;
};

const sessionUrl = (session: Session): string => `/?session=${encodeURIComponent(session.id)}`;

export class NotifyService implements Notify {
  #ctx: Context;
  #services: Services;
  #vapid: Vapid | undefined;
  #desktopSeen = 0;
  #migrated = false;
  /** Chats on a screen right now, by browser tab. */
  #viewing = new Map<string, { chats: string[]; until: number }>();
  /** Endpoints a push service refused: the next subscribe with one is told to make a new subscription. */
  #dead = new Set<string>();
  /** Replies written before this shub started are old news. */
  #started = new Date().toISOString();
  /** How far each bot chat's transcript is read, by session. */
  #read = new Map<string, { file: string; offset: number }>();
  /** The newest reply already seen, by bot: a resumed transcript repeats old lines. */
  #said = new Map<string, string>();
  #sending: Promise<unknown> = Promise.resolve();

  constructor(ctx: Context, services: Services) {
    this.#ctx = ctx;
    this.#services = services;
  }

  get #db() {
    if (!this.#migrated) this.#services.state.migrate('notify', MIGRATIONS);
    this.#migrated = true;
    return this.#services.state.db;
  }

  get publicKey(): string {
    return this.#keys().publicKey;
  }

  #keys(): Vapid {
    if (!this.#vapid) {
      this.#vapid = loadVapid(this.#ctx.paths.stateDir);
      const url = publicUrl(this.#services.config.get());
      const subject = url?.startsWith('https://') ? url : 'mailto:shub@localhost';
      webpush.setVapidDetails(subject, this.#vapid.publicKey, this.#vapid.privateKey);
    }
    return this.#vapid;
  }

  /** False when another device already owns this endpoint (it may not be taken over). */
  subscribe(subscription: webpush.PushSubscription, deviceId: string | null, vapid?: Vapid): boolean {
    const owner = this.#db
      .prepare('SELECT device_id FROM push_subscriptions WHERE endpoint = ?')
      .get(subscription.endpoint) as { device_id: string | null } | undefined;
    if (owner?.device_id && deviceId && owner.device_id !== deviceId) return false;
    this.#db
      .prepare(
        'INSERT OR REPLACE INTO push_subscriptions (endpoint, device_id, subscription, created_at, vapid) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        subscription.endpoint,
        deviceId,
        JSON.stringify(subscription),
        new Date().toISOString(),
        vapid ? JSON.stringify(vapid) : null,
      );
    // The devices table belongs to auth; this flag only drives the "push on" label in Settings.
    if (deviceId) this.#db.prepare('UPDATE devices SET push = 1 WHERE id = ?').run(deviceId);
    return true;
  }

  desktopActive(): void {
    this.#desktopSeen = Date.now();
  }

  /** The phone stays quiet while the desktop UI is in use. */
  #phoneQuiet(): boolean {
    return (
      this.#services.config.get().notifications.noPushWhileDesktopFocused &&
      Date.now() - this.#desktopSeen < DESKTOP_ACTIVE_MS
    );
  }

  viewing(tab: string, chats: string[]): void {
    if (chats.length) this.#viewing.set(tab, { chats, until: Date.now() + DESKTOP_ACTIVE_MS });
    else this.#viewing.delete(tab);
  }

  #watching(sessionId: string): boolean {
    return [...this.#viewing.values()].some((v) => v.until > Date.now() && v.chats.includes(sessionId));
  }

  /** True when this endpoint was refused since it was last handed in (once). */
  dropped(endpoint: string): boolean {
    return this.#dead.delete(endpoint);
  }

  /** A bot's own chat, not a job run or a replaced session finishing its handoff. */
  #botChat(session: Session): boolean {
    return (
      !!session.bot &&
      !session.automated &&
      // Continued on another host, which pushes from now on.
      !session.movedTo &&
      this.#services.sessions
        .list()
        .filter((s) => s.bot === session.bot)
        .at(-1)?.id === session.id
    );
  }

  /** Pushes every reply a bot's chat got since the last call. */
  replies(sessionId: string): void {
    const session = this.#services.sessions.list().find((s) => s.id === sessionId);
    if (!session?.claudeSessionId || !this.#botChat(session)) return;
    const file = findTranscript(session.claudeSessionId, session.cwd)?.file;
    if (!file) return;
    // Also while nobody has the chat open: a reply before a long tool call has no hook of its own.
    followTranscript(file, () => this.#ctx.bus.emit({ type: 'session.messages', sessionId }));
    const known = this.#read.get(sessionId);
    const delta = chatSince(file, known?.file === file ? known.offset : undefined, false);
    this.#read.set(sessionId, { file, offset: delta.offset });
    this.#pushReplies(session, delta.messages);
  }

  #pushReplies(session: Session, messages: ChatMessage[]): void {
    const slug = session.bot!;
    const since = this.#said.get(slug) ?? this.#started;
    const settings = this.#services.config.get().notifications;
    for (const m of messages) {
      // `to`: told another bot, nothing said to the user.
      if (m.role !== 'assistant' || 'to' in m || !m.at || m.at <= since) continue;
      this.#said.set(slug, m.at);
      // A question card: needsYou pushes it.
      if (m.id.endsWith(':question') && settings.pushNeedsYou) continue;
      const body = plainBody(m.text);
      if (!body || !settings.pushYourTurn || this.#watching(session.id) || this.#services.breaks?.locked()) continue;
      const name = readBot(botsDir(this.#services.config.get(), this.#ctx.paths.configDir), slug)?.name;
      const payload = { title: name ?? session.name, body, url: `/?bot=${slug}`, tag: `session-${session.id}` };
      // One after the other: the notifications of a turn replace each other, the last one must be the newest.
      this.#sending = this.#sending.then(() => this.push({ ...payload, bot: slug })).catch(() => {});
    }
  }

  #desktop(title: string, body: string, bot?: string): void {
    const icon = join(this.#ctx.paths.appDir, 'web', 'dist', 'icons', 'icon-192.png');
    const folder = bot ? readBot(botsDir(this.#services.config.get(), this.#ctx.paths.configDir), bot) : null;
    const picture = (folder && avatarFile(folder)?.file) || icon;
    // Callback swallows ENOENT: no notify-send installed means no desktop notifications.
    execFile('notify-send', notifySendArgs(title, body, icon, picture), { timeout: 5000 }, (err) => {
      // An older notify-send knows no `-n` and exits with an error.
      if (typeof err?.code === 'number')
        execFile('notify-send', ['-a', 'shub', '-i', picture, '--', title, body], { timeout: 5000 }, () => {});
    });
  }

  devicePending(name: string): void {
    this.#desktop('shub: new device', `${name} wants to pair. Approve it in shub > Settings > Devices.`);
  }

  forgetDevice(deviceId: string): void {
    this.#db.prepare('DELETE FROM push_subscriptions WHERE device_id = ?').run(deviceId);
  }

  /** To every subscription, or only those of one device. */
  async push(payload: PushPayload, deviceId?: string): Promise<void> {
    this.#keys();
    const rows = (
      deviceId === undefined
        ? this.#db.prepare('SELECT endpoint, subscription, vapid FROM push_subscriptions').all()
        : this.#db
            .prepare('SELECT endpoint, subscription, vapid FROM push_subscriptions WHERE device_id = ?')
            .all(deviceId)
    ) as { endpoint: string; subscription: string; vapid: string | null }[];
    const url = publicUrl(this.#services.config.get());
    const body = JSON.stringify({ ...payload, origin: url ? new URL(url).origin : undefined, machine: machineName() });
    const subject = url?.startsWith('https://') ? url : 'mailto:shub@localhost';
    await Promise.all(
      rows.map(({ endpoint, subscription, vapid }) =>
        webpush
          .sendNotification(JSON.parse(subscription), body, {
            TTL: 24 * 3600,
            // Every push shows a notification; Android holds back normal ones while the phone dozes.
            urgency: 'high',
            ...(vapid ? { vapidDetails: { subject, ...(JSON.parse(vapid) as Vapid) } } : {}),
          })
          .catch((err) => {
            // Gone, unknown or rejected: the push service dropped the subscription.
            if ([401, 403, 404, 410].includes(err?.statusCode)) {
              this.#db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
              this.#dead.add(endpoint);
            } else console.error('shub: push failed', err?.statusCode ?? err);
          }),
      ),
    );
  }

  /** The bot whose crew a session is, however deep: none for a bot's own session. */
  #crewOf(session: Session): string | undefined {
    const seen = new Set<string>();
    let s: Session | undefined = session.bot ? undefined : session;
    while (s && !seen.has(s.id)) {
      seen.add(s.id);
      const up = s.parentId ?? /^session:(.+)$/.exec(s.startedBy ?? '')?.[1];
      s = up ? this.#services.sessions.get(up) : undefined;
      if (s?.bot) return s.bot;
    }
  }

  needsYou(session: Session, text: string): void {
    // A paired host's crew: that host shows it and tells the user.
    if (session.startedBy?.startsWith('remote:')) return;
    // One notification for a crew's question, in the bot's name, to the bot's chat: its card answers it.
    const crew = this.#crewOf(session);
    if (this.#services.breaks?.locked()) return;
    const settings = this.#services.config.get().notifications;
    const folder = crew && readBot(botsDir(this.#services.config.get(), this.#ctx.paths.configDir), crew);
    const title = folder ? `${folder.name}: ${session.name}` : session.name;
    const bot = crew ?? session.bot;
    // A crew on a paired machine has no page here: the link goes to the session that started it.
    const boss = session.remote && this.#services.sessions.get(session.startedBy.replace(/^session:/, ''));
    const url = crew ? `/?bot=${crew}` : sessionUrl(boss || session);
    if (settings.desktopNeedsYou) this.#desktop(title, text, bot);
    // A bot's own chat pushes unless it is on a screen; commands handed over are in the reply already pushed.
    const chat = !crew && !!session.bot;
    if (chat && session.pendingCommands?.length && settings.pushYourTurn) return;
    if (settings.pushNeedsYou && !(chat ? this.#watching(session.id) : this.#phoneQuiet()))
      void this.push({ title, body: text, url, tag: `session-${session.id}`, bot });
  }

  yourTurn(session: Session): void {
    // Not your turn: an orchestrator (board, or a working crew) or a crew member whose turn goes to its
    // orchestrator, unless it wrote something for you.
    // A session that runs on its own (a bot's job) reports by itself.
    // A bot's chat pushes each reply instead (replies).
    if (session.automated || session.bot) return;
    if (session.startedBy?.startsWith('remote:')) return;
    const all = [...this.#services.sessions.list(), ...(this.#services.remote?.crews() ?? [])];
    const notYours =
      !session.todos?.length &&
      (!!session.board ||
        all.some((s) => s.startedBy === `session:${session.id}` && !s.parentId && s.status === 'working') ||
        (!session.parentId && all.some((s) => s.kind === 'claude' && session.startedBy === `session:${s.id}`)));
    if (
      notYours ||
      !this.#services.config.get().notifications.pushYourTurn ||
      this.#phoneQuiet() ||
      this.#services.breaks?.locked()
    )
      return;
    const title = session.name;
    const tag = `session-${session.id}`;
    void this.push({ title, body: 'Claude finished.', url: sessionUrl(session), tag });
  }

  approval(approval: Approval): void {
    if (this.#services.breaks?.locked()) return;
    const title = 'shub: approval needed';
    const bot = this.#services.sessions.list().find((s) => `session:${s.id}` === approval.requestedBy)?.bot;
    this.#desktop(title, approval.summary, bot);
    if (!this.#phoneQuiet())
      void this.push({
        title,
        body: approval.summary,
        url: `/?approval=${approval.id}`,
        tag: `approval-${approval.id}`,
        bot,
      });
  }

  info(title: string, body: string, url: string, tag: string, bot?: string): void {
    this.#desktop(title, body, bot);
    if (!this.#phoneQuiet()) void this.push({ title, body, url, tag, bot });
  }

  /** Pushes to that device only; without one (cli) to all devices. */
  async test(deviceId?: string): Promise<void> {
    this.#desktop('shub', 'Test notification');
    await this.push({ title: 'shub', body: 'Test notification', url: '/', tag: 'test' }, deviceId);
  }
}

/** Every push is a server-side POST to the endpoint, so only the browsers' push services may be named (no SSRF). */
const PUSH_HOSTS = ['fcm.googleapis.com', 'push.apple.com', 'push.services.mozilla.com', 'notify.windows.com'];

export function isPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    (url.port === '' || url.port === '443') &&
    !url.username &&
    PUSH_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`))
  );
}

function isSubscription(value: unknown): value is webpush.PushSubscription {
  const s = value as webpush.PushSubscription;
  return (
    typeof s?.endpoint === 'string' &&
    isPushEndpoint(s.endpoint) &&
    typeof s.keys?.p256dh === 'string' &&
    typeof s.keys?.auth === 'string'
  );
}

/** The app's own VAPID pair: raw P-256 public key (65 bytes) and private scalar (32 bytes), base64url. */
function isVapid(value: unknown): value is Vapid {
  const v = value as Vapid;
  const bytes = (s: unknown) =>
    typeof s === 'string' && /^[A-Za-z0-9_-]+$/.test(s) ? Buffer.from(s, 'base64url').length : 0;
  return bytes(v?.publicKey) === 65 && bytes(v?.privateKey) === 32;
}

function routes(notify: NotifyService, services: Services, router: Router): void {
  router.add(ROUTES.pushKey, () => ({ publicKey: notify.publicKey }));
  router.add(ROUTES.pushSubscribe, async (req) => {
    requireUser(req.caller);
    const body = await req.json<webpush.PushSubscription & { vapid?: unknown }>();
    if (!isSubscription(body))
      throw new HttpError(400, 'expected a PushSubscription with an endpoint of a known push service');
    if (body.vapid !== undefined && !isVapid(body.vapid)) {
      throw new HttpError(400, 'vapid: { publicKey, privateKey } as base64url P-256 keys');
    }
    if (notify.dropped(body.endpoint)) return { ok: true, gone: true };
    if (!notify.subscribe({ endpoint: body.endpoint, keys: body.keys }, req.caller.deviceId ?? null, body.vapid))
      throw new HttpError(409, 'endpoint belongs to another device');
    return { ok: true };
  });
  router.add(ROUTES.presence, (req) => {
    requireUser(req.caller);
    // A phone reports too (for the break lock) but must not silence its own pushes.
    if (req.query.get('phone') !== '1') notify.desktopActive();
    services.breaks?.presence();
    return { ok: true };
  });
  router.add(ROUTES.pushViewing, (req) => {
    requireUser(req.caller);
    const chats = (req.query.get('chats') ?? '').split(',').filter(Boolean).slice(0, 20);
    notify.viewing(String(req.query.get('tab')).slice(0, 40), chats);
    return { ok: true };
  });
  router.add(ROUTES.pushTest, async (req) => {
    requireUser(req.caller);
    await notify.test(req.query.get('device') ?? req.caller.deviceId);
    return { ok: true };
  });
}

export function create(ctx: Context, services: Services): { module: ShubModule; service: NotifyService } {
  const notify = new NotifyService(ctx, services);
  ctx.bus.on((e) => {
    if (e.type !== 'session.status' && e.type !== 'session.messages') return;
    try {
      notify.replies(e.sessionId);
    } catch (err) {
      console.error('shub: reading a bot reply for push failed', err);
    }
  });
  return { module: { name: 'notify', routes: (router) => routes(notify, services, router) }, service: notify };
}
