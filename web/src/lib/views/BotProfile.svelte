<!-- A bot's profile: what is in its folder, editable. Its figure on a stage in its own colour, one topic per tab.
     The page #/bot/<slug>/profile. Every field saves itself. -->
<script module lang="ts">
  /** Saves run one after the other per bot, also those still under way when its page was left. */
  const queues = new Map<string, Promise<unknown>>();
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import { Field, type FieldOptions } from '../autosave.svelte.ts';
  import { BOT_COLORS, evenedHex, pictureColor, textOn } from '../botColor.ts';
  import BotAvatar from '../components/BotAvatar/BotAvatar.svelte';
  import Linked from '../components/Linked/Linked.svelte';
  import {
    WEEKDAYS,
    type BotCheckEdit,
    type BotFile,
    type BotHours,
    type BotProfile,
    type Session,
  } from '../../../../shared/api.ts';
  import Button from '../components/Button/Button.svelte';
  import Checkbox from '../components/Checkbox/Checkbox.svelte';
  import Icon from '../components/Icon/Icon.svelte';
  import TextField from '../components/TextField/TextField.svelte';
  import { botLook, botState } from '../bots.ts';
  import ConfirmDialog, { type Confirm } from './Main/ConfirmDialog.svelte';
  import { api } from '../stores/api.ts';
  import { selectedOrigin } from '../stores/device.ts';
  import { href } from '../stores/router.svelte.ts';
  import { app, loadBots, sessionHref } from '../stores/state.svelte.ts';
  import { toast, toastError } from '../stores/toasts.svelte.ts';
  import { tabKeys } from '../tabKeys.ts';

  let { slug }: { slug: string } = $props();

  // Both pages remount for another bot or machine: what was typed here is only ever saved where it was typed.
  const id = untrack(() => slug);
  const origin = selectedOrigin();
  const earlier = queues.get(id);

  const bot = $derived(app.bots.find((b) => b.slug === id));
  const session = $derived(app.sessions.filter((s) => s.bot === id && !s.parentId && s.status !== 'exited').at(-1));
  const project = $derived(app.projects.find((p) => p.id === bot?.projectId));
  let profile = $state<BotProfile>();
  let failed = $state('');
  let confirm = $state<Confirm | null>(null);

  const TABS = [
    ['role', 'Role'],
    ['memory', 'Memory'],
    ['hours', 'Working hours'],
    ['checks', 'Heartbeat checks'],
    ['reports', 'Recent reports'],
    ['jobs', 'Jobs'],
  ] as const;
  // Only a bot with a jobs.json has the last one.
  const tabs = $derived(TABS.filter(([key]) => key !== 'jobs' || profile?.jobs));
  let tab = $state<(typeof TABS)[number][0]>('role');
  // The tabs with a text editor: it takes the height that is left.
  const fill = $derived(tab === 'role' || tab === 'memory');
  const failing = $derived(!!profile?.checks.some((c) => c.fails));

  // The stage takes the bot's colour: the picked one, else the one behind its figure.
  let sampled = $state<string>();
  const FILE_MAX = 200_000;
  const fields = new SvelteMap<string, Field<any>>();
  const nameField = $derived(fields.get('name') as Field<string> | undefined);
  const hoursField = $derived(fields.get('hours') as Field<BotHours> | undefined);
  const checksField = $derived(fields.get('checks') as Field<BotCheckEdit[]> | undefined);
  const colorField = $derived(fields.get('color') as Field<string> | undefined);
  const accent = $derived(colorField?.value ? evenedHex(colorField.value) : sampled);

  // The memory file on show, and the name of the one being created.
  let picked = $state('');
  let newName = $state<string>();
  // One that was deleted on disk under unsaved text stays listed: the text is not lost.
  const memory = $derived([
    ...new Set([
      ...(profile?.memory.map((f) => f.path) ?? []),
      ...[...fields.keys()].filter((k) => k.startsWith('file:memory/')).map((k) => k.slice('file:'.length)),
    ]),
  ]);
  const shown = $derived(memory.includes(picked) ? picked : memory[0]);

  const call = async <T = unknown,>(name: Parameters<typeof api>[0], options: Parameters<typeof api>[1] = {}) =>
    api<T>(name, { ...options, origin: await origin, params: { slug: id } });

  function queue<T>(run: () => Promise<T>): Promise<T> {
    const next = (queues.get(id) ?? Promise.resolve()).then(run);
    queues.set(
      id,
      next.catch(() => {}),
    );
    return next;
  }

  // Only the newest answer counts: an older one would hand the next save a stale base.
  let asked = 0;
  async function load() {
    await earlier;
    const n = ++asked;
    try {
      const next = await call<BotProfile>('botProfile');
      if (n !== asked) return;
      profile = next;
      take(next);
      failed = '';
    } catch (err) {
      if (n === asked) failed = (err as Error).message;
    }
  }
  // Again when the bots change (a new heartbeat report): unsaved fields keep their own value.
  $effect(() => {
    void app.bots;
    untrack(() => void load());
  });

  function field<T>(
    key: string,
    disk: T,
    options: Pick<FieldOptions<T>, 'send' | 'key' | 'invalid'> & { delay?: number },
  ) {
    const found = fields.get(key);
    if (found) found.take(disk);
    else fields.set(key, new Field(disk, { delay: 800, reload: load, queue, ...options }));
  }

  const versionOf = (path: string) =>
    (path === 'bot.md' ? profile!.role : profile!.memory.find((f) => f.path === path))?.version ?? null;

  const patch = (body: { name?: string; color?: string; hours?: BotHours; checks?: BotCheckEdit[] }) =>
    call('botSave', { body: { base: profile!.version, ...body } });

  function take(next: BotProfile) {
    field<string>('name', next.name ?? bot?.name ?? id, {
      key: (name) => name.trim(),
      invalid: (name) => (name.trim() ? '' : 'a bot needs a name'),
      send: async (name) => {
        await patch({ name: name.trim() });
        await loadBots();
      },
    });
    // Not there on a machine with an older shub.
    if (next.color !== undefined)
      field<string>('color', next.color, {
        send: async (color) => {
          await patch({ color });
          await loadBots();
        },
      });
    field<BotHours>('hours', next.hours, {
      key: ({ days, from, to }) => JSON.stringify([days, from, to]),
      invalid: ({ days, from, to }) =>
        !days.length
          ? 'pick at least one day'
          : !from || !to
            ? 'enter both times'
            : from >= to
              ? 'the start has to be before the end'
              : '',
      send: (hours) => patch({ hours }),
    });
    field<BotCheckEdit[]>(
      'checks',
      next.checks.map(({ name, command }) => ({ name, command })),
      {
        key: (checks) => JSON.stringify(checks.map((c) => [c.name.trim(), c.command.trim()])),
        invalid: (checks) =>
          checks.some((c) => !c.name.trim() || !c.command.trim())
            ? 'each check needs a name and a command'
            : new Set(checks.map((c) => c.name.trim())).size < checks.length
              ? 'two checks have the same name'
              : '',
        send: (checks) => patch({ checks }),
        // These are shell commands shub runs by itself: a half-typed one must never be saved.
        delay: 0,
      },
    );
    const files = [next.role, ...next.memory];
    for (const { path, text, tooLarge } of files) {
      if (tooLarge) continue;
      field<string>(`file:${path}`, text, {
        key: (value) => value,
        invalid: (value) => (new Blob([value]).size > FILE_MAX ? 'the text is too long' : ''),
        send: (value) => call('botFileSave', { body: { path, text: value, base: versionOf(path) } }),
      });
    }
    for (const [key, gone] of fields) {
      if (!key.startsWith('file:') || files.some((f) => `file:${f.path}` === key)) continue;
      if (gone.dirty) gone.take('');
      else fields.delete(key);
    }
  }

  /** `keepChecks`: leaves the commands, which are only saved once the user has left them. */
  const flush = (keepChecks = false) =>
    Promise.all([...fields].filter(([key]) => !(keepChecks && key === 'checks')).map(([, f]) => f.save()));
  const unsaved = () => [...fields.values()].some((f) => f.dirty);

  onDestroy(() => {
    void flush().then(() => {
      if (unsaved()) toast(`Some changes to ${nameField?.value ?? id} were not saved`, 'error');
    });
  });

  function show(next: typeof tab) {
    tab = next;
    void flush().then(load);
  }

  async function change(run: () => Promise<unknown>) {
    try {
      await queue(run);
    } catch (err) {
      toastError(err);
    }
    await Promise.all([load(), loadBots()]);
  }

  const setJobs = (action: 'on' | 'off' | 'resume', arg?: string) =>
    void change(() => call('botJobsSet', { body: { do: action, arg } }));

  const remove = (path: string) =>
    (confirm = {
      title: `Delete ${path}?`,
      body: 'The bot forgets what is in it. This cannot be undone here.',
      action: 'Delete',
      danger: true,
      run: () => {
        fields.get(`file:${path}`)?.stop();
        void change(async () => {
          const base = versionOf(path);
          if (base) await call('botFileDelete', { query: { path, base } });
          fields.delete(`file:${path}`);
        });
      },
    });

  function create(event: SubmitEvent) {
    event.preventDefault();
    const name = newName?.trim();
    if (!name) return;
    const path = `memory/${name.endsWith('.md') ? name : `${name}.md`}`;
    void change(async () => {
      await call('botFileSave', { body: { path, text: '', base: null } });
      picked = path;
      newName = undefined;
    });
  }

  function upload(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > 256 * 1024) return void toast('An avatar has at most 256 KB', 'error');
    void change(() => call('botAvatar', { body: file }));
  }

  function pick(f: Field<string>, color: string) {
    f.value = color;
    f.typed();
    void f.save();
  }

  /** Stops its chat's Claude; the conversation stays and "Wake" resumes it. */
  async function sleep(sessionId: string) {
    try {
      await api('sessionPause', { params: { id: sessionId } });
    } catch (err) {
      toastError(err);
    }
  }

  const dayName = (day: string) => day[0].toUpperCase() + day.slice(1);

  function toggleDay(hours: BotHours, day: BotHours['days'][number], on: boolean) {
    hours.days = WEEKDAYS.filter((d) => (d === day ? on : hours.days.includes(d)));
  }

  const when = (at: string) => new Date(at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
</script>

<!-- What happened to a field: nothing to press unless the disk changed under it. -->
{#snippet note(f: Field<any>)}
  <div class="note" role={f.error || f.theirs ? 'alert' : 'status'}>
    {#if f.theirs}
      <span class="warn">Changed on disk meanwhile. Yours is not saved.</span>
      <Button size="sm" onclick={() => f.takeTheirs()}>Load the file's version</Button>
      <Button size="sm" variant="ghost" onclick={() => f.keepMine()}>Overwrite with mine</Button>
    {:else if f.error || f.hint}
      <span class="warn">Not saved: {f.error || f.hint}</span>
    {:else if f.saving}
      <span class="muted">Saving…</span>
    {:else if f.saved}
      <span class="muted">Saved</span>
    {/if}
  </div>
{/snippet}

{#snippet file(path: string)}
  {@const f = fields.get(`file:${path}`) as Field<string> | undefined}
  {#if f}
    <div class="group" oninput={() => f.typed()} onfocusout={() => void f.save()}>
      <TextField label={path} mono rows={16} bind:value={f.value} />
      {@render note(f)}
    </div>
    {#if path !== 'bot.md'}
      <div class="actions"><Button size="sm" variant="ghost" onclick={() => remove(path)}>Delete</Button></div>
    {/if}
  {:else}
    <span class="path">{path}</span>
    <p class="muted">Too long to show here.</p>
  {/if}
{/snippet}

{#snippet more(summary: string)}
  <summary><span>{summary}</span><span class="chevron"><Icon name="chevron-right" /></span></summary>
{/snippet}

<main class="profile nav-page">
  <div class="layout page">
    <div class="stage" style:--accent={accent}>
      <nav class="links">
        <a class="back" href={href('bot', slug)}><Icon name="chevron-left" />Back to the bot</a>
        {#if session}<a class="back" href={sessionHref(session)}>Open session</a>{/if}
      </nav>
      {#if bot && profile}
        <section class="who" aria-label="Bot">
          <BotAvatar
            {bot}
            badge
            look={botLook(bot, app.sessions)}
            onload={(e) => (sampled = pictureColor(e.currentTarget as HTMLImageElement))}
          />
          <label class="upload">
            Change picture
            <input
              type="file"
              class="visually-hidden"
              accept="image/svg+xml,image/png,image/jpeg,image/webp"
              onchange={(e) => upload(e.currentTarget)}
            />
          </label>
          {#if nameField}
            <div class="group" oninput={() => nameField.typed()} onfocusout={() => void nameField.save()}>
              <!-- svelte-ignore a11y_missing_content (the input's value is the heading) -->
              <h1>
                <input
                  class="name"
                  aria-label="Name"
                  maxlength="40"
                  bind:value={nameField.value}
                  onkeydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                />
              </h1>
              {@render note(nameField)}
            </div>
          {/if}
          {#if colorField}
            <div class="group" onfocusout={() => void colorField.save()}>
              <div class="swatches" role="group" aria-label="Colour">
                <button
                  type="button"
                  class="from-picture"
                  aria-pressed={!colorField.value}
                  onclick={() => pick(colorField, '')}>Auto</button
                >
                {#each BOT_COLORS as [label, color] (color)}
                  <button
                    type="button"
                    class="swatch"
                    style:background={color}
                    aria-label={label}
                    aria-pressed={colorField.value === color}
                    onclick={() => pick(colorField, color)}
                  ></button>
                {/each}
                <span class="custom" style:color={textOn(colorField.value || sampled || '#000000')}>
                  <input
                    type="color"
                    class="swatch"
                    aria-label="Own colour"
                    aria-pressed={!!colorField.value && !BOT_COLORS.some(([, c]) => c === colorField.value)}
                    value={colorField.value || sampled}
                    oninput={(e) => {
                      colorField.value = e.currentTarget.value;
                      colorField.typed();
                    }}
                  />
                </span>
              </div>
              {@render note(colorField)}
            </div>
          {/if}
          {#if session && session.status !== 'paused'}
            <Button size="sm" variant="ghost" onclick={() => sleep(session.id)}>Put to sleep</Button>
          {/if}
          <p>Project: <span class="mono">{project?.name ?? `${profile.project} (not on this machine)`}</span></p>
        </section>
      {/if}
    </div>

    <div class="content" class:fill>
      {#if !bot || !profile}
        <p class="muted pane">{failed || 'Loading…'}</p>
      {:else}
        <div class="tabs" role="tablist" tabindex="-1" aria-label="Profile" onkeydown={tabKeys}>
          {#each tabs as [key, label] (key)}
            <button
              type="button"
              role="tab"
              id="tab-{key}"
              aria-selected={tab === key}
              aria-controls="pane-profile"
              tabindex={tab === key ? 0 : -1}
              aria-label={key === 'checks' && failing ? `${label}, a check is failing` : undefined}
              onclick={() => show(key)}
            >
              {label}
              {#if key === 'checks' && failing}<span class="lamp bad" aria-hidden="true"></span>{/if}
            </button>
          {/each}
        </div>

        <div class="pane" class:fill role="tabpanel" id="pane-profile" aria-labelledby="tab-{tab}">
          {#if tab === 'role'}
            {@render file('bot.md')}
          {:else if tab === 'memory'}
            <div class="memory">
              <div class="files">
                {#each memory as path (path)}
                  <button type="button" aria-current={shown === path} onclick={() => (picked = path)}
                    >{path.slice('memory/'.length)}</button
                  >
                {/each}
                <Button size="sm" icon="plus" onclick={() => (newName ??= '')}>New file</Button>
              </div>
              <div class="reader">
                {#if newName !== undefined}
                  <form class="row" onsubmit={create}>
                    <TextField label="File name" mono placeholder="notes.md" bind:value={newName} />
                    <Button size="sm" type="submit" disabled={!newName.trim()}>Create</Button>
                  </form>
                {/if}
                {#if shown}
                  {#key shown}{@render file(shown)}{/key}
                {:else}
                  <p class="muted">Nothing yet.</p>
                {/if}
              </div>
            </div>
          {:else if tab === 'hours' && hoursField}
            <div class="group" oninput={() => hoursField.typed()} onfocusout={() => void hoursField.save()}>
              <div class="row">
                {#each WEEKDAYS as day (day)}
                  <Checkbox
                    label={dayName(day)}
                    checked={hoursField.value.days.includes(day)}
                    onchange={(e) => toggleDay(hoursField.value, day, e.currentTarget.checked)}
                  />
                {/each}
              </div>
              <div class="row">
                <TextField label="From" type="time" bind:value={hoursField.value.from} />
                <TextField label="To" type="time" bind:value={hoursField.value.to} />
              </div>
              {@render note(hoursField)}
            </div>
          {:else if tab === 'checks' && checksField}
            <p class="warn">
              These commands run by themselves on this machine, as you, without asking. A change is saved when you leave
              the field.
            </p>
            <!-- Leaving the window (to copy a command) is not leaving the field. -->
            <div
              class="group"
              oninput={() => checksField.typed()}
              onfocusout={() => document.hasFocus() && void checksField.save()}
            >
              <div class="list">
                {#each checksField.value as check, i (i)}
                  {@const run = profile.checks.find((c) => c.name === check.name)}
                  <div class="check">
                    <strong
                      ><span class="lamp" class:ok={run && !run.fails && run.lines} class:bad={run?.fails}
                      ></span>{check.name || 'New check'}</strong
                    >
                    <TextField label="Name" maxlength={40} bind:value={check.name} />
                    <TextField label="Command" mono rows={2} maxlength={2000} bind:value={check.command} />
                    {#if run?.fails}
                      <p class="warn">Failed {run.fails}× in a row.</p>
                    {:else if run?.lines}
                      <details>
                        {@render more(`Last output: ${run.lines.length} ${run.lines.length === 1 ? 'line' : 'lines'}`)}
                        <pre>{run.lines.join('\n')}</pre>
                      </details>
                    {:else}
                      <p class="muted">No result yet.</p>
                    {/if}
                    <div class="actions">
                      <Button
                        size="sm"
                        variant="ghost"
                        onclick={() => {
                          checksField.value.splice(i, 1);
                          void checksField.save();
                        }}>Remove check</Button
                      >
                    </div>
                  </div>
                {:else}
                  <p class="muted">No checks.</p>
                {/each}
              </div>
              {#if checksField.value.length < 20}
                <div class="row">
                  <Button size="sm" icon="plus" onclick={() => checksField.value.push({ name: '', command: '' })}
                    >Add check</Button
                  >
                </div>
              {/if}
              {@render note(checksField)}
            </div>
            {#if profile.checks.length}<p class="muted">Woken today: {profile.wakesToday}×</p>{/if}
          {:else if tab === 'jobs' && profile.jobs}
            {@const jobs = profile.jobs}
            <p class="warn">
              With jobs on, this bot runs the actions in jobs.json by itself in its working hours, without asking.
            </p>
            {#if jobs.error}<p class="warn" role="alert">{jobs.error}</p>{/if}
            <Checkbox
              label="Jobs on"
              checked={jobs.on}
              onchange={(e) => setJobs(e.currentTarget.checked ? 'on' : 'off')}
            />
            {#if jobs.changed}
              <p class="warn" role="alert">
                jobs.json, jobs/ or checks/ changed: nothing starts until you agree again.
              </p>
              <div class="row"><Button size="sm" onclick={() => setJobs('on')}>Switch on again</Button></div>
            {/if}
            <p class="muted">Actions: {jobs.actions.join(', ') || 'none'}</p>
            <div class="list">
              {#each jobs.running as run (run.lock)}
                <p>{run.held ? 'Held' : 'Running'}: <span class="mono">{run.action} {run.lock}</span></p>
              {:else}
                <p class="muted">Nothing running.</p>
              {/each}
              {#each jobs.paused as lock (lock)}
                <div class="row">
                  <span>Paused: <span class="mono">{lock}</span></span>
                  <Button size="sm" variant="ghost" onclick={() => setJobs('resume', lock)}>Resume</Button>
                </div>
              {/each}
            </div>
            {#if jobs.closed?.length}
              <p class="muted">Questions the bot closed itself:</p>
              <div class="list">
                {#each jobs.closed as c (c.key + c.at)}
                  <details>
                    {@render more(when(c.at))}
                    <!-- The question may quote strangers: verbatim, http(s) links only. -->
                    <p class="report"><Linked text={c.text} /></p>
                    <p>Reason: <Linked text={c.reason} /></p>
                  </details>
                {/each}
              </div>
            {/if}
          {:else}
            <div class="list">
              {#each profile.reports as report (report.at)}
                <details>
                  {@render more(when(report.at))}
                  <!-- It quotes what strangers wrote: verbatim, http(s) links only, no images. -->
                  <p class="report"><Linked text={report.text} /></p>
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
</main>

<ConfirmDialog bind:confirm />

<svelte:window
  onpagehide={() => void flush(true)}
  onbeforeunload={(e) => {
    if (!unsaved()) return;
    void flush(true);
    e.preventDefault();
  }}
/>
<svelte:document onvisibilitychange={() => document.hidden && void flush(true)} />

<style>
  .profile {
    height: 100%;
    max-height: 100dvh;
    overflow-y: auto;
    background: var(--bg);
    container-type: inline-size;
  }

  /* The header stays where it is on every tab: a scrollbar that comes and goes would shift it sideways... */
  .page {
    height: 100%;
    overflow-y: auto;
    scrollbar-gutter: stable;
  }

  .page > * {
    flex-shrink: 0;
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

  .links {
    display: flex;
    justify-content: space-between;
    align-self: stretch;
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
    --bot-size: var(--size-figure);

    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    min-width: 0;
  }

  .who :global(.bot-avatar) {
    filter: drop-shadow(0 var(--space-3) var(--space-4) var(--shadow));
  }

  .swatches {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: var(--space-2);
  }

  .swatch,
  .from-picture {
    height: var(--size-control-md);
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-xl);
    cursor: pointer;
  }

  .swatch {
    width: var(--size-control-md);
    padding: 0;
  }

  /* The browser's own picker box filled edge to edge, so it is as round as the presets; the plus says "your own". */
  input.swatch {
    overflow: hidden;
    appearance: none;
    background: none;
  }

  input.swatch::-webkit-color-swatch-wrapper {
    padding: 0;
  }

  input.swatch::-webkit-color-swatch {
    border: 0;
    border-radius: inherit;
  }

  input.swatch::-moz-color-swatch {
    border: 0;
    border-radius: inherit;
  }

  .custom {
    position: relative;
    display: inline-flex;
  }

  .custom::after {
    content: '+';
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    pointer-events: none;
  }

  .from-picture {
    padding: 0 var(--space-2);
    background: none;
    color: inherit;
    font-size: var(--text-sm);
  }

  .swatches [aria-pressed='true'] {
    outline: var(--ring) solid var(--primary);
    outline-offset: var(--space-0-5);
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

  .name {
    width: 100%;
    padding: 0;
    border: 0;
    border-bottom: var(--hairline) solid transparent;
    background: none;
    color: inherit;
    font: inherit;
    letter-spacing: inherit;
    text-align: center;
    text-overflow: ellipsis;
  }

  .name:hover,
  .name:focus {
    border-bottom-color: var(--line-strong);
  }

  /* Always as high as one line of text, so "Saved" moves nothing. */
  .note {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    min-height: calc(var(--text-sm) * 1.5);
    font-size: var(--text-sm);
  }

  p {
    margin: 0;
  }

  /* ...and a short tab would pull a scrolled page back down, so every tab is at least a screen high. */
  .content {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 100dvh;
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
  .list,
  .group {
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
    grid-template-rows: auto 1fr;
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

  .who > .group {
    align-items: center;
    width: 100%;
    gap: var(--space-1);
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
  pre {
    font-family: var(--font-mono);
    overflow-wrap: anywhere;
  }

  pre {
    font-size: var(--text-sm);
    white-space: pre-wrap;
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
      overflow: hidden;
      scrollbar-gutter: auto;
      grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
      grid-template-rows: minmax(0, 1fr);
      height: 100%;
    }

    .page .stage {
      position: relative;
      justify-content: center;
      overflow-y: auto;
    }

    .page .links {
      position: absolute;
      top: var(--space-4);
      right: var(--space-5);
      left: var(--space-5);
    }

    .page .who {
      --bot-size: var(--size-figure-lg);
    }

    .page .content,
    .page .content.fill {
      min-height: 0;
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
      grid-template-rows: auto;
    }

    .page .files {
      max-height: none;
    }
  }

  /* An editor tab is exactly as high as the room there is, so the header stays in view and the text scrolls
     inside. Where less than the editor's minimum is left, the page scrolls. */
  .content.fill {
    flex: 1 0 auto;
    min-height: 0;
  }

  .pane.fill,
  .fill .memory,
  .fill .reader,
  .fill .group,
  .fill .group :global(.field) {
    flex: 1 0 auto;
  }

  .profile .pane.fill {
    padding-bottom: var(--space-4);
  }

  .fill .group :global(textarea) {
    flex: 1 0 12rem;
    resize: none;
  }
</style>
