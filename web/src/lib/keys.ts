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

/** Typed symbols ("?") match by character: their Shift depends on the layout. */
const SYMBOL_KEY = /^[^A-Za-z0-9-]$/;

/** The physical key a chord's key names ("J" -> "KeyJ", "-" -> "Minus"); null when no key event can match it ("Click"). */
export function chordCode(combo: string): string | null {
  const key = combo.split(/\+(?=.)/).pop()!;
  if (/^[A-Z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  if (key === '-') return 'Minus';
  if (SYMBOL_KEY.test(key)) return key;
  return /^(F[0-9]{1,2}|Enter|Escape|Tab)$/.test(key) ? key : null;
}

type ChordEvent = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

/** Physical key (layout- and Option-independent: macOS Alt+J types "∆"); falls back to `key` when code is unset. */
function physicalKey(e: ChordEvent): string {
  if (e.code) return e.code;
  const k = e.key;
  if (k === '-' || k === '_') return 'Minus';
  if (/^[a-z]$/i.test(k)) return `Key${k.toUpperCase()}`;
  return k;
}

/** Whether a key event is the chord ("Mod+Shift+O"), with exactly its modifiers. */
export function matchesChord(e: ChordEvent, combo: string, mac = IS_MAC): boolean {
  const code = chordCode(combo);
  if (!code) return false;
  const mods = combo.split(/\+(?=.)/).slice(0, -1);
  const mod = mods.includes('Mod');
  const ctrl = mods.includes('Ctrl') || (mod && !mac);
  const meta = mod && mac;
  if (e.ctrlKey !== ctrl || e.metaKey !== meta || e.altKey !== mods.includes('Alt')) return false;
  if (SYMBOL_KEY.test(code)) return e.key === code;
  return e.shiftKey === mods.includes('Shift') && physicalKey(e) === code;
}
