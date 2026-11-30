# BrowserPanel

Mini browser for the docker app of one session: a tab per running container that publishes a port (not postgres, redis, rabbitmq, celery), "+" for any `localhost:<port>` URL. Each tab has a path field, reload, open in Chrome and (in the panel) pop-out. All iframes stay mounted, inactive ones are hidden. The iframes load `previewOrigin(port)` (see `lib/preview.ts`), which shub's server proxies.

The tab list is kept per session in localStorage (`shub.browser.<sessionId>`) and synced between panel and pop-out window with a BroadcastChannel. While the pop-out is open the panel shows "In separate window" with a bring-back button.

| Prop        | Type                                                                |
| ----------- | ------------------------------------------------------------------- |
| `sessionId` | `string`                                                            |
| `popup`     | `boolean` (default false: hides the pop-out button, no placeholder) |

Works only when shub is opened on the machine that runs it (localhost); elsewhere it shows a hint.
