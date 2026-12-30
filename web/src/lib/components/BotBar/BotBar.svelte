<script lang="ts">
  import { untrack } from 'svelte';
  import Button from '../Button/Button.svelte';
  import Linked from '../Linked/Linked.svelte';

  interface Props {
    /** Toggle between chat and terminal; the phone has this in its menu. */
    onview?: () => void;
    terminal?: boolean;
    /** What the heartbeat found and the user has not read. */
    report?: { at: string; text: string };
    onread?: () => void;
    /** `Bot.unread`: this bar is only there while the chat is open, so it counts as seen once visible. */
    unread?: string;
    /** `Bot.marked`: seen only if it was there when the chat was opened, so marking the open chat sticks. */
    marked?: string;
    onseen?: (unread?: string, marked?: string) => void;
  }
  let { onview, terminal = false, report, onread, unread, marked, onseen }: Props = $props();

  const opened = untrack(() => marked);

  let visibility = $state<DocumentVisibilityState>('visible');
  $effect(() => {
    if ((unread || opened) && visibility === 'visible') onseen?.(unread, opened);
  });
</script>

<svelte:document bind:visibilityState={visibility} />

{#if report}
  <section class="report" aria-label="Heartbeat report">
    <header>
      <span>Report · {new Date(report.at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</span>
      <Button size="sm" variant="primary" onclick={onread}>Got it</Button>
    </header>
    <!-- It quotes what strangers wrote: verbatim, http(s) links only, no images. -->
    <p><Linked text={report.text} /></p>
  </section>
{/if}
{#if onview}
  <div class="bar">
    <Button size="sm" variant="ghost" icon="terminal" onclick={onview}>{terminal ? 'Chat' : 'Terminal'}</Button>
  </div>
{/if}

<style>
  .report {
    flex: none;
    margin: var(--space-2) var(--space-3) 0;
    padding: var(--space-2) var(--space-3);
    border: var(--hairline) solid var(--primary);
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
</style>
