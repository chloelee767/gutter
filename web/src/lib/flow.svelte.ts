// The "flow" layout: every file of the review in one scroll (the stream) plus a single-file view (focus).
// Leaf module: the stream's cards register here so navigation, shortcuts and actions can drive them.
import type { Side } from '../../../src/shared/types';
import { hasDiff } from './features';
import { settings } from './settings.svelte';
import { app, type Location } from './state.svelte';

export type FlowMode = 'stream' | 'focus';

/** Height of a file card's sticky header: the code under it sticks right below. */
export const CARD_HEADER_H = 40;

export interface CardHandle {
  top(): number; // px from the top of the scroller's content
  toggleCollapsed(): void;
  revealLine(line: number, side: Side): Promise<void>;
  revealThread(threadId: string): Promise<void>;
}

export const flow = $state({
  mode: 'stream' as FlowMode,
  /** The file at the top of the stream (scroll-spy). */
  current: null as string | null,
  commentsOpen: false,
});

const cards = new Map<string, CardHandle>();
let scroller: HTMLElement | null = null;
let settleSerial = 0;

export function flowEnabled(): boolean {
  return settings.ui === 'flow';
}

/** The stream needs a diff: files reviews only have the single-file view. */
export function streamAvailable(): boolean {
  return flowEnabled() && !!app.review && hasDiff(app.review);
}

export function inStream(): boolean {
  return streamAvailable() && flow.mode === 'stream';
}

export function setStreamScroller(el: HTMLElement | null): void {
  scroller = el;
}

export function streamScroller(): HTMLElement | null {
  return scroller;
}

export function registerCard(path: string, handle: CardHandle): () => void {
  cards.set(path, handle);
  return () => {
    if (cards.get(path) === handle) cards.delete(path);
  };
}

export function cardFor(path: string | null): CardHandle | null {
  return path ? (cards.get(path) ?? null) : null;
}

/** Cards above the target change height as they load, so the target is re-aligned until the user scrolls. */
export function scrollToFile(path: string): boolean {
  const card = cards.get(path);
  const el = scroller;
  if (!card || !el) return false;
  const serial = ++settleSerial;
  const cancel = () => {
    settleSerial++;
  };
  const align = () => {
    if (serial === settleSerial) el.scrollTop = card.top() - 8;
  };
  align();
  flow.current = path;
  for (const type of ['wheel', 'pointerdown', 'keydown'] as const) window.addEventListener(type, cancel, { once: true, capture: true });
  for (const delay of [80, 250, 600]) setTimeout(align, delay);
  return true;
}

export function scrollStreamBy(delta: number): void {
  settleSerial++;
  scroller?.scrollBy({ top: delta });
}

export function scrollStreamTo(edge: 'top' | 'bottom'): void {
  settleSerial++;
  if (scroller) scroller.scrollTop = edge === 'top' ? 0 : scroller.scrollHeight;
}

/**
 * Shows a review file in the stream when the stream is on screen: a file, one of its lines, or a comment thread.
 * false = not a stream location (the caller opens it in the single-file view).
 */
export function revealInStream(loc: Location): boolean {
  if (!inStream() || loc.kind !== 'review-file') return false;
  const card = cards.get(loc.path);
  if (!card) return false;
  if (loc.threadId) void card.revealThread(loc.threadId);
  else if (loc.line) void card.revealLine(loc.line, loc.side ?? 'new');
  else scrollToFile(loc.path);
  return true;
}
