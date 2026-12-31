<script lang="ts">
  import { parseDraft, type Block, type Span } from '../../draft.ts';
  import { cutWords } from '../../typing.ts';
  import { emojify } from '../../emoji.ts';

  /** `bare`: no region, padding or own scrolling, for Markdown inside another scroller (the chat view).
   *  `ontoggle`: task boxes become clickable and report their source line. */
  interface Props {
    md: string;
    bare?: boolean;
    ontoggle?: (line: number) => void;
    /** Only the first `words` words (a reply typing itself in). */
    words?: number;
  }
  let { md, bare = false, ontoggle, words }: Props = $props();
  const blocks = $derived(words === undefined ? parseDraft(md) : cutWords(parseDraft(md), words));
</script>

{#snippet text(parts: Span[])}
  {#each parts as p, i (i)}<svelte:element
      this={p.href ? 'a' : p.code ? 'code' : 'span'}
      class:bold={p.bold}
      class:italic={p.italic}
      class:strike={p.strike}
      href={p.href}
      title={p.href}
      target={p.href ? '_blank' : undefined}
      rel={p.href ? 'noreferrer noopener' : undefined}>{p.code || p.href ? p.text : emojify(p.text)}</svelte:element
    >{/each}
{/snippet}

{#snippet list(all: Block[])}
  {#each all as b, i (i)}
    {#if b.kind === 'heading'}
      <svelte:element this={`h${b.level}`}>{@render text(b.text)}</svelte:element>
    {:else if b.kind === 'p'}
      <p>{@render text(b.text)}</p>
    {:else if b.kind === 'quote'}
      <blockquote>{@render list(b.blocks)}</blockquote>
    {:else if b.kind === 'code'}
      <pre><code>{b.text}</code></pre>
    {:else if b.kind === 'table'}
      <div class="table" class:many={b.head.length > 3}>
        <table>
          <thead>
            <tr>
              {#each b.head as cell, c (c)}<th style:text-align={b.align[c]}>{@render text(cell)}</th>{/each}
            </tr>
          </thead>
          <tbody>
            {#each b.rows as row, r (r)}
              <tr>
                {#each row as cell, c (c)}<td
                    style:text-align={b.align[c]}
                    data-label={b.head[c]?.map((p) => p.text).join('')}>{@render text(cell)}</td
                  >{/each}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {:else if b.kind === 'rule'}
      <hr />
    {:else}
      <svelte:element this={b.ordered ? 'ol' : 'ul'} start={b.start}>
        {#each b.items as item, j (j)}
          <li style:margin-left="{item.depth * 1.25}em" class:task={item.checked !== undefined}>
            {#if item.checked !== undefined}
              {#if ontoggle && item.line !== undefined}<button
                  type="button"
                  role="checkbox"
                  class="box"
                  aria-checked={item.checked}
                  aria-label="Toggle task"
                  onclick={() => ontoggle(item.line!)}
                ></button>{:else}<span
                  class="box"
                  role="checkbox"
                  aria-readonly="true"
                  aria-label={item.checked ? 'Done' : 'Open'}
                  aria-checked={item.checked}
                ></span>{/if}
              <span class="body" class:done={item.checked}>{@render text(item.text)}</span>
            {:else}{@render text(item.text)}{/if}
          </li>
        {/each}
      </svelte:element>
    {/if}
  {/each}
{/snippet}

<div class="preview" class:bare role={bare ? undefined : 'region'} aria-label={bare ? undefined : 'Preview'}>
  {#if blocks.length}{@render list(blocks)}{:else}<p class="empty">Nothing to preview yet.</p>{/if}
</div>

<style>
  .preview {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-3) var(--space-4);
    color: var(--fg);
    font-size: var(--text-base);
    line-height: 1.6;
    overflow-wrap: anywhere;
  }

  .preview.bare {
    flex: none;
    padding: 0;
    overflow: visible;
    font-size: var(--text-base);
  }

  .preview.bare > :last-child {
    margin-bottom: 0;
  }

  .preview :is(h1, h2, h3, h4, h5, h6) {
    margin: var(--space-4) 0 var(--space-2);
    line-height: 1.3;
  }

  .preview h1 {
    font-size: 1.6em;
  }

  .preview h2 {
    font-size: 1.35em;
  }

  .preview h3 {
    font-size: 1.15em;
  }

  .preview :is(h4, h5, h6) {
    font-size: 1em;
  }

  .preview :is(p, ul, ol, blockquote, pre, .table) {
    margin: 0 0 var(--space-3);
  }

  .preview :is(ul, ol) {
    padding-left: var(--space-5);
  }

  /* A paragraph break inside a list item is a "\n" span. */
  .preview li {
    white-space: pre-line;
  }

  .preview li.task {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    list-style: none;
    margin-left: calc(var(--space-5) * -1);
  }

  .box {
    position: relative;
    flex: none;
    box-sizing: border-box;
    width: 1.2em;
    height: 1.2em;
    padding: 0;
    align-self: flex-start;
    margin-top: 0.2em;
    border: var(--ring) solid var(--muted);
    border-radius: var(--radius-xs);
    background: transparent;
  }

  .box[aria-checked='true'] {
    border-color: var(--primary);
    background: var(--primary);
  }

  .box[aria-checked='true']::after {
    content: '';
    position: absolute;
    left: 50%;
    top: 46%;
    width: 30%;
    height: 56%;
    box-sizing: border-box;
    border: solid var(--primary-fg);
    border-width: 0 calc(var(--ring) * 0.75) calc(var(--ring) * 0.75) 0;
    transform: translate(-50%, -50%) rotate(45deg);
  }

  button.box {
    cursor: pointer;
  }

  button.box:hover {
    border-color: var(--primary);
  }

  button.box:focus-visible {
    outline: var(--ring) solid var(--primary);
    outline-offset: var(--ring);
  }

  .body {
    min-width: 0;
  }

  .body.done {
    color: var(--muted);
  }

  .preview blockquote {
    padding-left: var(--space-3);
    border-left: var(--ring) solid var(--line);
    color: var(--muted);
  }

  .preview blockquote > :global(:first-child) {
    margin-top: 0;
  }

  .preview blockquote > :global(:last-child) {
    margin-bottom: 0;
  }

  .preview :is(code, pre) {
    font-family: var(--font-mono);
    font-size: 0.92em;
  }

  .preview code:not(pre code) {
    padding: 0 var(--space-1);
    border-radius: var(--radius-xs);
    background: var(--bg);
  }

  .preview pre {
    padding: var(--space-2-5) var(--space-3);
    border-radius: var(--radius-sm);
    background: var(--bg);
    white-space: pre-wrap;
  }

  /* No sideways scrolling anywhere: code and table cells wrap (`overflow-wrap: anywhere` is inherited). */
  .table table {
    border-collapse: collapse;
    max-width: 100%;
  }

  .table :is(th, td) {
    padding: var(--space-1) var(--space-2);
    border: var(--hairline) solid var(--line);
    text-align: left;
    vertical-align: top;
  }

  .table th {
    background: var(--bg);
    font-weight: var(--weight-semibold);
  }

  /* On a phone four columns and more would be a letter wide each: every row becomes a block, its headings beside. */
  @media (width <= 699px) {
    .many :is(table, tbody, tr, td) {
      display: block;
    }

    /* Out of sight only: a screen reader keeps the headings. */
    .many thead {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }

    .many tr + tr {
      margin-top: var(--space-2);
    }

    .many td {
      text-align: left !important; /* over the column's own alignment */
    }

    .many td::before {
      content: attr(data-label) ': ';
      font-weight: var(--weight-semibold);
    }
  }

  .preview hr {
    border: 0;
    border-top: var(--hairline) solid var(--line);
    margin: var(--space-4) 0;
  }

  .preview a {
    color: var(--primary);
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

  .empty {
    color: var(--muted);
  }
</style>
