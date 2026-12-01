# ChromePane

Your real Chrome next to a session. shub runs a headless Chrome on a copy of your Chrome profile (logins, extensions) and streams it as JPEG frames over `/api/chrome?session=<id>` (the server keeps one Chrome and gives each session its own tabs) into a `<canvas>`; mouse, wheel, keys and paste go back as JSON. Address bar, back/forward/reload, tabs (new windows a page opens appear as tabs). The last page per session is kept in localStorage (`shub.chrome.<sessionId>`) and reopened.

Desktop only: the server refuses the socket unless it comes from 127.0.0.1 without proxy headers, and Main hides the toggle on other hosts. Extension toolbar/popups are not drawn (extensions still run in pages).

| Prop        | Type         |
| ----------- | ------------ |
| `sessionId` | `string`     |
| `onhide`    | `() => void` |
