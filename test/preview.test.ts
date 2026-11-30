import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePreviewTarget, previewOrigin } from '../web/src/lib/preview.ts';

test('previewOrigin keeps shub port', () => {
  assert.equal(previewOrigin(5173, 'abc', '8080'), 'http://p5173-abc.localhost:8080');
});

test('parsePreviewTarget accepts local targets only', () => {
  const p = (s: string) => parsePreviewTarget(s, '8080');
  assert.deepEqual(p('5173'), { port: 5173, path: '/' });
  assert.deepEqual(p('localhost:5173/x'), { port: 5173, path: '/x' });
  assert.deepEqual(p('http://127.0.0.1:8010/admin?a=1'), { port: 8010, path: '/admin?a=1' });
  assert.equal(p('8080'), null);
  assert.equal(p('80'), null);
  assert.equal(p('70000'), null);
  assert.equal(p('http://example.com:5173'), null);
  assert.equal(p('localhost'), null);
});
