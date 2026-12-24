# BotAvatar

A bot's round picture (a sparkle when it has none) with the image of its project as a small badge. No badge when the project has no image of its own (symbol and letter tiles do not count) or the image fails to load.

| Prop      | Type                      | Default | Notes                                  |
| --------- | ------------------------- | ------- | -------------------------------------- |
| `bot`     | `{ avatar?, projectId? }` |         | The project comes from the app state   |
| `working` | `boolean`                 | `false` | An SVG avatar animates                 |
| `alt`     | `string`                  | `''`    | Set it where no name stands next to it |
| `onload`  | `(e: Event) => void`      |         | Of the avatar picture                  |

Size: `--bot-size` on a parent (default 32 px). Places at 22 px and below (session rows, tab bar, sidebar rail) keep a plain picture: a badge there is a 9 px smudge.
