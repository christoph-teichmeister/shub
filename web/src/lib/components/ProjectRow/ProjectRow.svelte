<script lang="ts">
  import type { Snippet } from 'svelte';
  import { slide } from 'svelte/transition';
  import type { ProjectView, Session } from '../../../../../shared/api.ts';
  import { projectBadge } from '../../status.ts';
  import IconButton from '../IconButton/IconButton.svelte';
  import ProjectIcon from '../ProjectIcon/ProjectIcon.svelte';
  import { isFolded, setFolded } from '../../stores/folded.svelte.ts';
  import { app } from '../../stores/state.svelte.ts';

  interface Props {
    project: ProjectView;
    sessions: Session[];
    href: string;
    settingsHref: string;
    selected?: boolean;
    onnewsession?: () => void;
    /** Drag and drop to reorder; the parent decides what a drop means. */
    ondragstart?: (e: DragEvent) => void;
    ondrop?: (e: DragEvent) => void;
    /** Minimized and parked at the bottom: name and sessions dim a little. */
    dimmed?: boolean;
    /** Flashes the row once, right after it landed in the minimized zone. */
    pulse?: boolean;
    /** The project is gliding up out of the minimized zone: the session rows open only after it landed. */
    hold?: boolean;
    /** Right-click (or the context-menu key) on the row: the view opens the project menu. */
    onmenu?: (e: MouseEvent) => void;
    /** Time left in the Active group after the last session closed, e.g. "9:41"; shown instead of the badge. */
    countdown?: string;
    /** Session rows under the project. */
    children?: Snippet;
  }
  let {
    project,
    sessions,
    href,
    settingsHref,
    selected = false,
    onnewsession,
    ondragstart,
    ondrop,
    onmenu,
    countdown,
    dimmed = false,
    pulse = false,
    hold = false,
    children,
  }: Props = $props();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const badge = $derived(projectBadge(sessions));
  let over = $state(false);

  // Folding hides the session rows; kept in the shared folded store so the Active group can sink folded projects.
  const collapsed = $derived(isFolded(project.id));
  // A new session (Alt K, buttons, resume) or a jump into this project unfolds it, so the session is never hidden.
  // The first pass after the load only adopts the state: sessions arrive after projects, so 0 → n is no new session.
  let seen: { selected: boolean; count: number } | undefined;
  $effect(() => {
    if (!app.ready) return;
    const was = seen;
    seen = { selected, count: sessions.length };
    if (!was) return;
    const grew = selected && sessions.length > was.count;
    const entered = selected && !was.selected;
    if ((grew || entered) && collapsed) {
      setFolded(project.id, false);
    }
  });
  const foldable = $derived(!!children && sessions.length > 0);
  // Folded rows hide the sessions, so the meta line tells how many there are.
  const folded = $derived(foldable && (collapsed || hold));
  // Unfolded, the session rows below already show each state; the badge is only for the folded row.
  const showBadge = $derived(badge && !(foldable && !folded));
  const nActions = $derived(1 + (project.remoteUrl ? 1 : 0) + (project.missing ? 0 : 1));
  function toggle() {
    setFolded(project.id, !collapsed);
  }
</script>

<div class="project">
  <div
    class="row"
    class:selected
    class:missing={project.missing}
    title={project.missing ? `Not on this machine: ${project.path}` : undefined}
    class:over
    class:pulse
    draggable={ondragstart ? 'true' : undefined}
    role="group"
    aria-label={project.name}
    {ondragstart}
    oncontextmenu={onmenu ? (e) => (e.preventDefault(), onmenu(e)) : undefined}
    ondragover={ondrop ? (e) => (e.preventDefault(), e.stopPropagation(), (over = true)) : undefined}
    ondragleave={() => (over = false)}
    ondrop={ondrop ? (e) => (e.stopPropagation(), (over = false), ondrop(e)) : undefined}
  >
    <span class="fold">
      {#if foldable}
        <IconButton
          label="{collapsed ? 'Show' : 'Hide'} sessions of {project.name}"
          icon={collapsed ? 'chevron-right' : 'chevron-down'}
          size="xs"
          tone="muted"
          onclick={toggle}
        />
      {/if}
    </span>
    <a class="link" class:dimmed {href} style:--actions={nActions} aria-current={selected ? 'page' : undefined}>
      <ProjectIcon icon={project.resolvedIcon} name={project.name} />
      <span class="text">
        <span class="name">{project.name}</span>
        {#if countdown || showBadge || folded}
          <span class="meta">
            {#if countdown}
              <span title="Leaves the Active group in {countdown}">Leaves in {countdown}</span>
            {:else if showBadge && badge}
              <span class="state {badge.tone}"><i></i>{badge.text}</span>
            {/if}
            {#if folded}
              <span class="count">{sessions.length} {sessions.length === 1 ? 'session' : 'sessions'}</span>
            {/if}
          </span>
        {/if}
      </span>
    </a>
    <!-- The buttons sit on the right edge, out of the layout; on hover the link makes room and the count gives way. -->
    <span class="actions">
      {#if project.remoteUrl}
        <IconButton label="Open {project.name} remote" icon="link" href={project.remoteUrl} external />
      {/if}
      {#if !project.missing}
        <IconButton label="New session in {project.name}" icon="plus" onclick={onnewsession} />
      {/if}
      <IconButton label="Project settings for {project.name}" icon="gear" href={settingsHref} variant="filled" />
    </span>
  </div>
  {#if children && !(foldable && (collapsed || hold))}<div
      class="sessions"
      class:dimmed
      transition:slide={{ duration: reduced ? 0 : 260 }}
    >
      {@render children()}
    </div>{/if}
</div>

<style>
  .project {
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
  }

  .row {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--space-1);
    min-height: calc(var(--size-control-lg) + var(--space-2));
    padding: 0 var(--space-2-5) 0 var(--space-0-5);
    border-radius: var(--radius-md);
    color: var(--fg-2);

    --row-bg: transparent;
  }

  .link,
  .sessions {
    transition: opacity var(--duration-base) var(--ease-standard);
  }

  .dimmed {
    opacity: 0.75;
  }

  .pulse {
    animation: landed 0.7s ease-out;
  }

  @keyframes landed {
    from {
      background: var(--raised);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .pulse {
      animation: none;
    }
  }

  .row:hover,
  .row:focus-within {
    outline: var(--hairline) solid var(--line);

    --row-bg: var(--bg);

    background: var(--bg);
  }

  .selected,
  .selected:hover {
    --row-bg: var(--raised);

    background: var(--raised);
    color: var(--fg);
    font-weight: var(--weight-medium);
  }

  .over {
    box-shadow: inset 0 var(--ring) 0 var(--primary);
  }

  .link {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--space-2-5);
    padding: var(--space-1) 0;
    color: inherit;
    text-decoration: none;
  }

  .missing .link {
    opacity: 0.5;
  }

  .fold {
    flex: none;
    display: flex;
    width: var(--size-control-xs);
  }

  .text {
    min-width: 0;
    display: flex;
    flex-direction: column;
    line-height: var(--leading-tight);
  }

  .name,
  .meta {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .meta {
    font-size: var(--text-xs);
    font-weight: var(--weight-regular);
    color: var(--muted);
  }

  .meta > :global(* + *)::before {
    content: '·';
    margin: 0 var(--space-1-5);
  }

  .state i {
    display: inline-block;
    width: var(--size-dot);
    height: var(--size-dot);
    margin-right: var(--space-1);
    border-radius: var(--radius-round);
    background: currentcolor;
  }

  .needs-you {
    color: var(--status-needs-you);
    font-weight: var(--weight-semibold);
  }

  .working {
    color: var(--status-working);
  }

  .actions {
    position: absolute;
    top: 50%;
    right: var(--space-2);
    transform: translateY(-50%);
    display: flex;
    gap: var(--space-1);
    opacity: 0;

    /* Hidden buttons must not catch clicks, and stay out of the tab order and the a11y tree; visibility flips after the fade-out. */
    pointer-events: none;
    visibility: hidden;
    transition:
      opacity var(--duration-base) var(--ease-standard),
      visibility 0s linear var(--duration-base);
  }

  .row:hover .actions,
  .row:focus-within .actions {
    opacity: 1;
    pointer-events: auto;
    visibility: visible;
    transition-delay: 0s;
  }

  .row:hover .link,
  .row:focus-within .link {
    padding-right: calc(var(--actions) * (var(--size-control-sm) + var(--space-1)) + var(--space-1));
  }

  /* The count gives way to the buttons; its separator goes with it. */
  .row:hover .count,
  .row:focus-within .count {
    display: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .actions {
      transition: none;
    }
  }

  .sessions {
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
    padding-left: var(--space-8);
  }
</style>
