import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isQuoted, quoteOf, splitQuote, withQuote } from '../web/src/lib/reply.ts';

test('a quote goes into the prompt and comes back out of the transcript', () => {
  const original = '## Plan\n\nUse the **new** `route`.\nThen test.';
  const quote = quoteOf(original);
  assert.equal(quote, 'Plan Use the new route. Then test.');
  assert.deepEqual(splitQuote(withQuote(quote, 'why?\n\nreally')), { quote, text: 'why?\n\nreally' });
  assert.deepEqual(splitQuote(`[Image #1] ${withQuote(quote, 'look')}`), { quote, text: '[Image #1] look' });
  assert.deepEqual(splitQuote('> just a quote'), { text: '> just a quote' });
  assert.ok(isQuoted(original, quote));
});

test('a long message is cut and still found, a picture without text is quoted as such', () => {
  const long = 'word '.repeat(100);
  assert.equal(quoteOf(long).length, 200);
  assert.ok(isQuoted(long, quoteOf(long)));
  assert.equal(quoteOf('[Image #1]'), 'Picture');
  assert.ok(isQuoted('', 'Picture'));
});
