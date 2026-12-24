import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { shownStatus } from '../../shared/api.ts';
import { isBoss } from './report.ts';

test('a message counts as a report only when it goes to the session that started the sender', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shub-peers-'));
  const peer = { tmux: 'shub-p-1:@1.%1', name: 'Boss chat', messagingSocketPath: '/run/x/1.sock', sessionId: 'c1' };
  writeFileSync(join(dir, '1.json'), JSON.stringify(peer));
  writeFileSync(join(dir, '2.json'), JSON.stringify({ tmux: 'shub-p-12:@2.%2', name: 'Sibling' }));
  writeFileSync(join(dir, '3.json'), 'half written');

  for (const to of ['tmux shub-p-1:', 'shub-p-1', 'Boss chat', 'Boss chat [3fa9c1]', 'uds:/run/x/1.sock', 'c1']) {
    assert.equal(isBoss(to, 'p-1', dir), true, to);
  }
  for (const to of ['tmux shub-p-12:', 'Sibling', 'main', undefined]) {
    assert.equal(isBoss(to, 'p-1', dir), false, String(to));
  }
  assert.equal(isBoss('Boss chat', 'p-1', join(dir, 'gone')), false);
});

test('only a finished turn of a reported session is shown as done', () => {
  assert.equal(shownStatus({ status: 'your-turn', reported: true }), 'done');
  assert.equal(shownStatus({ status: 'your-turn', reported: true, todos: ['look'] }), 'your-turn');
  assert.equal(shownStatus({ status: 'needs-you', reported: true }), 'needs-you');
  assert.equal(shownStatus({ status: 'waiting', reported: true }), 'waiting');
});
