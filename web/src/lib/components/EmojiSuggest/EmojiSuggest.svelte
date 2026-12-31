<!-- The `:xy` autocomplete of a composer: feed it the text field's input and keydown events. Its keydown
     also runs the formatting shortcuts (`lib/marks.ts`). -->
<script lang="ts">
  import { shortcodeAt, type Token } from '../../emoji.ts';
  import { formatKey } from '../../marks.ts';

  let field: HTMLTextAreaElement | HTMLInputElement | undefined;
  let token = $state<Token | null>(null);
  let index = $state(0);

  function read() {
    const caret = field?.selectionStart;
    return field && caret != null && caret === field.selectionEnd ? shortcodeAt(field.value.slice(0, caret)) : null;
  }

  function replace(from: number, emoji: string) {
    token = null;
    field!.setRangeText(emoji, from, field!.selectionStart ?? from, 'end');
    field!.dispatchEvent(new Event('input', { bubbles: true })); // `bind:value` hears of it
  }

  function show(next: Token | null) {
    if (next?.from !== token?.from || next?.matches[0]?.[0] !== token?.matches[0]?.[0]) index = 0;
    token = next?.matches.length ? next : null;
  }

  export function input(e: Event) {
    field = e.currentTarget as HTMLTextAreaElement | HTMLInputElement;
    const next = read();
    // Only what was just typed: a restored draft or a paste stays as written.
    if (next?.emoji && /^insert(Text|CompositionText)$/.test((e as InputEvent).inputType))
      replace(next.from, next.emoji);
    else show(next);
  }

  /** True when the popup or a shortcut took the key. */
  export function keydown(e: KeyboardEvent): boolean {
    if (formatKey(e)) return true;
    if (!token || e.isComposing) return false;
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step) index = (index + step + token.matches.length) % token.matches.length;
    else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') replace(token.from, token.matches[index][1]);
    else if (e.key === 'Escape') token = null;
    else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  export const close = () => (token = null);

  // The caret moved without typing (arrows, a tap in the text).
  const moved = () => token && document.activeElement === field && show(read());
</script>

<svelte:document onselectionchange={moved} />

{#if token}
  <div class="emoji" role="listbox" aria-label="Emoji">
    {#each token.matches as [name, emoji], i (name)}
      <!-- No focus change on press: the field keeps the caret and the phone its keyboard. -->
      <button
        type="button"
        role="option"
        aria-selected={i === index}
        tabindex="-1"
        onpointerdown={(e) => e.preventDefault()}
        onclick={() => replace(token!.from, emoji)}><span aria-hidden="true">{emoji}</span> :{name}:</button
      >
    {/each}
  </div>
{/if}

<style>
  .emoji {
    display: flex;
    flex-direction: column;
    padding: var(--space-1);
    border-bottom: var(--hairline) solid var(--line);
  }

  button {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-height: var(--size-touch);
    padding: 0 var(--space-2);
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: var(--text-sm);
    text-align: left;
    cursor: pointer;
  }

  button[aria-selected='true'],
  button:hover {
    background: var(--bg);
  }

  @media (pointer: fine) {
    button {
      min-height: 0;
      padding-block: var(--space-1);
    }
  }
</style>
