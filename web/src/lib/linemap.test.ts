import { describe, expect, it } from 'vitest';
import { mapColumn, mapNewToOld, mapOldToNew, newLineToOriginalAnchor, oldLineToModifiedAnchor, type LineChange } from './linemap';

function change(os: number, oe: number, ms: number, me: number): LineChange {
  return { originalStartLineNumber: os, originalEndLineNumber: oe, modifiedStartLineNumber: ms, modifiedEndLineNumber: me };
}

describe('mapOldToNew', () => {
  it('maps identically without changes', () => {
    expect(mapOldToNew(7, [])).toBe(7);
  });

  it('shifts lines after an insertion', () => {
    // 2 lines inserted after old line 3 (new lines 4-5)
    const changes = [change(3, 0, 4, 5)];
    expect(mapOldToNew(3, changes)).toBe(3);
    expect(mapOldToNew(4, changes)).toBe(6);
  });

  it('shifts lines after a deletion and rejects deleted lines', () => {
    // old lines 3-4 deleted, after new line 2
    const changes = [change(3, 4, 2, 0)];
    expect(mapOldToNew(2, changes)).toBe(2);
    expect(mapOldToNew(3, changes)).toBeNull();
    expect(mapOldToNew(4, changes)).toBeNull();
    expect(mapOldToNew(5, changes)).toBe(3);
  });

  it('handles a modification with different sizes and multiple changes', () => {
    // old 2-3 replaced by new 2-5 (+2), insertion of 1 line after old 8 (new 11)
    const changes = [change(2, 3, 2, 5), change(8, 0, 11, 11)];
    expect(mapOldToNew(1, changes)).toBe(1);
    expect(mapOldToNew(2, changes)).toBeNull();
    expect(mapOldToNew(4, changes)).toBe(6);
    expect(mapOldToNew(8, changes)).toBe(10);
    expect(mapOldToNew(9, changes)).toBe(12);
  });

  it('handles an insertion at the top of the file', () => {
    const changes = [change(0, 0, 1, 2)];
    expect(mapOldToNew(1, changes)).toBe(3);
  });
});

describe('mapNewToOld', () => {
  it('is the inverse on unchanged lines', () => {
    const changes = [change(2, 3, 2, 5), change(8, 0, 11, 11)];
    expect(mapNewToOld(6, changes)).toBe(4);
    expect(mapNewToOld(3, changes)).toBeNull();
    expect(mapNewToOld(11, changes)).toBeNull();
    expect(mapNewToOld(12, changes)).toBe(9);
  });
});

describe('oldLineToModifiedAnchor', () => {
  it('anchors deleted lines to the line the deletion follows', () => {
    expect(oldLineToModifiedAnchor(4, [change(3, 4, 2, 0)])).toBe(2);
  });

  it('anchors replaced lines to the end of the replacement', () => {
    expect(oldLineToModifiedAnchor(2, [change(2, 3, 2, 5)])).toBe(5);
  });

  it('maps unchanged lines', () => {
    expect(oldLineToModifiedAnchor(6, [change(2, 3, 2, 5)])).toBe(8);
  });
});

describe('mapColumn', () => {
  it('keeps the column on identical lines', () => {
    expect(mapColumn(5, 'foo(bar)', 'foo(bar)')).toBe(5);
  });

  it('shifts by the indentation difference', () => {
    expect(mapColumn(6, '\tfoo(bar)', '\t\tfoo(bar)')).toBe(7);
  });

  it('rejects lines with different code', () => {
    expect(mapColumn(2, 'foo(bar)', 'foo(baz)')).toBeNull();
  });
});

describe('newLineToOriginalAnchor', () => {
  it('maps unchanged lines', () => {
    expect(newLineToOriginalAnchor(8, [change(2, 3, 2, 5)])).toBe(6);
  });

  it('anchors replaced lines to the end of the replaced block', () => {
    expect(newLineToOriginalAnchor(4, [change(2, 3, 2, 5)])).toBe(3);
  });

  it('anchors inserted lines to the line the insertion follows', () => {
    expect(newLineToOriginalAnchor(5, [change(3, 0, 4, 5)])).toBe(3);
    expect(newLineToOriginalAnchor(1, [change(0, 0, 1, 2)])).toBe(1);
  });
});
