// Formatting shortcuts of the message fields, with the marks `shared/inline.ts` reads.

/** Wraps `value[start, end]` in `mark`, or takes the marks away: replace [from, to] by `text`, then select. */
export function toggleMark(value: string, start: number, end: number, mark: string) {
  const n = mark.length;
  // Marks next to a space are no emphasis: a selected space stays outside.
  const picked = value.slice(start, end);
  if (picked.trim()) {
    start += picked.length - picked.trimStart().length;
    end -= picked.length - picked.trimEnd().length;
  }
  const inner = value.slice(start, end);
  const edit = (from: number, to: number, text: string, at: number, length: number) => ({
    from,
    to,
    text,
    start: at,
    end: at + length,
  });
  if (value.slice(start - n, start) === mark && value.slice(end, end + n) === mark)
    return edit(start - n, end + n, inner, start - n, inner.length);
  if (inner.length >= 2 * n && inner.startsWith(mark) && inner.endsWith(mark))
    return edit(start, end, inner.slice(n, -n), start, inner.length - 2 * n);
  return edit(start, end, mark + inner + mark, start + n, inner.length);
}

/** Ctrl (Cmd on Apple devices) with B, I or Shift+X in a text field. True when it took the key. */
export function formatKey(e: KeyboardEvent): boolean {
  // On a Mac Ctrl+B moves the caret, so only Cmd counts there.
  const apple = /Mac|iPhone|iPad/.test(navigator.platform);
  if (!(apple ? e.metaKey : e.ctrlKey) || e.altKey || e.isComposing) return false;
  const key = e.key.toLowerCase();
  const mark = e.shiftKey ? (key === 'x' ? '~~' : '') : key === 'b' ? '**' : key === 'i' ? '_' : '';
  if (!mark) return false;
  e.preventDefault();
  e.stopPropagation();
  const field = e.currentTarget as HTMLTextAreaElement | HTMLInputElement;
  const edit = toggleMark(field.value, field.selectionStart ?? 0, field.selectionEnd ?? 0, mark);
  field.setSelectionRange(edit.from, edit.to);
  // Deprecated, but the only edit that stays on the field's undo stack; it fires `input` itself.
  document.execCommand(edit.text ? 'insertText' : 'delete', false, edit.text);
  field.setSelectionRange(edit.start, edit.end);
  return true;
}
