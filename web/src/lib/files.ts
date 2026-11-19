// Review file list helpers: display order (same as the sidebar tree), next/prev, viewed state.
import type { FileEntry, ReviewView } from '../../../src/shared/types';
import { api } from './api';
import { app, notify, onReviewChanged, refreshReview } from './state.svelte';
import { buildFileTree, type FileTree } from './tree';
import { allFiles } from './workspace.svelte';

let memo: { files: FileEntry[]; tree: FileTree } | null = null;

export function reviewTree(review: ReviewView | null = app.review): FileTree {
  const files = review?.files ?? [];
  if (!memo || memo.files !== files) memo = { files, tree: buildFileTree(files) };
  return memo.tree;
}

export function findEntry(path: string, review: ReviewView | null = app.review): FileEntry | null {
  if (!review) return null;
  return review.files.find((f) => f.path === path) ?? review.files.find((f) => f.oldPath === path) ?? null;
}

/** Next/previous file in display order. Generated files are skipped unless the current one is generated. */
export function adjacentFile(currentPath: string | null, direction: 1 | -1, opts: { unviewedOnly?: boolean } = {}): FileEntry | null {
  const order = reviewTree().order;
  if (order.length === 0) return null;
  const current = currentPath ? order.findIndex((f) => f.path === currentPath) : -1;
  const includeGenerated = current >= 0 && order[current].generated;
  const candidates = (f: FileEntry) => (includeGenerated || !f.generated) && (!opts.unviewedOnly || !f.viewed);
  if (current < 0) {
    const list = direction === 1 ? order : [...order].reverse();
    return list.find(candidates) ?? null;
  }
  for (let step = 1; step < order.length; step++) {
    const i = (current + direction * step + order.length) % order.length;
    if (opts.unviewedOnly === undefined && ((direction === 1 && i < current) || (direction === -1 && i > current))) {
      return null; // plain next/prev does not wrap around
    }
    if (candidates(order[i])) return order[i];
  }
  return null;
}

export function firstFile(): FileEntry | null {
  const order = reviewTree().order;
  return order.find((f) => !f.generated) ?? order[0] ?? null;
}

// Viewed toggles not yet confirmed: a review GET that started before the POST must not undo them.
const pendingViewed = new Map<string, boolean>();

onReviewChanged(() => {
  const files = app.review?.files;
  if (!files || pendingViewed.size === 0) return;
  for (const f of files) {
    const v = pendingViewed.get(f.path);
    if (v !== undefined && f.viewed !== v) f.viewed = v;
  }
});

export async function setViewed(entry: FileEntry, viewed: boolean): Promise<void> {
  const review = app.review;
  if (!review) return;
  const live = review.files.find((f) => f.path === entry.path);
  if (!live) return;
  const before = live.viewed;
  live.viewed = viewed;
  pendingViewed.set(live.path, viewed);
  try {
    await api.setViewed(review.id, live.path, viewed, live.newHash ?? '');
  } catch (err) {
    live.viewed = before;
    notify(`Could not update viewed state: ${(err as Error).message}`, 'error');
  } finally {
    if (pendingViewed.get(live.path) === viewed) pendingViewed.delete(live.path);
  }
  // There is no SSE event for viewed state; refetch so a GET that raced with the POST is superseded.
  void refreshReview().catch(() => {});
}

export function viewedProgress(review: ReviewView | null = app.review): { viewed: number; total: number } {
  let viewed = 0;
  let total = 0;
  for (const f of review?.files ?? []) {
    if (f.generated) continue;
    total++;
    if (f.viewed) viewed++;
  }
  return { viewed, total };
}

/** Fetches every file under the root (palette, files-review filter); a minute-old list is reused. */
export async function ensureAllFiles(): Promise<void> {
  const review = app.review;
  if (!review) return;
  if (allFiles.paths && Date.now() - allFiles.fetchedAt < 60_000) return;
  try {
    const { paths } = await api.allFiles(review.id);
    allFiles.paths = paths;
    allFiles.fetchedAt = Date.now();
  } catch {
    // review files still work
  }
}
