// "Open / Copy GitHub permalink" for a line range. The server decides whether the link is exact (DESIGN §7).
import type { PermalinkRequest } from '../../../src/shared/types';
import { api, ApiRequestError } from './api';
import { app, notify } from './state.svelte';

export type PermalinkMode = 'open' | 'copy';

export const UNSAVED_PERMALINK_MESSAGE = 'Save the file first: unsaved edits change the line numbers';

// Not copyText() from actions.ts: that module imports the editors, which import the comment controller that calls this.
async function deliver(url: string, mode: PermalinkMode): Promise<void> {
  if (mode === 'open') {
    window.open(url, '_blank', 'noopener');
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    notify(`Copied permalink: ${url.length > 80 ? url.slice(0, 77) + '...' : url}`);
  } catch {
    notify('Clipboard not available', 'error');
  }
}

export async function permalinkAt(req: PermalinkRequest, mode: PermalinkMode): Promise<void> {
  const review = app.review;
  if (!review) return;
  try {
    const link = await api.permalink(review.id, req);
    if (link.exact && link.url) return await deliver(link.url, mode);
    const reason = link.reason ?? 'the link may not match GitHub';
    const url = link.url;
    if (url === null) notify(`No permalink: ${reason}`, 'error');
    else notify(`No exact permalink: ${reason}`, 'error', { label: 'Use HEAD link anyway (lines may differ)', run: () => void deliver(url, mode) });
  } catch (err) {
    notify(err instanceof ApiRequestError ? err.message : 'Could not build the permalink', 'error');
  }
}
