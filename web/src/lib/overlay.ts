// Focus and close rules shared by the overlays (palette, help, locations picker, conflict dialog, comments drawer) and
// popovers (settings, language servers): a close that does not navigate gives focus back to where it was.

/** Where focus goes when an overlay has no origin to return to: the code, but only if a landing from the page takes it. */
export interface CodeFallback {
  focusCode(): void;
  pageTakesKeyboard(): boolean;
}

/**
 * Remembers the focused element on open; `restore()` refocuses it. Opened from the page (nothing focused), or when the
 * element is gone or can no longer take focus (hidden, or inert like the view the command just left), focus goes to
 * the code only where the page rule says so: in the all-files view with vim keys off the page keeps the keyboard, or
 * the view's plain keys (`J`, `m`) would be typed into an editable file.
 */
export function trackOverlayFocus(fallback?: CodeFallback): { element: HTMLElement | null; restore(): void } {
  const origin = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  return {
    element: origin,
    restore() {
      origin?.focus({ preventScroll: true });
      if (origin && document.activeElement === origin) return;
      if (fallback?.pageTakesKeyboard()) fallback.focusCode();
    },
  };
}

/**
 * Svelte action for an overlay backdrop: a click on the backdrop itself closes. The press must start there too, so a
 * text selection dragged out of the panel does not close it.
 */
export function closeOnBackdrop(node: HTMLElement, close: () => void) {
  let pressedOnBackdrop = false;
  const onDown = (e: PointerEvent) => (pressedOnBackdrop = e.target === node);
  const onClick = (e: MouseEvent) => {
    if (e.target === node && pressedOnBackdrop) close();
    pressedOnBackdrop = false;
  };
  node.addEventListener('pointerdown', onDown);
  node.addEventListener('click', onClick);
  return {
    destroy() {
      node.removeEventListener('pointerdown', onDown);
      node.removeEventListener('click', onClick);
    },
  };
}

/**
 * Svelte action for a popover: focus moves to its first button (else the popover), Up/Down (j/k)/Home/End move between
 * its buttons, Esc closes and gives focus back. A pointerdown outside the popover's parent (which holds the toggle button,
 * closing on its own click) or focus moving out of the parent closes it in place.
 */
export function popover(node: HTMLElement, close: () => void) {
  const parent = node.parentElement ?? node;
  const focus = trackOverlayFocus();
  let open = true;
  const closeOnce = (opts: { restore: boolean }) => {
    if (!open) return;
    open = false;
    close();
    if (opts.restore) focus.restore();
  };
  const buttons = () => [...node.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  (buttons()[0] ?? node).focus({ preventScroll: true });

  const onKey = (e: KeyboardEvent) => {
    const list = buttons();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const to: Record<string, () => number> = {
      ArrowDown: () => (at + 1) % list.length,
      j: () => (at + 1) % list.length,
      ArrowUp: () => (at <= 0 ? list.length - 1 : at - 1),
      k: () => (at <= 0 ? list.length - 1 : at - 1),
      Home: () => 0,
      End: () => list.length - 1,
    };
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeOnce({ restore: true });
    } else if (to[e.key] && list.length > 0 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      list[to[e.key]()].focus();
    }
  };
  const onDown = (e: PointerEvent) => {
    if (!parent.contains(e.target as Node)) closeOnce({ restore: false });
  };
  // Only focus moving to another element (Tab, a shortcut opening the palette): a click outside already closed it,
  // and Safari does not focus a clicked button, which would close the popover before its toggle's click reopens it.
  const onFocusOut = (e: FocusEvent) => {
    if (e.relatedTarget instanceof Node && !parent.contains(e.relatedTarget)) closeOnce({ restore: false });
  };
  node.addEventListener('keydown', onKey);
  parent.addEventListener('focusout', onFocusOut);
  window.addEventListener('pointerdown', onDown, true);
  return {
    destroy() {
      node.removeEventListener('keydown', onKey);
      parent.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('pointerdown', onDown, true);
    },
  };
}
