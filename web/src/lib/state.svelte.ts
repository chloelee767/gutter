// Global app state shared by the shell (owner: web-shell agent) and the comments UI (web-comments agent).
// The exported names and signatures below are a contract between the two; implement bodies, don't rename.
// Additive shell-only exports are marked "shell:".

import type { ResolvedThread, ReviewView, Side } from '../../../src/shared/types';
import { api } from './api';
import { pushToast, type ToastAction } from './toasts.svelte';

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

let currentReviewId: string | null = null;
let navigator: ((loc: Location) => Promise<void>) | null = null;
let pendingLocation: Location | null = null;
const reviewListeners = new Set<(view: ReviewView, previous: ReviewView | null) => void>();

/** shell: the review whose data app.review holds. */
export function setReviewId(id: string | null): void {
  currentReviewId = id;
}

/** shell: install the navigation implementation (navigation.ts); replays a location requested before. */
export function setNavigator(fn: (loc: Location) => Promise<void>): void {
  navigator = fn;
  if (pendingLocation) {
    const loc = pendingLocation;
    pendingLocation = null;
    void fn(loc);
  }
}

/** shell: called after every review (re)load, with the previous view, so open models can be refreshed. */
export function onReviewChanged(fn: (view: ReviewView, previous: ReviewView | null) => void): () => void {
  reviewListeners.add(fn);
  return () => reviewListeners.delete(fn);
}

/** shell: install a fetched/refreshed ReviewView. */
export function applyReview(view: ReviewView): void {
  const previous = app.review ? $state.snapshot(app.review) : null;
  app.review = view;
  for (const fn of reviewListeners) {
    try {
      fn(view, previous as ReviewView | null);
    } catch (err) {
      console.error(err);
    }
  }
}

let inflight: Promise<void> | null = null;
let again = false;

/** Re-fetch GET /api/reviews/:id into app.review (keeps UI state such as the open file). */
export async function refreshReview(): Promise<void> {
  if (!currentReviewId) return;
  if (inflight) {
    // Coalesce: one more fetch after the in-flight one, however many callers asked meanwhile.
    again = true;
    return inflight;
  }
  const id = currentReviewId;
  inflight = (async () => {
    try {
      do {
        again = false;
        const view = await api.getReview(id);
        if (id === currentReviewId) applyReview(view);
      } while (again);
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

function recountThreads(review: ReviewView): void {
  const counts = new Map<string, number>();
  for (const t of review.threads) {
    if (t.status !== 'open') continue;
    const key = `${t.side}\0${t.path}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const f of review.files) {
    const newCount = counts.get(`new\0${f.path}`) ?? 0;
    const oldCount = counts.get(`old\0${f.oldPath ?? f.path}`) ?? 0;
    const total = newCount + oldCount;
    if (f.threadCount !== total) f.threadCount = total;
  }
}

/** Insert or replace a thread in app.review.threads (and update FileEntry.threadCount). */
export function upsertThread(thread: ResolvedThread): void {
  const review = app.review;
  if (!review) return;
  const i = review.threads.findIndex((t) => t.id === thread.id);
  if (i >= 0) review.threads[i] = thread;
  else review.threads.push(thread);
  recountThreads(review);
}

/** Remove a thread from app.review.threads (and update FileEntry.threadCount). */
export function removeThread(threadId: string): void {
  const review = app.review;
  if (!review) return;
  const i = review.threads.findIndex((t) => t.id === threadId);
  if (i < 0) return;
  review.threads.splice(i, 1);
  recountThreads(review);
}

/**
 * Navigate (pushes history). For threadId, the comments controller reveals that thread once the editor shows it.
 * Resolves once the location is shown.
 */
export function openLocation(loc: Location): Promise<void> {
  if (navigator) return navigator(loc);
  pendingLocation = loc;
  return Promise.resolve();
}

/** Transient notice in the UI (toast). */
export function notify(message: string, kind: 'info' | 'error' = 'info', action?: ToastAction): void {
  pushToast(message, kind, action);
}
