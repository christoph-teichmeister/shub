<script lang="ts">
  import type { Bot } from '../../../../../shared/api.ts';
  import { avatarSrc, BOT_STATE_LABEL, type BotState } from '../../bots.ts';
  import Icon from '../Icon/Icon.svelte';

  interface Props {
    bots: { bot: Bot; state: BotState; project?: string }[];
    onopen: (bot: Bot) => void;
    /** Slug of the bot that is open. */
    selected?: string;
  }
  let { bots, onopen, selected }: Props = $props();
</script>

<ul class="bots" aria-label="Bots">
  {#each bots as { bot, state, project } (bot.slug)}
    <li>
      <button
        type="button"
        class="bot {state}"
        class:unread={bot.unread}
        onclick={() => onopen(bot)}
        aria-current={bot.slug === selected ? 'page' : undefined}
      >
        {#if bot.avatar}<img src={avatarSrc(bot.avatar, state === 'working')} alt="" />{:else}<span class="fallback"
            ><Icon name="sparkle" /></span
          >{/if}
        <span class="who">
          <span class="name">{bot.name}</span>
          <span class="project">{project ?? 'Project not on this machine'}</span>
        </span>
        {#if bot.decisions}<span class="decisions">{bot.decisions} open</span>{/if}
        {#if bot.unread}<span class="dot" role="img" aria-label="Unread messages"></span>{/if}
        <span class="state">{BOT_STATE_LABEL[state]}</span>
      </button>
    </li>
  {/each}
</ul>

<style>
  .bots {
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .bot {
    display: flex;
    align-items: center;
    gap: var(--space-2-5);
    width: 100%;
    min-height: var(--size-touch);
    padding: var(--space-1) var(--space-2-5);
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--fg-2);
    font-size: var(--text-md);
    text-align: left;
    cursor: pointer;
  }

  .bot:hover,
  .bot[aria-current] {
    background: var(--raised);
    color: var(--fg);
  }

  img,
  .fallback {
    flex: none;
    width: var(--size-tile-lg);
    height: var(--size-tile-lg);
    border-radius: var(--radius-round);
  }

  img {
    object-fit: cover;
  }

  .fallback {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--raised);
  }

  .asleep img,
  .asleep .fallback {
    opacity: 0.6;
  }

  .who {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    min-width: 0;
  }

  .project {
    overflow: hidden;
    color: var(--muted);
    font-size: var(--text-xs);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .decisions {
    flex: none;
    padding: 0 var(--space-1-5);
    border-radius: var(--radius-pill);
    background: var(--status-needs-you-bg);
    color: var(--status-needs-you-fg);
    font-size: var(--text-xs);
  }

  .name {
    overflow: hidden;
    font-weight: var(--weight-semibold);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .bot.unread {
    color: var(--fg);
  }

  .unread .name {
    font-weight: var(--weight-bold);
  }

  .dot {
    flex: none;
    width: var(--space-2);
    height: var(--space-2);
    border-radius: var(--radius-round);
    background: var(--primary);
  }

  .state {
    flex: none;
    color: var(--muted);
    font-size: var(--text-xs);
  }

  .working .state {
    color: var(--status-working);
  }

  .needs-you .state {
    padding: 0 var(--space-1-5);
    border-radius: var(--radius-pill);
    background: var(--status-needs-you-bg);
    color: var(--status-needs-you-fg);
  }
</style>
