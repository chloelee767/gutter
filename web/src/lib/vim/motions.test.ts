import { describe, expect, it } from 'vitest';
import { clampNormal, cursorAfterInsert, keywordAt, motionTarget, nearestShownLine, screenLine, verticalLanding, visualFromSelection, visualSelection } from './motions';

const text = (...lines: string[]) => ({ lineCount: lines.length, lineText: (n: number) => lines[n - 1] });
const at = (line: number, column: number) => ({ line, column });

describe('motionTarget', () => {
  it('w moves to the next word start, splitting words from punctuation', () => {
    const t = text('foo.bar baz');
    expect(motionTarget(t, at(1, 1), 'wordNext', null)).toEqual(at(1, 4));
    expect(motionTarget(t, at(1, 4), 'wordNext', null)).toEqual(at(1, 5));
    expect(motionTarget(t, at(1, 1), 'wordNext', 3)).toEqual(at(1, 9));
  });

  it('w wraps at the end of a line and stops on empty lines', () => {
    const t = text('one two', '', '  three');
    expect(motionTarget(t, at(1, 5), 'wordNext', null)).toEqual(at(2, 1));
    expect(motionTarget(t, at(2, 1), 'wordNext', null)).toEqual(at(3, 3));
  });

  it('w stops on the last char of the file', () => {
    expect(motionTarget(text('end'), at(1, 1), 'wordNext', null)).toEqual(at(1, 3));
  });

  it('e lands on the last char of the word, moving at least one char', () => {
    const t = text('foo bar', 'baz');
    expect(motionTarget(t, at(1, 1), 'wordEnd', null)).toEqual(at(1, 3));
    expect(motionTarget(t, at(1, 3), 'wordEnd', null)).toEqual(at(1, 7));
    expect(motionTarget(t, at(1, 7), 'wordEnd', null)).toEqual(at(2, 3));
  });

  it('b moves to the previous word start across lines', () => {
    const t = text('one two', 'three');
    expect(motionTarget(t, at(2, 1), 'wordPrev', null)).toEqual(at(1, 5));
    expect(motionTarget(t, at(1, 6), 'wordPrev', null)).toEqual(at(1, 5));
  });

  it('$ goes to the last char, N$ goes down first, and empty lines clamp to column 1', () => {
    const t = text('abc', 'defgh', '');
    expect(motionTarget(t, at(1, 1), 'lineEnd', null)).toEqual(at(1, 3));
    expect(motionTarget(t, at(1, 1), 'lineEnd', 2)).toEqual(at(2, 5));
    expect(motionTarget(t, at(3, 1), 'lineEnd', null)).toEqual(at(3, 1));
  });

  it('^ goes to the first non-blank and 0 to column 1', () => {
    const t = text('    x = 1');
    expect(motionTarget(t, at(1, 8), 'lineFirstNonBlank', null)).toEqual(at(1, 5));
    expect(motionTarget(t, at(1, 8), 'lineStart', null)).toEqual(at(1, 1));
  });

  it('} and { jump between empty lines', () => {
    const t = text('a', 'b', '', 'c', '', 'd');
    expect(motionTarget(t, at(1, 1), 'paragraphNext', null)).toEqual(at(3, 1));
    expect(motionTarget(t, at(1, 1), 'paragraphNext', 2)).toEqual(at(5, 1));
    expect(motionTarget(t, at(6, 1), 'paragraphPrev', null)).toEqual(at(5, 1));
    expect(motionTarget(t, at(6, 1), 'paragraphNext', null)).toEqual(at(6, 1));
  });

  it('G and gg go to a line by count at its first non-blank', () => {
    const t = text('a', '  b', 'c');
    expect(motionTarget(t, at(1, 1), 'lastLine', null)).toEqual(at(3, 1));
    expect(motionTarget(t, at(3, 1), 'firstLine', 2)).toEqual(at(2, 3));
    expect(motionTarget(t, at(1, 1), 'lastLine', 99)).toEqual(at(3, 1));
  });

  it('l stays on the line', () => {
    expect(motionTarget(text('ab', 'cd'), at(1, 2), 'right', 5)).toEqual(at(1, 2));
  });
});

describe('clampNormal', () => {
  it('keeps the block cursor on a character', () => {
    expect(clampNormal(text('abc'), at(1, 4))).toEqual(at(1, 3));
    expect(clampNormal(text(''), at(1, 3))).toEqual(at(1, 1));
  });
});

describe('cursorAfterInsert', () => {
  it('steps back one character, never past column 1', () => {
    expect(cursorAfterInsert(text('abc'), at(1, 4))).toEqual(at(1, 3));
    expect(cursorAfterInsert(text('abc'), at(1, 2))).toEqual(at(1, 1));
    expect(cursorAfterInsert(text('abc'), at(1, 1))).toEqual(at(1, 1));
    expect(cursorAfterInsert(text(''), at(1, 1))).toEqual(at(1, 1));
  });
});

describe('visualSelection', () => {
  it('includes both ends in char mode, forwards and backwards', () => {
    const t = text('abcdef');
    expect(visualSelection(t, at(1, 2), at(1, 4), 'char')).toEqual({ selectionStartLineNumber: 1, selectionStartColumn: 2, positionLineNumber: 1, positionColumn: 5 });
    expect(visualSelection(t, at(1, 4), at(1, 2), 'char')).toEqual({ selectionStartLineNumber: 1, selectionStartColumn: 5, positionLineNumber: 1, positionColumn: 2 });
  });

  it('selects whole lines in line mode with the cursor on the head line', () => {
    const t = text('ab', 'cde', 'f');
    expect(visualSelection(t, at(1, 2), at(3, 1), 'line')).toEqual({ selectionStartLineNumber: 1, selectionStartColumn: 1, positionLineNumber: 3, positionColumn: 2 });
    expect(visualSelection(t, at(3, 1), at(1, 2), 'line')).toEqual({ selectionStartLineNumber: 3, selectionStartColumn: 2, positionLineNumber: 1, positionColumn: 1 });
  });
});

describe('visualFromSelection', () => {
  const t = text('abcdef', 'gh', '');

  it('turns an exclusive forward selection into an inclusive head', () => {
    expect(visualFromSelection(t, { selectionStartLineNumber: 1, selectionStartColumn: 2, positionLineNumber: 1, positionColumn: 5 })).toEqual({ anchor: at(1, 2), head: at(1, 4) });
  });

  it('keeps a backward selection head as is', () => {
    expect(visualFromSelection(t, { selectionStartLineNumber: 2, selectionStartColumn: 5, positionLineNumber: 1, positionColumn: 3 })).toEqual({ anchor: at(2, 4), head: at(1, 3) });
  });

  it('ends a forward selection reaching column 1 of a later line on the previous line', () => {
    expect(visualFromSelection(t, { selectionStartLineNumber: 1, selectionStartColumn: 1, positionLineNumber: 2, positionColumn: 1 })).toEqual({ anchor: at(1, 1), head: at(1, 6) });
    expect(visualFromSelection(t, { selectionStartLineNumber: 1, selectionStartColumn: 1, positionLineNumber: 3, positionColumn: 1 })).toEqual({ anchor: at(1, 1), head: at(2, 2) });
    expect(visualFromSelection(t, { selectionStartLineNumber: 2, selectionStartColumn: 1, positionLineNumber: 3, positionColumn: 1 })).toEqual({ anchor: at(2, 1), head: at(2, 2) });
  });

  it('ends the anchor of a backward selection starting at column 1 of a later line on the previous line', () => {
    expect(visualFromSelection(t, { selectionStartLineNumber: 2, selectionStartColumn: 1, positionLineNumber: 1, positionColumn: 3 })).toEqual({ anchor: at(1, 6), head: at(1, 3) });
    expect(visualFromSelection(t, { selectionStartLineNumber: 3, selectionStartColumn: 1, positionLineNumber: 1, positionColumn: 3 })).toEqual({ anchor: at(2, 2), head: at(1, 3) });
  });

  it('puts the head on the anchor for an empty selection', () => {
    expect(visualFromSelection(t, { selectionStartLineNumber: 1, selectionStartColumn: 4, positionLineNumber: 1, positionColumn: 4 })).toEqual({ anchor: at(1, 4), head: at(1, 4) });
    expect(visualFromSelection(t, { selectionStartLineNumber: 3, selectionStartColumn: 1, positionLineNumber: 3, positionColumn: 1 })).toEqual({ anchor: at(3, 1), head: at(3, 1) });
  });
});

describe('verticalLanding', () => {
  it('stays put when the view line did not change (j on the last line, k on the first)', () => {
    const t = text('first line', 'last line');
    expect(verticalLanding(t, at(2, 3), at(2, 10), false, 3)).toEqual(at(2, 3));
    expect(verticalLanding(t, at(1, 5), at(1, 1), false, 5)).toEqual(at(1, 5));
  });

  it('uses the wanted column on another line, clamped to its last char', () => {
    const t = text('a long line here', '}', 'another long line');
    expect(verticalLanding(t, at(1, 12), at(2, 2), true, 12)).toEqual(at(2, 1));
    expect(verticalLanding(t, at(2, 1), at(3, 2), true, 12)).toEqual(at(3, 12));
  });

  it('lands on the last char after $ (Infinity) and on column 1 of an empty line', () => {
    const t = text('abc', '', 'abcdef');
    expect(verticalLanding(t, at(1, 3), at(2, 1), true, Infinity)).toEqual(at(2, 1));
    expect(verticalLanding(t, at(2, 1), at(3, 1), true, Infinity)).toEqual(at(3, 6));
  });

  it("keeps Monaco's column when moving to another wrapped segment of the same line", () => {
    const t = text('a very long wrapped line');
    expect(verticalLanding(t, at(1, 3), at(1, 15), true, 3)).toEqual(at(1, 15));
  });
});

describe('keywordAt', () => {
  it('returns the whole keyword wherever the cursor is in it', () => {
    expect(keywordAt('x = foo_bar1(y)', 5)).toEqual({ start: 5, end: 13 });
    expect(keywordAt('x = foo_bar1(y)', 8)).toEqual({ start: 5, end: 13 });
    expect(keywordAt('x = foo_bar1(y)', 12)).toEqual({ start: 5, end: 13 });
  });

  it('takes the next keyword on the line when the cursor is not on one', () => {
    expect(keywordAt('x = foo(y)', 2)).toEqual({ start: 5, end: 8 });
    expect(keywordAt('  (bar)', 1)).toEqual({ start: 4, end: 7 });
  });

  it('returns null when the rest of the line has no keyword', () => {
    expect(keywordAt('foo();', 4)).toBeNull();
    expect(keywordAt('', 1)).toBeNull();
  });
});

describe('screenLine', () => {
  const onScreen = [10, 11, 12, 40, 41];

  it('H / L: the top / bottom line on screen, or the Nth from there', () => {
    expect(screenLine(onScreen, 'top', 1)).toBe(10);
    expect(screenLine(onScreen, 'top', 3)).toBe(12);
    expect(screenLine(onScreen, 'bottom', 1)).toBe(41);
    expect(screenLine(onScreen, 'bottom', 2)).toBe(40);
  });

  it('clamps a count larger than the screen', () => {
    expect(screenLine(onScreen, 'top', 99)).toBe(41);
    expect(screenLine(onScreen, 'bottom', 99)).toBe(10);
  });

  it('M: the middle line on screen, skipping hidden lines', () => {
    expect(screenLine(onScreen, 'middle', 1)).toBe(12);
  });

  it('has no line without lines on screen', () => {
    expect(screenLine([], 'top', 1)).toBeNull();
  });
});

describe('nearestShownLine', () => {
  const shown = [
    { start: 7, end: 30 },
    { start: 60, end: 90 },
  ];

  it('keeps a shown line', () => {
    expect(nearestShownLine(shown, 12)).toBe(12);
    expect(nearestShownLine(shown, 60)).toBe(60);
  });

  it('moves a hidden line to the nearest shown one', () => {
    expect(nearestShownLine(shown, 1)).toBe(7);
    expect(nearestShownLine(shown, 35)).toBe(30);
    expect(nearestShownLine(shown, 58)).toBe(60);
    expect(nearestShownLine(shown, 245)).toBe(90);
  });

  it('has no answer without shown lines', () => {
    expect(nearestShownLine([], 5)).toBeNull();
  });
});
