import { describe, expect, it } from 'vitest';
import { chordCode, matchesChord } from './keys';

const none = { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };

describe('matchesChord', () => {
  it('Mod is Cmd on macOS and Ctrl elsewhere', () => {
    const cmdP = { ...none, key: 'p', code: 'KeyP', metaKey: true };
    const ctrlP = { ...none, key: 'p', code: 'KeyP', ctrlKey: true };
    expect(matchesChord(cmdP, 'Mod+P', true)).toBe(true);
    expect(matchesChord(ctrlP, 'Mod+P', true)).toBe(false);
    expect(matchesChord(ctrlP, 'Mod+P', false)).toBe(true);
    expect(matchesChord(cmdP, 'Mod+P', false)).toBe(false);
  });

  it('matches the physical key: macOS Alt+J types "∆"', () => {
    expect(matchesChord({ ...none, key: '∆', code: 'KeyJ', altKey: true }, 'Alt+J', true)).toBe(true);
  });

  it('needs exactly the modifiers of the chord', () => {
    const ctrlMinus = { ...none, key: '-', code: 'Minus', ctrlKey: true };
    expect(matchesChord(ctrlMinus, 'Ctrl+-', true)).toBe(true);
    expect(matchesChord({ ...ctrlMinus, shiftKey: true, key: '_' }, 'Ctrl+-', true)).toBe(false);
    expect(matchesChord({ ...ctrlMinus, shiftKey: true, key: '_' }, 'Ctrl+Shift+-', true)).toBe(true);
    expect(matchesChord({ ...none, key: 'c', code: 'KeyC', altKey: true, ctrlKey: true }, 'Alt+C', true)).toBe(false);
  });

  it('a typed symbol matches by character, whatever Shift it took', () => {
    expect(matchesChord({ ...none, key: '?', code: 'Slash', shiftKey: true }, '?', true)).toBe(true);
    expect(matchesChord({ ...none, key: '/', code: 'Slash' }, '?', true)).toBe(false);
  });

  it('falls back to the key when the event has no code', () => {
    expect(matchesChord({ ...none, key: 'g', code: '', ctrlKey: true }, 'Ctrl+G', false)).toBe(true);
  });

  it('a mouse chord matches no key event', () => {
    expect(chordCode('Mod+Click')).toBeNull();
    expect(matchesChord({ ...none, key: 'Click', code: '', metaKey: true }, 'Mod+Click', true)).toBe(false);
  });
});
