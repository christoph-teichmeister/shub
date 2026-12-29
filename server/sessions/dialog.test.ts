import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDialog } from './dialog.ts';

const rule = '─'.repeat(60);
const dashes = '╌'.repeat(60);
const footer = ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel';

test('a hook ask: the reason and the two options it offers', () => {
  const screen = [
    '● Creating hello.txt',
    rule,
    ' Bash command',
    ' Create hello.txt',
    dashes,
    ' touch hello.txt && echo done',
    dashes,
    ' │ Hook PreToolUse:Bash requires confirmation for this command:',
    ' │ Deploys to the test box. Please confirm. [settings]',
    '',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. No',
    footer,
    '',
  ].join('\n');
  assert.deepEqual(parseDialog(screen), {
    text: [
      'Bash command',
      'Create hello.txt',
      'touch hello.txt && echo done',
      'Hook PreToolUse:Bash requires confirmation for this command:',
      'Deploys to the test box. Please confirm. [settings]',
      'Do you want to proceed?',
    ].join('\n'),
    options: [
      { key: '1', label: 'Yes' },
      { key: '2', label: 'No' },
    ],
  });
});

test('wrapped options; no dialog on an input box', () => {
  const screen = [
    rule,
    ' mkdir newdir',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. Yes, and always allow access to /tmp/x from this',
    '      project',
    '   3. No',
    footer,
  ].join('\n');
  assert.deepEqual(
    parseDialog(screen)?.options.map((o) => o.label),
    ['Yes', 'Yes, and always allow access to /tmp/x from this project', 'No'],
  );
  assert.equal(parseDialog([rule, '❯ 1. buy milk', rule, '  ⏵⏵ auto mode on'].join('\n')), null);
});

test('the auto-block countdown stays out of the text, so an answer still matches a second later', () => {
  const screen = (left: string) =>
    [
      rule,
      ' Bash command',
      ' rm -f $A/*.jpg',
      ' │ Dangerous rm operation on possibly-empty variable path',
      ` ⚠ Claude Code will automatically block this request in ${left}, to avoid holding up an`,
      ' unattended session',
      '',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No',
      footer,
    ].join('\n');
  const dialog = parseDialog(screen('1:57'));
  assert.equal(dialog?.blocksIn, '1:57');
  assert.equal(dialog?.text, parseDialog(screen('1:12'))?.text);
  assert.match(dialog!.text, /variable path\nDo you want to proceed\?$/);
});
