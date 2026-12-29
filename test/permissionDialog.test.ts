import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alwaysOption, asksTo, describes } from '../web/src/lib/permissionDialog.ts';

const always = (...labels: string[]) =>
  alwaysOption({ text: '', options: labels.map((label, i) => ({ key: String(i + 1), label })) })?.key;

test('Always is only the option that says so', () => {
  assert.equal(always('Yes', 'No'), undefined);
  assert.equal(always('Yes', 'Yes, and switch to auto mode · auto mode handles these prompts', 'No'), undefined);
  assert.equal(always('Yes', 'Yes, and always allow access to /tmp/x from this project', 'No'), '2');
  assert.equal(always('Yes', 'Yes, allow all edits during this session (shift+tab)', 'No'), '2');
  assert.equal(always('Yes', 'Yes, and don’t ask again for npm test commands', 'No'), '2');
});

test('a description titles only the dialog that carries it', () => {
  const dialog = { text: 'Bash command\nList the\nfiles\nls', options: [] };
  assert.equal(describes(dialog, 'List the files'), true);
  assert.equal(describes(dialog, 'Delete the files'), false);
  assert.equal(asksTo('Bash'), 'Wants to run a shell command');
});
