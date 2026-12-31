import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toggleMark } from '../web/src/lib/marks.ts';

/** `[` and `]` are the selection; a lone `|` is the caret. */
function press(text: string, mark: string) {
  const start = text.search(/[[|]/);
  const end = text.includes('|') ? start : text.indexOf(']') - 1;
  const value = text.replace(/[[\]|]/g, '');
  const e = toggleMark(value, start, end, mark);
  const next = value.slice(0, e.from) + e.text + value.slice(e.to);
  if (e.start === e.end) return next.slice(0, e.start) + '|' + next.slice(e.start);
  return `${next.slice(0, e.start)}[${next.slice(e.start, e.end)}]${next.slice(e.end)}`;
}

test('a mark wraps the selection or the caret, and pressing again takes it away', () => {
  assert.equal(press('a [big] dog', '**'), 'a **[big]** dog');
  assert.equal(press('a **[big]** dog', '**'), 'a [big] dog');
  assert.equal(press('a [~~big~~] dog', '~~'), 'a [big] dog');
  assert.equal(press('a [big ]dog', '_'), 'a _[big]_ dog');
  assert.equal(press('a |', '**'), 'a **|**');
  assert.equal(press('a **|**', '**'), 'a |');
  assert.equal(press('**[big]**', '_'), '**_[big]_**');
});
