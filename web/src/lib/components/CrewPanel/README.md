# CrewPanel

Beside an orchestrator (a session that started other sessions): the "Your turn" list it wrote for you with `shub session todo`, then its crew with status and their links (MR/PR links open in the Chrome pane). Sessions that need you come first. Drag the left edge to resize (localStorage `shub.size.crew`).

| Prop        | Type                     |
| ----------- | ------------------------ |
| `sessionId` | `string`                 |
| `todos`     | `string[]`               |
| `crew`      | `Session[]`              |
| `hrefFor`   | `(s: Session) => string` |
| `onhide`    | `() => void`             |

States: with and without "Your turn" entries, with and without open crew sessions.
