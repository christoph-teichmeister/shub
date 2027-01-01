import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Caller } from '../api/router.ts';
import type { Services } from '../services.ts';
import { startRoute } from './index.ts';
import type { SessionsService } from './service.ts';

test('a start asks for its permission once: each ask counts against the budget and the hourly limit', async () => {
  let decided = 0;
  const sessions = { requireRoom: () => {}, start: async () => ({}) } as unknown as SessionsService;
  const services = {
    config: { project: () => undefined },
    permissions: { decide: () => (decided++, { outcome: 'allow' }) },
  } as unknown as Services;
  const caller = { id: 'session:x', kind: 'session' } as Caller;
  await startRoute(sessions, services, caller, { kind: 'claude', projectId: 'p1' }, {} as never);
  assert.equal(decided, 1);
});
