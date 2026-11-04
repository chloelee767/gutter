// Per-thread view state shared by thread cards and editor controllers (thread ids are unique per review).

import type { ResolvedThread } from '../../../../src/shared/types';

const collapsedOverride = $state<Record<string, boolean>>({});
const flashing = $state<Record<string, boolean>>({});

export function defaultCollapsed(thread: ResolvedThread): boolean {
  return thread.status === 'resolved' || thread.resolution.state === 'orphaned';
}

export const threadUi = {
  isCollapsed(thread: ResolvedThread): boolean {
    return collapsedOverride[thread.id] ?? defaultCollapsed(thread);
  },
  setCollapsed(threadId: string, collapsed: boolean): void {
    collapsedOverride[threadId] = collapsed;
  },
  toggle(thread: ResolvedThread): void {
    collapsedOverride[thread.id] = !this.isCollapsed(thread);
  },
  /** Resolving collapses the card; reopening expands it (unless the user toggles it afterwards). */
  resetCollapsed(threadId: string): void {
    delete collapsedOverride[threadId];
  },
  isFlashing(threadId: string): boolean {
    return flashing[threadId] ?? false;
  },
  flash(threadId: string): void {
    flashing[threadId] = false;
    requestAnimationFrame(() => {
      flashing[threadId] = true;
      setTimeout(() => delete flashing[threadId], 1400);
    });
  },
};

/** Coarse clock for relative times. */
export const clock = $state({ now: Date.now() });
if (typeof window !== 'undefined') setInterval(() => (clock.now = Date.now()), 30_000);

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const modKey = isMac ? '⌘' : 'Ctrl';
/** Shortcut for "Add Comment" as shown in hints (on macOS the browser reserves Cmd+Opt+C). */
export const addCommentKeys = isMac ? '⌃⌥C' : 'Ctrl+Alt+C';
