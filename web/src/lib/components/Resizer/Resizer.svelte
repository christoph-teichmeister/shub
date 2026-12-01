<script module lang="ts">
  import { stored, store } from '../../stored.ts';

  /** The size the user dragged this pane to (px), or null for its default. Per browser, same for every session. */
  export function savedSize(key: string, ratio = false): number | null {
    const n = Number(stored(`shub.size.${key}`));
    // A ratio pane keeps a 0..1 fraction; an old px value (> 1) is dropped so it opens at its default.
    return Number.isFinite(n) && n > 0 && (!ratio || n <= 1) ? n : null;
  }
</script>

<script lang="ts">
  let {
    size = $bindable(null),
    key,
    axis = 'x',
    edge = 'start',
    min = 240,
    rest = 240,
    ratio = false,
  }: {
    size: number | null;
    /** Storage key: the size is kept as `shub.size.<key>`. */
    key: string;
    /** `x`: a pane on the right, dragged by its left edge (width). `y`: a pane at the bottom, dragged by its top edge (height). */
    axis?: 'x' | 'y';
    /** `end` (axis `x`): a pane on the left, dragged by its right edge. */
    edge?: 'start' | 'end';
    min?: number;
    /** Room that stays for the rest of the layout. */
    rest?: number;
    /** `size` is a 0..1 fraction of the container instead of px, so the pane keeps its share when the window changes. */
    ratio?: boolean;
  } = $props();

  let bar = $state<HTMLDivElement>();
  let dragging = $state(false);
  const sign = $derived(axis === 'x' && edge === 'end' ? -1 : 1);
  const extent = (r: DOMRect) => (axis === 'x' ? r.width : r.height);

  // The pane (this bar's parent) may grow until `rest` is left of its container.
  function limits(): { now: number; max: number } {
    const pane = bar!.parentElement!;
    const room = extent(pane.parentElement!.getBoundingClientRect());
    return { now: extent(pane.getBoundingClientRect()), max: Math.max(min, room - rest) };
  }

  const clamp = (v: number, max: number) => {
    const px = Math.round(Math.min(max, Math.max(min, v)));
    return ratio ? Math.round((px / room()) * 1e4) / 1e4 : px;
  };
  const room = () => extent(bar!.parentElement!.parentElement!.getBoundingClientRect());

  function down(e: PointerEvent) {
    if (e.button !== 0 || !bar) return;
    e.preventDefault();
    const from = axis === 'x' ? e.clientX : e.clientY;
    const { now, max } = limits();
    dragging = true;
    bar.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => (size = clamp(now + sign * (from - (axis === 'x' ? m.clientX : m.clientY)), max));
    const end = () => {
      dragging = false;
      bar?.removeEventListener('pointermove', move);
      for (const t of ['pointerup', 'pointercancel']) bar?.removeEventListener(t, end);
      store(`shub.size.${key}`, size === null ? null : String(size));
    };
    bar.addEventListener('pointermove', move);
    for (const t of ['pointerup', 'pointercancel']) bar.addEventListener(t, end);
  }

  function reset() {
    size = null;
    store(`shub.size.${key}`, null);
  }

  // Arrow keys move the edge too (the bar is a focusable separator).
  function keydown(e: KeyboardEvent) {
    const [grow, shrink] =
      axis === 'y'
        ? ['ArrowUp', 'ArrowDown']
        : edge === 'end'
          ? ['ArrowRight', 'ArrowLeft']
          : ['ArrowLeft', 'ArrowRight'];
    if (e.key !== grow && e.key !== shrink) return;
    e.preventDefault();
    const { now, max } = limits();
    size = clamp(now + (e.key === grow ? 24 : -24), max);
    store(`shub.size.${key}`, String(size));
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  bind:this={bar}
  class="resizer {axis}"
  class:end={edge === 'end'}
  class:dragging
  role="separator"
  aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
  aria-label="Resize pane (double-click resets)"
  aria-valuenow={size ?? undefined}
  tabindex="0"
  onpointerdown={down}
  ondblclick={reset}
  onkeydown={keydown}
></div>

<style>
  .resizer {
    position: absolute;
    z-index: 5;
    touch-action: none;
  }

  .resizer.x {
    top: 0;
    bottom: 0;
    left: -3px;
    width: 7px;
    cursor: col-resize;
  }

  /* Inside the pane's edge: a sidebar clips what sticks out. */
  .resizer.x.end {
    left: auto;
    right: 0;
  }

  .resizer.y {
    left: 0;
    right: 0;
    top: -3px;
    height: 7px;
    cursor: row-resize;
  }

  .resizer:hover,
  .resizer.dragging,
  .resizer:focus-visible {
    background: var(--primary);
    opacity: 0.5;
    outline: none;
  }
</style>
