<!-- A bot's page (#/bot/<slug>): its profile, the chat with it and its desk. Where the three do not fit (phone, narrow
     window) the chat stands alone and the two panels open on demand. No terminal here: the Sessions view has it. -->
<script module lang="ts">
  // What the three columns of another bot show first: read before the switch, so none of them collapses.
  botSwitch.prepare = (slug) => {
    const session = app.sessions.filter((s) => s.bot === slug && !s.parentId && s.status !== 'exited').at(-1);
    return Promise.all([
      preload('botProfile', { params: { slug } }),
      preload('botDesk', { params: { slug } }),
      session && preload('sessionMessages', { params: { id: session.id }, query: { after: '' } }),
    ]);
  };
</script>

<script lang="ts">
  import BotAvatar from '../components/BotAvatar/BotAvatar.svelte';
  import { botState, chatBot } from '../bots.ts';
  import BotBar from '../components/BotBar/BotBar.svelte';
  import BotPrompts from '../components/BotPrompts/BotPrompts.svelte';
  import Button from '../components/Button/Button.svelte';
  import ChatView from '../components/ChatView/ChatView.svelte';
  import ChoiceChip from '../components/ChoiceChip/ChoiceChip.svelte';
  import CommandChip from '../components/CommandChip/CommandChip.svelte';
  import ConnectionBanner from '../components/ConnectionBanner/ConnectionBanner.svelte';
  import Drawer from '../components/Drawer/Drawer.svelte';
  import EmptyState from '../components/EmptyState/EmptyState.svelte';
  import Icon from '../components/Icon/Icon.svelte';
  import IconButton from '../components/IconButton/IconButton.svelte';
  import PausedPanel from '../components/PausedPanel/PausedPanel.svelte';
  import { preload } from '../stores/api.ts';
  import { botSwitch, href } from '../stores/router.svelte.ts';
  import {
    app,
    freshStart,
    loadBots,
    openBot,
    openedChat,
    readReport,
    sessionHref,
    startSession,
    ui,
  } from '../stores/state.svelte.ts';
  import { store, stored } from '../stored.ts';
  import BotDesk from './BotDesk.svelte';
  import BotProfile from './BotProfile.svelte';

  let { slug }: { slug: string } = $props();

  const bot = $derived(app.bots.find((b) => b.slug === slug));
  // The bot's current session; a fresh start replaces it and this follows.
  const session = $derived(
    app.sessions.filter((s) => s.bot === slug && !s.parentId && s.status !== 'exited').at(-1) ?? null,
  );
  const open = $derived(bot ? bot.decisions + (bot.report ? 1 : 0) : 0);
  let width = $state(0);
  const narrow = $derived(ui.phone || (width > 0 && width < 900));
  let side = $state<'profile' | 'desk' | null>(null);
  let waking = $state(false);
  // The profile column folded away, for every bot and after a reload.
  let folded = $state(stored('shub.bot.fold') === '1');
  function fold() {
    folded = !folded;
    store('shub.bot.fold', folded ? '1' : null);
  }

  // Which view comes back with the sidebar's "Bots".
  $effect(() => {
    if (bot) store('shub.bot.last', slug);
  });
  $effect(() => void loadBots());
  // The page stays across bots: what was open for the last one closes.
  $effect(() => {
    void slug;
    side = null;
    waking = false;
  });

  async function wake() {
    if (!bot) return;
    waking = true;
    await openBot(bot);
    waking = false;
  }
</script>

{#snippet profile()}
  <!-- Per bot: its fields save where they were typed, and it starts at the top. -->
  {#key slug}
    <div class="scroll">
      <div class="links">
        <a href={href('bot', slug, 'profile')}>Full profile</a>
        {#if session}<a href={sessionHref(session)}>Open session</a>{/if}
      </div>
      <BotProfile {slug} panel />
    </div>
  {/key}
{/snippet}
{#snippet desk()}{#key slug}<BotDesk {slug} />{/key}{/snippet}

<div class="bot-page nav-page" class:columns={!narrow} class:folded bind:clientWidth={width}>
  {#if !narrow}
    <!-- Stays mounted while folded: what is typed there keeps saving itself. -->
    <aside id="bot-profile" class="left" aria-label="About the bot">{@render profile()}</aside>
  {/if}

  <section class="middle" aria-label="Chat">
    {#if !narrow}
      <button
        type="button"
        class="fold"
        aria-controls="bot-profile"
        aria-expanded={!folded}
        aria-label={folded ? 'Show profile' : 'Hide profile'}
        title={folded ? 'Show profile' : 'Hide profile'}
        onclick={fold}><Icon name={folded ? 'chevron-right' : 'chevron-left'} /></button
      >
    {/if}
    {#if narrow}
      <header class="bar">
        <IconButton label="All bots" icon="chevron-left" size="lg" href={href('bots')} />
        <BotAvatar {bot} working={!!bot && botState(bot, app.sessions) === 'working'} />
        <h1>{bot?.name ?? slug}</h1>
        <Button size="sm" variant="ghost" onclick={() => (side = 'profile')}>Profile</Button>
        <Button size="sm" variant={open ? 'primary' : 'ghost'} onclick={() => (side = 'desk')}
          >Desk{open ? ` · ${open}` : ''}</Button
        >
      </header>
      {#if ui.phone}<ConnectionBanner />{/if}
    {/if}

    {#key slug}
      {#if !app.ready}
        <p class="muted">Loading…</p>
      {:else if !bot}
        <EmptyState title="No such bot" body="Pick one in the list." />
      {:else if session?.status === 'paused'}
        <BotPrompts {slug} />
        <PausedPanel {session} />
      {:else if session}
        <div class="chat">
          {#key session.id}
            <ChatView {session} bot={chatBot(session, app.bots)}>
              <ChoiceChip {session} phone={ui.phone} />
              <CommandChip
                {session}
                phone={ui.phone}
                onterminal={async (cwd) => {
                  const shell = await startSession({
                    projectId: session.projectId,
                    kind: 'shell',
                    parentId: session.id,
                    cwd,
                  });
                  if (shell) location.hash = sessionHref(shell);
                  return shell?.id;
                }}
              />
              <BotPrompts {slug} />
              <!-- The report is in the desk panel; in one column it shows here, where it is seen. -->
              {@const report = narrow ? bot.report : undefined}
              <BotBar
                {report}
                unread={bot.unread}
                onseen={(at) => void openedChat(slug, at)}
                onread={() => void readReport(slug, report!.at)}
                busy={session.status === 'working' || !!session.pendingPermission}
                onfresh={() => void freshStart(session)}
              />
            </ChatView>
          {/key}
        </div>
      {:else}
        <BotPrompts {slug} />
        <EmptyState title="{bot.name} is asleep" body="Wake it to chat.">
          <Button variant="primary" disabled={waking} onclick={wake}>Wake {bot.name}</Button>
        </EmptyState>
      {/if}
    {/key}
  </section>

  {#if !narrow}
    <aside class="right" aria-label="Desk">{@render desk()}</aside>
  {/if}
</div>

{#if narrow}
  <Drawer open={side === 'profile'} title="Profile" onclose={() => (side = null)}>{@render profile()}</Drawer>
  <Drawer open={side === 'desk'} title="Desk" onclose={() => (side = null)}>{@render desk()}</Drawer>
{/if}

<style>
  /* Thirds with three columns, the chat two of them while the profile is folded away; the chat alone (narrow)
     takes the whole width. */
  .bot-page {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    height: 100%;
    max-height: 100dvh;
    min-height: 0;
    background: var(--bg);
  }

  .columns {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr);
    transition: grid-template-columns var(--duration-base) var(--ease-standard);
  }

  .columns.folded {
    grid-template-columns: minmax(0, 0fr) minmax(0, 2fr) minmax(0, 1fr);
  }

  /* A handle on the chat's left edge. */
  .fold {
    position: absolute;
    top: 50%;
    left: 0;
    z-index: var(--z-raised);
    display: flex;
    align-items: center;
    justify-content: center;
    width: var(--space-4);
    height: var(--size-touch);
    padding: 0;
    translate: 0 -50%;
    border: var(--hairline) solid var(--line-strong);
    border-left: 0;
    border-radius: 0 var(--radius-md) var(--radius-md) 0;
    background: var(--panel);
    color: var(--muted);
    cursor: pointer;
  }

  .fold:hover {
    color: var(--fg);
  }

  aside {
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--panel);
  }

  .left {
    border-right: var(--hairline) solid var(--line);
  }

  .right {
    border-left: var(--hairline) solid var(--line);
    background: var(--bg);
  }

  /* Hidden once it has shrunk, so nothing in it can be reached. */
  .folded .left {
    visibility: hidden;
    overflow: hidden;
    border: 0;
    transition: visibility var(--duration-base);
  }

  .scroll {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow-y: auto;

    /* A scrollbar that comes and goes with the profile's tabs must not shift its header. */
    scrollbar-gutter: stable;
  }

  /* The panel is narrow: the profile page's own scrolling and margins give way to the panel's. */
  .scroll :global(.profile) {
    display: flex;
    flex: 1 0 auto;
    flex-direction: column;
    height: auto;
    max-height: none;
    background: none;
  }

  .scroll :global(.profile > .layout) {
    flex: 1 0 auto;
  }

  .links {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-3) 0;
  }

  .links a {
    color: var(--primary);
    font-size: var(--text-sm);
  }

  .middle {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }

  .chat {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .bar {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-bottom: var(--hairline) solid var(--line);
  }

  h1 {
    flex: 1 1 auto;
    min-width: 0;
    margin: 0;
    overflow: hidden;
    font-size: var(--text-base);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .muted {
    padding: var(--space-3);
    color: var(--muted);
  }
</style>
