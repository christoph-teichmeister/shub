<!-- A bot's profile: what is in its folder, editable. Its figure on a stage in its own colour, one topic per tab.
     A page (#/bot/<slug>/profile) and, with `panel`, the left panel of the bot page. -->
<script lang="ts">
  import { WEEKDAYS, type BotCheckEdit, type BotFile, type BotHours, type BotProfile } from '../../../../shared/api.ts';
  import Button from '../components/Button/Button.svelte';
  import Checkbox from '../components/Checkbox/Checkbox.svelte';
  import IconButton from '../components/IconButton/IconButton.svelte';
  import Icon from '../components/Icon/Icon.svelte';
  import TextField from '../components/TextField/TextField.svelte';
  import Preview from '../components/NotesPanel/Preview.svelte';
  import { avatarSrc } from '../bots.ts';
  import ConfirmDialog, { type Confirm } from './Main/ConfirmDialog.svelte';
  import { api } from '../stores/api.ts';
  import { href } from '../stores/router.svelte.ts';
  import { app, loadBots } from '../stores/state.svelte.ts';
  import { toast, toastError } from '../stores/toasts.svelte.ts';
  import { tabKeys } from '../tabKeys.ts';

  let { slug, panel = false }: { slug: string; panel?: boolean } = $props();

  const bot = $derived(app.bots.find((b) => b.slug === slug));
  const project = $derived(app.projects.find((p) => p.id === bot?.projectId));
  let profile = $state<BotProfile>();
  let failed = $state('');
  let confirm = $state<Confirm | null>(null);
  let saving = $state(false);
  const working = $derived(app.sessions.some((s) => s.bot === slug && s.status === 'working'));

  const TABS = [
    ['role', 'Role'],
    ['memory', 'Memory'],
    ['hours', 'Working hours'],
    ['checks', 'Heartbeat checks'],
    ['reports', 'Recent reports'],
  ] as const;
  let tab = $state<(typeof TABS)[number][0]>('role');
  const failing = $derived(!!profile?.checks.some((c) => c.fails));

  // The stage takes the colour behind the figure: the pixel at the top of the picture.
  let accent = $state<string>();
  function sample(img: HTMLImageElement) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 16;
    const g = canvas.getContext('2d');
    if (!g) return;
    g.drawImage(img, 0, 0, 16, 16);
    const [r, green, b, a] = g.getImageData(8, 1, 1, 1).data;
    // One brightness for every picture, so white on the stage stays readable on a pale one too.
    const k = Math.min(2, 100 / Math.max(1, 0.21 * r + 0.72 * green + 0.07 * b));
    const lit = (v: number) => Math.min(255, Math.round(v * k));
    accent = a > 200 ? `rgb(${lit(r)} ${lit(green)} ${lit(b)})` : undefined;
  }
  // One thing is edited at a time; its `base` is what the edit started from, so a change meanwhile is noticed.
  let edit = $state<
    | { kind: 'name'; base: string; name: string }
    | { kind: 'file'; path: string; base: string | null; text: string }
    | { kind: 'new'; name: string; text: string }
    | { kind: 'hours'; base: string; hours: BotHours }
    | { kind: 'checks'; base: string; checks: BotCheckEdit[] }
    | null
  >(null);

  // With tabs an open edit can be out of sight, so replacing a changed one asks first.
  let opened = '';
  function start(next: NonNullable<typeof edit>) {
    const open = () => {
      opened = JSON.stringify(next);
      edit = next;
    };
    if (!edit || JSON.stringify(edit) === opened) return open();
    const what = edit.kind === 'file' ? edit.path : edit.kind === 'new' ? 'the new file' : `the ${edit.kind}`;
    confirm = {
      title: `Discard your changes to ${what}?`,
      body: 'They are not saved yet.',
      action: 'Discard',
      danger: true,
      run: open,
    };
  }

  // The memory file on show; null shows the new file being written, if there is one.
  let picked = $state<string | null>('');
  const writing = $derived(edit?.kind === 'new' && picked === null);
  const shown = $derived(profile?.memory.find((f) => f.path === picked) ?? profile?.memory[0]);

  // Only the newest answer counts: an older one would hand the next edit a stale base.
  let asked = 0;
  async function load() {
    const n = ++asked;
    try {
      const next = await api<BotProfile>('botProfile', { params: { slug } });
      if (n !== asked) return;
      profile = next;
      failed = '';
    } catch (err) {
      if (n === asked) failed = (err as Error).message;
    }
  }
  // Again when the bots change (a new heartbeat report): an open edit keeps its own text and base.
  $effect(() => {
    void app.bots;
    void load();
  });

  /** `done`: this ends the open edit. A picture or a delete must not throw away text being typed elsewhere. */
  async function change(run: () => Promise<unknown>, done = false) {
    saving = true;
    try {
      await run();
      if (done) edit = null;
      await Promise.all([load(), loadBots()]);
    } catch (err) {
      toastError(err);
      await load();
    } finally {
      saving = false;
    }
  }

  const putFile = (path: string, text: string, base: string | null) =>
    change(() => api('botFileSave', { params: { slug }, body: { path, text, base } }), true);
  const patch = (body: { base: string; name?: string; hours?: BotHours; checks?: BotCheckEdit[] }) =>
    change(() => api('botSave', { params: { slug }, body }), true);

  function save() {
    if (edit?.kind === 'name') void patch({ base: edit.base, name: edit.name });
    else if (edit?.kind === 'hours') void patch({ base: edit.base, hours: $state.snapshot(edit.hours) });
    else if (edit?.kind === 'checks') void patch({ base: edit.base, checks: $state.snapshot(edit.checks) });
    else if (edit?.kind === 'file') void putFile(edit.path, edit.text, edit.base);
    else if (edit?.kind === 'new') {
      const name = edit.name.trim();
      const path = `memory/${name.endsWith('.md') ? name : `${name}.md`}`;
      void putFile(path, edit.text, null).then(() => {
        if (!edit) picked = path;
      });
    }
  }

  const remove = (file: BotFile) =>
    (confirm = {
      title: `Delete ${file.path}?`,
      body: 'The bot forgets what is in it. This cannot be undone here.',
      action: 'Delete',
      danger: true,
      run: () => {
        if (edit?.kind === 'file' && edit.path === file.path) edit = null;
        void change(() => api('botFileDelete', { params: { slug }, query: { path: file.path, base: file.version! } }));
      },
    });

  function upload(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > 256 * 1024) return void toast('An avatar has at most 256 KB', 'error');
    void change(() => api('botAvatar', { params: { slug }, body: file }));
  }

  const dayName = (day: string) => day[0].toUpperCase() + day.slice(1);

  function toggleDay(hours: BotHours, day: BotHours['days'][number], on: boolean) {
    hours.days = WEEKDAYS.filter((d) => (d === day ? on : hours.days.includes(d)));
  }

  const when = (at: string) => new Date(at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
</script>

{#snippet actions()}
  <div class="actions">
    <Button size="sm" variant="ghost" onclick={() => (edit = null)}>Cancel</Button>
    <Button size="sm" variant="primary" disabled={saving} onclick={save}>Save</Button>
  </div>
{/snippet}

{#snippet file(f: BotFile)}
  {#if edit?.kind === 'file' && edit.path === f.path}
    <TextField label={f.path} mono rows={16} bind:value={edit.text} />
    {@render actions()}
  {:else}
    <span class="path">{f.path}</span>
    {#if f.tooLarge}
      <p class="muted">Too long to show here.</p>
    {:else}
      {#if f.path.endsWith('.md')}<Preview md={f.text} bare />{:else}<pre>{f.text}</pre>{/if}
      <div class="actions">
        {#if f.path !== 'bot.md'}<Button size="sm" variant="ghost" onclick={() => remove(f)}>Delete</Button>{/if}
        <Button size="sm" onclick={() => start({ kind: 'file', path: f.path, base: f.version, text: f.text })}
          >Edit</Button
        >
      </div>
    {/if}
  {/if}
{/snippet}

{#snippet more(summary: string)}
  <summary><span>{summary}</span><span class="chevron"><Icon name="chevron-right" /></span></summary>
{/snippet}

<svelte:element this={panel ? 'div' : 'main'} class="profile">
  <div class="layout" class:page={!panel}>
    <div class="stage" style:--accent={accent}>
      {#if !panel}
        <a class="back" href={href('bot', slug)}><Icon name="chevron-left" />Back to the bot</a>
      {/if}
      {#if bot && profile}
        <section class="who" aria-label="Bot">
          {#if bot.avatar}
            <img
              src={avatarSrc(bot.avatar, working)}
              alt=""
              onload={(e) => sample(e.currentTarget as HTMLImageElement)}
            />
          {:else}
            <span class="fallback"><Icon name="sparkle" /></span>
          {/if}
          <label class="upload">
            Change picture
            <input
              type="file"
              class="visually-hidden"
              accept="image/svg+xml,image/png,image/jpeg,image/webp"
              onchange={(e) => upload(e.currentTarget)}
            />
          </label>
          {#if edit?.kind === 'name'}
            <TextField label="Name" maxlength={40} bind:value={edit.name} />
            {@render actions()}
          {:else}
            <h1>{bot.name}</h1>
          {/if}
          <p>Project: <span class="mono">{project?.name ?? `${profile.project} (not on this machine)`}</span></p>
          {#if edit?.kind !== 'name'}
            <Button size="sm" onclick={() => start({ kind: 'name', base: profile!.version, name: bot.name })}
              >Rename</Button
            >
          {/if}
        </section>
      {/if}
    </div>

    <div class="content">
      {#if !bot || !profile}
        <p class="muted pane">{failed || 'Loading…'}</p>
      {:else}
        <div class="tabs" role="tablist" tabindex="-1" aria-label="Profile" onkeydown={tabKeys}>
          {#each TABS as [id, label] (id)}
            <button
              type="button"
              role="tab"
              id="tab-{id}"
              aria-selected={tab === id}
              aria-controls="pane-profile"
              tabindex={tab === id ? 0 : -1}
              aria-label={id === 'checks' && failing ? `${label}, a check is failing` : undefined}
              onclick={() => (tab = id)}
            >
              {label}
              {#if id === 'checks' && failing}<span class="lamp bad" aria-hidden="true"></span>{/if}
            </button>
          {/each}
        </div>

        <div class="pane" role="tabpanel" id="pane-profile" aria-labelledby="tab-{tab}">
          {#if tab === 'role'}
            {@render file(profile.role)}
          {:else if tab === 'memory'}
            <div class="memory">
              <div class="files">
                {#each profile.memory as f (f.path)}
                  <button
                    type="button"
                    aria-current={!writing && shown?.path === f.path}
                    onclick={() => (picked = f.path)}>{f.path.slice('memory/'.length)}</button
                  >
                {/each}
                <Button
                  size="sm"
                  icon="plus"
                  onclick={() => {
                    if (edit?.kind === 'new') return void (picked = null);
                    picked = null;
                    start({ kind: 'new', name: '', text: '' });
                  }}>New file</Button
                >
              </div>
              <div class="reader">
                {#if writing && edit?.kind === 'new'}
                  <TextField label="File name" mono placeholder="notes.md" bind:value={edit.name} />
                  <TextField label="Text" mono rows={10} bind:value={edit.text} />
                  {@render actions()}
                {:else if shown}
                  {@render file(shown)}
                {:else}
                  <p class="muted">Nothing yet.</p>
                {/if}
              </div>
            </div>
          {:else if tab === 'hours'}
            {#if edit?.kind === 'hours'}
              <div class="row">
                {#each WEEKDAYS as day (day)}
                  <Checkbox
                    label={dayName(day)}
                    checked={edit.hours.days.includes(day)}
                    onchange={(e) => edit?.kind === 'hours' && toggleDay(edit.hours, day, e.currentTarget.checked)}
                  />
                {/each}
              </div>
              <div class="row">
                <TextField label="From" type="time" bind:value={edit.hours.from} />
                <TextField label="To" type="time" bind:value={edit.hours.to} />
              </div>
              {@render actions()}
            {:else}
              <p class="big">{profile.hours.from}–{profile.hours.to}</p>
              <ul class="week">
                {#each WEEKDAYS as day (day)}
                  {@const on = profile.hours.days.includes(day)}
                  <li class:on>{dayName(day)}<span class="visually-hidden">{on ? ': working' : ': off'}</span></li>
                {/each}
              </ul>
              <div class="actions">
                <Button
                  size="sm"
                  onclick={() =>
                    start({ kind: 'hours', base: profile!.version, hours: $state.snapshot(profile!.hours) })}
                  >Edit hours</Button
                >
              </div>
            {/if}
          {:else if tab === 'checks'}
            {#if edit?.kind === 'checks'}
              <p class="warn">These commands run by themselves on this machine, as you, without asking.</p>
              {#each edit.checks as check, i (i)}
                <div class="check">
                  <TextField label="Name" maxlength={40} bind:value={check.name} />
                  <TextField label="Command" mono rows={2} bind:value={check.command} />
                  <div class="actions">
                    <Button
                      size="sm"
                      variant="ghost"
                      onclick={() => edit?.kind === 'checks' && edit.checks.splice(i, 1)}>Remove check</Button
                    >
                  </div>
                </div>
              {/each}
              <div class="row">
                <Button
                  size="sm"
                  icon="plus"
                  onclick={() => edit?.kind === 'checks' && edit.checks.push({ name: '', command: '' })}
                  >Add check</Button
                >
              </div>
              {@render actions()}
            {:else}
              <div class="list">
                {#each profile.checks as check (check.name)}
                  <div class="check">
                    <strong
                      ><span class="lamp" class:ok={!check.fails && check.lines} class:bad={check.fails}
                      ></span>{check.name}</strong
                    >
                    <code>{check.command}</code>
                    {#if check.fails}
                      <p class="warn">Failed {check.fails}× in a row.</p>
                    {:else if check.lines}
                      <details>
                        {@render more(
                          `Last output: ${check.lines.length} ${check.lines.length === 1 ? 'line' : 'lines'}`,
                        )}
                        <pre>{check.lines.join('\n')}</pre>
                      </details>
                    {:else}
                      <p class="muted">No result yet.</p>
                    {/if}
                  </div>
                {:else}
                  <p class="muted">No checks.</p>
                {/each}
              </div>
              {#if profile.checks.length}<p class="muted">Woken today: {profile.wakesToday}×</p>{/if}
              <div class="actions">
                <Button
                  size="sm"
                  onclick={() =>
                    start({
                      kind: 'checks',
                      base: profile!.version,
                      checks: profile!.checks.map(({ name, command }) => ({ name, command })),
                    })}>Edit checks</Button
                >
              </div>
            {/if}
          {:else}
            <div class="list">
              {#each profile.reports as report (report.at)}
                <details>
                  {@render more(when(report.at))}
                  <!-- Plain text on purpose: it quotes what strangers wrote, so no links or images. -->
                  <p class="report">{report.text}</p>
                </details>
              {:else}
                <p class="muted">None.</p>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>
</svelte:element>

<ConfirmDialog bind:confirm />

<style>
  .profile {
    height: 100%;
    max-height: 100dvh;
    overflow-y: auto;
    background: var(--bg);
    container-type: inline-size;
  }

  .layout {
    display: flex;
    flex-direction: column;
  }

  /* The stage is dark in every theme: what stands on it (buttons, the name field) takes these colours. */
  .stage {
    --stage: var(--accent, var(--stage-fallback));
    --bg: color-mix(in srgb, var(--stage) 48%, var(--stage-shade));
    --panel: color-mix(in srgb, var(--on-stage) 8%, var(--bg));
    --fg: var(--on-stage);
    --fg-2: var(--on-stage);
    --muted: color-mix(in srgb, var(--on-stage) 82%, var(--stage));
    --line-strong: color-mix(in srgb, var(--on-stage) 45%, var(--stage));
    --raised: color-mix(in srgb, var(--on-stage) 14%, var(--stage));
    --line: var(--line-strong);
    --primary: var(--on-stage);
    --primary-fg: var(--stage-shade);

    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4) var(--space-6);
    color: var(--fg);
    background: radial-gradient(120% 90% at 30% 10%, var(--stage), var(--bg));
    text-align: center;
  }

  .page .stage {
    padding-top: calc(var(--space-3) + env(safe-area-inset-top));
  }

  .back {
    display: inline-flex;
    align-items: center;
    align-self: flex-start;
    gap: var(--space-1-5);
    min-height: var(--size-touch);
    color: var(--fg);
    text-decoration: none;
  }

  .who {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    min-width: 0;
  }

  .who img,
  .fallback {
    width: var(--size-figure);
    height: var(--size-figure);
    border-radius: var(--radius-round);
    object-fit: cover;
    filter: drop-shadow(0 var(--space-3) var(--space-4) var(--shadow));
  }

  .fallback {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--raised);
  }

  .upload {
    font-size: var(--text-sm);
    text-decoration: underline;
    text-underline-offset: var(--space-0-5);
    cursor: pointer;
  }

  .upload:focus-within {
    outline: var(--ring) solid var(--primary);
  }

  h1 {
    max-width: 100%;
    margin: 0;
    font-size: var(--text-display);
    line-height: var(--leading-tight);
    letter-spacing: var(--tracking-wordmark);
    overflow-wrap: anywhere;
  }

  p,
  ul {
    margin: 0;
  }

  .content {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .tabs {
    position: sticky;
    top: 0;
    z-index: var(--z-sticky);
    display: flex;
    flex-wrap: wrap;
    column-gap: var(--space-1);
    padding: 0 var(--space-2);
    border-bottom: var(--hairline) solid var(--line);
    background: var(--bg);
  }

  .tabs button {
    display: flex;
    align-items: center;
    gap: var(--space-1-5);
    min-height: var(--size-touch);
    padding: 0 var(--space-2);
    border: 0;
    border-bottom: var(--ring) solid transparent;
    background: none;
    color: var(--muted);
    font-weight: var(--weight-medium);
    cursor: pointer;
  }

  .tabs button[aria-selected='true'] {
    border-bottom-color: var(--primary);
    color: var(--fg);
    font-weight: var(--weight-semibold);
  }

  .pane,
  .reader,
  .list {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    min-width: 0;
  }

  .pane {
    padding: var(--space-4) var(--space-4) var(--space-12);
  }

  .memory {
    display: grid;
    gap: var(--space-4);
    grid-template-columns: minmax(0, 1fr);
  }

  .files {
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
    max-height: 40vh;
    overflow-y: auto;
  }

  .files button {
    flex: none;
    min-height: var(--size-control-md);
    padding: var(--space-2) var(--space-3);
    border: 0;
    border-radius: var(--radius-md);
    background: none;
    color: var(--fg-2);
    text-align: left;
    overflow-wrap: anywhere;
    cursor: pointer;
  }

  .files button[aria-current='true'] {
    background: var(--raised);
    color: var(--fg);
    font-weight: var(--weight-semibold);
  }

  .row,
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-3);
  }

  .actions {
    justify-content: flex-end;
    gap: var(--space-2);
  }

  .big {
    font-size: var(--text-display);
    font-weight: var(--weight-semibold);
    font-variant-numeric: tabular-nums;
    line-height: var(--leading-tight);
  }

  .week {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: var(--space-1);
    max-width: var(--size-login);
    padding: 0;
    list-style: none;
  }

  .week li {
    padding: var(--space-1-5) 0;
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-sm);
    color: var(--muted);
    font-size: var(--text-xs);
    text-align: center;
  }

  .week li.on {
    border-color: var(--primary);
    background: var(--primary);
    color: var(--primary-fg);
    font-weight: var(--weight-semibold);
  }

  .check {
    display: flex;
    flex-direction: column;
    gap: var(--space-1-5);
  }

  .list > * + * {
    padding-top: var(--space-3);
    border-top: var(--hairline) solid var(--line);
  }

  .check strong {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    overflow-wrap: anywhere;
  }

  .lamp {
    flex: none;
    width: var(--size-dot);
    height: var(--size-dot);
    border-radius: var(--radius-round);
    background: var(--muted);
  }

  .lamp.ok {
    background: var(--status-your-turn);
  }

  .lamp.bad {
    background: var(--danger);
  }

  summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    min-height: var(--size-control-md);
    list-style: none;
    cursor: pointer;
  }

  summary::-webkit-details-marker {
    display: none;
  }

  .chevron {
    display: inline-flex;
    color: var(--muted);
    transition: transform var(--duration-base) var(--ease-standard);
  }

  details[open] .chevron {
    transform: rotate(90deg);
  }

  .muted,
  .path {
    color: var(--muted);
    font-size: var(--text-sm);
  }

  .path,
  .mono,
  code,
  pre {
    font-family: var(--font-mono);
    overflow-wrap: anywhere;
  }

  code,
  pre {
    font-size: var(--text-sm);
    white-space: pre-wrap;
  }

  pre {
    max-height: 40vh;
    margin: 0;
    overflow: auto;
  }

  .report {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .warn {
    color: var(--danger);
    font-size: var(--text-sm);
  }

  /* The full page with room: the stage stands beside the tabs, and only the tabs' side scrolls. */
  @container (width >= 50rem) {
    .page {
      display: grid;
      grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
      grid-template-rows: minmax(0, 1fr);
      height: 100%;
    }

    .page .stage {
      position: relative;
      justify-content: center;
      overflow-y: auto;
    }

    .page .back {
      position: absolute;
      top: var(--space-4);
      left: var(--space-5);
    }

    .page .who img,
    .page .fallback {
      width: var(--size-figure-lg);
      height: var(--size-figure-lg);
    }

    .page .content {
      overflow-y: auto;
    }

    .page .tabs {
      padding: var(--space-2) var(--space-6) 0;
    }

    .page .pane {
      padding: var(--space-8) var(--space-8) var(--space-12);
    }

    .page .memory {
      grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
    }

    .page .files {
      max-height: none;
    }
  }
</style>
