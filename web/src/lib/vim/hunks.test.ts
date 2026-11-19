import { describe, expect, it } from 'vitest';
import type { FileEntry } from '../../../../src/shared/types';
import type { LineChange } from '../linemap';
import { hunkFileOrder, hunkRanges, hunkReveal, planHunkJump, StepTimeout, stepTargets, walkHunks, type Hunk, type HunkFile } from './hunks';

function change(os: number, oe: number, ms: number, me: number): LineChange {
  return { originalStartLineNumber: os, originalEndLineNumber: oe, modifiedStartLineNumber: ms, modifiedEndLineNumber: me };
}
function entry(path: string, over: Partial<FileEntry> = {}): FileEntry {
  return { path, status: 'modified', additions: 1, deletions: 1, binary: false, generated: false, newHash: 'h', viewed: false, threadCount: 0, ...over };
}
const h = (start: number, end = start) => ({ start, end });

describe('hunkRanges', () => {
  it('uses modified lines on the new side and original lines on the old side', () => {
    const changes = [change(3, 4, 3, 5), change(10, 10, 11, 11)];
    expect(hunkRanges(changes, 'new', 50)).toEqual([h(3, 5), h(11)]);
    expect(hunkRanges(changes, 'old', 50)).toEqual([h(3, 4), h(10)]);
  });

  it('puts a pure deletion on the new side (also inline mode) at the line after its anchor', () => {
    expect(hunkRanges([change(3, 4, 2, 0)], 'new', 20)).toEqual([h(3)]);
  });

  it('puts a pure insertion on the old side at the line after its anchor', () => {
    expect(hunkRanges([change(3, 0, 4, 5)], 'old', 20)).toEqual([h(4)]);
  });

  it('clamps deletions at the very start and end of the file', () => {
    expect(hunkRanges([change(1, 2, 0, 0)], 'new', 8)).toEqual([h(1)]);
    expect(hunkRanges([change(9, 10, 8, 0)], 'new', 8)).toEqual([h(8)]);
  });

  it('has no hunks without changes', () => {
    expect(hunkRanges([], 'new', 8)).toEqual([]);
  });
});

describe('stepTargets', () => {
  it('goes to the next start after the cursor, skipping the hunk it is in', () => {
    expect(stepTargets([5, 20, 40], 5, 1, 1)).toEqual({ kind: 'line', line: 20 });
    expect(stepTargets([5, 20, 40], 7, 1, 2)).toEqual({ kind: 'line', line: 40 });
  });

  it('goes to the previous start before the cursor', () => {
    expect(stepTargets([5, 20, 40], 25, -1, 1)).toEqual({ kind: 'line', line: 20 });
  });

  it('reports the remaining count and the farthest target when it runs out', () => {
    expect(stepTargets([5, 20], 10, 1, 3)).toEqual({ kind: 'exhausted', remaining: 2, last: 20 });
    expect(stepTargets([5, 20], 30, 1, 1)).toEqual({ kind: 'exhausted', remaining: 1, last: null });
  });
});

describe('hunkFileOrder', () => {
  it('skips binary, unchanged and generated files but keeps the current file', () => {
    const order = [entry('a'), entry('bin', { binary: true, additions: -1 }), entry('same', { additions: 0, deletions: 0 }), entry('gen', { generated: true }), entry('b')];
    expect(hunkFileOrder(order, 'a')).toEqual(['a', 'b']);
    expect(hunkFileOrder(order, 'same')).toEqual(['a', 'same', 'b']);
  });

  it('includes generated files when the current file is generated', () => {
    const order = [entry('a'), entry('gen1', { generated: true }), entry('gen2', { generated: true })];
    expect(hunkFileOrder(order, 'gen1')).toEqual(['a', 'gen1', 'gen2']);
  });

  it('includes added-only and deleted-only files', () => {
    const order = [entry('new', { status: 'added', deletions: 0 }), entry('gone', { status: 'deleted', additions: 0 })];
    expect(hunkFileOrder(order, 'new')).toEqual(['new', 'gone']);
  });
});

describe('planHunkJump', () => {
  it('moves within the current file', () => {
    const files = [{ path: 'a', hunks: [h(5), h(20, 22)] }, { path: 'b', hunks: null }];
    expect(planHunkJump(files, 'a', 6, 1, 1)).toEqual({ kind: 'move', path: 'a', hunk: h(20, 22) });
  });

  it('asks to load the next file when the current one runs out', () => {
    const files = [{ path: 'a', hunks: [h(5)] }, { path: 'b', hunks: null }];
    expect(planHunkJump(files, 'a', 6, 1, 1)).toEqual({ kind: 'load', path: 'b' });
  });

  it('carries the count across files', () => {
    const files = [{ path: 'a', hunks: [h(5), h(20)] }, { path: 'b', hunks: [h(3), h(8), h(12)] }];
    expect(planHunkJump(files, 'a', 10, 1, 3)).toEqual({ kind: 'move', path: 'b', hunk: h(8) });
  });

  it('lands on the last hunk of the previous file going backwards', () => {
    const files = [{ path: 'a', hunks: [h(3), h(30)] }, { path: 'b', hunks: [h(10)] }];
    expect(planHunkJump(files, 'b', 5, -1, 1)).toEqual({ kind: 'move', path: 'a', hunk: h(30) });
  });

  it('passes through files without hunks without consuming the count', () => {
    const files = [{ path: 'a', hunks: [] }, { path: 'ws-only', hunks: [] }, { path: 'c', hunks: [h(1), h(9)] }];
    expect(planHunkJump(files, 'a', 1, 1, 2)).toEqual({ kind: 'move', path: 'c', hunk: h(9) });
  });

  it('treats a single-layout file as one whole-file hunk', () => {
    const files = [{ path: 'a', hunks: [h(4)] }, { path: 'added', hunks: [h(1, 40)] }, { path: 'c', hunks: [h(2)] }];
    expect(planHunkJump(files, 'a', 4, 1, 1)).toEqual({ kind: 'move', path: 'added', hunk: h(1, 40) });
  });

  it('stops at the farthest hunk at the end of the review', () => {
    const files = [{ path: 'a', hunks: [h(5)] }, { path: 'b', hunks: [h(7)] }];
    expect(planHunkJump(files, 'a', 1, 1, 5)).toEqual({ kind: 'end', path: 'b', hunk: h(7) });
  });

  it('reports no hunk when there is none ahead', () => {
    const files = [{ path: 'a', hunks: [h(5)] }, { path: 'b', hunks: [] }];
    expect(planHunkJump(files, 'a', 9, 1, 1)).toEqual({ kind: 'end', path: 'a', hunk: null });
  });

  it('does not wrap at the start of the review', () => {
    const files = [{ path: 'a', hunks: [h(5)] }, { path: 'b', hunks: [h(7)] }];
    expect(planHunkJump(files, 'a', 5, -1, 1)).toEqual({ kind: 'end', path: 'a', hunk: null });
  });
});

describe('hunkReveal', () => {
  it('centers a hunk that fits with context', () => {
    expect(hunkReveal(h(100, 110), 40, 5)).toEqual({ kind: 'center' });
  });

  it('puts a tall hunk near the top with context', () => {
    expect(hunkReveal(h(100, 160), 40, 5)).toEqual({ kind: 'top', line: 95 });
    expect(hunkReveal(h(2, 90), 40, 5)).toEqual({ kind: 'top', line: 1 });
  });
});

describe('walkHunks', () => {
  /** Origin `a` (hunks known); other files answer load() from `onDisk`; every load/show is recorded. */
  function walk(originHunks: Hunk[], originLine: number, onDisk: Record<string, Hunk[] | null>, opts: { showWorks?: boolean } = {}) {
    const calls: string[] = [];
    const files: HunkFile[] = [{ path: 'a', hunks: originHunks }, ...Object.keys(onDisk).map((path) => ({ path, hunks: null }))];
    return {
      calls,
      walk: {
        files,
        originPath: 'a',
        originLine,
        load: async (path: string) => {
          calls.push(`load ${path}`);
          return onDisk[path];
        },
        show: async (path: string) => {
          calls.push(`show ${path}`);
          return opts.showWorks ?? true;
        },
        yielded: () => false,
      },
    };
  }

  it('moves within the origin file without opening others', async () => {
    const { walk: w, calls } = walk([h(3), h(9)], 3, { b: [h(1)] });
    expect(await walkHunks(w, 1, 1)).toEqual({ kind: 'land', hunk: h(9), end: false });
    expect(calls).toEqual([]);
  });

  it('crosses into the next file and lands there (already shown by the load)', async () => {
    const { walk: w, calls } = walk([h(3)], 3, { b: [h(5), h(8)] });
    expect(await walkHunks(w, 1, 1)).toEqual({ kind: 'land', hunk: h(5), end: false });
    expect(calls).toEqual(['load b']);
  });

  it('passes through a file without hunks without using up the count', async () => {
    const { walk: w, calls } = walk([h(3)], 3, { b: [], c: [h(7)] });
    expect(await walkHunks(w, 1, 1)).toEqual({ kind: 'land', hunk: h(7), end: false });
    expect(calls).toEqual(['load b', 'load c']);
  });

  it('carries a count across files', async () => {
    const { walk: w } = walk([h(1), h(10)], 10, { b: [h(5)], c: [h(7), h(20)] });
    expect(await walkHunks(w, 1, 3)).toEqual({ kind: 'land', hunk: h(20), end: false });
  });

  it('walks backwards from the first hunk into the previous file', async () => {
    const files: HunkFile[] = [
      { path: 'z', hunks: null },
      { path: 'a', hunks: [h(4)] },
    ];
    const calls: string[] = [];
    const outcome = await walkHunks(
      {
        files,
        originPath: 'a',
        originLine: 4,
        load: async (path) => {
          calls.push(`load ${path}`);
          return [h(2), h(30)];
        },
        show: async () => true,
        yielded: () => false,
      },
      -1,
      1,
    );
    expect(outcome).toEqual({ kind: 'land', hunk: h(30), end: false });
    expect(calls).toEqual(['load z']);
  });

  it('stops when a load yields to another navigation', async () => {
    const { walk: w, calls } = walk([h(3)], 3, { b: null, c: [h(1)] });
    expect(await walkHunks(w, 1, 1)).toEqual({ kind: 'stopped' });
    expect(calls).toEqual(['load b']);
  });

  it('at the end of the review returns to the origin when no hunk was reached', async () => {
    const { walk: w, calls } = walk([h(3)], 3, { b: [], c: [] });
    expect(await walkHunks(w, 1, 1)).toEqual({ kind: 'none' });
    expect(calls).toEqual(['load b', 'load c', 'show a']);
  });

  it('at the end of the review lands on the farthest hunk, showing its file again', async () => {
    const { walk: w, calls } = walk([h(3)], 3, { b: [h(4)], c: [] });
    expect(await walkHunks(w, 1, 5)).toEqual({ kind: 'land', hunk: h(4), end: true });
    expect(calls).toEqual(['load b', 'load c', 'show b']);
  });

  it('stops when showing a file again yields', async () => {
    const { walk: w } = walk([h(3)], 3, { b: [h(4)], c: [] }, { showWorks: false });
    expect(await walkHunks(w, 1, 5)).toEqual({ kind: 'stopped' });
  });

  it('ends without looping when no file has hunks', async () => {
    const { walk: w, calls } = walk([], 1, { b: [], c: [], d: [] });
    expect(await walkHunks(w, 1, 1)).toEqual({ kind: 'none' });
    expect(calls).toEqual(['load b', 'load c', 'load d', 'show a']);
  });

  it('a stalled load times out; the caller goes back to the origin', async () => {
    const files: HunkFile[] = [
      { path: 'a', hunks: [h(3)] },
      { path: 'b', hunks: null },
    ];
    const outcome = await walkHunks(
      {
        files,
        originPath: 'a',
        originLine: 3,
        load: () => Promise.reject(new StepTimeout()),
        show: async () => true,
        yielded: () => false,
      },
      1,
      1,
    );
    expect(outcome).toEqual({ kind: 'timed-out', leftOrigin: true });
  });

  it('a stalled load after the user navigated elsewhere just stops (never pulls them back)', async () => {
    const files: HunkFile[] = [
      { path: 'a', hunks: [h(3)] },
      { path: 'b', hunks: null },
    ];
    const outcome = await walkHunks(
      {
        files,
        originPath: 'a',
        originLine: 3,
        load: () => Promise.reject(new StepTimeout()),
        show: async () => true,
        yielded: () => true,
      },
      1,
      1,
    );
    expect(outcome).toEqual({ kind: 'stopped' });
  });
});
