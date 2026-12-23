import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDraft } from '../web/src/lib/draft.ts';
import { countWords, cutWords, readingMs, typeRate } from '../web/src/lib/typing.ts';

test('a bot reads for 1 to 4 s before it types, longer texts longer', () => {
  assert.equal(readingMs('', 0), 1000);
  assert.ok(readingMs('a'.repeat(100), 0) > readingMs('hi', 0));
  assert.equal(readingMs('a'.repeat(10_000), 1), 4000);
});

test('a reply is cut by words after parsing, so its Markdown stays whole', () => {
  const blocks = parseDraft('Hi **big bold** world\n\n- one\n- two\n\n```\nx = 1\n```');
  assert.equal(countWords(blocks), 9);
  assert.deepEqual(cutWords(blocks, 2), [{ kind: 'p', text: [{ text: 'Hi ' }, { text: 'big ', bold: true }] }]);
  assert.deepEqual(cutWords(blocks, 9), blocks);
  assert.ok(10_000 / typeRate(10_000) <= 3);
});
