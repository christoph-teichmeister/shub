import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSent } from '../web/src/lib/sent.ts';

test('a sent message is found in its transcript copy', () => {
  assert.ok(isSent('hello  there', 'hello\nthere'));
  assert.ok(isSent('[Image #1] look', 'look'));
  assert.ok(isSent('anything', ''));
  assert.ok(isSent('1yes', 'yes')); // stray digit left in the input box
  assert.ok(isSent('old drafta much longer message', 'a much longer message'));
  assert.ok(!isSent('naja', 'ja'));
  assert.ok(!isSent('21ja', 'ja'));
  assert.ok(!isSent('yes please', 'yes'));
});
