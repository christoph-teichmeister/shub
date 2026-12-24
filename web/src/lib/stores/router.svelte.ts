// Hash router: #/, #/g, #/p/<projectId>[/<sessionId>], #/game, #/browser/<sessionId> (pop-out window), #/overview, #/stats, #/bots, #/bot/<slug> (the bot view's page: profile, chat, desk), #/bot/<slug>/profile, #/plugin/<name>/<entryId> (a plugin's embedded page), #/styleguide, #/login, #/settings/...
// Plus one path route: /pair/<code> (the phone opens the QR link; the server serves index.html for it).
// Settings: #/settings[/<area>], #/settings/project/<id|new>, #/settings/theme/<id|new>, #/settings/import.
import { tick } from 'svelte';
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

export const router = $state({ route: current() });

/** The last place outside the game and the overview, where "← shub" and Alt V / Alt O go back to. */
let beforeGame = '#/';
let fade = 0;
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
  // One bot's page to another's: chat and desk fade out, the new ones rise in (tokens.css). A further click
  // takes over: only the last one swaps the page and ends the transition.
  const was = parseHash(old);
  if (
    next.name === 'bot' &&
    was.name === 'bot' &&
    !next.profile &&
    !was.profile &&
    next.slug !== was.slug &&
    !matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    delete root.dataset.nav;
    root.dataset.bot = 'leave';
    setTimeout(async () => {
      if (seq !== fade) return;
      router.route = current();
      await tick();
      if (seq !== fade) return;
      root.dataset.bot = 'enter';
      setTimeout(() => seq === fade && delete root.dataset.bot, 400);
    }, 90);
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
