import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import {
  frameable,
  handlePreview,
  handlePreviewUpgrade,
  portToken,
  previewPort,
  rewriteLocation,
  rewriteSetCookie,
} from './index.ts';

const T = 'ab12cd34'; // the secret; hosts carry portToken(T, port)
const tk = (port: number) => portToken(T, port);

test('host parsing, token and port limits', () => {
  const pp = (h: string) => previewPort(h, 7000, T);
  assert.equal(pp(`p5173-${tk(5173)}.localhost:7000`), 5173);
  assert.equal(pp(`P5173-${tk(5173)}.localhost`), 5173);
  assert.equal(pp(`p5173-${tk(5174)}.localhost:7000`), null); // another port's token
  assert.equal(pp(`p5174-${tk(5173)}.localhost:7000`), null);
  assert.equal(pp(`p5173-${T}.localhost:7000`), null); // the secret itself is no token
  assert.equal(pp('p5173.localhost:7000'), null);
  assert.equal(pp('p5173-ffffffff.localhost:7000'), null);
  assert.equal(pp(`p5173-${tk(5173)}x.localhost:7000`), null);
  assert.equal(pp(`p5173-${tk(5173)}.localhost:9999`), null);
  assert.equal(pp(`p80-${tk(80)}.localhost:7000`), null);
  assert.equal(pp(`p1023-${tk(1023)}.localhost:7000`), null);
  assert.equal(pp(`p70000-${tk(70000)}.localhost:7000`), null);
  assert.equal(pp(`p7000-${tk(7000)}.localhost:7000`), null);
  assert.equal(pp('localhost:7000'), null);
  assert.equal(pp(`p5173-${tk(5173)}.localhost.evil.com`), null);
});

test('frameable strips x-frame-options and frame-ancestors', () => {
  assert.deepEqual(frameable({ 'x-frame-options': 'DENY', a: 'b' }), { a: 'b' });
  assert.equal(
    frameable({ 'content-security-policy': "default-src 'self'; frame-ancestors 'none'" })['content-security-policy'],
    "default-src 'self'",
  );
  assert.equal('content-security-policy' in frameable({ 'content-security-policy': "frame-ancestors 'none'" }), false);
});

test('Location rewrite', () => {
  assert.equal(
    rewriteLocation('http://localhost:5173/a?b=1', 7000, T),
    `http://p5173-${tk(5173)}.localhost:7000/a?b=1`,
  );
  assert.equal(rewriteLocation('http://127.0.0.1:8010', 7000, T), `http://p8010-${tk(8010)}.localhost:7000`);
  assert.equal(rewriteLocation('/relative', 7000, T), '/relative');
  assert.equal(rewriteLocation('https://example.com/', 7000, T), 'https://example.com/');
  assert.equal(rewriteLocation('http://localhost:7000/x', 7000, T), 'http://localhost:7000/x');
});

async function fixture() {
  const upstream = createServer((req, res) => {
    if (req.url === '/redir') {
      res.writeHead(302, { location: `http://localhost:${port}/next`, 'x-frame-options': 'DENY' });
      return res.end();
    }
    res.end(`host=${req.headers.host} body=`);
  });
  const wss = new WebSocketServer({ server: upstream });
  wss.on('connection', (ws) => ws.on('message', (m) => ws.send(`echo ${m}`)));
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  const port = (upstream.address() as AddressInfo).port;
  const shubPort = port === 7000 ? 7001 : 7000;
  const proxy = createServer((req, res) => handlePreview(req, res, shubPort, T) || res.end('shub'));
  proxy.on('upgrade', (req, socket, head) => handlePreviewUpgrade(req, socket, head, shubPort, T) || socket.destroy());
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
  const proxyPort = (proxy.address() as AddressInfo).port;
  const close = () => {
    wss.close();
    upstream.closeAllConnections();
    proxy.closeAllConnections();
    upstream.close();
    proxy.close();
  };
  return { port, shubPort, proxyPort, close };
}

const get = (proxyPort: number, host: string, path: string) =>
  new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve) => {
    const r = request({ host: '127.0.0.1', port: proxyPort, path, headers: { host } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    r.end();
  });

test('proxies, rewrites Host, Location and frame headers', async () => {
  const f = await fixture();
  try {
    const ok = await get(f.proxyPort, `p${f.port}-${tk(f.port)}.localhost:${f.shubPort}`, '/x');
    assert.equal(ok.body, `host=localhost:${f.port} body=`);
    const redir = await get(f.proxyPort, `p${f.port}-${tk(f.port)}.localhost:${f.shubPort}`, '/redir');
    assert.equal(redir.headers.location, `http://p${f.port}-${tk(f.port)}.localhost:${f.shubPort}/next`);
    assert.equal(redir.headers['x-frame-options'], undefined);
    assert.equal((await get(f.proxyPort, 'localhost:7000', '/')).body, 'shub');
  } finally {
    f.close();
  }
});

test('wrong or missing token gets 403, right token proxies', async () => {
  const f = await fixture();
  try {
    for (const host of [`p${f.port}.localhost:${f.shubPort}`, `p${f.port}-00000000.localhost:${f.shubPort}`])
      assert.equal((await get(f.proxyPort, host, '/x')).status, 403, host);
    assert.equal((await get(f.proxyPort, `p${f.port}-${tk(f.port)}.localhost:${f.shubPort}`, '/x')).status, 200);
  } finally {
    f.close();
  }
});

test('refuses own port, and answers 502 when nothing listens', async () => {
  const f = await fixture();
  try {
    assert.equal((await get(f.proxyPort, `p${f.shubPort}-${tk(f.shubPort)}.localhost:${f.shubPort}`, '/')).status, 403);
    const down = await get(f.proxyPort, `p1234-${tk(1234)}.localhost:${f.shubPort}`, '/');
    assert.equal(down.status, 502);
    assert.match(down.body, /Nothing listens on port 1234/);
  } finally {
    f.close();
  }
});

test('a token for port A does not open port B through the proxy', async () => {
  const f = await fixture();
  try {
    const other = f.port === 40000 ? 40001 : 40000;
    assert.equal((await get(f.proxyPort, `p${f.port}-${tk(other)}.localhost:${f.shubPort}`, '/x')).status, 403);
  } finally {
    f.close();
  }
});

test('refuses a non-loopback peer', () => {
  let status = 0;
  const req = { headers: { host: `p5173-${tk(5173)}.localhost:7000` }, socket: { remoteAddress: '100.64.0.9' } };
  const res = { writeHead: (s: number) => (status = s), end: () => {} };
  assert.equal(handlePreview(req as never, res as never, 7000, T), true);
  assert.equal(status, 403);
});

test('refuses a loopback peer that came through tailscale serve', () => {
  for (const h of ['X-Forwarded-For', 'Tailscale-User-Login', 'Forwarded']) {
    let status = 0;
    const req = {
      headers: { host: `p5173-${tk(5173)}.localhost:7000` },
      rawHeaders: ['Host', `p5173-${tk(5173)}.localhost:7000`, h, 'x'],
      socket: { remoteAddress: '127.0.0.1' },
    };
    const res = { writeHead: (s: number) => (status = s), end: () => {} };
    assert.equal(handlePreview(req as never, res as never, 7000, T), true);
    assert.equal(status, 403, h);
  }
});

test('WebSocket pipes through', async () => {
  const f = await fixture();
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${f.proxyPort}/`, {
      headers: { host: `p${f.port}-${tk(f.port)}.localhost:${f.shubPort}` },
    });
    const reply = await new Promise<string>((resolve, reject) => {
      ws.on('open', () => ws.send('hi'));
      ws.on('message', (m) => resolve(String(m)));
      ws.on('error', reject);
    });
    assert.equal(reply, 'echo hi');
    ws.close();
  } finally {
    f.close();
  }
});

test('WebSocket with a wrong token gets 403', async () => {
  const f = await fixture();
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${f.proxyPort}/`, {
      headers: { host: `p${f.port}-00000000.localhost:${f.shubPort}` },
    });
    const err = await new Promise<Error>((resolve) => ws.on('error', resolve));
    assert.match(err.message, /403/);
  } finally {
    f.close();
  }
});

test('rewriteSetCookie makes cookies work in the cross-site frame', () => {
  assert.deepEqual(rewriteSetCookie(['sid=1; SameSite=Lax; Path=/; HttpOnly']), [
    'sid=1; Path=/; HttpOnly; Secure; SameSite=None',
  ]);
  assert.deepEqual(rewriteSetCookie(['a=b; samesite=strict']), ['a=b; Secure; SameSite=None']);
  assert.deepEqual(rewriteSetCookie(['a=b']), ['a=b; Secure; SameSite=None']);
  assert.deepEqual(rewriteSetCookie(['a=b; secure; SameSite=None']), ['a=b; Secure; SameSite=None']);
  assert.deepEqual(rewriteSetCookie(['a=b; Domain=example.com; Path=/x']), ['a=b; Path=/x; Secure; SameSite=None']);
  assert.deepEqual(rewriteSetCookie(['a=b; Partitioned']), ['a=b; Partitioned; Secure; SameSite=None']);
  assert.deepEqual(rewriteSetCookie(['a=1; SameSite=Lax', 'b=2']), [
    'a=1; Secure; SameSite=None',
    'b=2; Secure; SameSite=None',
  ]);
});
