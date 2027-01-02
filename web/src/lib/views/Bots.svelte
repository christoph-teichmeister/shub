<!-- The "New bot" form (#/bots); on the phone also the list of bots, which the desktop has in its sidebar. -->
<script lang="ts">
  import { untrack } from 'svelte';
  import type { Bot, NewBot } from '../../../../shared/api.ts';
  import { botId, botRows } from '../bots.ts';
  import BotList from '../components/BotList/BotList.svelte';
  import Button from '../components/Button/Button.svelte';
  import ConnectionBanner from '../components/ConnectionBanner/ConnectionBanner.svelte';
  import EmptyState from '../components/EmptyState/EmptyState.svelte';
  import IconButton from '../components/IconButton/IconButton.svelte';
  import MachineSwitcher from '../components/MachineSwitcher/MachineSwitcher.svelte';
  import SelectField from '../components/SelectField/SelectField.svelte';
  import TextField from '../components/TextField/TextField.svelte';
  import BotMenu from './BotMenu.svelte';
  import { api } from '../stores/api.ts';
  import { go, href, router } from '../stores/router.svelte.ts';
  import { app, loadBots, ui } from '../stores/state.svelte.ts';
  import { toastError } from '../stores/toasts.svelte.ts';

  let form = $state<(NewBot & { role: string }) | null>(null);
  // The id follows the name until it is typed by hand.
  let ownId = $state(false);
  let saving = $state(false);
  let menu = $state<{ bot: Bot; x: number; y: number } | null>(null);

  const open = () => {
    ownId = false;
    form = { id: '', name: '', projectId: app.projects[0]?.id ?? '', role: '' };
  };

  async function create(e: SubmitEvent) {
    e.preventDefault();
    if (!form) return;
    saving = true;
    try {
      const { slug } = await api<{ slug: string }>('botCreate', { body: $state.snapshot(form) });
      await loadBots();
      go('bot', slug);
    } catch (err) {
      toastError(err);
    } finally {
      saving = false;
    }
  }

  // On the desktop the sidebar lists the bots, so "New bot" there lands straight in the form. Not at #/bots/list
  // (after a machine switch), where the list is what was asked for.
  let offered = false;
  $effect(() => {
    const list = router.route.name === 'bots' && location.hash === '#/bots/list';
    if (offered || list || ui.phone || !app.bots.length || !app.projects.length) return;
    offered = true;
    untrack(open);
  });

  // Desks are files: a bot can write one without any event.
  $effect(() => {
    void loadBots();
    const timer = setInterval(() => void loadBots(), 30_000);
    return () => clearInterval(timer);
  });
</script>

<main class="bots-page nav-page">
  <div class="column">
    <header>
      {#if ui.phone}<IconButton label="Back to overview" icon="chevron-left" size="lg" href={href()} />{/if}
      <h1>Bots</h1>
      {#if !form}<Button size="sm" variant="primary" icon="plus" onclick={open}>New bot</Button>{/if}
    </header>
    <!-- On the desktop the sidebar has the switcher. A switch reloads the page, so no chips over a typed form. -->
    {#if ui.phone}
      {#if !form}<MachineSwitcher />{/if}
      <ConnectionBanner />
    {/if}

    {#if form}
      <form onsubmit={create} aria-label="New bot">
        <TextField
          label="Name"
          maxlength={40}
          required
          bind:value={form.name}
          oninput={(e) => !ownId && form && (form.id = botId(e.currentTarget.value))}
        />
        <TextField
          label="Id"
          mono
          maxlength={40}
          required
          pattern="[a-z0-9][a-z0-9\-]*"
          hint="Folder name: a-z, 0-9 and -"
          bind:value={form.id}
          oninput={() => (ownId = true)}
        />
        <SelectField
          label="Project"
          bind:value={form.projectId}
          options={app.projects.map((p) => ({ value: p.id, label: p.name }))}
        />
        <TextField label="Role (bot.md)" rows={6} bind:value={form.role} />
        <div class="actions">
          <Button size="sm" variant="ghost" onclick={() => (form = null)}>Cancel</Button>
          <Button size="sm" variant="primary" type="submit" disabled={saving}>Create</Button>
        </div>
      </form>
    {/if}

    {#if app.bots.length && ui.phone}
      <BotList
        bots={botRows(app.bots, app.sessions, app.projects)}
        onopen={(bot) => go('bot', bot.slug)}
        onmenu={(bot, at) => (menu = { bot, ...at })}
      />
      <BotMenu bind:menu />
    {:else if !app.bots.length && !form && !app.unreachable}
      <EmptyState title="No bots yet" body="A bot looks after one project and keeps a desk you can read at a glance." />
    {/if}
  </div>
</main>

<style>
  .bots-page {
    height: 100%;
    max-height: 100dvh;
    overflow-y: auto;
    background: var(--bg);
  }

  .column {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    max-width: 48rem;
    margin: 0 auto;
    padding: var(--space-3) var(--space-3) var(--space-12);
  }

  header,
  .actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  h1 {
    flex: 1 1 auto;
    margin: 0;
  }

  .actions {
    justify-content: flex-end;
  }

  form {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: var(--space-3);
    border: var(--hairline) solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--panel);
  }
</style>
