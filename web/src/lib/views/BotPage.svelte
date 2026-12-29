<!-- A bot's page (#/bot/<slug>): the chat with it under a header (its picture and name), its desk, and its profile,
     which the header opens. Where the columns do not fit (phone, narrow window) the chat stands alone and the two
     panels open on demand. No terminal here: the Sessions view has it. -->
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
  import { botLook, botState, chatBot } from '../bots.ts';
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
  import TextField from '../components/TextField/TextField.svelte';
  import { api, preload } from '../stores/api.ts';
  import { botSwitch, href } from '../stores/router.svelte.ts';
  import {
    app,
    botSession,
    freshStart,
    loadBots,
    openBot,
    openedChat,
    openOtherChat,
    readReport,
    sessionHref,
    startSession,
    ui,
    upsert,
  } from '../stores/state.svelte.ts';
  import { toastError } from '../stores/toasts.svelte.ts';
  import { store } from '../stored.ts';
  import BotDesk from './BotDesk.svelte';
  import BotProfile from './BotProfile.svelte';

  let { slug }: { slug: string } = $props();

  const bot = $derived(app.bots.find((b) => b.slug === slug));
  // The bot's current session; a fresh start replaces it and this follows.
  const session = $derived(botSession(slug) ?? null);
  const open = $derived(bot ? bot.decisions + (bot.report ? 1 : 0) : 0);
  let width = $state(0);
  const narrow = $derived(ui.phone || (width > 0 && width < 900));
  let side = $state<'profile' | 'desk' | null>(null);
  let waking = $state(false);
  // What is typed to a bot that has no chat to show yet.
  let first = $state('');
  // The profile beside the chat: closed until the header opens it, and open for the next bot too.
  let profileOpen = $state(false);
  function toggleProfile() {
    if (narrow) side = 'profile';
    else profileOpen = !profileOpen;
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
    first = '';
  });

  async function takeChat() {
    const other = bot?.elsewhere;
    if (!bot?.projectId || !other) return;
    waking = true;
    const next = await startSession({
      projectId: bot.projectId,
      kind: 'claude',
      name: bot.name,
      resumeClaudeSessionId: other.claudeSessionId,
      takeOver: true,
    });
    if (next) upsert(app.sessions, next);
    await loadBots();
    waking = false;
  }

  async function wake() {
    if (!bot) return;
    waking = true;
    await openBot(bot);
    waking = false;
  }

  /** A message to a sleeping bot: the server wakes it and types the message once it is up. */
  const sendAsleep = (message: string) => api('botTell', { params: { slug }, body: { message } });

  async function sendFirst(e: SubmitEvent) {
    e.preventDefault();
    const message = first.trim();
    if (!message || waking) return;
    waking = true;
    try {
      await sendAsleep(message);
      first = '';
      await loadBots();
    } catch (err) {
      toastError(err);
    }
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
        {#if !narrow}
          <span class="close"><IconButton label="Close profile" icon="close" onclick={toggleProfile} /></span>
        {/if}
      </div>
      <BotProfile {slug} panel />
    </div>
  {/key}
{/snippet}
{#snippet desk()}{#key slug}<BotDesk {slug} onexplain={() => (side = null)} />{/key}{/snippet}

<div class="bot-page nav-page" class:columns={!narrow} class:with-profile={profileOpen} bind:clientWidth={width}>
  {#if !narrow}
    <!-- Stays mounted while closed: what is typed there keeps saving itself. -->
    <aside id="bot-profile" class="left" aria-label="About the bot">{@render profile()}</aside>
  {/if}

  <section class="middle" aria-label="Chat">
    <header class="bar">
      {#if narrow}<IconButton label="All bots" icon="chevron-left" size="lg" href={href('bots')} />{/if}
      <h1>
        <button
          type="button"
          class="head"
          aria-label="Profile of {bot?.name ?? slug}"
          aria-controls={narrow ? undefined : 'bot-profile'}
          aria-expanded={narrow ? side === 'profile' : profileOpen}
          onclick={toggleProfile}
        >
          <BotAvatar {bot} look={bot && botLook(bot, app.sessions)} />
          <span class="name">{bot?.name ?? slug}</span>
          {#if bot && botState(bot, app.sessions) === 'asleep'}<span class="asleep">asleep</span>{/if}
        </button>
      </h1>
      {#if narrow}
        <Button size="sm" variant={open ? 'primary' : 'ghost'} onclick={() => (side = 'desk')}
          >Desk{open ? ` · ${open}` : ''}</Button
        >
      {/if}
    </header>
    {#if ui.phone}<ConnectionBanner />{/if}

    {#key slug}
      {#if !app.ready}
        <p class="muted">Loading…</p>
      {:else if !bot}
        <EmptyState title="No such bot" body="Pick one in the list." />
      {:else if bot.elsewhere}
        <BotPrompts {slug} />
        <EmptyState
          title="{bot.name} chats on {bot.elsewhere.host}"
          body="It has one chat across your machines. Take over continues it here and stops it there."
        >
          <Button variant="primary" disabled={waking || !bot.projectId} onclick={takeChat}>Take over</Button>
        </EmptyState>
      {:else if session && !session.movedTo}
        {@const asleep = session.status === 'paused'}
        {#if session.otherChat}
          {@const other = session.otherChat}
          <p class="other-chat">
            {other.replaced
              ? `The newer chat from ${other.host} goes on here.`
              : `${other.host} has an older chat too.`}
            <Button size="sm" variant="ghost" onclick={() => void openOtherChat(session)}>
              {other.replaced ? 'Open the one from here' : 'Open it'}
            </Button>
          </p>
        {/if}
        <div class="chat">
          {#key session.id}
            <ChatView {session} bot={chatBot(session, app.bots)} onsend={asleep ? sendAsleep : undefined}>
              {#if asleep}
                <p class="other-chat">
                  {bot.name} is asleep. A message wakes it.
                  <Button size="sm" variant="ghost" disabled={waking} onclick={wake}>Wake {bot.name}</Button>
                </p>
              {/if}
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
                onfresh={asleep ? undefined : () => void freshStart(session)}
              />
            </ChatView>
          {/key}
        </div>
      {:else if session?.movedTo}
        <BotPrompts {slug} />
        <PausedPanel {session} />
      {:else}
        <BotPrompts {slug} />
        <EmptyState title="{bot.name} is asleep" body="A message wakes it.">
          <Button variant="ghost" disabled={waking} onclick={wake}>Wake {bot.name}</Button>
        </EmptyState>
        <form class="first" onsubmit={sendFirst}>
          <TextField label="Message to {bot.name}" hideLabel placeholder="Message to {bot.name}…" bind:value={first} />
          <Button type="submit" variant="primary" disabled={waking || !first.trim()}>Send</Button>
        </form>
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
  .other-chat {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    margin: 0;
    padding: var(--space-1) var(--space-2);
    font-size: var(--text-sm);
    color: var(--muted);
  }

  /* Chat and desk two thirds to one; with the profile open, thirds. The chat alone (narrow) takes the whole width. */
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
    grid-template-columns: minmax(0, 0fr) minmax(0, 2fr) minmax(0, 1fr);
    transition: grid-template-columns var(--duration-base) var(--ease-standard);
  }

  .columns.with-profile {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr);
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
  .columns:not(.with-profile) .left {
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
    font-size: var(--text-base);
  }

  .head {
    --bot-size: var(--size-control-lg);

    display: flex;
    align-items: center;
    gap: var(--space-2);
    max-width: 100%;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .asleep {
    color: var(--muted);
    font-size: var(--text-sm);
    font-weight: normal;
  }

  .close {
    margin-left: auto;
  }

  .first {
    display: flex;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
  }

  .first > :global(.field) {
    flex: 1 1 auto;
  }

  .muted {
    padding: var(--space-3);
    color: var(--muted);
  }
</style>
