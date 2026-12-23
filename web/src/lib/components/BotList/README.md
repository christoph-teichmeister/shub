# BotList

The bots with avatar and status, in the desktop sidebar and on the phone overview. A click opens (and wakes) the bot.

| Prop     | Type                                                  | Note                         |
| -------- | ----------------------------------------------------- | ---------------------------- |
| `bots`   | `{ bot: Bot; state: BotState; selected?: boolean }[]` | `selected`: its chat is open |
| `onopen` | `(bot: Bot) => void`                                  |                              |

States: asleep (avatar dimmed), awake, working, needs you, unread (dot, bold name); without an avatar a sparkle tile.
