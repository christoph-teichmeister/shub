<script lang="ts">
  // Claude's AskUserQuestion form on the phone: one question at a time, the answers collected here and typed into the
  // form as keys at the end (digit = option; a multi-select toggles digits, then Right; review step: 1 submits).
  // A lone single-select question submits on its digit, so a tap sends at once.
  import type { AskedQuestion, Session } from '../../../../../shared/api.ts';
  import Button from '../Button/Button.svelte';
  import { sendKeys } from '../../stores/state.svelte.ts';

  let { session, questions }: { session: Session; questions: AskedQuestion[] } = $props();

  let step = $state(0);
  let picked = $state<number[][]>([]);
  let sending = $state(false);
  // A new question (the summary changes) starts the form over.
  $effect(() => {
    void session.pendingPermission?.summary;
    step = 0;
    picked = [];
  });

  const q = $derived(questions[step]);
  const last = $derived(step === questions.length - 1);
  const chosen = (i: number) => !!picked[step]?.includes(i);
  const pause = () => new Promise((r) => setTimeout(r, 150));

  async function finish(all: number[][]) {
    sending = true;
    // Read the props now: the first key may answer the question, and they then point at nothing or another session.
    const id = session.id;
    const review = questions.length > 1 || questions[0].multiSelect; // a lone single-select submits on its digit
    try {
      for (const [n, question] of questions.entries()) {
        const keys = question.multiSelect
          ? [...(all[n] ?? []).map((i) => String(i + 1)), 'Right']
          : [String((all[n] ?? [0])[0] + 1)];
        for (const key of keys) {
          if (!(await sendKeys(id, [key]))) return;
          await pause();
        }
      }
      if (review) await sendKeys(id, ['1']); // "Submit answers" on the review step
    } finally {
      sending = false;
    }
  }

  function pick(i: number) {
    if (q.multiSelect) {
      const now = picked[step] ?? [];
      picked[step] = now.includes(i) ? now.filter((x) => x !== i) : [...now, i].sort((a, b) => a - b);
      return;
    }
    picked[step] = [i];
    if (last) void finish($state.snapshot(picked));
    else step++;
  }
</script>

<div class="form" role="group" aria-label="Answer">
  {#if questions.length > 1}<p class="step">Question {step + 1} of {questions.length}</p>{/if}
  <p class="q">{q.question}</p>
  {#each q.options as label, i (i)}
    <button
      type="button"
      class="opt"
      class:on={chosen(i)}
      aria-pressed={q.multiSelect ? chosen(i) : undefined}
      disabled={sending}
      onclick={() => pick(i)}
    >
      <span>{q.multiSelect ? (chosen(i) ? '☑ ' : '☐ ') : ''}{label}</span>
      {#if q.descriptions?.[i]}<span class="desc">{q.descriptions[i]}</span>{/if}
    </button>
  {/each}
  <div class="nav">
    {#if step > 0}<Button variant="ghost" disabled={sending} onclick={() => step--}>Back</Button>{/if}
    {#if q.multiSelect}
      <Button
        variant="primary"
        disabled={sending}
        onclick={() => {
          if (last) void finish($state.snapshot(picked));
          else step++;
        }}>{last ? 'Send answers' : 'Next'}</Button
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

  .step {
    font-size: var(--text-sm);
    color: var(--status-needs-you-fg);
  }

  .q {
    font-weight: var(--weight-medium);
    color: var(--status-needs-you-fg);
  }

  .opt {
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
    cursor: pointer;
  }

  .desc {
    font-size: var(--text-sm);
    color: var(--muted);
  }

  .opt.on {
    border-color: var(--primary);
    background: var(--raised);
  }

  .nav {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-2);
  }
</style>
