// Pure placement of comment threads in one Monaco editor: which threads it shows, after which line their
// view zone goes, which lines get highlighted, and the glyph counts per line.

import type { ResolvedThread, Side } from '../../../../src/shared/types';

export interface PlacementTarget {
  path: string;
  side: Side;
  lineCount: number;
  /** Inline diff mode: old-side threads of `oldPath` are shown too, at the mapped modified line. */
  mapOldLineToModified?: (oldLine: number) => number;
  oldPath?: string;
  /** Lines tracked by editor decorations since the last placement (unsaved edits shift them). */
  tracked?: ReadonlyMap<string, { startLine: number; endLine: number }>;
}

export type PlacedKind = 'current' | 'outdated';

export interface PlacedThread {
  thread: ResolvedThread;
  /** Lines in this editor; null for old-side threads mapped into an inline editor, and for outdated threads. */
  startLine: number | null;
  endLine: number | null;
  afterLine: number;
  kind: PlacedKind;
  /** Old-side thread rendered in the modified editor of an inline diff. */
  mappedFromOld: boolean;
}

export interface ZoneGroup {
  key: string;
  afterLine: number;
  mappedFromOld: boolean;
  threads: PlacedThread[];
}

export interface GlyphInfo {
  line: number;
  count: number;
  resolved: boolean; // every thread on the line is resolved
  threadIds: string[];
}

export interface Placement {
  groups: ZoneGroup[];
  highlights: { threadId: string; startLine: number; endLine: number; resolved: boolean }[];
  glyphs: GlyphInfo[];
  /** Threads of this file/side that cannot be shown inline (outdated without a near line). */
  unplaced: ResolvedThread[];
}

export function groupKey(afterLine: number, mappedFromOld: boolean): string {
  return `${mappedFromOld ? 'o' : 'n'}${afterLine}`;
}

/** Identity of a thread's server-side location; when it is unchanged, editor-tracked lines win. */
export function resolutionKey(thread: ResolvedThread): string {
  const r = thread.resolution;
  const lines = `${r.state}:${r.startLine}:${r.endLine}:${r.nearLine}`;
  return thread.granularity === 'chars' ? `${lines}:${r.start}:${r.end}` : lines;
}

export function belongsTo(thread: ResolvedThread, target: Pick<PlacementTarget, 'path' | 'side' | 'mapOldLineToModified' | 'oldPath'>): 'own' | 'mapped' | null {
  if (thread.side === target.side && thread.path === target.path) return 'own';
  if (target.mapOldLineToModified && target.side === 'new' && thread.side === 'old' && thread.path === (target.oldPath ?? target.path)) {
    return 'mapped';
  }
  return null;
}

const clamp = (line: number, max: number) => Math.max(1, Math.min(line, Math.max(1, max)));

export function placeThreads(threads: readonly ResolvedThread[], target: PlacementTarget): Placement {
  const placed: PlacedThread[] = [];
  const unplaced: ResolvedThread[] = [];

  for (const thread of threads) {
    const relation = belongsTo(thread, target);
    if (!relation) continue;
    const r = thread.resolution;
    const orphaned = r.state === 'orphaned' || r.startLine == null || r.endLine == null;

    if (relation === 'mapped') {
      const oldLine = orphaned ? r.nearLine : r.endLine;
      if (oldLine == null) {
        unplaced.push(thread);
        continue;
      }
      const afterLine = clamp(target.mapOldLineToModified!(oldLine), target.lineCount);
      placed.push({ thread, startLine: null, endLine: null, afterLine, kind: orphaned ? 'outdated' : 'current', mappedFromOld: true });
      continue;
    }

    if (orphaned) {
      if (r.nearLine == null) {
        unplaced.push(thread);
        continue;
      }
      const tracked = target.tracked?.get(thread.id);
      const afterLine = clamp(tracked?.endLine ?? r.nearLine, target.lineCount);
      placed.push({ thread, startLine: null, endLine: null, afterLine, kind: 'outdated', mappedFromOld: false });
      continue;
    }

    const tracked = target.tracked?.get(thread.id);
    const endLine = clamp(tracked?.endLine ?? r.endLine!, target.lineCount);
    const startLine = Math.min(clamp(tracked?.startLine ?? r.startLine!, target.lineCount), endLine);
    placed.push({ thread, startLine, endLine, afterLine: endLine, kind: 'current', mappedFromOld: false });
  }

  placed.sort(
    (a, b) =>
      a.afterLine - b.afterLine ||
      Number(a.mappedFromOld) - Number(b.mappedFromOld) ||
      (a.startLine ?? a.afterLine) - (b.startLine ?? b.afterLine) ||
      a.thread.createdAt.localeCompare(b.thread.createdAt),
  );

  const groups: ZoneGroup[] = [];
  const byKey = new Map<string, ZoneGroup>();
  for (const p of placed) {
    const key = groupKey(p.afterLine, p.mappedFromOld);
    let group = byKey.get(key);
    if (!group) {
      group = { key, afterLine: p.afterLine, mappedFromOld: p.mappedFromOld, threads: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.threads.push(p);
  }

  const highlights = placed
    .filter((p) => p.startLine != null && p.endLine != null)
    .map((p) => ({ threadId: p.thread.id, startLine: p.startLine!, endLine: p.endLine!, resolved: p.thread.status === 'resolved' }));

  const glyphByLine = new Map<number, GlyphInfo>();
  for (const p of placed) {
    if (p.mappedFromOld) continue;
    const g = glyphByLine.get(p.afterLine) ?? { line: p.afterLine, count: 0, resolved: true, threadIds: [] };
    g.count++;
    g.resolved &&= p.thread.status === 'resolved';
    g.threadIds.push(p.thread.id);
    glyphByLine.set(p.afterLine, g);
  }

  return { groups, highlights, glyphs: [...glyphByLine.values()], unplaced };
}

export interface ThreadStop {
  line: number;
  threadId: string;
}

/** `]t` / `[t` stops: one per thread, in display order (zone line, then order within the zone). */
export function threadStops(groups: readonly ZoneGroup[]): ThreadStop[] {
  return groups.flatMap((g) => g.threads.map((p) => ({ line: g.afterLine, threadId: p.thread.id })));
}
