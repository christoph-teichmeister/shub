import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readingMs } from '../web/src/lib/typing.ts';

test('a bot reads for 1 to 4 s before it types, longer texts longer', () => {
  assert.equal(readingMs('', 0), 1000);
  assert.ok(readingMs('a'.repeat(100), 0) > readingMs('hi', 0));
  assert.equal(readingMs('a'.repeat(10_000), 1), 4000);
});
