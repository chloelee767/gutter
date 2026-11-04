// Line mapping between the two sides of a diff, from Monaco's ILineChange list.
// Conventions (Monaco): a pure insertion has originalEndLineNumber = 0 and originalStartLineNumber = the
// original line it follows; a pure deletion has modifiedEndLineNumber = 0 and modifiedStartLineNumber = the
// modified line it follows.

export interface LineChange {
  originalStartLineNumber: number;
  originalEndLineNumber: number;
  modifiedStartLineNumber: number;
  modifiedEndLineNumber: number;
}

type SideKeys = { fromStart: keyof LineChange; fromEnd: keyof LineChange; toStart: keyof LineChange; toEnd: keyof LineChange };

const OLD_TO_NEW: SideKeys = {
  fromStart: 'originalStartLineNumber',
  fromEnd: 'originalEndLineNumber',
  toStart: 'modifiedStartLineNumber',
  toEnd: 'modifiedEndLineNumber',
};
const NEW_TO_OLD: SideKeys = {
  fromStart: 'modifiedStartLineNumber',
  fromEnd: 'modifiedEndLineNumber',
  toStart: 'originalStartLineNumber',
  toEnd: 'originalEndLineNumber',
};

function rangeLength(start: number, end: number): number {
  return end === 0 ? 0 : end - start + 1;
}

function mapUnchanged(line: number, changes: readonly LineChange[], k: SideKeys): number | null {
  let delta = 0;
  for (const c of changes) {
    const fromStart = c[k.fromStart];
    const fromEnd = c[k.fromEnd];
    const toLen = rangeLength(c[k.toStart], c[k.toEnd]);
    if (fromEnd === 0) {
      // Insertion on the other side, after line `fromStart` of this side.
      if (line <= fromStart) break;
      delta += toLen;
      continue;
    }
    if (line < fromStart) break;
    if (line <= fromEnd) return null;
    delta += toLen - (fromEnd - fromStart + 1);
  }
  return line + delta;
}

/** New-side line for an old-side line, or null when the old line was changed or deleted. */
export function mapOldToNew(oldLine: number, changes: readonly LineChange[]): number | null {
  return mapUnchanged(oldLine, changes, OLD_TO_NEW);
}

/** Old-side line for a new-side line, or null when the new line was changed or added. */
export function mapNewToOld(newLine: number, changes: readonly LineChange[]): number | null {
  return mapUnchanged(newLine, changes, NEW_TO_OLD);
}

/**
 * Inline diff mode: the modified-editor line after which content belonging to `oldLine` is shown.
 * Unchanged lines map 1:1; changed/deleted old lines anchor to the end of the replacing block
 * (or the line the deletion follows).
 */
export function oldLineToModifiedAnchor(oldLine: number, changes: readonly LineChange[]): number {
  const mapped = mapOldToNew(oldLine, changes);
  if (mapped !== null) return mapped;
  for (const c of changes) {
    if (c.originalEndLineNumber !== 0 && oldLine >= c.originalStartLineNumber && oldLine <= c.originalEndLineNumber) {
      return c.modifiedEndLineNumber === 0 ? c.modifiedStartLineNumber : c.modifiedEndLineNumber;
    }
  }
  return oldLine;
}

/** Leading-whitespace length, used to shift columns between lines that differ only in indentation. */
export function indentWidth(text: string): number {
  let i = 0;
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
  return i;
}

/**
 * Column on `toText` for `column` on `fromText` when both lines are "the same line" across sides.
 * Returns null when the lines differ beyond leading whitespace (positions are not comparable).
 */
export function mapColumn(column: number, fromText: string, toText: string): number | null {
  if (fromText === toText) return column;
  const fromIndent = indentWidth(fromText);
  const toIndent = indentWidth(toText);
  if (fromText.slice(fromIndent).trimEnd() !== toText.slice(toIndent).trimEnd()) return null;
  return Math.max(1, column - fromIndent + toIndent);
}
