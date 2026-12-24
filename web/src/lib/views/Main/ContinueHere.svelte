<script lang="ts">
  // Conversations of a machine that is gone (off, asleep, crashed): one click continues one here. Sits where the
  // user lands (sidebar, phone overview), so nobody has to search for them.
  import type { HandoverOffer, Session } from '../../../../../shared/api.ts';
  import Button from '../../components/Button/Button.svelte';
  import { api } from '../../stores/api.ts';
  import { onResume } from '../../stores/resume.ts';
  import { sessionHref } from '../../stores/state.svelte.ts';
  import { toastError } from '../../stores/toasts.svelte.ts';
  import ConfirmDialog, { type Confirm } from './ConfirmDialog.svelte';

  let offers = $state<HandoverOffer[]>([]);
  let busy = $state<string | null>(null);
  let confirm = $state<Confirm | null>(null);

  // A failed load (older machine, offline) shows nothing: the connection banner already says why.
  const load = () =>
    api<HandoverOffer[]>('groupHandovers').then(
      (list) => (offers = Array.isArray(list) ? list : []),
      () => (offers = []),
    );
  $effect(() => {
    void load();
    const timer = setInterval(() => void load(), 30_000);
    const off = onResume(() => void load());
    return () => (clearInterval(timer), off());
  });

  const hosts = $derived([...new Set(offers.map((o) => o.host))].join(', '));
  const when = (iso: string) =>
    new Date(iso).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });

  function pick(o: HandoverOffer) {
    if (o.complete) return void go(o);
    confirm = {
      title: `Continue ${o.name} without its end?`,
      body: `The last part has not arrived from ${o.host} yet. Continuing now leaves it out.`,
      action: 'Continue anyway',
      danger: true,
      run: () => void go(o),
    };
  }
  async function go(o: HandoverOffer) {
    busy = o.claudeSessionId;
    try {
      const session = await api<Session>('groupContinue', { body: { claudeSessionId: o.claudeSessionId } });
      location.hash = sessionHref(session);
    } catch (err) {
      toastError(err);
    } finally {
      busy = null;
      void load();
    }
  }
</script>

<ConfirmDialog bind:confirm />

{#if offers.length}
  <section class="handover" aria-label="Continue here">
    <h2>Left open on {hosts}</h2>
    <ul>
      {#each offers as o (o.claudeSessionId)}
        <li>
          <span class="what">
            <span class="name" title={o.name}>{o.name}</span>
            <span class="meta">{when(o.lastAt)}{o.complete ? '' : ' · still syncing'}</span>
          </span>
          <Button size="sm" disabled={busy !== null} onclick={() => pick(o)}>Continue here</Button>
        </li>
      {/each}
    </ul>
  </section>
{/if}

<style>
  .handover {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: var(--space-1-5);
    padding: var(--space-2);
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-md);
    background: var(--raised);
  }

  h2 {
    margin: 0;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    color: var(--muted);
  }

  /* A long list scrolls in itself, so it never pushes the sessions of this machine out of sight. */
  ul {
    max-height: 14rem;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: var(--space-1-5);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .what {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--text-sm);
  }

  .meta {
    font-size: var(--text-xs);
    color: var(--muted);
  }
</style>
