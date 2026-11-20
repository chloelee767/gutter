// Lazy folder tree of a files review (FolderTree.svelte): listings are fetched per folder on expand.
import type { ResolvedThread, TreeListing } from '../../../src/shared/types';

export interface FolderRow {
  path: string;
  name: string;
  kind: 'dir' | 'file';
  depth: number;
  /** The "not all entries shown" row after a capped listing; `path` is that listing's folder. */
  truncated?: boolean;
  /** The "could not load" row under an expanded folder whose listing failed; `path` is that folder. */
  error?: string;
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

/** Rows shown: the root listing, descending into folders that are expanded and loaded (or failed: `failed` dir -> message). */
export function visibleFolderRows(
  listings: ReadonlyMap<string, TreeListing>,
  expanded: ReadonlySet<string>,
  failed: ReadonlyMap<string, string> = new Map(),
): FolderRow[] {
  const rows: FolderRow[] = [];
  const walk = (dir: string, depth: number) => {
    const listing = listings.get(dir);
    if (!listing) return;
    for (const entry of listing.entries) {
      rows.push({ path: entry.path, name: entry.name, kind: entry.kind, depth });
      if (entry.kind !== 'dir' || !expanded.has(entry.path)) continue;
      const error = failed.get(entry.path);
      if (error !== undefined) rows.push({ path: entry.path, name: entry.name, kind: 'file', depth: depth + 1, error });
      else walk(entry.path, depth + 1);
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

/** `listings` with `listing` stored, minus cached listings under its subfolders that are gone. */
export function pruneListings(listings: ReadonlyMap<string, TreeListing>, listing: TreeListing): Map<string, TreeListing> {
  const present = new Set(listing.entries.filter((e) => e.kind === 'dir').map((e) => e.path));
  const prefix = listing.dir === '' ? '' : listing.dir + '/';
  const next = new Map(listings);
  for (const dir of listings.keys()) {
    if (!dir.startsWith(prefix) || dir === listing.dir) continue;
    const slash = dir.indexOf('/', prefix.length);
    const child = slash < 0 ? dir : dir.slice(0, slash);
    if (!present.has(child)) next.delete(dir);
  }
  return next.set(listing.dir, listing);
}
