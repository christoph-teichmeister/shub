import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Session } from '../shared/api.ts';
import { avatarSrc, botId, botsBadge, botState, contextLarge } from '../web/src/lib/bots.ts';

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

test('the Bots entry counts open decisions; a new id comes from the name', () => {
  const bots = [{ slug: 'ada', name: 'Ada', projectId: null, decisions: 2 }];
  assert.deepEqual(botsBadge([...bots, ...bots], []), { decisions: 4, unread: false });
  assert.equal(botsBadge([{ ...bots[0], unread: 'x' }], []).unread, true);
  assert.equal(botId(' Zoë & the 2nd Bot! '), 'zoe-the-2nd-bot');
  assert.equal(botId('!!'), '');
});

test('only an SVG avatar gets the working fragment', () => {
  assert.equal(avatarSrc('data:image/svg+xml;base64,AA', true), 'data:image/svg+xml;base64,AA#working');
  assert.equal(avatarSrc('data:image/svg+xml;base64,AA', false), 'data:image/svg+xml;base64,AA');
  assert.equal(avatarSrc('data:image/png;base64,AA', true), 'data:image/png;base64,AA');
});
