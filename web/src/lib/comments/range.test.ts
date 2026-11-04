import { describe, expect, it } from 'vitest';
import { GutterRangeTracker, selectionToLines } from './range';

describe('selectionToLines', () => {
  it('excludes a trailing line selected only up to column 1', () => {
    expect(selectionToLines({ startLineNumber: 3, startColumn: 1, endLineNumber: 6, endColumn: 1 })).toEqual({ startLine: 3, endLine: 5 });
  });
  it('keeps a single-line cursor', () => {
    expect(selectionToLines({ startLineNumber: 4, startColumn: 1, endLineNumber: 4, endColumn: 1 })).toEqual({ startLine: 4, endLine: 4 });
  });
  it('includes a partially selected last line', () => {
    expect(selectionToLines({ startLineNumber: 3, startColumn: 5, endLineNumber: 6, endColumn: 2 })).toEqual({ startLine: 3, endLine: 6 });
  });
});

describe('GutterRangeTracker', () => {
  it('click selects one line', () => {
    const t = new GutterRangeTracker();
    t.begin(7, false);
    expect(t.end()).toEqual({ startLine: 7, endLine: 7 });
  });

  it('drag selects a range in either direction', () => {
    const t = new GutterRangeTracker();
    t.begin(10, false);
    t.move(12);
    expect(t.end()).toEqual({ startLine: 10, endLine: 12 });
    t.begin(10, false);
    t.move(4);
    expect(t.end()).toEqual({ startLine: 4, endLine: 10 });
  });

  it('shift-click extends from the last clicked line', () => {
    const t = new GutterRangeTracker();
    t.begin(5, false);
    t.end();
    t.begin(9, true);
    expect(t.end()).toEqual({ startLine: 5, endLine: 9 });
  });

  it('shift-click without a previous click selects just that line', () => {
    const t = new GutterRangeTracker();
    t.begin(9, true);
    expect(t.end()).toEqual({ startLine: 9, endLine: 9 });
  });

  it('ignores moves when no gesture is active', () => {
    const t = new GutterRangeTracker();
    expect(t.move(3)).toBeNull();
    expect(t.active).toBe(false);
  });
});
