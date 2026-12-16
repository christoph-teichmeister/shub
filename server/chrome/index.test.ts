import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frames } from './cdp.ts';
import { deliver, heartbeat, dialogOf, navigable, pickScript, selectOf, toCdp, uploads, zoomStep } from './index.ts';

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

test('zoomStep walks the ladder and stops at its ends', () => {
  assert.equal(zoomStep(1, 'in'), 1.1);
  assert.equal(zoomStep(1, 'out'), 0.9);
  assert.equal(zoomStep(1.5, 'reset'), 1);
  assert.equal(zoomStep(5, 'in'), 5);
  assert.equal(zoomStep(0.25, 'out'), 0.25);
});

test('uploads keeps well-formed files only and stops at the size cap', () => {
  assert.deepEqual(uploads('x'), []);
  assert.deepEqual(uploads([{ name: 'a.png', type: 'image/png', data: 'AAAA' }, { data: 5 }]), [
    { name: 'a.png', type: 'image/png', data: 'AAAA' },
  ]);
  assert.equal(uploads([{ data: 'A'.repeat(26_000_000) }]).length, 0);
});

test('deliver builds a paste or a drop script', () => {
  const f = [{ name: 'a.png', type: 'image/png', data: 'AAAA' }];
  assert.match(deliver(f), /ClipboardEvent\('paste'/);
  assert.match(deliver(f, { x: 3, y: 4 }), /'drop'/);
});

test('Cdp: a pipe error closes the client instead of going unhandled', async () => {
  const { PassThrough } = await import('node:stream');
  const { Cdp } = await import('./cdp.ts');
  const out = new PassThrough();
  const input = new PassThrough();
  const cdp = new Cdp(out, input);
  let closed = false;
  cdp.on('close', () => (closed = true));
  const pending = cdp.send('X');
  out.emit('error', new Error('EPIPE'));
  await assert.rejects(pending, /EPIPE/);
  assert.equal(closed, true);
});

test('dialogOf keeps Chrome dialog types and caps the text', () => {
  assert.deepEqual(dialogOf({ type: 'prompt', message: 'Name?', defaultPrompt: 'x' }), {
    kind: 'prompt',
    message: 'Name?',
    value: 'x',
  });
  assert.equal(dialogOf({ type: 'evil' }).kind, 'alert');
  assert.equal(dialogOf({ type: 'alert', message: 'a'.repeat(5000) }).message.length, 2000);
});

test('selectOf turns the page payload into shares and clean options', () => {
  const m = selectOf(
    JSON.stringify({
      x: 100,
      y: 350,
      w: 1000,
      h: 700,
      options: [
        { id: '0', label: 'A', on: true },
        { id: '1', label: 'B', disabled: true },
      ],
    }),
  )!;
  assert.equal(m.fx, 0.1);
  assert.equal(m.fy, 0.5);
  assert.deepEqual(
    m.options.map((o) => [o.label, o.on, o.disabled]),
    [
      ['A', true, false],
      ['B', false, true],
    ],
  );
  assert.equal(selectOf('nope'), null);
  assert.equal(selectOf(JSON.stringify({ options: [], w: 0, h: 5 })), null);
});

test('pickScript embeds only the integer index', () => {
  assert.match(pickScript(3), /selectedIndex = 3;/);
});

test('heartbeat pings an open socket on a timer and stops on close', async () => {
  const { EventEmitter } = await import('node:events');
  const sent: string[] = [];
  const ws: any = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, send: (m: string) => sent.push(m) });
  heartbeat(ws, 10);
  await new Promise((r) => setTimeout(r, 55));
  assert.ok(sent.length >= 2);
  assert.deepEqual(JSON.parse(sent[0]), { t: 'ping' });
  ws.emit('close');
  const n = sent.length;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(sent.length, n);
});
