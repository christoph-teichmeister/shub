/**
 * Attachment for a chat's input: takes the cursor when the chat opens. Not with a coarse pointer (focus would raise the
 * on-screen keyboard), and not from another field. A modal dialog needs no check: it makes the page behind it inert.
 */
export function focusChatInput(input: HTMLElement): void {
  if (!matchMedia('(pointer: fine)').matches) return;
  // The input of the chat being left is not "another field".
  if (
    document.activeElement?.matches('input:not(.first-row input), textarea:not(#chat-msg), select, [contenteditable]')
  )
    return;
  input.focus({ preventScroll: true });
}
