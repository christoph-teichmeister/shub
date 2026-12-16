import assert from 'node:assert/strict';
import test from 'node:test';
import { createActions } from './index.ts';

test('creating a project with buttons also needs the buttons.write approval', () => {
  const button = { id: 'b', label: 'B', ask: 'nothing', confirm: false, permissionMode: 'bypassPermissions' } as const;
  const kinds = (buttons?: (typeof button)[]) => createActions({ name: 'p', buttons }).map((a) => a.kind);
  assert.deepEqual(kinds(), ['projects.write']);
  assert.deepEqual(kinds([button]), ['projects.write', 'buttons.write']);
});
