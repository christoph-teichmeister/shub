<script lang="ts">
  // Claude's AskUserQuestion form on the phone: one question at a time, the answers collected here and sent in one
  // go; the server types them into the dialog, checking the screen. What it cannot do, the terminal does.
  import type { AskedQuestion, QuestionAnswer, Session } from '../../../../../shared/api.ts';
  import { api } from '../../stores/api.ts';
  import { sessionHref } from '../../stores/state.svelte.ts';
  import { toastError } from '../../stores/toasts.svelte.ts';
  import Button from '../Button/Button.svelte';
  import Linked from '../Linked/Linked.svelte';

  let {
    session,
    questions,
    quoted = false,
  }: {
    session: Session;
    questions: AskedQuestion[];
    /** The chat above shows the question in full. */ quoted?: boolean;
  } = $props();

  const uid = $props.id();
  let step = $state(0);
  let answers = $state<QuestionAnswer[]>([]);
  let sending = $state(false);
  let failed = $state('');
  // A new question (the summary changes) starts the form over.
  const summary = $derived(session.pendingPermission?.summary);
  $effect(() => {
    void summary;
    step = 0;
    answers = [];
    failed = '';
  });

  const q = $derived(questions[step]);
  const last = $derived(step === questions.length - 1);
  const picked = $derived(answers[step]?.picked ?? []);
  const other = $derived(answers[step]?.other ?? '');
  const chosen = (i: number) => picked.includes(i);

  async function next() {
    if (!last) return void step++;
    sending = true;
    failed = '';
    try {
      const body = { summary, answers: $state.snapshot(answers) };
      await api('sessionAnswer', { params: { id: session.id }, body });
    } catch (err) {
      failed = err instanceof Error ? err.message : String(err);
      toastError(err); // the line below may be scrolled out of a small card
    } finally {
      sending = false;
    }
  }

  function pick(i: number) {
    if (q.multiSelect) {
      const now = chosen(i) ? picked.filter((x) => x !== i) : [...picked, i].sort((a, b) => a - b);
      answers[step] = { picked: now, other };
      return;
    }
    answers[step] = { picked: [i] };
    void next();
  }

  // A single choice has one answer: own text replaces the picked option.
  function write(text: string) {
    answers[step] = { picked: q.multiSelect ? picked : [], other: text };
  }
</script>

<div class="form" role="group" aria-label="Answer">
  {#if questions.length > 1}<p class="step">Question {step + 1} of {questions.length}</p>{/if}
  <p class="q" class:quoted><Linked text={q.question} /></p>
  {#each q.options as label, i (i)}
    <!-- The button lies under the text, so a link in it is no button inside a button. -->
    <div class="opt" class:on={chosen(i)}>
      <button
        type="button"
        class="hit"
        aria-labelledby="{uid}-{i} {uid}-{i}-d"
        aria-pressed={q.multiSelect ? chosen(i) : undefined}
        disabled={sending}
        onclick={() => pick(i)}
      ></button>
      <span id="{uid}-{i}">{q.multiSelect ? (chosen(i) ? '☑ ' : '☐ ') : ''}<Linked text={label} /></span>
      {#if q.descriptions?.[i]}<span class="desc" id="{uid}-{i}-d"><Linked text={q.descriptions[i]} /></span>{/if}
    </div>
  {/each}
  <input
    type="text"
    class="own"
    aria-label="Your own answer"
    placeholder="Something else…"
    value={other}
    disabled={sending}
    oninput={(e) => write(e.currentTarget.value)}
    onkeydown={(e) => e.key === 'Enter' && other.trim() && void next()}
  />
  {#if sending}<p class="step" role="status">Sending…</p>{/if}
  {#if failed}<p class="failed" role="alert">{failed} <a href={sessionHref(session)}>Open session</a></p>{/if}
  <div class="nav">
    {#if step > 0}<Button variant="ghost" disabled={sending} onclick={() => step--}>Back</Button>{/if}
    {#if q.multiSelect || other}
      <Button variant="primary" disabled={sending || (!picked.length && !other.trim())} onclick={() => void next()}
        >{last ? 'Send answers' : 'Next'}</Button
      >
    {/if}
  </div>
</div>

<style>
  .form {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);

    /* Grows with the question, the message list above gives way (basis 0); scrolls only when the screen is too
       small for it, instead of pushing the message box off. */
    min-height: 0;
    overflow-y: auto;
  }

  .form > * {
    flex: none;
  }

  .step,
  .q {
    margin: 0;
  }

  .q,
  .desc {
    white-space: pre-line;
    overflow-wrap: anywhere;
  }

  .q.quoted {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
  }

  .step {
    font-size: var(--text-sm);
    color: var(--status-needs-you-fg);
  }

  .q {
    font-weight: var(--weight-medium);
    color: var(--status-needs-you-fg);
  }

  .opt {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: var(--space-1);
    min-height: var(--size-phone-key);
    padding: var(--space-2) var(--space-3);
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-lg);
    background: var(--panel);
    color: var(--fg);
    font: inherit;
    text-align: left;
    overflow-wrap: anywhere;
  }

  .hit {
    position: absolute;
    inset: 0;
    padding: 0;
    border: 0;
    border-radius: inherit;
    background: transparent;
    cursor: pointer;
  }

  .hit:disabled {
    cursor: default;
  }

  .desc {
    font-size: var(--text-sm);
    color: var(--muted);
  }

  .opt.on {
    border-color: var(--primary);
    background: var(--raised);
  }

  .own {
    min-height: var(--size-phone-key);
    padding: var(--space-2) var(--space-3);
    border: var(--hairline) solid var(--line-strong);
    border-radius: var(--radius-lg);
    background: var(--panel);
    color: var(--fg);
    font: inherit;
  }

  .failed {
    margin: 0;
    color: var(--status-needs-you-fg);
  }

  .nav {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-2);
  }
</style>
