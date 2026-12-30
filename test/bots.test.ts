import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Session } from '../shared/api.ts';
import { avatarSrc, botAsking, botId, botLook, botRows, botsBadge, botState } from '../web/src/lib/bots.ts';
import { NAPS } from '../web/src/lib/nap.ts';

const session = (over: Partial<Session>) =>
  ({ bot: 'ada', status: 'your-turn', startedBy: 'user', parentId: null, ...over }) as Session;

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

test('a busy crew makes the bot work; needs-you comes first', () => {
  const bot = { slug: 'ada' };
  const own = (id: string, over: Partial<Session> = {}) => session({ id, kind: 'claude', ...over });
  const crew = (over: Partial<Session> = {}) =>
    session({ id: 'c', kind: 'claude', bot: undefined, parentId: null, startedBy: 'session:b1', ...over });
  const busy = crew({ status: 'working' });
  assert.equal(botState(bot, [own('b1'), busy]), 'working');
  assert.equal(botState(bot, [own('b1', { status: 'waiting' }), busy]), 'working');
  assert.equal(botState(bot, [own('b1', { status: 'paused' }), busy]), 'asleep');
  assert.equal(botState({ ...bot, report: { at: '', text: 'news' } }, [own('b1', { status: 'paused' })]), 'asleep');
  assert.equal(botState(bot, [own('b1', { status: 'exited' }), own('b2'), busy]), 'working'); // an earlier chat's crew
  assert.equal(botState(bot, [own('b1', { status: 'needs-you' }), busy]), 'needs-you');
  assert.equal(botState({ ...bot, report: { at: '', text: 'news' } }, [own('b1'), busy]), 'needs-you');
  for (const status of ['your-turn', 'waiting', 'paused', 'exited'] as const)
    assert.equal(botState(bot, [own('b1'), crew({ status })]), 'awake');
});

test('a crew waiting on the user marks its bot until answered', () => {
  const bot = { slug: 'ada', sessionIds: ['old'] };
  const crew = (status: Session['status'], startedBy = 'session:b1') =>
    session({ id: 'c', bot: undefined, parentId: null, startedBy, status });
  const own = session({ id: 'b1', kind: 'claude', status: 'your-turn' });
  assert.equal(botState(bot, [own, crew('needs-you')]), 'needs-you');
  assert.equal(botState(bot, [{ ...own, status: 'paused' }, crew('needs-you')]), 'needs-you');
  assert.equal(botState(bot, [crew('needs-you', 'session:old')]), 'needs-you'); // started by a removed chat
  assert.equal(botState(bot, [own, crew('working')]), 'working');
  assert.equal(botState(bot, [own, crew('your-turn')]), 'awake');
});

test('the Bots entry counts open decisions; a new id comes from the name', () => {
  const bots = [{ slug: 'ada', name: 'Ada', projectId: null, decisions: 2 }];
  assert.deepEqual(botsBadge([...bots, ...bots], []), { decisions: 4, unread: false });
  assert.equal(botsBadge([{ ...bots[0], unread: 'x' }], []).unread, true);
  assert.equal(botsBadge([{ ...bots[0], marked: 'x' }], []).unread, true);
  assert.equal(botId(' Zoë & the 2nd Bot! '), 'zoe-the-2nd-bot');
  assert.equal(botId('!!'), '');
});

test('only an SVG avatar gets the working fragment', () => {
  assert.equal(avatarSrc('data:image/svg+xml;base64,AA', 'working'), 'data:image/svg+xml;base64,AA#working');
  assert.equal(avatarSrc('data:image/svg+xml;base64,AA', ''), 'data:image/svg+xml;base64,AA');
  assert.equal(avatarSrc('data:image/png;base64,AA', 'working'), 'data:image/png;base64,AA');
  assert.equal(avatarSrc('data:image/png;base64,AA', 'night'), 'data:image/png;base64,AA');
});

test('a sleeping bot keeps one look per sleep, drawn into its picture', () => {
  const bot = { slug: 'ada' };
  const asleep = (statusSince: string) => [session({ status: 'paused', statusSince })];
  assert.equal(botLook(bot, asleep('2026-01-01T18:00:00Z')), botLook(bot, asleep('2026-01-01T18:00:00Z')));
  const looks = new Set(Array.from({ length: 30 }, (_, day) => botLook(bot, asleep(`2026-01-${day}`))));
  assert.deepEqual([...looks].sort(), [...NAPS].sort());
  assert.equal(botLook(bot, [session({})]), '');

  // Umlauts stay whole; a portrait's open eyes give way to its closed ones, other art squeezes them shut.
  for (const [eyes, css] of [
    ['<g class="lids"/><g class="shut"/>', /\.lids\{display:none\}\.shut\{display:inline\}<\/style><\/svg>$/],
    ['<g class="lids"/>', /\.lids\{animation:none;transform:scaleY\(\.08\)\}<\/style><\/svg>$/],
  ] as const)
    for (const nap of NAPS) {
      const art = Buffer.from(`<svg><title>Müde</title>${eyes}</svg>`).toString('base64');
      const src = avatarSrc(`data:image/svg+xml;base64,${art}`, nap);
      const svg = Buffer.from(src.split(',')[1]!, 'base64').toString('utf8');
      assert.match(svg, /<title>Müde<\/title>/);
      assert.match(svg, css);
    }
});

test('a bot shows what its own session and its crew wait on, nobody else', () => {
  const s = (id: string, over: object = {}) =>
    ({
      id,
      bot: null,
      parentId: null,
      startedBy: 'user',
      status: 'needs-you',
      pendingPermission: {},
      ...over,
    }) as never;
  const all = [
    s('pane', { startedBy: 'session:crew' }),
    s('own', { bot: 'ada' }),
    s('crew', { startedBy: 'session:old' }),
    s('quiet', { startedBy: 'session:own', pendingPermission: null }),
    s('other', { bot: 'bob', startedBy: 'session:own' }),
    s('mine'),
  ];
  assert.deepEqual(
    botAsking('ada', ['old'], all).map((x) => x.id),
    ['pane', 'own', 'crew', 'quiet'],
  );
});

test('botRows: the latest chat first, bots never talked to last', () => {
  const bot = (slug: string, at?: string) => ({
    slug,
    name: slug,
    projectId: null,
    decisions: 0,
    last: at ? { at, text: 'hi', own: false } : undefined,
  });
  const bots = [bot('never'), bot('old', '2026-10-01T10:00:00Z'), bot('new', '2026-10-09T10:00:00Z')];
  assert.deepEqual(
    botRows(bots, [], []).map((r) => r.bot.slug),
    ['new', 'old', 'never'],
  );
});
