import { describe, expect, it } from 'vitest';
import type { LineChange } from '../linemap';
import type { TextLines } from './motions';
import { landingOnSide, paneTarget } from './windows';

function change(os: number, oe: number, ms: number, me: number): LineChange {
  return { originalStartLineNumber: os, originalEndLineNumber: oe, modifiedStartLineNumber: ms, modifiedEndLineNumber: me };
}

function lines(...text: string[]): TextLines {
  return { lineCount: text.length, lineText: (line) => text[line - 1] };
}

describe('paneTarget', () => {
  it('moves left and right without wrapping', () => {
    expect(paneTarget(['tree', 'old', 'new'], 'new', 'left')).toBe('old');
    expect(paneTarget(['tree', 'old', 'new'], 'old', 'left')).toBe('tree');
    expect(paneTarget(['tree', 'old', 'new'], 'tree', 'left')).toBeNull();
    expect(paneTarget(['tree', 'old', 'new'], 'new', 'right')).toBeNull();
  });

  it('skips the old side when it is not shown (inline, single file)', () => {
    expect(paneTarget(['tree', 'new'], 'new', 'left')).toBe('tree');
    expect(paneTarget(['tree', 'new'], 'tree', 'right')).toBe('new');
  });

  it('cycles with next', () => {
    expect(paneTarget(['tree', 'old', 'new'], 'new', 'next')).toBe('tree');
    expect(paneTarget(['tree', 'old', 'new'], 'tree', 'next')).toBe('old');
  });

  it('reaches the tree from a view without an editor', () => {
    expect(paneTarget(['tree'], 'new', 'left')).toBe('tree');
    expect(paneTarget(['tree'], 'new', 'next')).toBe('tree');
    expect(paneTarget(['tree'], 'new', 'right')).toBeNull();
  });

  it('stays put when the tree is the only pane', () => {
    expect(paneTarget(['tree'], 'tree', 'right')).toBeNull();
    expect(paneTarget(['tree'], 'tree', 'next')).toBeNull();
  });
});

describe('landingOnSide', () => {
  it('keeps the column on an unchanged line', () => {
    // new lines 2-3 inserted after old line 1
    const oldText = lines('a()', 'b()');
    const newText = lines('a()', 'x', 'y', 'b()');
    const changes = [change(1, 0, 2, 3)];
    expect(landingOnSide('old', { line: 4, column: 2 }, changes, newText, oldText)).toEqual({ line: 2, column: 2 });
    expect(landingOnSide('new', { line: 2, column: 3 }, changes, oldText, newText)).toEqual({ line: 4, column: 3 });
  });

  it('shifts the column by the indentation change', () => {
    const oldText = lines('  call()');
    const newText = lines('    call()');
    const changes = [change(1, 1, 1, 1)];
    expect(landingOnSide('old', { line: 1, column: 7 }, changes, newText, oldText)).toEqual({ line: 1, column: 5 });
  });

  it('lands a changed new line on the first non-blank of the end of the replaced block', () => {
    // old 2-3 replaced by new 2
    const oldText = lines('a', '  old1', '  old2', 'b');
    const newText = lines('a', 'fresh', 'b');
    expect(landingOnSide('old', { line: 2, column: 4 }, [change(2, 3, 2, 2)], newText, oldText)).toEqual({ line: 3, column: 3 });
  });

  it('lands a deleted old line on the line the deletion follows', () => {
    const oldText = lines('a', 'gone', 'b');
    const newText = lines('a', 'b');
    expect(landingOnSide('new', { line: 2, column: 2 }, [change(2, 2, 1, 0)], oldText, newText)).toEqual({ line: 1, column: 1 });
  });

  it('lands a deletion at the top of the file on line 1', () => {
    const oldText = lines('gone', 'a');
    const newText = lines('a');
    expect(landingOnSide('new', { line: 1, column: 3 }, [change(1, 1, 0, 0)], oldText, newText)).toEqual({ line: 1, column: 1 });
  });

  it('keeps the block cursor on a character when trailing whitespace differs', () => {
    const oldText = lines('end;  ');
    const newText = lines('end;');
    expect(landingOnSide('new', { line: 1, column: 6 }, [change(1, 1, 1, 1)], oldText, newText)).toEqual({ line: 1, column: 4 });
  });
});
