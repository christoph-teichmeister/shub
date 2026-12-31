<script lang="ts">
  import Attachments from '../components/Attachments/Attachments.svelte';
  import Linked from '../components/Linked/Linked.svelte';
  import EmojiSuggest from '../components/EmojiSuggest/EmojiSuggest.svelte';
  import { setShots, shotsOf, upload, uploading } from '../stores/attachments.svelte.ts';
  import { slide } from 'svelte/transition';
  import { motionMs } from '../motion.ts';
  import BotAvatar from '../components/BotAvatar/BotAvatar.svelte';
  // Phone layout (viewport < 700 px), same routes as the desktop: #/ is the overview, #/p/<id>/<session> a terminal.
  import BotBar from '../components/BotBar/BotBar.svelte';
  import BotPrompts from '../components/BotPrompts/BotPrompts.svelte';
  import StatusBadge from '../components/StatusBadge/StatusBadge.svelte';
  import { sessionLook, botsBadge, chatBot, replacedBy } from '../bots.ts';
  import ChatView from '../components/ChatView/ChatView.svelte';
  import ConnectionBanner from '../components/ConnectionBanner/ConnectionBanner.svelte';
  import ChoiceChip from '../components/ChoiceChip/ChoiceChip.svelte';
  import CommandChip from '../components/CommandChip/CommandChip.svelte';
  import MachineSwitcher from '../components/MachineSwitcher/MachineSwitcher.svelte';
  import { fleet } from '../stores/machines.svelte.ts';
  import {
    type OldSession,
    type ServiceContainer,
    type Session,
    type SessionStatus,
    type PermissionDialog,
  } from '../../../../shared/api.ts';
  import Button from '../components/Button/Button.svelte';
  import Dialog from '../components/Dialog/Dialog.svelte';
  import TextField from '../components/TextField/TextField.svelte';
  import Icon from '../components/Icon/Icon.svelte';
  import QuestionForm from '../components/QuestionForm/QuestionForm.svelte';
  import Menu, { type MenuItem } from '../components/Menu/Menu.svelte';
  import ConfirmDialog, { type Confirm } from './Main/ConfirmDialog.svelte';
  import IconButton from '../components/IconButton/IconButton.svelte';
  import ProjectIcon from '../components/ProjectIcon/ProjectIcon.svelte';
  import ServicesTree from '../components/ServicesTree/ServicesTree.svelte';
  import StatusDot from '../components/StatusDot/StatusDot.svelte';
  import PausedPanel from '../components/PausedPanel/PausedPanel.svelte';
  import TerminalView from '../components/TerminalView/TerminalView.svelte';
  import ContinueHere from './Main/ContinueHere.svelte';
  import Conflicts from '../components/Conflicts/Conflicts.svelte';
  import UsageMeters from '../components/UsageMeters/UsageMeters.svelte';
  import Wordmark from '../components/Wordmark/Wordmark.svelte';
  import { blocksYou, idleWithAgents, statusLabel } from '../status.ts';
  import { childLabel, childStart, sessionsIn } from '../children.ts';
  import { api } from '../stores/api.ts';
  import { href, router } from '../stores/router.svelte.ts';
  import {
    askFreshStart,
    readReport,
    openedChat,
    app,
    childrenOf,
    needsYouCount,
    openChild,
    sendKeys,
    sessionHref,
    sessionsOf,
    startSession,
    ui,
    turnOf,
  } from '../stores/state.svelte.ts';
  import { serviceAction, serviceInspect, serviceLogs, watchServices } from '../stores/services.ts';
  import { pushEnabled, pushSupported, subscribePush } from '../stores/push.ts';
  import { toast, toastError } from '../stores/toasts.svelte.ts';
  import { shortAge } from '../format.ts';
  import { alwaysOption } from '../permissionDialog.ts';
  import { store, stored } from '../stored.ts';

  const route = $derived(router.route);
  const bots = $derived(botsBadge(app.bots, app.sessions));
  const open = $derived<Session | null>(
    route.name === 'global'
      ? (app.sessions.find((s) => s.kind === 'global') ?? null)
      : route.name === 'project'
        ? ((route.sessionId ? app.sessions.find((s) => s.id === route.sessionId) : sessionsOf(route.projectId)[0]) ??
          null)
        : null,
  );
  // The open session's panes (a second Claude, terminals): the open one may be a pane itself.
  const panes = $derived.by(() => {
    const root = open?.parentId ? (app.sessions.find((s) => s.id === open.parentId) ?? open) : open;
    return root ? [root, ...childrenOf(root.id)] : [];
  });
  const projectOf = (s: Session) => app.projects.find((p) => p.id === s.projectId) ?? null;
  // The global Claude is a side channel: a quiet row under "More", in the sections only while it really blocks.
  const globalClaude = $derived(app.sessions.find((s) => s.kind === 'global') ?? null);
  const visible = $derived(
    app.sessions.filter((s) => s.kind !== 'shell' && (s.kind !== 'global' || blocksYou(s))).map(turnOf),
  );
  // Where you are needed first (needs you, your turn), then Claude at work; the quiet rest folds into one "More".
  const SECTIONS: { status: SessionStatus; title: string }[] = [
    { status: 'needs-you', title: 'Needs you' },
    { status: 'your-turn', title: 'Your turn' },
    { status: 'working', title: 'Working' },
  ];
  const QUIET: { status: SessionStatus; title: string }[] = [
    { status: 'new', title: 'Not started' },
    { status: 'waiting', title: 'Waiting' },
    { status: 'done', title: 'Done' },
  ];
  const quiet = $derived(visible.filter((s) => QUIET.some((q) => q.status === s.status)));

  /** Worktrees sessions created with no Claude of shub's running there: a tap starts or resumes one. */
  const dormant = $derived(app.children.filter((w) => !sessionsIn(w, app.sessions).length));

  // Conversations other hosts of the group ran, merged into this list with their host as a badge. The sync only
  // lists them (the machine chips below switch to another machine's own live sessions).
  let others = $state<OldSession[]>([]);
  const projectIds = $derived(app.projects.map((p) => p.id).join(','));
  let visibleTick = $state(0);
  $effect(() => {
    const onShow = () => document.visibilityState === 'visible' && visibleTick++;
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  });
  let fetchedAt = 0;
  let fetchedIds = '';
  let fetchGen = 0; // a skipped refetch must not cancel the run in flight, so no effect cleanup
  $effect(() => {
    void visibleTick; // refetch when the phone comes back from the background, at most once a minute
    const now = Date.now();
    if (projectIds === fetchedIds && now - fetchedAt < 60_000) return;
    fetchedAt = now;
    fetchedIds = projectIds;
    const ids = projectIds ? projectIds.split(',') : [];
    const gen = ++fetchGen;
    const lists: OldSession[][] = [];
    // A few requests at a time: 30 projects must not mean 30 parallel GETs.
    const next = async () => {
      for (let id; (id = ids.shift()) !== undefined;)
        lists.push(await api<OldSession[]>('oldSessions', { params: { id } }).catch(() => []));
    };
    void Promise.all([next(), next(), next(), next()]).then(
      () =>
        gen !== fetchGen ||
        (others = lists
          .flat()
          .filter((o) => o.host && o.resumable !== false)
          .slice(0, 20)),
    );
  });
  async function resumeOther(o: OldSession) {
    const s = await startSession({
      projectId: o.projectId,
      kind: 'claude',
      name: o.firstPrompt.slice(0, 40),
      resumeClaudeSessionId: o.claudeSessionId,
      fork: true, // always safe from the phone; taking a conversation over is the desktop overlay's explicit button
    });
    if (s) location.hash = sessionHref(s);
  }
  // A fresh start of the open bot replaces its session: follow it.
  $effect(() => {
    if (!app.jump) return;
    if (app.jump.from === open?.id) location.hash = sessionHref(app.jump.to);
    app.jump = null;
  });
  // A device that missed that (asleep, an old push link) still lands on the bot's current chat.
  $effect(() => {
    const next = open && replacedBy(open, app.sessions);
    if (next) location.hash = sessionHref(next);
  });

  // Claude sessions open as a chat, the live terminal stays one tap away (and is the only view of a shell).
  let terminalIds = $state<Record<string, boolean>>({});
  // A paused one keeps its chat (a message wakes it), unless it moved to another host.
  const chat = $derived(!!open && open.kind !== 'shell' && !open.movedTo && !terminalIds[open.id]);

  let picking = $state(false);
  let showServices = $state(false);
  // One menu instead of two header buttons: chat/terminal and services.
  let confirm = $state<Confirm | null>(null);
  let menuAt = $state<{ x: number; y: number } | null>(null);
  const menuItems = $derived<MenuItem[]>(
    open
      ? [
          ...(!open.movedTo ? [{ id: 'view', label: chat ? 'Show terminal' : 'Show chat' }] : []),
          ...(open.bot && open.status !== 'paused'
            ? [{ id: 'fresh', label: 'Fresh start', disabled: open.status === 'working' || !!open.pendingPermission }]
            : []),
          ...(open.kind === 'claude' ? [{ id: 'services', label: showServices ? 'Hide services' : 'Services' }] : []),
        ]
      : [],
  );
  function onMenu(id: string) {
    menuAt = null;
    if (!open) return;
    if (id === 'view') terminalIds[open.id] = chat;
    else if (id === 'fresh') confirm = askFreshStart(open);
    else showServices = !showServices;
  }
  let services = $state<ServiceContainer[]>([]);
  let message = $state('');

  $effect(() => watchServices(showServices && open?.kind === 'claude' ? open.id : null, (list) => (services = list)));

  const projectName = (s: Session) => projectOf(s)?.name ?? 'Global Claude';

  // Phone push is the point of the phone view: offer it once, where the user lands, not three screens deep.
  const PUSH_HIDE = 'shub.pushPrompt';
  let pushOffer = $state(false);
  $effect(() => {
    if (stored(PUSH_HIDE) || !pushSupported() || Notification.permission === 'denied') return;
    void pushEnabled().then((on) => (pushOffer = !on));
  });
  const hidePushOffer = () => {
    pushOffer = false;
    store(PUSH_HIDE, '1');
  };
  async function turnOnPush() {
    await subscribePush().then(() => {
      pushOffer = false;
      toast('Push is on: you get a ping when a session needs you');
    }, toastError);
  }

  // The permission question: one line until tapped (the terminal shows the full command anyway).
  let askOpen = $state(false);
  $effect(() => {
    void open?.pendingPermission?.summary;
    askOpen = false;
  });

  // "Always" sits on another digit per dialog and some offer none ("2" is "No" there): read the dialog, show the
  // button only when it has such an option, and answer against the text that was read.
  const asking = $derived(
    open?.pendingPermission && !open.pendingPermission.questions && !open.bot ? open.id : undefined,
  );
  let always = $state<{ id: string; key: string; text: string; label: string } | null>(null);
  $effect(() => {
    const id = asking;
    void open?.pendingPermission?.summary;
    always = null;
    if (!id) return;
    let stale = false;
    const load = () =>
      api<{ dialog: PermissionDialog | null }>('sessionPermission', { params: { id } }).then(
        ({ dialog }) => {
          const option = dialog && alwaysOption(dialog);
          if (!stale) always = option ? { id, text: dialog.text, ...option } : null;
        },
        () => {}, // no dialog to read: Yes and No still work
      );
    void load();
    const timer = setInterval(() => void load(), 2000);
    return () => ((stale = true), clearInterval(timer));
  });
  const allowAlways = ({ id, key, text }: { id: string; key: string; text: string }) =>
    void api('sessionPermissionAnswer', { params: { id }, body: { key, text } }).catch(toastError);

  // Quick keys cost a row; a phone keyboard has no Esc or arrows, so they start shown and the choice sticks.
  const KEYS_SHOWN = 'shub.quickKeys';
  let keysShown = $state(stored(KEYS_SHOWN) !== '0');
  function toggleKeys() {
    keysShown = !keysShown;
    store(KEYS_SHOWN, keysShown ? '1' : '0');
  }

  // Pictures: the picker (or camera) hands each file to the composer; they go out with the message.
  let fileInput = $state<HTMLInputElement>();
  function attach(e: Event & { currentTarget: HTMLInputElement }) {
    const files = [...(e.currentTarget.files ?? [])];
    e.currentTarget.value = '';
    if (open && files.length) void upload(open.id, files);
  }

  // New session sheet: pinned projects, plus a search over all of them once the list gets long.
  let pickQuery = $state('');
  const pickable = $derived.by(() => {
    const q = pickQuery.trim().toLowerCase();
    return q
      ? app.projects.filter((p) => p.name.toLowerCase().includes(q))
      : app.projects.filter((p) => p.visibility === 'pinned');
  });

  async function newIn(projectId: string | null) {
    picking = false;
    pickQuery = '';
    const s = await startSession({ projectId, kind: projectId ? 'claude' : 'global' });
    if (s) location.hash = sessionHref(s);
  }

  let emoji = $state<EmojiSuggest>();
  async function send(e: SubmitEvent) {
    e.preventDefault();
    if (!open || uploading(open.id)) return;
    const { id } = open;
    const text = message;
    const shots = shotsOf(id);
    message = '';
    setShots(id, []);
    const sent = shots.length
      ? await api('sessionPaste', {
          params: { id },
          body: { text: text || ' ', submit: true, files: shots.map((s) => s.path) },
        }).then(
          () => true,
          (err: unknown) => (toastError(err), false),
        )
      : await sendKeys(id, text ? [text, 'Enter'] : ['Enter']);
    // Not sent: text and files come back, ahead of anything added meanwhile.
    if (sent) return;
    setShots(id, [...shots, ...shotsOf(id)]);
    if (text) message = message ? `${text} ${message}` : text;
  }

  // Ctrl C ends what Claude is doing: the first tap arms it, the second sends.
  let armed = $state(false);
  let armTimer: ReturnType<typeof setTimeout> | undefined;
  function quick(id: string, key: string) {
    if (key !== 'C-c') return void sendKeys(id, [key]);
    if (!armed) {
      armed = true;
      clearTimeout(armTimer);
      armTimer = setTimeout(() => (armed = false), 3000);
      return;
    }
    armed = false;
    void sendKeys(id, [key]);
  }

  const QUICK: { label: string; key: string; aria?: string }[] = [
    { label: 'Esc', key: 'Escape' },
    { label: 'Ctrl C', key: 'C-c' },
    { label: '↑', key: 'Up', aria: 'Arrow up' },
    { label: '↓', key: 'Down', aria: 'Arrow down' },
    // Claude's fullscreen UI scrolls its chat on these, whatever the touch swipe does.
    { label: 'PgUp', key: 'PageUp', aria: 'Page up' },
    { label: 'PgDn', key: 'PageDown', aria: 'Page down' },
    { label: 'Tab', key: 'Tab' },
    { label: '/', key: '/', aria: 'Slash' },
  ];
</script>

<!-- A bot's session says so: its avatar before the name. -->
{#snippet botMark(s: Session)}
  {#if s.bot}
    <BotAvatar bot={chatBot(s, app.bots)} alt="Bot" />
  {/if}
{/snippet}

{#if open}
  {@const p = projectOf(open)}
  <div class="term-page nav-page">
    <header class="bar">
      <IconButton label="Back to overview" icon="chevron-left" size="lg" href={href()} />
      {#snippet title()}
        {#if open.bot}<BotAvatar bot={chatBot(open, app.bots)} look={sessionLook(open, app.bots, app.sessions)} />{/if}
        <div class="grow">
          <h1 class="name">{chatBot(open, app.bots)?.name ?? open.name}</h1>
          <span class="sub status" class:needs={open.status === 'needs-you'}
            ><StatusDot status={turnOf(open).status} idle={idleWithAgents(open)} />{p?.name ?? 'Global Claude'} · {statusLabel(
              turnOf(open),
            )}</span
          >
        </div>
      {/snippet}
      {#if open.bot}
        <a class="bot-link" href={href('bot', open.bot)} aria-label="Desk of {chatBot(open, app.bots)?.name}"
          >{@render title()}</a
        >
      {:else}{@render title()}{/if}
      {#if open.kind !== 'shell'}
        <IconButton
          label="More"
          icon="more"
          size="lg"
          pressed={!!menuAt}
          onclick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            menuAt = { x: r.right, y: r.bottom };
          }}
        />
      {/if}
    </header>
    <ConnectionBanner />

    {#if panes.length > 1}
      <nav class="panes" aria-label="Panes">
        {#each panes as s (s.id)}
          <a
            href={sessionHref(s)}
            aria-current={s.id === open.id ? 'page' : undefined}
            class:needs={s.status === 'needs-you'}>{s.name}</a
          >
        {/each}
      </nav>
    {/if}

    {#if showServices}
      <div class="services" transition:slide={{ duration: motionMs() }}>
        <ServicesTree
          containers={services}
          onaction={(a, c) => serviceAction(a, c, open)}
          loadLogs={serviceLogs}
          loadInspect={serviceInspect}
        />
      </div>
    {/if}

    {#key open.id}
      {#if open.status === 'paused' && !chat}
        <PausedPanel session={open} />
      {:else if !chat}
        <TerminalView sessionId={open.id} accent={p?.accent} label={open.name} compact follow />
      {/if}
    {/key}

    {#snippet prompts()}
      {#if open.bot}
        {@const bot = app.bots.find((b) => b.slug === open.bot)}
        {@const report = bot?.report}
        <BotBar
          {report}
          unread={bot?.unread}
          marked={bot?.marked}
          onseen={(at, mark) => void openedChat(open.bot!, at, mark)}
          onread={() => void readReport(open.bot!, report!.at)}
        />
        <BotPrompts slug={open.bot} />
      {/if}
      <ChoiceChip session={open} phone />
      <CommandChip
        session={open}
        phone
        onterminal={async (cwd) => {
          const shell = await startSession({
            projectId: open.projectId,
            kind: 'shell',
            parentId: panes[0]?.id ?? open.id,
            cwd,
          });
          if (shell) location.hash = sessionHref(shell);
          return shell?.id;
        }}
      />

      {#if open.pendingPermission && !open.bot}
        {@const isQuestion = open.pendingPermission.tool === 'AskUserQuestion'}
        <div
          class="permission"
          role="group"
          aria-label="Answer the permission question"
          transition:slide={{ duration: motionMs() }}
        >
          {#if isQuestion && open.pendingPermission.questions}
            <QuestionForm session={open} questions={open.pendingPermission.questions} quoted />
          {:else}
            <button
              type="button"
              class="ask-line"
              class:open={askOpen}
              aria-expanded={askOpen}
              onclick={() => (askOpen = !askOpen)}
            >
              <Icon name={askOpen ? 'chevron-down' : 'chevron-right'} size="sm" />
              {#if !isQuestion}<span class="ask-tool">Allow {open.pendingPermission.tool}?</span>{/if}
              <span class="ask-summary">{open.pendingPermission.summary}</span>
            </button>
          {/if}
          {#if !isQuestion}
            <div class="big">
              <button type="button" class="key yes" onclick={() => sendKeys(open.id, ['1'])}>Yes</button>
              <button type="button" class="key no" onclick={() => sendKeys(open.id, ['Escape'])}>No</button>
              {#if always}
                <button type="button" class="key always" title={always.label} onclick={() => allowAlways(always!)}
                  >Always</button
                >
              {/if}
            </div>
          {/if}
        </div>
      {/if}

      <!-- Esc, arrows and Ctrl C belong to the terminal; the chat has attach and stop in its composer. -->
      {#if keysShown && !chat && !open.movedTo}
        <div class="quick" role="group" aria-label="Quick keys" transition:slide={{ duration: motionMs() }}>
          {#each QUICK as q (q.key)}
            <button
              type="button"
              class="qk"
              class:armed={q.key === 'C-c' && armed}
              aria-label={q.key === 'C-c' && armed ? 'Tap again to send Ctrl C' : q.aria}
              onclick={() => quick(open.id, q.key)}>{q.key === 'C-c' && armed ? 'Tap again' : q.label}</button
            >
          {/each}
        </div>
      {/if}
    {/snippet}

    {#if chat}
      {#key open.id}
        <ChatView session={open} bot={chatBot(open, app.bots)}>{@render prompts()}</ChatView>
      {/key}
    {:else}
      {@render prompts()}
    {/if}

    <input
      bind:this={fileInput}
      type="file"
      accept="image/*"
      multiple
      hidden
      aria-label="Pictures to send"
      onchange={attach}
    />

    <!-- Moved to another host: nothing here takes input, the panel offers the ways on. -->
    {#if !chat && !open.movedTo}
      <form class="input" onsubmit={send}>
        <div class="composer">
          <Attachments id={open.id} />
          <EmojiSuggest bind:this={emoji} />
          <div class="composer-row">
            <button
              type="button"
              class="composer-action"
              aria-label="Toggle quick keys"
              aria-pressed={keysShown}
              title="Toggle quick keys"
              onclick={toggleKeys}><Icon name={keysShown ? 'chevron-down' : 'terminal'} /></button
            >
            <button
              type="button"
              class="composer-action"
              aria-label="Attach a picture"
              title="Attach a picture"
              disabled={uploading(open.id)}
              onclick={() => fileInput?.click()}><Icon name="paperclip" /></button
            >
            <label class="visually-hidden" for="phone-msg">Message to Claude</label>
            <input
              id="phone-msg"
              bind:value={message}
              oninput={(e) => emoji?.input(e)}
              onkeydown={(e) => emoji?.keydown(e)}
              onblur={emoji?.close}
              placeholder="Message to Claude…"
              autocomplete="off"
              enterkeyhint="send"
            />
            <button type="submit" class="composer-action" aria-label="Send" disabled={uploading(open.id)}
              ><Icon name="send" /></button
            >
          </div>
        </div>
      </form>
    {/if}
  </div>
{:else}
  <div class="overview nav-page">
    <header class="bar">
      <span class="grow"><Wordmark needsYou={needsYouCount() > 0} /></span>
      <Conflicts />
      <IconButton label="Search projects" icon="search" size="lg" onclick={() => (ui.search = true)} />
      <IconButton label="Settings" icon="gear" size="lg" href={href('settings')} />
    </header>
    {#if fleet.list.length}<MachineSwitcher />{/if}
    <ConnectionBanner />
    <ContinueHere />
    <div class="usage-slot"><UsageMeters /></div>
    <a class="bots-entry" href={href('bots')}>
      <Icon name="sparkle" />
      <span class="grow">Bots</span>
      {#if bots.decisions}<StatusBadge text="{bots.decisions} open" />{/if}
      {#if bots.unread}<span class="bots-dot" role="img" aria-label="Something new"></span>{/if}
      <Icon name="chevron-right" size="sm" />
    </a>

    {#if pushOffer}
      <section class="offer" aria-label="Push notifications">
        <Icon name="bell" />
        <p class="grow">Get a ping when a session needs you, even with shub closed.</p>
        <Button variant="primary" onclick={turnOnPush}>Turn on</Button>
        <Button variant="ghost" onclick={hidePushOffer}>Not now</Button>
      </section>
    {/if}

    {#each SECTIONS as sec (sec.status)}
      {@const list = visible.filter((s) => s.status === sec.status)}
      {#if list.length}
        <section class="section" aria-labelledby="h-{sec.status}">
          <h2 id="h-{sec.status}" class:needs={sec.status === 'needs-you'}>{sec.title} · {list.length}</h2>
          {#each list as s (s.id)}
            {@const p = projectOf(s)}
            {#if sec.status === 'needs-you'}
              <article class="card needs-card">
                <div class="card-head">
                  {#if p}<ProjectIcon icon={p.resolvedIcon} name={p.name} />{:else}<Icon name="sparkle" />{/if}
                  {@render botMark(s)}
                  <span class="grow stack"
                    ><span class="strong">{s.name}</span><span class="sub">{projectName(s)}</span></span
                  >
                  <span class="sub age">{shortAge(s.lastActivityAt)}</span>
                </div>
                {#if s.pendingPermission}
                  {@const isQuestion = s.pendingPermission.tool === 'AskUserQuestion'}
                  {#if isQuestion && s.pendingPermission.questions}
                    <QuestionForm session={s} questions={s.pendingPermission.questions} />
                  {:else}
                    <p class="ask">
                      <Linked
                        text={isQuestion
                          ? s.pendingPermission.summary
                          : `Allow: ${s.pendingPermission.tool} · ${s.pendingPermission.summary}?`}
                      />
                    </p>
                  {/if}
                  <div class="card-actions">
                    {#if !isQuestion}
                      <Button variant="primary" onclick={() => sendKeys(s.id, ['1'])}>Yes</Button>
                      <Button onclick={() => sendKeys(s.id, ['Escape'])}>No</Button>
                    {/if}
                    <a class="open" href={sessionHref(s)}>Open</a>
                  </div>
                {:else if s.pendingCommands?.length}
                  <p class="ask">{statusLabel(s)} · {s.pendingCommands[0].command}</p>
                  <div class="card-actions">
                    <a class="open" href={sessionHref(s)}>Open</a>
                  </div>
                {:else}
                  <div class="card-actions">
                    <a class="open" href={sessionHref(s)}>Open terminal</a>
                  </div>
                {/if}
              </article>
            {:else}
              <a class="card row" href={sessionHref(s)}>
                <StatusDot status={s.status} idle={idleWithAgents(s)} />
                {@render botMark(s)}
                <span class="grow stack"
                  ><span class="row-name">{s.name}</span><span class="sub">{projectName(s)}</span></span
                >
                <span class="sub age">{sec.status === 'working' ? shortAge(s.lastActivityAt) : statusLabel(s)}</span>
              </a>
            {/if}
          {/each}
        </section>
      {/if}
    {/each}
    {#if quiet.length || globalClaude || others.length || dormant.length}
      <details class="more">
        <summary>More · {quiet.length + others.length + dormant.length + (globalClaude ? 1 : 0)}</summary>
        {#if globalClaude}
          <a class="card row" href={sessionHref(globalClaude)}>
            <Icon name="sparkle" size="sm" />
            <span class="grow stack"
              ><span class="row-name">Global Claude</span><span class="sub">{statusLabel(globalClaude)}</span></span
            >
          </a>
        {/if}
        {#each QUIET as q (q.status)}
          {#each quiet.filter((s) => s.status === q.status) as s (s.id)}
            <a class="card row" href={sessionHref(s)}>
              <StatusDot status={s.status} idle={idleWithAgents(s)} />
              <span class="grow stack"
                ><span class="row-name">{s.name}</span><span class="sub">{projectName(s)}</span></span
              >
              <span class="sub age">{q.title}</span>
            </a>
          {/each}
        {/each}
        {#if others.length}
          <section class="section" aria-labelledby="h-others">
            <h2 id="h-others">On other machines · {others.length}</h2>
            {#each others as o (o.claudeSessionId)}
              <button class="card row child" onclick={() => resumeOther(o)}>
                <span class="grow stack"
                  ><span class="row-name">{o.firstPrompt.slice(0, 60)}</span><span class="sub"
                    >{app.projects.find((p) => p.id === o.projectId)?.name} · {shortAge(o.lastAt)}</span
                  ></span
                >
                <span class="sub">{o.host}{o.running ? ' · running' : ''} · {o.running ? 'Fork' : 'Resume'}</span>
              </button>
            {/each}
          </section>
        {/if}
        {#if dormant.length}
          <section class="section" aria-labelledby="h-worktrees">
            <h2 id="h-worktrees">Worktrees · {dormant.length}</h2>
            {#each dormant as w (w.path)}
              <button
                type="button"
                class="card row child"
                class:merged={w.state === 'merged'}
                disabled={!childStart(w)}
                onclick={() => openChild(w)}
              >
                <Icon name="folder" size="sm" />
                <span class="grow">{app.projects.find((p) => p.id === w.projectId)?.name ?? ''} · {w.name}</span>
                {#if w.conversation && !w.busy}<Icon
                    name="message"
                    size="sm"
                    label="Has a conversation to resume"
                  />{/if}
                <span class="sub">{childLabel(w)}</span>
              </button>
            {/each}
          </section>
        {/if}
      </details>
    {/if}
    {#if !SECTIONS.some((sec) => visible.some((s) => s.status === sec.status))}
      <p class="empty">Nothing needs you right now.</p>
    {/if}

    <button type="button" class="fab" aria-label="New session" onclick={() => (picking = true)}
      ><Icon name="plus" /></button
    >
  </div>
{/if}

{#if menuAt && menuItems.length}
  <Menu
    label="Session"
    items={menuItems}
    x={menuAt.x - 200}
    y={menuAt.y}
    onselect={onMenu}
    onclose={() => (menuAt = null)}
  />
{/if}

<Dialog
  open={picking}
  title="New session in"
  onclose={() => {
    picking = false;
    pickQuery = '';
  }}
>
  <div class="pick">
    {#if app.projects.length > 5}
      <TextField label="Find a project" hideLabel placeholder="Find a project…" bind:value={pickQuery} />
    {/if}
    {#if !pickQuery.trim()}<Button block onclick={() => newIn(null)}>Global Claude</Button>{/if}
    {#each pickable as p (p.id)}
      <Button block onclick={() => newIn(p.id)}>{p.name}</Button>
    {/each}
    {#if pickQuery.trim() && !pickable.length}<p class="empty">No project matches.</p>{/if}
  </div>
</Dialog>

<ConfirmDialog bind:confirm />

<style>
  .bots-entry {
    display: flex;
    align-items: center;
    gap: var(--space-2-5);
    min-height: var(--size-touch);
    padding: var(--space-2) var(--space-3);
    border-bottom: var(--hairline) solid var(--line);
    color: var(--fg);
    text-decoration: none;
    font-weight: var(--weight-semibold);
  }

  .bots-dot {
    width: var(--space-2);
    height: var(--space-2);
    border-radius: var(--radius-round);
    background: var(--primary);
  }

  .bot-link {
    display: flex;
    flex: 1 1 auto;
    min-width: 0;
    align-items: center;
    gap: var(--space-2);
    color: inherit;
    text-decoration: none;
  }

  .panes {
    display: flex;
    gap: var(--space-2);
    padding: var(--space-1-5) var(--space-3);
    overflow-x: auto;
  }

  .panes a {
    flex: none;
    display: inline-flex;
    align-items: center;
    min-height: var(--size-control-md);
    padding: 0 var(--space-3);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    color: var(--muted);
    text-decoration: none;
  }

  .panes a[aria-current='page'] {
    color: var(--fg);
    border-color: var(--primary);
  }

  .panes a.needs {
    color: var(--status-needs-you-fg);
    border-color: var(--status-needs-you);
  }

  .overview,
  .term-page {
    min-height: 100%;
    display: flex;
    flex-direction: column;
    background: var(--bg);
  }

  .term-page {
    height: 100%;
    height: 100dvh;
  }

  /* Chat and terminal swap without a jump. */
  .term-page > :global(.chat) {
    animation: fade-in var(--duration-base) var(--ease-standard);
  }

  @keyframes fade-in {
    from {
      opacity: 0;
    }
  }

  .overview {
    gap: var(--space-5);
    padding: 0 max(var(--space-4), env(safe-area-inset-right)) 5.5rem max(var(--space-4), env(safe-area-inset-left));
  }

  .bar {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: calc(var(--space-3) + env(safe-area-inset-top)) var(--space-1) var(--space-3);
  }

  .term-page .bar {
    padding: calc(var(--space-2) + env(safe-area-inset-top)) var(--space-3) var(--space-2);
    border-bottom: var(--hairline) solid var(--line);
  }

  .grow {
    flex: 1 1 auto;
    min-width: 0;
  }

  .name {
    margin: 0;
    overflow: hidden;
    font-size: var(--text-base);
    font-weight: var(--weight-semibold);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sub {
    font-size: var(--text-sm);
    color: var(--fg-2);
  }

  .status {
    display: flex;
    align-items: center;
    gap: var(--space-1-5);
    overflow: hidden;
    white-space: nowrap;
  }

  .age {
    flex: none;
    white-space: nowrap;
  }

  .stack {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .stack > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .offer {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-3-5);
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-lg);
    background: var(--panel);
  }

  .offer p {
    margin: 0;
  }

  .needs {
    color: var(--status-needs-you);
  }

  .section {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  h2 {
    margin: 0;
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
    letter-spacing: var(--tracking-label);
    text-transform: uppercase;
    color: var(--muted);
  }

  .card {
    display: flex;
    flex-direction: column;
    gap: var(--space-2-5);
    padding: var(--space-3) var(--space-3-5);
    border: var(--hairline) solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--panel);
    color: var(--fg);
    text-decoration: none;
  }

  .card.row {
    flex-direction: row;
    align-items: center;
    min-height: var(--size-touch);
  }

  .row-name {
    font-weight: var(--weight-medium);
  }

  .child {
    font: inherit;
    text-align: left;
  }

  .child.merged {
    opacity: 0.55;
  }

  .needs-card {
    border-color: var(--status-needs-you);
    background: var(--status-needs-you-bg);
  }

  .needs-card .sub {
    color: var(--status-needs-you-fg);
  }

  .card-head {
    display: flex;
    align-items: center;
    gap: var(--space-2-5);
  }

  .strong {
    font-weight: var(--weight-medium);
  }

  .ask {
    margin: 0;
    font-family: var(--font-mono);
    font-size: var(--text-md);
    color: var(--status-needs-you-fg);
  }

  .card-actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .open {
    display: inline-flex;
    align-items: center;
    min-height: var(--size-touch);
    margin-left: auto;
    padding: 0 var(--space-3);
    border: var(--hairline) solid var(--status-needs-you);
    border-radius: var(--radius-md);
    color: var(--status-needs-you-fg);
    font-weight: var(--weight-medium);
    text-decoration: none;
  }

  .empty {
    margin: 0;
    color: var(--muted);
  }

  /* Always in thumb reach, however long the list gets. */
  .fab {
    position: fixed;
    right: max(var(--space-4), env(safe-area-inset-right));
    bottom: calc(var(--space-4) + env(safe-area-inset-bottom));
    width: 3.5rem;
    height: 3.5rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: 50%;
    background: var(--primary);
    color: var(--primary-fg);
    box-shadow: 0 4px 14px var(--shadow);
    cursor: pointer;
  }

  .usage-slot {
    display: flex;
  }

  .more {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .more > summary {
    min-height: var(--size-touch);
    display: flex;
    align-items: center;
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
    letter-spacing: var(--tracking-label);
    text-transform: uppercase;
    color: var(--muted);
    cursor: pointer;
  }

  .pick {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .services {
    max-height: 45vh;
    overflow: auto;
    border-bottom: var(--hairline) solid var(--line);
    background: var(--panel);
  }

  .permission {
    /* Grows as tall as its question; scrolls only when the screen is too small for it. */
    flex: 0 1 auto;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3) var(--space-3);
    border-top: var(--ring) solid var(--status-needs-you);
    background: var(--status-needs-you-bg);
  }

  /* One line until tapped: the terminal above already shows the whole command. */
  .ask-line {
    display: flex;
    gap: var(--space-2);
    min-height: var(--size-control-md);
    padding: 0;
    border: 0;
    background: none;
    color: var(--status-needs-you-fg);
    font: inherit;
    font-family: var(--font-mono);
    font-size: var(--text-md);
    text-align: left;
    cursor: pointer;
  }

  .ask-tool {
    flex: none;
    font-weight: var(--weight-semibold);
  }

  .ask-summary {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ask-line.open {
    align-items: flex-start;
  }

  .ask-line.open .ask-summary {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .big {
    display: grid;
    grid-template-columns: 1.4fr 1fr 0.9fr;
    gap: var(--space-2);
  }

  .key {
    height: var(--size-phone-key);
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-lg);
    background: var(--panel);
    color: var(--fg);
    font-size: var(--text-lg);
    font-weight: var(--weight-semibold);
    cursor: pointer;
  }

  .key.yes {
    border-color: transparent;
    background: var(--primary);
    color: var(--primary-fg);
  }

  .key.no {
    border-color: var(--danger);
    color: var(--danger);
  }

  /* A standing grant: reachable, but never the thumb's easy target next to No. */
  .key.always {
    border-style: dashed;
    background: none;
    font-size: var(--text-md);
    font-weight: var(--weight-regular);
    color: var(--fg-2);
  }

  .quick {
    flex: none;
    display: flex;
    gap: var(--space-1-5);
    padding: var(--space-2) var(--space-3);
    overflow-x: auto;
    border-top: var(--hairline) solid var(--line);
    background: var(--panel);
  }

  .qk {
    flex: 1 0 auto;
    min-width: var(--size-touch);
    height: var(--size-touch);
    padding: 0 var(--space-2-5);
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-md);
    background: var(--raised);
    color: var(--fg);
    font-family: var(--font-mono);
    font-size: var(--text-md);
    cursor: pointer;
  }

  .qk.armed {
    border-color: var(--danger);
    color: var(--danger);
  }

  .input {
    flex: none;
    padding: var(--space-2) var(--space-3) calc(var(--space-3) + env(safe-area-inset-bottom));
  }
</style>
