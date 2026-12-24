<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { ChildWorktree } from '../../../../shared/api.ts';
  import BottomPanel from '../components/BottomPanel/BottomPanel.svelte';
  import Button from '../components/Button/Button.svelte';
  import Checkbox from '../components/Checkbox/Checkbox.svelte';
  import ChoiceButton from '../components/ChoiceButton/ChoiceButton.svelte';
  import Drawer from '../components/Drawer/Drawer.svelte';
  import Section from '../components/Section/Section.svelte';
  import SelectField from '../components/SelectField/SelectField.svelte';
  import TextField from '../components/TextField/TextField.svelte';
  import Dialog from '../components/Dialog/Dialog.svelte';
  import ImageViewer from '../components/ImageViewer/ImageViewer.svelte';
  import EmptyState from '../components/EmptyState/EmptyState.svelte';
  import IntroBanner from '../components/IntroBanner/IntroBanner.svelte';
  import Icon from '../components/Icon/Icon.svelte';
  import { ICONS, type IconName } from '../components/Icon/icons.ts';
  import IconButton from '../components/IconButton/IconButton.svelte';
  import Kbd from '../components/Kbd/Kbd.svelte';
  import Menu from '../components/Menu/Menu.svelte';
  import ProjectIcon from '../components/ProjectIcon/ProjectIcon.svelte';
  import ProjectRow from '../components/ProjectRow/ProjectRow.svelte';
  import ServicesTree from '../components/ServicesTree/ServicesTree.svelte';
  import SessionRow from '../components/SessionRow/SessionRow.svelte';
  import WorktreeRow from '../components/WorktreeRow/WorktreeRow.svelte';
  import BotBar from '../components/BotBar/BotBar.svelte';
  import BotList from '../components/BotList/BotList.svelte';
  import AgentRow from '../components/AgentRow/AgentRow.svelte';
  import SessionTab from '../components/SessionTab/SessionTab.svelte';
  import Sidebar from '../components/Sidebar/Sidebar.svelte';
  import SidebarSection from '../components/SidebarSection/SidebarSection.svelte';
  import SessionCard from '../components/SessionCard/SessionCard.svelte';
  import CrewPanel from '../components/CrewPanel/CrewPanel.svelte';
  import SplitView from '../components/SplitView/SplitView.svelte';
  import StatusBadge from '../components/StatusBadge/StatusBadge.svelte';
  import StatusDot from '../components/StatusDot/StatusDot.svelte';
  import TabBar from '../components/TabBar/TabBar.svelte';
  import TerminalView from '../components/TerminalView/TerminalView.svelte';
  import ConnectionBanner from '../components/ConnectionBanner/ConnectionBanner.svelte';
  import Toast from '../components/Toast/Toast.svelte';
  import Wordmark from '../components/Wordmark/Wordmark.svelte';
  import { app } from '../stores/state.svelte.ts';
  import { applyTheme, BUILT_IN_THEMES, PROJECT_COLORS, TOKEN_NAMES } from '../tokens/tokens.ts';
  import { CONTAINERS, LOG, PROJECTS, SESSIONS } from './fixtures.ts';

  const STATUSES = [
    'new',
    'needs-you',
    'working',
    'your-turn',
    'waiting',
    'done',
    'paused',
    'starting',
    'exited',
  ] as const;
  const version = __APP_VERSION__;

  let themeId = $state(document.documentElement.dataset.theme ?? 'base');
  let dialogOpen = $state(false);
  let drawerOpen = $state(false);
  let approvalOpen = $state(false);
  let viewerPaths = $state<string[] | null>(null);
  let viewerIndex = $state(0);
  const viewerSrc = (i: number) =>
    i === 2
      ? null
      : i === 3
        ? ''
        : `data:image/svg+xml,${encodeURIComponent(
            `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#3a3f4b"/><text x="320" y="190" font-family="sans-serif" font-size="32" fill="#e8e6df" text-anchor="middle">Screenshot ${i + 1}</text></svg>`,
          )}`;
  let text = $state('ai-portal');
  let select = $state('text');
  let checked = $state(true);
  let choice = $state('pinned');
  let renaming = $state(false);
  let panelTab = $state('services');
  let liveId = $state('');
  let liveOn = $state(false);
  let lastAction = $state('');

  onMount(() => {
    document.title = 'Styleguide · shub';
  });

  $effect(() => {
    applyTheme(BUILT_IN_THEMES.find((t) => t.id === themeId) ?? BUILT_IN_THEMES[0]);
    untrack(() => app.themeVersion++);
  });

  const sections = [
    'Brand',
    'Voice and terms',
    'Tokens',
    'Icons',
    'Buttons',
    'Status',
    'Projects',
    'Sidebar',
    'Bots',
    'Tabs',
    'Menu and dialog',
    'Forms',
    'Drawer',
    'Toast',
    'Connection banner',
    'Empty state',
    'Session card',
    'Split view',
    'Crew panel',
    'Bottom panel',
    'Terminal',
  ];
  const TERMS: [string, string][] = [
    ['Machine', 'A computer running shub. Never "host" or "hub".'],
    ['Device', 'A browser or phone that opens shub. Pair it, approve it, unpair it.'],
    ['Project', 'A folder shub knows. It sits in a group in the sidebar. "Group" means a project group only.'],
    ['Session', 'One Claude Code conversation. It has a status: working, needs you, your turn, done.'],
    ['Global Claude', 'The one session that belongs to no project (Alt G). It can add projects and start sessions.'],
    ['Quick action', 'A button that starts a session with a skill or a saved prompt. Never "button from a skill".'],
    [
      'Permission mode',
      'How much a session may do without asking: Ask first, Accept edits, Plan, Auto, Bypass, My Claude settings.',
    ],
    [
      'Sync folder',
      'The folder a sync tool keeps equal on your machines. shub shares settings and sessions through it.',
    ],
    [
      'Close',
      'End a session or a worktree and clean up. Asks first when work is running. "Prune" is Close for a worktree whose folder is already gone.',
    ],
    [
      'Remove',
      'Take something off shub\'s list (a project, a machine). Files stay. Avoid "Delete" except for content you typed.',
    ],
    [
      'Saved',
      'Settings save themselves. Say "Changes save automatically"; after a save show "Saved"; if one fails say "Not saved: field needs a value".',
    ],
    [
      'Errors',
      'Say what is wrong and what to do: "Can\'t reach shub. Is it running?", never "HTTP 502" or "fetch failed".',
    ],
    [
      'Menus',
      'A menu item ends in "…" only when it opens a dialog that asks for more input. Plain actions have no dots.',
    ],
  ];
  const slug = (s: string) => s.toLowerCase().replaceAll(' ', '-');

  const child = (name: string, over: Partial<ChildWorktree>): ChildWorktree => ({
    projectId: 'ai-portal',
    path: `/r/.claude/worktrees/${name}`,
    name,
    branch: '',
    state: 'detached',
    lastCommitAt: null,
    originSessionId: 's1',
    conversation: null,
    busy: false,
    ...over,
  });
  const CHILDREN = [
    child('review-3445', { conversation: '0b0e4c2a-6a39-4d55-9f7e-0c6a1d2c3b4a' }),
    child('review-3548', { busy: true }),
    child('review-3511', { state: 'merged' }),
  ];
</script>

<div class="page">
  <header class="top">
    <Wordmark size="md" />
    <span class="grow">Styleguide</span>
    <label class="theme">
      Theme
      <select bind:value={themeId}>
        {#each BUILT_IN_THEMES as t (t.id)}<option value={t.id}>{t.name}</option>{/each}
      </select>
    </label>
    <a href="#/">Back to the app</a>
  </header>
  <nav class="toc" aria-label="Sections">
    {#each sections as s (s)}<a
        href="#/styleguide"
        onclick={(e) => (e.preventDefault(), document.getElementById(slug(s))?.scrollIntoView())}>{s}</a
      >{/each}
  </nav>

  <main class="content">
    <section id="brand" aria-labelledby="h-brand">
      <h2 id="h-brand">Brand</h2>
      <div class="row wrap end">
        <Wordmark size="xl" tagline />
        <Wordmark size="lg" />
        <Wordmark size="md" />
        <Wordmark size="sm" />
      </div>
      <p class="note">shub: all your Claude Code sessions in one window. Version {version}.</p>
      <div class="row wrap">
        <span class="card">Project accent <Wordmark accent={PROJECTS[3].accent} /></span>
        <span class="card">Purple project <Wordmark accent={PROJECTS[2].accent} /></span>
        <span class="card">Needs you (blinks) <Wordmark needsYou /></span>
      </div>
    </section>

    <section id="voice-and-terms" aria-labelledby="h-voice">
      <h2 id="h-voice">Voice and terms</h2>
      <p class="note">
        Plain words, sentence case, no jargon. Say what happens, not how it works. One word per thing, everywhere.
      </p>
      <dl class="terms">
        {#each TERMS as [term, meaning] (term)}
          <dt>{term}</dt>
          <dd>{meaning}</dd>
        {/each}
      </dl>
    </section>

    <section id="tokens" aria-labelledby="h-tokens">
      <h2 id="h-tokens">Tokens</h2>
      <div class="swatches">
        {#each TOKEN_NAMES as name (name)}
          <div class="swatch">
            <span class="chip" style:background="var(--{name})"></span>
            <code>--{name}</code>
          </div>
        {/each}
      </div>
      <p class="type-ui">IBM Plex Sans · interface text</p>
      <p class="type-mono">JetBrains Mono · wordmark, terminal</p>
    </section>

    <section id="icons" aria-labelledby="h-icons">
      <h2 id="h-icons">Icons</h2>
      <div class="row wrap">
        {#each Object.keys(ICONS) as name (name)}
          <span class="icon-cell" title={name}><Icon name={name as IconName} /><code>{name}</code></span>
        {/each}
      </div>
    </section>

    <section id="buttons" aria-labelledby="h-buttons">
      <h2 id="h-buttons">Buttons</h2>
      <div class="row wrap">
        <Button variant="primary">New session</Button>
        <Button>Worktree start</Button>
        <Button variant="dashed">Run tests</Button>
        <Button variant="ghost">Cancel</Button>
        <Button variant="danger">Close</Button>
        <Button icon="split">Split view</Button>
        <Button icon="split" pressed>Split view on</Button>
        <Button disabled>Disabled</Button>
        <Button size="sm">Small</Button>
      </div>
      <div class="row wrap">
        <IconButton label="New project" icon="plus" size="md" variant="outline" />
        <IconButton label="Settings" icon="gear" variant="filled" />
        <IconButton label="Project settings" icon="gear" size="lg" variant="outline" />
        <IconButton label="Start" icon="play" tone="start" />
        <IconButton label="Stop" icon="stop" tone="stop" />
        <IconButton label="Restart" icon="restart" />
        <IconButton label="Send logs to Claude" icon="message" tone="accent" />
        <IconButton label="Close" icon="close" size="xs" tone="muted" />
        <IconButton label="Pressed" icon="split" pressed />
        <IconButton label="Disabled" icon="play" disabled />
        <Kbd keys="Alt K" />
        <Kbd keys="Alt ?" />
      </div>
    </section>

    <section id="status" aria-labelledby="h-status">
      <h2 id="h-status">Status</h2>
      <div class="row wrap">
        {#each STATUSES as s (s)}<span class="card"><StatusDot status={s} /> {s}</span>{/each}
      </div>
      <div class="row wrap">
        <StatusBadge text="1 needs you" tone="needs-you" />
        <StatusBadge text="2 working" tone="working" />
        <StatusBadge text="done" tone="done" />
        <StatusBadge text="3" />
      </div>
      <p class="note">Orange is only for "needs you".</p>
    </section>

    <section id="projects" aria-labelledby="h-projects">
      <h2 id="h-projects">Projects</h2>
      <div class="row wrap">
        {#each PROJECTS as p (p.id)}
          <span class="card"
            ><ProjectIcon icon={p.resolvedIcon} name={p.name} size="sm" /><ProjectIcon
              icon={p.resolvedIcon}
              name={p.name}
            /><ProjectIcon icon={p.resolvedIcon} name={p.name} size="lg" />{p.resolvedIcon.kind}</span
          >
        {/each}
      </div>
    </section>

    <section id="bots" aria-labelledby="h-bots">
      <h2 id="h-bots">Bots</h2>
      <div class="box">
        <BotList
          bots={(['asleep', 'awake', 'working', 'needs-you'] as const).map((state) => ({
            bot: {
              slug: state,
              name: `Ada ${state}`,
              projectId: null,
              decisions: state === 'needs-you' ? 2 : 0,
              last: { at: '2026-10-09T09:30:00Z', text: 'Two new comments on !12.', own: state === 'awake' },
            },
            project: 'demo',
            state,
            selected: state === 'awake',
          }))}
          onopen={() => {}}
        />
        <BotBar large={false} onfresh={() => {}} onview={() => {}} />
        <BotBar large busy onfresh={() => {}} />
        <BotBar large={false} onfresh={() => {}} onview={() => {}} terminal />
        <BotBar
          large={false}
          report={{
            at: '2026-10-09T09:30:00Z',
            text: 'Two new comments on !12. Draft answer: "Fixed in the next push."',
          }}
          onread={() => {}}
          onfresh={() => {}}
        />
      </div>
    </section>

    <section id="sidebar" aria-labelledby="h-sidebar">
      <h2 id="h-sidebar">Sidebar</h2>
      <div class="sidebar-demo">
        <Sidebar>
          {#snippet header()}<Wordmark />{/snippet}
          <SidebarSection
            title="Board"
            badge={{ text: '2 need you', tone: 'needs-you' }}
            entries={[
              {
                id: '1',
                title: '#198 Clean up the dotfiles repo',
                subtitle: 'po-review',
                tone: 'needs-you',
                url: '#/styleguide',
              },
              { id: '2', title: '#195 card run', subtitle: '4 min', tone: 'working', action: 'open' },
              { id: '3', title: 'maintenance yamsa', subtitle: 'done 09:12', tone: 'done' },
            ]}
          />
          <SidebarSection title="Empty plugin" entries={[]} />
          <SidebarSection title="Work">
            <ProjectRow
              project={PROJECTS[0]}
              sessions={SESSIONS.slice(0, 3)}
              href="#/styleguide"
              settingsHref="#/styleguide"
              selected
            >
              {#each SESSIONS as s, i (s.id)}<SessionRow
                  session={s}
                  href="#/styleguide"
                  selected={i === 1}
                  closing={i === SESSIONS.length - 1}
                  onmenu={() => {}}
                  onunpin={() => {}}
                />{/each}
              <div style:padding-left="var(--space-4)">
                <AgentRow agent={{ id: 'a1', type: 'code-review', activity: 'Bash: git diff origin/develop' }} />
              </div>
              {#each CHILDREN as w (w.path)}<div style:padding-left="var(--space-4)">
                  <WorktreeRow worktree={w} onopen={w.busy ? undefined : () => {}} />
                </div>{/each}
            </ProjectRow>
            <ProjectRow project={PROJECTS[1]} sessions={[]} href="#/styleguide" settingsHref="#/styleguide" />
            <ProjectRow
              project={PROJECTS[2]}
              sessions={SESSIONS.slice(1, 2)}
              href="#/styleguide"
              settingsHref="#/styleguide"
            />
          </SidebarSection>
          {#snippet footer()}<span class="note">Footer: dormant hint, user chip</span>{/snippet}
        </Sidebar>
      </div>
    </section>

    <section id="tabs" aria-labelledby="h-tabs">
      <h2 id="h-tabs">Tabs</h2>
      <TabBar label="Sessions demo">
        <SessionTab session={SESSIONS[0]} selected onhide={() => {}} onclose={() => {}} onmenu={() => {}} />
        <SessionTab session={SESSIONS[1]} onhide={() => {}} onmenu={() => {}} />
        <SessionTab session={SESSIONS[2]} bind:renaming onhide={() => {}} />
        <SessionTab session={{ ...SESSIONS[1], permissionMode: 'auto' }} onhide={() => {}} />
        <SessionTab session={SESSIONS[1]} closing onhide={() => {}} />
        {#snippet trailing()}<IconButton label="New session" icon="plus" size="md" tone="muted" />{/snippet}
      </TabBar>
      <div class="row"><Button size="sm" onclick={() => (renaming = true)}>Rename the third tab</Button></div>
    </section>

    <section id="forms" aria-labelledby="h-forms">
      <h2 id="h-forms">Forms</h2>
      <div class="row wrap end">
        <TextField label="Name" bind:value={text} />
        <TextField label="Folder" value="~/PycharmProjects/work/ai-portal" mono hint="Sessions start here." />
        <TextField label="Access token" value="" type="password" error="Wrong token" />
        <TextField label="Disabled" value="read only" disabled />
      </div>
      <div class="row wrap end">
        <TextField label="Prompt" value={'Review {input}'} rows={3} />
        <SelectField
          label="Asks for"
          bind:value={select}
          options={[
            { value: 'nothing', label: 'Nothing' },
            { value: 'text', label: 'Text' },
          ]}
          hint="What the button asks before it starts."
        />
        <SelectField
          label="In a table"
          hideLabel
          size="sm"
          value="default"
          options={[{ value: 'default', label: 'Default' }]}
        />
      </div>
      <div class="row wrap">
        <Checkbox label="Remember this device for 30 days" bind:checked />
        <Checkbox label="Unchecked" checked={false} />
        <Checkbox label="Phone push" hint="When a session needs me" checked />
        <Checkbox label="Disabled" checked disabled />
      </div>
      <div class="row wrap" role="group" aria-label="Choices">
        <ChoiceButton pressed={choice === 'pinned'} onclick={() => (choice = 'pinned')}>Pinned in sidebar</ChoiceButton>
        <ChoiceButton pressed={choice === 'dormant'} onclick={() => (choice = 'dormant')}
          >Dormant (search only)</ChoiceButton
        >
        <ChoiceButton shape="card" pressed>Monokai</ChoiceButton>
        <ChoiceButton shape="card" pressed={false}>Dracula</ChoiceButton>
        <ChoiceButton shape="square" aria-label="Home symbol" pressed><Icon name="home" /></ChoiceButton>
        <ChoiceButton shape="square" aria-label="Book symbol" pressed={false}><Icon name="book" /></ChoiceButton>
        {#each PROJECT_COLORS as c, i (c.value)}
          <ChoiceButton shape="swatch" swatch={c.value} aria-label={c.name} pressed={i === 0} />
        {/each}
      </div>
      <Section title="Section title" description="One muted line under the title.">
        {#snippet aside()}<code>shub plugin add &lt;git-url&gt;</code>{/snippet}
        <p class="note">Section content.</p>
      </Section>
    </section>

    <section id="drawer" aria-labelledby="h-drawer">
      <h2 id="h-drawer">Drawer</h2>
      <div class="row"><Button onclick={() => (drawerOpen = true)}>Open drawer</Button></div>
      <Drawer
        open={drawerOpen}
        title="Global Claude"
        subtitle="Not tied to a project"
        closeLabel="Close drawer"
        onclose={() => (drawerOpen = false)}
      >
        {#snippet actions()}<Button size="sm">New chat</Button>{/snippet}
        <EmptyState title="Drawer body" body="Fills the height." />
        {#snippet footer()}A muted note at the bottom.{/snippet}
      </Drawer>
    </section>

    <section id="menu-and-dialog" aria-labelledby="h-menu">
      <h2 id="h-menu">Menu and dialog</h2>
      <div class="row wrap start">
        <Menu
          label="Session menu demo"
          items={[
            { id: 'rename', label: 'Rename' },
            { id: 'link', label: 'Link to card…', hint: 'MR !3445 review threads and the long title of its ticket' },
            {
              id: 'ready',
              label: 'Stop waiting',
              description: '@peter.bergen to answer review threads on MR !3445 and assign the MR back',
            },
            { id: 'pause', label: 'Pause session' },
            {
              id: 'wt',
              label: 'Worktree close…',
              danger: true,
              separator: true,
              description: 'Stops its containers and removes the worktree; asks first.',
            },
            { id: 'off', label: 'Disabled', disabled: true },
            { id: 'close', label: 'Close session' },
          ]}
          onselect={(id) => (lastAction = id)}
          onclose={() => {}}
        />
        <div class="col">
          <Button onclick={() => (dialogOpen = true)}>Open dialog</Button>
          {#if lastAction}<span class="note">Picked: {lastAction}</span>{/if}
        </div>
      </div>
      <Dialog
        open={dialogOpen}
        title="Close BLM-412 export?"
        description="It is still working."
        onclose={() => (dialogOpen = false)}
      >
        {#snippet actions()}
          <Button variant="ghost" onclick={() => (dialogOpen = false)}>Cancel</Button>
          <Button variant="danger" onclick={() => (dialogOpen = false)}>Close</Button>
        {/snippet}
      </Dialog>
      <Button onclick={() => (approvalOpen = true)}>Approval dialog</Button>
      <Button
        onclick={() => {
          viewerPaths = [1, 2, 3, 4].map((n) => `/tmp/claude-chrome-screenshots-Eyk3ux/screenshot-${n}.png`);
          viewerIndex = 0;
        }}>Image viewer (image 3 loads, 4 fails)</Button
      >
      <ImageViewer
        paths={viewerPaths}
        index={viewerIndex}
        src={viewerSrc(viewerIndex)}
        onstep={(i) => (viewerIndex = i)}
        onclose={() => (viewerPaths = null)}
      />
      <Dialog
        open={approvalOpen}
        tone="needs-you"
        title="A session wants to start a new session"
        description="Free-form prompt, so shub asks you first"
        onclose={() => (approvalOpen = false)}
      >
        {#snippet actions()}
          <Button variant="danger" onclick={() => (approvalOpen = false)}>Reject</Button>
          <Button onclick={() => (approvalOpen = false)}>Start</Button>
        {/snippet}
      </Dialog>
    </section>

    <section id="toast" aria-labelledby="h-toast">
      <h2 id="h-toast">Toast</h2>
      <Toast
        fixed={false}
        items={[
          { id: 1, message: 'Logs of worker sent to MR 2136 review', tone: 'neutral' },
          { id: 2, message: 'Could not reach the server', tone: 'error' },
          { id: 3, message: 'MR 2136 review needs you', tone: 'needs-you' },
          {
            id: 4,
            message: 'Updated to shub 2026.10.1.',
            tone: 'neutral',
            details: '## 2026.10.1\n\n### Features\n\n- launcher: add `shub doctor` (#58)',
          },
        ]}
        ondismiss={() => {}}
      />
    </section>

    <section id="connection-banner" aria-labelledby="h-banner">
      <h2 id="h-banner">Connection banner</h2>
      <ConnectionBanner kind="offline" machine="laptop" since={Date.parse('2026-10-19T14:05:00')} />
      <ConnectionBanner kind="reconnecting" machine="laptop" since={Date.parse('2026-10-19T14:05:00')} />
      <ConnectionBanner kind="mismatch" machine="laptop" apiVersion={2} />
    </section>

    <section id="empty-state" aria-labelledby="h-empty">
      <h2 id="h-empty">Empty state</h2>
      <div class="box">
        <EmptyState title="No session yet" body="Start one here or with Alt N.">
          <Button variant="primary">New session</Button>
        </EmptyState>
      </div>
    </section>

    <section id="intro-banner" aria-labelledby="h-intro">
      <h2 id="h-intro">Intro banner</h2>
      <div class="box">
        <IntroBanner id="styleguide">One sentence that says what this view is for.</IntroBanner>
      </div>
    </section>

    <section id="session-card" aria-labelledby="h-card">
      <h2 id="h-card">Session card</h2>
      <div class="box cards">
        {#each SESSIONS.slice(0, 5) as s (s.id)}
          <SessionCard
            session={s.status === 'needs-you'
              ? { ...s, pendingPermission: { tool: 'Bash', summary: 'rm -rf dist' } }
              : { ...s, context: { tokens: 130_000, window: 200_000 } }}
            href="#/styleguide"
            project="ai-portal"
            panes={s.status === 'working' ? 1 : 0}
            onallow={() => {}}
            ondeny={() => {}}
          />
        {/each}
      </div>
    </section>

    <section id="crew-panel" aria-labelledby="h-crew">
      <h2 id="h-crew">Crew panel</h2>
      <div class="box tall">
        <CrewPanel
          sessionId="s1"
          todos={['Review the MR: https://github.com/octo/shop/pull/214', 'Pick a name for the export']}
          crew={SESSIONS.slice(0, 3)}
          board={{
            stages: ['Refine', 'Build', 'Review', 'Live'],
            groups: [
              {
                title: 'M0 quick wins',
                items: [
                  { title: '#12 Wrong year at new year', url: 'https://example.com/12', stage: 4, status: 'live' },
                  { title: '#14 Export file name', stage: 2, status: 'in review', state: 'wait' },
                ],
              },
            ],
          }}
          hrefFor={() => '#/styleguide'}
          onhide={() => {}}
        />
      </div>
    </section>

    <section id="split-view" aria-labelledby="h-split">
      <h2 id="h-split">Split view</h2>
      <div class="box tall">
        <SplitView sessions={SESSIONS.slice(0, 3)} selectedId="s2" onminimize={() => {}}>
          {#snippet pane(s)}<pre class="fake">{s.name}: terminal here</pre>{/snippet}
        </SplitView>
      </div>
    </section>

    <section id="bottom-panel" aria-labelledby="h-bottom">
      <h2 id="h-bottom">Bottom panel</h2>
      <div class="box tall">
        <BottomPanel
          tabs={[
            { id: 'services', label: 'Services' },
            { id: 't1', label: 'Terminal 1' },
          ]}
          active={panelTab}
          onselect={(id) => (panelTab = id)}
          onnew={() => {}}
          onhide={() => {}}
          context="ai-portal-mr-2136"
        >
          {#if panelTab === 'services'}
            <ServicesTree
              containers={CONTAINERS}
              host="localhost"
              onaction={(a, c) => (lastAction = `${a} ${c.name}`)}
              loadLogs={async () => LOG}
              loadInspect={async (id) => ({ Id: id, Config: { Env: ['DJANGO_DEBUG=1', 'EXPORT_BUCKET='] } })}
            />
          {:else}
            <pre class="fake">Plain terminal here</pre>
          {/if}
        </BottomPanel>
      </div>
      <div class="box">
        <ServicesTree containers={[]} onaction={() => {}} loadLogs={async () => ''} loadInspect={async () => ({})} />
      </div>
    </section>

    <section id="terminal" aria-labelledby="h-terminal">
      <h2 id="h-terminal">Terminal</h2>
      <p class="note">TerminalView needs a live session. Enter a session id to attach.</p>
      <form
        class="row"
        onsubmit={(e) => {
          e.preventDefault();
          liveOn = !!liveId;
        }}
      >
        <label class="theme">Session id <input bind:value={liveId} /></label>
        <Button type="submit" size="sm">Attach</Button>
      </form>
      {#if liveOn}
        <div class="box tall">
          {#key liveId}<TerminalView sessionId={liveId} accent={PROJECTS[2].accent} />{/key}
        </div>
      {/if}
    </section>
  </main>
</div>

<style>
  .page {
    min-height: 100%;
    background: var(--bg);
    color: var(--fg);
  }

  .top {
    position: sticky;
    top: 0;
    z-index: var(--z-sticky);
    display: flex;
    align-items: center;
    gap: var(--space-4);
    padding: var(--space-3) var(--space-5);
    border-bottom: var(--hairline) solid var(--line);
    background: var(--panel);
  }

  .grow {
    flex: 1 1 auto;
    color: var(--muted);
  }

  .theme {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    color: var(--fg-2);
  }

  select,
  input {
    height: var(--size-control-sm);
    padding: 0 var(--space-2);
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--bg);
  }

  .toc {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-5);
    font-size: var(--text-sm);
  }

  .content {
    display: flex;
    flex-direction: column;
    gap: var(--space-8);
    padding: var(--space-4) var(--space-5) var(--space-12);
  }

  section {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }

  h2 {
    margin: 0;
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
    letter-spacing: var(--tracking-label);
    text-transform: uppercase;
    color: var(--muted);
  }

  .row {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }

  .wrap {
    flex-wrap: wrap;
  }

  .end {
    align-items: flex-end;
  }

  .start {
    align-items: flex-start;
  }

  .col {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .card {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-lg);
    background: var(--panel);
    color: var(--fg-2);
  }

  .terms {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: var(--space-1-5) var(--space-4);
    margin: 0;
  }

  .terms dt {
    font-weight: var(--weight-medium);
  }

  .terms dd {
    margin: 0;
    color: var(--fg-2);
  }

  .note {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--muted);
  }

  .swatches {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(calc(var(--size-menu) * 0.6), 1fr));
    gap: var(--space-2);
  }

  .swatch {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-sm);
  }

  .swatch .chip {
    width: var(--size-control);
    height: var(--size-control);
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-sm);
  }

  .type-ui {
    margin: 0;
    font-size: var(--text-xl);
  }

  .type-mono {
    margin: 0;
    font-family: var(--font-mono);
    font-size: var(--text-xl);
    font-weight: var(--weight-black);
  }

  .icon-cell {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-1);
    width: calc(var(--size-control-lg) * 2);
    color: var(--fg-2);
    font-size: var(--text-2xs);
  }

  .sidebar-demo {
    display: flex;
    height: calc(var(--size-panel) * 1.8);
  }

  .box {
    display: flex;
    min-height: calc(var(--size-panel) * 0.6);
    border: var(--hairline) solid var(--line);
    border-radius: var(--radius-lg);
    overflow: hidden;
  }

  .cards {
    display: grid;
    gap: var(--space-3);
    grid-template-columns: repeat(auto-fill, minmax(20rem, 1fr));
  }

  .tall {
    height: var(--size-panel);
  }

  .fake {
    margin: 0;
    padding: var(--space-3);
    font-family: var(--font-mono);
    font-size: var(--text-sm);
    color: var(--fg-2);
  }
</style>
