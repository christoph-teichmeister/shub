import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Session } from '../shared/api.ts';
import { blocksYou } from '../web/src/lib/status.ts';

const s = (o: Partial<Session>) => ({ status: 'needs-you', kind: 'claude', ...o }) as Session;

test('global Claude blocks only on a real question or commands, not its idle reminder', () => {
  assert.equal(blocksYou(s({ kind: 'global' })), false);
  assert.equal(blocksYou(s({ kind: 'global', pendingPermission: { tool: 'Bash', summary: 'ls' } })), true);
  assert.equal(blocksYou(s({})), true);
  assert.equal(blocksYou(s({ status: 'working' })), false);
});
