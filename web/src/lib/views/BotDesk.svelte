<!-- A bot's desk, the right panel of its page: what waits for the user first (heartbeat report, desk.md's decisions),
     then what it works on, the sessions it started and the call-in box. -->
<script lang="ts">
  import type { BotDesk } from '../../../../shared/api.ts';
  import Button from '../components/Button/Button.svelte';
  import Preview from '../components/NotesPanel/Preview.svelte';
  import SessionRow from '../components/SessionRow/SessionRow.svelte';
  import TextField from '../components/TextField/TextField.svelte';
  import { spans } from '../draft.ts';
  import { api } from '../stores/api.ts';
  import { app, loadBots, placeRolled, readReport, rolledUp, sessionHref } from '../stores/state.svelte.ts';
  import { toast, toastError } from '../stores/toasts.svelte.ts';

  let { slug }: { slug: string } = $props();

  const bot = $derived(app.bots.find((b) => b.slug === slug));
  // What the bot's sessions started: earlier ones count too, their crew keeps running after they are closed.
  const crew = $derived.by(() => {
    const own = [...(bot?.sessionIds ?? []), ...app.sessions.filter((s) => s.bot === slug).map((s) => s.id)];
    const starters = new Set(own.map((id) => `session:${id}`));
    return placeRolled(app.sessions.filter((s) => !s.parentId && !s.bot && starters.has(s.startedBy)));
  });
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
    // Which sessions were the bot's may have changed since the page loaded the bots.
    void loadBots();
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

{#snippet part(title: string, md: string, hint?: string)}
  {#if md}
    <section class="quiet" aria-label={title}>
      <h2>{title}</h2>
      {#if hint}<p class="muted">{hint}</p>{/if}
      <Preview {md} bare />
    </section>
  {/if}
{/snippet}

<div class="desk">
  {#if bot?.report}
    {@const report = bot.report}
    <section class="card report" aria-label="Heartbeat report">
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
    <p class="muted">The desk is empty: the bot writes desk.md on its next run. Call something in below to start.</p>
  {:else}
    <section aria-label="Für dich">
      <h2 class="lead">Für dich</h2>
      {#each desk.decisions as d, n (n)}
        <article class="card decision">
          <!-- The bot may quote strangers: only http and mailto links, rendered as elements, target in the tooltip. -->
          <p class="question" id="question-{n}">
            {#each spans(d.question) as p, i (i)}{#if p.href}<a
                  href={p.href}
                  title={p.href}
                  target="_blank"
                  rel="noreferrer noopener">{p.text}</a
                >{:else}{p.text}{/if}{/each}
          </p>
          {#if d.advice}<Preview md={d.advice} bare />{/if}
          <div class="choices" role="group" aria-labelledby="question-{n}">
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
      {#if desk.notes}<div class="card"><Preview md={desk.notes} bare /></div>{/if}
      {#if !desk.decisions.length && !desk.notes}<p class="muted">Nothing to decide.</p>{/if}
    </section>
    {@render part('In Arbeit', desk.working)}
    {@render part('Vorbereitet', desk.prepared)}
  {/if}

  {#if crew.length}
    <section class="quiet" aria-label="Crew">
      <h2>Crew</h2>
      <div>
        {#each crew as s (s.id)}
          <SessionRow session={rolledUp(s)} href={sessionHref(s)} />
        {/each}
      </div>
    </section>
  {/if}
  {#if desk}{@render part('Zurufe', desk.calls, 'What you called in, and where the bot stands with it.')}{/if}

  <form onsubmit={callIn}>
    <TextField label="Zuruf" maxlength={4000} placeholder="Tell the bot something…" bind:value={text} />
    <Button variant="primary" type="submit" disabled={sending || !text.trim()}>Send</Button>
  </form>
  {#if desk?.updated}<span class="muted">Stand: {desk.updated}</span>{/if}
</div>

<style>
  .desk {
    height: 100%;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    padding: var(--space-3);
  }

  .desk > * {
    flex: none;
  }

  .choices,
  form {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .choices {
    flex-wrap: wrap;
  }

  form {
    align-items: flex-end;
  }

  form > :global(.field) {
    flex: 1 1 auto;
    min-width: 0;
  }

  h2,
  p {
    margin: 0;
  }

  h2 {
    font-size: var(--text-base);
  }

  .lead {
    font-size: var(--text-xl);
  }

  section {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
  }

  .card {
    padding: var(--space-3);
    border: var(--hairline) solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--panel);
    overflow-wrap: anywhere;
  }

  .quiet {
    padding-top: var(--space-3);
    border-top: var(--hairline) solid var(--line);
    font-size: var(--text-sm);
  }

  .quiet :global(.preview) {
    font-size: var(--text-sm);
  }

  .quiet h2 {
    font-size: var(--text-xs);
    text-transform: uppercase;
    letter-spacing: var(--tracking-label);
    color: var(--muted);
  }

  article {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  a {
    color: var(--primary);
  }

  .report,
  .decision {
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
