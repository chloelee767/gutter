// Unchanged regions of a diff editor. Monaco only offers expanding them by hand (the "N hidden lines" bar) and on a
// cursor move; the regions themselves live in the diff editor's view model, which is not part of the public API.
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
  _diffModel?: {
    get():
      | {
          unchangedRegions: { get(): UnchangedRegion[] };
          ensureOriginalLineIsVisible?(line: number, preference: 0, tx: undefined): void;
          ensureModifiedLineIsVisible?(line: number, preference: 0, tx: undefined): void;
        }
      | undefined;
  };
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

/**
 * Shows `line` if an unchanged region hides it, as Monaco does on a cursor move. Needed where the cursor was placed
 * without one: before the diff was computed, or by restoreViewState. false = Monaco's internals were not there.
 */
export function revealUnchangedAt(diff: DiffEditor, side: Side, line: number): boolean {
  try {
    const model = (diff as unknown as DiffInternals)._diffModel?.get();
    const ensureVisible = side === 'old' ? model?.ensureOriginalLineIsVisible : model?.ensureModifiedLineIsVisible;
    if (typeof ensureVisible !== 'function') return false;
    // 0 = RevealPreference.FromCloserSide, as Monaco's own cursor listener.
    ensureVisible.call(model, line, 0, undefined);
    return true;
  } catch (err) {
    console.warn('revealing an unchanged region failed:', err);
    return false;
  }
}
