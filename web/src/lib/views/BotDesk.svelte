<!-- A bot's desk, the right panel of its page: the heartbeat report, then a pixel desk with three paper trays for
     what desk.md holds (parked there, nothing waits on it), then the sessions it started. -->
<script lang="ts">
  import type { BotDesk } from '../../../../shared/api.ts';
  import { DESK_RUNS, type DeskRun } from '../../../../shared/chat.ts';
  import BotAvatar from '../components/BotAvatar/BotAvatar.svelte';
  import Button from '../components/Button/Button.svelte';
  import Linked from '../components/Linked/Linked.svelte';
  import Preview from '../components/NotesPanel/Preview.svelte';
  import SessionRow from '../components/SessionRow/SessionRow.svelte';
  import { spans } from '../draft.ts';
  import { api } from '../stores/api.ts';
  import {
    app,
    botSession,
    loadBots,
    placeRolled,
    readReport,
    resumeRefused,
    rolledUp,
    sessionHref,
    ui,
  } from '../stores/state.svelte.ts';
  import { toast, toastError } from '../stores/toasts.svelte.ts';

  // onchat: the answer comes in the chat, so whatever covers it has to go.
  let { slug, onchat }: { slug: string; onchat?: () => void } = $props();

  const bot = $derived(app.bots.find((b) => b.slug === slug));
  /** Its chat is on another machine: whatever would be typed into it is off. */
  const away = $derived(!!bot?.runsOn);
  // What the bot's sessions started: earlier ones count too, their crew keeps running after they are closed.
  const crew = $derived.by(() => {
    const own = [...(bot?.sessionIds ?? []), ...app.sessions.filter((s) => s.bot === slug).map((s) => s.id)];
    const starters = new Set(own.map((id) => `session:${id}`));
    return placeRolled(app.sessions.filter((s) => !s.parentId && !s.bot && starters.has(s.startedBy)));
  });
  // undefined: not loaded yet; null: the bot has not written one.
  let desk = $state<BotDesk | null>();
  let failed = $state('');
  let sending = $state(false);
  // Answered here; the buttons stay off until the bot takes the entry off its desk.
  let answered = $state<Record<string, string>>({});
  let done = $state<Record<string, boolean>>({});
  // What is being typed under a question, by question: a reload of the desk keeps it.
  let drafts = $state<Record<string, string>>({});
  let tray = $state<'mine' | 'work' | 'ready'>('mine');
  // A to-do of the user's own, not filed yet.
  let added = $state({ text: '', note: '' });

  // The list items of a section; plain text counts as one.
  const count = (md: string) => (md ? md.match(/^([-*]|\d+\.)\s/gm)?.length || 1 : 0);
  const todos = $derived(desk?.todos ?? []);
  const asks = $derived(desk?.asks ?? []);
  const health = $derived(desk?.health ?? []);
  const open = $derived(
    (desk?.decisions.length ?? 0) + asks.length + health.length + todos.filter((t) => !t.later).length,
  );
  const trays = $derived([
    { id: 'mine', name: 'For you', count: open },
    { id: 'work', name: 'Doing', count: count(desk?.working ?? '') },
    { id: 'ready', name: 'Ready', count: count(desk?.prepared ?? '') },
  ] as const);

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

  async function tell(body: Record<string, string>, sent?: () => void) {
    sending = true;
    try {
      await api('botTell', { params: { slug }, body });
      if (sent) toast(`Sent to ${bot?.name ?? 'the bot'}`);
      sent?.();
      if (!sent) await load();
    } catch (err) {
      // A newer chat elsewhere: the page offers to take that one over, not to resume ours.
      resumeRefused(err, bot?.elsewhere ? undefined : botSession(slug));
      await load();
    } finally {
      sending = false;
    }
  }
  const answer = (question: string, choice: string) => tell({ question, choice }, () => (answered[question] = choice));
  function answerOwn(e: SubmitEvent, question: string) {
    e.preventDefault();
    const own = drafts[question]?.trim();
    if (own && !sending) void tell({ question, answer: own }, () => (answered[question] = own));
  }
  // The user's own goes off the desk at once, nothing is sent.
  const finish = (todo: string, mine?: boolean) =>
    tell({ todo, choice: 'done' }, mine ? undefined : () => (done[todo] = true));
  async function file(e: SubmitEvent) {
    e.preventDefault();
    if (!added.text.trim() || sending) return;
    sending = true;
    try {
      await api('botTell', { params: { slug }, body: { add: added.text, note: added.note } });
      added = { text: '', note: '' };
      await load();
    } catch (err) {
      toastError(err);
    } finally {
      sending = false;
    }
  }
  const explain = (card: { question: string } | { todo: string }) =>
    tell({ ...card, choice: 'explain' }, () => onchat?.());
  const park = (todo: string, choice: 'later' | 'back') => tell({ todo, choice });
  const settle = (ask: string) => tell({ ask, choice: 'done' });
  const explainAsk = (ask: string) => tell({ ask, choice: 'explain' }, () => onchat?.());

  let running = $state(false);
  /** One of the two fixed requests into the chat; the server wakes a sleeping bot for it. */
  async function run(which: DeskRun) {
    running = true;
    try {
      await api('botTell', { params: { slug }, body: { run: which } });
      toast(`Sent to ${bot?.name ?? 'the bot'}`);
      onchat?.();
      await loadBots();
    } catch (err) {
      resumeRefused(err, bot?.elsewhere ? undefined : botSession(slug));
    }
    running = false;
  }

  const when = (at: string) => new Date(at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
</script>

{#snippet text(md: string)}
  {#each spans(md) as p, i (i)}{#if p.href}<a href={p.href} title={p.href} target="_blank" rel="noreferrer noopener"
        >{p.text}</a
      >{:else}{p.text}{/if}{/each}
{/snippet}

{#snippet part(title: string, lead: string, md: string, empty: string)}
  <section aria-label={title}>
    <h2>{lead}</h2>
    {#if md}<div class="box"><Preview {md} bare /></div>{:else}<p class="muted">{empty}</p>{/if}
  </section>
{/snippet}

{#snippet addTodo()}
  <form class="add" aria-label="New to-do" onsubmit={file}>
    <div class="own">
      <input
        aria-label="New to-do"
        placeholder="Add a to-do…"
        maxlength="500"
        autocomplete="off"
        enterkeyhint="send"
        bind:value={added.text}
      />
      <Button type="submit" size="sm" disabled={sending || !added.text.trim()}>Add</Button>
    </div>
    {#if added.text || added.note}
      <textarea aria-label="Note" placeholder="Note (optional)" rows="2" maxlength="2000" bind:value={added.note}
      ></textarea>
    {/if}
  </form>
{/snippet}

<div class="desk">
  {#if bot?.report}
    {@const report = bot.report}
    <section class="box report" aria-label="Heartbeat report">
      <h2>Report · {when(report.at)}</h2>
      <!-- It quotes what strangers wrote: verbatim, http(s) links only, no images. -->
      <p><Linked text={report.text} /></p>
      <div class="choices">
        <Button size="sm" variant="primary" onclick={() => void readReport(slug, report.at)}>Got it</Button>
      </div>
    </section>
  {/if}

  {#if desk === undefined}
    <p class="muted">{failed || 'Loading…'}</p>
  {:else if desk === null}
    <p class="muted">The desk is empty: the bot writes desk.md on its next run. Ask for one in the chat to start.</p>
    {@render addTodo()}
  {:else}
    <div class="stage">
      <BotAvatar {bot} />
      <p class="bubble">{open ? 'Nothing is blocked. The slips can wait.' : 'All filed. Nothing is waiting.'}</p>
      <div class="table" role="group" aria-label="Trays">
        {#each trays as t (t.id)}
          <button type="button" class="tray" aria-pressed={tray === t.id} onclick={() => (tray = t.id)}>
            <span class="stack" aria-hidden="true">
              {#each { length: Math.min(t.count, 4) }, i (i)}<span class="sheet"></span>{/each}
            </span>
            <span class="tag">{t.name} · {t.count}</span>
          </button>
        {/each}
      </div>
    </div>

    {#if tray === 'mine'}
      <section aria-label="For you">
        {#if asks.length}<h2>Questions from jobs</h2>{/if}
        {#each asks as a, n (a.key)}
          <article class="box">
            <p class="title" id="ask-{n}">{@render text(a.text)}</p>
            {#if a.url}<a href={a.url} title={a.url} target="_blank" rel="noreferrer noopener">Open</a>{/if}
            <div class="choices" role="group" aria-labelledby="ask-{n}">
              {#if a.from === 'run'}
                <Button size="sm" disabled={sending} onclick={() => settle(a.key)}>Done</Button>
              {/if}
              <Button size="sm" variant="ghost" disabled={sending || away} onclick={() => explainAsk(a.key)}
                >Explain</Button
              >
            </div>
          </article>
        {/each}
        {#if desk.decisions.length}<h2>Decide when you have time</h2>{/if}
        {#each desk.decisions as d, n (n)}
          <article class="box">
            <!-- The bot may quote strangers: only http and mailto links, rendered as elements, target in the tooltip. -->
            <p class="title" id="question-{n}">{@render text(d.question)}</p>
            {#if d.advice}<Preview md={d.advice} bare />{/if}
            <div class="choices" role="group" aria-labelledby="question-{n}">
              {#each d.choices as choice, i (i)}
                <Button
                  size="sm"
                  variant={answered[d.question] === choice ? 'primary' : 'secondary'}
                  disabled={sending || away || d.question in answered}
                  onclick={() => answer(d.question, choice)}>{choice}</Button
                >
              {/each}
              <Button
                size="sm"
                variant="ghost"
                disabled={sending || away}
                onclick={() => explain({ question: d.question })}
              >
                Explain
              </Button>
            </div>
            {#if !(d.question in answered)}
              <form class="own" onsubmit={(e) => answerOwn(e, d.question)}>
                <input
                  aria-label="Your own answer to: {d.question}"
                  placeholder="Your own answer…"
                  maxlength="4000"
                  autocomplete="off"
                  bind:value={drafts[d.question]}
                />
                <Button type="submit" size="sm" disabled={sending || away || !drafts[d.question]?.trim()}>Send</Button>
              </form>
            {/if}
          </article>
        {/each}
        {#if health.length}<h2 lang="de">Zu tun</h2>{/if}
        {#each health as h (h.text)}
          <article class="box" lang="de">
            <p class="title"><Linked text={h.text} /></p>
            <p><Linked text={h.note} /></p>
          </article>
        {/each}
        <h2>For you to do</h2>
        {@render addTodo()}
        {#each todos as t, n (n)}
          <article class="box" class:later={t.later}>
            <p class="title" id="todo-{n}">{@render text(t.text)}</p>
            {#if t.note}<Preview md={t.note} bare />{/if}
            <div class="choices" role="group" aria-labelledby="todo-{n}">
              {#if t.later}
                <span class="muted">Put off</span>
                <Button size="sm" variant="ghost" disabled={sending} onclick={() => park(t.text, 'back')}>
                  Bring back
                </Button>
              {:else}
                <Button
                  size="sm"
                  disabled={sending || done[t.text] || (away && !t.mine)}
                  onclick={() => finish(t.text, t.mine)}>Done</Button
                >
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={sending || done[t.text]}
                  onclick={() => park(t.text, 'later')}>Later</Button
                >
              {/if}
              {#if t.mine}
                <span class="muted">Yours</span>
              {:else}
                <Button size="sm" variant="ghost" disabled={sending || away} onclick={() => explain({ todo: t.text })}>
                  Explain
                </Button>
              {/if}
            </div>
          </article>
        {/each}
        {#if desk.notes}<div class="box"><Preview md={desk.notes} bare /></div>{/if}
        {#if !desk.decisions.length && !asks.length && !health.length && !todos.length && !desk.notes}<p class="muted">
            Nothing for you.
          </p>{/if}
      </section>
    {:else if tray === 'work'}
      {@render part(
        'In progress',
        `${bot?.name ?? 'The bot'} is working on this. Nothing for you to do.`,
        desk.working,
        'Nothing in progress.',
      )}
    {:else}
      {@render part('Prepared', 'Prepared for you to look at', desk.prepared, 'Nothing prepared yet.')}
    {/if}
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
  {#if desk?.updated}<span class="muted">Updated: {desk.updated}</span>{/if}
</div>
<!-- Outside the scroller: always in sight, and it covers no entry. -->
{#if bot}
  <div class="runs">
    {#each Object.entries(DESK_RUNS) as [id, r] (id)}
      <Button size={ui.phone ? 'md' : 'sm'} disabled={running || away} onclick={() => run(id as DeskRun)}
        >{r.label}</Button
      >
    {/each}
  </div>
{/if}

<style>
  .desk {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    padding: var(--space-3);
  }

  .desk > * {
    flex: none;
  }

  .runs {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: var(--space-2);
    padding: var(--space-1-5) var(--space-3);
    padding-bottom: max(var(--space-1-5), env(safe-area-inset-bottom));
    border-top: var(--hairline) solid var(--line);
  }

  .choices {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
  }

  /* A choice can be a whole sentence; corners are square, like everything on the desk. */
  .choices :global(button) {
    height: auto;
    min-height: var(--size-touch);
    border-radius: 0;
    white-space: normal;
    text-align: left;
  }

  .add {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .own {
    display: flex;
    gap: var(--space-2);
  }

  /* Square like the buttons. */
  .own input {
    flex: 1 1 auto;
    min-width: 0;
  }

  .own input,
  .add textarea {
    min-height: var(--size-touch);
    padding: 0 var(--space-2);
    border: var(--hairline) solid var(--line-strong);
    border-radius: 0;
    background: var(--bg);
    color: var(--fg);
    font-size: var(--text-base);
  }

  .add textarea {
    padding: var(--space-2);
    font-family: inherit;
    resize: vertical;
  }

  .own :global(button) {
    height: auto;
    border-radius: 0;
  }

  h2,
  p {
    margin: 0;
  }

  h2 {
    font-size: var(--text-xs);
    text-transform: uppercase;
    letter-spacing: var(--tracking-label);
    color: var(--muted);
  }

  section {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    min-width: 0;
  }

  /* The head stays flat: the figure stands beside its bubble and trays, not above them. */
  .stage {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: end;
    column-gap: var(--space-1);
    padding: var(--space-1-5) var(--space-1) 0 var(--space-1-5);
    background: var(--raised);

    /* Twice the portrait's 32 cells, and square: the desk has no round corners. */
    --bot-size: calc(2 * var(--size-tile-lg));
  }

  .stage :global(.bot-avatar) {
    grid-row: 1 / span 2;
    align-self: center;
    margin-bottom: var(--space-2);
  }

  .stage :global(.face) {
    border-radius: 0;
  }

  .bubble {
    justify-self: start;
    margin-bottom: var(--space-1-5);
    padding: var(--space-0-5) var(--space-1-5);
    background: var(--fg);
    color: var(--bg);
    box-shadow: var(--pixel) var(--pixel) 0 var(--primary);
    font-size: var(--text-sm);
  }

  .table {
    display: flex;
    gap: var(--space-0-5);
    padding: var(--space-0-5) 0 0;
    background: var(--desk-wood);
    border-top: var(--space-1) solid var(--desk-wood-light);
    border-bottom: var(--space-1-5) solid var(--desk-wood-dark);
  }

  .tray {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-end;
    min-width: 0;
    min-height: var(--size-touch);
    padding: 0;
    border: var(--space-0-5) dashed transparent;
    background: none;
    cursor: pointer;
  }

  .tray[aria-pressed='true'] {
    border-color: var(--on-stage);
  }

  /* Pages lying on each other, seen from the front: every further one peeks out up and to the right. */
  .stack {
    display: grid;
    place-items: end center;
    min-height: var(--space-6);
    transition: translate var(--duration-fast) var(--ease-standard);
  }

  .tray:is(:hover, :focus-visible) .stack {
    translate: 0 calc(-1 * var(--space-0-5));
  }

  .sheet {
    grid-area: 1 / 1;
    width: var(--space-5);
    height: var(--space-5);
    padding: var(--space-1) var(--space-0-5);
    border: var(--hairline) solid var(--desk-wood-dark);

    /* The lines of writing, inside the margins. */
    background:
      repeating-linear-gradient(var(--desk-ink) 0 var(--space-0-5), transparent 0 var(--space-1)) content-box,
      var(--desk-paper);
  }

  .sheet:nth-child(2) {
    translate: var(--space-0-5) calc(-1 * var(--space-0-5));
  }

  .sheet:nth-child(3) {
    translate: var(--space-1) calc(-1 * var(--space-1));
  }

  .sheet:nth-child(4) {
    translate: var(--space-1-5) calc(-1 * var(--space-1-5));
  }

  .tag {
    max-width: 100%;
    margin-top: var(--space-0-5);
    padding: 0 var(--space-0-5);
    background: var(--brand-on-tile);
    color: var(--on-stage);
    font-size: var(--text-xs);
    white-space: nowrap;
    font-weight: var(--weight-semibold);
  }

  /* A slip on the desk, not the chat's question: neutral, square, with a hard pixel shadow. */
  .box {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    border: var(--pixel) solid var(--line-strong);
    background: var(--panel);
    box-shadow: var(--pixel) var(--pixel) 0 var(--shadow);
    overflow-wrap: anywhere;
  }

  .later {
    border-style: dashed;
    box-shadow: none;
    color: var(--muted);
  }

  a {
    color: var(--link);
  }

  .report p {
    white-space: pre-wrap;
  }

  .title {
    font-size: var(--text-lg);
    font-weight: var(--weight-semibold);
  }

  .muted {
    color: var(--muted);
  }
</style>
