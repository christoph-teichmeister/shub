<script lang="ts">
  // The typing dots with how long the turn runs; a tap tells what is running right now.
  import type { Session } from '../../../../../shared/api.ts';
  import { mmss } from '../../format.ts';
  import Button from '../Button/Button.svelte';

  interface Props {
    session: Session;
    name: string;
    onstop: () => void;
  }
  let { session, name, onstop }: Props = $props();

  let open = $state(false);
  let now = $state(Date.now());
  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });
  const time = $derived(mmss(Math.max(0, now - Date.parse(session.statusSince))));
  const agents = $derived(session.agents ?? []);
  const tasks = $derived(session.tasks ?? []);
  // A turn that only waits for its background work has no call of its own running.
  const doing = $derived(session.activity ?? (session.background ? 'Waiting for background work' : 'Thinking'));
  const KIND = { shell: 'Shell', monitor: 'Monitor', workflow: 'Workflow' } as const;
</script>

<div class="bubble">
  <span class="visually-hidden" role="status">{name} is typing</span>
  <button type="button" class="typing" aria-expanded={open} onclick={() => (open = !open)}>
    <span class="visually-hidden">What is {name} doing?</span><i></i><i></i><i></i>
    <span class="time">{time}</span>
  </button>
  {#if open}
    <div class="details">
      <p>{doing}</p>
      {#if agents.length || tasks.length}
        <p class="label">Running in the background</p>
        <ul>
          {#each agents as a (a.id)}<li>Helper ({a.type}){a.activity ? `: ${a.activity}` : ''}</li>{/each}
          {#each tasks as t (t.id)}<li>{KIND[t.type]}: {t.text}</li>{/each}
        </ul>
      {/if}
      {#if tasks.length}<p class="label">Stop ends the turn. Background shells keep running.</p>{/if}
      <Button size="sm" variant="danger" onclick={onstop}>Stop</Button>
    </div>
  {/if}
</div>

<style>
  .bubble {
    min-width: 0;
  }

  .typing {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    min-height: var(--size-tile-lg);
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  i {
    width: var(--space-1-5);
    height: var(--space-1-5);
    border-radius: var(--radius-round);
    background: var(--muted);
  }

  .time {
    margin-left: var(--space-2);
    font-size: var(--text-sm);
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }

  .details {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-2);
    padding-bottom: var(--space-2);
    font-size: var(--text-sm);
    overflow-wrap: anywhere;

    p,
    ul {
      margin: 0;
    }

    ul {
      padding-left: var(--space-4);
    }
  }

  .label {
    color: var(--muted);
  }

  @media (prefers-reduced-motion: no-preference) {
    i {
      animation: typing 1.2s var(--ease-standard) infinite;
    }

    i:nth-of-type(2) {
      animation-delay: 0.15s;
    }

    i:nth-of-type(3) {
      animation-delay: 0.3s;
    }
  }

  @keyframes typing {
    30% {
      opacity: 0.4;
      transform: translateY(calc(-1 * var(--space-1)));
    }
  }
</style>
