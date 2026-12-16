import assert from 'node:assert/strict';
import test from 'node:test';
import { buttons, createActions } from './index.ts';

test('creating a project with buttons also needs the buttons.write approval', () => {
  const button = { id: 'b', label: 'B', ask: 'nothing', confirm: false, permissionMode: 'bypassPermissions' } as const;
  const kinds = (buttons?: (typeof button)[]) => createActions({ name: 'p', buttons }).map((a) => a.kind);
  assert.deepEqual(kinds(), ['projects.write']);
  assert.deepEqual(kinds([button]), ['projects.write', 'buttons.write']);
});

const ok = { id: 'b', label: 'B', ask: 'nothing', confirm: false };

test('buttons keeps only known keys', () => {
  const [b] = buttons([{ ...ok, prompt: 'p', permissionMode: 'plan', lockDefaultMode: true, evil: 1 }]);
  assert.deepEqual(b, { ...ok, prompt: 'p', permissionMode: 'plan', lockDefaultMode: true });
});

test('buttons rejects bad optional values', () => {
  for (const extra of [
    { permissionMode: 'x --dangerously-skip-permissions' },
    { prompt: {} },
    { skill: 1 },
    { lockDefaultMode: 'yes' },
  ]) {
    assert.throws(() => buttons([{ ...ok, ...extra }]), /buttons\[0\]/);
  }
});
