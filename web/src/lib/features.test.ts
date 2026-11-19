import { describe, expect, it } from 'vitest';
import type { ReviewView, TreeEntry } from '../../../src/shared/types';
import { thread } from './comments/testdata';
import { adjacentCommentedFile, commentedFiles, hasDiff, openThreadCount, readmeOf, viewedEnabled } from './features';

function review(over: Partial<ReviewView>): ReviewView {
  return {
    id: 'r1',
    title: 'Files',
    repoRoot: '/notes',
    repoName: 'notes',
    headRoot: '/notes',
    editable: true,
    target: { kind: 'files' },
    base: null,
    head: { label: 'folder', oid: null, shortOid: null },
    features: { diff: false, viewed: false, git: false },
    files: [],
    threads: [],
    warnings: [],
    ...over,
  };
}

const filesReview = review({});
const diffReview = review({
  title: 'Local changes vs HEAD',
  target: { kind: 'local', base: 'HEAD', mergeBase: false },
  base: { label: 'HEAD', oid: 'abc', shortOid: 'abc' },
  head: { label: 'working tree', oid: null, shortOid: null },
  features: { diff: true, viewed: true, git: true },
});

describe('feature flags', () => {
  it('reads a files review', () => {
    expect(hasDiff(filesReview)).toBe(false);
    expect(viewedEnabled(filesReview)).toBe(false);
  });

  it('reads a diff review', () => {
    expect(hasDiff(diffReview)).toBe(true);
    expect(viewedEnabled(diffReview)).toBe(true);
  });
});

describe('commentedFiles', () => {
  it('lists paths with open threads once, sorted, ignoring resolved threads', () => {
    const threads = [
      thread('t1', { path: 'zeta.md' }),
      thread('t2', { path: 'docs/plan.md' }),
      thread('t3', { path: 'zeta.md' }),
      thread('t4', { path: 'alpha.md', status: 'resolved' }),
      thread('t5', { path: 'my notes/plan v2.md' }),
    ];
    expect(commentedFiles(review({ threads }))).toEqual(['docs/plan.md', 'my notes/plan v2.md', 'zeta.md']);
  });
});

describe('openThreadCount', () => {
  it('counts open threads only', () => {
    const threads = [thread('t1'), thread('t2', { status: 'resolved' }), thread('t3', { path: 'b.md' })];
    expect(openThreadCount(review({ threads }))).toBe(2);
  });

  it('is 0 before the review loads', () => {
    expect(openThreadCount(null)).toBe(0);
  });
});

describe('adjacentCommentedFile', () => {
  const paths = ['b.md', 'd/e.md', 'f.md'];

  it('steps forward and back from a commented file', () => {
    expect(adjacentCommentedFile(paths, 'b.md', 1, 1)).toBe('d/e.md');
    expect(adjacentCommentedFile(paths, 'f.md', -1, 2)).toBe('b.md');
  });

  it('steps from a file without comments to the nearest commented one in that direction', () => {
    expect(adjacentCommentedFile(paths, 'c.md', 1, 1)).toBe('d/e.md');
    expect(adjacentCommentedFile(paths, 'c.md', -1, 1)).toBe('b.md');
  });

  it('starts at the first or last when nothing is open', () => {
    expect(adjacentCommentedFile(paths, null, 1, 1)).toBe('b.md');
    expect(adjacentCommentedFile(paths, null, -1, 1)).toBe('f.md');
  });

  it('stops at the ends without wrapping; a count past the end lands on the last', () => {
    expect(adjacentCommentedFile(paths, 'f.md', 1, 1)).toBeNull();
    expect(adjacentCommentedFile(paths, 'b.md', -1, 1)).toBeNull();
    expect(adjacentCommentedFile(paths, 'b.md', 1, 5)).toBe('f.md');
    expect(adjacentCommentedFile([], null, 1, 1)).toBeNull();
  });
});

describe('readmeOf', () => {
  const file = (name: string): TreeEntry => ({ name, path: name, kind: 'file' });
  const dir = (name: string): TreeEntry => ({ name, path: name, kind: 'dir' });

  it('prefers README.md', () => {
    expect(readmeOf([dir('README'), file('README'), file('README.md'), file('a.go')])).toBe('README.md');
  });

  it('falls back to any README* file, case-insensitively', () => {
    expect(readmeOf([dir('README.d'), file('Readme.txt'), file('z.md')])).toBe('Readme.txt');
  });

  it('is null without one', () => {
    expect(readmeOf([dir('docs'), file('plan.md')])).toBeNull();
  });
});
