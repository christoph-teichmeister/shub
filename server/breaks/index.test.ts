import assert from 'node:assert/strict';
import { test } from 'node:test';
import { carriesLoad, isNear, orchestration, reasons } from './index.ts';

const s = { enabled: true, sessions: 5, decisionsPerHour: 10, streakMinutes: 45 };

test('one reached limit is enough, each says why', () => {
  assert.deepEqual(reasons({ sessions: 4, decisions: 9, minutes: 44 }, s), []);
  assert.deepEqual(reasons({ sessions: 5, decisions: 0, minutes: 0 }, s), ['5 sessions running at once']);
  assert.equal(reasons({ sessions: 6, decisions: 12, minutes: 50 }, s).length, 3);
});

test('warning starts at 80 % of any limit', () => {
  assert.equal(isNear({ sessions: 3, decisions: 7, minutes: 35 }, s), false);
  assert.equal(isNear({ sessions: 4, decisions: 0, minutes: 0 }, s), true);
  assert.equal(isNear({ sessions: 0, decisions: 8, minutes: 0 }, s), true);
  assert.equal(isNear({ sessions: 0, decisions: 0, minutes: 36 }, s), true);
});

test('sessions shub started itself and automated ones do not count as load', () => {
  assert.equal(carriesLoad({ kind: 'claude', status: 'working', startedBy: 'chris' }), true);
  assert.equal(carriesLoad({ kind: 'claude', status: 'working', startedBy: 'system' }), false);
  assert.equal(carriesLoad({ kind: 'shell', status: 'working', startedBy: 'chris' }), false);
  assert.equal(carriesLoad({ kind: 'claude', status: 'working', startedBy: 'plugin:x', automated: true }), false);
});

test('orchestrators and their crew are no load', () => {
  const skip = orchestration([
    { id: 'boss', startedBy: 'chris' },
    { id: 'worker', startedBy: 'session:boss' },
    { id: 'idle-boss', startedBy: 'chris', board: {} },
    { id: 'mine', startedBy: 'chris', board: null },
  ]);
  assert.deepEqual([...skip].sort(), ['boss', 'idle-boss', 'worker']);
});
