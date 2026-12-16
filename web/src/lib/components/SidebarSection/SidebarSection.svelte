<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { SidebarSectionContent } from '../../../../../shared/api.ts';
  import Icon from '../Icon/Icon.svelte';
  import StatusBadge from '../StatusBadge/StatusBadge.svelte';
  import { store, stored } from '../../stored.ts';

  type Entry = SidebarSectionContent['entries'][number];
  interface Props {
    title: string;
    badge?: SidebarSectionContent['badge'];
    /** Shown instead of `badge` only while collapsed, e.g. sessions that need you in a folded group. */
    collapsedBadge?: SidebarSectionContent['badge'];
    /** Plugin entries; rendered as small rows (link when `url`, button when `action`). */
    entries?: Entry[];
    onentry?: (entry: Entry) => void;
    /** Starts folded until the user opens it (plugin sections: their badge is enough at a glance). */
    defaultCollapsed?: boolean;
    /** Entries as plain navigation rows without a heading or fold; the section badge sits on the first row. */
    flat?: boolean;
    /** Drop target for dragging projects into this group. */
    ondrop?: (e: DragEvent) => void;
    children?: Snippet;
  }
  let {
    title,
    badge,
    collapsedBadge,
    defaultCollapsed = false,
    flat = false,
    entries,
    onentry,
    ondrop,
    children,
  }: Props = $props();
  let over = $state(false);

  // Remembered per browser; storage can be missing or throw (private window).
  const key = $derived(`shub.collapsed.${title}`);
  let collapsed = $state(false);
  $effect(() => {
    const kept = stored(key);
    collapsed = kept === null ? defaultCollapsed : kept === '1';
  });
  const shown = $derived(collapsed ? (collapsedBadge ?? badge) : badge);
  function toggle() {
    collapsed = !collapsed;
    store(key, collapsed === defaultCollapsed ? null : collapsed ? '1' : '0');
  }
</script>

<section
  class="section"
  class:over
  aria-label={title}
  ondragover={ondrop ? (e) => (e.preventDefault(), (over = true)) : undefined}
  ondragleave={() => (over = false)}
  ondrop={ondrop ? (e) => ((over = false), ondrop(e)) : undefined}
>
  {#if !flat}<h2 class="title">
      <button type="button" class="toggle" aria-expanded={!collapsed} onclick={toggle}>
        <Icon name={collapsed ? 'chevron-right' : 'chevron-down'} size="xs" weight={2} />
        <span class="grow">{title}</span>
      </button>
      {#if shown}<StatusBadge text={shown.text} tone={shown.tone} />{/if}
    </h2>{/if}
  {#if entries && (flat || !collapsed)}
    <ul class="entries" class:flat>
      {#each entries as entry, i (entry.id)}
        <li>
          {#if entry.url && !entry.embed}
            <a class="entry {entry.tone ?? 'neutral'}" href={entry.url} target="_blank" rel="noreferrer">
              {#if flat}<Icon name="board" size="sm" />{/if}
              <span class="entry-text">
                <span class="entry-title">{entry.title}</span>
                {#if entry.subtitle}<span class="entry-sub">{entry.subtitle}</span>{/if}
              </span>
              {#if flat && i === 0 && badge}<StatusBadge text={badge.text} tone={badge.tone} />{/if}
            </a>
          {:else}
            <button
              type="button"
              class="entry {entry.tone ?? 'neutral'}"
              disabled={!entry.action && !entry.embed}
              onclick={() => onentry?.(entry)}
            >
              {#if flat}<Icon name="board" size="sm" />{/if}
              <span class="entry-text">
                <span class="entry-title">{entry.title}</span>
                {#if entry.subtitle}<span class="entry-sub">{entry.subtitle}</span>{/if}
              </span>
              {#if flat && i === 0 && badge}<StatusBadge text={badge.text} tone={badge.tone} />{/if}
            </button>
          {/if}
        </li>
      {/each}
      {#if entries.length === 0}<li class="empty">Nothing here</li>{/if}
    </ul>
  {/if}
  {#if !collapsed && children}<div class="body">{@render children()}</div>{/if}
</section>

<style>
  .section {
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
    border-radius: var(--radius-md);
  }

  .over {
    outline: var(--hairline) dashed var(--primary);
  }

  .title {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    margin: 0;
    padding: 0 var(--space-1-5) var(--space-1-5);
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
    letter-spacing: var(--tracking-label);
    text-transform: uppercase;
    color: var(--muted);
  }

  .toggle {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--space-1);
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    letter-spacing: inherit;
    text-transform: inherit;
    text-align: left;
    cursor: pointer;
  }

  .toggle:hover {
    color: var(--fg-2);
  }

  .grow {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .entries {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
  }

  .entry {
    width: 100%;
    display: flex;
    align-items: center;
    gap: var(--space-2-5);
    padding: var(--space-1-5) var(--space-2-5);
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--fg-2);
    font-size: var(--text-md);
    text-align: left;
    text-decoration: none;
    cursor: pointer;
  }

  .entry:disabled {
    cursor: default;
  }

  .entry:hover:not(:disabled) {
    background: var(--raised);
  }

  .entry-text {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
  }

  .entry-sub {
    font-size: var(--text-xs);
    color: var(--muted);
  }

  :where(.entry:hover) .entry-sub {
    color: var(--fg-2);
  }

  .needs-you {
    background: var(--status-needs-you-bg);
    color: var(--status-needs-you-fg);
  }

  .needs-you .entry-sub {
    color: var(--status-needs-you);
  }

  .working .entry-sub {
    color: var(--status-working);
  }

  .done .entry-sub {
    color: var(--status-your-turn);
  }

  /* A flat row is navigation, not an alert: the badge carries the urgency, the row stays calm. */
  .entries :global(svg) {
    flex: none;
    color: var(--muted);
  }

  .flat .needs-you {
    background: transparent;
    color: var(--fg-2);
  }

  .flat .needs-you:hover {
    background: var(--raised);
  }

  .flat .needs-you .entry-sub {
    color: var(--muted);
  }

  .empty {
    padding: var(--space-1) var(--space-2-5);
    font-size: var(--text-sm);
    color: var(--muted);
  }

  .body {
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
  }
</style>
