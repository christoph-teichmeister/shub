import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyInput, liveShells } from './liveness.ts';

const ps = (shell: string) => `
 10 1 tmux -L shub
 20 10 /bin/bash -l -c claude "$@"
 30 20 claude --resume abc
 31 30 npm exec @playwright/mcp@latest
 32 30 /bin/bash -c source /home/u/.claude/shell-snapshots/s.sh && eval '${shell}'
 33 99 /bin/bash -c source /home/u/.claude/shell-snapshots/s.sh && eval 'sleep 5'`;

test('liveShells counts background shells of this pane only, not MCP servers or servers', () => {
  assert.equal(liveShells(ps('claude -p review'), 20), 1);
  assert.equal(liveShells(ps('npm run dev'), 20), 0);
  assert.equal(liveShells('', 20), 0);
});

test('emptyInput: only an empty input box counts, placeholders aside', () => {
  const screen = (input: string) =>
    `hello\n\x1b[38;5;244m──────\n\x1b[39m❯\u00a0${input}\n\x1b[38;5;244m──────\n  status`;
  assert.equal(emptyInput(screen('')), true);
  assert.equal(emptyInput(screen('\x1b[2mTry "fix it"\x1b[0m')), true);
  assert.equal(emptyInput(screen('half typed')), false);
  assert.equal(emptyInput(screen('\n  second line')), false);
  assert.equal(emptyInput('Trust this folder?\n❯ Yes'), false);
});
