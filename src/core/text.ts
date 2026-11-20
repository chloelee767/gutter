import DiffMatchPatch from 'diff-match-patch';

const dmp = new DiffMatchPatch();

export interface Range {
  start: number;
  end: number;
}

export class LineIndex {
  private readonly starts: number[] = [0];

  constructor(readonly content: string) {
    for (let i = content.indexOf('\n'); i !== -1; i = content.indexOf('\n', i + 1)) {
      this.starts.push(i + 1);
    }
  }

  /** Number of lines, not counting the empty "line" after a trailing newline. */
  get lineCount(): number {
    const trailingNewline = this.content.endsWith('\n');
    return trailingNewline ? this.starts.length - 1 : this.starts.length;
  }

  /** 1-based line containing `offset`. */
  lineOf(offset: number): number {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  /** Offset of the first char of 1-based `line`. */
  lineStart(line: number): number {
    return this.starts[line - 1]!;
  }

  /** Offset just past the last char of `line`, excluding its line terminator (\n or \r\n). */
  lineEnd(line: number): number {
    const next = this.starts[line];
    if (next === undefined) return this.content.length;
    const nl = next - 1;
    return this.content[nl - 1] === '\r' ? nl - 1 : nl;
  }

  /** Offset just past `line` including its line terminator (end of content for the last line). */
  lineEndWithNewline(line: number): number {
    return this.starts[line] ?? this.content.length;
  }

  /** 1-based [startLine, endLine] covered by a non-empty range. */
  linesOf(range: Range): [number, number] {
    return [this.lineOf(range.start), this.lineOf(Math.max(range.start, range.end - 1))];
  }
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

export function splitsSurrogatePair(content: string, offset: number): boolean {
  return (
    offset > 0 &&
    offset < content.length &&
    isHighSurrogate(content.charCodeAt(offset - 1)) &&
    isLowSurrogate(content.charCodeAt(offset))
  );
}

/** Widens a range so neither edge falls inside a surrogate pair. */
export function snapToCodePoints(content: string, range: Range): Range {
  return {
    start: splitsSurrogatePair(content, range.start) ? range.start - 1 : range.start,
    end: splitsSurrogatePair(content, range.end) ? range.end + 1 : range.end,
  };
}

/** 1 - levenshtein / max length; 1 means identical. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const longest = Math.max(a.length, b.length);
  if (longest === 0) return 1;
  const diffs = dmp.diff_main(a, b, false);
  return 1 - dmp.diff_levenshtein(diffs) / longest;
}

/**
 * `similarity(a, b) >= threshold`, without diffing strings whose lengths alone
 * rule it out (the edit distance is at least the length difference).
 */
export function isSimilar(a: string, b: string, threshold: number): boolean {
  const longest = Math.max(a.length, b.length);
  if (longest > 0 && Math.min(a.length, b.length) / longest < threshold) return false;
  return similarity(a, b) >= threshold;
}

export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function indexesOf(content: string, needle: string): number[] {
  const found: number[] = [];
  if (!needle) return found;
  for (let i = content.indexOf(needle); i !== -1; i = content.indexOf(needle, i + 1)) {
    found.push(i);
  }
  return found;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Occurrences of `needle` where any whitespace run may match any other whitespace run. */
export function whitespaceFlexibleMatches(content: string, needle: string): Range[] {
  const words = needle.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const pattern = new RegExp(words.map(escapeRegExp).join('\\s+'), 'g');
  return [...content.matchAll(pattern)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
}
