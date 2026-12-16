<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { ResolvedIcon, Session } from '../../../../../shared/api.ts';
  import {
    dropZone,
    equalize,
    moveToEdge,
    rects,
    resize,
    setSizes,
    swap,
    type Layout,
    type Rect,
  } from '../../overview.ts';
  import { idleWithAgents, STATUS_LABEL } from '../../status.ts';
  import ProjectIcon from '../ProjectIcon/ProjectIcon.svelte';
  import IconButton from '../IconButton/IconButton.svelte';
  import Menu, { type MenuItem } from '../Menu/Menu.svelte';
  import StatusDot from '../StatusDot/StatusDot.svelte';

  interface Props {
    /** Up to `limit` sessions (four by default); more are ignored. */
    sessions: Session[];
    /** More than four panes: the overview. */
    limit?: number;
    /** Fixed column count (rows follow); without it 1, 2, 3 or 2 x 2 as before. */
    columns?: number;
    selectedId?: string | null;
    onselect?: (id: string) => void;
    /** Adds a minimize button to each header: the pane closes, the session keeps running. */
    onminimize?: (id: string) => void;
    /** Project name and accent colour of a session: shown as a chip and a colour strip in its header. */
    projectOf?: (s: Session) => { name: string; accent?: string; resolvedIcon?: ResolvedIcon } | undefined;
    /** Extra header content per pane (e.g. Allow/Deny), shown before the minimize button. */
    actions?: Snippet<[Session]>;
    /** Adds an Open link (to the session's normal view) to each header. */
    hrefFor?: (s: Session) => string;
    /** Adds a maximize button (and double-click on the title) to each header; Esc is left to the terminal. */
    maximizable?: boolean;
    /** The maximized pane's session id (bindable), so the parent can move it, e.g. with the keyboard. */
    maximizedId?: string | null;
    /** Replaces the in-grid maximize: the button and the title double-click call this instead (e.g. to open the normal view). */
    onmaximize?: (id: string) => void;
    /** Free-tiling layout (leaves are session ids): nested boxes with drag bars instead of the grid. Ignored while a pane
     *  is maximized. Without it the grid renders as before. */
    layout?: Layout | null;
    /** The layout after a bar was dragged (or double-clicked to equalize). */
    onlayout?: (layout: Layout) => void;
    /** Empty panes for sessions that are about to start: their ids are leaves of `layout`, so the grid already makes room. */
    ghosts?: { id: string; label: string; accent?: string }[];
    /** A `⋯` menu per header with these items; it replaces the Open and Maximize icons (put them in the items); the Minimize `−` stays next to it. */
    menuItems?: (s: Session) => MenuItem[];
    onmenu?: (s: Session, id: string) => void;
    /** Pane body, usually a compact TerminalView. */
    pane: Snippet<[Session]>;
  }
  let {
    sessions,
    limit = 4,
    columns,
    selectedId = null,
    onselect,
    onminimize,
    projectOf,
    actions,
    menuItems,
    onmenu,
    hrefFor,
    maximizable = false,
    maximizedId = $bindable(null),
    onmaximize,
    layout = null,
    onlayout,
    ghosts = [],
    pane,
  }: Props = $props();
  // The maximized pane fills the grid; the others unmount (their sessions keep running, the terminals reattach on restore).
  const all = $derived(sessions.slice(0, limit));
  const shown = $derived(all.filter((s) => (!maximizedId || s.id === maximizedId) && (!place || place.has(s.id))));
  const tree = $derived(layout && !maximizedId ? layout : null);
  const byId = $derived(new Map(all.map((s) => [s.id, s])));
  // Tree mode: ONE flat keyed list of panes placed from rects(tree), so a pane never remounts when the tree changes shape.
  const place = $derived(tree ? rects(tree) : null);
  type Bar = {
    path: number[];
    index: number;
    row: boolean;
    sizes: number[];
    x: number;
    y: number;
    w: number;
    h: number;
  };
  // The drag bars as an overlay: (x, y) is the centre line of the divider, (w, h) the extent of its split.
  function barsOf(t: Layout, box: Rect, path: number[], out: Bar[] = []): Bar[] {
    if (typeof t === 'string') return out;
    const row = t.dir === 'row';
    let at = 0;
    t.children.forEach((c, i) => {
      const s = t.sizes[i];
      const r = row ? { ...box, x: box.x + at * box.w, w: box.w * s } : { ...box, y: box.y + at * box.h, h: box.h * s };
      if (i) out.push({ path, index: i - 1, row, sizes: t.sizes, x: r.x, y: r.y, w: box.w, h: box.h });
      barsOf(c, r, [...path, i], out);
      at += s;
    });
    return out;
  }
  const bars = $derived(tree ? barsOf(tree, { x: 0, y: 0, w: 1, h: 1 }, []) : []);
  // Drags a bar: the pointer's distance from where it went down is a ratio of the split's extent, applied to the split's
  // sizes as they were then but to the latest tree, so the divider follows the pointer exactly.
  function drag(e: PointerEvent, b: Bar) {
    if (!tree || e.button) return;
    const el = e.currentTarget as HTMLElement;
    const area = el.parentElement!;
    const pad = parseFloat(getComputedStyle(area).paddingLeft) || 0;
    const rect = area.getBoundingClientRect();
    const span = ((b.row ? rect.width : rect.height) - 2 * pad) * (b.row ? b.w : b.h);
    const from = b.row ? e.clientX : e.clientY;
    const stop = new AbortController();
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    el.addEventListener(
      'pointermove',
      (m) =>
        span > 0 &&
        tree &&
        onlayout?.(
          resize(setSizes(tree, b.path, b.sizes), b.path, b.index, ((b.row ? m.clientX : m.clientY) - from) / span),
        ),
      { signal: stop.signal },
    );
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
      el.addEventListener(type, () => stop.abort(), { signal: stop.signal });
  }
  // Header drag: past 5px the title starts moving its pane; over another pane the edge band moves it there, the middle
  // swaps. A drag that never passed the threshold stays a plain click.
  type Over = { id: string; zone: ReturnType<typeof dropZone> };
  let dragging = $state<{ id: string; over: Over | null } | null>(null);
  let wasDrag = false;
  function grab(e: PointerEvent, id: string) {
    wasDrag = false;
    if (!tree || e.button) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const stop = new AbortController();
    const at = (m: PointerEvent): Over | null => {
      const el = document.elementFromPoint(m.clientX, m.clientY)?.closest<HTMLElement>('[data-pane]');
      const to = el?.dataset.pane;
      if (!el || !to || to === id) return null;
      const r = el.getBoundingClientRect();
      return { id: to, zone: dropZone((m.clientX - r.left) / r.width, (m.clientY - r.top) / r.height) };
    };
    addEventListener(
      'pointermove',
      (m) => {
        if (!dragging && Math.hypot(m.clientX - x0, m.clientY - y0) < 5) return;
        wasDrag = true;
        m.preventDefault();
        dragging = { id, over: at(m) };
      },
      { signal: stop.signal },
    );
    const end = (m: PointerEvent) => {
      stop.abort();
      const over = dragging && m.type === 'pointerup' ? at(m) : null;
      dragging = null;
      if (!over || !tree) return;
      onlayout?.(over.zone === 'center' ? swap(tree, id, over.id) : moveToEdge(tree, id, over.id, over.zone));
    };
    addEventListener('pointerup', end, { signal: stop.signal });
    addEventListener('pointercancel', end, { signal: stop.signal });
  }
  let menu = $state<{ s: Session; x: number; y: number } | null>(null);
  const toggleMax = (id: string) => (onmaximize ? onmaximize(id) : (maximizedId = maximizedId === id ? null : id));
  $effect(() => {
    if (maximizedId && !all.some((s) => s.id === maximizedId)) maximizedId = null;
  });
</script>

{#snippet cell(session: Session, i: number)}
  {@const proj = projectOf?.(session)}
  <section
    class="pane {session.status}"
    class:selected={session.id === selectedId}
    aria-label={session.name}
    data-pane={session.id}
    class:dragged={dragging?.id === session.id}
    style:--accent={proj?.accent}
    style:--x={place?.get(session.id)?.x}
    style:--y={place?.get(session.id)?.y}
    style:--w={place?.get(session.id)?.w}
    style:--h={place?.get(session.id)?.h}
    style:grid-column={!tree && columns && !maximizedId && i === shown.length - 1 && shown.length % columns
      ? `span ${columns - (shown.length % columns) + 1}`
      : undefined}
    onfocusin={() => onselect?.(session.id)}
  >
    <div class="head" class:accented={proj?.accent}>
      <button
        type="button"
        class="title"
        onpointerdown={(e) => grab(e, session.id)}
        onclick={() => {
          if (!wasDrag) onselect?.(session.id);
          wasDrag = false;
        }}
        ondblclick={() => maximizable && !wasDrag && toggleMax(session.id)}
      >
        <StatusDot status={session.status} idle={idleWithAgents(session)} />
        {#if proj?.resolvedIcon}<ProjectIcon icon={proj.resolvedIcon} name={proj.name} size="sm" />{/if}
        <span class="name">{session.name}</span>
        {#if proj}<span class="chip">{proj.name}</span>{/if}
        <span class="status">{STATUS_LABEL[session.status]}</span>
      </button>
      {@render actions?.(session)}
      {#if onminimize && !maximizedId}
        <IconButton label="Minimize (keeps running)" icon="minus" size="xs" onclick={() => onminimize(session.id)} />
      {/if}
      {#if menuItems}
        <IconButton
          label="More"
          icon="more"
          size="xs"
          onclick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            menu = { s: session, x: r.left, y: r.bottom };
          }}
        />
      {/if}
      {#if hrefFor && !menuItems}
        <IconButton label="Open full size" icon="open" size="xs" href={hrefFor(session)} />
      {/if}
      {#if maximizable && !menuItems}
        <IconButton
          label={maximizedId ? 'Restore' : onmaximize ? 'Open full size' : 'Maximize'}
          icon={maximizedId ? 'restore' : 'maximize'}
          size="xs"
          onclick={() => toggleMax(session.id)}
        />
      {/if}
    </div>
    <div class="body">{@render pane(session)}</div>
    {#if dragging?.over?.id === session.id}<div class="drop {dragging.over.zone}"></div>{/if}
  </section>
{/snippet}

{#if menu && menuItems}
  <Menu
    label="{menu.s.name} menu"
    items={menuItems(menu.s)}
    x={menu.x}
    y={menu.y}
    onselect={(id) => menu && onmenu?.(menu.s, id)}
    onclose={() => (menu = null)}
  />
{/if}

<div
  class="grid {tree ? 'free' : maximizedId ? 'n1' : columns ? 'cols' : `n${shown.length}`}"
  class:reserving={ghosts.length > 0}
  style:--cols={columns}
  style:--rows={columns ? Math.ceil(shown.length / columns) : undefined}
>
  {#each shown as session, i (session.id)}
    {@render cell(session, i)}
  {/each}
  {#each ghosts as g (g.id)}
    {#if place?.has(g.id)}
      <section
        class="pane ghost"
        aria-label="Starting {g.label}"
        style:--accent={g.accent}
        style:--x={place.get(g.id)?.x}
        style:--y={place.get(g.id)?.y}
        style:--w={place.get(g.id)?.w}
        style:--h={place.get(g.id)?.h}
      >
        <span class="soon">Starting {g.label}…</span>
      </section>
    {/if}
  {/each}
  {#each bars as b (b.path.join() + ':' + b.index)}
    <div
      class="bar"
      class:row={b.row}
      role="separator"
      aria-orientation={b.row ? 'vertical' : 'horizontal'}
      title="Drag to resize, double-click to equalize"
      style:--x={b.x}
      style:--y={b.y}
      style:--w={b.w}
      style:--h={b.h}
      onpointerdown={(e) => drag(e, b)}
      ondblclick={() => onlayout?.(equalize(tree!, b.path))}
    ></div>
  {/each}
</div>

<style>
  .grid {
    flex: 1 1 auto;
    min-height: 0;
    display: grid;
    gap: var(--space-2);
    padding: var(--space-2);
    background: var(--panel);
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-template-rows: repeat(2, minmax(0, 1fr));
  }

  .cols {
    grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
    grid-template-rows: repeat(var(--rows), minmax(0, 1fr));
  }

  .n1 {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
  }

  .n2 {
    grid-template-rows: minmax(0, 1fr);
  }

  /* Free layout: absolute panes and bars placed by the fractions --x --y --w --h of the padded area. */
  .free {
    display: block;
    position: relative;

    --area-w: calc(100% - 2 * var(--space-2));
    --area-h: calc(100% - 2 * var(--space-2));
    --g: 3px; /* half a bar */
  }

  .bar {
    position: absolute;
    touch-action: none;
    border-radius: var(--radius-pill);
  }

  .bar:hover,
  .bar:active {
    background: var(--primary);
  }

  .bar.row {
    left: calc(var(--space-2) + var(--area-w) * var(--x) - var(--g));
    top: calc(var(--space-2) + var(--area-h) * var(--y));
    width: calc(2 * var(--g));
    height: calc(var(--area-h) * var(--h));
    cursor: col-resize;
  }

  .bar:not(.row) {
    left: calc(var(--space-2) + var(--area-w) * var(--x));
    top: calc(var(--space-2) + var(--area-h) * var(--y) - var(--g));
    width: calc(var(--area-w) * var(--w));
    height: calc(2 * var(--g));
    cursor: row-resize;
  }

  .pane {
    position: relative;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: var(--hairline) solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--term-bg);
    animation: pane-in var(--duration-base) ease-out;
  }

  .free > .pane {
    position: absolute;
    left: calc(var(--space-2) + var(--area-w) * var(--x) + var(--g));
    top: calc(var(--space-2) + var(--area-h) * var(--y) + var(--g));
    width: calc(var(--area-w) * var(--w) - 2 * var(--g));
    height: calc(var(--area-h) * var(--h) - 2 * var(--g));
  }

  @keyframes pane-in {
    from {
      opacity: 0;
      transform: scale(0.97);
    }
  }

  .ghost {
    align-items: center;
    justify-content: center;
    border-style: dashed;
    border-color: var(--accent, var(--primary));
    background: color-mix(in srgb, var(--accent, var(--primary)) 8%, var(--term-bg));
  }

  .soon {
    color: var(--muted);
    font-size: var(--text-sm);
    animation: soon var(--duration-blink) ease-in-out infinite alternate;
  }

  @keyframes soon {
    to {
      opacity: 0.4;
    }
  }

  /* The grid makes room for a session that is starting: the panes glide to their new rectangles, the new one fades in. */
  .reserving.free > .pane {
    transition:
      left var(--duration-slow) ease,
      top var(--duration-slow) ease,
      width var(--duration-slow) ease,
      height var(--duration-slow) ease;
  }

  .n3 .pane:first-child {
    grid-row: span 2;
  }

  .pane.dragged {
    opacity: 0.5;
  }

  /* Where the dragged pane would land: the half it would take, or the whole pane for a swap. */
  .drop {
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: color-mix(in srgb, var(--primary) 25%, transparent);
    border: var(--ring) solid var(--primary);
    border-radius: var(--radius-lg);
  }

  .drop.left {
    right: 50%;
  }

  .drop.right {
    left: 50%;
  }

  .drop.top {
    bottom: 50%;
  }

  .drop.bottom {
    top: 50%;
  }

  .pane.selected {
    border: var(--ring) solid var(--primary);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--primary) 25%, transparent);
  }

  /* Needs you wins the frame; the primary glow stays so the selected pane is still visible. */
  .pane.selected.needs-you {
    border-color: var(--status-needs-you);
  }

  .head.accented {
    border-left: 3px solid var(--accent);
  }

  .chip {
    flex: none;
    max-width: 10rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 0 var(--space-2);
    border: var(--hairline) solid var(--line);
    border-radius: var(--radius-pill);
    font-size: var(--text-xs);
    color: var(--muted);
  }

  .pane.needs-you {
    border: var(--ring) solid var(--status-needs-you);
  }

  .head {
    container-type: inline-size;
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    height: var(--size-tab);
    padding: 0 var(--space-3);
    background: var(--panel);
    color: var(--fg-2);
  }

  .title {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    height: 100%;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    touch-action: none;
  }

  .pane.dragged,
  :global(body:has(.dragged)) {
    user-select: none;
  }

  .needs-you .head {
    background: var(--status-needs-you-bg);
    color: var(--status-needs-you-fg);
  }

  .name {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: var(--weight-medium);
  }

  /* Narrow panes drop the project chip first, then the status word (the dot still shows it). */
  @container (max-width: 30rem) {
    .chip {
      display: none;
    }
  }

  @container (max-width: 20rem) {
    .status {
      display: none;
    }
  }

  .status {
    flex: none;
    white-space: nowrap;
    font-size: var(--text-sm);
    color: var(--muted);
  }

  .needs-you .status {
    color: var(--status-needs-you);
  }

  .working .status {
    color: var(--status-working);
  }

  .your-turn .status {
    color: var(--status-your-turn);
  }

  .body {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
  }
</style>
