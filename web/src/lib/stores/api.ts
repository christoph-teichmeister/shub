// Typed HTTP client over the ROUTES table in shared/api.ts.
import { ROUTES } from '../../../../shared/api.ts';
import { deviceToken, here, selectedOrigin } from './device.ts';
import { noteSaved } from './saved.svelte.ts';

type RouteName = keyof typeof ROUTES;

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface CallOptions {
  params?: Record<string, string>;
  query?: Record<string, string>;
  /** Plain objects go as JSON; strings as text/plain; Blobs as-is with their own type. */
  body?: unknown;
  /** Another machine than the one the app shows (e.g. pushing the subscription to every machine). */
  origin?: string;
  /** Return the body as a Blob (images) instead of JSON or text. */
  blob?: boolean;
}

/** No answer by then: the machine is off or out of reach (a bare fetch waits for the TCP timeout, minutes). */
const TIMEOUT_MS = 10_000;
/** Routes whose work takes longer on a healthy machine (git fetch, docker stop, a release check), and uploads. */
const SLOW = new Set<RouteName>([
  'worktrees',
  'worktreeChildren',
  'worktreeRemove',
  'worktreePrune',
  'updateCheck',
  'pluginUpgrade',
  'phoneSetupServe',
  'restore',
  'serviceAction',
  'serviceLogs',
]);

/** Routes that store a setting: a success shows "Saved" in the settings panes. */
const SAVES = new Set<RouteName>(['settings', 'updateChannel', 'updateMode', 'pluginUpdate']);

/** Method and path for a route, with `:params` filled in (URL-encoded). */
export function resolve(name: RouteName, params: Record<string, string> = {}): { method: string; path: string } {
  const [method, template] = ROUTES[name].split(' ');
  const path = template.replace(/:([a-zA-Z]+)/g, (_, key: string) => {
    if (!(key in params)) throw new Error(`Missing param ${key} for ${name}`);
    return encodeURIComponent(params[key]);
  });
  return { method, path };
}

/** Answers fetched ahead, each handed out once: a view that mounts then paints with its data at once. */
const ahead = new Map<string, unknown>();
/** Reads `name` now for the next call of the same URL. A failure is left to that call. */
export async function preload(name: RouteName, options: Pick<CallOptions, 'params' | 'query'>): Promise<void> {
  const data = await api(name, options).catch(() => undefined);
  if (data === undefined) return;
  const key = `${await selectedOrigin()} ${target(resolve(name, options.params).path, options.query)}`;
  ahead.set(key, data);
  // Not taken (another view, a slow page): it must not pass for fresh later.
  setTimeout(() => ahead.get(key) === data && ahead.delete(key), 2000);
}
const target = (path: string, query?: Record<string, string>) =>
  query ? `${path}?${new URLSearchParams(query)}` : path;

export async function api<T = unknown>(name: RouteName, options: CallOptions = {}): Promise<T> {
  const { method, path } = resolve(name, options.params);
  const origin = options.origin ?? (await selectedOrigin());
  const url = (origin === here ? '' : origin) + target(path, options.query);
  const key = `${origin} ${target(path, options.query)}`;
  if (method === 'GET' && ahead.has(key)) {
    const data = ahead.get(key) as T;
    ahead.delete(key);
    return data;
  }
  const { body } = options;
  const init: RequestInit = {
    method,
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(SLOW.has(name) || body instanceof Blob ? 120_000 : TIMEOUT_MS),
  };
  if (body instanceof Blob) {
    init.body = body;
    init.headers = {
      ...init.headers,
      'Content-Type': body.type || 'application/octet-stream',
      ...(body instanceof File && { 'X-Filename': encodeURIComponent(body.name) }),
    };
  } else if (typeof body === 'string') {
    init.body = body;
    init.headers = { ...init.headers, 'Content-Type': 'text/plain; charset=utf-8' };
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { ...init.headers, 'Content-Type': 'application/json' };
  }
  const res = await send(origin, url, init);
  const isJson = res.headers.get('content-type')?.includes('application/json');
  if (options.blob && res.ok) return (await res.blob()) as T;
  const data: unknown = res.status === 204 ? null : isJson ? await res.json() : await res.text();
  if (!res.ok) {
    const error = data && typeof data === 'object' ? (data as { error?: unknown }).error : data;
    const message = error ? String(error) : res.statusText;
    throw new ApiError(res.status, message);
  }
  if (SAVES.has(name)) noteSaved();
  return data as T;
}

export const loadSound = (name: string) => api<Blob>('soundFile', { params: { name }, blob: true });

/** This device's short-lived token for a machine; null without a key (first visit) or when it cannot sign in. */
const bearer = (origin: string, fresh = false) => deviceToken(origin, fresh).catch(() => null);

/** fetch with the device's token; a 401 gets one retry with a freshly signed token. */
async function send(origin: string, url: string, init: RequestInit): Promise<Response> {
  const token = await bearer(origin);
  if (!token) return fetch(url, init);
  const withToken = (t: string) => fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${t}` } });
  const res = await withToken(token);
  if (res.status !== 401) return res;
  const again = await bearer(origin, true);
  return again ? withToken(again) : res;
}

/**
 * Where a WebSocket for `path` goes: the shown machine, with the phone's token as a subprotocol
 * (browsers cannot set headers on a WebSocket). `fresh` signs in again first: tokens live in the server's memory, so a
 * restart voids the cached one, and a refused upgrade shows no status to tell us (HTTP calls renew on their 401).
 */
export async function wsTarget(path: string, fresh = false): Promise<{ url: string; protocols?: string[] }> {
  const origin = await selectedOrigin();
  const token = await bearer(origin, fresh);
  return {
    url: origin.replace(/^http/, 'ws') + path,
    protocols: token ? ['shub', `bearer.${token}`] : undefined,
  };
}
