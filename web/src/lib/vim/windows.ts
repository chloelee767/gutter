import { mapColumn, newLineToOriginalAnchor, oldLineToModifiedAnchor, type LineChange } from '../linemap';
import { clampNormal, motionTarget, type Pos, type TextLines } from './motions';

/** The file tree list and its filter box: `Ctrl-w` treats both as the tree pane. */
export const TREE_PANE_SELECTOR = '[data-vim-pane="tree"], [data-vim-pane="tree-filter"]';

export type Pane = 'tree' | 'old' | 'new';
export type Side = 'old' | 'new';

/**
 * Pane to move to from `current`; left/right stop at the ends, `next` wraps, null when there is nowhere else to go.
 * A `current` pane that is not shown (body focus on a placeholder or error view) counts as the rightmost, so left
 * and next still reach the tree.
 */
export function paneTarget(available: readonly Pane[], current: Pane, move: 'left' | 'right' | 'next'): Pane | null {
  const panes = available.includes(current) ? available : [...available, current];
  const i = panes.indexOf(current);
  const target = move === 'next' ? panes[(i + 1) % panes.length] : panes[move === 'left' ? i - 1 : i + 1];
  return target === undefined || target === current ? null : target;
}

/** Cursor on the `to` side for `from` on the other side: the anchored line, the same column when the lines match, else the first non-blank. */
export function landingOnSide(to: Side, from: Pos, changes: readonly LineChange[], fromText: TextLines, toText: TextLines): Pos {
  const anchor = to === 'old' ? newLineToOriginalAnchor(from.line, changes) : oldLineToModifiedAnchor(from.line, changes);
  const line = Math.min(Math.max(1, anchor), toText.lineCount);
  const column = mapColumn(from.column, fromText.lineText(from.line), toText.lineText(line));
  const landing = column === null ? motionTarget(toText, { line, column: 1 }, 'lineFirstNonBlank', null) : { line, column };
  return clampNormal(toText, landing);
}
