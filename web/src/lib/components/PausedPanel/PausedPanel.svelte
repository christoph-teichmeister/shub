<script lang="ts">
  import type { Session } from '../../../../../shared/api.ts';
  import { forkSession, resumeSession, takeOver } from '../../stores/state.svelte.ts';
  import Button from '../Button/Button.svelte';
  import EmptyState from '../EmptyState/EmptyState.svelte';

  let { session }: { session: Session } = $props();
</script>

{#if session.movedTo}
  <EmptyState
    title="Moved to {session.movedTo}"
    body="This conversation goes on there. Take over brings it back and stops it there; Fork continues in a copy."
  >
    <Button variant="primary" onclick={() => void takeOver(session)}>Take over</Button>
    <Button onclick={() => void forkSession(session)}>Fork</Button>
  </EmptyState>
{:else}
  <EmptyState title="This session is paused" body="Claude is stopped; the conversation is kept.">
    <Button variant="primary" onclick={() => void resumeSession(session)}>Resume</Button>
  </EmptyState>
{/if}
