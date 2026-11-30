<script lang="ts">
  // Overview (#/overview): the running sessions as live terminals in one grid that fills the screen, so you can work
  // in many at once; paused and not-started ones wait below as small cards. Click a pane to type in it; Alt arrows, Alt 1 to 9, Alt J and Alt Enter move between panes; Alt W closes the focused one; Alt Shift arrows swap it with the pane next to it.
  // Drag a pane's title onto another pane's edge to move it there (middle: swap), drag the bars to resize; the layout is
  // remembered per project until "Reset layout".
  import { untrack } from 'svelte';
  import type { ProjectView, Session } from '../../../../../shared/api.ts';
  import Button from '../../components/Button/Button.svelte';
  import ChoiceChip from '../../components/ChoiceChip/ChoiceChip.svelte';
  import CommandChip from '../../components/CommandChip/CommandChip.svelte';
  import EmptyState from '../../components/EmptyState/EmptyState.svelte';
  import IntroBanner from '../../components/IntroBanner/IntroBanner.svelte';
  import IconButton from '../../components/IconButton/IconButton.svelte';
  import Icon from '../../components/Icon/Icon.svelte';
  import Menu, { type MenuItem } from '../../components/Menu/Menu.svelte';
  import SelectField from '../../components/SelectField/SelectField.svelte';
  import SessionCard from '../../components/SessionCard/SessionCard.svelte';
  import SplitView from '../../components/SplitView/SplitView.svelte';
  import UsageMeters from '../../components/UsageMeters/UsageMeters.svelte';
  import TerminalView from '../../components/TerminalView/TerminalView.svelte';
  import ProjectPicker from './ProjectPicker.svelte';
  import ConfirmDialog, { type Confirm } from '../Main/ConfirmDialog.svelte';
  import {
    capLive,
    equalizeAll,
    gridColumns,
    gridLayout,
    LIVE,
    MAX_LIVE,
    neighbour,
    neighbourByRect,
    overviewSessions,
    parseLayout,
    pruneMinimized,
    reconcile,
    swap,
    type Layout,
  } from '../../overview.ts';
  import { api } from '../../stores/api.ts';
  import { canCompact, contextFill } from '../../status.ts';
  import { store, storedJson } from '../../stored.ts';
  import { gameBack } from '../../stores/router.svelte.ts';
  import { toast, toastError } from '../../stores/toasts.svelte.ts';
  import {
    app,
    childrenOf,
    closeSession,
    compact,
    needsYouCount,
    sendKeys,
    sessionHref,
    startSession,
    ui,
  } from '../../stores/state.svelte.ts';

  let projectId = $state('');
  let focusId = $state<string | null>(null);
  let w = $state(0);
  let h = $state(0);
  const shown = $derived(overviewSessions(app.sessions, projectId || null));
  // The sessions open in the grid are stored as a list of ids (in this browser) and restored from it: only these get a
  // pane, the rest wait in the strip. One that needs you shows up anyway while it does. First run: all live ones.
  const OPEN_KEY = 'shub.overview.open';
  const savedOpen = storedJson(OPEN_KEY);
  let open = $state<string[] | null>(
    Array.isArray(savedOpen) ? savedOpen.filter((x): x is string => typeof x === 'string') : null,
  );
  const isOpen = (id: string) => !!open?.includes(id);
  const setOpen = (list: string[]) => store(OPEN_KEY, JSON.stringify((open = list)));
  const openIt = (...ids: string[]) => setOpen([...(open ?? []).filter((x) => !ids.includes(x)), ...ids]);
  const closeIt = (id: string) => setOpen((open ?? []).filter((x) => x !== id));
  // Only after the first full load: a partial session list would wipe the remembered ids.
  $effect(() => {
    if (!app.ready) return;
    untrack(() => {
      const live = overviewSessions(app.sessions).filter((s) => LIVE.has(s.status));
      // Nothing remembered, or none of it running any more (an empty or stale list): an empty grid next to live
      // sessions is never what you want, so every live one opens.
      const kept = open === null ? [] : pruneMinimized(open, app.sessions);
      if (!live.some((s) => kept.includes(s.id))) return setOpen(live.map((s) => s.id));
      if (kept !== open) setOpen(kept);
    });
  });
  // Past MAX_LIVE the cells are unreadable: the overflow waits in the strip, "Show" promotes one (not remembered).
  let promoted = $state<string[]>([]);
  // A just-started session is 'new' until Claude does something: it only gets a pane once open (Alt N, Alt K).
  const wantsLive = (s: Session) =>
    (LIVE.has(s.status) || (s.status === 'new' && isOpen(s.id))) && (s.status === 'needs-you' || isOpen(s.id));
  const capped = $derived(capLive(shown.filter(wantsLive), MAX_LIVE, promoted));
  // A dragged layout is remembered per project filter ('' = all). Until the first drag the grid stays automatic: it is
  // shown as a tree too (so it has bars), but only a drag stores it. Live-set changes are folded in by reconcile.
  const LAYOUT_KEY = 'shub.overview.layout';
  const savedLayouts = storedJson(LAYOUT_KEY);
  const loaded: Record<string, Layout> = {};
  for (const [k, v] of Object.entries(
    savedLayouts && typeof savedLayouts === 'object' && !Array.isArray(savedLayouts) ? savedLayouts : {},
  )) {
    const t = parseLayout(JSON.stringify(v));
    if (t) loaded[k] = t;
  }
  let custom = $state(loaded);
  // The automatic grid puts the sessions that need you first (creation order otherwise); a dragged layout is the user's own.
  const live = $derived(
    custom[projectId]
      ? capped.live
      : [...capped.live].sort((a, b) => +(b.status === 'needs-you') - +(a.status === 'needs-you')),
  );
  const quiet = $derived(shown.filter((s) => !live.includes(s)));
  const setLayout = (t: Layout | null) => {
    const next = { ...custom };
    if (t) next[projectId] = t;
    else delete next[projectId];
    custom = next;
    store(LAYOUT_KEY, JSON.stringify(next));
  };
  // Layouts of deleted projects go (once the project list has loaded).
  $effect(() => {
    if (!app.projects.length) return;
    const keys = Object.keys(custom).filter((k) => k && !project(k));
    if (!keys.length) return;
    const next = { ...custom };
    for (const k of keys) delete next[k];
    custom = next;
    store(LAYOUT_KEY, JSON.stringify(next));
  });
  // A session that is about to start gets its slot in the layout right away (an empty "Starting" pane), so the grid
  // makes room with an animation; the real pane takes over the same rectangle. Over-limit ones just do without.
  let ghosts = $state<{ id: string; label: string; accent?: string }[]>([]);
  let ghostSeq = 0;
  function reserve(label: string, accent?: string) {
    const id = `ghost:${++ghostSeq}`;
    ghosts.push({ id, label, accent });
    return () => void (ghosts = ghosts.filter((g) => g.id !== id));
  }
  const slots = $derived([...live.map((s) => s.id), ...ghosts.map((g) => g.id)]);
  const layout = $derived(
    custom[projectId] ? reconcile(custom[projectId], slots) : gridLayout(slots, gridColumns(slots.length, w, h)),
  );
  // The strip, grouped by what it needs from you. Over-limit ones are their own group: they are not "parked" by choice.
  const needsYou = (s: Session) => s.status === 'needs-you' || s.status === 'your-turn';
  const groups = $derived(
    [
      { key: 'you', label: 'Needs you', items: quiet.filter((s) => !capped.over.includes(s) && needsYou(s)) },
      {
        key: 'run',
        label: 'Running in the background',
        items: quiet.filter((s) => !capped.over.includes(s) && !needsYou(s) && LIVE.has(s.status)),
      },
      { key: 'paused', label: 'Paused', items: quiet.filter((s) => !capped.over.includes(s) && !LIVE.has(s.status)) },
      {
        key: 'over',
        label: `Over the limit of ${MAX_LIVE} live terminals`,
        items: quiet.filter((s) => capped.over.includes(s)),
      },
    ].filter((g) => g.items.length),
  );
  const parkedCount = $derived(quiet.length - capped.over.length);
  const restorable = (s: Session) => LIVE.has(s.status) || s.status === 'paused';
  function restore(s: Session) {
    if (s.status === 'paused') void api('sessionResume', { params: { id: s.id } }).catch(toastError);
    openIt(s.id);
    promoted = [...promoted, s.id];
  }
  // Drag a strip row onto the grid to bring it back.
  let dragOver = $state(false);
  const dropOnGrid = (e: DragEvent) => {
    dragOver = false;
    const s = quiet.find((x) => x.id === e.dataTransfer?.getData('text/shub-session'));
    if (s && restorable(s)) restore(s);
  };
  const resumeAll = (list: Session[]) => list.forEach(restore);
  const endAll = (list: Session[]) =>
    (confirm = {
      title: `End ${list.length} paused ${list.length === 1 ? 'session' : 'sessions'}?`,
      body: 'Their conversations are kept only if you resume them first.',
      action: 'End all',
      danger: true,
      run: () => list.forEach((s) => void closeSession(s.id)),
    });
  const HIDE_KEY = 'shub.overview.stripHidden';
  let stripHidden = $state(storedJson(HIDE_KEY) === true);
  const toggleStrip = () => store(HIDE_KEY, JSON.stringify((stripHidden = !stripHidden)));
  const project = (id: string | null) => app.projects.find((p) => p.id === id);

  const ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as const;

  // Alt N: ask which project, then start the session as a new pane here and focus it (never leaves the grid).
  let layoutMenu = $state<{ x: number; y: number } | null>(null);
  let picking = $state(false);
  async function newSession(p: ProjectView) {
    picking = false;
    const release = reserve(p.name, p.accent);
    try {
      const s = await startSession({ projectId: p.id, kind: 'claude' });
      if (s) showPane(s);
    } finally {
      release();
    }
  }
  // CommandChip's "Open in terminal": a shell as a child of the session; its pane shows it under the Claude terminal.
  async function newShell(from: Session, cwd?: string) {
    const open = shellOf(from);
    const s =
      open && !cwd ? open : await startSession({ projectId: from.projectId, kind: 'shell', parentId: from.id, cwd }); // one shell per pane: reuse it
    if (s) shellFocus = s.id;
    return s?.id;
  }
  let shellFocus = $state<string | null>(null); // the shell just opened takes the keyboard
  const shellOf = (s: Session) => childrenOf(s.id).find((k) => k.kind === 'shell' && k.status !== 'exited');
  // Alt K search also lands here (new or resumed sessions), so it never leaves the grid.
  function showPane(s: Session) {
    promoted = [...promoted, s.id]; // past the cap it still gets its pane
    openIt(s.id);
    focusId = s.id;
  }
  // A session that appears while the grid is open (after an approval, from another tab or the CLI) gets its pane too,
  // without stealing the focus.
  let seen: Set<string> | null = null;
  $effect(() => {
    if (!app.ready) return; // before the first load every session would look new
    const fresh = shown
      .filter((s) => seen && !seen.has(s.id) && (LIVE.has(s.status) || s.status === 'new'))
      .map((s) => s.id);
    seen = new Set(shown.map((s) => s.id));
    if (fresh.length)
      untrack(() => {
        promoted = [...promoted, ...fresh];
        openIt(...fresh);
      });
  });
  $effect(() => {
    ui.showInGrid = showPane;
    ui.reserveInGrid = reserve;
    return () => ((ui.showInGrid = null), (ui.reserveInGrid = null));
  });

  let askOpen = $state<Record<string, boolean>>({});

  // Alt W closes the focused session; like the tab bar, it asks first when panes or work would be lost.
  let confirm = $state<Confirm | null>(null);
  const closeFocused = () => closePane(live.find((x) => x.id === focusId));
  function closePane(s: Session | undefined) {
    if (!s) return;
    const run = () => void closeSession(s.id);
    const panes = childrenOf(s.id).length;
    if (panes)
      confirm = {
        title: `Close ${s.name} and its ${panes === 1 ? 'pane' : `${panes} panes`}?`,
        body: 'They end with it.',
        action: 'Close all',
        danger: true,
        run,
      };
    else if (s.status === 'working')
      confirm = { title: `Close ${s.name}?`, body: 'It is still working.', action: 'Close', danger: true, run };
    else run();
  }

  // Alt J and the header button: the next pane that needs you (undefined when none).
  function nextNeedingYou() {
    const hot = live.filter((s) => s.status === 'needs-you');
    if (!hot.length) toast('Nothing needs you');
    else return hot[(hot.findIndex((s) => s.id === focusId) + 1) % hot.length];
  }
  function jumpToNeedingYou() {
    const s = nextNeedingYou();
    if (s) focusId = s.id;
  }

  // The pane header keeps title, status and Allow/Deny; everything else lives in its ⋯ menu.
  function paneMenu(s: Session): MenuItem[] {
    const fill = contextFill(s);
    return [
      { id: 'open', label: 'Open full size' },
      { id: 'park', label: 'Park', description: 'Closes the pane, the session keeps running' },
      ...(fill?.compact
        ? [
            {
              id: 'compact',
              label: 'Compact',
              hint: `${fill.pct} %`,
              disabled: !canCompact(s),
              description: canCompact(s) ? 'Shortens the conversation to free up context' : 'Once it is your turn',
            },
          ]
        : []),
      ...s.links.map((l, i) => ({ id: `link:${l.url}`, label: l.label, separator: i === 0 })),
      { id: 'end', label: 'End session', danger: true, separator: true },
    ];
  }
  function onPaneMenu(s: Session, id: string) {
    if (id === 'open') location.hash = sessionHref(s);
    else if (id === 'park') closeIt(s.id);
    else if (id === 'compact') compact(s);
    else if (id === 'end') closePane(s);
    else if (id.startsWith('link:')) window.open(id.slice(5), '_blank', 'noreferrer');
  }

  function onKeydown(e: KeyboardEvent) {
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    const i = live.findIndex((s) => s.id === focusId);
    const digit = /^Digit([1-9])$/.exec(e.code);
    let target: Session | undefined;
    if (e.code === 'KeyO') location.hash = gameBack();
    else if (e.code === 'KeyK') ui.search = !ui.search;
    else if (e.code === 'KeyN') picking = !picking;
    else if (e.code === 'KeyW') closeFocused();
    else if (e.code === 'Enter') {
      if (live[i]) location.hash = sessionHref(live[i]);
    } else if (e.code in ARROWS && e.shiftKey) {
      // Swap the focused pane with its neighbour on screen (the tree is always there, auto grid included).
      const nb = layout && live[i] ? neighbourByRect(layout, live[i].id, ARROWS[e.code as keyof typeof ARROWS]) : '';
      if (layout && nb && nb !== focusId) setLayout(swap(layout, focusId!, nb));
    } else if (e.code in ARROWS) {
      const dir = ARROWS[e.code as keyof typeof ARROWS];
      const id = i < 0 ? live[0]?.id : custom[projectId] ? neighbourByRect(layout, live[i].id, dir) : undefined;
      target = id
        ? live.find((s) => s.id === id)
        : live[neighbour(i, dir, gridColumns(live.length, w, h), live.length)];
    } else if (digit) target = live[Number(digit[1]) - 1];
    else if (e.code === 'KeyJ') target = nextNeedingYou();
    else return;
    e.preventDefault();
    e.stopPropagation();
    if (target) focusId = target.id;
  }
</script>

<svelte:window onkeydowncapture={onKeydown} />

<ProjectPicker
  open={picking}
  preferred={projectId || app.sessions.find((x) => x.id === focusId)?.projectId || undefined}
  onpick={newSession}
  onclose={() => (picking = false)}
/>
<ConfirmDialog bind:confirm />

<div class="overview">
  <header>
    <a class="back" href={gameBack()} title="Back to shub (Alt O)">← shub</a>
    <h1>Overview</h1>
    <span class="count">
      {shown.length}
      {shown.length === 1 ? 'session' : 'sessions'}{#if needsYouCount(shown)}
        · {needsYouCount(shown)} need you{/if}
    </span>
    {#if capped.over.length}
      <button
        type="button"
        class="over"
        title="Over the limit of {MAX_LIVE} live terminals: shown in the strip below"
        onclick={() => ((stripHidden = false), store(HIDE_KEY, 'false'))}
      >
        {capped.over.length} over limit
      </button>
    {/if}
    <span class="grow"></span>
    <div class="usage-slot"><UsageMeters /></div>
    <Button size="sm" onclick={() => (picking = true)}>New session</Button>
    <Button size="sm" onclick={jumpToNeedingYou}>Next needing you</Button>
    <Button size="sm" onclick={() => (ui.shortcuts = true)}>Shortcuts (Alt ?)</Button>
    <Button
      size="sm"
      onclick={(e) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        layoutMenu = { x: r.left, y: r.bottom };
      }}>Layout</Button
    >
    <SelectField
      label="Project"
      hideLabel
      size="sm"
      bind:value={projectId}
      options={[{ value: '', label: 'All projects' }, ...app.projects.map((p) => ({ value: p.id, label: p.name }))]}
    />
  </header>
  {#if layoutMenu}
    <Menu
      label="Layout"
      x={layoutMenu.x}
      y={layoutMenu.y}
      items={[
        {
          id: 'equalize',
          label: 'Equalize',
          disabled: !custom[projectId],
          description: custom[projectId] ? 'Gives every pane the same size' : 'Drag a bar or a pane title first',
        },
        { id: 'reset', label: 'Reset layout', disabled: !custom[projectId], description: 'Back to the automatic grid' },
      ]}
      onselect={(id) => (id === 'equalize' ? layout && setLayout(equalizeAll(layout)) : setLayout(null))}
      onclose={() => (layoutMenu = null)}
    />
  {/if}
  <IntroBanner id="overview"
    >All running sessions as live terminals, normally up to {MAX_LIVE}; sessions that need you always get one.</IntroBanner
  >
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="live"
    class:drop={dragOver}
    bind:clientWidth={w}
    bind:clientHeight={h}
    ondragover={(e) => {
      if (e.dataTransfer?.types.includes('text/shub-session')) (e.preventDefault(), (dragOver = true));
    }}
    ondragleave={() => (dragOver = false)}
    ondrop={(e) => (e.preventDefault(), dropOnGrid(e))}
  >
    {#if live.length || ghosts.length}
      <SplitView
        sessions={live}
        limit={live.length}
        columns={gridColumns(live.length, w, h)}
        {layout}
        {ghosts}
        onlayout={setLayout}
        projectOf={(s) => project(s.projectId)}
        selectedId={focusId}
        onselect={(id) => (focusId = id)}
        maximizable
        onmaximize={(id) => (location.hash = sessionHref(live.find((s) => s.id === id)!))}
        menuItems={paneMenu}
        onmenu={onPaneMenu}
      >
        {#snippet actions(s)}
          {#if s.pendingPermission}
            <button
              type="button"
              class="ask"
              class:open={askOpen[s.id]}
              aria-expanded={!!askOpen[s.id]}
              title="Show the whole question"
              onclick={() => (askOpen[s.id] = !askOpen[s.id])}
            >
              <Icon name={askOpen[s.id] ? 'chevron-down' : 'chevron-right'} size="sm" />
              <span>{s.pendingPermission.tool}: {s.pendingPermission.summary}</span>
            </button>
            {#if s.pendingPermission.tool !== 'AskUserQuestion'}
              <Button size="sm" variant="primary" onclick={() => void sendKeys(s.id, ['1'])}>Allow</Button>
              <Button size="sm" onclick={() => void sendKeys(s.id, ['3'])}>Deny</Button>
            {/if}
          {/if}
        {/snippet}
        {#snippet pane(s)}
          {@const shell = shellOf(s)}
          <div class="cell">
            <TerminalView
              sessionId={s.id}
              accent={project(s.projectId)?.accent}
              label={s.name}
              focused={s.id === focusId}
              compact
            />
            {#if shell}
              <div class="shell">
                <div class="shell-head">
                  <span>{shell.name}</span>
                  <IconButton
                    label="Close terminal"
                    icon="close"
                    size="xs"
                    onclick={() => void closeSession(shell.id)}
                  />
                </div>
                {#key shell.id}
                  <TerminalView
                    sessionId={shell.id}
                    focused={shell.id === shellFocus}
                    accent={project(s.projectId)?.accent}
                    label={shell.name}
                    compact
                  />
                {/key}
              </div>
            {/if}
            <ChoiceChip session={s} />
            <CommandChip session={s} onterminal={(cwd) => newShell(s, cwd)} />
          </div>
        {/snippet}
      </SplitView>
    {:else}
      <EmptyState
        title="No active sessions"
        body={quiet.length
          ? 'Paused or not-started sessions wait in the strip below. Resume one, or start a new one with Alt N.'
          : 'Start one with Alt N.'}
      />
    {/if}
  </div>
  {#if quiet.length}
    <button
      type="button"
      class="strip-toggle"
      class:hot={stripHidden && quiet.some(needsYou)}
      aria-expanded={!stripHidden}
      title="Parked sessions keep running; Show or a drag onto the grid brings one back. Normally up to {MAX_LIVE} live terminals so cells stay readable; sessions that need you always get one."
      onclick={toggleStrip}
    >
      <Icon name={stripHidden ? 'chevron-right' : 'chevron-down'} size="xs" />
      {parkedCount} parked{#if capped.over.length}
        · {capped.over.length} over limit{/if}{#if stripHidden && quiet.some(needsYou)}
        · needs you{/if}
    </button>
  {/if}
  {#if quiet.length && !stripHidden}
    <div class="quiet">
      {#each groups as g (g.key)}
        <section class="group">
          <h2>
            {g.label}
            {#if g.key === 'paused'}
              <Button size="sm" onclick={() => resumeAll(g.items)}>Resume all</Button>
              <Button size="sm" onclick={() => endAll(g.items)}>End all</Button>
            {/if}
          </h2>
          {#each g.items as s (s.id)}
            {@const p = project(s.projectId)}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
              class="row"
              draggable={restorable(s)}
              ondragstart={(e) => e.dataTransfer?.setData('text/shub-session', s.id)}
            >
              <SessionCard
                compact
                session={s}
                href={sessionHref(s)}
                project={p?.name}
                accent={p?.accent}
                panes={childrenOf(s.id).length}
                flagged={s.status === 'your-turn' && !isOpen(s.id)}
                onallow={() => void sendKeys(s.id, ['1'])}
                ondeny={() => void sendKeys(s.id, ['3'])}
                onrestore={restorable(s) ? () => restore(s) : undefined}
              />
            </div>
          {/each}
        </section>
      {/each}
    </div>
  {/if}
</div>

<style>
  .shell {
    flex: 0 0 40%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border-top: var(--hairline) solid var(--line);
  }

  .shell-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 var(--space-2);
    font-size: var(--text-xs);
    color: var(--muted);
  }

  .cell {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .overview {
    height: 100vh;
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: var(--space-4);
    overflow: auto;
    background: var(--bg);
    color: var(--fg);
  }

  header {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-3);
  }

  .over {
    padding: 0 var(--space-2);
    border: var(--hairline) solid var(--status-needs-you);
    border-radius: var(--radius-pill);
    background: none;
    color: var(--status-needs-you);
    font: inherit;
    font-size: var(--text-xs);
    cursor: pointer;
  }

  .usage-slot {
    width: 16rem;
  }

  h1 {
    margin: 0;
    font-size: var(--text-lg);
    font-weight: var(--weight-semibold);
  }

  .back {
    color: var(--muted);
    text-decoration: none;
  }

  .count {
    color: var(--muted);
    font-size: var(--text-sm);
  }

  .grow {
    flex: 1 1 auto;
  }

  .live {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
  }

  .strip-toggle {
    flex: none;
    align-self: flex-start;
    display: flex;
    align-items: center;
    gap: var(--space-1);
    padding: 0;
    border: 0;
    background: none;
    color: var(--muted);
    font: inherit;
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .strip-toggle.hot {
    color: var(--status-needs-you);
  }

  .live.drop {
    outline: var(--ring) dashed var(--primary);
    outline-offset: calc(-1 * var(--space-1));
  }

  /* One line until tapped; open it shows the whole question, above the Allow button. */
  .ask {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    min-width: 0;
    max-width: 50%;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    overflow: hidden;
    text-align: left;
    font: inherit;
    font-size: var(--text-sm);
    cursor: pointer;
  }

  /* The icon stays put; only the text truncates (inline icon + ellipsis in one box misaligns them). */
  .ask :global(svg) {
    flex: none;
  }

  .ask span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ask.open {
    order: -1;
    max-width: none;
    flex-basis: 100%;
    align-items: flex-start;
  }

  .ask.open span {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .quiet {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }

  .group {
    display: flex;
    flex-direction: column;
    gap: var(--space-1-5);
  }

  .group h2 {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin: 0;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    color: var(--muted);
  }

  .row[draggable='true'] {
    cursor: grab;
  }
</style>
