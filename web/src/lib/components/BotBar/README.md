# BotBar

The line under a bot's chat.

| Prop       | Type         | Note                                                      |
| ---------- | ------------ | --------------------------------------------------------- |
| `onview`   | `() => void` | Desktop: toggle chat / terminal (the phone uses its menu) |
| `terminal` | `boolean`    | The terminal is shown                                     |
| `report`   | `{at, text}` | Unread heartbeat report, shown as plain text above        |
| `onread`   | `() => void` | "Got it" on the report                                    |

States: quiet, unread report. While shown and visible it marks `unread` as seen.
