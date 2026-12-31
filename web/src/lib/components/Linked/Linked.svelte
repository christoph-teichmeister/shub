<!-- Text a bot or session wrote, verbatim but with its http(s) links and [links](https://…) clickable. -->
<script lang="ts">
  import { formatted, linkify } from '../../draft.ts';
  import { emojify } from '../../emoji.ts';

  interface Props {
    text: string;
    /** Draw bold, italic, strikethrough and `code` too (what the user typed in the chat). */
    format?: boolean;
    /** After the click is kept from the card around it, e.g. to open a review in the Chrome pane instead. */
    onopen?: (url: string, event: MouseEvent) => void;
  }
  let { text, format = false, onopen }: Props = $props();
</script>

{#each (format ? formatted : linkify)(emojify(text)) as p, i (i)}{#if p.href}<a
      class:bold={p.bold}
      class:italic={p.italic}
      class:strike={p.strike}
      href={p.href}
      title={p.href}
      target="_blank"
      rel="noreferrer noopener"
      onclick={(e) => {
        e.stopPropagation();
        onopen?.(p.href!, e);
      }}>{p.text}</a
    >{:else if p.code}<code>{p.text}</code>{:else if p.bold || p.italic || p.strike}<span
      class:bold={p.bold}
      class:italic={p.italic}
      class:strike={p.strike}>{p.text}</span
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

  code {
    font-family: var(--font-mono);
  }

  .bold {
    font-weight: var(--weight-semibold);
  }

  .italic {
    font-style: italic;
  }

  .strike {
    text-decoration: line-through;
  }
</style>
