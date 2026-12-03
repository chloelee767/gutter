// Key strings for display. No browser APIs beyond `navigator`, so it is unit-testable.

export const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** How long the first key of a sequence (`gg`, `]f`, vim's `gd`) waits for the next. */
export const KEY_SEQUENCE_TIMEOUT_MS = 1000;

/** Render a key combo for display ("Mod+Shift+O" -> "⌘⇧O" on macOS, "Ctrl+Shift+O" elsewhere). */
export function formatKeys(combo: string): string {
  return combo
    .split(' ')
    .map((chord) => {
      const parts = chord.split(/\+(?=.)/); // a trailing '+' is the key itself ("Click +")
      if (!IS_MAC) return parts.map((p) => (p === 'Mod' ? 'Ctrl' : p)).join('+');
      const sym: Record<string, string> = { Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Enter: '↩', Up: '↑', Down: '↓', Left: '←', Right: '→' };
      return parts.map((p) => sym[p] ?? p).join('');
    })
    .join(' ');
}
