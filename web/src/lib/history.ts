// Navigation history (pure): a list of entries with a cursor, like a browser's session history.
// Entry ids are stored in window.history.state so popstate can be mapped back to an entry.
import type { Location } from './state.svelte';

export interface HistoryEntry<T> {
  id: number;
  value: T;
}

export class NavigationHistory<T> {
  private entries: HistoryEntry<T>[] = [];
  private index = -1;
  private nextId = 1;

  constructor(private readonly max = 500) {}

  get current(): HistoryEntry<T> | null {
    return this.entries[this.index] ?? null;
  }

  get canBack(): boolean {
    return this.index > 0;
  }

  get canForward(): boolean {
    return this.index < this.entries.length - 1;
  }

  get size(): number {
    return this.entries.length;
  }

  /** Add an entry after the current one, dropping any forward entries. */
  push(value: T): HistoryEntry<T> {
    this.entries.length = this.index + 1;
    const entry = { id: this.nextId++, value };
    this.entries.push(entry);
    if (this.entries.length > this.max) this.entries.splice(0, this.entries.length - this.max);
    this.index = this.entries.length - 1;
    return entry;
  }

  /** Update the current entry in place (e.g. remember the cursor position before leaving it). */
  updateCurrent(value: T): void {
    const cur = this.entries[this.index];
    if (cur) cur.value = value;
  }

  back(): HistoryEntry<T> | null {
    if (!this.canBack) return null;
    this.index--;
    return this.entries[this.index];
  }

  forward(): HistoryEntry<T> | null {
    if (!this.canForward) return null;
    this.index++;
    return this.entries[this.index];
  }

  /** Move the cursor to the entry with this id (popstate); null if unknown (e.g. after a reload). */
  goTo(id: number): HistoryEntry<T> | null {
    const i = this.entries.findIndex((e) => e.id === id);
    if (i < 0) return null;
    this.index = i;
    return this.entries[i];
  }

  /** Plain data for sessionStorage (survives reloads together with the browser's own history entries). */
  toJSON(): { entries: HistoryEntry<T>[]; index: number; nextId: number } {
    return { entries: this.entries.map((e) => ({ ...e })), index: this.index, nextId: this.nextId };
  }

  static fromJSON<T>(data: unknown, max = 500): NavigationHistory<T> | null {
    const d = data as { entries?: unknown; index?: unknown; nextId?: unknown } | null;
    if (!d || !Array.isArray(d.entries) || typeof d.index !== 'number' || typeof d.nextId !== 'number') return null;
    if (d.index < -1 || d.index >= d.entries.length) return null;
    const h = new NavigationHistory<T>(max);
    h.entries = (d.entries as HistoryEntry<T>[]).filter((e) => typeof e?.id === 'number');
    if (h.entries.length !== d.entries.length) return null;
    h.index = d.index;
    h.nextId = d.nextId;
    return h;
  }

  /** Relative offset from the current entry to `id`, or null if unknown. */
  offsetOf(id: number): number | null {
    const i = this.entries.findIndex((e) => e.id === id);
    return i < 0 ? null : i - this.index;
  }
}

export const JUMP_COALESCE_MS = 500;

export interface JumpMark {
  at: number; // ms
  entryId: number;
}

/**
 * A jump soon after the previous one, from the entry it pushed and in the same file (a held or fast `n`), updates
 * that entry instead of pushing another: one history write per key, and browsers throttle bursts of them.
 */
export function coalescesWithPreviousJump(previous: JumpMark | null, now: JumpMark, sameFile: boolean): boolean {
  return !!previous && sameFile && previous.entryId === now.entryId && now.at - previous.at < JUMP_COALESCE_MS;
}

/** Trailing-edge throttle: how long to wait before the next write so writes stay `interval` ms apart. */
export function throttleDelay(lastWriteAt: number, now: number, interval: number): number {
  return Math.max(0, lastWriteAt + interval - now);
}

export function sameFile(a: Location, b: Location): boolean {
  if (a.kind === 'review-file' && b.kind === 'review-file') return a.path === b.path && (a.side ?? 'new') === (b.side ?? 'new');
  return a.kind === 'file' && b.kind === 'file' && a.absPath === b.absPath;
}

/**
 * Re-selecting the open file (tree click, palette) is not a jump: no new history entry. Leaving the all-files view
 * always is: its entry is kept for Back, so the one-file view needs its own.
 */
export function reselectsOpenFile(current: Location | null, loc: Location, leavingStream: boolean): boolean {
  if (!current || leavingStream || loc.line || (loc.kind === 'review-file' && loc.threadId)) return false;
  return sameFile(current, loc);
}
