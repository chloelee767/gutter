// Global app state shared by the shell (owner: web-shell agent) and the comments UI (web-comments agent).
// The exported names and signatures below are a contract between the two; implement bodies, don't rename.

import type { ResolvedThread, ReviewView, Side } from '../../../src/shared/types';

export type Location =
  | { kind: 'review-file'; path: string; side?: Side; line?: number; column?: number; threadId?: string }
  | { kind: 'file'; absPath: string; line?: number; column?: number };

export const app = $state<{
  review: ReviewView | null;
  me: string; // current author name (GET /api/me), used for new comments
  diffMode: 'side-by-side' | 'inline';
}>({
  review: null,
  me: '',
  diffMode: 'side-by-side',
});

/** Re-fetch GET /api/reviews/:id into app.review (keeps UI state such as the open file). */
export async function refreshReview(): Promise<void> {
  throw new Error('not implemented');
}

/** Insert or replace a thread in app.review.threads (and update FileEntry.threadCount). */
export function upsertThread(thread: ResolvedThread): void {
  void thread;
  throw new Error('not implemented');
}

/** Remove a thread from app.review.threads (and update FileEntry.threadCount). */
export function removeThread(threadId: string): void {
  void threadId;
  throw new Error('not implemented');
}

/** Navigate (pushes history). For threadId, the comments controller reveals that thread once the editor shows it. */
export function openLocation(loc: Location): void {
  void loc;
  throw new Error('not implemented');
}

/** Transient notice in the UI (toast). */
export function notify(message: string, kind: 'info' | 'error' = 'info'): void {
  void message;
  void kind;
  throw new Error('not implemented');
}
