/**
 * Svelte action for popovers: call `fn` on pointerdown outside the popover's parent (the parent holds the
 * toggle button, which handles its own clicks) or on Escape. Use it on the popover element itself.
 */
export function clickOutside(node: HTMLElement, fn: () => void) {
  const onDown = (e: PointerEvent) => {
    if (!(node.parentElement ?? node).contains(e.target as Node)) fn();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      fn();
    }
  };
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('keydown', onKey, true);
  return {
    destroy() {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    },
  };
}
