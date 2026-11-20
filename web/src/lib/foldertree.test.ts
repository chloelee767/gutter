import { describe, expect, it } from 'vitest';
import type { TreeListing } from '../../../src/shared/types';
import { thread } from './comments/testdata';
import { expandedKey, loadedAncestors, pruneListings, rollUpCounts, visibleFolderRows } from './foldertree';

describe('rollUpCounts', () => {
  it('counts open threads per file and on every ancestor folder, with the root total under the empty path', () => {
    const threads = [
      thread('t1', { path: 'a/b/c.md' }),
      thread('t2', { path: 'a/b/c.md' }),
      thread('t3', { path: 'a/d.md' }),
      thread('t4', { path: 'a/d.md', status: 'resolved' }),
      thread('t5', { path: 'e.md', status: 'resolved' }),
    ];
    expect(Object.fromEntries(rollUpCounts(threads))).toEqual({ 'a/b/c.md': 2, 'a/b': 2, 'a/d.md': 1, a: 3, '': 3 });
  });

  it('is empty without open threads', () => {
    expect(rollUpCounts([]).size).toBe(0);
  });
});

describe('expandedKey', () => {
  it('is per review', () => {
    expect(expandedKey('abc123')).toBe('gutter.tree.abc123');
  });
});

describe('visibleFolderRows', () => {
  const listings = new Map<string, TreeListing>([
    [
      '',
      {
        dir: '',
        entries: [
          { name: 'docs', path: 'docs', kind: 'dir' },
          { name: 'pkg', path: 'pkg', kind: 'dir' },
          { name: 'README.md', path: 'README.md', kind: 'file' },
        ],
        truncated: false,
      },
    ],
    [
      'docs',
      {
        dir: 'docs',
        entries: [
          { name: 'my notes', path: 'docs/my notes', kind: 'dir' },
          { name: 'plan.md', path: 'docs/plan.md', kind: 'file' },
        ],
        truncated: true,
      },
    ],
    ['docs/my notes', { dir: 'docs/my notes', entries: [{ name: 'plan v2.md', path: 'docs/my notes/plan v2.md', kind: 'file' }], truncated: false }],
    ['pkg', { dir: 'pkg', entries: [{ name: 'main.go', path: 'pkg/main.go', kind: 'file' }], truncated: false }],
  ]);

  it('shows only the root listing when nothing is expanded', () => {
    expect(visibleFolderRows(listings, new Set())).toEqual([
      { path: 'docs', name: 'docs', kind: 'dir', depth: 0 },
      { path: 'pkg', name: 'pkg', kind: 'dir', depth: 0 },
      { path: 'README.md', name: 'README.md', kind: 'file', depth: 0 },
    ]);
  });

  it('nests expanded folders and appends a truncated row after a truncated listing', () => {
    expect(visibleFolderRows(listings, new Set(['docs', 'docs/my notes']))).toEqual([
      { path: 'docs', name: 'docs', kind: 'dir', depth: 0 },
      { path: 'docs/my notes', name: 'my notes', kind: 'dir', depth: 1 },
      { path: 'docs/my notes/plan v2.md', name: 'plan v2.md', kind: 'file', depth: 2 },
      { path: 'docs/plan.md', name: 'plan.md', kind: 'file', depth: 1 },
      { path: 'docs', name: 'docs', kind: 'file', depth: 1, truncated: true },
      { path: 'pkg', name: 'pkg', kind: 'dir', depth: 0 },
      { path: 'README.md', name: 'README.md', kind: 'file', depth: 0 },
    ]);
  });

  it('hides the children of a collapsed folder even when its expanded subfolders stay remembered', () => {
    expect(visibleFolderRows(listings, new Set(['docs/my notes', 'pkg']))).toEqual([
      { path: 'docs', name: 'docs', kind: 'dir', depth: 0 },
      { path: 'pkg', name: 'pkg', kind: 'dir', depth: 0 },
      { path: 'pkg/main.go', name: 'main.go', kind: 'file', depth: 1 },
      { path: 'README.md', name: 'README.md', kind: 'file', depth: 0 },
    ]);
  });

  it('shows nothing under an expanded folder whose listing has not loaded yet', () => {
    const rootOnly = new Map([['', listings.get('')!]]);
    expect(visibleFolderRows(rootOnly, new Set(['docs'])).map((r) => r.path)).toEqual(['docs', 'pkg', 'README.md']);
  });

  it('shows a could-not-load row under an expanded folder whose load failed', () => {
    const rootOnly = new Map([['', listings.get('')!]]);
    expect(visibleFolderRows(rootOnly, new Set(['docs', 'pkg']), new Map([['docs', 'HTTP 500']]))).toEqual([
      { path: 'docs', name: 'docs', kind: 'dir', depth: 0 },
      { path: 'docs', name: 'docs', kind: 'file', depth: 1, error: 'HTTP 500' },
      { path: 'pkg', name: 'pkg', kind: 'dir', depth: 0 },
      { path: 'README.md', name: 'README.md', kind: 'file', depth: 0 },
    ]);
  });

  it('is empty before the root listing loads', () => {
    expect(visibleFolderRows(new Map(), new Set())).toEqual([]);
  });
});

describe('loadedAncestors', () => {
  it('lists the loaded folders whose listing a change under them can alter', () => {
    const loaded = ['', 'docs', 'docs/my notes', 'pkg'];
    expect(loadedAncestors(['docs/my notes/new/x.md'], loaded)).toEqual(['', 'docs', 'docs/my notes']);
    expect(loadedAncestors(['pkg'], loaded)).toEqual(['', 'pkg']);
    expect(loadedAncestors(['docsy.md'], loaded)).toEqual(['']);
  });
});

describe('pruneListings', () => {
  it('stores the new listing and drops cached listings of subfolders it no longer has', () => {
    const cached = new Map<string, TreeListing>([
      ['', { dir: '', entries: [{ name: 'docs', path: 'docs', kind: 'dir' }], truncated: false }],
      ['docs', { dir: 'docs', entries: [{ name: 'old', path: 'docs/old', kind: 'dir' }, { name: 'kept', path: 'docs/kept', kind: 'dir' }], truncated: false }],
      ['docs/old', { dir: 'docs/old', entries: [{ name: 'deep', path: 'docs/old/deep', kind: 'dir' }], truncated: false }],
      ['docs/old/deep', { dir: 'docs/old/deep', entries: [], truncated: false }],
      ['docs/kept', { dir: 'docs/kept', entries: [], truncated: false }],
      ['docsy', { dir: 'docsy', entries: [], truncated: false }],
    ]);
    const refetched: TreeListing = { dir: 'docs', entries: [{ name: 'kept', path: 'docs/kept', kind: 'dir' }], truncated: false };
    const next = pruneListings(cached, refetched);
    expect([...next.keys()].sort()).toEqual(['', 'docs', 'docs/kept', 'docsy']);
    expect(next.get('docs')).toBe(refetched);
  });
});
