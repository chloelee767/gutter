export interface TextLines {
  lineCount: number;
  lineText(line: number): string;
}

export interface Pos {
  line: number;
  column: number;
}

export type Motion =
  | 'left' | 'right' | 'down' | 'up' | 'wordNext' | 'wordPrev' | 'wordEnd'
  | 'lineStart' | 'lineFirstNonBlank' | 'lineEnd' | 'paragraphPrev' | 'paragraphNext' | 'firstLine' | 'lastLine';

export interface SelectionSpec {
  selectionStartLineNumber: number;
  selectionStartColumn: number;
  positionLineNumber: number;
  positionColumn: number;
}

type CharClass = 'blank' | 'word' | 'other';

function charClass(ch: string): CharClass {
  if (ch === ' ' || ch === '\t') return 'blank';
  return /[\p{L}\p{N}_]/u.test(ch) ? 'word' : 'other';
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

function firstNonBlankColumn(text: TextLines, line: number): number {
  const s = text.lineText(line);
  const i = [...s].findIndex((ch) => charClass(ch) !== 'blank');
  return i === -1 ? s.length + 1 : i + 1;
}

/** NORMAL block cursor: column in [1, max(1, line length)]. */
export function clampNormal(text: TextLines, pos: Pos): Pos {
  const line = clamp(pos.line, 1, text.lineCount);
  const column = clamp(pos.column, 1, Math.max(1, text.lineText(line).length));
  return { line, column };
}

/** Leaving INSERT, vim steps back onto the character before the cursor (never past column 1). */
export function cursorAfterInsert(text: TextLines, pos: Pos): Pos {
  return clampNormal(text, { line: pos.line, column: pos.column - 1 });
}

/** Word motions work on 0-based indexes into the line, then convert back. */
function wordNext(text: TextLines, from: Pos): Pos {
  let line = from.line;
  let i = from.column - 1;
  let s = text.lineText(line);
  if (i < s.length) {
    const cls = charClass(s[i]);
    if (cls !== 'blank') while (i < s.length && charClass(s[i]) === cls) i++;
  }
  for (;;) {
    if (i >= s.length) {
      if (line === text.lineCount) return { line, column: Math.max(1, s.length) };
      line++;
      i = 0;
      s = text.lineText(line);
      if (s.length === 0) return { line, column: 1 };
    } else if (charClass(s[i]) === 'blank') {
      i++;
    } else {
      return { line, column: i + 1 };
    }
  }
}

function wordEnd(text: TextLines, from: Pos): Pos {
  let line = from.line;
  let i = from.column;
  let s = text.lineText(line);
  for (;;) {
    if (i >= s.length) {
      if (line === text.lineCount) return { line, column: Math.max(1, s.length) };
      line++;
      i = 0;
      s = text.lineText(line);
    } else if (charClass(s[i]) === 'blank') {
      i++;
    } else {
      break;
    }
  }
  const cls = charClass(s[i]);
  while (i + 1 < s.length && charClass(s[i + 1]) === cls) i++;
  return { line, column: i + 1 };
}

function wordPrev(text: TextLines, from: Pos): Pos {
  let line = from.line;
  let s = text.lineText(line);
  let i = Math.min(from.column, s.length) - 2;
  for (;;) {
    if (i < 0) {
      if (line === 1) return { line: 1, column: 1 };
      line--;
      s = text.lineText(line);
      if (s.length === 0) return { line, column: 1 };
      i = s.length - 1;
    } else if (charClass(s[i]) === 'blank') {
      i--;
    } else {
      break;
    }
  }
  const cls = charClass(s[i]);
  while (i > 0 && charClass(s[i - 1]) === cls) i--;
  return { line, column: i + 1 };
}

function paragraph(text: TextLines, from: Pos, step: 1 | -1): Pos {
  for (let line = from.line + step; line >= 1 && line <= text.lineCount; line += step) {
    if (text.lineText(line).length === 0) return { line, column: 1 };
  }
  return step === 1
    ? { line: text.lineCount, column: text.lineText(text.lineCount).length }
    : { line: 1, column: 1 };
}

function repeat(from: Pos, times: number, step: (p: Pos) => Pos): Pos {
  let pos = from;
  for (let k = 0; k < times; k++) {
    const next = step(pos);
    if (next.line === pos.line && next.column === pos.column) break;
    pos = next;
  }
  return pos;
}

export function motionTarget(text: TextLines, from: Pos, motion: Motion, count: number | null): Pos {
  const n = count ?? 1;
  const start = clampNormal(text, from);
  const result = ((): Pos => {
    switch (motion) {
      case 'left': return { line: start.line, column: start.column - n };
      case 'right': return { line: start.line, column: start.column + n };
      case 'down': return { line: start.line + n, column: from.column };
      case 'up': return { line: start.line - n, column: from.column };
      case 'wordNext': return repeat(start, n, (p) => wordNext(text, p));
      case 'wordEnd': return repeat(start, n, (p) => wordEnd(text, p));
      case 'wordPrev': return repeat(start, n, (p) => wordPrev(text, p));
      case 'lineStart': return { line: start.line, column: 1 };
      case 'lineFirstNonBlank': return { line: start.line, column: firstNonBlankColumn(text, start.line) };
      case 'lineEnd': {
        const line = Math.min(text.lineCount, start.line + n - 1);
        return { line, column: text.lineText(line).length };
      }
      case 'paragraphNext': return repeat(start, n, (p) => paragraph(text, p, 1));
      case 'paragraphPrev': return repeat(start, n, (p) => paragraph(text, p, -1));
      case 'firstLine':
      case 'lastLine': {
        const line = clamp(count ?? (motion === 'firstLine' ? 1 : text.lineCount), 1, text.lineCount);
        return { line, column: firstNonBlankColumn(text, line) };
      }
    }
  })();
  return clampNormal(text, result);
}

/**
 * Where NORMAL j/k (and Ctrl-d/u/f/b) land after Monaco moved the cursor by view lines. Monaco moves to the
 * line end on the last line and to column 1 on the first; vim stays put. A move to another wrapped segment of
 * the same line keeps Monaco's column; a move to another line uses vim's wanted column (Infinity after `$`).
 */
export function verticalLanding(text: TextLines, before: Pos, after: Pos, viewLineChanged: boolean, wantedColumn: number): Pos {
  if (!viewLineChanged) return clampNormal(text, before);
  if (after.line === before.line) return clampNormal(text, after);
  return clampNormal(text, { line: after.line, column: wantedColumn });
}

const isBefore = (a: Pos, b: Pos) => a.line < b.line || (a.line === b.line && a.column < b.column);

/** Monaco selection for a visual range; char mode includes the char under anchor and head. */
export function visualSelection(text: TextLines, anchor: Pos, head: Pos, kind: 'char' | 'line'): SelectionSpec {
  const forward = kind === 'line' ? anchor.line <= head.line : !isBefore(head, anchor);
  const lineEndColumn = (line: number) => text.lineText(line).length + 1;
  const start = kind === 'line'
    ? { line: anchor.line, column: forward ? 1 : lineEndColumn(anchor.line) }
    : { line: anchor.line, column: forward ? anchor.column : anchor.column + 1 };
  const end = kind === 'line'
    ? { line: head.line, column: forward ? lineEndColumn(head.line) : 1 }
    : { line: head.line, column: forward ? head.column + 1 : head.column };
  return {
    selectionStartLineNumber: start.line,
    selectionStartColumn: start.column,
    positionLineNumber: end.line,
    positionColumn: end.column,
  };
}

/** Visual anchor/head from a Monaco selection made outside vim (mouse, Shift+arrows). */
export function visualFromSelection(text: TextLines, sel: SelectionSpec): { anchor: Pos; head: Pos } {
  const start = { line: sel.selectionStartLineNumber, column: sel.selectionStartColumn };
  const end = { line: sel.positionLineNumber, column: sel.positionColumn };
  if (start.line === end.line && start.column === end.column) {
    const anchor = clampNormal(text, start);
    return { anchor, head: anchor };
  }
  const lastIncluded = (exclusiveEnd: Pos, other: Pos): Pos => {
    if (exclusiveEnd.column === 1 && exclusiveEnd.line > other.line) {
      return { line: exclusiveEnd.line - 1, column: Math.max(1, text.lineText(exclusiveEnd.line - 1).length) };
    }
    return { line: exclusiveEnd.line, column: Math.max(1, exclusiveEnd.column - 1) };
  };
  return isBefore(end, start)
    ? { anchor: lastIncluded(start, end), head: end }
    : { anchor: start, head: lastIncluded(end, start) };
}

/**
 * `*` / `#`: the keyword (letters, digits, `_`) under the cursor, else the next one on the line, as Monaco
 * columns with an exclusive end. null when the rest of the line has none.
 */
export function keywordAt(lineText: string, column: number): { start: number; end: number } | null {
  let i = Math.max(0, column - 1);
  while (i < lineText.length && charClass(lineText[i]) !== 'word') i++;
  if (i >= lineText.length) return null;
  let start = i;
  while (start > 0 && charClass(lineText[start - 1]) === 'word') start--;
  let end = i;
  while (end < lineText.length && charClass(lineText[end]) === 'word') end++;
  return { start: start + 1, end: end + 1 };
}

/** `H` / `M` / `L` (count: Nth line from the top / bottom) among the lines on screen; null when none is. */
export function screenLine(visibleLines: readonly number[], where: 'top' | 'middle' | 'bottom', count: number): number | null {
  if (visibleLines.length === 0) return null;
  const last = visibleLines.length - 1;
  const index = where === 'top' ? Math.min(last, count - 1) : where === 'bottom' ? Math.max(0, last - count + 1) : Math.floor(last / 2);
  return visibleLines[index];
}

/**
 * The line itself when it is shown, else the nearest shown line (a hidden unchanged region is never a cursor
 * target: Monaco would draw the cursor on a neighbour). `shown`: the visible ranges around it; null when empty.
 */
export function nearestShownLine(shown: readonly { start: number; end: number }[], line: number): number | null {
  let best: number | null = null;
  for (const range of shown) {
    if (range.start <= line && line <= range.end) return line;
    const candidate = line < range.start ? range.start : range.end;
    if (best === null || Math.abs(candidate - line) < Math.abs(best - line)) best = candidate;
  }
  return best;
}
