<script lang="ts">
  // Settings > Devices: the shub hosts that may start sessions on this machine, the switch, and the pairing code.
  import type { Config, RemoteCaller } from '../../../../../shared/api.ts';
  import Button from '../../components/Button/Button.svelte';
  import Checkbox from '../../components/Checkbox/Checkbox.svelte';
  import Section from '../../components/Section/Section.svelte';
  import { when } from '../../format.ts';
  import { api } from '../../stores/api.ts';
  import { app } from '../../stores/state.svelte.ts';
  import { toast, toastError } from '../../stores/toasts.svelte.ts';

  let callers = $state<RemoteCaller[]>([]);
  let code = $state<{ code: string; url?: string } | null>(null);
  /** An older server has no remote work: nobody, silently. */
  const load = async () => (callers = await api<RemoteCaller[]>('remoteCallers').catch(() => []));
  $effect(() => {
    // A pairing or removal bumps it; the code is used up then.
    if (app.devicesVersion >= 0) void load().then(() => (code = null));
  });

  async function accept(acceptRemote: boolean) {
    const config = await api<Config>('settings', { body: { acceptRemote } }).catch(toastError);
    if (config) app.config = config;
  }
  const newCode = () => api<{ code: string; url?: string }>('remoteCode').then((c) => (code = c), toastError);
  async function remove(c: RemoteCaller) {
    await api('remoteCallerDelete', { params: { id: c.id } }).then(
      () => toast(`${c.name} may no longer work here`),
      toastError,
    );
    await load();
  }
</script>

<Section
  title="Server may work here"
  description="A paired shub host can start Claude sessions on this machine, in your projects, and answer them."
>
  {#if callers.length}
    <Checkbox
      label="Take new work from paired hosts"
      hint="Off: nothing new starts here; running sessions finish. Stays on this machine."
      checked={app.config?.acceptRemote !== false}
      onchange={(e) => accept(e.currentTarget.checked)}
    />
    <ul>
      {#each callers as c (c.id)}
        <li class="row">
          <span class="grow">
            {c.name}
            <span class="muted">{c.lastSeenAt ? `last seen ${when(c.lastSeenAt)}` : 'not seen yet'}</span>
          </span>
          <Button variant="ghost" size="sm" aria-label={`Remove ${c.name}`} onclick={() => remove(c)}>Remove</Button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if app.me?.machine}
    {#if code}
      <p class="muted">
        On the other host, within 5 minutes:
        <code>shub remote add {code.url ?? '<address of this machine>'} {code.code}</code>
      </p>
    {/if}
    <div class="row"><Button size="sm" onclick={newCode}>Pair a server</Button></div>
  {:else if !callers.length}
    <p class="muted">Pair one in shub on the machine itself.</p>
  {/if}
</Section>

<style>
  ul {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .row {
    display: flex;
    align-items: center;
    gap: var(--space-2-5);
  }

  .grow {
    flex: 1 1 auto;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .muted {
    margin: 0;
    color: var(--muted);
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }
</style>
