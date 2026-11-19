// Lazy folder tree of a files review (FolderTree.svelte): listings are fetched per folder on expand.
import type { ResolvedThread, TreeListing } from '../../../src/shared/types';

export interface FolderRow {
  path: string;
  name: string;
  kind: 'dir' | 'file';
  depth: number;
  /** The "not all entries shown" row after a capped listing; `path` is that listing's folder. */
  truncated?: boolean;
}

function parentDir(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

/** Open threads per file path and on every ancestor folder; `''` holds the root total. */
export function rollUpCounts(threads: readonly ResolvedThread[]): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const t of threads) {
    if (t.status !== 'open') continue;
    add(t.path);
    for (let dir = parentDir(t.path); dir !== ''; dir = parentDir(dir)) add(dir);
    add('');
  }
  return counts;
}

/** localStorage key of the expanded folders of a review. */
export function expandedKey(reviewId: string): string {
  return `gutter.tree.${reviewId}`;
}

/** Rows shown: the root listing, descending into folders that are expanded and loaded. */
export function visibleFolderRows(listings: ReadonlyMap<string, TreeListing>, expanded: ReadonlySet<string>): FolderRow[] {
  const rows: FolderRow[] = [];
  const walk = (dir: string, depth: number) => {
    const listing = listings.get(dir);
    if (!listing) return;
    for (const entry of listing.entries) {
      rows.push({ path: entry.path, name: entry.name, kind: entry.kind, depth });
      if (entry.kind === 'dir' && expanded.has(entry.path)) walk(entry.path, depth + 1);
    }
    if (listing.truncated) rows.push({ path: dir, name: dir.slice(dir.lastIndexOf('/') + 1), kind: 'file', depth, truncated: true });
  };
  walk('', 0);
  return rows;
}

/** The loaded folders whose listing a change to `paths` can alter: each path's loaded ancestors, and itself. */
export function loadedAncestors(paths: readonly string[], loaded: readonly string[]): string[] {
  return loaded.filter((dir) => paths.some((p) => dir === '' || p === dir || p.startsWith(dir + '/')));
}
