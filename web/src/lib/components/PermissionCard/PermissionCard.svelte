<script lang="ts">
  // One session that waits: who, what it asks, and the dialog's own options as buttons.
  import type { Snippet } from 'svelte';
  import type { PermissionDialog, Session } from '../../../../../shared/api.ts';
  import { api } from '../../stores/api.ts';
  import { app } from '../../stores/state.svelte.ts';
  import { toastError } from '../../stores/toasts.svelte.ts';
  import Button from '../Button/Button.svelte';

  /** `children`: a question's own form, which then replaces the dialog. */
  let { session, href, children }: { session: Session; href: string; children?: Snippet } = $props();

  const question = $derived(session.pendingPermission?.tool === 'AskUserQuestion');
  const project = $derived(app.projects.find((p) => p.id === session.projectId)?.name);
  let dialog = $state<PermissionDialog | null>(null);
  let seen = $state(false);
  let sending = $state(false);
  // Answered in the terminal: the dialog is gone from the screen before any hook says so.
  const gone = $derived(!question && seen && !dialog);

  async function load() {
    try {
      dialog = (await api<{ dialog: PermissionDialog | null }>('sessionPermission', { params: { id: session.id } }))
        .dialog;
      if (dialog) seen = true;
    } catch {
      dialog = null; // the card still names the tool and links to the session
    }
  }
  $effect(() => {
    if (question) return;
    void session.pendingPermission?.summary;
    seen = false;
    void load();
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  });

  async function answer(key: string) {
    sending = true;
    try {
      await api('sessionPermissionAnswer', { params: { id: session.id }, body: { key, text: dialog?.text } });
    } catch (err) {
      toastError(err);
      await load();
    } finally {
      sending = false;
    }
  }
</script>

{#if !gone}
  <section class="card" aria-label="{session.name} needs you">
    <header>
      <strong>{session.name}</strong>
      <span class="project">{project ? `${project} · ` : ''}needs you</span>
      <a {href}>Open session</a>
    </header>
    {#if question && session.pendingPermission?.questions}
      {@render children?.()}
    {:else if question}
      <p class="text">{session.pendingPermission?.summary}</p>
      <p class="text">This question can't be answered here: open the session and answer in the terminal.</p>
    {:else}
      <p class="text">
        {dialog?.text ?? `${session.pendingPermission?.tool} · ${session.pendingPermission?.summary}`}
      </p>
      {#if dialog}
        <div class="options">
          {#each dialog.options as o (o.key)}
            <Button variant={o.key === '1' ? 'primary' : undefined} disabled={sending} onclick={() => answer(o.key)}
              >{o.label}</Button
            >
          {/each}
        </div>
      {/if}
    {/if}
  </section>
{/if}

<style>
  .card {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    border-top: var(--ring) solid var(--status-needs-you);
    background: var(--status-needs-you-bg);
  }

  header {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--space-2);
  }

  .project {
    flex: 1 1 auto;
    font-size: var(--text-sm);
    color: var(--status-needs-you-fg);
  }

  a {
    color: var(--primary);
    font-size: var(--text-sm);
  }

  .text {
    margin: 0;
    font-family: var(--font-mono);
    font-size: var(--text-sm);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .options {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: var(--space-2);
  }

  /* An option can be a whole sentence. */
  .options :global(button) {
    height: auto;
    white-space: normal;
  }
</style>
