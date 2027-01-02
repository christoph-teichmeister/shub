<script lang="ts">
  // One session that waits: who, what it wants in plain words, the command, and the dialog's own options
  // as buttons. Buttons only with a dialog read off its screen; the answer carries that text and the server refuses
  // it when the dialog reads otherwise by then. A wait without a permission question (a closing question, something
  // to do first) shows what the session last said and takes a reply.
  import type { Snippet } from 'svelte';
  import type { ChatMessage, PermissionDialog, Session } from '../../../../../shared/api.ts';
  import { asksTo, describes } from '../../permissionDialog.ts';
  import { api } from '../../stores/api.ts';
  import { app } from '../../stores/state.svelte.ts';
  import { toastError } from '../../stores/toasts.svelte.ts';
  import Button from '../Button/Button.svelte';
  import Linked from '../Linked/Linked.svelte';
  import Preview from '../NotesPanel/Preview.svelte';
  import TextField from '../TextField/TextField.svelte';

  /** `children`: a question's own form or the handed-over commands, which then replace the dialog. */
  let { session, href, children }: { session: Session; href: string; children?: Snippet } = $props();

  const question = $derived(session.pendingPermission?.tool === 'AskUserQuestion');
  const project = $derived(app.projects.find((p) => p.id === session.projectId)?.name);
  let dialog = $state<PermissionDialog | null>(null);
  let seen = $state(false);
  let sending = $state(false);
  // Answered in the terminal: the dialog is gone from the screen before any hook says so.
  const pending = $derived(session.pendingPermission);
  const gone = $derived(!!pending && !question && seen && !dialog);
  const commands = $derived(!pending && !!session.pendingCommands?.length);
  let said = $state('');
  let reply = $state('');
  const title = $derived.by(() => {
    const about = pending?.description;
    // A dialog cut off at the top has no description line: the whole command in it says the same call.
    const same = !dialog || [about, pending?.command].some((t) => t && describes(dialog!, t));
    return about && same ? about : asksTo(pending?.tool ?? 'a tool');
  });
  // The command as the hook told it, above the dialog's text where that does not hold all of it (Claude cuts long
  // ones short). Only when the dialog starts the same: a newer one must not stand under an older command.
  const whole = $derived.by(() => {
    const command = pending?.command ?? pending?.summary;
    if (!command || !dialog) return command;
    return describes(dialog, command.slice(0, 80)) && !describes(dialog, command) ? command : undefined;
  });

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
    if (question || commands) return;
    void session.pendingPermission?.summary;
    seen = false;
    void load();
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  });

  $effect(() => {
    if (pending || commands) return;
    void session.statusSince;
    api<ChatMessage[]>('sessionMessages', { params: { id: session.id } }).then(
      (list) => (said = list.findLast((m) => m.role === 'assistant')?.text ?? ''),
      () => {}, // the card still links to the session
    );
  });

  async function send(event: SubmitEvent) {
    event.preventDefault();
    if (!reply.trim()) return;
    sending = true;
    try {
      await api('sessionPaste', { params: { id: session.id }, body: { text: reply, submit: true } });
      reply = '';
    } catch (err) {
      toastError(err);
    } finally {
      sending = false;
    }
  }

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
      {#if session.remote}
        <a {href}>Runs on {session.remote.machine}</a>
      {:else}
        <a {href}>Open session</a>
      {/if}
    </header>
    {#snippet options()}
      <div class="options">
        {#each dialog?.options ?? [] as o (o.key)}
          <Button variant={o.key === '1' ? 'primary' : undefined} disabled={sending} onclick={() => answer(o.key)}
            >{o.label}</Button
          >
        {/each}
      </div>
    {/snippet}
    {#if commands}
      {@render children?.()}
    {:else if !pending}
      {#if dialog}
        <pre class="text"><Linked text={dialog.text} /></pre>
        {@render options()}
      {:else}
        {#if said}<div class="said"><Preview md={said} bare /></div>{/if}
        {#if session.remote}
          <p class="title">It runs on {session.remote.machine}: answer there.</p>
        {:else}
          <form onsubmit={send}>
            <TextField label="Reply to {session.name}" hideLabel placeholder="Reply…" bind:value={reply} />
            <Button type="submit" variant="primary" disabled={sending || !reply.trim()}>Send</Button>
          </form>
        {/if}
      {/if}
    {:else if question && session.pendingPermission?.questions}
      {@render children?.()}
    {:else if question}
      <p class="text"><Linked text={session.pendingPermission?.summary ?? ''} /></p>
      <p class="text">
        This question can't be answered here: {session.remote
          ? `answer it on ${session.remote.machine}.`
          : 'open the session and answer in the terminal.'}
      </p>
    {:else}
      <p class="title"><Linked text={title} /></p>
      {#if dialog?.blocksIn}<p class="title">Claude Code declines it by itself in {dialog.blocksIn}.</p>{/if}
      {#if whole}<pre class="text"><Linked text={whole} /></pre>{/if}
      {#if dialog}
        <pre class="text"><Linked text={dialog.text} /></pre>
        {@render options()}
      {:else}
        <p class="title">Reading the question off the terminal…</p>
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

  .said {
    max-height: 30dvh;
    overflow: auto;
  }

  form {
    display: flex;
    align-items: end;
    gap: var(--space-2);
  }

  form > :global(:first-child) {
    flex: 1 1 auto;
  }

  .title {
    margin: 0;
    overflow-wrap: anywhere;
  }

  pre {
    max-height: 30dvh;
    overflow: auto;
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
