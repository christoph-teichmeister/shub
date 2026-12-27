import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { readBot, readFolders, type BotFolder } from './files.ts';
import { refusal } from './guard.ts';
import { unattendedArgs, wakePrompt } from './heartbeat.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'shub-read-')));
after(() => rmSync(root, { recursive: true, force: true }));
const home = join(root, 'home');
const bot = join(home, 'bots', 'ada');
for (const d of ['home/bots/ada', 'home/notes/tasks', 'home/.ssh', 'home/vault/secrets', 'outside'])
  mkdirSync(join(root, d), { recursive: true });
writeFileSync(join(home, 'notes', 'board.md'), 'x');
symlinkSync(join(home, '.ssh'), join(home, 'notes', 'keys'));
symlinkSync(join(root, 'outside'), join(home, 'notes', 'away'));
symlinkSync(join(home, 'notes', 'tasks'), join(home, 'alias'));

const folders = (...list: string[]) => readFolders({ slug: 'ada', readFolders: list } as BotFolder, home);

test('readFolders: existing folders below home, links resolved; secrets and the rest are left out', (t) => {
  t.mock.method(console, 'error', () => {});
  const tasks = join(home, 'notes', 'tasks');
  assert.deepEqual(folders('~/notes/tasks', tasks, join(home, 'alias')), [tasks]);
  for (const entry of [
    'notes',
    '../notes',
    '~',
    home,
    root,
    '/',
    join(root, 'outside'),
    '~/missing',
    '~/notes/board.md',
    '~/.ssh',
    '~/notes/keys',
    '~/notes/away',
    '~/notes/../.ssh',
    '~/vault/secrets',
    '',
  ])
    assert.deepEqual(folders(entry), [], entry);
});

test('readFolders come from bot.json, are read only, and the run is told', () => {
  writeFileSync(join(bot, 'bot.json'), JSON.stringify({ name: 'Ada', project: 'demo', readFolders: ['~/notes', 1] }));
  const read = readBot(join(home, 'bots'), 'ada')!;
  assert.deepEqual(read.readFolders, ['~/notes']);
  const notes = join(home, 'notes');
  const args = unattendedArgs(bot, [notes]);
  assert.deepEqual(args.slice(args.indexOf('--add-dir') + 1), [bot, notes]);
  assert.ok(!args[args.indexOf('--settings') + 1].includes(notes));
  assert.notEqual(refusal(bot, 'Write', { file_path: join(notes, 'board.md') }, home), null);
  assert.notEqual(refusal(bot, 'Edit', { file_path: join(notes, 'tasks', 'desk.md') }, home), null);
  const prompt = wakePrompt(read, [], new Date(), false, [notes]);
  assert.match(prompt, /never write them/);
  assert.ok(prompt.includes(`- ${notes}`));
  assert.ok(!wakePrompt(read, []).includes('never write them'));
});
