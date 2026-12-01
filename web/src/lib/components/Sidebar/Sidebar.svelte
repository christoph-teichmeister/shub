<script lang="ts">
  import type { Snippet } from 'svelte';
  import Resizer from '../Resizer/Resizer.svelte';
  import IconButton from '../IconButton/IconButton.svelte';

  interface Props {
    header: Snippet;
    children: Snippet;
    footer?: Snippet;
    /** Icons shown in the slim rail while collapsed (projects, groups). */
    rail?: Snippet;
    /** Folded to a slim rail that shows the toggle and `rail`. */
    collapsed?: boolean;
    /** Shows the toggle button in the top right corner; the first header row leaves room for it. */
    ontoggle?: () => void;
    /** Width in px the user dragged to (bindable); null = default. Omit to keep the width fixed. */
    size?: number | null;
  }
  let { header, children, footer, rail, collapsed = false, ontoggle, size = $bindable(null) }: Props = $props();
</script>

<nav class="sidebar" class:collapsed style:--sidebar-w={size === null ? null : `${size}px`} aria-label="Projects">
  {#if ontoggle}
    <span class="toggle">
      <IconButton
        label="{collapsed ? 'Show' : 'Hide'} sidebar (Alt B)"
        icon="sidebar"
        size="md"
        tone="muted"
        onclick={ontoggle}
      />
    </span>
  {/if}
  {#if collapsed && rail}<div class="rail">{@render rail()}</div>{/if}
  <div class="content" inert={collapsed}>
    <div class="header">{@render header()}</div>
    <div class="scroll">{@render children()}</div>
    {#if footer}<div class="footer">{@render footer()}</div>{/if}
  </div>
  {#if !collapsed && ontoggle}<Resizer bind:size key="sidebar" edge="end" min={260} rest={400} />{/if}
</nav>

<style>
  .sidebar {
    --rail: calc(var(--size-control) + 2 * var(--space-3));
    --sidebar-w: var(--size-sidebar);

    position: relative;
    flex: 0 0 var(--sidebar-w);
    min-width: var(--size-sidebar-min);
    display: flex;
    padding: var(--space-4) var(--space-3);
    background: var(--panel);
    border-right: var(--hairline) solid var(--line);
    overflow: hidden;
    transition:
      flex-basis var(--duration-base) var(--ease-standard),
      min-width var(--duration-base) var(--ease-standard);
  }

  /* No easing while the edge is dragged. */
  .sidebar:has(:global(.resizer.dragging)) {
    transition: none;
  }

  .collapsed {
    flex-basis: var(--rail);
    min-width: var(--rail);
  }

  .toggle {
    position: absolute;
    top: var(--space-4);
    right: var(--space-3);
    z-index: 1;
  }

  .rail {
    position: absolute;
    inset: calc(var(--space-4) + var(--size-control) + var(--space-3)) 0 var(--space-4);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-1);
    overflow-y: auto;
    scrollbar-width: none;
  }

  /* Fixed width, so the content is clipped while the sidebar folds instead of reflowing. */
  .content {
    flex: none;
    width: calc(var(--sidebar-w) - 2 * var(--space-3));
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    transition:
      opacity var(--duration-base) var(--ease-standard),
      visibility 0s;
  }

  .collapsed .content {
    opacity: 0;
    visibility: hidden;
    transition:
      opacity var(--duration-base) var(--ease-standard),
      visibility 0s var(--duration-base);
  }

  .header {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }

  .footer {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
</style>
