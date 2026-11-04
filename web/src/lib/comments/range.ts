// Line-range selection for new comments: "+" click, click-drag across lines, shift-click to extend.

export interface LineRange {
  startLine: number;
  endLine: number;
}

export function normalizeRange(a: number, b: number): LineRange {
  return a <= b ? { startLine: a, endLine: b } : { startLine: b, endLine: a };
}

/** Lines covered by an editor selection; a selection ending at column 1 of a later line excludes that line. */
export function selectionToLines(sel: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }): LineRange {
  let end = sel.endLineNumber;
  if (end > sel.startLineNumber && sel.endColumn === 1) end--;
  return normalizeRange(sel.startLineNumber, end);
}

/** Tracks a gutter gesture: mousedown on "+", optional drag, mouseup. */
export class GutterRangeTracker {
  private anchor: number | null = null;
  private current: number | null = null;
  private lastClicked: number | null = null;

  get active(): boolean {
    return this.anchor != null;
  }

  begin(line: number, extend: boolean): LineRange {
    this.anchor = extend && this.lastClicked != null ? this.lastClicked : line;
    this.current = line;
    return this.range()!;
  }

  move(line: number): LineRange | null {
    if (this.anchor == null) return null;
    this.current = line;
    return this.range();
  }

  /** Ends the gesture and returns the selected range. A plain click becomes the anchor for later shift-clicks. */
  end(): LineRange | null {
    const range = this.range();
    if (range && range.startLine === range.endLine) this.lastClicked = range.startLine;
    else if (this.current != null) this.lastClicked = this.current;
    this.anchor = null;
    this.current = null;
    return range;
  }

  cancel(): void {
    this.anchor = null;
    this.current = null;
  }

  range(): LineRange | null {
    if (this.anchor == null || this.current == null) return null;
    return normalizeRange(this.anchor, this.current);
  }
}
