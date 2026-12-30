<script lang="ts">
  import { slide } from 'svelte/transition';
  import { picture, setShots, shotsOf } from '../../stores/attachments.svelte.ts';
  import { motionMs } from '../../motion.ts';
  import Icon from '../Icon/Icon.svelte';

  /** The files waiting in a session's composer, each with its remove button. */
  let { id }: { id: string } = $props();
  const shots = $derived(shotsOf(id));
</script>

{#if shots.length}
  <ul class="attached" aria-label="Attached" transition:slide={{ duration: motionMs() }}>
    {#each shots as s (s.path)}
      <li>
        {#if s.image}<img {@attach picture(s.path)} alt={s.name} />{:else}<span class="file">{s.name}</span>{/if}
        <button
          type="button"
          class="remove"
          aria-label="Remove {s.name}"
          onclick={() =>
            setShots(
              id,
              shotsOf(id).filter((o) => o.path !== s.path),
            )}><Icon name="close" size="sm" /></button
        >
      </li>
    {/each}
  </ul>
{/if}

<style>
  .attached {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-3);
    margin: 0;
    padding: var(--space-2) var(--space-3) var(--space-1) var(--space-2);
    list-style: none;
    font-size: var(--text-sm);
  }

  li {
    position: relative;
    display: flex;
  }

  img {
    width: var(--size-touch);
    height: var(--size-touch);
    border-radius: var(--radius-md);
    object-fit: cover;
  }

  .file {
    max-width: 16rem;
    overflow: hidden;
    padding: var(--space-1-5) var(--space-4) var(--space-1-5) var(--space-2);
    border: var(--hairline) solid var(--line);
    border-radius: var(--radius-md);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .remove {
    position: absolute;
    top: calc(-1 * var(--space-2));
    right: calc(-1 * var(--space-2));
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--size-control-xs);
    height: var(--size-control-xs);
    padding: 0;
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-round);
    background: var(--raised);
    color: var(--fg);
    cursor: pointer;
  }

  /* The x stays small; a finger gets more room around it. */
  .remove::after {
    position: absolute;
    inset: calc(-1 * var(--space-2));
    content: '';
  }
</style>
