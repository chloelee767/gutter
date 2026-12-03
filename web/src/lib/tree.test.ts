import { describe, expect, it } from 'vitest';
import type { FileEntry } from '../../../src/shared/types';
import { GENERATED_GROUP_KEY, ancestorKeys, buildFileTree, paletteFileCandidates, visibleRows } from './tree';

function entry(path: string, generated = false): FileEntry {
  return {
    path,
    status: 'modified',
    additions: 1,
    deletions: 0,
    binary: false,
    generated,
    newHash: 'h',
    viewed: false,
    threadCount: 0,
  };
}

const expandAll = () => false;

describe('buildFileTree', () => {
  it('compresses single-child directory chains', () => {
    const tree = buildFileTree([entry('pkg/foo/bar/a.go'), entry('pkg/foo/bar/b.go')]);
    expect(tree.main.children).toHaveLength(1);
    const dir = tree.main.children[0];
    expect(dir.kind === 'dir' && dir.name).toBe('pkg/foo/bar');
    expect(dir.kind === 'dir' && dir.path).toBe('pkg/foo/bar');
  });

  it('does not compress a dir that also has files', () => {
    const tree = buildFileTree([entry('pkg/a.go'), entry('pkg/sub/b.go')]);
    const rows = visibleRows(tree, expandAll).map((r) => (r.kind === 'group' ? r.label : `${r.depth}:${r.node.name}`));
    expect(rows).toEqual(['0:pkg', '1:sub', '2:b.go', '1:a.go']);
  });

  it('sorts dirs before files, case-insensitively', () => {
    const tree = buildFileTree([entry('b.go'), entry('A.go'), entry('z/x.go')]);
    expect(tree.main.children.map((c) => c.name)).toEqual(['z', 'A.go', 'b.go']);
    expect(tree.order.map((e) => e.path)).toEqual(['z/x.go', 'A.go', 'b.go']);
  });

  it('puts generated files in a separate group after the main tree', () => {
    const tree = buildFileTree([entry('go.sum', true), entry('main.go'), entry('api/x.pb.go', true)]);
    expect(tree.order.map((e) => e.path)).toEqual(['main.go', 'api/x.pb.go', 'go.sum']);
    const collapsed = visibleRows(tree, (key) => key === GENERATED_GROUP_KEY);
    expect(collapsed.map((r) => r.kind)).toEqual(['file', 'group']);
    const expanded = visibleRows(tree, () => false);
    expect(expanded.map((r) => r.kind)).toEqual(['file', 'group', 'dir', 'file', 'file']);
  });

  it('counts files per directory', () => {
    const tree = buildFileTree([entry('a/b.go'), entry('a/c/d.go'), entry('e.go')]);
    expect(tree.main.fileCount).toBe(3);
    const a = tree.main.children[0];
    expect(a.kind === 'dir' && a.fileCount).toBe(2);
  });

  it('hides children of collapsed dirs', () => {
    const tree = buildFileTree([entry('a/b.go'), entry('c.go')]);
    const rows = visibleRows(tree, (key) => key === 'dir:a');
    expect(rows.map((r) => r.key)).toEqual(['dir:a', 'file:c.go']);
  });

  it('builds 5k entries quickly', () => {
    const entries = Array.from({ length: 5000 }, (_, i) => entry(`pkg/m${i % 50}/s${i % 7}/f${i}.go`));
    const start = performance.now();
    const tree = buildFileTree(entries);
    visibleRows(tree, () => false);
    expect(tree.order).toHaveLength(5000);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('ancestorKeys', () => {
  it('returns the compressed dir keys leading to a file', () => {
    const tree = buildFileTree([entry('a/b/c.go'), entry('a/d.go')]);
    expect(ancestorKeys(tree, 'a/b/c.go')).toEqual(['dir:a', 'dir:a/b']);
  });

  it('includes the generated group for generated files', () => {
    const tree = buildFileTree([entry('x/y.pb.go', true), entry('m.go')]);
    expect(ancestorKeys(tree, 'x/y.pb.go')).toEqual([GENERATED_GROUP_KEY, 'gen:dir:x']);
  });
});

describe('paletteFileCandidates', () => {
  it('review files come first in tree order, then other files, without duplicates', () => {
    const files = [entry('z.go'), entry('gen/api.pb.go', true), entry('pkg/b.go'), entry('pkg/a.go')];

    const candidates = paletteFileCandidates(files, ['README.md', 'pkg/a.go', 'z.go', 'docs/x.md']);

    expect(candidates.map((c) => [c.path, !!c.entry])).toEqual([
      ['pkg/a.go', true],
      ['pkg/b.go', true],
      ['z.go', true],
      ['gen/api.pb.go', true],
      ['docs/x.md', false],
      ['README.md', false],
    ]);
  });

  it('a files review (no review files) lists every file in folder-tree order', () => {
    const candidates = paletteFileCandidates([], ['README.md', 'docs/b.md', 'Makefile', 'docs/a/x.md', 'a.md']);

    expect(candidates.map((c) => c.path)).toEqual(['docs/a/x.md', 'docs/b.md', 'a.md', 'Makefile', 'README.md']);
  });
});
