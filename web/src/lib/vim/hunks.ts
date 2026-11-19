import type { FileEntry } from '../../../../src/shared/types';
import type { LineChange } from '../linemap';

export interface Hunk {
  start: number;
  end: number;
}

export function hunkRanges(changes: readonly LineChange[], side: 'old' | 'new', lineCount: number): Hunk[] {
  const clamp = (line: number) => Math.max(1, Math.min(line, lineCount));
  const byStart = new Map<number, Hunk>();
  for (const c of changes) {
    const [start, end] = side === 'new'
      ? [c.modifiedStartLineNumber, c.modifiedEndLineNumber]
      : [c.originalStartLineNumber, c.originalEndLineNumber];
    const hunk = end === 0 ? { start: clamp(start + 1), end: clamp(start + 1) } : { start: clamp(start), end: clamp(end) };
    if (!byStart.has(hunk.start)) byStart.set(hunk.start, hunk);
  }
  return [...byStart.values()].sort((a, b) => a.start - b.start);
}

export type StepResult = { kind: 'line'; line: number } | { kind: 'exhausted'; remaining: number; last: number | null };

export function stepTargets(starts: readonly number[], cursorLine: number, direction: 1 | -1, count: number): StepResult {
  const ahead = direction === 1 ? starts.filter((s) => s > cursorLine) : starts.filter((s) => s < cursorLine).reverse();
  if (count <= ahead.length) return { kind: 'line', line: ahead[count - 1] };
  return { kind: 'exhausted', remaining: count - ahead.length, last: ahead.length > 0 ? ahead[ahead.length - 1] : null };
}

export function hunkFileOrder(order: readonly FileEntry[], currentPath: string): string[] {
  const currentIsGenerated = order.some((f) => f.path === currentPath && f.generated);
  return order
    .filter((f) => f.path === currentPath || (!f.binary && f.additions + f.deletions > 0 && (!f.generated || currentIsGenerated)))
    .map((f) => f.path);
}

export interface HunkFile {
  path: string;
  hunks: Hunk[] | null; // null = not loaded yet
}

export type HunkPlan =
  | { kind: 'move'; path: string; hunk: Hunk }
  | { kind: 'load'; path: string }
  | { kind: 'end'; path: string; hunk: Hunk | null };

export function planHunkJump(files: readonly HunkFile[], currentPath: string, cursorLine: number, direction: 1 | -1, count: number): HunkPlan {
  const currentIndex = files.findIndex((f) => f.path === currentPath);
  if (currentIndex < 0) return { kind: 'end', path: currentPath, hunk: null };

  let remaining = count;
  let line = cursorLine;
  let farthest: { path: string; hunk: Hunk } | null = null;
  for (let i = currentIndex; i >= 0 && i < files.length; i += direction) {
    const { path, hunks } = files[i];
    if (hunks === null) return { kind: 'load', path };
    const step = stepTargets(hunks.map((h) => h.start), line, direction, remaining);
    if (step.kind === 'line') return { kind: 'move', path, hunk: hunks.find((h) => h.start === step.line)! };
    remaining = step.remaining;
    if (step.last !== null) farthest = { path, hunk: hunks.find((h) => h.start === step.last)! };
    line = direction === 1 ? 0 : Infinity;
  }
  return farthest ? { kind: 'end', ...farthest } : { kind: 'end', path: currentPath, hunk: null };
}

export type HunkScroll = { kind: 'center' } | { kind: 'top'; line: number };

export function hunkReveal(hunk: Hunk, visibleLines: number, context: number): HunkScroll {
  if (hunk.end - hunk.start + 1 + 2 * context <= visibleLines) return { kind: 'center' };
  return { kind: 'top', line: Math.max(1, hunk.start - context) };
}

/** A step of a walk (a file load, a diff) that never finished; load() / show() reject with it. */
export class StepTimeout extends Error {}

/** What a `]c` walk needs from the app: files are opened by the caller, the loop only decides. */
export interface HunkWalk {
  /** Review order (hunkFileOrder) with the origin file's hunks filled in. */
  files: HunkFile[];
  originPath: string;
  originLine: number;
  /** Opens a file the plan needs; its hunks ([] when something else is shown), or null to stop the walk. */
  load(path: string): Promise<Hunk[] | null>;
  /** Shows an already loaded file again (the origin at its original position); false stops the walk. */
  show(path: string): Promise<boolean>;
  /** Someone else navigated since the walk started (checked when a step timed out). */
  yielded(): boolean;
}

export type WalkOutcome =
  | { kind: 'stopped' }
  | { kind: 'none' }
  | { kind: 'land'; hunk: Hunk; end: boolean }
  /** A step stalled; `leftOrigin`: the walk had opened another file, so the caller goes back to the origin. */
  | { kind: 'timed-out'; leftOrigin: boolean };

/**
 * planHunkJump asks for one unloaded file at a time and carries no state between calls, so after each load the
 * walk is re-planned from the origin with the same count; every round fills one file, so it ends within files.length.
 * `none`: no hunk in that direction; the origin file is shown again.
 */
export async function walkHunks(walk: HunkWalk, direction: 1 | -1, count: number): Promise<WalkOutcome> {
  let shownPath = walk.originPath;
  let leftOrigin = false;
  try {
    for (let round = 0; round <= walk.files.length; round++) {
      const plan = planHunkJump(walk.files, walk.originPath, walk.originLine, direction, count);
      if (plan.kind === 'load') {
        leftOrigin = true;
        const hunks = await walk.load(plan.path);
        if (hunks === null) return { kind: 'stopped' };
        shownPath = plan.path;
        walk.files.find((f) => f.path === plan.path)!.hunks = hunks;
        continue;
      }
      const target = plan.hunk ? plan.path : walk.originPath;
      if (target !== walk.originPath) leftOrigin = true;
      if (target !== shownPath && !(await walk.show(target))) return { kind: 'stopped' };
      return plan.hunk ? { kind: 'land', hunk: plan.hunk, end: plan.kind === 'end' } : { kind: 'none' };
    }
    return { kind: 'stopped' };
  } catch (err) {
    if (!(err instanceof StepTimeout)) throw err;
    // The user moved on while the load stalled: never pull them back.
    return walk.yielded() ? { kind: 'stopped' } : { kind: 'timed-out', leftOrigin };
  }
}
