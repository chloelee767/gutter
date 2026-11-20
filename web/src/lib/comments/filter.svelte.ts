// The Comments tab filter, shared with the rendered markdown view (which applies its open/resolved part).
import { FILTERS, type ThreadFilter } from './panel';

const FILTER_KEY = 'gutter:comments-filter';

function loadFilter(): ThreadFilter {
  try {
    const v = localStorage.getItem(FILTER_KEY);
    if (v && FILTERS.some((f) => f.id === v)) return v as ThreadFilter;
  } catch {
    // ignore
  }
  return 'open';
}

export const commentsFilter = $state({ value: loadFilter() });

export function setCommentsFilter(filter: ThreadFilter): void {
  commentsFilter.value = filter;
  try {
    localStorage.setItem(FILTER_KEY, filter);
  } catch {
    // ignore
  }
}
