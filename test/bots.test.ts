import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Session } from '../shared/api.ts';
import { botState, contextLarge } from '../web/src/lib/bots.ts';

const session = (over: Partial<Session>) => ({ bot: 'ada', status: 'your-turn', ...over }) as Session;

test('botState follows the newest session of the bot', () => {
  const bot = { slug: 'ada' };
  assert.equal(botState(bot, []), 'asleep');
  assert.equal(botState({ ...bot, report: { at: '', text: 'news' } }, []), 'needs-you');
  assert.equal(botState(bot, [session({ status: 'paused' })]), 'asleep');
  assert.equal(botState(bot, [session({})]), 'awake');
  assert.equal(botState(bot, [session({ status: 'working' })]), 'working');
  assert.equal(botState(bot, [session({ status: 'needs-you' })]), 'needs-you');
  assert.equal(botState(bot, [session({ status: 'paused' }), session({ status: 'working' })]), 'working');
  assert.equal(botState(bot, [session({ bot: 'bob', status: 'working' })]), 'asleep');
});

test('contextLarge', () => {
  assert.equal(contextLarge(null), false);
  assert.equal(contextLarge({ tokens: 100_000, window: 200_000 }), false);
  assert.equal(contextLarge({ tokens: 145_000, window: 200_000 }), true);
  assert.equal(contextLarge({ tokens: 150_000, window: 1_000_000 }), true);
});
