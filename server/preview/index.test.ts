import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { frameable, handlePreview, handlePreviewUpgrade, previewPort, rewriteLocation } from './index.ts';

test('host parsing and port limits', () => {
  assert.equal(previewPort('p5173.localhost:7000', 7000), 5173);
  assert.equal(previewPort('P5173.localhost', 7000), 5173);
  assert.equal(previewPort('p5173.localhost:9999', 7000), null);
  assert.equal(previewPort('p80.localhost:7000', 7000), null);
  assert.equal(previewPort('p1023.localhost:7000', 7000), null);
  assert.equal(previewPort('p70000.localhost:7000', 7000), null);
  assert.equal(previewPort('p7000.localhost:7000', 7000), null);
  assert.equal(previewPort('localhost:7000', 7000), null);
  assert.equal(previewPort('p5173.localhost.evil.com', 7000), null);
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
  assert.equal(rewriteLocation('http://localhost:5173/a?b=1', 7000), 'http://p5173.localhost:7000/a?b=1');
  assert.equal(rewriteLocation('http://127.0.0.1:8010', 7000), 'http://p8010.localhost:7000');
  assert.equal(rewriteLocation('/relative', 7000), '/relative');
  assert.equal(rewriteLocation('https://example.com/', 7000), 'https://example.com/');
  assert.equal(rewriteLocation('http://localhost:7000/x', 7000), 'http://localhost:7000/x');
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
  const proxy = createServer((req, res) => handlePreview(req, res, shubPort) || res.end('shub'));
  proxy.on('upgrade', (req, socket, head) => handlePreviewUpgrade(req, socket, head, shubPort) || socket.destroy());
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
    const ok = await get(f.proxyPort, `p${f.port}.localhost:${f.shubPort}`, '/x');
    assert.equal(ok.body, `host=localhost:${f.port} body=`);
    const redir = await get(f.proxyPort, `p${f.port}.localhost:${f.shubPort}`, '/redir');
    assert.equal(redir.headers.location, `http://p${f.port}.localhost:${f.shubPort}/next`);
    assert.equal(redir.headers['x-frame-options'], undefined);
    assert.equal((await get(f.proxyPort, 'localhost:7000', '/')).body, 'shub');
  } finally {
    f.close();
  }
});

test('refuses own port, and answers 502 when nothing listens', async () => {
  const f = await fixture();
  try {
    assert.equal((await get(f.proxyPort, `p${f.shubPort}.localhost:${f.shubPort}`, '/')).status, 403);
    const down = await get(f.proxyPort, `p1234.localhost:${f.shubPort}`, '/');
    assert.equal(down.status, 502);
    assert.match(down.body, /Nothing listens on port 1234/);
  } finally {
    f.close();
  }
});

test('refuses a non-loopback peer', () => {
  let status = 0;
  const req = { headers: { host: 'p5173.localhost:7000' }, socket: { remoteAddress: '100.64.0.9' } };
  const res = { writeHead: (s: number) => (status = s), end: () => {} };
  assert.equal(handlePreview(req as never, res as never, 7000), true);
  assert.equal(status, 403);
});

test('refuses a loopback peer that came through tailscale serve', () => {
  for (const h of ['X-Forwarded-For', 'Tailscale-User-Login', 'Forwarded']) {
    let status = 0;
    const req = {
      headers: { host: 'p5173.localhost:7000' },
      rawHeaders: ['Host', 'p5173.localhost:7000', h, 'x'],
      socket: { remoteAddress: '127.0.0.1' },
    };
    const res = { writeHead: (s: number) => (status = s), end: () => {} };
    assert.equal(handlePreview(req as never, res as never, 7000), true);
    assert.equal(status, 403, h);
  }
});

test('WebSocket pipes through', async () => {
  const f = await fixture();
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${f.proxyPort}/`, {
      headers: { host: `p${f.port}.localhost:${f.shubPort}` },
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
