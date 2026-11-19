import { describe, expect, it } from 'vitest';
import { placeThreads, resolutionKey, threadStops } from './placement';
import { thread } from './testdata';

const target = { path: 'a.go', side: 'new' as const, lineCount: 100 };

describe('placeThreads', () => {
  it('places anchored and changed threads after their end line with a highlight', () => {
    const p = placeThreads(
      [thread('t1', { resolution: { startLine: 3, endLine: 5 } }), thread('t2', { resolution: { state: 'changed', startLine: 10, endLine: 10 } })],
      target,
    );
    expect(p.groups.map((g) => [g.afterLine, g.threads.map((t) => t.thread.id)])).toEqual([
      [5, ['t1']],
      [10, ['t2']],
    ]);
    expect(p.highlights).toEqual([
      { threadId: 't1', startLine: 3, endLine: 5, resolved: false },
      { threadId: 't2', startLine: 10, endLine: 10, resolved: false },
    ]);
  });

  it('places orphaned threads at nearLine as outdated, or leaves them unplaced', () => {
    const p = placeThreads(
      [
        thread('near', { resolution: { state: 'orphaned', startLine: null, endLine: null, nearLine: 7 } }),
        thread('lost', { resolution: { state: 'orphaned', startLine: null, endLine: null, nearLine: null } }),
      ],
      target,
    );
    expect(p.groups).toHaveLength(1);
    expect(p.groups[0]!.afterLine).toBe(7);
    expect(p.groups[0]!.threads[0]!.kind).toBe('outdated');
    expect(p.highlights).toEqual([]);
    expect(p.unplaced.map((t) => t.id)).toEqual(['lost']);
  });

  it('groups threads ending on the same line into one zone, ordered by start line then creation', () => {
    const p = placeThreads(
      [
        thread('late', { createdAt: '2026-11-02T00:00:00Z', resolution: { startLine: 4, endLine: 4 } }),
        thread('wide', { resolution: { startLine: 1, endLine: 4 } }),
        thread('early', { createdAt: '2026-10-01T00:00:00Z', resolution: { startLine: 4, endLine: 4 } }),
      ],
      target,
    );
    expect(p.groups).toHaveLength(1);
    expect(p.groups[0]!.threads.map((t) => t.thread.id)).toEqual(['wide', 'early', 'late']);
    expect(p.glyphs).toEqual([{ line: 4, count: 3, resolved: false, threadIds: ['wide', 'early', 'late'] }]);
  });

  it('ignores threads of other files and sides', () => {
    const p = placeThreads([thread('other', { path: 'b.go' }), thread('old', { side: 'old' })], target);
    expect(p.groups).toEqual([]);
  });

  it('maps old-side threads into an inline editor without highlights or glyphs', () => {
    const p = placeThreads([thread('old', { side: 'old', path: 'before.go', resolution: { startLine: 8, endLine: 9 } }), thread('new', { resolution: { startLine: 9, endLine: 9 } })], {
      ...target,
      oldPath: 'before.go',
      mapOldLineToModified: (l) => l + 1,
    });
    expect(p.groups.map((g) => [g.afterLine, g.mappedFromOld])).toEqual([
      [9, false],
      [10, true],
    ]);
    expect(p.highlights.map((h) => h.threadId)).toEqual(['new']);
    expect(p.glyphs.map((g) => g.threadIds)).toEqual([['new']]);
  });

  it('uses editor-tracked lines when given, and clamps to the line count', () => {
    const p = placeThreads([thread('t1', { resolution: { startLine: 3, endLine: 5 } }), thread('t2', { resolution: { startLine: 200, endLine: 210 } })], {
      ...target,
      tracked: new Map([['t1', { startLine: 6, endLine: 8 }]]),
    });
    expect(p.highlights).toEqual([
      { threadId: 't1', startLine: 6, endLine: 8, resolved: false },
      { threadId: 't2', startLine: 100, endLine: 100, resolved: false },
    ]);
  });

  it('marks glyphs resolved only when every thread on the line is resolved', () => {
    const p = placeThreads(
      [thread('a', { status: 'resolved', resolution: { startLine: 2, endLine: 2 } }), thread('b', { status: 'resolved', resolution: { startLine: 5, endLine: 5 } }), thread('c', { resolution: { startLine: 5, endLine: 5 } })],
      target,
    );
    expect(p.glyphs.map((g) => [g.line, g.resolved])).toEqual([
      [2, true],
      [5, false],
    ]);
  });
});

describe('threadStops', () => {
  it('gives one stop per thread in display order, incl. threads sharing a line and old-side threads mapped inline', () => {
    const p = placeThreads(
      [
        thread('late', { createdAt: '2026-11-02T00:00:00Z', resolution: { startLine: 4, endLine: 4 } }),
        thread('mapped', { side: 'old', path: 'before.go', resolution: { startLine: 3, endLine: 3 } }),
        thread('first', { resolution: { startLine: 1, endLine: 2 } }),
        thread('early', { createdAt: '2026-10-01T00:00:00Z', resolution: { startLine: 4, endLine: 4 } }),
      ],
      { ...target, oldPath: 'before.go', mapOldLineToModified: (l) => l + 1 },
    );
    expect(threadStops(p.groups)).toEqual([
      { line: 2, threadId: 'first' },
      { line: 4, threadId: 'early' },
      { line: 4, threadId: 'late' },
      { line: 4, threadId: 'mapped' },
    ]);
  });
});

describe('resolutionKey', () => {
  it('changes when a chars thread moves within the same lines', () => {
    const before = thread('t', { granularity: 'chars', resolution: { startLine: 2, endLine: 2, start: 10, end: 14 } });
    const after = thread('t', { granularity: 'chars', resolution: { startLine: 2, endLine: 2, start: 12, end: 16 } });
    expect(resolutionKey(after)).not.toBe(resolutionKey(before));
  });

  it('ignores char offsets of line threads', () => {
    const before = thread('t', { resolution: { startLine: 2, endLine: 2, start: 10, end: 20 } });
    const after = thread('t', { resolution: { startLine: 2, endLine: 2, start: 12, end: 22 } });
    expect(resolutionKey(after)).toBe(resolutionKey(before));
  });
});
