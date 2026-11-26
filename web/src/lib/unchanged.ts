// Re-collapsing unchanged regions of a diff editor. Monaco only offers expanding them (the "N hidden lines" bar);
// the regions themselves live in the diff editor's view model, which is not part of the public API.
import type * as monaco from 'monaco-editor/editor';
import type { Side } from '../../../src/shared/types';

interface UnchangedRegion {
  originalLineNumber: number;
  modifiedLineNumber: number;
  lineCount: number;
  collapseAll(tx: undefined): void;
}

interface DiffInternals {
  collapseAllUnchangedRegions?(): void;
  _diffModel?: { get(): { unchangedRegions: { get(): UnchangedRegion[] } } | undefined };
}

type DiffEditor = monaco.editor.IStandaloneDiffEditor;

export function collapseAllUnchanged(diff: DiffEditor): void {
  (diff as unknown as DiffInternals).collapseAllUnchangedRegions?.();
}

/** Collapses the unchanged region holding `line` again; false when the line is not in one (e.g. it is a change). */
export function collapseUnchangedAt(diff: DiffEditor, side: Side, line: number): boolean {
  try {
    const regions = (diff as unknown as DiffInternals)._diffModel?.get()?.unchangedRegions.get() ?? [];
    const region = regions.find((r) => {
      const start = side === 'old' ? r.originalLineNumber : r.modifiedLineNumber;
      return line >= start && line < start + r.lineCount;
    });
    region?.collapseAll(undefined);
    return !!region;
  } catch (err) {
    console.warn('collapsing an unchanged region failed:', err);
    return false;
  }
}
