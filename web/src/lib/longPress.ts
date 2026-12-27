import type { Attachment } from 'svelte/attachments';

/**
 * A finger held still on the element: its right click. iOS sends no `contextmenu` of its own.
 * A touch that starts on something matching `skip` is left alone.
 */
export const longPress =
  (fire: (at: { x: number; y: number }) => void, skip?: string): Attachment<HTMLElement> =>
  (el) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let held = false;
    let x = 0;
    let y = 0;
    const start = (e: TouchEvent) => {
      held = false;
      clearTimeout(timer);
      if (e.touches.length !== 1 || (skip && (e.target as Element).closest(skip))) return;
      x = e.touches[0].clientX;
      y = e.touches[0].clientY;
      timer = setTimeout(() => {
        held = true;
        fire({ x, y });
      }, 450);
    };
    const move = (e: TouchEvent) => {
      if (Math.hypot(e.touches[0].clientX - x, e.touches[0].clientY - y) > 10) clearTimeout(timer);
    };
    const end = (e: TouchEvent) => {
      clearTimeout(timer);
      if (held && e.cancelable) e.preventDefault(); // no click on what is under the finger
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: true });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    return () => {
      clearTimeout(timer);
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
    };
  };
