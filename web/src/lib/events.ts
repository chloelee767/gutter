// Server-sent events for a review, with reconnect + backoff. After a reconnect `onReconnect` fires so the
// caller can refetch whatever it may have missed.
import type { LspStatus, ReviewEvent } from '../../../src/shared/types';
import { api } from './api';

export interface EventHandlers {
  onEvent(event: ReviewEvent): void;
  onReconnect(): void;
  onConnectionChange?(connected: boolean): void;
}

const EVENT_TYPES = ['files', 'threads', 'lsp'] as const;

export function connectEvents(reviewId: string, handlers: EventHandlers): () => void {
  let source: EventSource | null = null;
  let closed = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let everConnected = false;
  let lostConnection = false;

  const dispatch = (name: string, data: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    const obj = parsed as Record<string, unknown>;
    // Accept both `event: files` + `data: {paths}` and a single stream of `{ type, ... }` messages.
    const type = typeof obj.type === 'string' ? obj.type : name;
    if (type === 'files') handlers.onEvent({ type: 'files', paths: Array.isArray(obj.paths) ? (obj.paths as string[]) : [] });
    else if (type === 'threads') handlers.onEvent({ type: 'threads' });
    else if (type === 'lsp') {
      const status = (obj.status ?? obj) as LspStatus;
      if (status && typeof status === 'object' && typeof status.languageId === 'string') handlers.onEvent({ type: 'lsp', status });
    }
  };

  const open = () => {
    if (closed) return;
    source = new EventSource(api.eventsUrl(reviewId));
    source.onopen = () => {
      attempt = 0;
      handlers.onConnectionChange?.(true);
      if (everConnected && lostConnection) handlers.onReconnect();
      everConnected = true;
      lostConnection = false;
    };
    source.onerror = () => {
      lostConnection = true;
      handlers.onConnectionChange?.(false);
      // EventSource retries by itself while CONNECTING; once CLOSED (e.g. non-200), we retry with backoff.
      if (source && source.readyState === EventSource.CLOSED) {
        source = null;
        const delay = Math.min(30_000, 500 * 2 ** attempt++);
        retryTimer = setTimeout(open, delay);
      }
    };
    source.onmessage = (e) => dispatch('message', e.data);
    for (const type of EVENT_TYPES) source.addEventListener(type, (e) => dispatch(type, (e as MessageEvent).data));
  };

  open();
  return () => {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    source?.close();
  };
}
