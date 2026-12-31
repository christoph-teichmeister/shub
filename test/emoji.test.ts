import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emojify, shortcodeAt } from '../web/src/lib/emoji.ts';

test('shortcodes become emoji with - or _, never in code or URLs', () => {
  assert.equal(emojify(':cry: :slight-smile: :slight_smile: :+1: :-1:'), '😢 🙂 🙂 👍 👎');
  assert.equal(emojify(':cry::cry: (:fire:)'), '😢😢 (🔥)');
  for (const same of [
    '12:30:45',
    'a:x:',
    'std::v::x',
    ':)',
    ':nope:',
    '`:cry:`',
    '```\n:cry:\n```',
    '```\n:cry:',
    'https://x.test/?q=:cry:',
  ])
    assert.equal(emojify(same), same);
});

test('the shortcode being typed: offered from two letters, replaced when closed', () => {
  assert.deepEqual(shortcodeAt('hi :cr')?.matches[0], ['cry', '😢']);
  assert.equal(shortcodeAt('hi :slight-sm')?.from, 3);
  assert.equal(shortcodeAt('hi :cry:')?.emoji, '😢');
  for (const none of [':c', 'at 12:30', 'https://', ':)', ':-D', 'key:va', '`:cry', '```\n:cry', 'a `b` `:cr'])
    assert.equal(shortcodeAt(none), null, none);
  assert.ok(shortcodeAt('a `b` :cr'));
});
