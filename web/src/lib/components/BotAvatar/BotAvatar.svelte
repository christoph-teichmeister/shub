<script lang="ts">
  import { avatarSrc, type BotLook } from '../../bots.ts';
  import { app } from '../../stores/state.svelte.ts';
  import Icon from '../Icon/Icon.svelte';

  interface Props {
    bot?: { avatar?: string | null; projectId?: string | null };
    /** An SVG avatar poses accordingly: at work or asleep. */
    look?: BotLook;
    alt?: string;
    onload?: (e: Event) => void;
    /** Shows the project's image as a badge. */
    badge?: boolean;
  }
  let { bot, look = '', alt = '', onload, badge = false }: Props = $props();

  const icon = $derived(app.projects.find((p) => p.id === bot?.projectId)?.resolvedIcon);
  /** Path of the project image that failed to load: then no badge. */
  let failed = $state<string>();
  const image = $derived(badge && icon?.kind === 'image' && icon.path !== failed ? icon.path : undefined);
</script>

<span class="bot-avatar">
  {#if bot?.avatar}<img class="face" src={avatarSrc(bot.avatar, look)} {alt} {onload} />{:else}<span
      class="face fallback"
      role={alt ? 'img' : undefined}
      aria-label={alt || undefined}><Icon name="sparkle" /></span
    >{/if}
  {#if image}<img class="badge" src={image} alt="" onerror={() => (failed = image)} />{/if}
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

    /* No tile, ring or radius of its own: an icon with rounded or transparent corners would show them behind it. */
    object-fit: contain;
  }
</style>
