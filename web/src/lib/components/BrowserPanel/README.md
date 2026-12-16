# BrowserPanel

Mini browser for the docker app of one session: a tab per running container that publishes a port (not postgres, redis, rabbitmq, celery), "+" for any `localhost:<port>` URL. Each tab has a path field, reload, open in Chrome and (in the panel) pop-out. All iframes stay mounted, inactive ones are hidden. The iframes load `previewOrigin(port, token)` (`p<port>-<token>.localhost`, see `lib/preview.ts`), which shub's server proxies. The token is per port (`GET /api/preview/token/:port`), fetched once per tab (no iframe until it arrived); after a shub restart the panel needs a reload. The iframes are sandboxed (`allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads`, deliberately no `allow-top-navigation`, so a dev app cannot navigate shub away) with `referrerpolicy="no-referrer"`. The frame is cross-site to shub's page, so the proxy rewrites every upstream `Set-Cookie` to `Secure; SameSite=None` and drops `Domain` (Chrome accepts Secure cookies on http `*.localhost`); otherwise a `SameSite=Lax` login cookie (Django) would never stick.

The tab list is kept per session in localStorage (`shub.browser.<sessionId>`) and synced between panel and pop-out window with a BroadcastChannel. While the pop-out is open the panel shows "In separate window" with a bring-back button.

| Prop        | Type                                                                |
| ----------- | ------------------------------------------------------------------- |
| `sessionId` | `string`                                                            |
| `popup`     | `boolean` (default false: hides the pop-out button, no placeholder) |

Works only when shub is opened on the machine that runs it (localhost); elsewhere it shows a hint.
