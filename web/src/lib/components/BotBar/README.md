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

States: quiet, large context, permission question, busy.
