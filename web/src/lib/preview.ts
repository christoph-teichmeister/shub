// Preview of a session's docker app inside shub: http://p<port>-<token>.localhost:<shubPort> is served by shub's own server,
// which proxies it to 127.0.0.1:<port> (Chrome resolves *.localhost to the loopback).
const shubPort = () => globalThis.location?.port ?? '';

/** The iframe origin that shows `port` of this machine. `own` is shub's port (default: this page's). */
export function previewOrigin(port: number, token: string, own = shubPort()): string {
  return `http://p${port}-${token}.localhost${own ? `:${own}` : ''}`;
}

/** "5173", "localhost:5173/x", "http://127.0.0.1:8010/admin" -> { port, path }; null for anything else. */
export function parsePreviewTarget(input: string, own = shubPort()): { port: number; path: string } | null {
  const m = /^(?:(?:https?:\/\/)?(?:localhost|127\.0\.0\.1):)?(\d{1,5})([/?#].*)?$/i.exec(input.trim());
  if (!m) return null;
  const port = Number(m[1]);
  if (port < 1024 || port > 65535 || String(port) === own) return null;
  return { port, path: m[2] ?? '/' };
}
