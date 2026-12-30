<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { Board, BoardItem, BoardState } from '../../../../../shared/api.ts';
  import Linked from '../Linked/Linked.svelte';

  interface Props {
    board: Board;
    link: Snippet<[string, string]>;
  }
  let { board, link }: Props = $props();

  const NAME: Record<BoardState, string> = {
    wait: 'Waiting',
    work: 'In progress',
    test: 'In test',
    done: 'Done',
    open: 'Open',
  };
  const stateOf = (i: BoardItem): BoardState =>
    i.state ?? (!i.stage ? 'open' : i.stage === board.stages.length ? 'done' : 'work');
  // "#12 Fix date" links only the "#12", the rest reads as text.
  const ref = (title: string) => /^([#!]\d+)(\s.*)$/.exec(title);

  const all = $derived(board.groups.flatMap((g) => g.items));
  const counts = $derived(
    (['done', 'test', 'work', 'wait', 'open'] as const)
      .map((state) => ({ state, n: all.filter((i) => stateOf(i) === state).length }))
      .filter((c) => c.n),
  );
  const now = $derived([...all.filter((i) => stateOf(i) === 'wait'), ...all.filter((i) => stateOf(i) === 'work')]);
</script>

{#snippet title(item: BoardItem)}
  {@const lead = ref(item.title)}
  {#if item.url && lead}{@render link(item.url, lead[1]!)}{lead[2]}{:else if item.url}{@render link(
      item.url,
      item.title,
    )}{:else}<Linked text={item.title} />{/if}
{/snippet}

<div class="board">
  <div class="total" aria-hidden="true">
    {#each counts as c (c.state)}
      {#if c.state !== 'open'}<i class={c.state} style:width="{(100 * c.n) / all.length}%"></i>{/if}
    {/each}
  </div>
  <ul class="legend">
    {#each counts as c (c.state)}
      <li><i class={c.state}></i>{c.n} {NAME[c.state]}</li>
    {/each}
  </ul>

  {#if now.length}
    <h3>Now</h3>
    <ul>
      {#each now as item, i (i)}
        <li class="now {stateOf(item)}">
          {@render title(item)}
          {#if item.status}<div class="note"><Linked text={item.status} /></div>{/if}
        </li>
      {/each}
    </ul>
  {/if}

  <table>
    {#if board.stages.length}
      <thead>
        <tr>
          <th></th>
          {#each board.stages as stage, n (n)}<th class="stage" title={stage}>{stage.slice(0, 3)}</th>{/each}
        </tr>
      </thead>
    {/if}
    {#each board.groups as group, g (g)}
      <tbody>
        <tr><th class="group" colspan={board.stages.length + 1}>{group.title}</th></tr>
        {#each group.items as item, i (i)}
          {@const state = stateOf(item)}
          <tr title={item.status ? `${item.title} · ${item.status}` : item.title}>
            <td class="name">{@render title(item)}</td>
            {#if item.stage === undefined}
              <td class="note" colspan={board.stages.length || 1}><Linked text={item.status ?? NAME[state]} /></td>
            {:else}
              {#each board.stages as stage, n (n)}
                <td class="cell">
                  <i class={n < item.stage ? state : ''} role="img" aria-label="{stage}: {n < item.stage}"></i>
                </td>
              {/each}
            {/if}
          </tr>
        {/each}
      </tbody>
    {/each}
  </table>
</div>

<style>
  .board {
    margin-top: var(--space-4);
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .wait {
    --state: var(--status-needs-you);
  }

  .work {
    --state: var(--yellow);
  }

  .test {
    --state: var(--link);
  }

  .done {
    --state: var(--status-your-turn);
  }

  .open {
    --state: var(--line-strong);
  }

  .total {
    display: flex;
    height: var(--space-2);
    overflow: hidden;
    border-radius: var(--radius-pill);
    background: var(--line-strong);
  }

  .total i {
    background: var(--state);
  }

  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2-5);
    margin-top: var(--space-1-5);
    font-size: var(--text-xs);
    color: var(--muted);
  }

  .legend li {
    display: flex;
    align-items: center;
    gap: var(--space-1);
  }

  .legend i {
    width: var(--space-2);
    height: var(--space-2);
    border-radius: var(--radius-round);
    background: var(--state);
  }

  h3 {
    margin: var(--space-4) 0 var(--space-1-5);
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
    text-transform: uppercase;
    letter-spacing: var(--tracking-label);
    color: var(--muted);
  }

  .now {
    margin-bottom: var(--space-1-5);
    padding: var(--space-1-5) var(--space-2-5);
    border-left: var(--space-0-5) solid var(--state);
    border-radius: var(--radius-sm);
    background: var(--raised);
    overflow-wrap: anywhere;
  }

  .note {
    font-size: var(--text-xs);
    color: var(--muted);
  }

  .board :global(a) {
    color: inherit;
  }

  table {
    width: 100%;
    margin-top: var(--space-3);
    border-collapse: collapse;

    /* The name column takes what the stage cells leave and cuts off there. */
    table-layout: fixed;
  }

  .stage,
  .cell {
    width: var(--space-5);
    padding: var(--space-0-5) 1px;
  }

  .stage {
    overflow: hidden;
    font-size: var(--text-xs);
    font-weight: var(--weight-normal);
    color: var(--muted);
  }

  .group {
    padding: var(--space-3) 0 var(--space-1);
    text-align: left;
    font-weight: var(--weight-semibold);
  }

  .name {
    overflow: hidden;
    padding: var(--space-0-5) var(--space-1-5) var(--space-0-5) 0;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .cell i {
    display: block;
    height: var(--space-3-5);
    border-radius: var(--radius-xs);
    background: var(--line);
  }

  .cell i[class] {
    background: var(--state, var(--line));
  }
</style>
