# BotList

All bots as a messenger chat list: avatar, name, last message ("You: " for the user's) and its time, working or needs-you status, unread and open decisions, in the bot view's sidebar and, on the phone, on the Bots page. A click opens the bot's page; a right click or long press opens its menu (`views/BotMenu.svelte`: mark as read or unread, put to sleep or wake | open profile | fresh start, which asks first).

| Prop       | Type                                                                | Note                                                                                   |
| ---------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `bots`     | `{ bot: Bot; state: BotState; look?: BotLook; project?: string }[]` | In the order shown (`botRows`: latest message first); no `project`: not on this device |
| `onopen`   | `(bot: Bot) => void`                                                |                                                                                        |
| `onmenu`   | `(bot: Bot, at: { x: number; y: number }) => void`                  | Right click or long press; omit for no menu                                            |
| `selected` | `string`                                                            | Slug of the open bot: highlighted                                                      |

Sleeping bots sit at the end under "Asleep"; a woken one moves back up.

States: asleep (an SVG avatar sleeps in one of three looks, any other picture is dimmed), awake, working, needs you, unread (dot in front of the avatar, bold name), open decisions (pill); without an avatar a sparkle tile.
