// The comments drawer's filter, remembered per review. It only filters the drawer: editors and the rendered view
// always show every thread (resolved ones collapsed).
import { app } from '../state.svelte';
import { FILTERS, type ThreadFilter } from './panel';

export function filterStorageKey(reviewId: string): string {
  return `gutter:comments-filter:${reviewId}`;
}

export function loadFilter(reviewId: string): ThreadFilter {
  try {
    const v = localStorage.getItem(filterStorageKey(reviewId));
    if (v && FILTERS.some((f) => f.id === v)) return v as ThreadFilter;
  } catch {
    // ignore
  }
  return 'open';
}

/** Choices made in this page, by review id; until then the stored one. */
const chosen = $state<Record<string, ThreadFilter>>({});

export const commentsFilter = {
  get value(): ThreadFilter {
    const id = app.review?.id;
    return id ? (chosen[id] ?? loadFilter(id)) : 'open';
  },
};

export function setCommentsFilter(filter: ThreadFilter): void {
  const id = app.review?.id;
  if (!id) return;
  chosen[id] = filter;
  try {
    localStorage.setItem(filterStorageKey(id), filter);
  } catch {
    // ignore
  }
}
