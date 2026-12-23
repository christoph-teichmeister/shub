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
    /** What the heartbeat found and the user has not read. */
    report?: { at: string; text: string };
    onread?: () => void;
    /** `Bot.unread`: this bar is only there while the chat is open, so it counts as seen once visible. */
    unread?: string;
    onseen?: (unread: string) => void;
  }
  let {
    large,
    permission,
    busy = false,
    onfresh,
    onview,
    terminal = false,
    report,
    onread,
    unread,
    onseen,
  }: Props = $props();

  let visibility = $state<DocumentVisibilityState>('visible');
  $effect(() => {
    if (unread && visibility === 'visible') onseen?.(unread);
  });
</script>

<svelte:document bind:visibilityState={visibility} />

{#if report}
  <section class="report" aria-label="Heartbeat report">
    <header>
      <span>Report · {new Date(report.at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</span>
      <Button size="sm" variant="primary" onclick={onread}>Got it</Button>
    </header>
    <!-- Plain text on purpose: it quotes what strangers wrote, so no links or images. -->
    <p>{report.text}</p>
  </section>
{/if}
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
  .report {
    flex: none;
    margin: var(--space-2) var(--space-3) 0;
    padding: var(--space-2) var(--space-3);
    border: var(--hairline) solid var(--status-needs-you);
    border-radius: var(--radius-lg);
    background: var(--panel);
  }

  .report header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    color: var(--muted);
    font-size: var(--text-sm);
  }

  .report p {
    max-height: 30vh;
    margin: var(--space-1) 0 0;
    overflow: auto;
    font-size: var(--text-md);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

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
