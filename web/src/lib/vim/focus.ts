import type { VimMode } from './types';

export type FocusEvent = 'window' | 'widget-return' | 'zone-enter' | 'zone-return' | 'editor-switch' | 'page';

export function modeAfterFocus(mode: VimMode, event: FocusEvent): VimMode {
  return event === 'window' || event === 'widget-return' ? mode : 'normal';
}

/**
 * Who holds keyboard focus, as far as vim cares: a main editor (in a comment zone, its text input, or one of its
 * widgets such as find or peek) or anything else. `E` is the editor (opaque here).
 */
export type FocusHolder<E> = { editor: E; zone: boolean; textInput: boolean } | 'elsewhere';

/**
 * Where a pointerdown landed relative to the holder's editor: its chrome (scrollbars, minimap, margins, sash,
 * diff gutter), its content with selectable text (comment zones, overlay and content widgets), or outside it.
 */
export type PointerSpot = 'chrome' | 'content' | 'outside';

export interface PointerFacts {
  insideHolderEditor: boolean;
  /** Inside a comment zone, overlay or content widget. */
  inEditorWidget: boolean;
  /** The diff editor's "N hidden lines" bar: an overlay widget, but clicked to unfold, not to select text. */
  inHiddenLinesBar: boolean;
}

export function pointerSpot(facts: PointerFacts): PointerSpot {
  if (!facts.insideHolderEditor) return 'outside';
  if (facts.inHiddenLinesBar) return 'chrome';
  return facts.inEditorWidget ? 'content' : 'chrome';
}

export type FocusChange<E> =
  /** focusin; `from` is the relatedTarget's holder, null when the browser does not say (window switch, body). */
  | { kind: 'in'; to: FocusHolder<E>; from: FocusHolder<E> | null }
  /** Focus fell to body in a focused window (settled after focusout); `pointer`: the last pointerdown, if any. */
  | { kind: 'lost-to-body'; pointer: PointerSpot | null }
  /** A pointerdown while body already has focus (no focusout follows). */
  | { kind: 'pointerdown-on-body'; pointer: PointerSpot };

export interface FocusUpdate<E> {
  holder: FocusHolder<E>;
  mode: VimMode;
  /** Give focus back to the holder's text input (a chrome click must not take the keys away). */
  refocus: boolean;
}

function originFrom<E>(editor: E, from: FocusHolder<E>): FocusEvent {
  if (from === 'elsewhere') return 'page';
  if (from.editor !== editor) return 'editor-switch';
  if (from.zone) return 'zone-return';
  return from.textInput ? 'window' : 'widget-return';
}

/** The focus rules (1.4, deviations 5 and 20): the next holder and mode after a focus change. */
export function nextFocus<E>(holder: FocusHolder<E>, mode: VimMode, change: FocusChange<E>): FocusUpdate<E> {
  switch (change.kind) {
    case 'in': {
      const to = change.to;
      if (to === 'elsewhere') return { holder: to, mode: 'normal', refocus: false };
      const origin = to.zone ? 'zone-enter' : to.textInput ? originFrom(to.editor, change.from ?? holder) : null;
      return { holder: to, mode: origin ? modeAfterFocus(mode, origin) : mode, refocus: false };
    }
    case 'lost-to-body':
      if (change.pointer === 'chrome') return { holder, mode, refocus: holder !== 'elsewhere' && holder.textInput };
      // Text in a comment zone or widget is being selected: leave focus there; body focus is NORMAL.
      if (change.pointer === 'content') return { holder, mode: 'normal', refocus: false };
      return { holder: 'elsewhere', mode: 'normal', refocus: false };
    case 'pointerdown-on-body':
      return { holder: change.pointer === 'outside' ? 'elsewhere' : holder, mode, refocus: false };
  }
}
