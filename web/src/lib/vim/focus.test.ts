import { describe, expect, it } from 'vitest';
import { modeAfterFocus, nextFocus, pointerSpot } from './focus';

describe('modeAfterFocus', () => {
  it('keeps INSERT when the window regains focus (alt-tab back)', () => {
    expect(modeAfterFocus('insert', 'window')).toBe('insert');
  });

  it('keeps the mode when a find/peek widget of the same editor closes', () => {
    expect(modeAfterFocus('insert', 'widget-return')).toBe('insert');
    expect(modeAfterFocus('visual', 'widget-return')).toBe('visual');
  });

  it('returns to NORMAL around comment zones, side switches and other page elements', () => {
    expect(modeAfterFocus('insert', 'zone-enter')).toBe('normal');
    expect(modeAfterFocus('insert', 'zone-return')).toBe('normal');
    expect(modeAfterFocus('insert', 'editor-switch')).toBe('normal');
    expect(modeAfterFocus('visual-line', 'page')).toBe('normal');
  });
});

describe('nextFocus', () => {
  const editor = 'A';
  const other = 'B';
  const text = { editor, zone: false, textInput: true };
  const widget = { editor, zone: false, textInput: false }; // find, peek, rename
  const zone = { editor, zone: true, textInput: false };
  const otherText = { editor: other, zone: false, textInput: true };

  it('keeps INSERT when the same text input regains focus (alt-tab back: no relatedTarget)', () => {
    expect(nextFocus(text, 'insert', { kind: 'in', to: text, from: null })).toEqual({ holder: text, mode: 'insert', refocus: false });
  });

  it('keeps the mode when focus returns from the same editor\'s widget', () => {
    expect(nextFocus(widget, 'insert', { kind: 'in', to: text, from: null }).mode).toBe('insert');
  });

  it('goes NORMAL entering a comment zone, returning from one, or coming from another editor', () => {
    expect(nextFocus(text, 'insert', { kind: 'in', to: zone, from: text }).mode).toBe('normal');
    expect(nextFocus(zone, 'insert', { kind: 'in', to: text, from: null }).mode).toBe('normal');
    expect(nextFocus(otherText, 'visual', { kind: 'in', to: text, from: otherText }).mode).toBe('normal');
  });

  it('goes NORMAL when focus leaves the editors (tree, palette, toolbar)', () => {
    expect(nextFocus(text, 'insert', { kind: 'in', to: 'elsewhere', from: text })).toEqual({ holder: 'elsewhere', mode: 'normal', refocus: false });
  });

  it('palette round trip: back in the editor from elsewhere is NORMAL', () => {
    expect(nextFocus<string>('elsewhere', 'insert', { kind: 'in', to: text, from: null }).mode).toBe('normal');
  });

  it('a click on editor chrome that drops focus to body gives it back and keeps INSERT', () => {
    expect(nextFocus(text, 'insert', { kind: 'lost-to-body', pointer: 'chrome' })).toEqual({ holder: text, mode: 'insert', refocus: true });
  });

  it('selecting comment or widget text leaves focus on body, in NORMAL', () => {
    expect(nextFocus(text, 'insert', { kind: 'lost-to-body', pointer: 'content' })).toEqual({ holder: text, mode: 'normal', refocus: false });
  });

  it('a click on non-focusable page UI (status bar) forgets the editor, NORMAL', () => {
    expect(nextFocus(text, 'insert', { kind: 'lost-to-body', pointer: 'outside' })).toEqual({ holder: 'elsewhere', mode: 'normal', refocus: false });
    expect(nextFocus(text, 'insert', { kind: 'lost-to-body', pointer: null }).holder).toBe('elsewhere');
  });

  it('with focus already on body, only a click outside the editor forgets it', () => {
    expect(nextFocus(text, 'normal', { kind: 'pointerdown-on-body', pointer: 'outside' }).holder).toBe('elsewhere');
    expect(nextFocus(text, 'normal', { kind: 'pointerdown-on-body', pointer: 'chrome' }).holder).toBe(text);
  });
});

describe('pointerSpot', () => {
  it('comment zones and widgets with text are content; the hidden-lines bar and the rest of the editor are chrome', () => {
    expect(pointerSpot({ insideHolderEditor: true, inEditorWidget: true, inHiddenLinesBar: false })).toBe('content');
    expect(pointerSpot({ insideHolderEditor: true, inEditorWidget: true, inHiddenLinesBar: true })).toBe('chrome');
    expect(pointerSpot({ insideHolderEditor: true, inEditorWidget: false, inHiddenLinesBar: false })).toBe('chrome');
    expect(pointerSpot({ insideHolderEditor: false, inEditorWidget: false, inHiddenLinesBar: false })).toBe('outside');
  });

  it('unfolding a hidden region from INSERT gives focus back and keeps INSERT', () => {
    const text = { editor: 'A', zone: false, textInput: true };
    const pointer = pointerSpot({ insideHolderEditor: true, inEditorWidget: true, inHiddenLinesBar: true });
    expect(nextFocus(text, 'insert', { kind: 'lost-to-body', pointer })).toEqual({ holder: text, mode: 'insert', refocus: true });
  });
});
