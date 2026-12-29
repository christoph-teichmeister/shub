import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DEFAULT_BOT_HOURS } from '../../shared/api.ts';
import {
  avatarUrl,
  tinted,
  botProject,
  botPrompt,
  botsDir,
  inHours,
  listBots,
  readBot,
  withBotAccess,
  writeNote,
} from './files.ts';

const dir = mkdtempSync(join(tmpdir(), 'shub-bots-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const put = (file: string, text: string) => {
  mkdirSync(join(dir, file, '..'), { recursive: true });
  writeFileSync(join(dir, file), text);
};
put('ada/bot.json', JSON.stringify({ name: 'Ada', project: 'demo', avatar: 'a.svg' }));
put('ada/a.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
put('ada/bot.md', 'Answer in German.');
put('ada/memory/facts.md', 'The user likes tea.');
put('broken/bot.json', '{');
put('noproject/bot.json', JSON.stringify({ name: 'x' }));

test('botsDir: configured (with ~) or under the config dir', () => {
  assert.equal(botsDir({}, '/cfg'), '/cfg/bots');
  assert.equal(botsDir({ botsDir: '/x/Bots' }, '/cfg'), '/x/Bots');
  assert.ok(!botsDir({ botsDir: '~/Bots' }, '/cfg').includes('~'));
});

test('only folders with a name and a project are bots', () => {
  assert.deepEqual(
    listBots(dir).map((b) => b.slug),
    ['ada'],
  );
  assert.equal(readBot(dir, '../ada'), null);
  assert.deepEqual(listBots(join(dir, 'missing')), []);
});

test('the avatar stays inside the bot folder', () => {
  const ada = readBot(dir, 'ada')!;
  assert.match(avatarUrl(ada)!, /^data:image\/svg\+xml;base64,/);
  put('secret.svg', '<svg/>');
  assert.equal(avatarUrl({ ...ada, avatar: '../secret.svg' }), undefined);
  assert.equal(avatarUrl({ ...ada, avatar: 'bot.md' }), undefined);
});

test('the project is found by id, name or folder name', () => {
  const ada = readBot(dir, 'ada')!;
  const p = (id: string, name: string, path: string) => ({ id, name, path });
  assert.equal(botProject(ada, [p('a', 'a', '/x/a'), p('demo', 'D', '/x/d')])?.id, 'demo');
  assert.equal(botProject(ada, [p('b', 'demo', '/x/b')])?.id, 'b');
  assert.equal(botProject(ada, [p('c', 'C', '/x/demo')])?.id, 'c');
  assert.equal(botProject(ada, []), undefined);
});

test('heartbeat: only complete checks, bad settings are dropped', () => {
  put(
    'hb/bot.json',
    JSON.stringify({
      name: 'H',
      project: 'demo',
      heartbeat: {
        checks: [{ name: 'a', command: 'old' }, { name: 'x' }, { name: 'a', command: 'b' }],
        wakesPerDay: 3,
      },
    }),
  );
  assert.deepEqual(readBot(dir, 'hb')!.heartbeat, { checks: [{ name: 'a', command: 'b' }], wakesPerDay: 3 });
  assert.equal(readBot(dir, 'ada')!.heartbeat, undefined);
  rmSync(join(dir, 'hb'), { recursive: true });
});

test('working hours: from bot.json, else Monday to Friday 07-17', () => {
  const hours = (value: unknown) => {
    put('h/bot.json', JSON.stringify({ name: 'H', project: 'demo', hours: value }));
    return readBot(dir, 'h')!.hours;
  };
  const night = { days: ['sat'], from: '00:00', to: '23:59' };
  assert.deepEqual(hours(night), night);
  for (const bad of [undefined, { ...night, days: [] }, { ...night, from: '7:00' }, { ...night, to: '00:00' }])
    assert.deepEqual(hours(bad), DEFAULT_BOT_HOURS);
  rmSync(join(dir, 'h'), { recursive: true });
  // 2026-10-09 is a Friday.
  const at = (day: number, h: number, m = 0) => inHours(undefined, new Date(2026, 9, day, h, m));
  assert.deepEqual([at(9, 6, 59), at(9, 7), at(9, 16, 59), at(9, 17), at(10, 12)], [false, true, true, false, false]);
});

test('the prompt carries role, memory and delegation; memory is writable without asking', () => {
  put('ada/run.sh', 'echo');
  put('ada/desk.md', '# Ada');
  const ada = readBot(dir, 'ada')!;
  const prompt = botPrompt(ada, 'demo');
  assert.match(prompt, /Answer in German\./);
  assert.match(prompt, /memory\/facts\.md\n\nThe user likes tea\./);
  assert.match(prompt, /shub session start demo /);
  assert.match(prompt, /# How you chat[\s\S]*replaces every style/);
  assert.match(prompt, /# What the user does not see[\s\S]*lone "\."/);
  const settings = withBotAccess({ permissions: { deny: ['Read(//secret)'] } }, ada);
  assert.deepEqual(settings.permissions.deny, [
    'Read(//secret)',
    `Edit(/${dir}/ada/bot.json)`,
    `Edit(/${dir}/ada/bot.md)`,
    `Edit(/${dir}/ada/jobs.json)`,
    `Edit(/${dir}/ada/jobs/**)`,
    `Edit(/${dir}/ada/checks/**)`,
    `Edit(/${dir}/ada/a.svg)`,
    `Edit(/${dir}/ada/run.sh)`,
  ]);
  assert.deepEqual(
    settings.permissions.allow,
    ['desk.md', 'journal/**/*.md', 'work/**/*.md', 'memory/**'].map((f) => `Edit(/${dir}/ada/${f})`),
  );
  assert.deepEqual(settings.permissions.additionalDirectories, [`${dir}/ada`]);
});

test('a note reaches the bot with its next message, once', () => {
  const ada = readBot(dir, 'ada')!;
  const file = join(dir, "no'te", 'note.md');
  const settings = withBotAccess({ permissions: { deny: [] }, hooks: {} }, ada, undefined, file);
  const [{ hooks }] = (settings.hooks as any).UserPromptSubmit;
  const read = () => execFileSync('sh', ['-c', hooks[0].command]).toString();
  assert.equal(read(), '');
  writeNote(file, 'handoff is there');
  assert.equal(read(), 'handoff is there\n');
  assert.equal(read(), '');
});

test('a bot colour recolours the avatar background only', () => {
  const figure = '<linearGradient id="sk"><stop offset="0" stop-color="#d29a72"/></linearGradient>';
  const bg = (a: string, b: string) =>
    `<radialGradient id="bg" r="90%"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></radialGradient>`;
  assert.equal(tinted(bg('#111111', '#222222') + figure, '#808080'), bg('#a0a0a0', '#464646') + figure);
  assert.equal(tinted(figure, '#808080'), figure);
});
