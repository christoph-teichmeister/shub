import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { refusal } from './guard.ts';

const root = mkdtempSync(join(tmpdir(), 'shub-guard-'));
after(() => rmSync(root, { recursive: true, force: true }));
const bot = join(root, 'bots', 'ada');
for (const d of ['memory', 'checks', 'work', 'journal']) mkdirSync(join(bot, d), { recursive: true });
for (const f of ['bot.json', 'bot.md', 'checks/a.sh', 'memory/old.md']) writeFileSync(join(bot, f), 'x');
writeFileSync(join(root, 'outside.md'), 'x');
symlinkSync(join(root, 'outside.md'), join(bot, 'memory', 'link.md'));
symlinkSync(join(bot, 'checks'), join(bot, 'work', 'checks'));
symlinkSync(join(root, 'nowhere.md'), join(bot, 'work', 'dangling.md'));
linkSync(join(bot, 'bot.md'), join(bot, 'work', 'hard.md'));
symlinkSync(bot, join(root, 'alias'));

const write = (path: string, dir = bot) => refusal(dir, 'Write', { file_path: path }, root);

test('the desk may be written, nothing else', () => {
  for (const file of ['desk.md', 'journal/2026-12-23.md', 'work/a/b.md', 'memory/old.md', 'memory/new.md'])
    assert.equal(write(join(bot, file)), null, file);
  assert.equal(write('bots/ada/desk.md'), null); // relative to the run's folder
  // A bots folder behind a link, named either way.
  assert.equal(write(join(root, 'alias', 'desk.md'), join(root, 'alias')), null);
  assert.equal(write(join(bot, 'desk.md'), join(root, 'alias')), null);
  for (const file of [
    'bot.json',
    'bot.md',
    'checks/a.sh',
    'checks/a.md',
    'notes.md',
    'desk.md/x.md',
    'memory',
    'memory/run.sh',
    'work/__init__.py',
    'memory/CLAUDE.md',
    'work/.claude/x.md',
    'memory/../bot.md',
    'memory/../../../outside.md',
    'memory/link.md',
    'work/checks/a.md',
    'work/dangling.md',
    'work/hard.md',
  ])
    assert.notEqual(write(`${bot}/${file}`), null, file);
  assert.notEqual(write(join(root, 'outside.md')), null);
  assert.notEqual(write(join(root, 'bots', 'bob', 'desk.md')), null);
  assert.notEqual(refusal(bot, 'Edit', { file_path: join(bot, 'bot.md') }, root), null);
});

test('other tools are refused; a helper gets no way out', () => {
  for (const tool of ['Bash', 'WebFetch', 'NotebookEdit', 'mcp__x__send', 'Skill'])
    assert.notEqual(refusal(bot, tool, {}, root), null, tool);
  const helper = { description: 'd', prompt: 'p', subagent_type: 'general-purpose', run_in_background: false };
  assert.equal(refusal(bot, 'Agent', helper, root), null);
  for (const extra of [{ isolation: 'worktree' }, { isolation: 'remote' }, { model: 'opus' }])
    assert.notEqual(refusal(bot, 'Agent', { ...helper, ...extra }, root), null);
});

test('the hook refuses with exit code 2, also when it cannot read the call', () => {
  const guard = fileURLToPath(new URL('./guard-hook.ts', import.meta.url));
  const run = (input: string) => spawnSync(process.execPath, [guard, bot], { input }).status;
  const call = (file_path: string) => JSON.stringify({ tool_name: 'Write', tool_input: { file_path }, cwd: root });
  assert.equal(run(call(join(bot, 'desk.md'))), 0);
  assert.equal(run(call(join(bot, 'bot.md'))), 2);
  assert.equal(run('not json'), 2);
});
