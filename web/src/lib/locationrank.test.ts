import { describe, expect, it } from 'vitest';
import { mapOldToNew } from './linemap';
import { isInReview, rankLocations } from './locationrank';

const at = (file: string, line: number, col = 5, endCol = col + 5) => ({
  uri: `file:///repo/${file}`,
  path: `/repo/${file}`,
  range: { startLineNumber: line, startColumn: col, endLineNumber: line, endColumn: endCol },
});

describe('rankLocations', () => {
  it('same file first, then review files, then others, keeping server file order within a rank', () => {
    const items = [
      at('dep/x.go', 3),
      at('pkg/b.go', 9),
      at('main.go', 20),
      at('pkg/a.go', 2),
      at('pkg/b.go', 1),
      at('main.go', 4),
    ];
    const origin = { uri: 'file:///repo/main.go', position: { lineNumber: 50, column: 1 } };
    const { order } = rankLocations(items, origin, new Set(['pkg/a.go', 'pkg/b.go', 'main.go']), '/repo');
    expect(order.map((i) => `${items[i].path}:${items[i].range.startLineNumber}`)).toEqual([
      '/repo/main.go:4',
      '/repo/main.go:20',
      '/repo/pkg/b.go:1',
      '/repo/pkg/b.go:9',
      '/repo/pkg/a.go:2',
      '/repo/dep/x.go:3',
    ]);
  });

  it('start skips the location under the cursor when there is more than one', () => {
    const items = [at('main.go', 4), at('main.go', 10), at('main.go', 20)];
    const origin = { uri: 'file:///repo/main.go', position: { lineNumber: 10, column: 7 } };
    expect(rankLocations(items, origin, new Set(), '/repo').start).toBe(2);
  });

  it('old-side origin mapped to head: same file ranks first and start skips the symbol itself', () => {
    // One line added at new 14: the cursor on old line 16 is the symbol on new line 17.
    const changes = [{ originalStartLineNumber: 13, originalEndLineNumber: 0, modifiedStartLineNumber: 14, modifiedEndLineNumber: 14 }];
    const items = [at('other.go', 1), at('main.go', 16), at('main.go', 17), at('main.go', 20)];
    const origin = { uri: 'file:///repo/main.go', position: { lineNumber: mapOldToNew(16, changes)!, column: 6 } };
    const { order, start } = rankLocations(items, origin, new Set(['main.go']), '/repo');
    expect(order).toEqual([1, 2, 3, 0]);
    expect(items[order[start]].range.startLineNumber).toBe(20);
  });

  it('single result under the cursor -> start 0', () => {
    const origin = { uri: 'file:///repo/main.go', position: { lineNumber: 4, column: 6 } };
    expect(rankLocations([at('main.go', 4)], origin, new Set(), '/repo').start).toBe(0);
  });

  it('no origin (an old-side line that has no head line): server order by rank, start 0', () => {
    const items = [at('dep/x.go', 3), at('main.go', 4)];
    expect(rankLocations(items, null, new Set(['main.go']), '/repo')).toEqual({ order: [1, 0], start: 0 });
  });
});

describe('isInReview', () => {
  it('a review path under the head root; not a dependency, not a non-file uri', () => {
    expect(isInReview('/repo/pkg/a.go', new Set(['pkg/a.go']), '/repo')).toBe(true);
    expect(isInReview('/repo/pkg/b.go', new Set(['pkg/a.go']), '/repo/')).toBe(false);
    expect(isInReview('/gomod/pkg/a.go', new Set(['pkg/a.go']), '/repo')).toBe(false);
    expect(isInReview(null, new Set(['pkg/a.go']), '/repo')).toBe(false);
  });
});
