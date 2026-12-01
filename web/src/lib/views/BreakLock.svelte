<script lang="ts">
  // The break lock: a modal over the whole app while the server says a lock is up (server/breaks).
  // The server owns the clock: a reload or a second device shows the same lock; Override is one click.
  import type { BreaksState } from '../../../../shared/api.ts';
  import Button from '../components/Button/Button.svelte';
  import { api } from '../stores/api.ts';
  import { app, loadBreaks } from '../stores/state.svelte.ts';
  import { toast, toastError } from '../stores/toasts.svelte.ts';

  const PAUSE_MS = 15 * 60_000;
  let dialog = $state<HTMLDialogElement>();
  let open = $state(false);
  /** The lock ran to its end: show the "well done" screen until the user goes back. */
  let finished = $state(false);
  let now = $state(Date.now());
  let reason = $state<string[]>([]);
  let lastEnd = 0;

  const b = $derived(app.breaks);
  const waiting = $derived(app.sessions.filter((s) => s.kind === 'claude' && s.status === 'needs-you').length);
  const left = $derived(Math.max(0, (b?.lockedUntil ?? lastEnd) - now));

  $effect(() => {
    const until = b?.lockedUntil;
    if (until) {
      lastEnd = until;
      reason = b?.reason ?? [];
      finished = false;
      open = true;
    } else if (open && !finished) {
      // Ended by the clock (we were close to the end) or by an override from another device.
      if (Date.now() >= lastEnd - 3000) finished = true;
      else open = false;
    }
  });

  $effect(() => {
    if (open && dialog && !dialog.open) dialog.showModal();
    if (!open && dialog?.open) dialog.close();
  });

  $effect(() => {
    if (!open || finished) return;
    const t = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(t);
  });

  // Audio countdown for the last 5 seconds, a higher tone when the pause ends. The browser may keep audio muted
  // until the user touched the page once; then it stays silent, which is fine.
  let audio: AudioContext | undefined;
  const beep = (hz: number, ms: number) => {
    try {
      audio ??= new AudioContext();
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      gain.gain.setValueAtTime(0.15, audio.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + ms / 1000);
      osc.frequency.value = hz;
      osc.connect(gain).connect(audio.destination);
      osc.start();
      osc.stop(audio.currentTime + ms / 1000);
    } catch {
      /* no audio available */
    }
  };
  let beeped = 0;
  $effect(() => {
    const secs = Math.ceil(left / 1000);
    if (!open || finished) return;
    if (secs > 0 && secs <= 5 && secs !== beeped) {
      beeped = secs;
      beep(660, 150);
    }
  });
  $effect(() => {
    if (finished) {
      beeped = 0;
      beep(990, 600);
    }
  });

  // Soft warning once, when a limit gets close; again only after the load dropped below it.
  let warned = false;
  $effect(() => {
    const near = !!b?.near && !b.lockedUntil;
    if (near && !warned) toast('You are running hot. A short break now beats the lock in a few minutes.');
    if (!near) warned = false;
    else warned = true;
  });

  const mmss = (ms: number) => {
    const s = Math.ceil(ms / 1000);
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };

  async function override() {
    const next = await api<BreaksState>('breakOverride').catch(toastError);
    if (next) app.breaks = next;
    open = false;
  }
  // Hold-to-override: the button must stay pressed HOLD_MS (pointer or Space/Enter); letting go cancels.
  const HOLD_MS = 5000;
  let holding = $state(false);
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  const holdStart = () => {
    if (holding) return;
    holding = true;
    holdTimer = setTimeout(() => {
      holdStop();
      void override();
    }, HOLD_MS);
  };
  const holdStop = () => {
    holding = false;
    clearTimeout(holdTimer);
  };
  const holdKey = (e: KeyboardEvent) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (!e.repeat) holdStart();
  };
  const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
  async function resume() {
    const next = await api<BreaksState>('breakStart').catch(toastError);
    if (next) app.breaks = next;
  }
  const back = () => {
    open = false;
    void loadBreaks();
  };
</script>

{#if b?.snoozeUntil && !b.lockedUntil}
  <div class="resume"><Button variant="ghost" onclick={() => void resume()}>Resume pause</Button></div>
{/if}

<dialog bind:this={dialog} class="lock" aria-labelledby="lock-title" oncancel={(e) => e.preventDefault()}>
  {#if open}
    {#if finished}<div class="curtain" aria-hidden="true"><i></i><i></i></div>{/if}
    <div class="inner">
      <h2 id="lock-title">{finished ? 'Break done.' : 'Take 15.'}</h2>
      <p class="muted">
        {finished
          ? 'Start with the most important session, not all of them.'
          : 'You carried a lot at once. Stand up, drink something, look out of the window.'}
      </p>
      {#if !finished && reason.length}
        <p class="why">Reason: You had {list(reason)}.</p>
      {/if}
      <div class="clock" role="timer" aria-live="off">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle class="track" cx="60" cy="60" r="54" />
          <circle
            class="arc"
            cx="60"
            cy="60"
            r="54"
            stroke-dasharray="339.3"
            stroke-dashoffset={339.3 * (1 - (finished ? 0 : left) / PAUSE_MS)}
          />
        </svg>
        <span>{finished ? 'Done' : mmss(left)}</span>
      </div>
      {#if !finished && waiting}
        <p class="muted small">
          {waiting} session{waiting === 1 ? '' : 's'} wait for you. They stay put, nothing gets lost.
        </p>
      {/if}
      {#if finished}<Button variant="primary" onclick={back}>Back to work</Button>
      {:else}
        <button
          type="button"
          class="hold"
          class:holding
          style:--hold-ms="{HOLD_MS}ms"
          onpointerdown={holdStart}
          onpointerup={holdStop}
          onpointerleave={holdStop}
          onpointercancel={holdStop}
          onkeydown={holdKey}
          onkeyup={holdStop}
          onblur={holdStop}
          oncontextmenu={(e) => e.preventDefault()}
        >
          <span>Hold 5 s to continue anyway (snooze 20 min)</span>
        </button>
      {/if}
    </div>
  {/if}
</dialog>

<style>
  .lock {
    position: fixed;
    inset: 0;
    width: 100vw;
    max-width: none;
    height: 100vh;
    max-height: none;
    margin: 0;
    padding: var(--space-5);
    border: 0;
    background: var(--panel);
    color: var(--fg);
    overflow-y: auto;
  }

  .lock:not([open]) {
    display: none;
  }

  .lock[open] {
    display: grid;
    place-items: center;
  }

  .inner {
    display: grid;
    gap: var(--space-4);
    justify-items: center;
    text-align: center;
    width: min(32rem, 100%);
  }

  h2 {
    font-size: 2rem;
    margin: 0;
  }

  .resume {
    position: fixed;
    left: var(--space-3);
    bottom: var(--space-3);
    z-index: 5;
  }

  /* "Curtain up": two panels cover the screen and slide apart when the pause ends. */
  .curtain {
    position: fixed;
    inset: 0;
    display: flex;
    pointer-events: none;
    z-index: 1;
  }

  .curtain i {
    flex: 1;
    background: var(--primary);
    animation: open 1.4s cubic-bezier(0.7, 0, 0.2, 1) 0.3s forwards;
  }

  .curtain i:last-child {
    animation-name: open-right;
  }

  @keyframes open {
    to {
      transform: translateX(-100%);
    }
  }

  @keyframes open-right {
    to {
      transform: translateX(100%);
    }
  }

  .hold {
    position: relative;
    overflow: hidden;
    height: var(--size-control-md);
    padding: 0 var(--space-3);
    border: 1px solid var(--line);
    border-radius: var(--radius-md, 6px);
    background: transparent;
    color: var(--fg);
    cursor: pointer;
    user-select: none;
    touch-action: none;
  }

  .hold::before {
    content: '';
    position: absolute;
    inset: 0;
    background: var(--primary);
    opacity: 0.35;
    transform: scaleX(0);
    transform-origin: left;
  }

  .hold.holding::before {
    transform: scaleX(1);
    transition: transform var(--hold-ms) linear;
  }

  .hold span {
    position: relative;
  }

  .why {
    margin: 0;
    text-align: center;
    max-width: 32rem;
  }

  .clock {
    position: relative;
    width: 13rem;
    height: 13rem;
  }

  .clock svg {
    width: 100%;
    height: 100%;
    transform: rotate(-90deg);
  }

  .clock circle {
    fill: none;
    stroke-width: 6;
  }

  .track {
    stroke: var(--line);
  }

  .arc {
    stroke: var(--primary);
    stroke-linecap: round;
    transition: stroke-dashoffset 1s linear;
  }

  .clock span {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    font-size: 2.6rem;
    font-variant-numeric: tabular-nums;
  }

  @media (prefers-reduced-motion: reduce) {
    .arc {
      transition: none;
    }

    .curtain {
      display: none;
    }
  }
</style>
