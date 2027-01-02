<script lang="ts">
  import { shownStatus, type Board as Progress, type Session } from '../../../../../shared/api.ts';
  import { STATUS_LABEL, statusLabel } from '../../status.ts';
  import { openReview } from '../../stores/chromePane.svelte.ts';
  import Board from './Board.svelte';
  import IconButton from '../IconButton/IconButton.svelte';
  import Linked from '../Linked/Linked.svelte';
  import Resizer, { savedSize } from '../Resizer/Resizer.svelte';
  import StatusDot from '../StatusDot/StatusDot.svelte';

  interface Props {
    /** The orchestrator's session id: its Chrome pane shows the merge requests. */
    sessionId: string;
    todos: string[];
    crew: Session[];
    board?: Progress | null;
    hrefFor: (s: Session) => string;
    onhide: () => void;
  }
  let { sessionId, todos, crew, board, hrefFor, onhide }: Props = $props();
  let size = $state(savedSize('crew'));

  const sorted = $derived(
    [...crew].sort((a, b) => Number(b.status === 'needs-you') - Number(a.status === 'needs-you')),
  );
</script>

{#snippet link(url: string, label: string)}
  <a href={url} target="_blank" rel="noreferrer" onclick={(e) => openReview(sessionId, url) && e.preventDefault()}
    >{label}</a
  >
{/snippet}

<section class="crew" aria-label="Crew" style:flex-basis={size ? `${size}px` : undefined}>
  <Resizer bind:size key="crew" />
  <div class="bar">
    <h2>Crew</h2>
    <span class="spacer"></span>
    <IconButton label="Hide crew" icon="close" size="xs" tone="muted" onclick={onhide} />
  </div>
  <div class="body">
    <h3>Your turn</h3>
    {#if todos.length}
      <ul class="todos">
        {#each todos as todo, i (i)}
          <li>
            <Linked text={todo} onopen={(url, e) => openReview(sessionId, url) && e.preventDefault()} />
          </li>
        {/each}
      </ul>
    {:else}
      <p class="none">Nothing waits for you</p>
    {/if}
    {#if sorted.length || !board}
      <h3>Sessions</h3>
    {/if}
    {#if sorted.length}
      <ul>
        {#each sorted as s (s.id)}
          <li class="member" class:hot={s.status === 'needs-you'}>
            <StatusDot status={shownStatus(s)} />
            {#if s.remote}
              <span class="name" title={`${s.name} on ${s.remote.machine}`}>{s.name} · {s.remote.machine}</span>
            {:else}
              <a class="name" href={hrefFor(s)} title={s.name}>{s.name}</a>
            {/if}
            <span class="status"
              >{s.remote?.asleep ? 'Asleep' : s.status === 'needs-you' ? STATUS_LABEL[s.status] : statusLabel(s)}</span
            >
            {#if s.links.length}
              <span class="links">
                {#each s.links as l (l.url)}{@render link(l.url, l.label)}{/each}
              </span>
            {/if}
          </li>
        {/each}
      </ul>
    {:else if !board}
      <p class="none">No started sessions are open</p>
    {/if}
    {#if board}
      <Board {board} {link} />
    {/if}
  </div>
</section>

<style>
  .crew {
    position: relative;
    flex: 0 0 320px;
    min-width: 240px;
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-left: var(--hairline) solid var(--line);
    background: var(--panel);
    font-size: var(--text-md);
  }

  .bar {
    flex: none;
    display: flex;
    align-items: center;
    height: var(--size-control);
    padding: 0 var(--space-2-5);
    border-bottom: var(--hairline) solid var(--line);
  }

  h2 {
    margin: 0;
    font-size: var(--text-md);
    font-weight: var(--weight-semibold);
  }

  .spacer {
    flex: 1 1 auto;
  }

  .body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-1) var(--space-2-5) var(--space-3);

    /* A wide panel keeps one centred reading column. */
    padding-inline: max(var(--space-2-5), (100% - 760px) / 2);
  }

  h3 {
    margin: var(--space-3) 0 var(--space-1-5);
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
    text-transform: uppercase;
    letter-spacing: var(--tracking-label);
    color: var(--muted);
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .todos li {
    margin-bottom: var(--space-1-5);
    padding: var(--space-1-5) var(--space-2);
    border-radius: var(--radius-sm);
    background: var(--raised);
    overflow-wrap: anywhere;
  }

  a {
    color: var(--link);
  }

  .member {
    display: grid;
    grid-template-columns: var(--space-3) minmax(0, 1fr) auto;
    align-items: center;
    column-gap: var(--space-2);
    padding: var(--space-1-5) 0;
    border-bottom: var(--hairline) solid var(--line);
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg);
    text-decoration: none;
  }

  .name:hover {
    text-decoration: underline;
  }

  .status,
  .none {
    font-size: var(--text-xs);
    color: var(--muted);
  }

  .hot .status {
    color: var(--status-needs-you);
  }

  .links {
    grid-column: 2 / -1;
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    font-size: var(--text-xs);
  }
</style>
