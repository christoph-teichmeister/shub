<!-- Text a bot or session wrote, verbatim but with its http(s) links and [links](https://…) clickable. -->
<script lang="ts">
  import { linkify } from '../../draft.ts';

  interface Props {
    text: string;
    /** After the click is kept from the card around it, e.g. to open a review in the Chrome pane instead. */
    onopen?: (url: string, event: MouseEvent) => void;
  }
  let { text, onopen }: Props = $props();
</script>

{#each linkify(text) as p, i (i)}{#if p.href}<a
      href={p.href}
      title={p.href}
      target="_blank"
      rel="noreferrer noopener"
      onclick={(e) => {
        e.stopPropagation();
        onopen?.(p.href!, e);
      }}>{p.text}</a
    >{:else}{p.text}{/if}{/each}

<style>
  /* The colour of the text around it: readable on every card's background. */
  a {
    position: relative;
    z-index: 1; /* above a stretched button under the text */
    color: inherit;
    text-decoration: underline;
    overflow-wrap: anywhere;
  }
</style>
