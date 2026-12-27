<script lang="ts">
  // A resume that was refused because another host has the conversation: both ways on, wherever it happened.
  import { elsewhere } from '../../stores/state.svelte.ts';
  import Button from '../Button/Button.svelte';
  import Dialog from '../Dialog/Dialog.svelte';

  const close = () => (elsewhere.ask = null);
  function pick(run: (() => void) | undefined) {
    close();
    run?.();
  }
</script>

<Dialog open={!!elsewhere.ask} title="On another machine" description={elsewhere.ask?.body} onclose={close}>
  {#snippet actions()}
    <Button variant="ghost" onclick={close}>Cancel</Button>
    <Button onclick={() => pick(elsewhere.ask?.fork)}>Fork</Button>
    <Button variant="primary" onclick={() => pick(elsewhere.ask?.takeOver)}>Take over</Button>
  {/snippet}
</Dialog>
