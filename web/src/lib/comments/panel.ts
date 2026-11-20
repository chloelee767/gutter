// Comments panel model: filter threads and group them by file (files in the diff first, in diff order; files
// reviews: by path).

import type { FileEntry, ResolvedThread } from '../../../../src/shared/types';

export type ThreadFilter = 'open' | 'resolved' | 'outdated' | 'all';

export const FILTERS: { id: ThreadFilter; label: string }[] = [
  { id: 'open', label: 'Open' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'outdated', label: 'Outdated' },
  { id: 'all', label: 'All' },
];

export function matchesFilter(t: ResolvedThread, filter: ThreadFilter): boolean {
  switch (filter) {
    case 'open':
    case 'resolved':
      return matchesStatusFilter(t, filter);
    case 'outdated':
      return t.resolution.state === 'orphaned';
    case 'all':
      return true;
  }
}

/**
 * The part of the Comments filter that applies inside one document (the rendered view): open or resolved. "Outdated"
 * would hide every thread that still has a place in the text, so there it shows all of them.
 */
export function matchesStatusFilter(t: ResolvedThread, filter: ThreadFilter): boolean {
  if (filter === 'open') return t.status === 'open';
  if (filter === 'resolved') return t.status === 'resolved';
  return true;
}

/** Threads shown in one document: the filtered ones, plus the one navigated to (it must show, as in Monaco). */
export function shownInDocument(threads: readonly ResolvedThread[], filter: ThreadFilter, revealedId: string | null): ResolvedThread[] {
  return threads.filter((t) => t.id === revealedId || matchesStatusFilter(t, filter));
}

export function filterCounts(threads: readonly ResolvedThread[]): Record<ThreadFilter, number> {
  const counts: Record<ThreadFilter, number> = { open: 0, resolved: 0, outdated: 0, all: threads.length };
  for (const t of threads) {
    if (t.status === 'open') counts.open++;
    else counts.resolved++;
    if (t.resolution.state === 'orphaned') counts.outdated++;
  }
  return counts;
}

export interface FileGroup {
  /** Path to open (the review file's path, i.e. the new path for renames). */
  path: string;
  inDiff: boolean;
  threads: ResolvedThread[];
}

/** The review file a thread belongs to: by path, or by oldPath for old-side threads of renames. */
export function fileForThread(t: ResolvedThread, files: readonly FileEntry[]): FileEntry | undefined {
  return (
    files.find((f) => f.path === t.path && (t.side === 'new' || !f.oldPath)) ??
    files.find((f) => t.side === 'old' && f.oldPath === t.path) ??
    files.find((f) => f.path === t.path)
  );
}

export function sortLine(t: ResolvedThread): number {
  return t.resolution.startLine ?? t.resolution.nearLine ?? Number.MAX_SAFE_INTEGER;
}

/** `diff: false` (files review): every file is in the review, groups in path order. */
export function groupThreads(
  threads: readonly ResolvedThread[],
  files: readonly FileEntry[],
  filter: ThreadFilter,
  opts: { diff: boolean } = { diff: true },
): FileGroup[] {
  const order = new Map(files.map((f, i) => [f.path, i]));
  const groups = new Map<string, FileGroup>();
  for (const t of threads) {
    if (!matchesFilter(t, filter)) continue;
    const file = fileForThread(t, files);
    const path = file?.path ?? t.path;
    const inDiff = !opts.diff || (file != null && t.resolution.inDiff !== false);
    const key = `${inDiff ? 'd' : 'x'}:${path}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { path, inDiff, threads: [] }));
    g.threads.push(t);
  }
  for (const g of groups.values()) {
    g.threads.sort((a, b) => sortLine(a) - sortLine(b) || Number(a.side === 'new') - Number(b.side === 'new') || a.createdAt.localeCompare(b.createdAt));
  }
  return [...groups.values()].sort((a, b) => {
    if (a.inDiff !== b.inDiff) return a.inDiff ? -1 : 1;
    if (a.inDiff && opts.diff) return (order.get(a.path) ?? 0) - (order.get(b.path) ?? 0);
    return a.path.localeCompare(b.path);
  });
}
