# BotList

All bots as a messenger chat list: avatar, name, last message ("You: " for the user's) and its time, working or needs-you status, unread and open decisions, in the bot view's sidebar and, on the phone, on the Bots page. A click opens the bot's page.

| Prop       | Type                                                | Note                                                                                   |
| ---------- | --------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `bots`     | `{ bot: Bot; state: BotState; project?: string }[]` | In the order shown (`botRows`: latest message first); no `project`: not on this device |
| `onopen`   | `(bot: Bot) => void`                                |                                                                                        |
| `selected` | `string`                                            | Slug of the open bot: highlighted                                                      |

Sleeping bots sit at the end under "Asleep"; a woken one moves back up.

States: asleep (avatar dimmed), awake, working, needs you, unread (dot, bold name), open decisions (pill); without an avatar a sparkle tile.
