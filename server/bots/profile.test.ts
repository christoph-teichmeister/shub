import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { AVATAR_MAX, avatarUrl, readBot, tinted } from './files.ts';
import { portraitFor } from './portrait.ts';
import { reportsDir } from './heartbeat.ts';
import { botProfile, deleteFile, saveAvatar, saveFile, saveSettings } from './profile.ts';

const root = mkdtempSync(join(tmpdir(), 'shub-profile-'));
after(() => rmSync(root, { recursive: true, force: true }));
const dir = join(root, 'ada');
const state = join(root, 'state');
mkdirSync(join(dir, 'memory', 'sub'), { recursive: true });
mkdirSync(join(root, 'outside'));
writeFileSync(join(root, 'outside', 'secret.md'), 'secret');
writeFileSync(join(dir, 'bot.json'), JSON.stringify({ name: 'Ada', project: 'demo', extra: 1 }));
writeFileSync(join(dir, 'memory', 'a.md'), 'a');
writeFileSync(join(dir, 'memory', 'sub', 'b.md'), 'b');
symlinkSync(join(root, 'outside', 'secret.md'), join(dir, 'memory', 'link.md'));
symlinkSync(join(root, 'outside'), join(dir, 'memory', 'out'));
const bot = () => readBot(root, 'ada')!;
const profile = () => botProfile(bot(), state);
const file = (path: string) => profile().memory.find((f) => f.path === path)!;

test('the profile lists the folder, symlinks left out, and the reports newest first', () => {
  mkdirSync(reportsDir(state, 'ada'), { recursive: true });
  writeFileSync(join(reportsDir(state, 'ada'), '2026-01-01T10-00-00.000Z.md'), 'old');
  writeFileSync(join(reportsDir(state, 'ada'), '2026-01-02T10-00-00.000Z.md'), 'new');
  const p = profile();
  assert.deepEqual(
    p.memory.map((f) => f.path),
    ['memory/a.md', 'memory/sub/b.md'],
  );
  assert.equal(p.role.version, null);
  assert.deepEqual(p.reports[0], { at: '2026-01-02T10:00:00.000Z', text: 'new' });
});

test('writes stay inside the bot folder', () => {
  for (const path of [
    '../outside/secret.md',
    'memory/../../outside/secret.md',
    'memory/link.md',
    'memory/out/secret.md',
    'memory/out/new.md',
    'memory/.hidden.md',
    'memory/run.sh',
    'bot.json',
    'checks/x.md',
    '/etc/passwd',
  ]) {
    assert.throws(() => saveFile(bot(), path, 'x', null), { status: 400 }, path);
    assert.throws(() => deleteFile(bot(), path, null), path);
  }
  assert.equal(readFileSync(join(root, 'outside', 'secret.md'), 'utf8'), 'secret');
});

test('a broken memory folder is refused, not a crash', () => {
  const odd = join(root, 'odd');
  mkdirSync(odd);
  writeFileSync(join(odd, 'bot.json'), JSON.stringify({ name: 'Odd', project: 'demo' }));
  const save = () => saveFile(readBot(root, 'odd')!, 'memory/a.md', 'x', null);
  symlinkSync(join(root, 'nowhere'), join(odd, 'memory'));
  assert.throws(save, { status: 400 });
  rmSync(join(odd, 'memory'));
  writeFileSync(join(odd, 'memory'), 'a file');
  assert.throws(save, { status: 400 });
});

test('a file changed meanwhile is not overwritten or deleted', () => {
  const { version } = file('memory/a.md');
  writeFileSync(join(dir, 'memory', 'a.md'), 'the bot wrote this');
  assert.throws(() => saveFile(bot(), 'memory/a.md', 'mine', version), { status: 409 });
  assert.throws(() => deleteFile(bot(), 'memory/a.md', version), { status: 409 });
  saveFile(bot(), 'memory/a.md', 'mine', file('memory/a.md').version);
  assert.equal(file('memory/a.md').text, 'mine');
  assert.throws(() => saveFile(bot(), 'memory/a.md', 'again', null), { status: 409 });
  saveFile(bot(), 'memory/new.md', 'n', null);
  deleteFile(bot(), 'memory/new.md', file('memory/new.md').version);
  assert.equal(file('memory/new.md'), undefined);
  saveFile(bot(), 'bot.md', 'role', null);
  assert.equal(profile().role.text, 'role');
});

test('bot.json is validated and keeps unknown keys', () => {
  const save = (body: object) => saveSettings(bot(), { base: profile().version, ...body });
  assert.throws(() => save({ name: ' ' }), { status: 400 });
  assert.throws(() => save({ checks: [{ name: 'x' }] }), { status: 400 });
  const twice = { name: 'x', command: 'true' };
  assert.throws(() => save({ checks: [twice, twice] }), { status: 400 });
  assert.throws(() => saveSettings(bot(), { base: 'old', name: 'Bea' }), { status: 409 });
  save({ name: 'Bea', checks: [twice] });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'bot.json'), 'utf8')), {
    name: 'Bea',
    project: 'demo',
    extra: 1,
    heartbeat: { checks: [twice] },
  });
});

test('a colour is #rrggbb, and "" goes back to the avatar', () => {
  const save = (color: unknown) => saveSettings(bot(), { base: profile().version, color });
  assert.throws(() => save('red'), { status: 400 });
  assert.throws(() => save(1), { status: 400 });
  save('#2563eb');
  assert.equal(profile().color, '#2563eb');
  assert.equal(bot().color, '#2563eb');
  save('');
  assert.equal(profile().color, '');
  assert.equal('color' in JSON.parse(readFileSync(join(dir, 'bot.json'), 'utf8')), false);
});

test('working hours default to the office week and are validated', () => {
  assert.deepEqual(profile().hours, { days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '07:00', to: '17:00' });
  const save = (hours: object) => saveSettings(bot(), { base: profile().version, hours });
  assert.throws(() => save({ days: [], from: '07:00', to: '17:00' }), { status: 400 });
  assert.throws(() => save({ days: ['mon'], from: '17:00', to: '07:00' }), { status: 400 });
  assert.throws(() => save({ days: ['mon'], from: '7', to: '17:00' }), { status: 400 });
  save({ days: ['sat', 'mon', 'nope'], from: '08:00', to: '12:30' });
  assert.deepEqual(profile().hours, { days: ['mon', 'sat'], from: '08:00', to: '12:30' });
});

test('an avatar is a small picture, shown as a data: URL only', () => {
  assert.throws(() => saveAvatar(bot(), 'text/html', Buffer.from('x')), { status: 415 });
  assert.throws(() => saveAvatar(bot(), 'image/png', Buffer.alloc(300_000)), { status: 413 });
  saveAvatar(bot(), 'image/svg+xml', Buffer.from('<svg/>'));
  assert.match(avatarUrl(bot())!, /^data:image\/svg\+xml;base64,/);
});

test('a new bot gets a portrait: the same id the same face, the colour tints its background', () => {
  assert.equal(portraitFor('ada'), portraitFor('ada'));
  assert.notEqual(portraitFor('ada'), portraitFor('bob'));
  for (const id of ['a', 'ada', 'some-rather-long-bot-id-0123456789']) {
    const svg = portraitFor(id);
    assert.doesNotMatch(svg, /undefined|NaN/, id);
    assert.notEqual(tinted(svg, '#000000'), svg, id);
    assert.ok(Buffer.byteLength(svg) < AVATAR_MAX, id);
  }
});
