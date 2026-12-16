<script lang="ts">
  // The 5h and 7d limits as two small bars: real usage, plus a pace marker (a light tick where usage would stand if the
  // limit were used evenly up to its reset). Clicking the 7d meter cycles its pace: until the reset, until Friday 16:00
  // (end of the work week), or both. Renders nothing until a limit is known.
  import { stored, store } from '../../stored.ts';
  import { pace as evenPace, workweekPace } from '../../usagePace.ts';
  import { app } from '../../stores/state.svelte.ts';

  const MODES = ['7d', 'work', 'both'] as const;
  const MODE_LABEL = { '7d': '7d', work: 'Mo–Fr', both: '7d+Fr' };
  let { stacked = false }: { stacked?: boolean } = $props();
  let mode = $state<(typeof MODES)[number]>(MODES.find((m) => m === stored('shub.usage7dPace')) ?? '7d');
  const cycle = () => {
    mode = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
    store('shub.usage7dPace', mode);
  };
</script>

{#if app.usage.fiveHour || app.usage.sevenDay}
  <div class="usage" class:stacked>
    {#each [['5h', app.usage.fiveHour, 5 * 3600], ['7d', app.usage.sevenDay, 7 * 86400]] as const as [label, l, win] (label)}
      {#if l}
        {@const seven = label === '7d'}
        {@const full = l.resetsAt ? evenPace(l.resetsAt, win) : 0}
        {@const work = seven && l.resetsAt ? workweekPace(l.resetsAt) : 0}
        {@const m = seven ? mode : '7d'}
        {@const pace = m === 'work' ? work : full}
        <svelte:element
          this={seven ? 'button' : 'span'}
          class="meter"
          class:clickable={seven}
          role={seven ? 'button' : undefined}
          class:warn={l.resetsAt && l.used >= pace * 0.9}
          class:danger={l.resetsAt && l.used >= pace}
          onclick={seven ? cycle : undefined}
          title={`${label} limit: ${Math.round(l.used)}% used${l.resetsAt ? `, resets ${new Date(l.resetsAt * 1000).toLocaleString()}, even pace to 100% would be ${Math.round(full)}%${seven ? `, until Friday 16:00 ${Math.round(work)}%` : ''}` : ''}${seven ? ' (click to switch pace)' : ''}`}
        >
          <span class="meter-label">{seven ? MODE_LABEL[m] : label}</span>
          <span class="meter-bar"
            ><span class="used" style:width={`${Math.min(100, l.used)}%`}></span>{#if m === 'both'}<span
                class="mark"
                style:left={`${work}%`}
              ></span>{/if}<span class="mark" style:left={`${pace}%`}></span></span
          >
          <span class="meter-pct">{Math.round(l.used)}%</span>
          {#if l.resetsAt}<span class="meter-pace"
              >{m === 'both' ? `${Math.round(work)}/${Math.round(full)}` : Math.round(pace)}%</span
            >{/if}
        </svelte:element>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .usage {
    display: flex;
    gap: var(--space-3);
    font-size: var(--text-xs);
    color: var(--muted);
  }

  .meter {
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--space-1-5);
  }

  button.meter {
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    color: inherit;
    text-align: left;
  }

  .clickable {
    cursor: pointer;
  }

  .meter-label {
    min-width: var(--label-w, 0);
    white-space: nowrap;
  }

  /* The sidebar footer: one full-width bar per limit, the percentages lined up, the target (pace) % beside the used %. */

  /* The sidebar footer: one full-width bar per limit, the percentages lined up, the target (pace) % beside the used %. */
  .stacked {
    --label-w: var(--space-6);
    --bar-h: var(--space-1-5);
    --pct-w: var(--space-8);
    --pace-w: var(--space-8);

    flex-direction: column;
    gap: var(--space-2-5);
  }

  .clickable .meter-label {
    text-decoration: underline dotted;
    text-underline-offset: 3px;
  }

  .clickable:hover .meter-label {
    color: var(--fg);
  }

  .meter-bar {
    flex: 1 1 auto;
    min-width: var(--space-8);
    height: var(--bar-h, var(--space-1));
    border-radius: var(--radius-pill);
    background: var(--raised);
    position: relative;
  }

  .meter-bar > span {
    position: absolute;
    inset: 0 auto 0 0;
  }

  /* The pace marker: where usage would stand if the limit were used evenly up to its reset. */
  .meter-bar > .mark {
    inset: calc(-1 * var(--space-1)) auto calc(-1 * var(--space-1)) 0;
    width: calc(var(--space-1) - var(--hairline));
    margin-left: calc(-0.5 * (var(--space-1) - var(--hairline)));
    border-radius: var(--radius-xs);
    background: var(--fg-2);
  }

  .meter-pace {
    min-width: var(--pace-w, 0);
    text-align: right;
    color: color-mix(in srgb, var(--status-your-turn) 70%, var(--muted));
  }

  .meter-bar > .used {
    border-radius: inherit;
    background: var(--status-your-turn);
  }

  /* Bar and used % share the tier colour: yellow once used reaches 90 % of the pace, red once it reaches the pace, otherwise green. */
  .meter.warn .meter-bar > .used {
    background: var(--yellow);
  }

  .meter.danger .meter-bar > .used {
    background: var(--pink);
  }

  .meter-pct {
    min-width: var(--pct-w, 0);
    text-align: right;
  }

  .meter.warn .meter-pct {
    color: var(--yellow);
  }

  .meter.danger .meter-pct {
    color: var(--pink);
  }
</style>
