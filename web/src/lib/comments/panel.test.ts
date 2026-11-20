import { describe, expect, it } from 'vitest';
import type { FileEntry } from '../../../../src/shared/types';
import { filterCounts, groupThreads, matchesStatusFilter, shownInDocument } from './panel';
import { thread } from './testdata';

function file(path: string, oldPath?: string): FileEntry {
  return { path, oldPath, status: oldPath ? 'renamed' : 'modified', additions: 1, deletions: 1, binary: false, generated: false, newHash: null, viewed: false, threadCount: 0 };
}

const files = [file('z.go'), file('a/new.go', 'a/old.go')];
const threads = [
  thread('t-open-z', { path: 'z.go', resolution: { startLine: 9, endLine: 9 } }),
  thread('t-early-z', { path: 'z.go', resolution: { startLine: 2, endLine: 3 } }),
  thread('t-resolved', { path: 'a/new.go', status: 'resolved' }),
  thread('t-old-side', { path: 'a/old.go', side: 'old', resolution: { startLine: 4, endLine: 4 } }),
  thread('t-outdated', { path: 'z.go', resolution: { state: 'orphaned', startLine: null, endLine: null, nearLine: 5 } }),
  thread('t-gone', { path: 'gone.go', resolution: { inDiff: false } }),
];

describe('filterCounts', () => {
  it('counts open, resolved, outdated and all', () => {
    expect(filterCounts(threads)).toEqual({ open: 5, resolved: 1, outdated: 1, all: 6 });
  });
});

describe('groupThreads', () => {
  it('groups by file in diff order, not-in-diff last, threads by line', () => {
    const groups = groupThreads(threads, files, 'all');
    expect(groups.map((g) => [g.path, g.inDiff, g.threads.map((t) => t.id)])).toEqual([
      ['z.go', true, ['t-early-z', 't-outdated', 't-open-z']],
      ['a/new.go', true, ['t-resolved', 't-old-side']],
      ['gone.go', false, ['t-gone']],
    ]);
  });

  it('filters', () => {
    expect(groupThreads(threads, files, 'resolved').flatMap((g) => g.threads.map((t) => t.id))).toEqual(['t-resolved']);
    expect(groupThreads(threads, files, 'outdated').flatMap((g) => g.threads.map((t) => t.id))).toEqual(['t-outdated']);
    expect(groupThreads(threads, files, 'open').flatMap((g) => g.threads.map((t) => t.id))).not.toContain('t-resolved');
  });

  it('files an old-side thread of a rename under the new path', () => {
    const groups = groupThreads([threads[3]!], files, 'all');
    expect(groups.map((g) => g.path)).toEqual(['a/new.go']);
  });
});

describe('groupThreads in a files review', () => {
  it('groups by path, all in the review, sorted by path', () => {
    const fileThreads = [
      thread('t-z', { path: 'z.md' }),
      thread('t-a2', { path: 'my notes/a.md', resolution: { startLine: 7, endLine: 7 } }),
      thread('t-a1', { path: 'my notes/a.md', resolution: { startLine: 2, endLine: 2 } }),
    ];
    const groups = groupThreads(fileThreads, [], 'all', { diff: false });
    expect(groups.map((g) => [g.path, g.inDiff, g.threads.map((t) => t.id)])).toEqual([
      ['my notes/a.md', true, ['t-a1', 't-a2']],
      ['z.md', true, ['t-z']],
    ]);
  });
});

describe('matchesStatusFilter', () => {
  it('applies only the open/resolved dimension', () => {
    const open = thread('t-open');
    const resolved = thread('t-done', { status: 'resolved' });
    expect([open, resolved].filter((t) => matchesStatusFilter(t, 'open')).map((t) => t.id)).toEqual(['t-open']);
    expect([open, resolved].filter((t) => matchesStatusFilter(t, 'resolved')).map((t) => t.id)).toEqual(['t-done']);
    expect([open, resolved].filter((t) => matchesStatusFilter(t, 'outdated')).map((t) => t.id)).toEqual(['t-open', 't-done']);
    expect([open, resolved].filter((t) => matchesStatusFilter(t, 'all')).map((t) => t.id)).toEqual(['t-open', 't-done']);
  });
});

describe('shownInDocument', () => {
  it('applies the open/resolved filter but always shows the revealed thread', () => {
    const open = thread('t-open');
    const resolved = thread('t-done', { status: 'resolved' });
    expect(shownInDocument([open, resolved], 'open', null).map((t) => t.id)).toEqual(['t-open']);
    expect(shownInDocument([open, resolved], 'open', 't-done').map((t) => t.id)).toEqual(['t-open', 't-done']);
    expect(shownInDocument([open, resolved], 'resolved', 't-open').map((t) => t.id)).toEqual(['t-open', 't-done']);
  });
});
