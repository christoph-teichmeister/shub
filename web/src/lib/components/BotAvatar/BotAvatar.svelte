<script lang="ts">
  import { avatarSrc } from '../../bots.ts';
  import { app } from '../../stores/state.svelte.ts';
  import Icon from '../Icon/Icon.svelte';

  interface Props {
    bot?: { avatar?: string | null; projectId?: string | null };
    /** An SVG avatar animates while the bot works. */
    working?: boolean;
    alt?: string;
    onload?: (e: Event) => void;
  }
  let { bot, working = false, alt = '', onload }: Props = $props();

  const icon = $derived(app.projects.find((p) => p.id === bot?.projectId)?.resolvedIcon);
  /** Path of the project image that failed to load: then no badge. */
  let failed = $state<string>();
  const badge = $derived(icon?.kind === 'image' && icon.path !== failed ? icon.path : undefined);
</script>

<span class="bot-avatar">
  {#if bot?.avatar}<img class="face" src={avatarSrc(bot.avatar, working)} {alt} {onload} />{:else}<span
      class="face fallback"
      role={alt ? 'img' : undefined}
      aria-label={alt || undefined}><Icon name="sparkle" /></span
    >{/if}
  {#if badge}<img class="badge" src={badge} alt="" onerror={() => (failed = badge)} />{/if}
</span>

<style>
  .bot-avatar {
    position: relative;
    display: inline-flex;
    flex: none;
    width: var(--bot-size, var(--size-tile-lg));
    height: var(--bot-size, var(--size-tile-lg));
  }

  .face {
    width: 100%;
    height: 100%;
    border-radius: var(--radius-round);
    object-fit: cover;
  }

  .fallback {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--raised);
  }

  .badge {
    position: absolute;
    right: 4%;
    bottom: 4%;
    width: 44%;
    height: 44%;
    max-width: var(--size-touch);
    max-height: var(--size-touch);
    border-radius: var(--radius-xs);
    background: var(--raised);
    box-shadow: 0 0 0 1px var(--bg);
    object-fit: cover;
  }
</style>
