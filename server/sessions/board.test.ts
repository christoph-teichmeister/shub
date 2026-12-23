import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseBoard } from './board.ts';

test('parseBoard keeps known fields only', () => {
  const board = parseBoard({
    stages: ['Refine', 'Live'],
    groups: [{ title: 'M0', items: [{ title: '#1 x', url: 'https://x.test/1', stage: 2, status: 'live', evil: 1 }] }],
  });
  assert.deepEqual(board.groups[0]!.items[0], { title: '#1 x', url: 'https://x.test/1', stage: 2, status: 'live' });
});

test('parseBoard refuses script links, stages out of range and junk', () => {
  const one = (item: object) => () => parseBoard({ stages: ['a'], groups: [{ title: 'g', items: [item] }] });
  assert.throws(one({ title: 't', url: 'javascript:alert(1)' }), /http/);
  assert.throws(one({ title: 't', stage: 2 }), /stage/);
  assert.throws(one({ title: 't', state: 'blocked' }), /state/);
  assert.throws(one({}), /title/);
  assert.throws(() => parseBoard(null), /groups/);
});
