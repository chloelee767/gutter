// What the UI offers for a review, derived from ReviewView.features (components never branch on target.kind).
import type { ReviewView, TreeEntry } from '../../../src/shared/types';

export const NO_DIFF_NOTICE = 'No diff in a files review';

/** A review not loaded yet behaves like a diff review (the shell's default). */
export function hasDiff(review: ReviewView | null): boolean {
  return review?.features.diff ?? true;
}

export function viewedEnabled(review: ReviewView | null): boolean {
  return review?.features.viewed ?? true;
}

export function openThreadCount(review: ReviewView | null): number {
  return review?.threads.filter((t) => t.status === 'open').length ?? 0;
}

/** Paths with open threads, each once, in code-unit order (the order Alt+J/K and `]f` step through). */
export function commentedFiles(review: ReviewView | null): string[] {
  const paths = new Set<string>();
  for (const t of review?.threads ?? []) if (t.status === 'open') paths.add(t.path);
  return [...paths].sort();
}

/**
 * The commented file `count` steps from `current` (which may have no comments itself); stops at the ends without
 * wrapping, like plain next/prev file in a diff review. null when there is no step to take.
 */
export function adjacentCommentedFile(paths: readonly string[], current: string | null, direction: 1 | -1, count: number): string | null {
  const ahead = direction === 1 ? paths.filter((p) => current === null || p > current) : paths.filter((p) => current === null || p < current).reverse();
  if (ahead.length === 0) return null;
  return ahead[Math.min(count, ahead.length) - 1];
}

/** The root README a files review opens on: `README.md`, else any `README*` file (case-insensitive). */
export function readmeOf(entries: readonly TreeEntry[]): string | null {
  const files = entries.filter((e) => e.kind === 'file');
  const readme = files.find((e) => e.name === 'README.md') ?? files.find((e) => /^readme/i.test(e.name));
  return readme?.path ?? null;
}
