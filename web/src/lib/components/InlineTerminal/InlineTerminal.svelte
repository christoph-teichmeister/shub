<!-- A session's shells inside a chat: one shown live above the composer, the others a line each. Minimizing never
     ends the shell, so a running command goes on; close, `exit` in it or closing its tab does. -->
<script lang="ts">
  import type { Session } from '../../../../../shared/api.ts';
  import { closeSession, sessionHref } from '../../stores/state.svelte.ts';
  import Button from '../Button/Button.svelte';
  import Icon from '../Icon/Icon.svelte';
  import IconButton from '../IconButton/IconButton.svelte';
  import TerminalView from '../TerminalView/TerminalView.svelte';

  interface Props {
    shells: Session[];
    /** Id of the shell on screen; null = all hidden. */
    shown: string | null;
    accent?: string;
  }
  let { shells, shown = $bindable(), accent }: Props = $props();

  const open = $derived(shells.find((s) => s.id === shown));
</script>

{#each shells.filter((s) => s !== open) as shell (shell.id)}
  <p class="hidden-shell">
    <Icon name="terminal" size="sm" />
    {shell.name} is still open.
    <Button size="sm" variant="ghost" onclick={() => (shown = shell.id)}>Show {shell.name}</Button>
  </p>
{/each}

{#if open}
  <section class="inline-terminal" aria-label="Terminal in this chat">
    <header>
      <Icon name="terminal" size="sm" />
      <span class="name">{open.name}</span>
      <span class="hint">exit ends it</span>
      <IconButton label="Open as tab" icon="open" tone="muted" href={sessionHref(open)} />
      <IconButton
        label="Minimize terminal, it keeps running"
        icon="minus"
        tone="muted"
        onclick={() => (shown = null)}
      />
      <IconButton
        label="Close terminal, ends the shell"
        icon="close"
        tone="muted"
        onclick={() => closeSession(open.id)}
      />
    </header>
    {#key open.id}
      <TerminalView sessionId={open.id} {accent} label={open.name} focused />
    {/key}
  </section>
{/if}

<style>
  .inline-terminal {
    display: flex;
    flex: 0 1 auto;
    flex-direction: column;
    height: 40dvh;
    min-height: 10rem;
    border-top: var(--hairline) solid var(--line);
    background: var(--panel);
  }

  header,
  .hidden-shell {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin: 0;
    padding: var(--space-1) var(--space-3);
    font-size: var(--text-sm);
  }

  .hidden-shell {
    justify-content: center;
    color: var(--muted);
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .hint {
    flex: 1 1 auto;
    color: var(--muted);
    font-size: var(--text-xs);
    white-space: nowrap;
  }
</style>
