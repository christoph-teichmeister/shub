<script lang="ts">
  // The desktop sidebar: projects by group (or the Active group) with their sessions, child worktrees and subagents,
  // plugin sections, the collapsed rail and the footer with usage and settings.
  import type { Bot, BreaksState, ChildWorktree, Config, ProjectView, Session } from '../../../../../shared/api.ts';
  import { SvelteSet } from 'svelte/reactivity';
  import Button from '../../components/Button/Button.svelte';
  import Conflicts from '../../components/Conflicts/Conflicts.svelte';
  import ContinueHere from './ContinueHere.svelte';
  import { avatarSrc, botRows, botsBadge, botLook, botState } from '../../bots.ts';
  import BotList from '../../components/BotList/BotList.svelte';
  import BotMenu from '../BotMenu.svelte';
  import AgentRow from '../../components/AgentRow/AgentRow.svelte';
  import Icon from '../../components/Icon/Icon.svelte';
  import Kbd from '../../components/Kbd/Kbd.svelte';
  import Menu from '../../components/Menu/Menu.svelte';
  import MachineSwitcher from '../../components/MachineSwitcher/MachineSwitcher.svelte';
  import ProjectIcon from '../../components/ProjectIcon/ProjectIcon.svelte';
  import ProjectRow from '../../components/ProjectRow/ProjectRow.svelte';
  import SessionRow from '../../components/SessionRow/SessionRow.svelte';
  import { savedSize } from '../../components/Resizer/Resizer.svelte';
  import Sidebar from '../../components/Sidebar/Sidebar.svelte';
  import SidebarSection from '../../components/SidebarSection/SidebarSection.svelte';
  import StatusBadge from '../../components/StatusBadge/StatusBadge.svelte';
  import StatusDot from '../../components/StatusDot/StatusDot.svelte';
  import Wordmark from '../../components/Wordmark/Wordmark.svelte';
  import WorktreeRow from '../../components/WorktreeRow/WorktreeRow.svelte';
  import { childStart, placeChildren, sessionsIn } from '../../children.ts';
  import { blocksYou, bossOf, crewLabel, dropPositions, projectBadge } from '../../status.ts';
  import UsageMeters from '../../components/UsageMeters/UsageMeters.svelte';
  import { api } from '../../stores/api.ts';
  import { flip } from 'svelte/animate';
  import { crossfade, slide } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import { isFolded, setFolded } from '../../stores/folded.svelte.ts';
  import { go, href, lastView, router } from '../../stores/router.svelte.ts';
  import {
    app,
    loadProjects,
    needsYouCount,
    openChild,
    placeRolled,
    rolledUp,
    sessionHref,
    sessionsOf,
    ui,
    unpinSession,
  } from '../../stores/state.svelte.ts';
  import { toastError } from '../../stores/toasts.svelte.ts';
  import { mmss } from '../../format.ts';
  import { store, stored, storedJson } from '../../stored.ts';

  interface Props {
    /** The open project, its session open in the control center and the focused pane. */
    project: ProjectView | null;
    root: Session | null;
    active: Session | null;
    onnewsession: (p: ProjectView) => void;
    onrename: (s: Session, name: string) => void;
    onnextneedsyou: () => void;
    onsessionmenu: (menu: { session: Session; x: number; y: number }) => void;
    onprojectmenu: (menu: { project: ProjectView; x: number; y: number }) => void;
    onworktreemenu: (menu: { worktree: ChildWorktree; x: number; y: number }) => void;
    oncleanorphans: (list: ChildWorktree[]) => void;
  }
  let {
    project,
    root,
    active,
    onnewsession,
    onrename,
    onnextneedsyou,
    onsessionmenu,
    onprojectmenu,
    onworktreemenu,
    oncleanorphans,
  }: Props = $props();

  const globalSession = $derived(app.sessions.find((s) => s.kind === 'global') ?? null);
  const needsYou = $derived(needsYouCount() > 0);
  const bots = $derived(botsBadge(app.bots, app.sessions));
  let botMenu = $state<{ bot: Bot; x: number; y: number } | null>(null);
  // Two views share the sidebar: sessions per project, or the bots. The route says which one.
  const botView = $derived(router.route.name === 'bot' || router.route.name === 'bots');
  const openSlug = $derived(router.route.name === 'bot' ? router.route.slug : undefined);
  const botsHref = $derived.by(() => {
    // Read the route so the remembered bot is read again after each move.
    void router.route;
    const last = stored('shub.bot.last');
    const slug = app.bots.some((b) => b.slug === last) ? last : app.bots[0]?.slug;
    return slug ? href('bot', slug) : href('bots');
  });
  let helpAt = $state<{ x: number; y: number } | null>(null);
  const pendingApprovals = $derived(app.approvals.filter((a) => a.state === 'pending').length);

  const groups = $derived.by(() => {
    const names = [...(app.config?.groups ?? [])];
    for (const p of app.projects) if (!names.includes(p.group)) names.push(p.group);
    return names
      .map((name) => ({
        name,
        projects: app.projects
          .filter((p) => p.group === name && p.visibility === 'pinned')
          .sort((a, b) => a.order - b.order),
      }))
      .filter((g) => g.projects.length);
  });

  // ---------- Active group: projects with a session, kept ACTIVE_GRACE after the last one closes ----------
  const ACTIVE_GRACE = 10 * 60_000;
  // Kept per browser so a reload keeps the countdown; storage can be missing or throw (private window).
  let sidebarSize = $state(savedSize('sidebar'));
  let leftAt = $state((storedJson('shub.active.leftAt') as Record<string, number> | null) ?? {});
  $effect(() => store('shub.active.leftAt', JSON.stringify(leftAt)));
  let now = $state(Date.now());
  let wasActive = new Set<string>();
  // `.pre`: runs before the DOM update, so the project never leaves the list for a frame (which would drop it without a glide).
  $effect.pre(() => {
    const live = new Set(app.sessions.filter((s) => s.kind !== 'shell' && s.projectId).map((s) => s.projectId!));
    for (const id of wasActive) if (!live.has(id)) leftAt[id] = Date.now();
    for (const id of live) delete leftAt[id];
    wasActive = live;
  });
  $effect(() => {
    if (!Object.keys(leftAt).length) return;
    const tick = setInterval(() => {
      now = Date.now();
      for (const [id, at] of Object.entries(leftAt)) if (now - at >= ACTIVE_GRACE) delete leftAt[id];
    }, 1000);
    return () => clearInterval(tick);
  });
  // Open projects first, then minimized ones, then those only counting down their grace.
  // A fold is two beats: the rows close first, then the project glides down (`sunkIds` lags `isFolded`).
  // Projects with a session that needs you fold in place and never sink, so a question never hides below.
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const glide = reduced ? 0 : 500;
  const FOLD_MS = reduced ? 0 : 280;
  const LAND_MS = 700;
  // A project folding into the Minimized strip (and back) flies between its row and its tile.
  // crossfade also scales the box from the row's size to the tile's, which stretched the icons: keep only move + fade.
  const noScale =
    (t: ReturnType<typeof crossfade>[0]): typeof t =>
    (node, params) => {
      const outro = t(node, params);
      return () => {
        const cfg = outro();
        return cfg && { ...cfg, css: (a: number, b: number) => cfg.css!(a, b).replace(/scale\([^)]*\)/, '') };
      };
    };
  const [send, receive] = crossfade({ duration: glide }).map(noScale) as ReturnType<typeof crossfade>;
  const sinks = (p: ProjectView) => isFolded(p.id) && !sessionsOf(p.id).some(blocksYou);
  let sunkIds = $state<Record<string, boolean>>({});
  let landed = $state<Record<string, boolean>>({});
  const sinkTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let sunkSeeded = false;
  // Rows of a project that is gliding up stay closed until it landed (the mirror of a fold).
  let rising = $state<Record<string, boolean>>({});
  // Runs before the DOM update, so the rows never open for a frame before `rising` holds them.
  $effect.pre(() => {
    const want = new Set(app.projects.filter((p) => sessionsOf(p.id).length && sinks(p)).map((p) => p.id));
    if (!app.projects.length) return;
    // The first pass only adopts what was folded before the reload, without gliding anyone.
    if (!sunkSeeded) {
      sunkSeeded = true;
      for (const id of want) sunkIds[id] = true;
      return;
    }
    for (const p of app.projects) {
      const id = p.id;
      if (want.has(id) && !sunkIds[id] && !sinkTimers.has(id)) {
        sinkTimers.set(
          id,
          setTimeout(() => {
            sinkTimers.delete(id);
            sunkIds[id] = true;
            landed[id] = true;
            setTimeout(() => delete landed[id], glide + LAND_MS);
          }, FOLD_MS + 120),
        );
      } else if (!want.has(id)) {
        clearTimeout(sinkTimers.get(id));
        sinkTimers.delete(id);
        if (sunkIds[id]) {
          delete sunkIds[id];
          if (glide) {
            rising[id] = true;
            setTimeout(() => delete rising[id], glide + 120);
          }
        }
      }
    }
  });
  // A session that shows up after the first load slides in and flashes once; the first load stays still.
  const FRESH_MS = glide + 120 + LAND_MS + 200;
  let fresh = $state<Record<string, boolean>>({});
  let knownSessions: Set<string> | null = null;
  $effect.pre(() => {
    if (!app.ready) return;
    const ids = app.sessions.map((x) => x.id);
    if (!knownSessions) {
      knownSessions = new Set(ids);
      return;
    }
    for (const id of ids) {
      if (knownSessions.has(id)) continue;
      knownSessions.add(id);
      fresh[id] = true;
      setTimeout(() => delete fresh[id], FRESH_MS);
    }
  });
  const sunk = (p: ProjectView) => (!sessionsOf(p.id).length ? 2 : sunkIds[p.id] ? 1 : 0);
  const activeProjects = $derived(
    app.config?.activeGroup
      ? app.projects
          .filter((p) => sessionsOf(p.id).length || p.id in leftAt)
          // Minimized and counting-down projects sink below the open ones (the keyed list glides them down with `flip`).
          .sort((a, b) => sunk(a) - sunk(b) || a.order - b.order || a.name.localeCompare(b.name))
      : [],
  );
  // A new session (Alt N, buttons, resume) or a jump into a minimized project unfolds it, so it flies back up into the
  // Active group instead of staying a tile (the folded ProjectRow, which did this, no longer exists for a tile).
  const seenCounts: Record<string, number> = {};
  let seenProject: string | undefined;
  let seeded = false;
  $effect(() => {
    if (!app.ready) return;
    const entered = seeded && project?.id !== seenProject;
    seeded = true;
    seenProject = project?.id;
    for (const p of app.projects) {
      const n = sessionsOf(p.id).length;
      const grew = p.id in seenCounts && n > seenCounts[p.id];
      seenCounts[p.id] = n;
      if ((grew || (entered && p.id === project?.id)) && isFolded(p.id)) setFolded(p.id, false);
    }
  });
  // Open projects get rows; minimized and counting-down ones shrink to the tile strip below them.
  const openProjects = $derived(activeProjects.filter((p) => sunk(p) === 0));
  const minimizedProjects = $derived(activeProjects.filter((p) => sunk(p) > 0));
  async function toggleActiveGroup() {
    if (!app.config) return;
    const activeGroup = !app.config.activeGroup;
    app.config.activeGroup = activeGroup;
    const config = await api<Config>('settings', { body: { activeGroup } }).catch(toastError);
    if (config) app.config = config;
    else app.config.activeGroup = !activeGroup;
  }
  /** Time left and opacity (1 -> 0.4) for a project in its grace; null while it has sessions. */
  function grace(id: string) {
    if (!(id in leftAt)) return null;
    const left = Math.max(0, ACTIVE_GRACE - (now - leftAt[id]));
    return { text: mmss(left), opacity: 0.4 + 0.6 * (left / ACTIVE_GRACE) };
  }

  /** What a folded group still shows: who needs you, else what is working. */
  const groupBadge = (projects: ProjectView[]) => projectBadge(projects.flatMap((p) => sessionsOf(p.id).map(rolledUp)));
  const needsYouTotal = $derived(needsYouCount());
  const dormantCount = $derived(app.projects.filter((p) => p.visibility === 'dormant').length);

  // ---------- Child worktrees: created by a session, nested under it ----------
  const placed = $derived(placeChildren(app.children, app.sessions));
  // Worktree children start folded under their session (or project); opened ones stay open until a reload.
  let openChildren = $state<Record<string, boolean>>({});
  const childrenOpen = (key: string, list: ChildWorktree[]) =>
    openChildren[key] ?? list.some((w) => sessionsIn(w, app.sessions).some((c) => c.id === active?.id));
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const worktreeCount = (list: ChildWorktree[]) => plural(list.length, 'worktree');
  /** What a session's fold hides: its worktrees and its running subagents. */
  const foldLabel = (kids: ChildWorktree[], agents: unknown[]) =>
    [kids.length && worktreeCount(kids), agents.length && plural(agents.length, 'subagent')].filter(Boolean).join(', ');

  const pluginSections = $derived(
    app.plugins
      .filter((p) => p.enabled)
      .flatMap((p) => p.sections.filter((s) => s.content).map((s) => ({ plugin: p.name, ...s, content: s.content! }))),
  );

  function pluginEntry(plugin: string, action: string | undefined, entryId: string) {
    if (action)
      void api('pluginAction', { params: { name: plugin, actionId: action }, body: { entryId } }).catch(toastError);
  }

  // ---------- drag and drop order ----------
  let dragId: string | null = null;
  function dropProject(group: string, beforeId: string | null) {
    const moving = app.projects.find((p) => p.id === dragId);
    dragId = null;
    if (!moving || moving.id === beforeId) return;
    const list = app.projects
      .filter((p) => p.group === group && p.visibility === 'pinned' && p.id !== moving.id)
      .sort((a, b) => a.order - b.order);
    const at = beforeId ? list.findIndex((p) => p.id === beforeId) : -1;
    list.splice(at < 0 ? list.length : at, 0, moving);
    const moved = moving.group !== group;
    moving.group = group;
    list.forEach((p, i) => (p.order = i));
    const ids = [...list, ...app.projects.filter((p) => !list.includes(p)).sort((a, b) => a.order - b.order)].map(
      (p) => p.id,
    );
    void (async () => {
      if (moved) await api('projectUpdate', { params: { id: moving.id }, body: { group } }).catch(toastError);
      await api('projectsReorder', { body: { ids } }).catch(toastError);
      void loadProjects();
    })();
  }

  // Active view: put the dragged project before `beforeId` (end when null) in the global order; groups stay untouched.
  function dropActive(beforeId: string | null) {
    const moving = app.projects.find((p) => p.id === dragId);
    dragId = null;
    if (!moving || moving.id === beforeId) return;
    const list = activeProjects.filter((p) => p.id !== moving.id);
    const at = beforeId ? list.findIndex((p) => p.id === beforeId) : -1;
    list.splice(at < 0 ? list.length : at, 0, moving);
    const ids = [...list, ...app.projects.filter((p) => !list.includes(p)).sort((a, b) => a.order - b.order)].map(
      (p) => p.id,
    );
    ids.forEach((id, i) => {
      const p = app.projects.find((q) => q.id === id);
      if (p) p.order = i;
    });
    void api('projectsReorder', { body: { ids } })
      .catch(toastError)
      .then(() => loadProjects());
  }

  let dragSession: string | null = null;
  /**
   * Drop the dragged session next to `target` in `list` (the project's sessions in tab or sidebar order).
   * A dragged session is pinned on top.
   */
  function dropSession(list: Session[], target: Session, after: boolean) {
    const id = dragSession;
    dragSession = null;
    if (!id || !list.some((s) => s.id === id)) return; // another project's session
    const i = list.indexOf(target) + (after ? 1 : 0);
    const positions = dropPositions(list, id, list[i]?.id ?? null);
    if (!Object.keys(positions).length) return;
    for (const s of list) if (s.id in positions) s.position = positions[s.id];
    void api('sessionsReorder', { body: { positions } }).catch(toastError);
  }
  const dragSessionStart = (s: Session) => (e: DragEvent) => {
    dragSession = s.id;
    e.dataTransfer?.setData('text/plain', s.name);
  };

  // Sessions another session started (an orchestrator's crew) stay out of the list until they need you; the line
  // under their orchestrator sums them up and shows them, without indenting.
  const crewShown = new SvelteSet<string>();
  const toggleCrew = (id: string) => (crewShown.has(id) ? crewShown.delete(id) : crewShown.add(id));
  function tucked(s: Session, list: Session[]): boolean {
    const boss = bossOf(s, app.sessions);
    // Only under a row that draws the crew line: a boss nested in a worktree or in another project has none here.
    if (!list.some((x) => x.id === boss && !placed.nested.has(x.id))) return false;
    return (
      !!boss && !crewShown.has(boss) && s.id !== root?.id && s.position == null && rolledUp(s).status !== 'needs-you'
    );
  }
  const crewOf = (id: string) => app.sessions.filter((s) => bossOf(s, app.sessions) === id);
  const bossesFirst = (list: Session[]) => {
    const rank = (s: Session) => (s.position != null ? 0 : crewOf(s.id).length ? 1 : 2);
    return [...list].sort((a, b) => rank(a) - rank(b));
  };

  // Alt Up/Down: previous/next session in sidebar order, across projects.
  export function stepSidebar(dir: number) {
    const shown = app.config?.activeGroup ? activeProjects : groups.flatMap((g) => g.projects);
    const flat = shown.flatMap((p) => placeRolled(sessionsOf(p.id)));
    if (!flat.length) return;
    const i = flat.findIndex((s) => s.id === root?.id);
    const next = flat[i < 0 ? (dir > 0 ? 0 : flat.length - 1) : (i + dir + flat.length) % flat.length];
    location.hash = sessionHref(next);
  }

  // Remembered per browser; storage can be missing or throw (private window).
  export function toggleSidebar() {
    ui.sidebarCollapsed = !ui.sidebarCollapsed;
    store('shub.sidebar.collapsed', ui.sidebarCollapsed ? '1' : null);
  }

  /** After skipping a break (snooze running): start it again. */
  async function resumePause() {
    const next = await api<BreaksState>('breakStart').catch(toastError);
    if (next) app.breaks = next;
  }
</script>

{#snippet sessionRows(list: Session[], projectId: string)}
  {@const top = bossesFirst(list.filter((s) => !placed.nested.has(s.id) && !tucked(s, list)))}
  {#each top as s (s.id)}
    {@const kids = placed.byOrigin.get(s.id) ?? []}
    {@const agents = s.agents ?? []}
    {@const crew = crewOf(s.id)}
    {@const open = childrenOpen(s.id, kids)}
    <!-- The fold chevron sits in the gutter left of the row, so a folded session takes one line. -->
    <div class="folder" class:fresh={fresh[s.id]} in:slide={{ duration: fresh[s.id] && !reduced ? 260 : 0 }}>
      <SessionRow
        session={rolledUp(s)}
        href={sessionHref(s)}
        selected={s.id === root?.id}
        closing={app.closing[s.id]}
        onmenu={(at) => onsessionmenu({ session: s, ...at })}
        ondragstart={dragSessionStart(s)}
        ondrop={(after) => dropSession(top, s, after)}
        onunpin={() => unpinSession(s)}
        onrename={(name) => onrename(s, name)}
      />
      {#if crew.length}
        <button type="button" class="crew" aria-expanded={crewShown.has(s.id)} onclick={() => toggleCrew(s.id)}>
          {crewLabel(crew.map((c) => rolledUp(c).status))}
        </button>
      {/if}
      {#if kids.length || agents.length}
        <button
          type="button"
          class="fold"
          aria-label={foldLabel(kids, agents)}
          title="{open ? 'Hide' : 'Show'} {foldLabel(kids, agents)}"
          aria-expanded={open}
          onclick={() => (openChildren[s.id] = !open)}
        >
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size="xs" weight={2} />
        </button>
      {/if}
    </div>
    {#if open}
      {#each agents as a (a.id)}<div class="child"><AgentRow agent={a} /></div>{/each}
      {#each kids as w (w.path)}{@render childRow(w)}{/each}
    {/if}
  {/each}
  {@render childGroup(projectId, placed.orphans.get(projectId) ?? [])}
{/snippet}

{#snippet childGroup(key: string, list: ChildWorktree[])}
  {#if list.length}
    {@const open = childrenOpen(key, list)}
    <!-- Worktrees whose creating session closed: a row of its own, folded from the same gutter as a session. -->
    <div class="folder orphans">
      <button
        type="button"
        class="orphan-row"
        aria-expanded={open}
        title="{open ? 'Hide' : 'Show'} orphaned worktrees"
        onclick={() => (openChildren[key] = !open)}
      >
        <span class="fold" aria-hidden="true">
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size="xs" weight={2} />
        </span>
        <Icon name="folder" size="xs" />
        <span class="grow">Orphaned worktrees</span>
        <span class="orphan-count">{worktreeCount(list)}</span>
      </button>
      <button type="button" class="orphan-clean" onclick={() => oncleanorphans(list)}>Clean up all</button>
    </div>
    {#if open}{#each list as w (w.path)}{@render childRow(w)}{/each}{/if}
  {/if}
{/snippet}

{#snippet childRow(w: ChildWorktree)}
  <div class="child">
    {#each sessionsIn(w, app.sessions) as c (c.id)}
      <SessionRow
        session={c}
        href={sessionHref(c)}
        selected={c.id === active?.id}
        closing={app.closing[c.id]}
        onmenu={(at) => onsessionmenu({ session: c, ...at })}
        onrename={(name) => onrename(c, name)}
      />
    {:else}
      <WorktreeRow
        worktree={w}
        onopen={childStart(w) ? () => openChild(w) : undefined}
        onmenu={(at) => onworktreemenu({ worktree: w, ...at })}
      />
    {/each}
  </div>
{/snippet}

{#snippet overviewButton()}
  <a
    class="rail-item"
    href={href('overview')}
    title="Overview: all running sessions as live terminals, normally up to 6 (Alt O)"
  >
    <Icon name="grid" />
    <span class="visually-hidden">Session overview</span>
  </a>
{/snippet}

{#snippet statsButton()}
  <a class="rail-item" href={href('stats')} title="Stats: time, tokens, limits, tools">
    <Icon name="chart" />
    <span class="visually-hidden">Stats</span>
  </a>
{/snippet}

{#snippet gameButton()}
  <a class="rail-item" href={href('game')} title="Game (Alt V)">
    <Icon name="play" />
    <span class="visually-hidden">Game</span>
  </a>
{/snippet}

<BotMenu bind:menu={botMenu} />

<Sidebar collapsed={ui.sidebarCollapsed} ontoggle={toggleSidebar} bind:size={sidebarSize}>
  {#snippet header()}
    <div class="brand">
      <Wordmark accent={project?.accent} {needsYou} />
      <span class="grow"></span>
      {@render gameButton()}
      <button
        type="button"
        class="rail-item global"
        title="Global Claude (Alt G)"
        aria-expanded={ui.drawer}
        onclick={() => (ui.drawer = !ui.drawer)}
      >
        <span class="global-icon" aria-hidden="true"><Icon name="sparkle" size="sm" weight={2} /></span>
        <span class="visually-hidden">Global Claude</span>
        {#if globalSession}<span class="rail-dot"><StatusDot status={globalSession.status} /></span>{/if}
      </button>
    </div>
    <nav class="switch" aria-label="Switch view">
      <a href={lastView.sessions} aria-current={botView ? undefined : 'page'}>Sessions</a>
      <a href={botsHref} aria-current={botView ? 'page' : undefined}>
        Bots
        {#if bots.decisions}<StatusBadge text={String(bots.decisions)} />{/if}
        {#if bots.unread}<span class="bots-dot" role="img" aria-label="Something new"></span>{/if}
      </a>
    </nav>
    <div class="find">
      <MachineSwitcher compact />
      {#if !botView}
        <button type="button" class="search" title="Search or add project (Alt K)" onclick={() => (ui.search = true)}>
          <Icon name="search" />
          <span class="grow">Search or add project</span>
          <Kbd keys="Alt K" />
        </button>
      {/if}
    </div>
    {#if !botView}
      <nav class="nav" aria-label="Views">
        <a
          class="nav-item"
          href={href('overview')}
          title="All running sessions as live terminals, normally up to 6 (Alt O)"
        >
          <Icon name="grid" /><span>Overview</span>
        </a>
        <a class="nav-item" href={href('stats')} title="Time, tokens, limits, tools">
          <Icon name="chart" /><span>Stats</span>
        </a>
      </nav>
    {/if}
    <Conflicts />
    {#if pendingApprovals > 1}
      <span class="approvals"><StatusBadge text="{pendingApprovals} approvals waiting" tone="needs-you" /></span>
    {/if}
  {/snippet}

  <ContinueHere />
  {#if botView}
    <BotList
      bots={botRows(app.bots, app.sessions, app.projects)}
      selected={openSlug}
      onopen={(bot) => go('bot', bot.slug)}
      onmenu={(bot, at) => (botMenu = { bot, ...at })}
    />
    <Button size="sm" variant="ghost" icon="plus" onclick={() => go('bots')}>New bot</Button>
  {:else}
    {#each pluginSections as section (section.plugin + section.id)}
      <SidebarSection
        flat
        title={section.title}
        defaultCollapsed
        badge={section.content.badge}
        entries={section.content.entries}
        onentry={(entry) =>
          entry.embed && entry.url
            ? go('plugin', section.plugin, entry.id)
            : pluginEntry(section.plugin, entry.action, entry.id)}
      />
    {/each}

    <div class="filter">
      <span class="projects-label">Projects</span>
      {#if dormantCount}
        <button type="button" class="dormant" title="Find them with Alt K" onclick={() => (ui.search = true)}
          >{dormantCount} dormant</button
        >
      {/if}
      <div class="segments" role="group" aria-label="Show projects">
        <button
          type="button"
          aria-pressed={!app.config?.activeGroup}
          onclick={() => app.config?.activeGroup && toggleActiveGroup()}>All</button
        >
        <button
          type="button"
          aria-pressed={!!app.config?.activeGroup}
          title="Only projects with a session (kept 10 minutes after the last one closes)"
          onclick={() => app.config?.activeGroup || toggleActiveGroup()}>Active</button
        >
      </div>
    </div>

    {#if app.config?.activeGroup}
      <SidebarSection
        title="Active"
        collapsedBadge={groupBadge(activeProjects)}
        entries={activeProjects.length ? undefined : []}
        ondrop={() => dropActive(null)}
      >
        {#each openProjects as p (p.id)}
          {@const list = placeRolled(sessionsOf(p.id))}
          <div animate:flip={{ duration: glide, easing: cubicOut }} in:receive={{ key: p.id }} out:send={{ key: p.id }}>
            <div>
              <ProjectRow
                dimmed={!!sunkIds[p.id]}
                pulse={!!landed[p.id]}
                hold={!!rising[p.id]}
                project={p}
                sessions={list}
                href={href('p', p.id)}
                settingsHref={href('settings', 'project', p.id)}
                selected={p.id === project?.id}
                ondragstart={(e) => {
                  dragId = p.id;
                  e.dataTransfer?.setData('text/plain', p.name);
                }}
                ondrop={() => dropActive(p.id)}
                onnewsession={() => onnewsession(p)}
                onmenu={(e) => onprojectmenu({ project: p, x: e.clientX, y: e.clientY })}
              >
                {@render sessionRows(list, p.id)}
              </ProjectRow>
            </div>
          </div>
        {/each}
        {#if minimizedProjects.length}
          <div class="minimized" transition:slide={{ duration: glide ? 250 : 0 }}>
            <span>Minimized</span><span class="count">{minimizedProjects.length}</span><span class="rule"></span>
          </div>
          <div class="strip">
            {#each minimizedProjects as p (p.id)}
              {@const list = sessionsOf(p.id)}
              {@const g = grace(p.id)}
              {@const badge = projectBadge(list.map(rolledUp))}
              {@const count = (status: string) => list.filter((x) => rolledUp(x).status === status).length}
              <a
                class="tile"
                class:selected={p.id === project?.id}
                in:receive={{ key: p.id }}
                out:send={{ key: p.id }}
                href={href('p', p.id)}
                aria-label={[
                  p.name,
                  list.length ? plural(list.length, 'session') : 'closing',
                  g && `Leaves the Active group in ${g.text}`,
                ]
                  .filter(Boolean)
                  .join(', ')}
                title={[
                  p.name,
                  ...list.map((s) => `${s.name}: ${s.status}`),
                  g && `Leaves the Active group in ${g.text}`,
                ]
                  .filter(Boolean)
                  .join('\n')}
                style:opacity={g?.opacity}
                onclick={() => isFolded(p.id) && setFolded(p.id, false)}
                oncontextmenu={(e) => (e.preventDefault(), onprojectmenu({ project: p, x: e.clientX, y: e.clientY }))}
              >
                <ProjectIcon icon={p.resolvedIcon} name={p.name} />
                {#if g}
                  <span class="tile-tag">{g.text}</span>
                {:else if badge}
                  <!-- Number and colour say what the open sessions do: orange need you, blue are working. -->
                  <span class="tile-tag {badge.tone}">{count(badge.tone === 'working' ? 'working' : 'needs-you')}</span>
                {:else if list.length}
                  <span class="tile-tag">{list.length}</span>
                {/if}
              </a>
            {/each}
          </div>
          <p class="strip-names">{minimizedProjects.map((p) => p.name).join(', ')}</p>
        {/if}
      </SidebarSection>
    {:else}
      {#each groups as group (group.name)}
        <SidebarSection
          title={group.name}
          collapsedBadge={groupBadge(group.projects)}
          ondrop={() => dropProject(group.name, null)}
        >
          {#each group.projects as p (p.id)}
            {@const list = placeRolled(sessionsOf(p.id))}
            <ProjectRow
              project={p}
              sessions={list}
              href={href('p', p.id)}
              settingsHref={href('settings', 'project', p.id)}
              selected={p.id === project?.id}
              onnewsession={() => onnewsession(p)}
              ondragstart={(e) => {
                dragId = p.id;
                e.dataTransfer?.setData('text/plain', p.name);
              }}
              ondrop={() => dropProject(group.name, p.id)}
              onmenu={(e) => onprojectmenu({ project: p, x: e.clientX, y: e.clientY })}
            >
              {@render sessionRows(list, p.id)}
            </ProjectRow>
          {/each}
        </SidebarSection>
      {/each}
    {/if}

    {#if app.ready && !app.config?.activeGroup && groups.length === 0}
      <p class="hint">No projects yet. Use "Search or add project" above (<Kbd keys="Alt K" />) or add one here.</p>
      <Button size="sm" variant="primary" onclick={() => go('settings', 'project', 'new')}>Add project</Button>
    {/if}
  {/if}

  {#snippet rail()}
    {#if botView}
      <a class="rail-item" href={lastView.sessions} title="Sessions" aria-label="Sessions">
        <Icon name="terminal" />
      </a>
      {#each app.bots as bot (bot.slug)}
        {@const asks = botState(bot, app.sessions) === 'needs-you'}
        <a
          class="rail-item"
          class:selected={bot.slug === openSlug}
          href={href('bot', bot.slug)}
          title={asks ? `${bot.name}: needs you` : bot.name}
          aria-label={asks ? `${bot.name}, needs you` : bot.name}
        >
          {#if bot.avatar}
            <img class="rail-face" src={avatarSrc(bot.avatar, botLook(bot, app.sessions))} alt="" />
          {:else}<Icon name="sparkle" />{/if}
          {#if asks}<span class="rail-dot"><StatusDot status="needs-you" /></span>{/if}
        </a>
      {/each}
    {:else}
      <button
        type="button"
        class="rail-item"
        title={dormantCount
          ? `Search or add project (Alt K) · ${dormantCount} dormant`
          : 'Search or add project (Alt K)'}
        onclick={() => (ui.search = true)}
      >
        <Icon name="search" />
        <span class="visually-hidden">Search or add project</span>
      </button>
      <button
        type="button"
        class="rail-item"
        title="Global Claude (Alt G)"
        aria-expanded={ui.drawer}
        onclick={() => (ui.drawer = !ui.drawer)}
      >
        <span class="global-icon" aria-hidden="true"><Icon name="sparkle" size="sm" weight={2} /></span>
        {#if globalSession}<span class="rail-dot"><StatusDot status={globalSession.status} /></span>{/if}
      </button>
      {@render overviewButton()}
      {@render statsButton()}
      {@render gameButton()}
      <a class="rail-item" href={botsHref} aria-label={bots.unread ? 'Bots, something new' : 'Bots'} title="Bots">
        <Icon name="sparkle" />
        {#if bots.unread || bots.decisions}<span class="rail-dot rail-unread"></span>{/if}
      </a>
      {#if needsYouTotal}
        <button
          type="button"
          class="rail-item rail-next"
          aria-label="{needsYouTotal} need you, jump to the next (Alt J)"
          title="Next that needs you (Alt J)"
          onclick={onnextneedsyou}>{needsYouTotal}</button
        >
      {/if}
      {#if pendingApprovals > 1}
        <span class="rail-count" title="{pendingApprovals} approvals waiting">
          <StatusBadge text={String(pendingApprovals)} tone="needs-you" />
        </span>
      {/if}
      {#each pluginSections as section (section.plugin + section.id)}
        {@const badge = section.content.badge}
        <button
          type="button"
          class="rail-item"
          title={badge ? `${section.title} · ${badge.text}` : section.title}
          onclick={toggleSidebar}
        >
          <Icon name="board" />
          {#if badge && badge.tone !== 'neutral'}<span class="rail-dot"><StatusDot status={badge.tone} /></span>{/if}
        </button>
      {/each}
      {#each app.config?.activeGroup ? [{ name: 'Active', projects: activeProjects }] : groups as group (group.name)}
        <hr class="rail-group" title={group.name} />
        {#each group.projects as p (p.id)}
          {@const list = sessionsOf(p.id)}
          {@const badge = projectBadge(list.map(rolledUp))}
          <a
            class="rail-item"
            class:selected={p.id === project?.id}
            href={href('p', p.id)}
            title={[p.name, badge?.text, ...list.map((s) => `${s.name}: ${s.status}`)].filter(Boolean).join('\n')}
            aria-current={p.id === project?.id ? 'page' : undefined}
          >
            <ProjectIcon icon={p.resolvedIcon} name={p.name} />
            {#if badge}<span class="rail-dot"><StatusDot status={badge.tone} /></span>{/if}
          </a>
        {/each}
      {/each}
    {/if}
    <a
      class="rail-item rail-user"
      href={href('settings')}
      title="{app.me?.name ?? 'You'} · {app.connected ? 'Connected' : 'Offline, reconnecting'}{app.update?.latest
        ? ' · update available'
        : ''} · settings"
    >
      <span class="avatar" class:offline={!app.connected} aria-hidden="true"
        >{(app.me?.name ?? 'You').slice(0, 1).toUpperCase()}{#if app.update?.latest}<span class="update-dot"
          ></span>{/if}</span
      >
    </a>
  {/snippet}

  {#snippet footer()}
    {#if app.breaks?.snoozeUntil && !app.breaks.lockedUntil}
      <div class="resume">
        <Button variant="ghost" onclick={() => void resumePause()}>Resume pause</Button>
      </div>
    {/if}
    {#if app.usage.fiveHour || app.usage.sevenDay}
      <div class="usage-wrap"><UsageMeters stacked /></div>
    {/if}
    <div class="footbar">
      <div class="user">
        <span class="avatar" aria-hidden="true">{(app.me?.name ?? 'You').slice(0, 1).toUpperCase()}</span>
        <span class="grow user-text">
          <span class="user-name">{app.me?.name ?? 'You'}</span>
          <span class="user-sub"
            >{app.connected ? 'Connected' : 'Offline, reconnecting'} · v{app.update?.current ?? __APP_VERSION__}</span
          >
        </span>
      </div>
      <a class="rail-item" href={href('settings')} title="Settings"
        ><Icon name="gear" />{#if app.update?.latest}<span class="update-dot"></span><span class="visually-hidden"
            >Update available</span
          >{/if}<span class="visually-hidden">Settings</span></a
      >
      <button
        type="button"
        class="rail-item"
        title="Help: shortcuts and what the status marks mean"
        aria-haspopup="menu"
        aria-expanded={!!helpAt}
        onclick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          helpAt = { x: r.left, y: r.top - 8 };
        }}>?<span class="visually-hidden">Help</span></button
      >
    </div>
    {#if helpAt}
      <Menu
        label="Help"
        items={[
          { id: 'shortcuts', label: 'Shortcuts', hint: 'Alt ?' },
          { id: 'legend', label: 'What the status marks mean' },
        ]}
        x={helpAt.x}
        y={helpAt.y - 80}
        onselect={(id) => (id === 'shortcuts' ? (ui.shortcuts = true) : (ui.legend = true))}
        onclose={() => (helpAt = null)}
      />
    {/if}
  {/snippet}
</Sidebar>

<style>
  .crew {
    display: block;
    width: 100%;
    padding: 0 var(--space-2-5) var(--space-1);
    border: 0;
    background: none;
    color: var(--muted);
    font-size: var(--text-xs);
    text-align: left;
    cursor: pointer;
  }

  .crew:hover {
    color: var(--fg-2);
  }

  .minimized {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-2) 0;
    color: var(--muted);
    font-size: var(--text-xs);
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  .minimized .rule {
    flex: 1;
    height: var(--hairline);
    background: var(--line);
  }

  .resume {
    display: grid;
    padding: var(--space-2) var(--space-1-5) 0;
  }

  .brand {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 var(--space-1-5);

    /* The sidebar's hide button sits right of this row. */
    margin-right: calc(var(--size-control) + var(--space-2));
  }

  .search {
    display: flex;
    align-items: center;
    gap: var(--space-2-5);
    height: var(--size-control-lg);
    padding: 0 var(--space-3);
    border: var(--hairline) solid var(--line);
    border-radius: var(--radius-md);
    background: var(--bg);
    color: var(--muted);
    text-align: left;
    text-decoration: none;
    cursor: pointer;
  }

  .find {
    display: flex;
    gap: var(--space-2);
  }

  .find .search {
    flex: 1 1 auto;
    min-width: 0;
  }

  .filter {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
  }

  .segments {
    display: flex;
    padding: var(--space-0-5);
    border-radius: var(--radius-md);
    background: var(--bg);
  }

  .segments button,
  .dormant {
    padding: var(--space-1) var(--space-2-5);
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: var(--text-sm);
    white-space: nowrap;
    cursor: pointer;
  }

  .segments button[aria-pressed='true'] {
    background: var(--raised);
    color: var(--fg);
  }

  .segments button:hover,
  .dormant:hover {
    color: var(--fg);
  }

  .global[aria-expanded='true'] {
    background: var(--raised);
  }

  .rail-item {
    position: relative;
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--size-control);
    height: var(--size-control);
    padding: 0;
    border: 0;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--fg-2);
    cursor: pointer;
  }

  a.rail-item {
    text-decoration: none;
  }

  .rail-item:hover {
    background: var(--bg);
  }

  .rail-item.selected {
    background: var(--raised);
  }

  .switch {
    display: flex;
    gap: var(--space-0-5);
    padding: var(--space-0-5);
    border-radius: var(--radius-md);
    background: var(--bg);
  }

  .switch a {
    flex: 1 1 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    min-height: var(--size-control);
    border-radius: var(--radius-sm);
    color: var(--muted);
    text-decoration: none;
  }

  .switch a:hover {
    color: var(--fg);
  }

  .switch a[aria-current] {
    background: var(--raised);
    color: var(--fg);
  }

  .rail-face {
    width: var(--size-tile);
    height: var(--size-tile);
    border-radius: var(--radius-round);
    object-fit: cover;
  }

  .nav {
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
  }

  .nav-item {
    display: flex;
    align-items: center;
    gap: var(--space-2-5);
    min-height: var(--size-control);
    padding: 0 var(--space-2-5);
    border-radius: var(--radius-md);
    color: var(--fg-2);
    text-decoration: none;
  }

  .nav-item:hover {
    background: var(--raised);
    color: var(--fg);
  }

  .nav-item span:first-of-type {
    flex: 1 1 auto;
  }

  .bots-dot {
    width: var(--space-2);
    height: var(--space-2);
    border-radius: var(--radius-round);
    background: var(--primary);
  }

  .strip {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-3);
    padding: var(--space-1) var(--space-2-5) var(--space-2);
  }

  .strip-names {
    margin: 0;
    padding: 0 var(--space-2-5) var(--space-1);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--muted);
    font-size: var(--text-xs);
  }

  .projects-label {
    flex: 1 1 auto;
    padding-left: var(--space-1-5);
    color: var(--muted);
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
    letter-spacing: var(--tracking-label);
    text-transform: uppercase;
  }

  .tile {
    position: relative;
    display: flex;
    color: var(--fg-2);
    border-radius: var(--radius-md);
  }

  .tile:hover,
  .tile.selected {
    background: var(--raised);
  }

  .tile-tag {
    position: absolute;
    right: calc(-1 * var(--space-1-5));
    bottom: calc(-1 * var(--space-1));
    padding: 0 var(--space-1);
    border-radius: var(--radius-xs);
    border: var(--hairline) solid var(--line);
    background: var(--panel);
    color: var(--muted);
    font-size: var(--text-xs);
    line-height: 1.3;
  }

  .tile-tag.working {
    border-color: var(--status-working);
    background: var(--status-working);
    color: var(--on-accent);
  }

  .tile-tag.needs-you {
    border-color: var(--status-needs-you);
    background: var(--status-needs-you);
    color: var(--on-accent);
  }

  .rail-unread {
    width: var(--space-2);
    height: var(--space-2);
    border-radius: var(--radius-round);
    background: var(--primary);
  }

  .rail-dot {
    position: absolute;
    top: 0;
    right: 0;
    display: flex;
  }

  .rail-next {
    background: var(--status-needs-you);
    color: var(--on-accent);
    font-weight: var(--weight-semibold);
  }

  .rail-next:hover {
    background: var(--status-needs-you);
    filter: brightness(1.1);
  }

  .rail-user {
    margin-top: auto;
  }

  .avatar.offline {
    opacity: 0.5;
  }

  .rail-group {
    flex: none;
    width: var(--size-control);
    margin: var(--space-1) 0;
    border: 0;
    border-top: var(--hairline) solid var(--line);
  }

  .global-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--size-tile);
    height: var(--size-tile);
    border-radius: var(--radius-round);
    background: var(--yellow);
    color: var(--on-accent);
  }

  .grow {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .orphans {
    margin-top: var(--space-2-5);
  }

  .orphan-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    padding: var(--space-1) var(--space-2-5);
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--muted);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .orphan-row:hover,
  .orphan-row:focus-visible {
    background: var(--raised);
    color: var(--fg);
  }

  .orphan-count {
    flex: none;
    white-space: nowrap;
    font-size: var(--text-xs);
  }

  /* Takes the count's place on hover or focus. */
  .orphan-clean {
    display: none;
    position: absolute;
    top: 50%;
    right: var(--space-2);
    padding: 0 var(--space-2);
    border: 0;
    border-radius: var(--radius-sm);
    background: var(--raised);
    color: var(--danger, var(--fg));
    font: inherit;
    font-size: var(--text-xs);
    cursor: pointer;
    transform: translateY(-50%);
  }

  .orphans:hover .orphan-clean,
  .orphans:focus-within .orphan-clean {
    display: block;
  }

  .orphans:hover .orphan-count,
  .orphans:focus-within .orphan-count {
    opacity: 0;
  }

  .folder {
    position: relative;
  }

  .folder.fresh {
    animation: fresh-row 0.7s ease-out;
  }

  @keyframes fresh-row {
    from {
      background: var(--raised);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .folder.fresh {
      animation: none;
    }
  }

  .fold {
    position: absolute;
    top: 50%;
    left: calc(-1 * var(--space-5));
    display: grid;
    place-items: center;
    width: var(--space-5);
    height: var(--space-5);
    padding: 0;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    transform: translateY(-50%);
  }

  .fold:hover {
    color: var(--fg);
  }

  .orphan-row:hover .fold {
    color: var(--fg);
  }

  .child {
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
    padding-left: var(--space-4);
  }

  .hint {
    margin: 0;
    padding: 0 var(--space-1-5);
    color: var(--muted);
  }

  .usage-wrap {
    padding: var(--space-2) var(--space-1-5) 0;
    border-top: var(--hairline) solid var(--line);
  }

  .footbar {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    padding-top: var(--space-2);
    border-top: var(--hairline) solid var(--line);
  }

  .user {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--space-2-5);
    padding: var(--space-1) var(--space-1-5);
    border-radius: var(--radius-md);
    color: var(--muted);
  }

  .avatar {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--size-avatar);
    height: var(--size-avatar);
    border-radius: var(--radius-round);
    background: var(--purple);
    color: var(--on-accent);
    font-weight: var(--weight-semibold);
  }

  .update-dot {
    position: absolute;
    top: 0;
    right: 0;
    width: var(--size-dot);
    height: var(--size-dot);
    border-radius: var(--radius-round);
    background: var(--pink);
    box-shadow: 0 0 0 var(--hairline) var(--bg);
  }

  .footbar .update-dot {
    top: var(--space-1-5);
    right: var(--space-1-5);
  }

  .user-text {
    display: flex;
    flex-direction: column;
  }

  .user-name {
    color: var(--fg);
    font-weight: var(--weight-medium);
  }

  .user-sub {
    font-size: var(--text-xs);
  }

  .approvals {
    padding: 0 var(--space-1-5);
  }
</style>
