// The Chrome pane next to a session: server pages `browser.open` events at the user's own screen, and links to merge
// requests ask for it. The pane streams a Chrome with the user's logins, so it only exists on the machine running shub.
import { isReviewUrl } from '../../../../shared/links.ts';
import { api } from './api.ts';
import { toastError } from './toasts.svelte.ts';

export const chromeHere = ['localhost', '127.0.0.1'].includes(location.hostname);

/** The latest page the server wants shown; Main opens that session's pane. `n` makes a repeat a new request. */
export const chromeRequest = $state<{ sessionId: string; n: number } | { sessionId: null; n: 0 }>({
  sessionId: null,
  n: 0,
});

export function requestChrome(sessionId: string): void {
  if (!chromeHere) return;
  Object.assign(chromeRequest, { sessionId, n: chromeRequest.n + 1 });
}

/** Opens `url` in the session's Chrome pane when it is a merge request here; false = let the browser open it. */
export function openReview(sessionId: string, url: string): boolean {
  if (!chromeHere || !isReviewUrl(url)) return false;
  void api('sessionBrowser', { params: { id: sessionId }, body: { url } }).catch(toastError);
  return true;
}
