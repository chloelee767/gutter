import { describe, expect, it } from 'vitest';
import { KeySequence, normalizeKey, undoChord } from './keymap';

const key = (k: string) => ({ key: k, ctrl: false });
const ctrl = (k: string) => ({ key: k, ctrl: true });
const ev = (over: Partial<KeyboardEvent>) =>
  ({ key: 'a', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 65, ...over }) as KeyboardEvent;

describe('KeySequence', () => {
  it('runs single-key motions without a count', () => {
    expect(new KeySequence({ mac: true }).feed(key('j'), 'normal')).toEqual({ kind: 'command', command: 'down', count: null, repeat: true });
  });

  it('applies a count to a motion and to a bracket command', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('5'), 'normal')).toEqual({ kind: 'pending', display: '5' });
    expect(s.feed(key('j'), 'normal')).toMatchObject({ command: 'down', count: 5 });
    s.feed(key('1'), 'normal');
    s.feed(key('2'), 'normal');
    expect(s.feed(key(']'), 'normal')).toEqual({ kind: 'pending', display: '12]' });
    expect(s.feed(key('c'), 'normal')).toMatchObject({ command: 'nextHunk', count: 12 });
  });

  it('treats 0 as line start unless a count is being typed', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('0'), 'normal')).toMatchObject({ command: 'lineStart' });
    s.feed(key('1'), 'normal');
    s.feed(key('0'), 'normal');
    expect(s.feed(key('G'), 'normal')).toMatchObject({ command: 'lastLine', count: 10 });
  });

  it('caps counts at 9999', () => {
    const s = new KeySequence({ mac: true });
    for (const d of '123456') s.feed(key(d), 'normal');
    expect(s.feed(key('j'), 'normal')).toMatchObject({ count: 9999 });
  });

  it('resolves g and z sequences', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('g'), 'normal')).toEqual({ kind: 'pending', display: 'g' });
    expect(s.feed(key('g'), 'normal')).toMatchObject({ command: 'firstLine' });
    s.feed(key('g'), 'normal');
    expect(s.feed(key('r'), 'normal')).toMatchObject({ command: 'references' });
    s.feed(key('z'), 'normal');
    expect(s.feed(key('R'), 'normal')).toMatchObject({ command: 'showUnchanged' });
  });

  it('comments with gcc in normal and gc in visual', () => {
    const s = new KeySequence({ mac: true });
    s.feed(key('g'), 'normal');
    expect(s.feed(key('c'), 'normal')).toEqual({ kind: 'pending', display: 'gc' });
    expect(s.feed(key('c'), 'normal')).toMatchObject({ command: 'comment' });
    s.feed(key('g'), 'visual');
    expect(s.feed(key('c'), 'visual')).toMatchObject({ command: 'comment' });
  });

  it('distinguishes m and M', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('m'), 'normal')).toMatchObject({ command: 'markViewed', repeat: false });
    expect(s.feed(key('M'), 'normal')).toMatchObject({ command: 'markUnviewed' });
  });

  it('accepts Ctrl-w with and without Ctrl on the second key', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(ctrl('w'), 'normal')).toEqual({ kind: 'pending', display: '^W' });
    expect(s.feed(key('h'), 'normal')).toMatchObject({ command: 'paneLeft' });
    s.feed(ctrl('w'), 'normal');
    expect(s.feed(ctrl('w'), 'normal')).toMatchObject({ command: 'paneNext' });
    s.feed(ctrl('w'), 'normal');
    expect(s.feed(ctrl('l'), 'normal')).toMatchObject({ command: 'paneRight' });
  });

  it('swallows an unknown continuation and resets', () => {
    const s = new KeySequence({ mac: true });
    s.feed(key(']'), 'normal');
    expect(s.feed(key('z'), 'normal')).toEqual({ kind: 'swallow' });
    expect(s.pending).toBe('');
  });

  it('cancels a pending sequence on Escape and passes Escape otherwise', () => {
    const s = new KeySequence({ mac: true });
    s.feed(key('3'), 'normal');
    s.feed(key('g'), 'normal');
    expect(s.feed(key('Escape'), 'normal')).toEqual({ kind: 'cancelled' });
    expect(s.pending).toBe('');
    expect(s.feed(key('Escape'), 'normal')).toEqual({ kind: 'pass' });
  });

  it('hints on editing keys and swallows other unmapped printables', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('x'), 'normal')).toEqual({ kind: 'hint', key: 'x' });
    expect(s.feed(key('p'), 'visual')).toEqual({ kind: 'hint', key: 'p' });
    expect(s.feed(key('q'), 'normal')).toEqual({ kind: 'swallow' });
  });

  it('passes ? so the help shortcut keeps working', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('?'), 'normal')).toEqual({ kind: 'pass' });
    expect(s.feed(key('?'), 'visual')).toEqual({ kind: 'pass' });
  });

  it('only knows Ctrl-w sequences in the tree', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('j'), 'tree')).toEqual({ kind: 'pass' });
    expect(s.feed(key('5'), 'tree')).toEqual({ kind: 'pass' });
    s.feed(ctrl('w'), 'tree');
    expect(s.feed(key('l'), 'tree')).toMatchObject({ command: 'paneRight' });
  });

  it('limits yank to visual mode', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('y'), 'normal')).toEqual({ kind: 'swallow' });
    expect(s.feed(key('y'), 'visual')).toMatchObject({ command: 'yank' });
  });

  it('binds the scroll Ctrl keys and Ctrl-i only on macOS', () => {
    for (const k of ['d', 'u', 'f', 'b', 'e', 'y', 'i']) {
      expect(new KeySequence({ mac: true }).feed(ctrl(k), 'normal')).toMatchObject({ kind: 'command' });
      expect(new KeySequence({ mac: false }).feed(ctrl(k), 'normal')).toEqual({ kind: 'pass' });
    }
    expect(new KeySequence({ mac: false }).feed(ctrl('o'), 'normal')).toMatchObject({ command: 'back' });
    expect(new KeySequence({ mac: false }).feed(ctrl('r'), 'normal')).toMatchObject({ command: 'redo' });
  });

  it('passes unmapped Ctrl chords', () => {
    expect(new KeySequence({ mac: true }).feed(ctrl('k'), 'normal')).toEqual({ kind: 'pass' });
  });

  it('swallows a Ctrl chord bound in another mode instead of passing it to the browser', () => {
    expect(new KeySequence({ mac: false }).feed(ctrl('o'), 'visual')).toEqual({ kind: 'swallow' });
    expect(new KeySequence({ mac: false }).feed(ctrl('r'), 'visual')).toEqual({ kind: 'swallow' });
    expect(new KeySequence({ mac: false }).feed(ctrl('e'), 'visual')).toEqual({ kind: 'pass' });
    expect(new KeySequence({ mac: true }).feed(ctrl('e'), 'visual')).toEqual({ kind: 'swallow' });
    expect(new KeySequence({ mac: false }).feed(ctrl('o'), 'tree')).toEqual({ kind: 'pass' });
  });
});

describe('KeySequence with a fallback context (VISUAL entered with the mouse)', () => {
  it('runs a NORMAL-only key through the fallback, marked so the caller leaves VISUAL first', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('/'), 'visual', 'normal')).toEqual({ kind: 'command', command: 'find', count: null, repeat: false, viaFallback: true });
    expect(s.feed(key('g'), 'visual', 'normal')).toEqual({ kind: 'pending', display: 'g' });
    expect(s.feed(key('d'), 'visual', 'normal')).toMatchObject({ command: 'definition', viaFallback: true });
    expect(s.feed(key(']'), 'visual', 'normal')).toEqual({ kind: 'pending', display: ']' });
    expect(s.feed(key('f'), 'visual', 'normal')).toMatchObject({ command: 'nextFile', viaFallback: true });
  });

  it('prefers the VISUAL binding of a key bound in both', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('M'), 'visual', 'normal')).toEqual({ kind: 'command', command: 'viewportMiddle', count: null, repeat: false });
    s.feed(key('g'), 'visual', 'normal');
    expect(s.feed(key('c'), 'visual', 'normal')).toEqual({ kind: 'command', command: 'comment', count: null, repeat: false });
  });

  it('swallows NORMAL-only keys without a fallback', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('/'), 'visual')).toEqual({ kind: 'swallow' });
  });
});

describe('normalizeKey', () => {
  it('ignores IME composition and Meta chords', () => {
    expect(normalizeKey(ev({ isComposing: true }), true)).toBeNull();
    expect(normalizeKey(ev({ key: 'Process', keyCode: 229 }), true)).toBeNull();
    expect(normalizeKey(ev({ key: 'p', metaKey: true }), true)).toBeNull();
  });

  it('keeps printable keys and Escape, drops other named keys', () => {
    expect(normalizeKey(ev({ key: 'G', shiftKey: true }), true)).toEqual({ key: 'G', ctrl: false });
    expect(normalizeKey(ev({ key: 'Escape' }), true)).toEqual({ key: 'Escape', ctrl: false });
    expect(normalizeKey(ev({ key: 'ArrowDown' }), true)).toBeNull();
    expect(normalizeKey(ev({ key: 'F12' }), true)).toBeNull();
  });

  it('lowercases plain Ctrl letters', () => {
    expect(normalizeKey(ev({ key: 'W', ctrlKey: true }), true)).toEqual({ key: 'w', ctrl: true });
  });

  it('leaves Ctrl+Alt+C (comment) and Ctrl+Shift+O (outline) alone', () => {
    expect(normalizeKey(ev({ key: 'c', ctrlKey: true, altKey: true }), true)).toBeNull();
    expect(normalizeKey(ev({ key: 'c', ctrlKey: true, altKey: true }), false)).toBeNull();
    expect(normalizeKey(ev({ key: 'O', ctrlKey: true, shiftKey: true }), false)).toBeNull();
  });

  it('treats Option symbols and AltGr symbols as plain keys', () => {
    expect(normalizeKey(ev({ key: ']', altKey: true }), true)).toEqual({ key: ']', ctrl: false });
    expect(normalizeKey(ev({ key: ']', altKey: true, ctrlKey: true }), false)).toEqual({ key: ']', ctrl: false });
  });

  it('leaves Alt+letter to Monaco off macOS (find toggles Alt+C/W/R/P)', () => {
    expect(normalizeKey(ev({ key: 'c', altKey: true }), false)).toBeNull();
    expect(normalizeKey(ev({ key: 'W', altKey: true, shiftKey: true }), false)).toBeNull();
    expect(normalizeKey(ev({ key: '[', altKey: true }), false)).toEqual({ key: '[', ctrl: false });
  });
});

describe('undoChord', () => {
  it('maps Mod+Z and Mod+Shift+Z', () => {
    expect(undoChord(ev({ key: 'z', metaKey: true }), true)).toBe('undo');
    expect(undoChord(ev({ key: 'z', metaKey: true, shiftKey: true }), true)).toBe('redo');
    expect(undoChord(ev({ key: 'z', ctrlKey: true }), false)).toBe('undo');
    expect(undoChord(ev({ key: 'Z', ctrlKey: true, shiftKey: true }), false)).toBe('redo');
  });

  it('maps Ctrl+Y off macOS only', () => {
    expect(undoChord(ev({ key: 'y', ctrlKey: true }), false)).toBe('redo');
    expect(undoChord(ev({ key: 'y', ctrlKey: true }), true)).toBeNull();
  });

  it('ignores Ctrl+Z on macOS', () => {
    expect(undoChord(ev({ key: 'z', ctrlKey: true }), true)).toBeNull();
  });
});
