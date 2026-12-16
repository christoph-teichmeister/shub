# ProjectRow

A project in the sidebar: a fold chevron on the left (only with sessions), the project icon, and two lines: the name, and below it a meta line with the status (`2 need you`, `1 working`; only while folded, unfolded the session rows show it) or the Active-group countdown, and, while folded, the session count. Right-click opens the project menu (`onmenu`). On hover / keyboard focus the buttons "open remote" (when `project.remoteUrl` is set, new tab), "+ new session" and "settings" appear on the right edge; the row makes room for them and the session count gives way. Draggable for reordering when `ondragstart` is set. The fold state is remembered per project in `localStorage`, `shub.collapsed.project.<id>`.

| Prop           | Type                      | Notes                                                                 |
| -------------- | ------------------------- | --------------------------------------------------------------------- |
| `project`      | `ProjectView`             |                                                                       |
| `sessions`     | `Session[]`               | Drives the badge                                                      |
| `href`         | `string`                  | Opens the project                                                     |
| `settingsHref` | `string`                  |                                                                       |
| `selected`     | `boolean`                 |                                                                       |
| `onnewsession` | `() => void`              |                                                                       |
| `ondragstart`  | `(e: DragEvent) => void`  | Enables dragging                                                      |
| `ondrop`       | `(e: DragEvent) => void`  | Dropping another project here                                         |
| `onmenu`       | `(e: MouseEvent) => void` | Right-click: project menu                                             |
| `countdown`    | `string`                  | Active group grace, e.g. "9:41"; replaces the status in the meta line |
| `dimmed`       | `boolean`                 | Minimized and parked: name and sessions at 0.75                       |
| `pulse`        | `boolean`                 | One short highlight after landing in that zone                        |
| `hold`         | `boolean`                 | Gliding up out of the minimized zone: rows open after it landed       |
| `children`     | snippet                   | `SessionRow`s under the project                                       |

States: idle, folded, selected, needs-you badge, working badge, hover (buttons), drag-over, missing (`project.missing`: the folder is not on this machine; dimmed, path as tooltip, no "+ new session").
