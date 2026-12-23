<!-- A bot's desk (#/bot/<slug>): its desk.md with decision buttons and the call-in box. The chat is one click away. -->
<script lang="ts">
  import type { BotDesk } from '../../../../shared/api.ts';
  import Button from '../components/Button/Button.svelte';
  import EmptyState from '../components/EmptyState/EmptyState.svelte';
  import Icon from '../components/Icon/Icon.svelte';
  import IconButton from '../components/IconButton/IconButton.svelte';
  import Preview from '../components/NotesPanel/Preview.svelte';
  import TextField from '../components/TextField/TextField.svelte';
  import { api } from '../stores/api.ts';
  import { href } from '../stores/router.svelte.ts';
  import { app, loadBots, openBot, readReport } from '../stores/state.svelte.ts';
  import { toast, toastError } from '../stores/toasts.svelte.ts';

  let { slug }: { slug: string } = $props();

  const bot = $derived(app.bots.find((b) => b.slug === slug));
  // undefined: not loaded yet; null: the bot has not written one.
  let desk = $state<BotDesk | null>();
  let failed = $state('');
  let text = $state('');
  let sending = $state(false);
  // Answered here; the buttons stay off until the bot takes the question off its desk.
  let answered = $state<Record<string, string>>({});

  async function load() {
    try {
      desk = (await api<{ desk: BotDesk | null }>('botDesk', { params: { slug } })).desk;
      failed = '';
    } catch (err) {
      failed = (err as Error).message;
    }
  }
  // Again when the bots change (a turn ended, a report), and now and then: an unattended run only writes files.
  $effect(() => {
    void app.bots;
    void load();
  });
  $effect(() => {
    const timer = setInterval(() => void Promise.all([load(), loadBots()]), 30_000);
    return () => clearInterval(timer);
  });

  async function tell(body: { text: string } | { question: string; choice: string }): Promise<boolean> {
    sending = true;
    try {
      await api('botTell', { params: { slug }, body });
      toast(`Sent to ${bot?.name ?? 'the bot'}`);
      return true;
    } catch (err) {
      toastError(err);
      await load();
      return false;
    } finally {
      sending = false;
    }
  }

  async function answer(question: string, choice: string) {
    if (await tell({ question, choice })) answered[question] = choice;
  }

  async function callIn(e: SubmitEvent) {
    e.preventDefault();
    if (text.trim() && (await tell({ text }))) text = '';
  }

  const when = (at: string) => new Date(at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
</script>

{#snippet part(title: string, md: string)}
  {#if md}
    <section aria-label={title}>
      <h2>{title}</h2>
      <Preview {md} bare />
    </section>
  {/if}
{/snippet}

<main class="desk">
  <div class="column">
    <header>
      <IconButton label="All bots" icon="chevron-left" size="lg" href={href('bots')} />
      {#if bot?.avatar}<img src={bot.avatar} alt="" />{:else}<Icon name="sparkle" />{/if}
      <div class="who">
        <h1>{bot?.name ?? slug}</h1>
        {#if desk?.updated}<span class="muted">Stand: {desk.updated}</span>{/if}
      </div>
      {#if bot}
        <Button size="sm" variant="ghost" onclick={() => void openBot(bot)}>Chat</Button>
        <IconButton label="Profile" icon="sliders" size="md" tone="muted" href={href('bot', slug, 'profile')} />
      {/if}
    </header>

    {#if bot?.report}
      {@const report = bot.report}
      <section class="report" aria-label="Heartbeat report">
        <h2>Report · {when(report.at)}</h2>
        <!-- Plain text on purpose: it quotes what strangers wrote, so no links or images. -->
        <p>{report.text}</p>
        <div class="choices">
          <Button size="sm" variant="primary" onclick={() => void readReport(slug, report.at)}>Got it</Button>
        </div>
      </section>
    {/if}

    {#if desk === undefined}
      <p class="muted">{failed || 'Loading…'}</p>
    {:else if desk === null}
      <EmptyState
        title="The desk is empty"
        body="The bot writes desk.md on its next run. Call something in below to start."
      />
    {:else}
      <section aria-label="Für dich">
        <h2>Für dich</h2>
        {#each desk.decisions as d (d.question)}
          <article>
            <p class="question">{d.question}</p>
            {#if d.advice}<Preview md={d.advice} bare />{/if}
            <div class="choices" role="group" aria-label={d.question}>
              {#each d.choices as choice, i (i)}
                <Button
                  size="sm"
                  variant={answered[d.question] === choice ? 'primary' : 'secondary'}
                  disabled={sending || d.question in answered}
                  onclick={() => answer(d.question, choice)}>{choice}</Button
                >
              {/each}
            </div>
          </article>
        {/each}
        {#if desk.notes}<Preview md={desk.notes} bare />{/if}
        {#if !desk.decisions.length && !desk.notes}<p class="muted">Nothing to decide.</p>{/if}
      </section>
      {@render part('Vorbereitet', desk.prepared)}
      {@render part('In Arbeit', desk.working)}
      {@render part('Zurufe', desk.calls)}
    {/if}

    <form onsubmit={callIn}>
      <TextField label="Zuruf" maxlength={4000} placeholder="Tell the bot something…" bind:value={text} />
      <Button variant="primary" type="submit" disabled={sending || !text.trim()}>Send</Button>
    </form>
  </div>
</main>

<style>
  .desk {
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
  .choices,
  form {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  img {
    width: var(--size-tile-lg);
    height: var(--size-tile-lg);
    border-radius: var(--radius-round);
    object-fit: cover;
  }

  .who {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .choices {
    flex-wrap: wrap;
  }

  form {
    align-items: flex-end;
  }

  form > :global(.field) {
    flex: 1 1 auto;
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

  article {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  article + article {
    padding-top: var(--space-3);
    border-top: var(--hairline) solid var(--line);
  }

  h1,
  h2,
  p {
    margin: 0;
  }

  h1,
  h2 {
    font-size: var(--text-base);
  }

  .report {
    border-color: var(--status-needs-you);
  }

  .report p {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .question {
    font-weight: var(--weight-semibold);
    overflow-wrap: anywhere;
  }

  .muted {
    color: var(--muted);
    font-size: var(--text-sm);
  }
</style>
