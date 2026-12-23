<script lang="ts">
  import { untrack } from 'svelte';
  import { parseDraft } from '../../draft.ts';
  import { countWords, typeRate } from '../../typing.ts';
  import Preview from '../NotesPanel/Preview.svelte';

  /** Markdown that types itself in, word by word, from word `from` on; `md` may grow while it does. */
  let { md, from = 0, onword }: { md: string; from?: number; onword: (words: number) => void } = $props();

  const total = $derived(countWords(parseDraft(md)));
  let shown = $state(untrack(() => from));
  $effect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return void (shown = total);
    const rate = typeRate(total - untrack(() => shown));
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      shown = Math.min(total, shown + ((now - last) / 1000) * rate);
      last = now;
      onword(Math.floor(shown));
      if (shown >= total) clearInterval(timer);
    }, 40);
    return () => clearInterval(timer);
  });
</script>

<!-- At least one word: nothing at all would read "Nothing to preview". -->
<Preview {md} words={Math.max(1, Math.floor(shown))} bare />
