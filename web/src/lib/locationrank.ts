// Order of the locations picker (pure, so it can be tested in node): results in the file being read first, then
// files of the review, then the rest (dependencies, files outside the diff).

interface Range {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

export interface RankedItem {
  uri: string;
  /** Absolute path for file URIs, else null. */
  path: string | null;
  range: Range;
}

/** Where the request was made, on the head side (an old-side cursor is mapped through the diff first). */
export interface RankOrigin {
  uri: string;
  position: { lineNumber: number; column: number };
}

function contains(range: Range, p: RankOrigin['position']): boolean {
  if (p.lineNumber < range.startLineNumber || p.lineNumber > range.endLineNumber) return false;
  if (p.lineNumber === range.startLineNumber && p.column < range.startColumn) return false;
  if (p.lineNumber === range.endLineNumber && p.column > range.endColumn) return false;
  return true;
}

/**
 * `order`: indexes into `items`, best first; the server's file order is kept within a rank. `start`: the position in
 * `order` to select first: past the symbol under the cursor, which is rarely the one wanted.
 */
export function rankLocations(
  items: readonly RankedItem[],
  origin: RankOrigin | null,
  reviewPaths: ReadonlySet<string>,
  headRoot: string,
): { order: number[]; start: number } {
  const rank = (item: RankedItem) => {
    if (origin && item.uri === origin.uri) return 0;
    return isInReview(item.path, reviewPaths, headRoot) ? 1 : 2;
  };
  const fileOrder = new Map<string, number>();
  for (const item of items) if (!fileOrder.has(item.uri)) fileOrder.set(item.uri, fileOrder.size);
  const order = items.map((_, i) => i);
  order.sort((ia, ib) => {
    const a = items[ia];
    const b = items[ib];
    return (
      rank(a) - rank(b) ||
      fileOrder.get(a.uri)! - fileOrder.get(b.uri)! ||
      a.range.startLineNumber - b.range.startLineNumber ||
      a.range.startColumn - b.range.startColumn
    );
  });
  const here = origin ? order.findIndex((i) => items[i].uri === origin.uri && contains(items[i].range, origin.position)) : -1;
  const start = here < 0 || order.length === 1 ? 0 : (here + 1) % order.length;
  return { order, start };
}

/** A file of the review (not a dependency or a file outside the diff). */
export function isInReview(path: string | null, reviewPaths: ReadonlySet<string>, headRoot: string): boolean {
  const root = headRoot.endsWith('/') ? headRoot : headRoot + '/';
  return !!path?.startsWith(root) && reviewPaths.has(path.slice(root.length));
}
