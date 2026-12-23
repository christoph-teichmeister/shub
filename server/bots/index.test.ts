import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ROUTES, type Session, type SessionStatus } from '../../shared/api.ts';
import { Router } from '../api/router.ts';
import { EventBus, type Context } from '../context.ts';
import type { Services } from '../services.ts';
import { readState, writeState } from './heartbeat.ts';
import { create, HANDOFF_PROMPT } from './index.ts';

const root = mkdtempSync(join(tmpdir(), 'shub-bots-'));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, 'bots', 'ada', 'memory'), { recursive: true });
writeFileSync(join(root, 'bots', 'ada', 'bot.json'), JSON.stringify({ name: 'Ada', project: 'demo' }));

const bus = new EventBus();
const sessions: Session[] = [];
const sent: string[] = [];
const services = {
  config: { get: () => ({ projects: [{ id: 'demo', name: 'demo', path: '/demo' }] }) },
  sessions: {
    list: () => sessions.filter((s) => s.status !== 'exited'),
    isRunning: () => true,
    submitText: (_id: string, text: string) => sent.push(text),
    start: async (_req: unknown, _by: string, _user: boolean, bot: string) => {
      const session = { id: `demo-${sessions.length + 1}`, bot, status: 'new' } as Session;
      sessions.push(session);
      return session;
    },
    close: (id: string) => (sessions.find((s) => s.id === id)!.status = 'exited'),
  },
} as unknown as Services;

const router = new Router();
let prompt = HANDOFF_PROMPT;
create({ bus, paths: { configDir: root, stateDir: join(root, 'state') } } as unknown as Context, services, () => prompt)
  .module.routes!(router);
const call = (route: string) => {
  const [method, path] = route.replace(':slug', 'ada').split(' ');
  const found = router.match(method, path)!;
  const req = { caller: { kind: 'user', id: 'user', rights: ['read'] }, params: found.params };
  return found.route.handler(req as never, undefined as never) as Promise<Session>;
};
const turn = (s: Session, status: SessionStatus) => {
  s.status = status;
  bus.emit({ type: 'session.status', sessionId: s.id, status });
};

test('wake starts once; fresh start replaces the session only after the handoff was written', async () => {
  const [first, again] = await Promise.all([call(ROUTES.botWake), call(ROUTES.botWake)]);
  assert.equal(first.id, again.id);
  assert.equal(sessions.length, 1);

  turn(first, 'working');
  await assert.rejects(async () => call(ROUTES.botFresh), /busy/);
  turn(first, 'your-turn');

  // Interrupted: no note, the session stays.
  await call(ROUTES.botFresh);
  turn(first, 'working');
  turn(first, 'your-turn');
  assert.equal(sessions.length, 1);
  assert.equal(first.status, 'your-turn');

  // The note was written but the turn interrupted: a later, other turn must not replace the session.
  await call(ROUTES.botFresh);
  turn(first, 'working');
  writeFileSync(join(root, 'bots', 'ada', 'memory', 'handoff.md'), 'where we stand');
  prompt = 'one more thing';
  turn(first, 'your-turn');
  assert.equal(sessions.length, 1);
  prompt = HANDOFF_PROMPT;

  sessions.push({ id: 'crew', status: 'working', startedBy: `session:${first.id}` } as Session);
  await assert.rejects(async () => call(ROUTES.botFresh), /close the sessions/);
  sessions.pop();

  await call(ROUTES.botFresh);
  turn(first, 'working');
  writeFileSync(join(root, 'bots', 'ada', 'memory', 'handoff.md'), 'where we stand');
  turn(first, 'your-turn');
  await new Promise((r) => setImmediate(r));
  assert.equal(sent.length, 3);
  assert.equal(sessions.length, 2);
  assert.equal(first.status, 'exited');
});

test('a report is read only by the one who saw it', async () => {
  const state = join(root, 'state');
  writeState(state, 'ada', { ...readState(state, 'ada'), report: { at: 'T2', text: 'news' } });
  const seen = (at: string) => {
    const found = router.match('POST', '/api/bots/ada/seen')!;
    const req = {
      caller: { kind: 'user', id: 'user', rights: [] },
      params: found.params,
      query: new URLSearchParams({ at }),
    };
    return found.route.handler(req as never, undefined as never);
  };
  await seen('T1');
  assert.equal(readState(state, 'ada').report?.at, 'T2');
  await seen('T2');
  assert.equal(readState(state, 'ada').report, undefined);
});

test('a finished turn is unread until the chat was opened', async () => {
  const state = join(root, 'state');
  const session = sessions.at(-1)!;
  const unread = () => readState(state, 'ada').unread;
  writeState(state, 'ada', { ...readState(state, 'ada'), unread: undefined });
  turn(session, 'your-turn');
  assert.equal(unread(), undefined);
  turn(session, 'working');
  turn(session, 'your-turn');
  const at = unread()!;
  assert.ok(at);
  const found = router.match('POST', '/api/bots/ada/seen')!;
  const seen = (unread: string) =>
    found.route.handler(
      {
        caller: { kind: 'user', id: 'user', rights: [] },
        params: found.params,
        query: new URLSearchParams({ unread }),
      } as never,
      undefined as never,
    );
  await seen('older');
  assert.equal(unread(), at);
  await seen(at);
  assert.equal(unread(), undefined);
});
