<script lang="ts">
  import type { Board, Session } from '../../../../../shared/api.ts';
  import { STATUS_LABEL, statusLabel } from '../../status.ts';
  import { openReview } from '../../stores/chromePane.svelte.ts';
  import IconButton from '../IconButton/IconButton.svelte';
  import Resizer, { savedSize } from '../Resizer/Resizer.svelte';
  import StatusDot from '../StatusDot/StatusDot.svelte';

  interface Props {
    /** The orchestrator's session id: its Chrome pane shows the merge requests. */
    sessionId: string;
    todos: string[];
    crew: Session[];
    board?: Board | null;
    hrefFor: (s: Session) => string;
    onhide: () => void;
  }
  let { sessionId, todos, crew, board, hrefFor, onhide }: Props = $props();
  let size = $state(savedSize('crew'));

  // Text and http(s) links in turns: odd parts are the links. Trailing punctuation stays text.
  const parts = (text: string) => text.split(/(https?:\/\/[^\s<>]*[^\s<>.,;:!?)\]'"])/);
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
            {#each parts(todo) as part, j (j)}{#if j % 2}{@render link(part, part)}{:else}{part}{/if}{/each}
          </li>
        {/each}
      </ul>
    {:else}
      <p class="none">Nothing waits for you</p>
    {/if}
    <h3>Sessions</h3>
    {#if sorted.length}
      <ul>
        {#each sorted as s (s.id)}
          <li class="member" class:hot={s.status === 'needs-you'}>
            <StatusDot status={s.status} />
            <a class="name" href={hrefFor(s)} title={s.name}>{s.name}</a>
            <span class="status">{s.status === 'needs-you' ? STATUS_LABEL[s.status] : statusLabel(s)}</span>
            {#if s.links.length}
              <span class="links">
                {#each s.links as l (l.url)}{@render link(l.url, l.label)}{/each}
              </span>
            {/if}
          </li>
        {/each}
      </ul>
    {:else}
      <p class="none">No started sessions are open</p>
    {/if}
    {#if board}
      {#if board.stages.length}
        <p class="none">Stages: {board.stages.join(', ')}</p>
      {/if}
      {#each board.groups as group, g (g)}
        <h3>{group.title}</h3>
        <ul>
          {#each group.items as item, i (i)}
            <li class="item">
              <span
                >{#if item.url}{@render link(item.url, item.title)}{:else}{item.title}{/if}</span
              >
              {#if item.stage !== undefined}
                <span class="dots" role="img" aria-label="Stage {item.stage} of {board.stages.length}">
                  {#each board.stages as stage, n (n)}<i class:reached={n < item.stage} title={stage}></i>{/each}
                </span>
              {/if}
              {#if item.status}<span class="status">{item.status}</span>{/if}
            </li>
          {/each}
        </ul>
      {/each}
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

  .item {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: var(--space-2);
    padding: var(--space-1-5) 0;
    border-bottom: var(--hairline) solid var(--line);
  }

  .item > :first-child {
    flex: 1 1 100%;
    overflow-wrap: anywhere;
  }

  .dots {
    display: flex;
    gap: var(--space-1);
  }

  .dots i {
    width: var(--space-1-5);
    height: var(--space-1-5);
    border-radius: 50%;
    background: var(--line);
  }

  .dots i.reached {
    background: var(--link);
  }

  .links {
    grid-column: 2 / -1;
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    font-size: var(--text-xs);
  }
</style>
