// Desktop notifications (notify-send) and web push (VAPID keys in <stateDir>/vapid.json, subscriptions in sqlite).
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import webpush from 'web-push';
import { ROUTES, type Approval, type Session } from '../../shared/api.ts';
import { HttpError, requireUser, type Router } from '../api/router.ts';
import { avatarFile, botsDir, readBot } from '../bots/files.ts';
import { publicUrl } from '../config/index.ts';
import type { Context } from '../context.ts';
import type { ShubModule } from '../module.ts';
import type { Notify, Services } from '../services.ts';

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

const sessionUrl = (session: Session): string => `/?session=${encodeURIComponent(session.id)}`;

export class NotifyService implements Notify {
  #ctx: Context;
  #services: Services;
  #vapid: Vapid | undefined;
  #desktopSeen = 0;
  #migrated = false;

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
            TTL: 3600,
            ...(vapid ? { vapidDetails: { subject, ...(JSON.parse(vapid) as Vapid) } } : {}),
          })
          .catch((err) => {
            // Gone, unknown or rejected: the push service dropped the subscription.
            if ([401, 403, 404, 410].includes(err?.statusCode)) {
              this.#db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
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
    // One notification for a crew's question, in the bot's name; the bot itself is told and says so in its chat.
    const crew = this.#crewOf(session);
    if (crew) this.#ctx.bus.emit({ type: 'session.asks', sessionId: session.id, bot: crew, text });
    if (this.#services.breaks?.locked()) return;
    const settings = this.#services.config.get().notifications;
    const folder = crew && readBot(botsDir(this.#services.config.get(), this.#ctx.paths.configDir), crew);
    const title = folder ? `${folder.name}: ${session.name}` : session.name;
    const bot = crew ?? session.bot;
    // The bot's chat has the card for a dialog only; handed-over commands are in the session itself.
    const url = crew && session.pendingPermission ? `/?bot=${crew}` : sessionUrl(session);
    if (settings.desktopNeedsYou) this.#desktop(title, text, bot);
    if (settings.pushNeedsYou && !this.#phoneQuiet())
      void this.push({ title, body: text, url, tag: `session-${session.id}`, bot });
  }

  yourTurn(session: Session): void {
    // Not your turn: an orchestrator (board, or a working crew) or a crew member whose turn goes to its
    // orchestrator, unless it wrote something for you.
    // A session that runs on its own (a bot's job) reports by itself.
    if (session.automated) return;
    const all = this.#services.sessions.list();
    // A bot's replaced session finishing its handoff is nothing for the user.
    if (session.bot && all.filter((s) => s.bot === session.bot).at(-1)?.id !== session.id) return;
    // A bot passing on its crew's question: the question was pushed already.
    if (session.bot && all.some((s) => s.startedBy === `session:${session.id}` && s.status === 'needs-you')) return;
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
    void this.push({ title, body: 'Claude finished.', url: sessionUrl(session), tag, bot: session.bot });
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
  router.add(ROUTES.pushTest, async (req) => {
    requireUser(req.caller);
    await notify.test(req.query.get('device') ?? req.caller.deviceId);
    return { ok: true };
  });
}

export function create(ctx: Context, services: Services): { module: ShubModule; service: NotifyService } {
  const notify = new NotifyService(ctx, services);
  return { module: { name: 'notify', routes: (router) => routes(notify, services, router) }, service: notify };
}
