<!-- A bot's page (#/bot/<slug>): the chat with it under a header (its picture and name, which lead to its profile
     page) and its desk. Where the two do not fit (phone, narrow window) the chat stands alone and the desk opens on
     demand. No terminal of its own session here (the Sessions view has it); a shell (header toggle, Alt T, a handed command) opens inline. -->
<script module lang="ts">
  // What the columns of another bot show first: read before the switch, so none of them collapses.
  botSwitch.prepare = (slug) => {
    const session = app.sessions.filter((s) => s.bot === slug && !s.parentId && s.status !== 'exited').at(-1);
    return Promise.all([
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
  import { focusChatInput } from '../focusChatInput.ts';
  import ChoiceChip from '../components/ChoiceChip/ChoiceChip.svelte';
  import CommandChip from '../components/CommandChip/CommandChip.svelte';
  import ConnectionBanner from '../components/ConnectionBanner/ConnectionBanner.svelte';
  import Drawer from '../components/Drawer/Drawer.svelte';
  import EmptyState from '../components/EmptyState/EmptyState.svelte';
  import Icon from '../components/Icon/Icon.svelte';
  import IconButton from '../components/IconButton/IconButton.svelte';
  import InlineTerminal from '../components/InlineTerminal/InlineTerminal.svelte';
  import PausedPanel from '../components/PausedPanel/PausedPanel.svelte';
  import EmojiSuggest from '../components/EmojiSuggest/EmojiSuggest.svelte';
  import TextField from '../components/TextField/TextField.svelte';
  import { api, preload } from '../stores/api.ts';
  import { botSwitch, href } from '../stores/router.svelte.ts';
  import {
    app,
    botSession,
    loadBots,
    openBot,
    openedChat,
    openOtherChat,
    readReport,
    startSession,
    ui,
    upsert,
  } from '../stores/state.svelte.ts';
  import { toastError } from '../stores/toasts.svelte.ts';
  import { store } from '../stored.ts';
  import BotDesk from './BotDesk.svelte';
  import BotMenu from './BotMenu.svelte';
  import Attachments from '../components/Attachments/Attachments.svelte';
  import { attachable, setShots, shotsOf, upload, uploading } from '../stores/attachments.svelte.ts';
  import type { Bot } from '../../../../shared/api.ts';

  let { slug }: { slug: string } = $props();

  const bot = $derived(app.bots.find((b) => b.slug === slug));
  // The bot's current session; a fresh start replaces it and this follows.
  const session = $derived(botSession(slug) ?? null);
  const open = $derived(bot ? bot.decisions + (bot.report ? 1 : 0) : 0);
  let width = $state(0);
  const narrow = $derived(ui.phone || (width > 0 && width < 900));
  let deskOpen = $state(false);
  let menu = $state<{ bot: Bot; x: number; y: number } | null>(null);
  let waking = $state(false);
  // What is typed to a bot that has no chat to show yet, and the pictures that go with it.
  let first = $state('');
  let picker = $state<HTMLInputElement>();
  const draftId = $derived(`bot:${slug}`);
  const shots = $derived(shotsOf(draftId));
  const attaching = $derived(uploading(draftId));
  function take(e: Event, data: DataTransfer | null) {
    const files = attachable(e, data);
    if (!files.length) return;
    e.preventDefault();
    void upload(draftId, files);
  }
  // The shell open inside the chat, and all this chat's shells (hidden ones keep running).
  let shellShown = $state<string | null>(null);
  // A closing one is gone at once, so the next toggle starts a fresh shell.
  const shells = $derived(
    app.sessions.filter(
      (s) => s.parentId === session?.id && s.kind === 'shell' && s.status !== 'exited' && !app.closing[s.id],
    ),
  );
  const shellOpen = $derived(shells.some((s) => s.id === shellShown));
  const hasChat = $derived(!!session && !session.movedTo && !bot?.elsewhere && !bot?.runsOn);
  let starting = false;
  /** A new shell below the chat, in `cwd` or the bot's folder; its session id. */
  async function openShell(cwd?: string) {
    if (!session) return;
    const shell = await startSession({ projectId: session.projectId, kind: 'shell', parentId: session.id, cwd });
    if (shell) shellShown = shell.id;
    return shell?.id;
  }
  /** Minimizes the shell on screen, else shows the newest hidden one, else starts one. */
  async function toggleShell() {
    if (shellOpen) shellShown = null;
    else if (shells.length) shellShown = shells.at(-1)!.id;
    else if (!starting) {
      starting = true;
      await openShell();
      starting = false;
    }
  }
  function onkeydown(e: KeyboardEvent) {
    if (!hasChat || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code !== 'KeyT') return;
    e.preventDefault();
    e.stopPropagation();
    void toggleShell();
  }
  // Which view comes back with the sidebar's "Bots".
  $effect(() => {
    if (bot) store('shub.bot.last', slug);
  });
  $effect(() => void loadBots());
  // The page stays across bots: what was open for the last one closes.
  $effect(() => {
    void slug;
    deskOpen = false;
    waking = false;
    first = '';
    shellShown = null;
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

  let emoji = $state<EmojiSuggest>();
  async function sendFirst(e: SubmitEvent) {
    e.preventDefault();
    const message = first.trim();
    if ((!message && !shots.length) || waking || attaching) return;
    const id = draftId;
    const files = shots.map((s) => s.path);
    waking = true;
    try {
      // The server wakes the bot and types the message once it is up.
      await api('botTell', { params: { slug }, body: { message, ...(files.length ? { files } : {}) } });
      first = '';
      setShots(
        id,
        shotsOf(id).filter((s) => !files.includes(s.path)),
      );
      await loadBots();
    } catch (err) {
      toastError(err);
    }
    waking = false;
  }
</script>

<svelte:window onkeydowncapture={onkeydown} />

{#snippet desk()}{#key slug}<BotDesk {slug} onchat={() => (deskOpen = false)} />{/key}{/snippet}

<div class="bot-page nav-page" class:columns={!narrow} bind:clientWidth={width}>
  <section class="middle" aria-label="Chat">
    <header class="bar">
      {#if narrow}<IconButton label="All bots" icon="chevron-left" size="lg" href={href('bots')} />{/if}
      <h1>
        <a class="head" aria-label="Profile of {bot?.name ?? slug}" href={href('bot', slug, 'profile')}>
          <BotAvatar {bot} look={bot && botLook(bot, app.sessions)} />
          <span class="name">{bot?.name ?? slug}</span>
          {#if bot && botState(bot, app.sessions) === 'asleep'}<span class="asleep">asleep</span>{/if}
        </a>
      </h1>
      {#if narrow}
        <Button size="sm" variant={open ? 'primary' : 'ghost'} onclick={() => (deskOpen = true)}
          >Desk{open ? ` · ${open}` : ''}</Button
        >
      {/if}
      {#if hasChat}
        <IconButton
          label={ui.phone ? 'Terminal' : 'Terminal (Alt T)'}
          icon="terminal"
          tone="muted"
          size={ui.phone ? 'lg' : 'sm'}
          pressed={shellOpen}
          onclick={toggleShell}
        />
      {/if}
      {#if bot}
        <IconButton
          label="{bot.name} menu"
          icon="more"
          onclick={(e: MouseEvent) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            menu = { bot, x: r.right, y: r.bottom + 4 };
          }}
        />
      {/if}
    </header>
    {#if ui.phone}<ConnectionBanner />{/if}
    {#key slug}
      {#if !app.ready}
        <p class="muted">Loading…</p>
      {:else if !bot}
        <EmptyState title="No such bot" body="Pick one in the list." />
      {:else if bot.runsOn}
        <BotPrompts {slug} />
        <EmptyState title="{bot.name} runs on {bot.runsOn}" body="Its chat, heartbeat and jobs start only there." />
      {:else if bot.elsewhere}
        <BotPrompts {slug} />
        <EmptyState
          title="{bot.name} chats on {bot.elsewhere.host}"
          body="It has one chat across your machines. Take over continues it here and stops it there."
        >
          <Button variant="primary" disabled={waking || !bot.projectId} onclick={takeChat}>Take over</Button>
        </EmptyState>
      {:else if session && !session.movedTo}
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
            <ChatView {session} bot={chatBot(session, app.bots)}>
              <ChoiceChip {session} phone={ui.phone} />
              <CommandChip {session} phone={ui.phone} onterminal={openShell} />
              <InlineTerminal
                {shells}
                bind:shown={shellShown}
                accent={app.projects.find((p) => p.id === session.projectId)?.accent}
              />
              <BotPrompts {slug} />
              <!-- The report is in the desk panel; in one column it shows here, where it is seen. -->
              {@const report = narrow ? bot.report : undefined}
              <BotBar
                {report}
                unread={bot.unread}
                marked={bot.marked}
                onseen={(at, mark) => void openedChat(slug, at, mark)}
                onread={() => void readReport(slug, report!.at)}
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
        <form
          class="first"
          onsubmit={sendFirst}
          onpaste={(e) => take(e, e.clipboardData)}
          ondragover={(e) => e.dataTransfer?.types.includes('Files') && e.preventDefault()}
          ondrop={(e) => take(e, e.dataTransfer)}
        >
          <Attachments id={draftId} />
          <EmojiSuggest bind:this={emoji} />
          <div class="first-row">
            <IconButton
              label="Attach a picture"
              icon="paperclip"
              disabled={attaching}
              onclick={() => picker?.click()}
            />
            <input
              bind:this={picker}
              type="file"
              accept="image/*"
              multiple
              hidden
              onchange={(e) => {
                void upload(draftId, [...(e.currentTarget.files ?? [])]);
                e.currentTarget.value = '';
              }}
            />
            <TextField
              label="Message to {bot.name}"
              hideLabel
              placeholder="Message to {bot.name}…"
              bind:value={first}
              {@attach focusChatInput}
              oninput={(e: Event) => emoji?.input(e)}
              onkeydown={(e: KeyboardEvent) => emoji?.keydown(e)}
              onblur={emoji?.close}
            />
            <Button type="submit" variant="primary" disabled={waking || attaching || (!first.trim() && !shots.length)}
              >Send</Button
            >
          </div>
        </form>
      {/if}
    {/key}
  </section>

  {#if !narrow}
    <aside class="right" aria-label="Desk">{@render desk()}</aside>
  {/if}
</div>

<BotMenu bind:menu />

{#if narrow}
  <Drawer open={deskOpen} title="Desk" onclose={() => (deskOpen = false)}>{@render desk()}</Drawer>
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

  /* Chat and desk two thirds to one. The chat alone (narrow) takes the whole width. */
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
    grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  }

  aside {
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-left: var(--hairline) solid var(--line);
    background: var(--bg);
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
    --bot-size: var(--size-tile-lg);

    display: flex;
    align-items: center;
    gap: var(--space-2);
    max-width: 100%;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-decoration: none;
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

  .first {
    padding: var(--space-2) var(--space-3);
  }

  .first-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .first-row > :global(.field) {
    flex: 1 1 auto;
  }

  .muted {
    padding: var(--space-3);
    color: var(--muted);
  }
</style>
