import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isQuoted, quoteOf, splitQuotes, unquoted, withQuotes } from '../web/src/lib/reply.ts';
import { takeReactions } from '../shared/chat.ts';

test('a quote goes into the prompt and comes back out of the transcript', () => {
  const original = '## Plan\n\nUse the **new** `route`.\nThen test.';
  const quote = quoteOf(original);
  assert.equal(quote, 'Plan Use the new route. Then test.');
  const one = { quote, text: 'why?\n\nreally' };
  assert.deepEqual(splitQuotes(withQuotes([one])), [one]);
  assert.deepEqual(splitQuotes(`[Image #1] ${withQuotes([{ quote, text: 'look' }])}`), [
    { quote, text: '[Image #1] look' },
  ]);
  const several = [{ text: 'first' }, { quote: 'a', text: '' }, { quote: 'b', text: 'yes' }];
  assert.deepEqual(splitQuotes(withQuotes(several)), several);
  assert.equal(unquoted(withQuotes(several)), 'first\n\nyes');
  assert.deepEqual(splitQuotes('> x\n> y\nz'), [{ quote: 'x\ny', text: 'z' }]);
  assert.deepEqual(splitQuotes('```\n> npm test\n```'), [{ text: '```\n> npm test\n```' }]);
  assert.ok(isQuoted(original, quote));
});

test('a long message is cut and still found, a picture without text is quoted as such', () => {
  const long = 'word '.repeat(100);
  assert.equal(quoteOf(long).length, 200);
  assert.ok(isQuoted(long, quoteOf(long)));
  assert.equal(quoteOf('[Image #1]'), 'Picture');
  assert.ok(isQuoted('', 'Picture'));
});

test("a bot's several replies stay in place as quotes, a single one is looked up", () => {
  assert.equal(takeReactions('[reply to "a"]\nyes\n[reply to "b"]\nno').text, '> a\n\nyes\n\n> b\n\nno');
  assert.deepEqual(takeReactions('[reply to "a"]\nyes'), { text: 'yes', reactions: [], quote: 'a' });
});
