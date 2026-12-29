<script lang="ts">
  import type { Bot } from '../../../../../shared/api.ts';
  import { avatarSrc, BOT_STATE_LABEL, type BotLook, type BotState } from '../../bots.ts';
  import { chatTime } from '../../format.ts';
  import { longPress } from '../../longPress.ts';
  import { clock } from '../../stores/clock.svelte.ts';
  import Icon from '../Icon/Icon.svelte';

  interface Props {
    bots: { bot: Bot; state: BotState; look?: BotLook; project?: string }[];
    onopen: (bot: Bot) => void;
    /** Right click or long press on a bot. */
    onmenu?: (bot: Bot, at: { x: number; y: number }) => void;
    /** Slug of the bot that is open. */
    selected?: string;
  }
  let { bots, onopen, onmenu, selected }: Props = $props();

  // Sleeping bots go last, under their own heading; the order within each part stays.
  const ordered = $derived(bots.toSorted((a, b) => Number(a.state === 'asleep') - Number(b.state === 'asleep')));
  const firstAsleep = $derived(ordered.find((b) => b.state === 'asleep')?.bot.slug);
</script>

<ul class="bots" aria-label="Bots">
  {#each ordered as { bot, state, look, project } (bot.slug)}
    {#if bot.slug === firstAsleep}<li class="section">Asleep</li>{/if}
    <li>
      <button
        type="button"
        class="bot {state}"
        class:unread={bot.unread || bot.marked}
        onclick={() => onopen(bot)}
        oncontextmenu={onmenu ? (e) => (e.preventDefault(), onmenu(bot, { x: e.clientX, y: e.clientY })) : undefined}
        {@attach longPress((at) => onmenu?.(bot, at))}
        aria-current={bot.slug === selected ? 'page' : undefined}
      >
        {#if bot.unread || bot.marked}<span class="dot" role="img" aria-label="Unread messages"></span>{/if}
        {#if bot.avatar}<img src={avatarSrc(bot.avatar, look ?? '')} alt="" />{:else}<span class="fallback"
            ><Icon name="sparkle" /></span
          >{/if}
        <span class="who">
          <span class="line">
            <span class="name">{bot.name}</span>
            {#if bot.last}<time datetime={bot.last.at}>{chatTime(bot.last.at, clock.now)}</time>{/if}
          </span>
          <span class="line">
            <span class="preview"
              >{#if !project}Project not on this machine{:else if bot.last}{bot.last.own ? 'You: ' : ''}{bot.last
                  .text}{:else}{project}{/if}</span
            >
            {#if bot.decisions}<span class="decisions">{bot.decisions} open</span>{/if}
            <span class="state" class:visually-hidden={state === 'asleep' || state === 'awake'}
              >{BOT_STATE_LABEL[state]}</span
            >
          </span>
        </span>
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

  .section {
    padding: var(--space-3) var(--space-2-5) var(--space-1) var(--space-4);
    color: var(--muted);
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
  }

  .bot {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--space-2-5);
    width: 100%;
    min-height: var(--size-touch);

    /* The left padding holds the unread dot, so rows line up with and without one. */
    padding: var(--space-1) var(--space-2-5) var(--space-1) var(--space-4);
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--fg-2);
    font-size: var(--text-md);
    text-align: left;
    cursor: pointer;
  }

  /* A long press is the menu, not a text selection. */
  @media (pointer: coarse) {
    .bot {
      -webkit-touch-callout: none;
      user-select: none;
    }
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

  /* An SVG shows its own sleep (nap.ts); other pictures are dimmed. */
  .asleep img:not([src^='data:image/svg']),
  .asleep .fallback {
    opacity: 0.6;
  }

  .who {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    min-width: 0;
  }

  .line {
    display: flex;
    align-items: center;
    gap: var(--space-1-5);
  }

  time {
    flex: none;
    color: var(--muted);
    font-size: var(--text-xs);
  }

  .unread time {
    color: var(--primary);
  }

  .preview {
    flex: 1 1 auto;
    min-width: 0;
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
    background: var(--raised);
    color: var(--fg-2);
    font-size: var(--text-xs);
  }

  .name {
    flex: 1 1 auto;
    min-width: 0;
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
    position: absolute;
    left: var(--space-1);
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
