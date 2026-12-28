import assert from 'node:assert/strict';
import test from 'node:test';
import { claim, newsIn, saveSoundSettings, soundSettings } from '../web/src/lib/sound.ts';

const memory = new Map<string, string>();
globalThis.localStorage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
} as Storage;

test('only a new unread after the first look is news', () => {
  const heard = new Map<string, string>();
  const bots = (ada?: string, bo?: string) => [
    { slug: 'ada', unread: ada },
    { slug: 'bo', unread: bo },
  ];
  assert.deepEqual(newsIn(heard, bots('1')), [], 'first load is history');
  assert.deepEqual(newsIn(heard, bots('1')), []);
  assert.deepEqual(newsIn(heard, bots('1', '2')), [{ slug: 'bo', at: '2' }], 'a finished reply');
  assert.deepEqual(newsIn(heard, bots()), [], 'read');
  assert.deepEqual(newsIn(heard, bots('1')), [], 'a stale list does not ring again');
  assert.deepEqual(newsIn(heard, bots('3')), [{ slug: 'ada', at: '3' }]);
  assert.deepEqual(newsIn(heard, [{ slug: 'new', unread: '4' }]), [], 'a bot seen first is history');
  heard.clear();
  assert.deepEqual(newsIn(heard, bots('5', '6')), [], 'after a reconnect');
});

test('one window rings', () => {
  const news = [{ slug: 'ada', at: '1' }];
  assert.equal(claim(news), true);
  assert.equal(claim(news), false);
  assert.equal(claim([...news, { slug: 'bo', at: '1' }]), true);
});

test('settings default to on and quiet', () => {
  assert.deepEqual(soundSettings(), { on: true, sound: 'pop', volume: 0.25 });
  saveSoundSettings({ on: false, sound: 'knock', volume: 0.5 });
  assert.deepEqual(soundSettings(), { on: false, sound: 'knock', volume: 0.5 });
});
