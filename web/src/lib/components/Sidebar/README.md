# Sidebar

The project navigation column (`<nav aria-label="Projects">`): fixed header, scrolling middle, footer.

| Prop        | Type                        | Notes                                                                     |
| ----------- | --------------------------- | ------------------------------------------------------------------------- |
| `header`    | snippet                     | Wordmark, search, Global Claude                                           |
| `children`  | snippet                     | Plugin sections and project groups                                        |
| `footer`    | snippet                     | Dormant hint, shortcut hints, user chip                                   |
| `rail`      | snippet                     | Everything the open sidebar shows, as icons, while collapsed              |
| `collapsed` | `boolean`                   | Folds to a slim rail (animated width)                                     |
| `ontoggle`  | `() => void`                | Shows the hide/show button top right                                      |
| `size`      | `number \| null` (bindable) | Dragged width in px; shows a drag bar on the right edge (with `ontoggle`) |
