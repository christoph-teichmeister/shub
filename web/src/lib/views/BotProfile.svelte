<!-- A bot's profile: what is in its folder, editable. A page (#/bot/<slug>/profile) and, with `panel`, the left panel of the bot page. -->
<script lang="ts">
  import { WEEKDAYS, type BotCheckEdit, type BotFile, type BotHours, type BotProfile } from '../../../../shared/api.ts';
  import Button from '../components/Button/Button.svelte';
  import Checkbox from '../components/Checkbox/Checkbox.svelte';
  import IconButton from '../components/IconButton/IconButton.svelte';
  import Icon from '../components/Icon/Icon.svelte';
  import TextField from '../components/TextField/TextField.svelte';
  import Preview from '../components/NotesPanel/Preview.svelte';
  import ConfirmDialog, { type Confirm } from './Main/ConfirmDialog.svelte';
  import { api } from '../stores/api.ts';
  import { href } from '../stores/router.svelte.ts';
  import { app, loadBots } from '../stores/state.svelte.ts';
  import { toast, toastError } from '../stores/toasts.svelte.ts';

  let { slug, panel = false }: { slug: string; panel?: boolean } = $props();

  const bot = $derived(app.bots.find((b) => b.slug === slug));
  const project = $derived(app.projects.find((p) => p.id === bot?.projectId));
  let profile = $state<BotProfile>();
  let failed = $state('');
  let confirm = $state<Confirm | null>(null);
  let saving = $state(false);
  // One thing is edited at a time; its `base` is what the edit started from, so a change meanwhile is noticed.
  let edit = $state<
    | { kind: 'name'; base: string; name: string }
    | { kind: 'file'; path: string; base: string | null; text: string }
    | { kind: 'new'; name: string; text: string }
    | { kind: 'hours'; base: string; hours: BotHours }
    | { kind: 'checks'; base: string; checks: BotCheckEdit[] }
    | null
  >(null);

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
      void putFile(`memory/${name.endsWith('.md') ? name : `${name}.md`}`, edit.text, null);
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
    <TextField label={f.path} hideLabel mono rows={16} bind:value={edit.text} />
    {@render actions()}
  {:else if f.tooLarge}
    <p class="muted">Too long to show here.</p>
  {:else}
    {#if f.path.endsWith('.md')}<Preview md={f.text} bare />{:else}<pre>{f.text}</pre>{/if}
    <div class="actions">
      {#if f.path !== 'bot.md'}<Button size="sm" variant="ghost" onclick={() => remove(f)}>Delete</Button>{/if}
      <Button size="sm" onclick={() => (edit = { kind: 'file', path: f.path, base: f.version, text: f.text })}
        >Edit</Button
      >
    </div>
  {/if}
{/snippet}

<svelte:element this={panel ? 'div' : 'main'} class="profile">
  <div class="column">
    {#if !panel}
      <header>
        <IconButton label="Back to the bot" icon="chevron-left" size="lg" href={href('bot', slug)} />
        <span>Back to the bot</span>
      </header>
    {/if}

    {#if !bot || !profile}
      <p class="muted">{failed || 'Loading…'}</p>
    {:else}
      <section class="who" aria-label="Bot">
        {#if bot.avatar}<img src={bot.avatar} alt="" />{:else}<span class="fallback"><Icon name="sparkle" /></span>{/if}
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
          <Button
            size="sm"
            variant="ghost"
            onclick={() => (edit = { kind: 'name', base: profile!.version, name: bot.name })}>Rename</Button
          >
        {/if}
        <p class="muted">Project: {project?.name ?? `${profile.project} (not on this machine)`}</p>
      </section>

      <section aria-labelledby="h-role">
        <h2 id="h-role">Role <small>bot.md</small></h2>
        {#if panel && !(edit?.kind === 'file' && edit.path === profile.role.path)}
          <details>
            <summary>Show</summary>
            {@render file(profile.role)}
          </details>
        {:else}
          {@render file(profile.role)}
        {/if}
      </section>

      <section aria-labelledby="h-memory">
        <h2 id="h-memory">Memory</h2>
        {#each profile.memory as f (f.path)}
          <details>
            <summary>{f.path.slice('memory/'.length)}</summary>
            {@render file(f)}
          </details>
        {:else}
          <p class="muted">Nothing yet.</p>
        {/each}
        {#if edit?.kind === 'new'}
          <TextField label="File name" mono placeholder="notes.md" bind:value={edit.name} />
          <TextField label="Text" mono rows={10} bind:value={edit.text} />
          {@render actions()}
        {:else}
          <div class="actions">
            <Button size="sm" icon="plus" onclick={() => (edit = { kind: 'new', name: '', text: '' })}>New file</Button>
          </div>
        {/if}
      </section>

      <section aria-labelledby="h-hours">
        <h2 id="h-hours">Working hours</h2>
        {#if edit?.kind === 'hours'}
          <div class="days">
            {#each WEEKDAYS as day (day)}
              <Checkbox
                label={dayName(day)}
                checked={edit.hours.days.includes(day)}
                onchange={(e) => edit?.kind === 'hours' && toggleDay(edit.hours, day, e.currentTarget.checked)}
              />
            {/each}
          </div>
          <div class="times">
            <TextField label="From" type="time" bind:value={edit.hours.from} />
            <TextField label="To" type="time" bind:value={edit.hours.to} />
          </div>
          {@render actions()}
        {:else}
          <p>{profile.hours.days.map(dayName).join(', ')} · {profile.hours.from}–{profile.hours.to}</p>
          <div class="actions">
            <Button
              size="sm"
              onclick={() => (edit = { kind: 'hours', base: profile!.version, hours: $state.snapshot(profile!.hours) })}
              >Edit hours</Button
            >
          </div>
        {/if}
      </section>

      <section aria-labelledby="h-checks">
        <h2 id="h-checks">Heartbeat checks</h2>
        {#if edit?.kind === 'checks'}
          <p class="warn">These commands run by themselves on this machine, as you, without asking.</p>
          {#each edit.checks as check, i (i)}
            <div class="check">
              <TextField label="Name" maxlength={40} bind:value={check.name} />
              <TextField label="Command" mono rows={2} bind:value={check.command} />
              <div class="actions">
                <Button size="sm" variant="ghost" onclick={() => edit?.kind === 'checks' && edit.checks.splice(i, 1)}
                  >Remove check</Button
                >
              </div>
            </div>
          {/each}
          <Button
            size="sm"
            icon="plus"
            onclick={() => edit?.kind === 'checks' && edit.checks.push({ name: '', command: '' })}>Add check</Button
          >
          {@render actions()}
        {:else}
          {#each profile.checks as check (check.name)}
            <div class="check">
              <strong>{check.name}</strong>
              <code>{check.command}</code>
              {#if check.fails}
                <p class="warn">Failed {check.fails}× in a row.</p>
              {:else if check.lines}
                <details>
                  <summary>Last output: {check.lines.length} {check.lines.length === 1 ? 'line' : 'lines'}</summary>
                  <pre>{check.lines.join('\n')}</pre>
                </details>
              {:else}
                <p class="muted">No result yet.</p>
              {/if}
            </div>
          {:else}
            <p class="muted">No checks.</p>
          {/each}
          {#if profile.checks.length}<p class="muted">Woken today: {profile.wakesToday}×</p>{/if}
          <div class="actions">
            <Button
              size="sm"
              onclick={() =>
                (edit = {
                  kind: 'checks',
                  base: profile!.version,
                  checks: profile!.checks.map(({ name, command }) => ({ name, command })),
                })}>Edit checks</Button
            >
          </div>
        {/if}
      </section>

      <section aria-labelledby="h-reports">
        <h2 id="h-reports">Recent reports</h2>
        {#each profile.reports as report (report.at)}
          <details>
            <summary>{when(report.at)}</summary>
            <!-- Plain text on purpose: it quotes what strangers wrote, so no links or images. -->
            <p class="report">{report.text}</p>
          </details>
        {:else}
          <p class="muted">None.</p>
        {/each}
      </section>
    {/if}
  </div>
</svelte:element>

<ConfirmDialog bind:confirm />

<style>
  .profile {
    height: 100%;
    max-height: 100dvh;
    overflow-y: auto;
    background: var(--bg);
  }

  .column {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    max-width: 48rem;
    margin: 0 auto;
    padding: var(--space-3) var(--space-3) var(--space-12);
  }

  header,
  .actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .actions {
    justify-content: flex-end;
  }

  .who {
    align-items: center;
    text-align: center;
  }

  .who img,
  .fallback {
    width: 8rem;
    height: 8rem;
    border-radius: var(--radius-round);
    object-fit: cover;
  }

  .fallback {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--raised);
  }

  .upload {
    color: var(--muted);
    font-size: var(--text-sm);
    text-decoration: underline;
    cursor: pointer;
  }

  .upload:focus-within {
    outline: var(--ring) solid var(--primary);
  }

  section {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
    padding: var(--space-3);
    border: var(--hairline) solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--panel);
  }

  h1,
  h2,
  p {
    margin: 0;
  }

  h2 {
    font-size: var(--text-base);
  }

  small,
  .muted {
    color: var(--muted);
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
  }

  summary {
    min-height: var(--size-control-md);
    cursor: pointer;
    overflow-wrap: anywhere;
  }

  .days,
  .times {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-3);
  }

  .check {
    display: flex;
    flex-direction: column;
    gap: var(--space-1-5);
  }

  code,
  pre {
    font-family: var(--font-mono);
    font-size: var(--text-sm);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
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
</style>
