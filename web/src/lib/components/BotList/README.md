# BotList

All bots with avatar, name, project, status, unread and open decisions, on the Bots page. A click opens the bot's desk.

| Prop     | Type                                                | Note                             |
| -------- | --------------------------------------------------- | -------------------------------- |
| `bots`   | `{ bot: Bot; state: BotState; project?: string }[]` | No `project`: not on this device |
| `onopen` | `(bot: Bot) => void`                                |                                  |

States: asleep (avatar dimmed), awake, working, needs you, unread (dot, bold name), open decisions (pill); without an avatar a sparkle tile.
