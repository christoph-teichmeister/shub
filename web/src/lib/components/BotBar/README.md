# BotBar

The line under a bot's chat.

| Prop         | Type         | Note                                                      |
| ------------ | ------------ | --------------------------------------------------------- |
| `large`      | `boolean`    | Context large: notice, "Fresh start" becomes primary      |
| `permission` | `string`     | What Claude asks for; wins over the context notice        |
| `busy`       | `boolean`    | Disables "Fresh start" while the bot works                |
| `onfresh`    | `() => void` | Fresh start                                               |
| `onview`     | `() => void` | Desktop: toggle chat / terminal (the phone uses its menu) |
| `terminal`   | `boolean`    | The terminal is shown                                     |
| `report`     | `{at, text}` | Unread heartbeat report, shown as plain text above        |
| `onread`     | `() => void` | "Got it" on the report                                    |

States: quiet, large context, permission question, busy, unread report. While shown and visible it marks `unread` as seen.
