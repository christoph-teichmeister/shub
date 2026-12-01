import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frames } from './cdp.ts';
import { navigable, toCdp } from './index.ts';

test('frames keeps a partial tail for the next chunk', () => {
  const a = frames('', '{"id":1}\0{"id":2');
  assert.deepEqual(a.messages, ['{"id":1}']);
  const b = frames(a.rest, '}\0');
  assert.deepEqual(b.messages, ['{"id":2}']);
  assert.equal(b.rest, '');
});

test('navigable allows only http(s)', () => {
  assert.equal(navigable('https://gitlab.com/a/b/-/merge_requests/1'), 'https://gitlab.com/a/b/-/merge_requests/1');
  for (const bad of ['file:///etc/passwd', 'chrome://settings', 'javascript:alert(1)', 'nope', 42])
    assert.equal(navigable(bad), null);
});

test('toCdp passes only known input and clamps numbers', () => {
  assert.equal(toCdp({ t: 'mouse', type: 'evil' }), null);
  assert.equal(toCdp({ t: 'Browser.close' }), null);
  const m = toCdp({ t: 'mouse', type: 'mousePressed', x: 1e12, y: 5, button: 'left' })!;
  assert.equal(m.method, 'Input.dispatchMouseEvent');
  assert.equal((m.params as any).x, 100_000);
  assert.equal(toCdp({ t: 'key', type: 'keyDown', key: 'a', text: 'a' })!.method, 'Input.dispatchKeyEvent');
});

test('cursorName keeps known keywords and falls back to the last of a list', async () => {
  const { cursorName } = await import('./index.ts');
  assert.equal(cursorName('pointer'), 'pointer');
  assert.equal(cursorName('url(x.png) 2 2, grab'), 'grab');
  assert.equal(cursorName('url(x.png)'), 'default');
  assert.equal(cursorName('evil; background:red'), 'default');
});
