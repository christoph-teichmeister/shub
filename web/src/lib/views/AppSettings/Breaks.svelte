<script lang="ts">
  // Settings area Breaks: when shub locks the screen. The server measures (server/breaks); this edits the limits.
  import { onMount } from 'svelte';
  import type { BreaksSettings, Config } from '../../../../../shared/api.ts';
  import Button from '../../components/Button/Button.svelte';
  import Checkbox from '../../components/Checkbox/Checkbox.svelte';
  import Section from '../../components/Section/Section.svelte';
  import TextField from '../../components/TextField/TextField.svelte';
  import { api } from '../../stores/api.ts';
  import { app, loadBreaks, loadConfig } from '../../stores/state.svelte.ts';
  import { toastError } from '../../stores/toasts.svelte.ts';

  const settings = $derived(app.breaks?.settings ?? app.config?.breaks);
  const load = $derived(app.breaks?.load);

  async function save(patch: Partial<BreaksSettings>) {
    const config = await api<Config>('settings', { body: { breaks: patch } }).catch(toastError);
    if (config) app.config = config;
    else void loadConfig();
    void loadBreaks();
  }

  const FIELDS = [
    { key: 'sessions', label: 'Sessions at once', hint: 'Claude sessions working or waiting for you.' },
    { key: 'decisionsPerHour', label: 'Decisions per hour', hint: 'Permission prompts you answered in the last hour.' },
    {
      key: 'streakMinutes',
      label: 'Minutes without a pause',
      hint: 'Time at the screen without a 5 minute gap. Desktop and phone count.',
    },
  ] as const;

  onMount(() => void loadBreaks());
</script>

<div class="card">
  <Section
    title="Break lock"
    description="Reaching any one limit locks the screen for 15 minutes. Sessions keep running and notifications stay quiet. Override ends the lock and snoozes it for 20 minutes."
  >
    <Checkbox
      label="Lock the screen when I overdo it"
      checked={!!settings?.enabled}
      onchange={(e) => void save({ enabled: e.currentTarget.checked })}
    />
  </Section>
</div>
<div class="card">
  <Section title="Limits" description="One reached limit is enough.">
    <div class="fields">
      {#each FIELDS as f (f.key)}
        <TextField
          label={f.label}
          hint={f.hint}
          type="number"
          min="1"
          value={settings?.[f.key] ?? ''}
          onchange={(e) => {
            const n = Number(e.currentTarget.value);
            if (Number.isInteger(n) && n >= 1) void save({ [f.key]: n });
            else e.currentTarget.value = String(settings?.[f.key] ?? '');
          }}
        />
      {/each}
    </div>
    {#if load}
      <p class="muted small">
        Right now: {load.sessions} sessions, {load.decisions} decisions in the last hour, {load.minutes} min without a pause.
      </p>
    {/if}
  </Section>
</div>
<div class="card">
  <Section title="Take a break now" description="Starts the 15 minute lock right away, whatever the limits say.">
    <Button onclick={() => void api('breakStart').then(loadBreaks, toastError)}>Start a break</Button>
  </Section>
</div>

<style>
  .card {
    padding: var(--space-4) var(--space-5);
    border: var(--hairline) solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--panel);
  }

  .fields {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
    gap: var(--space-3);
  }
</style>
