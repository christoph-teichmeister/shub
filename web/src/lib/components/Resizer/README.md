# Resizer

Drag handle on the inner edge of a side or bottom pane. Put it inside the pane (the pane needs `position: relative`), bind `size` and apply it as the pane's `flex-basis`:

```svelte
<script>
  import Resizer, { savedSize } from '../Resizer/Resizer.svelte';
  let size = $state(savedSize('chrome', true));
</script>

<section style:flex-basis={size ? `${size * 100}%` : undefined}>
  <Resizer bind:size key="chrome" ratio />
  ...
</section>
```

Drag, or focus it and use the arrow keys; double-click resets to the pane's default. The size is clamped between `min` and the container minus `rest`, and kept in localStorage `shub.size.<key>` (per browser, same for every session).

| Prop    | Type                    | Default | Meaning                                                                                             |
| ------- | ----------------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `size`  | `number \| null` (bind) |         | px, null = default                                                                                  |
| `key`   | `string`                |         | storage key                                                                                         |
| `axis`  | `'x' \| 'y'`            | `'x'`   | `x`: right pane, width. `y`: bottom pane, height                                                    |
| `min`   | `number`                | 240     | smallest size                                                                                       |
| `rest`  | `number`                | 240     | room that stays for the rest of the layout                                                          |
| `ratio` | `boolean`               | false   | `size` is a 0..1 share of the container, not px, so the pane scales with the window (Chrome, Notes) |

`edge="end"` is for a pane on the left (the bar sits on its right edge), e.g. the sidebar.
