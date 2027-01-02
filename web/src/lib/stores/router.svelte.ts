// Hash router: #/, #/g, #/p/<projectId>[/<sessionId>], #/game, #/browser/<sessionId> (pop-out window), #/overview, #/stats, #/bots[/list], #/bot/<slug> (the bot view's page: profile, chat, desk), #/bot/<slug>/profile, #/plugin/<name>/<entryId> (a plugin's embedded page), #/styleguide, #/login, #/settings/...
// Plus one path route: /pair/<code> (the phone opens the QR link; the server serves index.html for it).
// Settings: #/settings[/<area>], #/settings/project/<id|new>, #/settings/theme/<id|new>, #/settings/import.
import { tick } from 'svelte';
import { store, stored } from '../stored.ts';
export type Route =
  | { name: 'home' }
  | { name: 'login' }
  | { name: 'pair'; code: string }
  | { name: 'global' }
  | { name: 'project'; projectId: string; sessionId: string | null }
  | { name: 'game' }
  | { name: 'browser'; sessionId: string }
  | { name: 'overview' }
  | { name: 'stats' }
  | { name: 'bots' }
  | { name: 'bot'; slug: string; profile: boolean }
  | { name: 'plugin'; plugin: string; entryId: string }
  | { name: 'styleguide' }
  | { name: 'settings'; rest: string[] };

export function parseHash(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  switch (parts[0]) {
    case 'g':
      return { name: 'global' };
    case 'p':
      return parts[1] ? { name: 'project', projectId: parts[1], sessionId: parts[2] ?? null } : { name: 'home' };
    case 'browser':
      return parts[1] ? { name: 'browser', sessionId: parts[1] } : { name: 'home' };
    case 'game':
      return { name: 'game' };
    case 'overview':
      return { name: 'overview' };
    case 'stats':
      return { name: 'stats' };
    case 'bot':
      return parts[1] ? { name: 'bot', slug: parts[1], profile: parts[2] === 'profile' } : { name: 'home' };
    case 'bots':
      return { name: 'bots' };
    case 'plugin':
      return parts[2] ? { name: 'plugin', plugin: parts[1], entryId: parts[2] } : { name: 'home' };
    case 'styleguide':
      return { name: 'styleguide' };
    case 'login':
      return { name: 'login' };
    case 'settings':
      return { name: 'settings', rest: parts.slice(1) };
    default:
      return { name: 'home' };
  }
}

function current(): Route {
  const pair = /^\/pair\/([^/]+)\/?$/.exec(location.pathname);
  return pair ? { name: 'pair', code: decodeURIComponent(pair[1]) } : parseHash(location.hash);
}

/** The views shub can open with (Settings > Appearance); '' is the sessions view. Kept in this browser. */
export const START_VIEWS = [
  { value: '', label: 'Sessions' },
  { value: 'bots', label: 'Bots' },
  { value: 'overview', label: 'Overview' },
  { value: 'stats', label: 'Stats' },
  { value: 'game', label: 'Game' },
];
const START = 'shub.startView';
export const startView = (): string => START_VIEWS.find((v) => v.value === stored(START))?.value ?? '';
export const setStartView = (view: string) => store(START, view || null);

// Only a bare address takes it: a hash, a path (/pair/…) or a query (a tapped notification) names its own target.
if (startView() && location.pathname === '/' && !location.search && !location.hash)
  history.replaceState(null, '', href(startView()));

export const router = $state({ route: current() });

/** The last place outside the game and the overview, where "← shub" and Alt V / Alt O go back to. */
let beforeGame = '#/';
let fade = 0;
/** The bot page says what to read before it shows another bot (BotPage.svelte). */
export const botSwitch: { prepare?: (slug: string) => Promise<unknown> } = {};
/** No longer than this is the old bot's page kept for a slow machine. */
const PREPARE_MS = 700;

async function switchBot(slug: string, seq: number): Promise<void> {
  await Promise.race([botSwitch.prepare?.(slug), new Promise((r) => setTimeout(r, PREPARE_MS))]);
  if (seq !== fade) return;
  const root = document.documentElement;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!still) {
    root.dataset.bot = 'leave';
    await new Promise((r) => setTimeout(r, 90));
    if (seq !== fade) return;
  }
  router.route = current();
  if (still) return;
  await tick();
  if (seq !== fade) return;
  root.dataset.bot = 'enter';
  setTimeout(() => seq === fade && delete root.dataset.bot, 400);
}

/** How deep a view sits: going deeper slides it in from the right, going back from the left (tokens.css). */
const depth = (r: Route): number => {
  if (r.name === 'bot') return r.profile ? 3 : 2;
  return r.name === 'bots' || r.name === 'global' || (r.name === 'project' && r.sessionId) ? 1 : 0;
};
/** The last place outside the bot view: the sidebar's "Sessions" button goes back there. */
export const lastView = $state({ sessions: '#/' });
window.addEventListener('hashchange', (e) => {
  const old = new URL(e.oldURL).hash;
  if (!['game', 'overview'].includes(parseHash(old).name)) beforeGame = old || '#/';
  const next = current();
  if (!['bot', 'bots', 'game', 'overview'].includes(parseHash(old).name)) lastView.sessions = old || '#/';
  // Main <-> overview: the old view shrinks away at once, then the new one settles in (see tokens.css). The grid
  // mounts heavy terminals, so the exit plays before the switch to give feedback while that blocks the thread.
  const root = document.documentElement;
  const seq = ++fade;
  if (
    (next.name === 'overview') !== (parseHash(old).name === 'overview') &&
    !matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    root.dataset.vt = 'leave';
    setTimeout(async () => {
      if (seq !== fade) return;
      router.route = current();
      await tick();
      requestAnimationFrame(() => {
        if (seq !== fade) return;
        root.dataset.vt = 'enter';
        setTimeout(() => seq === fade && delete root.dataset.vt, 300);
      });
    }, 130);
    return;
  }
  delete root.dataset.vt;
  delete root.dataset.bot;
  // One bot's page to another's: the old one stays until the new one's data is there, then chat and desk fade
  // out and the new ones rise in (tokens.css). A further click takes over: only the last one swaps the page.
  const was = parseHash(old);
  if (next.name === 'bot' && was.name === 'bot' && !next.profile && !was.profile && next.slug !== was.slug) {
    delete root.dataset.nav;
    void switchBot(next.slug, seq);
    return;
  }
  // Same depth (another pane) keeps the attribute: changing it would replay the page that stays.
  const step = depth(next) - depth(parseHash(old));
  if (step) root.dataset.nav = step > 0 ? 'forward' : 'back';
  router.route = next;
});
export const gameBack = () => beforeGame;

export function href(...parts: (string | null | undefined)[]): string {
  return (
    '#/' +
    parts
      .filter((p): p is string => !!p)
      .map(encodeURIComponent)
      .join('/')
  );
}

export function go(...parts: (string | null | undefined)[]): void {
  location.hash = href(...parts);
}
