<script lang="ts">
  import Button from '../Button/Button.svelte';

  interface Props {
    /** The context is large: say so and put "Fresh start" forward. */
    large: boolean;
    /** Claude asks for a permission the chat cannot answer: point to the terminal. */
    permission?: string;
    /** The handoff is being written. */
    busy?: boolean;
    onfresh: () => void;
    /** Toggle between chat and terminal; the phone has this in its menu. */
    onview?: () => void;
    terminal?: boolean;
  }
  let { large, permission, busy = false, onfresh, onview, terminal = false }: Props = $props();
</script>

<div class="bar">
  <span class="note" role="status">
    {#if permission}Claude asks: {permission}{:else if large}Context is getting large{/if}
  </span>
  {#if onview}
    <Button size="sm" variant="ghost" icon="terminal" onclick={onview}>{terminal ? 'Chat' : 'Terminal'}</Button>
  {/if}
  <Button size="sm" variant={large ? 'primary' : 'ghost'} disabled={busy} onclick={onfresh}>Fresh start</Button>
</div>

<style>
  .bar {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-3);
  }

  .note {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    color: var(--muted);
    font-size: var(--text-sm);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
