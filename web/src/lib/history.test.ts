import { describe, expect, it } from 'vitest';
import { coalescesWithPreviousJump, NavigationHistory, reselectsOpenFile, throttleDelay } from './history';

describe('NavigationHistory', () => {
  it('starts empty', () => {
    const h = new NavigationHistory<string>();
    expect(h.current).toBeNull();
    expect(h.canBack).toBe(false);
    expect(h.canForward).toBe(false);
    expect(h.back()).toBeNull();
  });

  it('moves back and forward through pushed entries', () => {
    const h = new NavigationHistory<string>();
    h.push('a');
    h.push('b');
    h.push('c');
    expect(h.back()?.value).toBe('b');
    expect(h.back()?.value).toBe('a');
    expect(h.back()).toBeNull();
    expect(h.forward()?.value).toBe('b');
    expect(h.current?.value).toBe('b');
  });

  it('drops forward entries on push', () => {
    const h = new NavigationHistory<string>();
    h.push('a');
    h.push('b');
    h.back();
    h.push('c');
    expect(h.canForward).toBe(false);
    expect(h.size).toBe(2);
    expect(h.back()?.value).toBe('a');
  });

  it('updates the current entry in place', () => {
    const h = new NavigationHistory<{ line: number }>();
    h.push({ line: 1 });
    h.push({ line: 5 });
    h.back();
    h.updateCurrent({ line: 3 });
    expect(h.forward()?.value).toEqual({ line: 5 });
    expect(h.back()?.value).toEqual({ line: 3 });
  });

  it('jumps to an entry by id and reports offsets', () => {
    const h = new NavigationHistory<string>();
    const a = h.push('a');
    h.push('b');
    const c = h.push('c');
    expect(h.offsetOf(a.id)).toBe(-2);
    expect(h.goTo(a.id)?.value).toBe('a');
    expect(h.offsetOf(c.id)).toBe(2);
    expect(h.goTo(999)).toBeNull();
    expect(h.current?.value).toBe('a');
  });

  it('caps the number of entries', () => {
    const h = new NavigationHistory<number>(3);
    for (let i = 0; i < 5; i++) h.push(i);
    expect(h.size).toBe(3);
    expect(h.back()?.value).toBe(3);
    expect(h.back()?.value).toBe(2);
    expect(h.back()).toBeNull();
  });

  it('round-trips through JSON, keeping ids and the cursor', () => {
    const h = new NavigationHistory<string>();
    h.push('a');
    const b = h.push('b');
    h.push('c');
    h.back();
    const restored = NavigationHistory.fromJSON<string>(JSON.parse(JSON.stringify(h.toJSON())))!;
    expect(restored.current?.id).toBe(b.id);
    expect(restored.canForward).toBe(true);
    expect(restored.push('d').id).toBeGreaterThan(b.id + 1);
  });

  it('rejects malformed persisted data', () => {
    expect(NavigationHistory.fromJSON(null)).toBeNull();
    expect(NavigationHistory.fromJSON({ entries: [], index: 3, nextId: 1 })).toBeNull();
    expect(NavigationHistory.fromJSON({ entries: [{ value: 'x' }], index: 0, nextId: 2 })).toBeNull();
  });
});

describe('coalescesWithPreviousJump', () => {
  it('coalesces a quick jump from the entry the previous jump pushed, in the same file', () => {
    expect(coalescesWithPreviousJump({ at: 1000, entryId: 7 }, { at: 1499, entryId: 7 }, true)).toBe(true);
  });

  it('pushes after the coalescing window', () => {
    expect(coalescesWithPreviousJump({ at: 1000, entryId: 7 }, { at: 1500, entryId: 7 }, true)).toBe(false);
  });

  it('pushes in another file or from another entry (a navigation in between)', () => {
    expect(coalescesWithPreviousJump({ at: 1000, entryId: 7 }, { at: 1100, entryId: 7 }, false)).toBe(false);
    expect(coalescesWithPreviousJump({ at: 1000, entryId: 7 }, { at: 1100, entryId: 8 }, true)).toBe(false);
  });

  it('pushes the first jump', () => {
    expect(coalescesWithPreviousJump(null, { at: 1000, entryId: 7 }, true)).toBe(false);
  });
});

describe('throttleDelay', () => {
  it('writes at once when the last write is old enough', () => {
    expect(throttleDelay(1000, 1150, 150)).toBe(0);
    expect(throttleDelay(-Infinity, 5, 150)).toBe(0);
  });

  it('waits out the rest of the interval otherwise', () => {
    expect(throttleDelay(1000, 1040, 150)).toBe(110);
  });
});

describe('NavigationHistory rollback (a push the browser refused)', () => {
  it('fromJSON of the state before a push restores the entries, the cursor and the next id', () => {
    const h = new NavigationHistory<string>();
    h.push('a');
    h.push('b');
    h.back();
    const before = h.toJSON();
    h.push('c'); // drops the forward entry b
    const restored = NavigationHistory.fromJSON<string>(before)!;
    expect(restored.current?.value).toBe('a');
    expect(restored.canForward).toBe(true);
    expect(restored.push('d').id).toBe(3); // the refused push's id, which no browser entry carries
  });
});

describe('reselectsOpenFile', () => {
  const main = { kind: 'review-file', path: 'main.go' } as const;

  it('is true for the open file without a line (tree click, palette)', () => {
    expect(reselectsOpenFile(main, { kind: 'review-file', path: 'main.go' }, false)).toBe(true);
  });

  it('is false when leaving the all-files view: the one-file view gets its own entry', () => {
    expect(reselectsOpenFile(main, { kind: 'review-file', path: 'main.go' }, true)).toBe(false);
  });

  it('is false for a line, a thread, another file or the other side', () => {
    expect(reselectsOpenFile(main, { kind: 'review-file', path: 'main.go', line: 3 }, false)).toBe(false);
    expect(reselectsOpenFile(main, { kind: 'review-file', path: 'main.go', threadId: 't1' }, false)).toBe(false);
    expect(reselectsOpenFile(main, { kind: 'review-file', path: 'util.go' }, false)).toBe(false);
    expect(reselectsOpenFile(main, { kind: 'review-file', path: 'main.go', side: 'old' }, false)).toBe(false);
  });

  it('compares a plain file (outside the review) by its absolute path', () => {
    const file = { kind: 'file', absPath: '/repo/notes.md' } as const;
    expect(reselectsOpenFile(file, { kind: 'file', absPath: '/repo/notes.md' }, false)).toBe(true);
    expect(reselectsOpenFile(file, { kind: 'file', absPath: '/repo/todo.md' }, false)).toBe(false);
    expect(reselectsOpenFile(file, { kind: 'review-file', path: 'notes.md' }, false)).toBe(false);
  });

  it('is false without a current entry', () => {
    expect(reselectsOpenFile(null, { kind: 'review-file', path: 'main.go' }, false)).toBe(false);
  });
});
