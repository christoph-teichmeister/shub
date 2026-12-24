<!-- A bot's page (#/bot/<slug>): its profile, the chat with it and its desk. Where the three do not fit (phone, narrow
     window) the chat stands alone and the two panels open on demand. No terminal here: the Sessions view has it. -->
<script lang="ts">
  import { avatarSrc, chatBot, contextLarge } from '../bots.ts';
  import BotBar from '../components/BotBar/BotBar.svelte';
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
  import QuestionForm from '../components/QuestionForm/QuestionForm.svelte';
  import { href } from '../stores/router.svelte.ts';
  import {
    app,
    freshStart,
    loadBots,
    openBot,
    openedChat,
    readReport,
    sendKeys,
    sessionHref,
    startSession,
    ui,
  } from '../stores/state.svelte.ts';
  import { store } from '../stored.ts';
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

  // Which view comes back with the sidebar's "Bots".
  $effect(() => {
    if (bot) store('shub.bot.last', slug);
  });
  $effect(() => void loadBots());

  async function wake() {
    if (!bot) return;
    waking = true;
    await openBot(bot);
    waking = false;
  }
</script>

{#snippet profile()}
  <div class="scroll">
    <div class="links">
      <a href={href('bot', slug, 'profile')}>Edit profile</a>
      {#if session}<a href={sessionHref(session)}>Open session</a>{/if}
    </div>
    <BotProfile {slug} panel />
  </div>
{/snippet}

<div class="bot-page" bind:clientWidth={width}>
  {#if !narrow}
    <aside class="left" aria-label="About the bot">{@render profile()}</aside>
  {/if}

  <section class="middle" aria-label="Chat">
    {#if narrow}
      <header class="bar">
        <IconButton label="All bots" icon="chevron-left" size="lg" href={href('bots')} />
        {#if bot?.avatar}<img src={avatarSrc(bot.avatar, session?.status === 'working')} alt="" />{:else}<Icon
            name="sparkle"
          />{/if}
        <h1>{bot?.name ?? slug}</h1>
        <Button size="sm" variant="ghost" onclick={() => (side = 'profile')}>Profile</Button>
        <Button size="sm" variant={open ? 'primary' : 'ghost'} onclick={() => (side = 'desk')}
          >Desk{open ? ` · ${open}` : ''}</Button
        >
      </header>
      {#if ui.phone}<ConnectionBanner />{/if}
    {/if}

    {#if !app.ready}
      <p class="muted">Loading…</p>
    {:else if !bot}
      <EmptyState title="No such bot" body="Pick one in the list." />
    {:else if session?.status === 'paused'}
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
            {#if session.pendingPermission?.questions}
              <QuestionForm {session} questions={session.pendingPermission.questions} />
            {/if}
            {@const ask = session.pendingPermission && !session.pendingPermission.questions}
            <!-- The report is in the desk panel; in one column it shows here, where it is seen. -->
            {@const report = narrow ? bot.report : undefined}
            <BotBar
              {report}
              unread={bot.unread}
              onseen={(at) => void openedChat(slug, at)}
              onread={() => void readReport(slug, report!.at)}
              large={contextLarge(session.context)}
              permission={ask
                ? `${session.pendingPermission!.tool} · ${session.pendingPermission!.summary}`
                : undefined}
              busy={session.status === 'working' || !!session.pendingPermission}
              onfresh={() => void freshStart(session)}
            />
            {#if ask}
              <div class="answer">
                <Button size="sm" variant="primary" onclick={() => sendKeys(session.id, ['1'])}>Yes</Button>
                <Button size="sm" onclick={() => sendKeys(session.id, ['3'])}>No</Button>
              </div>
            {/if}
          </ChatView>
        {/key}
      </div>
    {:else}
      <EmptyState title="{bot.name} is asleep" body="Wake it to chat, or call something in on its desk.">
        <Button variant="primary" disabled={waking} onclick={wake}>Wake {bot.name}</Button>
      </EmptyState>
    {/if}
  </section>

  {#if !narrow}
    <aside class="right" aria-label="Desk"><BotDesk {slug} /></aside>
  {/if}
</div>

{#if narrow}
  <Drawer open={side === 'profile'} title="Profile" onclose={() => (side = null)}>{@render profile()}</Drawer>
  <Drawer open={side === 'desk'} title="Desk" onclose={() => (side = null)}><BotDesk {slug} /></Drawer>
{/if}

<style>
  /* Thirds with three columns; the chat alone (narrow) takes the whole width. */
  .bot-page {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    height: 100%;
    max-height: 100dvh;
    min-height: 0;
    background: var(--bg);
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

  .scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
  }

  /* The panel is narrow: the profile page's own scrolling and margins give way to the panel's. */
  .scroll :global(.profile) {
    height: auto;
    max-height: none;
    background: none;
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
    width: 100%;
    max-width: 52rem;
    margin-inline: auto;
  }

  .bar {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-bottom: var(--hairline) solid var(--line);
  }

  .bar img {
    width: var(--size-tile-lg);
    height: var(--size-tile-lg);
    border-radius: var(--radius-round);
    object-fit: cover;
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

  .answer {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-2);
    padding: 0 var(--space-3) var(--space-1);
  }

  .muted {
    padding: var(--space-3);
    color: var(--muted);
  }
</style>
