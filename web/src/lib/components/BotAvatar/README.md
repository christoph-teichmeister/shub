# BotAvatar

A bot's round picture (a sparkle when it has none) and, with `badge`, the image of its project as a small badge (only the bot profile sets it). No badge when the project has no image of its own (symbol and letter tiles do not count) or the image fails to load.

| Prop      | Type                      | Default | Notes                                  |
| --------- | ------------------------- | ------- | -------------------------------------- |
| `bot`     | `{ avatar?, projectId? }` |         | The project comes from the app state   |
| `working` | `boolean`                 | `false` | An SVG avatar animates                 |
| `alt`     | `string`                  | `''`    | Set it where no name stands next to it |
| `onload`  | `(e: Event) => void`      |         | Of the avatar picture                  |
| `badge`   | `boolean`                 | `false` | Project image in the corner            |

Size: `--bot-size` on a parent (default 32 px).
