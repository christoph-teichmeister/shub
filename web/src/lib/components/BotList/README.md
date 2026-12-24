# BotList

All bots with avatar, name, project, status, unread and open decisions, in the bot view's sidebar and, on the phone, on the Bots page. A click opens the bot's page.

| Prop       | Type                                                | Note                              |
| ---------- | --------------------------------------------------- | --------------------------------- |
| `bots`     | `{ bot: Bot; state: BotState; project?: string }[]` | No `project`: not on this device  |
| `onopen`   | `(bot: Bot) => void`                                |                                   |
| `selected` | `string`                                            | Slug of the open bot: highlighted |

States: asleep (avatar dimmed), awake, working, needs you, unread (dot, bold name), open decisions (pill); without an avatar a sparkle tile.
