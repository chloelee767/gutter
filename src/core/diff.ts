import DiffMatchPatch from 'diff-match-patch';

/** A run of unchanged text, or a merged run of deletions + insertions ("hunk"). */
export interface Segment {
  equal: boolean;
  oldLength: number;
  newLength: number;
  /** A replacement too big (or too late in the time budget) to refine: where text went inside it is unknown. */
  coarse?: boolean;
}

/** Hunks with more text than this (old + new) are not refined to characters. */
const REFINE_LIMIT = 200_000;
/** Gaps between unique-line anchors with more lines than this are not line-diffed with Myers. */
const MYERS_LINE_LIMIT = 200_000;
/** Myers runs on lines encoded as one UTF-16 code unit each. */
const MYERS_DISTINCT_LIMIT = 0xffff;

/** Total time one diff may spend refining hunks; past it, hunks stay whole (coarse). Small hunks go first. */
const REFINE_BUDGET_MS = 1000;
/** Hunks with more old x new lines than this are not paired line by line before refining. */
const PAIR_LIMIT = 2_500;
/** Token overlap (Dice) above which two lines of a hunk count as one line edited in place. */
const PAIR_MIN_SIMILARITY = 0.5;

const dmp = new DiffMatchPatch();

/** Lines with their terminators; no empty last line. */
function splitLines(text: string): string[] {
  const lines: string[] = [];
  let start = 0;
  for (let nl = text.indexOf('\n'); nl !== -1; nl = text.indexOf('\n', start)) {
    lines.push(text.slice(start, nl + 1));
    start = nl + 1;
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

/** What lines are matched on: a CRLF <-> LF switch alone does not make a line different. */
function lineKey(line: string): string {
  return line.endsWith('\r\n') ? line.slice(0, -2) + '\n' : line;
}

function isBlank(line: string): boolean {
  return line.trim() === '';
}

/** Indexes of `lines[lo, hi)` whose content occurs exactly once in that range. */
function uniqueLines(lines: string[], lo: number, hi: number): Map<string, number> {
  const seen = new Map<string, number>();
  for (let i = lo; i < hi; i++) {
    const line = lines[i]!;
    seen.set(line, seen.has(line) ? -1 : i);
  }
  return seen;
}

/** Longest increasing subsequence of `pairs` by their second element (pairs sorted by first). */
function longestIncreasing(pairs: [number, number][]): [number, number][] {
  const tails: number[] = [];
  const previous: number[] = new Array(pairs.length);
  for (let i = 0; i < pairs.length; i++) {
    const value = pairs[i]![1];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]!]![1] < value) lo = mid + 1;
      else hi = mid;
    }
    previous[i] = lo > 0 ? tails[lo - 1]! : -1;
    tails[lo] = i;
  }
  const result: [number, number][] = [];
  for (let i = tails.at(-1) ?? -1; i !== -1; i = previous[i]!) result.push(pairs[i]!);
  return result.reverse();
}

/** Lines unique on both sides of the gap, kept in an order-preserving subset (patience diff). */
function patienceAnchors(a: string[], b: string[], aLo: number, aHi: number, bLo: number, bHi: number) {
  const inA = uniqueLines(a, aLo, aHi);
  const inB = uniqueLines(b, bLo, bHi);
  const pairs: [number, number][] = [];
  for (const [line, i] of inA) {
    const j = inB.get(line);
    if (i !== -1 && j !== undefined && j !== -1) pairs.push([i, j]);
  }
  pairs.sort((x, y) => x[0] - y[0]);
  return longestIncreasing(pairs);
}

/**
 * Fallback when no line is unique: a line occurring equally often on both
 * sides pairs its k-th occurrences, kept in an order-preserving subset. Handles
 * docs with repeated blocks, where patience finds nothing.
 */
function equalCountAnchors(a: string[], b: string[], aLo: number, aHi: number, bLo: number, bHi: number) {
  const positions = (lines: string[], lo: number, hi: number) => {
    const map = new Map<string, number[]>();
    for (let i = lo; i < hi; i++) {
      const list = map.get(lines[i]!);
      if (list) list.push(i);
      else map.set(lines[i]!, [i]);
    }
    return map;
  };
  const inB = positions(b, bLo, bHi);
  const pairs: [number, number][] = [];
  for (const [line, inA] of positions(a, aLo, aHi)) {
    const matches = inB.get(line);
    if (matches?.length === inA.length) inA.forEach((i, k) => pairs.push([i, matches[k]!]));
  }
  pairs.sort((x, y) => x[0] - y[0]);
  return longestIncreasing(pairs);
}

function hasCommonLine(a: string[], b: string[], aLo: number, aHi: number, bLo: number, bHi: number): boolean {
  const inA = new Set(a.slice(aLo, aHi));
  for (let j = bLo; j < bHi; j++) if (inA.has(b[j]!)) return true;
  return false;
}

/** Myers line diff of a gap that has no unique common lines (repeated lines like blanks, `---`). */
function myersMatches(a: string[], b: string[], aLo: number, aHi: number, bLo: number, bHi: number, out: [number, number][]) {
  if (aHi - aLo > MYERS_LINE_LIMIT || bHi - bLo > MYERS_LINE_LIMIT) return;
  if (!hasCommonLine(a, b, aLo, aHi, bLo, bHi)) return;
  const ids = new Map<string, string>();
  const encode = (lines: string[], lo: number, hi: number) => {
    let encoded = '';
    for (let i = lo; i < hi; i++) {
      let id = ids.get(lines[i]!);
      if (id === undefined) {
        id = String.fromCharCode(ids.size + 1);
        ids.set(lines[i]!, id);
      }
      encoded += id;
    }
    return encoded;
  };
  const encodedA = encode(a, aLo, aHi);
  const encodedB = encode(b, bLo, bHi);
  if (ids.size >= MYERS_DISTINCT_LIMIT) return;
  dmp.Diff_Timeout = 0.5;
  const diffs = dmp.diff_main(encodedA, encodedB, false);
  let i = aLo;
  let j = bLo;
  for (const [op, text] of diffs) {
    if (op === DiffMatchPatch.DIFF_EQUAL) {
      for (let k = 0; k < text.length; k++) out.push([i + k, j + k]);
    }
    if (op !== DiffMatchPatch.DIFF_INSERT) i += text.length;
    if (op !== DiffMatchPatch.DIFF_DELETE) j += text.length;
  }
}

/**
 * How many lines at one end of the gap [lo, hi) belong to the same paragraph
 * as the matched line just outside that end (0 if a blank line separates them).
 */
function gluedLines(lines: string[], lo: number, hi: number, end: 'start' | 'end'): number {
  const [outside, from, step] = end === 'start' ? [lo - 1, lo, 1] : [hi, hi - 1, -1];
  if (outside < 0 || outside >= lines.length || isBlank(lines[outside]!)) return 0;
  let count = 0;
  for (let i = from; i >= lo && i < hi && !isBlank(lines[i]!); i += step) count++;
  return count;
}

/**
 * Whether the gaps hold the same lines in the same order. Matching them would
 * pair them up one by one anyway (unique lines pair in order, the rest by equal
 * counts); this just gets there without building maps for every small gap.
 */
function sameLines(a: string[], b: string[], aLo: number, aHi: number, bLo: number, bHi: number): boolean {
  if (aHi - aLo !== bHi - bLo) return false;
  for (let k = 0; k < aHi - aLo; k++) if (a[aLo + k] !== b[bLo + k]) return false;
  return true;
}

/** Pairs of equal lines [oldIndex, newIndex], increasing in both. */
function matchLines(a: string[], b: string[]): [number, number][] {
  const out: [number, number][] = [];
  const gaps: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  while (gaps.length > 0) {
    const [aLo, aHi, bLo, bHi] = gaps.pop()!;
    if (aLo === aHi || bLo === bHi) continue;
    if (sameLines(a, b, aLo, aHi, bLo, bHi)) {
      for (let k = 0; k < aHi - aLo; k++) out.push([aLo + k, bLo + k]);
      continue;
    }

    // Unique lines first: stripping a common prefix/suffix first would pair up
    // look-alike lines (e.g. "Status: done") from different sections.
    let anchors = patienceAnchors(a, b, aLo, aHi, bLo, bHi);
    if (anchors.length === 0) anchors = equalCountAnchors(a, b, aLo, aHi, bLo, bHi);
    if (anchors.length > 0) {
      let i = aLo;
      let j = bLo;
      for (const [ai, bj] of anchors) {
        out.push([ai, bj]);
        gaps.push([i, ai, j, bj]);
        i = ai + 1;
        j = bj + 1;
      }
      gaps.push([i, aHi, j, bHi]);
      continue;
    }

    const room = Math.min(aHi - aLo, bHi - bLo);
    let prefix = 0;
    while (prefix < room && a[aLo + prefix] === b[bLo + prefix]) prefix++;
    let suffix = 0;
    while (suffix < room && a[aHi - 1 - suffix] === b[bHi - 1 - suffix]) suffix++;
    if (prefix === 0 && suffix === 0) {
      myersMatches(a, b, aLo, aHi, bLo, bHi, out);
      continue;
    }
    if (prefix + suffix > room) {
      // The old lines fit at either end (a block was duplicated next to itself):
      // keep them with the neighbour their paragraph was glued to.
      const gluedToEnd = gluedLines(a, aLo, aHi, 'end') > gluedLines(a, aLo, aHi, 'start');
      if (gluedToEnd) prefix = room - suffix;
      else suffix = room - prefix;
    }
    for (let k = 0; k < prefix; k++) out.push([aLo + k, bLo + k]);
    for (let k = 0; k < suffix; k++) out.push([aHi - 1 - k, bHi - 1 - k]);
    gaps.push([aLo + prefix, aHi - suffix, bLo + prefix, bHi - suffix]);
  }
  return out.sort((x, y) => x[0] - y[0]);
}

/**
 * Non-blank lines left unmatched on both sides with the same text, once each:
 * a line moved past others. Inside a hunk they must not be paired with a
 * look-alike line that took their old slot.
 */
function movedLines(a: string[], b: string[], matches: [number, number][]): { old: Set<number>; new: Set<number> } {
  const matchedOld = new Uint8Array(a.length);
  const matchedNew = new Uint8Array(b.length);
  for (const [i, j] of matches) {
    matchedOld[i] = 1;
    matchedNew[j] = 1;
  }
  const unmatched = (lines: string[], matched: Uint8Array) => {
    const map = new Map<string, number>();
    lines.forEach((line, i) => {
      if (!matched[i] && !isBlank(line)) map.set(line, map.has(line) ? -1 : i);
    });
    return map;
  };
  const inA = unmatched(a, matchedOld);
  const inB = unmatched(b, matchedNew);
  const moved = { old: new Set<number>(), new: new Set<number>() };
  for (const [line, i] of inA) {
    const j = inB.get(line);
    if (i !== -1 && j !== undefined && j !== -1) {
      moved.old.add(i);
      moved.new.add(j);
    }
  }
  return moved;
}

function tokenCounts(line: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of line.match(/\w+|[^\s\w]/g) ?? []) counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
}

/** Dice coefficient of two token multisets; 0 when either is empty. */
function tokenSimilarity(x: Map<string, number>, y: Map<string, number>): number {
  let sizeX = 0;
  let sizeY = 0;
  let shared = 0;
  for (const n of x.values()) sizeX += n;
  for (const n of y.values()) sizeY += n;
  if (sizeX === 0 || sizeY === 0) return 0;
  for (const [token, n] of x) shared += Math.min(n, y.get(token) ?? 0);
  return (2 * shared) / (sizeX + sizeY);
}

/**
 * Lines of a hunk that are each other's clearly most similar line: one line
 * edited in place. Kept in an order-preserving subset. Pairing by similarity
 * (not position) keeps an edited, reordered list item with its own text.
 */
function similarLinePairs(
  a: string[],
  b: string[],
  aLo: number,
  aHi: number,
  bLo: number,
  bHi: number,
  moved: { old: Set<number>; new: Set<number> },
): [number, number][] {
  const tokensA = a.slice(aLo, aHi).map(tokenCounts);
  const tokensB = b.slice(bLo, bHi).map(tokenCounts);
  // A moved-in line is explained by its twin, so it is nobody's edit; a line
  // with a twin elsewhere may still have been edited here (copied, then changed).
  const scores = tokensA.map((x) => tokensB.map((y, j) => (moved.new.has(bLo + j) ? 0 : tokenSimilarity(x, y))));
  const uniqueBest = (values: number[]): number => {
    let best = -1;
    let tie = false;
    values.forEach((v, k) => {
      if (best === -1 || v > values[best]!) [best, tie] = [k, false];
      else if (v === values[best]) tie = true;
    });
    return tie || best === -1 || values[best]! < PAIR_MIN_SIMILARITY ? -1 : best;
  };
  const pairs: [number, number][] = [];
  scores.forEach((row, i) => {
    const j = uniqueBest(row);
    if (j !== -1 && uniqueBest(scores.map((r) => r[j]!)) === i) pairs.push([aLo + i, bLo + j]);
  });
  return longestIncreasing(pairs);
}

/** A changed region, refined to characters later (smallest first, within the time budget). */
interface Hunk {
  oldText: string;
  newText: string;
  segments: Segment[] | null;
}

type Part = Segment | Hunk;

function hunk(oldText: string, newText: string): Hunk {
  return { oldText, newText, segments: null };
}

function pushSegment(segments: Segment[], equal: boolean, oldLength: number, newLength: number, coarse = false): void {
  if (oldLength === 0 && newLength === 0) return;
  const last = segments.at(-1);
  if (last && last.equal === equal && Boolean(last.coarse) === coarse) {
    last.oldLength += oldLength;
    last.newLength += newLength;
  } else {
    segments.push(coarse ? { equal, oldLength, newLength, coarse } : { equal, oldLength, newLength });
  }
}

/** Two lines matched by key: equal, or differing only in their line terminator. */
function pushMatchedLine(parts: Part[], oldLine: string, newLine: string): void {
  if (oldLine === newLine) {
    const last = parts.at(-1);
    if (last && 'equal' in last && last.equal) {
      last.oldLength += oldLine.length;
      last.newLength += newLine.length;
    } else {
      parts.push({ equal: true, oldLength: oldLine.length, newLength: newLine.length });
    }
    return;
  }
  const prefix = dmp.diff_commonPrefix(oldLine, newLine);
  const suffix = Math.min(dmp.diff_commonSuffix(oldLine, newLine), Math.min(oldLine.length, newLine.length) - prefix);
  parts.push({ equal: true, oldLength: prefix, newLength: prefix });
  parts.push({ equal: false, oldLength: oldLine.length - prefix - suffix, newLength: newLine.length - prefix - suffix });
  parts.push({ equal: true, oldLength: suffix, newLength: suffix });
}

/**
 * Lines a[aLo, aHi) were replaced by b[bLo, bHi). Splits the replacement at
 * lines edited in place; a stretch holding a moved line becomes a plain
 * deletion + insertion so nothing in it is paired with a stranger.
 */
function pushReplacement(
  parts: Part[],
  a: string[],
  b: string[],
  keysA: string[],
  keysB: string[],
  span: [number, number, number, number],
  moved: { old: Set<number>; new: Set<number> },
): void {
  const [aLo, aHi, bLo, bHi] = span;
  const text = (lines: string[], lo: number, hi: number) => lines.slice(lo, hi).join('');
  const pushStretch = (i: number, iEnd: number, j: number, jEnd: number) => {
    let hasMoved = false;
    for (let k = i; k < iEnd; k++) hasMoved ||= moved.old.has(k);
    for (let k = j; k < jEnd; k++) hasMoved ||= moved.new.has(k);
    if (hasMoved) {
      parts.push(hunk(text(a, i, iEnd), ''), hunk('', text(b, j, jEnd)));
    } else {
      parts.push(hunk(text(a, i, iEnd), text(b, j, jEnd)));
    }
  };

  const lines = (aHi - aLo) * (bHi - bLo);
  const plainSwap = lines === 1 && !moved.old.has(aLo) && !moved.new.has(bLo);
  if (lines === 0 || lines > PAIR_LIMIT || plainSwap) {
    parts.push(hunk(text(a, aLo, aHi), text(b, bLo, bHi)));
    return;
  }
  let i = aLo;
  let j = bLo;
  for (const [ai, bj] of similarLinePairs(keysA, keysB, aLo, aHi, bLo, bHi, moved)) {
    pushStretch(i, ai, j, bj);
    parts.push(hunk(a[ai]!, b[bj]!));
    i = ai + 1;
    j = bj + 1;
  }
  pushStretch(i, aHi, j, bHi);
}

/** Character-level diff of one changed hunk, so edits inside a line map precisely. */
function refineHunk(oldText: string, newText: string, deadline: number): Segment[] {
  const segments: Segment[] = [];
  if (!oldText || !newText) {
    pushSegment(segments, false, oldText.length, newText.length);
    return segments;
  }
  const prefix = dmp.diff_commonPrefix(oldText, newText);
  const suffix = Math.min(dmp.diff_commonSuffix(oldText, newText), Math.min(oldText.length, newText.length) - prefix);
  const oldMiddle = oldText.slice(prefix, oldText.length - suffix);
  const newMiddle = newText.slice(prefix, newText.length - suffix);
  pushSegment(segments, true, prefix, prefix);
  const remainingMs = deadline - performance.now();
  if (!oldMiddle || !newMiddle) {
    pushSegment(segments, false, oldMiddle.length, newMiddle.length);
  } else if (oldMiddle.length + newMiddle.length > REFINE_LIMIT || remainingMs <= 0) {
    pushSegment(segments, false, oldMiddle.length, newMiddle.length, true);
  } else {
    dmp.Diff_Timeout = Math.min(remainingMs, 500) / 1000;
    const diffs = dmp.diff_main(oldMiddle, newMiddle, false);
    dmp.diff_cleanupSemantic(diffs);
    for (const [op, chunk] of diffs) {
      if (op === DiffMatchPatch.DIFF_EQUAL) pushSegment(segments, true, chunk.length, chunk.length);
      else if (op === DiffMatchPatch.DIFF_DELETE) pushSegment(segments, false, chunk.length, 0);
      else pushSegment(segments, false, 0, chunk.length);
    }
  }
  pushSegment(segments, true, suffix, suffix);
  return segments;
}

/**
 * Diff old -> new as alternating equal / changed segments. Lines are matched
 * first (patience diff: unique lines anchor, so it stays fast and sensible on
 * large docs with many scattered edits), changed hunks are split at lines
 * edited in place, then each piece is refined to characters.
 */
export function diffSegments(oldText: string, newText: string): Segment[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const keysA = a.map(lineKey);
  const keysB = b.map(lineKey);
  const matches = matchLines(keysA, keysB);
  const moved = movedLines(keysA, keysB, matches);

  const parts: Part[] = [];
  let i = 0;
  let j = 0;
  for (const [ai, bj] of [...matches, [a.length, b.length] as [number, number]]) {
    if (i < ai || j < bj) pushReplacement(parts, a, b, keysA, keysB, [i, ai, j, bj], moved);
    if (ai < a.length) pushMatchedLine(parts, a[ai]!, b[bj]!);
    i = ai + 1;
    j = bj + 1;
  }

  const deadline = performance.now() + REFINE_BUDGET_MS;
  const hunks = parts.filter((part): part is Hunk => 'oldText' in part);
  hunks.sort((x, y) => x.oldText.length + x.newText.length - (y.oldText.length + y.newText.length));
  for (const h of hunks) h.segments = refineHunk(h.oldText, h.newText, deadline);

  // Changes from different parts stay separate: a moved line's deletion must
  // not merge with the insertion next to it into one "replacement".
  const segments: Segment[] = [];
  for (const part of parts) {
    for (const s of 'oldText' in part ? part.segments! : [part]) {
      if (s.oldLength === 0 && s.newLength === 0) continue;
      const last = segments.at(-1);
      if (s.equal && last?.equal) {
        last.oldLength += s.oldLength;
        last.newLength += s.newLength;
      } else {
        segments.push({ ...s });
      }
    }
  }
  return segments;
}

/** Ranges of the new text that are not unchanged text from the old version (coarse hunks excluded). */
export function insertedRanges(segments: Segment[]): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  let newPos = 0;
  for (const segment of segments) {
    if (!segment.equal && !segment.coarse && segment.newLength > 0) {
      ranges.push({ start: newPos, end: newPos + segment.newLength });
    }
    newPos += segment.newLength;
  }
  return ranges;
}

/** Ranges of the new text inside coarse (unrefined) hunks. */
export function coarseRanges(segments: Segment[]): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  let newPos = 0;
  for (const segment of segments) {
    if (segment.coarse) ranges.push({ start: newPos, end: newPos + segment.newLength });
    newPos += segment.newLength;
  }
  return ranges;
}
