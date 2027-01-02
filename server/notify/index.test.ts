import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { EventBus, type Context } from '../context.ts';
import type { Session } from '../../shared/api.ts';
import type { Services } from '../services.ts';
import webpush from 'web-push';
import { NotifyService, isPushEndpoint, notifySendArgs } from './index.ts';

test('VAPID keys are generated once into a 0600 file', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'shub-notify-'));
  const ctx = { paths: { stateDir }, bus: new EventBus() } as unknown as Context;
  const db = new DatabaseSync(':memory:');
  const services = {
    state: { db, migrate: (_: string, s: string[]) => s.forEach((x) => db.exec(x)) },
    config: { get: () => ({}) },
  } as unknown as Services;
  const first = new NotifyService(ctx, services).publicKey;
  assert.equal(statSync(join(stateDir, 'vapid.json')).mode & 0o777, 0o600);
  assert.equal(new NotifyService(ctx, services).publicKey, first);
  rmSync(stateDir, { recursive: true, force: true });
});

test('forgetDevice drops only that device’s push subscriptions', () => {
  const db = new DatabaseSync(':memory:');
  const services = {
    state: { db, migrate: (_: string, s: string[]) => s.forEach((x) => db.exec(x)) },
  } as unknown as Services;
  db.exec('CREATE TABLE devices (id TEXT PRIMARY KEY, push INTEGER NOT NULL DEFAULT 0)');
  db.exec("INSERT INTO devices (id) VALUES ('phone'), ('desktop')");
  const notify = new NotifyService({ paths: {}, bus: new EventBus() } as unknown as Context, services);
  const sub = (n: number) => ({ endpoint: `https://push.example/${n}`, keys: { p256dh: 'k', auth: 'a' } });
  notify.subscribe(sub(1), 'phone');
  notify.subscribe(sub(2), 'desktop');
  notify.forgetDevice('phone');
  const rows = db.prepare('SELECT device_id FROM push_subscriptions').all() as { device_id: string }[];
  assert.deepEqual(
    rows.map((r) => r.device_id),
    ['desktop'],
  );
  assert.equal((db.prepare("SELECT push FROM devices WHERE id = 'desktop'").get() as { push: number }).push, 1);
});

test('phone push is skipped while the desktop UI is active, unless the setting is off', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'shub-notify-'));
  const ctx = { paths: { stateDir }, bus: new EventBus() } as unknown as Context;
  const db = new DatabaseSync(':memory:');
  const notifications = {
    desktopNeedsYou: false,
    pushNeedsYou: true,
    pushYourTurn: true,
    noPushWhileDesktopFocused: true,
  };
  const services = {
    state: { db, migrate: (_: string, s: string[]) => s.forEach((x) => db.exec(x)) },
    config: { get: () => ({ notifications }) },
    sessions: { list: () => crew },
  } as unknown as Services;
  const crew: Partial<Session>[] = [];
  const notify = new NotifyService(ctx, services);
  const pushes: unknown[] = [];
  notify.push = async (p) => void pushes.push(p);
  const session = { id: 's', name: 'S' } as Session;

  // Waiting for its crew is not your turn, unless it left you something to do.
  crew.push({ startedBy: 'session:s', parentId: null, status: 'working' });
  notify.yourTurn(session);
  assert.equal(pushes.length, 0);
  notify.yourTurn({ ...session, todos: ['review'] });
  assert.equal(pushes.length, 1);
  crew.length = 0;
  pushes.length = 0;
  // Neither is an idle orchestrator (board) or a crew member, whose turn goes to its orchestrator.
  notify.yourTurn({ ...session, board: { stages: [], groups: [] } });
  crew.push({ id: 'b', kind: 'claude' });
  notify.yourTurn({ ...session, startedBy: 'session:b', parentId: null });
  assert.equal(pushes.length, 0);
  crew.length = 0;
  notify.yourTurn(session);
  assert.equal(pushes.length, 1);
  notify.desktopActive();
  notify.yourTurn(session);
  notify.needsYou(session, 'x');
  assert.equal(pushes.length, 1);
  notifications.noPushWhileDesktopFocused = false;
  notify.needsYou(session, 'x');
  assert.equal(pushes.length, 2);
  rmSync(stateDir, { recursive: true, force: true });
});

test("a crew's question is one push in the bot's name, to the bot's chat", () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'shub-notify-'));
  mkdirSync(join(stateDir, 'bots', 'ada'), { recursive: true });
  writeFileSync(join(stateDir, 'bots', 'ada', 'bot.json'), JSON.stringify({ name: 'Ada', project: 'demo' }));
  const bus = new EventBus();
  const db = new DatabaseSync(':memory:');
  const all = [
    { id: 'b', bot: 'ada', startedBy: 'user' },
    { id: 'c', name: 'Crew', startedBy: 'session:b', pendingPermission: { tool: 'Bash' } },
    { id: 'g', name: 'Grandchild', startedBy: 'session:c' },
  ] as unknown as Session[];
  const services = {
    state: { db, migrate: (_: string, s: string[]) => s.forEach((x) => db.exec(x)) },
    config: { get: () => ({ notifications: { pushNeedsYou: true, pushYourTurn: true }, projects: [] }) },
    sessions: { list: () => all, get: (id: string) => all.find((s) => s.id === id) },
  } as unknown as Services;
  const ctx = { paths: { stateDir, configDir: stateDir }, bus } as unknown as Context;
  const notify = new NotifyService(ctx, services);
  const pushes: { title: string; url: string; bot?: string }[] = [];
  notify.push = async (p) => void pushes.push(p);

  notify.needsYou(all[1], 'Merge?');
  notify.needsYou(all[2], 'Run: x');
  notify.needsYou(all[0], 'own');
  assert.deepEqual(
    pushes.map((p) => [p.title, p.url, p.bot]),
    [
      ['Ada: Crew', '/?bot=ada', 'ada'],
      ['Ada: Grandchild', '/?bot=ada', 'ada'],
      [undefined, '/?session=b', 'ada'],
    ],
  );
  rmSync(stateDir, { recursive: true, force: true });
});

test('a corrupt or unreadable vapid.json is never replaced by new keys', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'shub-notify-'));
  const ctx = { paths: { stateDir }, bus: new EventBus() } as unknown as Context;
  const services = { config: { get: () => ({}) } } as unknown as Services;
  writeFileSync(join(stateDir, 'vapid.json'), '{"publicKey"');
  assert.throws(() => new NotifyService(ctx, services).publicKey);
  assert.equal(readFileSync(join(stateDir, 'vapid.json'), 'utf8'), '{"publicKey"');
  rmSync(stateDir, { recursive: true, force: true });
});

test('401, 403, 404 and 410 push responses delete the subscription, other errors keep it', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'shub-notify-'));
  const ctx = { paths: { stateDir }, bus: new EventBus() } as unknown as Context;
  const db = new DatabaseSync(':memory:');
  const services = {
    state: { db, migrate: (_: string, s: string[]) => s.forEach((x) => db.exec(x)) },
    config: { get: () => ({}) },
  } as unknown as Services;
  db.exec('CREATE TABLE devices (id TEXT PRIMARY KEY, push INTEGER NOT NULL DEFAULT 0)');
  const notify = new NotifyService(ctx, services);
  const codes = [401, 403, 404, 410, 500];
  codes.forEach((c) =>
    notify.subscribe({ endpoint: `https://push.example/${c}`, keys: { p256dh: 'k', auth: 'a' } }, null),
  );
  const original = webpush.sendNotification;
  webpush.sendNotification = (async (sub: { endpoint: string }) => {
    throw { statusCode: Number(sub.endpoint.split('/').pop()) };
  }) as unknown as typeof webpush.sendNotification;
  const errors = console.error;
  console.error = () => {};
  try {
    await notify.push({ title: 't', body: 'b', url: '/', tag: 'x' });
  } finally {
    webpush.sendNotification = original;
    console.error = errors;
    rmSync(stateDir, { recursive: true, force: true });
  }
  const left = (db.prepare('SELECT endpoint FROM push_subscriptions').all() as { endpoint: string }[]).map(
    (r) => r.endpoint,
  );
  assert.deepEqual(left, ['https://push.example/500']);
});

test('notify-send gets title and body after `--`, so they cannot act as options', () => {
  const head = ['-a', 'shub', '-n', '/i.png', '-h'];
  assert.deepEqual(notifySendArgs('--help', '-u critical', '/i.png'), [
    ...head,
    'string:image-path:/i.png',
    '--',
    '--help',
    '-u critical',
  ]);
  assert.equal(notifySendArgs('t', 'b', '/i.png', '/bot/avatar.svg')[5], 'string:image-path:/bot/avatar.svg');
});

test('only the browsers’ push services are accepted as endpoints', () => {
  for (const ok of [
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/abc',
    'https://wns2-par02p.notify.windows.com/?token=x',
  ])
    assert.equal(isPushEndpoint(ok), true, ok);
  for (const bad of [
    'https://10.0.0.5:8443/x',
    'https://localhost/x',
    'http://fcm.googleapis.com/x',
    'https://fcm.googleapis.com.evil.example/x',
    'https://evilfcm.googleapis.com@10.0.0.5/x',
    'https://fcm.googleapis.com:8443/x',
    'https://notpush.apple.com.example/x',
    'not a url',
  ])
    assert.equal(isPushEndpoint(bad), false, bad);
});

test('a device cannot take over another device’s endpoint', () => {
  const db = new DatabaseSync(':memory:');
  const services = {
    state: { db, migrate: (_: string, s: string[]) => s.forEach((x) => db.exec(x)) },
  } as unknown as Services;
  db.exec('CREATE TABLE devices (id TEXT PRIMARY KEY, push INTEGER NOT NULL DEFAULT 0)');
  db.exec("INSERT INTO devices (id) VALUES ('a'), ('b')");
  const notify = new NotifyService({ paths: {}, bus: new EventBus() } as unknown as Context, services);
  const sub = { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'k', auth: 'a' } };
  assert.equal(notify.subscribe(sub, 'a'), true);
  assert.equal(notify.subscribe(sub, 'b'), false);
  assert.equal(notify.subscribe(sub, 'a'), true);
  assert.equal((db.prepare('SELECT device_id FROM push_subscriptions').get() as { device_id: string }).device_id, 'a');
});

test('every reply of a bot chat pushes its text, unless the chat is on a screen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shub-notify-'));
  const claude = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  const project = join(dir, 'projects', '-tmp-bot');
  mkdirSync(project, { recursive: true });
  const transcript = join(project, 'abc.jsonl');
  let line = 0;
  const say = (text: string) =>
    writeFileSync(
      transcript,
      `${JSON.stringify({
        type: 'assistant',
        uuid: `u${++line}`,
        timestamp: new Date(Date.now() + line).toISOString(),
        message: { content: [{ type: 'text', text }] },
      })}\n`,
      { flag: 'a' },
    );
  const notifications = { desktopNeedsYou: false, pushNeedsYou: true, pushYourTurn: true };
  const session = { id: 's', name: 'S', bot: 'b', cwd: '/tmp/bot', claudeSessionId: 'abc' } as Session;
  const services = {
    config: { get: () => ({ notifications, botsDir: dir }) },
    sessions: { list: () => [session] },
  } as unknown as Services;
  const notify = new NotifyService({ paths: { configDir: dir }, bus: new EventBus() } as unknown as Context, services);
  const pushes: { body: string; url: string }[] = [];
  notify.push = async (p) => void pushes.push(p);
  const read = async () => {
    notify.replies('s');
    await new Promise((r) => setImmediate(r));
  };
  say('**Done**, see [the PR](https://example.com/1).\n[react 🎉]');
  say('.');
  say('[react 🎉]');
  await read();
  await read();
  assert.deepEqual(
    pushes.map((p) => [p.body, p.url]),
    [['Done, see the PR.', '/?bot=b']],
  );
  notify.yourTurn(session);
  assert.equal(pushes.length, 1);
  // Desktop in use does not mute a bot; its open chat does.
  notify.desktopActive();
  notify.viewing('tab', ['s']);
  say('seen');
  await read();
  notify.needsYou(session, 'Question');
  assert.equal(pushes.length, 1);
  notify.viewing('tab', []);
  say('again');
  await read();
  notify.needsYou(session, 'Question');
  assert.equal(pushes.length, 3);
  notifications.pushYourTurn = false;
  say('off');
  await read();
  assert.equal(pushes.length, 3);
  if (claude === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = claude;
  rmSync(dir, { recursive: true, force: true });
});
