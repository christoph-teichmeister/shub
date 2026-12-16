// Session browser backend: a request for p<port>-<token>.localhost:<shubPort> is proxied to 127.0.0.1:<port>, so the web
// app can frame a session's dev server (and pop it out) on its own origin. Handled before the Host/Origin guard and
// auth: shub's credentials never reach these origins. The token (hmac of the port under a per-process secret, handed
// to the user by GET /api/preview/token/:port, so a framed app cannot reach other ports) in the host is a capability: loopback alone is not enough, any local program or website
// could otherwise use the proxy. A preview-shaped host with a wrong or missing token gets 403.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { request, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect } from 'node:net';
import type { Duplex } from 'node:stream';
import { ROUTES } from '../../shared/api.ts';
import { HttpError, requireUser } from '../api/router.ts';
import type { ShubModule } from '../module.ts';

const HOST = /^p(\d{4,5})(?:-([0-9a-f]+))?\.localhost(?::(\d+))?$/;
/** The per-process secret; the host carries only portToken(secret, port). */
export const previewToken = randomBytes(24).toString('hex');

export const portToken = (secret: string, port: number) =>
  createHmac('sha256', secret).update(String(port)).digest('hex').slice(0, 24);

export function create(): { module: ShubModule } {
  return {
    module: {
      name: 'preview',
      routes(router) {
        router.add(ROUTES.previewToken, (req) => {
          requireUser(req.caller);
          const port = Number(req.params.port);
          if (!validPort(port, 0)) throw new HttpError(400, 'Not a previewable port');
          return { token: portToken(previewToken, port) };
        });
      },
    },
  };
}

function tokenOk(given: string | undefined, secret: string, port: number): boolean {
  const a = Buffer.from(given ?? '');
  const b = Buffer.from(portToken(secret, port));
  return a.length === b.length && timingSafeEqual(a, b);
}
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** `tailscale serve` (or any reverse proxy) reaches shub from 127.0.0.1 too: a header it adds means the caller is not local. */
export function proxied(req: IncomingMessage): boolean {
  return req.rawHeaders.some((h, i) => i % 2 === 0 && /^(x-forwarded-|x-real-ip$|forwarded$|tailscale-)/i.test(h));
}

export const local = (req: IncomingMessage) => LOOPBACK.has(req.socket.remoteAddress ?? '') && !proxied(req);

export function validPort(port: number, shubPort: number): boolean {
  return Number.isInteger(port) && port >= 1024 && port <= 65535 && port !== shubPort;
}

/** The upstream port when `host` is a preview host for this shub, else null (also for a refused port). */
export function previewPort(host: string | undefined, shubPort: number, token: string): number | null {
  const m = HOST.exec((host ?? '').toLowerCase());
  if (!m || (m[3] !== undefined && Number(m[3]) !== shubPort)) return null;
  const port = Number(m[1]);
  return validPort(port, shubPort) && tokenOk(m[2], token, port) ? port : null;
}

/** Drops x-frame-options and frame-ancestors so shub can frame the app; a CSP left empty goes away. */
export function frameable(headers: IncomingMessage['headers']): IncomingMessage['headers'] {
  const out = { ...headers };
  delete out['x-frame-options'];
  const csp = out['content-security-policy'];
  if (typeof csp === 'string') {
    const kept = csp.split(';').filter((d) => d.trim() && !/^frame-ancestors(\s|$)/i.test(d.trim()));
    if (kept.length) out['content-security-policy'] = kept.join(';').trim();
    else delete out['content-security-policy'];
  }
  return out;
}

/** A redirect to localhost:<port> stays inside the preview origin of that port. */
export function rewriteLocation(location: string, shubPort: number, token: string): string {
  const m = /^https?:\/\/(?:localhost|127\.0\.0\.1):(\d+)(?=[/?#]|$)/i.exec(location);
  if (!m || !validPort(Number(m[1]), shubPort)) return location;
  return `http://p${m[1]}-${portToken(token, Number(m[1]))}.localhost:${shubPort}` + location.slice(m[0].length);
}

/** The frame is cross-site to shub's top page, so cookies need SameSite=None; Secure. Domain is dropped (host-only). */
export function rewriteSetCookie(cookies: string[]): string[] {
  return cookies.map((c) => {
    const [pair, ...attrs] = c.split(';').map((a) => a.trim());
    const kept = attrs.filter((a) => a && !/^(samesite|domain|secure)(=|$)/i.test(a));
    return [pair, ...kept, 'Secure', 'SameSite=None'].join('; ');
  });
}

function refuseResponse(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(html);
}

const downPage = (port: number) =>
  `<!doctype html><meta charset="utf-8"><title>Nothing here</title><body style="font:16px system-ui;margin:2rem">` +
  `<p>Nothing listens on port ${port}.</p><p>Start the app in the session, then reload.</p>`;

/** Returns true when the request was a preview request (answered or proxied here). */
export function handlePreview(req: IncomingMessage, res: ServerResponse, shubPort: number, token: string): boolean {
  const host = req.headers.host;
  if (!HOST.test((host ?? '').toLowerCase())) return false;
  const port = previewPort(host, shubPort, token);
  if (!port || !local(req)) {
    refuseResponse(res, 403, '<p>Forbidden</p>');
    return true;
  }
  let up;
  try {
    up = request(
      {
        host: '127.0.0.1',
        port,
        method: req.method,
        path: req.url,
        headers: { ...req.headers, host: `localhost:${port}` },
      },
      (upstream) => {
        const headers = frameable(upstream.headers);
        if (typeof headers.location === 'string') headers.location = rewriteLocation(headers.location, shubPort, token);
        if (headers['set-cookie']) headers['set-cookie'] = rewriteSetCookie(headers['set-cookie']);
        res.writeHead(upstream.statusCode ?? 502, upstream.statusMessage, headers);
        upstream.pipe(res);
      },
    );
  } catch {
    refuseResponse(res, 400, '<p>Bad request</p>'); // an unescaped character in the path makes http.request throw
    return true;
  }
  up.on('error', () => (res.headersSent ? res.destroy() : refuseResponse(res, 502, downPage(port))));
  res.on('close', () => up.destroy());
  req.pipe(up);
  return true;
}

/** WebSocket (Vite HMR): replay the upgrade request on a raw socket and pipe both ways. */
export function handlePreviewUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  shubPort: number,
  token: string,
): boolean {
  const host = req.headers.host;
  if (!HOST.test((host ?? '').toLowerCase())) return false;
  const port = previewPort(host, shubPort, token);
  if (!port || !local(req)) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return true;
  }
  const up = connect(port, '127.0.0.1');
  const drop = () => {
    up.destroy();
    socket.destroy();
  };
  up.on('error', drop);
  socket.on('error', drop);
  up.on('close', drop);
  socket.on('close', drop);
  up.on('connect', () => {
    let raw = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i]!;
      raw += `${name}: ${name.toLowerCase() === 'host' ? `localhost:${port}` : req.rawHeaders[i + 1]}\r\n`;
    }
    up.write(raw + '\r\n');
    if (head.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  return true;
}
