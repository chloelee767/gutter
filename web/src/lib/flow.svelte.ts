// The "flow" layout: every file of the review in one scroll (the stream) plus a single-file view (focus).
// Leaf module: the stream's cards register here so navigation, shortcuts and actions can drive them.
import type * as monaco from 'monaco-editor/editor';
import type { Side } from '../../../src/shared/types';
import type { CommentsAttachment } from './comments';
import { hasDiff } from './features';
import { settings, updateSettings } from './settings.svelte';
import { app, type Location } from './state.svelte';
import { workspace } from './workspace.svelte';

type ICodeEditor = monaco.editor.ICodeEditor;

export type FlowMode = 'stream' | 'focus';

/** Height of a file card's sticky header: the code under it sticks right below. */
export const CARD_HEADER_H = 32;

/** The editors of a card, lent to the editor controller so vim keys, hunks, panes and saving work on them. */
export interface EditorSurface {
  path: string;
  diff: monaco.editor.IStandaloneDiffEditor | null;
  code: monaco.editor.IStandaloneCodeEditor | null;
  /** Side shown by `code`. */
  side: Side;
  inline: boolean;
  headUri: string | null;
  attachments: CommentsAttachment[];
  /** Scrolls the stream so these lines of `editor` are on screen: as little as needed, or centered / to an edge. */
  showLines(editor: ICodeEditor, startLine: number, endLine: number, align: 'nearest' | 'center' | 'centerIfOutside' | 'top' | 'bottom'): void;
}

export interface CardHandle {
  top(): number; // px from the top of the scroller's content
  bottom(): number;
  collapsed(): boolean;
  surface(): EditorSurface | null;
  /** Expands and loads the card and (with `focus`) gives its editor the keyboard; false when it has no editor (binary, error). */
  activate(opts?: { focus?: boolean }): Promise<boolean>;
  /** The cursor is on a line that is on screen. */
  cursorOnScreen(): boolean;
  /** Puts the cursor on the line drawn at this height of the window; null when the card has no editor there. */
  placeCursorAt(clientY: number): ICodeEditor | null;
  placeCursorAtEdge(edge: 'first' | 'last'): void;
  toggleCollapsed(): void;
  revealLine(line: number, side: Side): Promise<void>;
  revealThread(threadId: string): Promise<void>;
}

export const NARROW_WINDOW = 900;

export const flow = $state({
  mode: 'stream' as FlowMode,
  /** The file at the top of the stream (scroll-spy). */
  current: null as string | null,
  commentsOpen: false,
  /** The card that holds the cursor (its editor had the keyboard last); the scroll-spy's card when there is none. */
  cursorCard: null as string | null,
  /** The window is narrower than NARROW_WINDOW: the file list is an overlay, shown only on request. */
  narrow: typeof window !== 'undefined' && !!window.matchMedia?.(`(max-width: ${NARROW_WINDOW - 1}px)`).matches,
  railOverlay: false,
  /** A side panel's edge is being dragged: the diffs keep their layout until it is dropped. */
  resizing: false,
});

export function sidebarShown(): boolean {
  return flow.narrow ? flow.railOverlay : !settings.sidebarCollapsed;
}

/** In a narrow window the file list opens over the stage for the moment; the saved setting is for wide windows. */
export function showSidebar(show: boolean): void {
  if (flow.narrow) flow.railOverlay = show;
  else updateSettings({ sidebarCollapsed: !show });
}

let railOverlayNavigated = false;

/** A file opened from the overlay closes it; focus then goes to the file, not back to where the overlay opened. */
export function closeRailOverlayForNavigation(): boolean {
  if (!flow.railOverlay) return false;
  railOverlayNavigated = true;
  flow.railOverlay = false;
  return true;
}

/** Whether the overlay just closed for a navigation (read once, by the overlay as it goes). */
export function takeRailOverlayNavigated(): boolean {
  const navigated = railOverlayNavigated;
  railOverlayNavigated = false;
  return navigated;
}

const cards = new Map<string, CardHandle>();
let scroller: HTMLElement | null = null;
let settleSerial = 0;

/** The stream needs a diff: files reviews only have the single-file view. */
export function streamAvailable(): boolean {
  return !!app.review && hasDiff(app.review);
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
    if (cards.get(path) !== handle) return;
    cards.delete(path);
    if (flow.cursorCard === path) flow.cursorCard = null;
  };
}

/** The file keys act on: where the cursor is, else the file at the top of the stream. */
export function streamFile(): string | null {
  return flow.cursorCard ?? flow.current;
}

/** The cursor card stays the keys' file while any of it is on screen (also collapsed, or with focus elsewhere). */
export function dropCursorCardIfOffScreen(): void {
  const card = flow.cursorCard ? cards.get(flow.cursorCard) : null;
  const el = scroller;
  if (!flow.cursorCard || !el) return;
  if (!card || card.bottom() < el.scrollTop + CARD_HEADER_H || card.top() > el.scrollTop + el.clientHeight) setCursorCard(null);
}

const cursorCardListeners = new Set<() => void>();

/** Called when another card (or none) takes the cursor. */
export function onCursorCardChange(listener: () => void): () => void {
  cursorCardListeners.add(listener);
  return () => cursorCardListeners.delete(listener);
}

export function setCursorCard(path: string | null): void {
  const changed = flow.cursorCard !== path;
  flow.cursorCard = path;
  if (changed) for (const listener of [...cursorCardListeners]) listener();
  if (!inStream()) return;
  workspace.currentPath = streamFile();
  const surface = cards.get(workspace.currentPath ?? '')?.surface() ?? null;
  workspace.currentHeadUri = surface?.headUri ?? null;
  // The top bar shows this card's position, also when its editor has not had the keyboard (vim settling the cursor).
  if (changed && path) {
    const pos = editorOf(surface)?.getPosition();
    workspace.cursor = pos ? { line: pos.lineNumber, column: pos.column } : null;
  }
}

export function activeSurface(): EditorSurface | null {
  return cards.get(streamFile() ?? '')?.surface() ?? null;
}

/**
 * vim keeps the cursor in the window: after scrolling past it, the cursor is put on a line that is on screen (in
 * whichever card is there). Returns the editor holding the cursor, null when no code is on screen there.
 */
export function settleStreamCursor(): ICodeEditor | null {
  const el = scroller;
  if (!el) return null;
  const current = flow.cursorCard ? cards.get(flow.cursorCard) : null;
  if (current?.cursorOnScreen()) return editorOf(current.surface());
  const rect = el.getBoundingClientRect();
  // A file collapsed from the keyboard keeps the keys while it is on screen (`za` opens it again).
  if (current?.collapsed() && current.bottom() > el.scrollTop + CARD_HEADER_H && current.top() < el.scrollTop + rect.height) return null;
  const probe = rect.top + CARD_HEADER_H + (rect.height - CARD_HEADER_H) * 0.3;
  const line = probe - rect.top + el.scrollTop;
  // The card with code nearest to a third down the window (the probe may fall on a header or between cards).
  let best: { path: string; card: CardHandle; distance: number } | null = null;
  for (const [path, card] of cards) {
    if (!card.surface()) continue;
    const top = card.top() + CARD_HEADER_H;
    const bottom = card.bottom();
    if (bottom < el.scrollTop + CARD_HEADER_H || top > el.scrollTop + rect.height) continue;
    const distance = line < top ? top - line : line > bottom ? line - bottom : 0;
    if (!best || distance < best.distance) best = { path, card, distance };
  }
  const editor = best?.card.placeCursorAt(probe) ?? null;
  if (best && editor) setCursorCard(best.path);
  return editor;
}

function editorOf(surface: EditorSurface | null): ICodeEditor | null {
  if (!surface) return null;
  return surface.code ?? [surface.diff!.getOriginalEditor(), surface.diff!.getModifiedEditor()].find((e) => e.hasTextFocus()) ?? surface.diff!.getModifiedEditor();
}

/** The next card with code, in stream order, for a cursor leaving its card at the top or bottom. */
export function adjacentCard(path: string, direction: 1 | -1): string | null {
  const paths = [...cards.keys()].sort((a, b) => cards.get(a)!.top() - cards.get(b)!.top());
  for (let i = paths.indexOf(path) + direction; i >= 0 && i < paths.length; i += direction) {
    if (!cards.get(paths[i])!.collapsed()) return paths[i];
  }
  return null;
}

/** Makes a file's card the one with the cursor (`]f`, `]c` across files): expanded, loaded, focused. */
export async function activateCard(path: string, opts: { focus?: boolean } = {}): Promise<boolean> {
  const card = cards.get(path);
  if (!card) return false;
  const ok = await card.activate(opts);
  if (ok) setCursorCard(path);
  return ok;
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
  setCursorCard(null);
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
 * Resolves once it is shown; null = not a stream location (the caller opens it in the single-file view).
 */
export function revealInStream(loc: Location): Promise<void> | null {
  if (!inStream() || loc.kind !== 'review-file') return null;
  const card = cards.get(loc.path);
  if (!card) return null;
  if (loc.threadId) return card.revealThread(loc.threadId);
  if (loc.line) return card.revealLine(loc.line, loc.side ?? 'new');
  scrollToFile(loc.path);
  return Promise.resolve();
}
