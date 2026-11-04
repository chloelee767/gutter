import approxSearch from 'approx-string-match';
import type { Anchor, AnchorSnapshot, AnchorState } from '../shared/types.js';
import { coarseRanges, diffSegments, insertedRanges, type Segment } from './diff.js';
import {
  LineIndex,
  collapseWhitespace,
  indexesOf,
  isSimilar,
  similarity,
  snapToCodePoints,
  type Range,
} from './text.js';

export const CONTEXT_LENGTH = 32;
const DIFF_MIN_SIMILARITY = 0.3;
const FUZZY_MIN_SIMILARITY = 0.5;
const FUZZY_ERROR_RATIO = 0.25;
const FUZZY_ATTEMPTS = 3;
/** Shorter quotes are too generic to trust a search hit unless the surrounding text also matches. */
const DISTINCTIVE_QUOTE_LENGTH = 20;
const SHORT_QUOTE_MIN_CONTEXT = 0.5;
/** Neighbouring lines on one side at least this similar: the quote's surroundings were edited on one side only. */
const INTACT_SIDE_CONTEXT = 0.9;
/** A diff-mapped location with context at least this similar is where the quote still is. */
const SETTLED_CONTEXT = 0.5;
/** How much better a search hit must score to take over from a settled diff-mapped location. */
const MOVE_MARGIN = 0.2;
const NEIGHBOUR_LENGTH = 64;
/** How many blank lines to skip looking for a neighbouring line. */
const NEIGHBOUR_SCAN_LINES = 20;

export type GetSnapshot = (docHash: string) => string | null;

/** Where an anchor resolved to, in char offsets (and the lines those cover). */
export interface CharResolution {
  state: AnchorState;
  start: number | null;
  end: number | null;
  text: string | null;
  startLine: number | null;
  endLine: number | null;
  nearLine: number | null;
}

export interface ResolveResult {
  resolution: CharResolution;
  /** Snapshot to persist as `anchor.current`; the same object when nothing moved or when orphaned. */
  current: AnchorSnapshot;
}

export function makeSnapshot(content: string, docHash: string, range: Range): AnchorSnapshot {
  const { start, end } = snapToCodePoints(content, range);
  return {
    start,
    end,
    quote: content.slice(start, end),
    prefix: content.slice(Math.max(0, start - CONTEXT_LENGTH), start),
    suffix: content.slice(end, end + CONTEXT_LENGTH),
    docHash,
  };
}

export function sameSnapshot(a: AnchorSnapshot, b: AnchorSnapshot): boolean {
  return (
    a.start === b.start &&
    a.end === b.end &&
    a.docHash === b.docHash &&
    a.quote === b.quote &&
    a.prefix === b.prefix &&
    a.suffix === b.suffix
  );
}

/** Same text, or differs only in whitespace (reflow, CRLF). */
export function isSameText(a: string, b: string): boolean {
  return a === b || collapseWhitespace(a) === collapseWhitespace(b);
}

export function resolveAnchor(
  anchor: Anchor,
  content: string,
  docHash: string,
  getSnapshot: GetSnapshot,
  /** A line index of `content`, when the caller resolves many anchors against it. */
  lines: LineIndex = new LineIndex(content),
): ResolveResult {
  const { found, nearOffset } = locate(anchor, content, docHash, getSnapshot);

  if (!found) {
    return {
      resolution: {
        state: 'orphaned',
        start: null,
        end: null,
        text: null,
        startLine: null,
        endLine: null,
        nearLine: nearOffset === null ? null : lines.lineOf(nearOffset),
      },
      current: anchor.current,
    };
  }

  const current = makeSnapshot(content, docHash, found);
  const [startLine, endLine] = lines.linesOf(current);
  return {
    resolution: {
      state: isSameText(current.quote, anchor.original.quote) ? 'anchored' : 'changed',
      start: current.start,
      end: current.end,
      text: current.quote,
      startLine,
      endLine,
      nearLine: null,
    },
    current: sameSnapshot(current, anchor.current) ? anchor.current : current,
  };
}

/**
 * Where the quote is now. Candidates are the diff-mapped range and quote search
 * hits (see `findHits`); each is scored by text similarity + context
 * similarity (`Scorer`). A settled mapped range (its context still matches)
 * only loses to a hit scoring clearly higher; otherwise the best candidate
 * wins, and equally good candidates at different places mean orphaned.
 */
function locate(
  anchor: Anchor,
  content: string,
  docHash: string,
  getSnapshot: GetSnapshot,
): { found: Range | null; nearOffset: number | null } {
  const { current, original } = anchor;

  if (current.docHash === docHash && content.slice(current.start, current.end) === current.quote) {
    return { found: current, nearOffset: current.start };
  }

  // A missing current snapshot (garbage-collected) can still be diffed from the original one.
  const base = mapThroughDiff(current, content, docHash, getSnapshot) ?? mapThroughDiff(original, content, docHash, getSnapshot);
  const reference = base?.snapshot ?? current;
  const scorer = new Scorer(content, reference, original.quote, base?.oldContent ?? null);
  const scope = base ? diffScope(base, content) : WHOLE_DOC;
  const nearOffset = base?.start ?? null;

  const mappedRange = base && base.end > base.start ? { start: base.start, end: base.end } : null;
  // Inside a coarse hunk the diff does not know where the quote went.
  const lost = mappedRange !== null && base!.coarse.some((range) => overlaps(range, mappedRange));
  const scoredMapping = mappedRange && !lost ? scorer.score(mappedRange) : null;
  // A generic line (`return err`, `}`) the diff paired with a look-alike inside rewritten code is not trusted.
  // A short quote that occurs once in both versions is no look-alike, wherever it went.
  const trusted =
    scoredMapping !== null &&
    (isDistinctiveEnough(reference.quote, scoredMapping) ||
      (occursOnce(base!.oldContent, reference.quote) && occursOnce(content, scoredMapping.text)));
  const mapped = trusted ? scoredMapping : null;
  const settled = mapped !== null && mapped.context >= SETTLED_CONTEXT;
  if (settled && mapped.text === reference.quote) return { found: mapped.range, nearOffset };

  const quotes = [...new Set([reference.quote, current.quote, original.quote])];
  const lookFuzzy = !settled || mapped.textSimilarity < DIFF_MIN_SIMILARITY;
  const hits = findHits(content, quotes, scope, scorer, lookFuzzy).filter(
    (hit) => !mapped || !overlaps(hit.range, mapped.range),
  );
  const winner = choose(mapped, settled, hits);
  return { found: winner?.range ?? null, nearOffset };
}

/**
 * A settled mapped range stands unless a hit scores MOVE_MARGIN more; otherwise
 * the best candidate wins. Equally good candidates at different places: none.
 */
function choose(mapped: Candidate | null, settled: boolean, hits: Candidate[]): Candidate | null {
  const contenders = settled ? hits.filter((hit) => hit.score >= mapped!.score + MOVE_MARGIN) : [...hits];
  if (mapped && (!settled || contenders.length === 0)) contenders.push(mapped);
  contenders.sort((x, y) => y.score - x.score);
  const [best] = contenders;
  if (!best || (best === mapped && mapped.textSimilarity < DIFF_MIN_SIMILARITY)) return null;
  const tied = contenders.some((other) => other.score === best.score && !overlaps(other.range, best.range));
  return tied ? null : best;
}

function overlaps(a: Range, b: Range): boolean {
  return a.start < b.end && b.start < a.end;
}

// ---------------------------------------------------------------- diff mapping

interface DiffMapping extends Range {
  /** The snapshot that was mapped, and the old version it points into. */
  snapshot: AnchorSnapshot;
  oldContent: string;
  /** Text of the new version that did not exist (at this place) in the old one. */
  inserted: Range[];
  /** Changed text the diff could not refine: what happened inside is unknown. */
  coarse: Range[];
}

const segmentCache = new Map<string, Segment[]>();
const SEGMENT_CACHE_SIZE = 32;

function cachedDiff(oldText: string, oldHash: string, newText: string, newHash: string): Segment[] {
  const key = `${oldHash}:${newHash}`;
  const cached = segmentCache.get(key);
  if (cached) return cached;
  const segments = diffSegments(oldText, newText);
  if (segmentCache.size >= SEGMENT_CACHE_SIZE) segmentCache.delete(segmentCache.keys().next().value!);
  segmentCache.set(key, segments);
  return segments;
}

function mapThroughDiff(
  snapshot: AnchorSnapshot,
  content: string,
  docHash: string,
  getSnapshot: GetSnapshot,
): DiffMapping | null {
  const oldContent = getSnapshot(snapshot.docHash);
  if (oldContent === null || oldContent.slice(snapshot.start, snapshot.end) !== snapshot.quote) return null;
  const segments = cachedDiff(oldContent, snapshot.docHash, content, docHash);
  return {
    start: mapStart(segments, snapshot.start),
    end: mapEnd(segments, snapshot.end),
    snapshot,
    oldContent,
    inserted: insertedRanges(segments),
    coarse: coarseRanges(segments),
  };
}

/**
 * Text inserted exactly at the start stays outside the range. A position inside
 * replaced text maps to the start of the replacement.
 */
function mapStart(segments: Segment[], position: number): number {
  let oldPos = 0;
  let newPos = 0;
  for (const segment of segments) {
    if (segment.equal && position < oldPos + segment.oldLength) return newPos + (position - oldPos);
    if (!segment.equal && position < oldPos + segment.oldLength) return newPos;
    oldPos += segment.oldLength;
    newPos += segment.newLength;
  }
  return newPos;
}

/**
 * Text inserted exactly at the (exclusive) end stays outside the range. An end
 * inside replaced text maps to the end of the replacement.
 */
function mapEnd(segments: Segment[], position: number): number {
  let oldPos = 0;
  let newPos = 0;
  for (const segment of segments) {
    if (segment.equal && position <= oldPos + segment.oldLength) return newPos + (position - oldPos);
    if (!segment.equal && position <= oldPos + segment.oldLength && segment.oldLength > 0) {
      return newPos + segment.newLength;
    }
    oldPos += segment.oldLength;
    newPos += segment.newLength;
  }
  return newPos;
}

// ---------------------------------------------------------------- scoring

interface Candidate {
  range: Range;
  text: string;
  textSimilarity: number;
  /** Similarity of the rest of the quote's line(s), up to CONTEXT_LENGTH chars each side. */
  lineContext: number;
  /** Length of the candidate text plus that rest of its line(s). */
  lineLength: number;
  /** Similarity of the neighbouring lines (or, without the old version, of prefix/suffix). */
  neighbourContext: number;
  /** Similarity of the better-preserved side's neighbouring lines. */
  intactSide: number;
  context: number;
  score: number;
}

interface Surroundings {
  before: string;
  after: string;
}

/** `similarity`, but 0 without diffing when the lengths alone rule out DIFF_MIN_SIMILARITY. */
function textSimilarity(a: string, b: string): number {
  return isSimilar(a, b, DIFF_MIN_SIMILARITY) ? similarity(a, b) : 0;
}

function lineStartAt(text: string, offset: number): number {
  return text.lastIndexOf('\n', offset - 1) + 1;
}

function lineEndAt(text: string, offset: number): number {
  const newline = text.indexOf('\n', offset);
  if (newline === -1) return text.length;
  return text[newline - 1] === '\r' ? newline - 1 : newline;
}

/** The rest of the line(s) a range sits on, up to CONTEXT_LENGTH chars each side. */
function surroundingsIn(text: string, range: Range): Surroundings {
  const endsLine = range.end > range.start && text[range.end - 1] === '\n';
  return {
    before: text.slice(Math.max(lineStartAt(text, range.start), range.start - CONTEXT_LENGTH), range.start),
    after: endsLine ? '' : text.slice(range.end, Math.min(lineEndAt(text, range.end), range.end + CONTEXT_LENGTH)),
  };
}

/** The same, from a snapshot's stored prefix/suffix. */
function surroundingsOf(snapshot: AnchorSnapshot): Surroundings {
  const endsLine = snapshot.quote.endsWith('\n');
  const suffixLine = snapshot.suffix.split('\n')[0]!;
  return {
    before: snapshot.prefix.slice(snapshot.prefix.lastIndexOf('\n') + 1),
    after: endsLine ? '' : suffixLine.replace(/\r$/, ''),
  };
}

/**
 * The nearest non-blank line before and after the line(s) of `range`, extended
 * with the lines adjacent to it (up to a blank line) until NEIGHBOUR_LENGTH chars
 * are collected, each side. Several short lines matter for code, where the
 * nearest one is often as generic as the quote (`if err != nil {` above
 * `return err`, `}` below); stopping at blank lines keeps prose context to the
 * nearest paragraph or heading.
 */
function neighboursIn(text: string, range: Range): [string, string] {
  const before: string[] = [];
  let beforeLength = 0;
  let lineStart = lineStartAt(text, range.start);
  for (let n = 0; n < NEIGHBOUR_SCAN_LINES && lineStart > 0 && beforeLength < NEIGHBOUR_LENGTH; n++) {
    const start = lineStartAt(text, lineStart - 1);
    const line = text.slice(start, lineStart).trim();
    if (line) {
      before.unshift(line);
      beforeLength += line.length + 1;
    } else if (before.length > 0) {
      break;
    }
    lineStart = start;
  }
  const after: string[] = [];
  let afterLength = 0;
  let lineEnd = range.end > range.start && text[range.end - 1] === '\n' ? range.end : text.indexOf('\n', range.end) + 1;
  for (let n = 0; n < NEIGHBOUR_SCAN_LINES && lineEnd > 0 && lineEnd < text.length && afterLength < NEIGHBOUR_LENGTH; n++) {
    const end = text.indexOf('\n', lineEnd) + 1 || text.length;
    const line = text.slice(lineEnd, end).trim();
    if (line) {
      after.push(line);
      afterLength += line.length + 1;
    } else if (after.length > 0) {
      break;
    }
    lineEnd = end;
  }
  return [before.join('\n').slice(-NEIGHBOUR_LENGTH), after.join('\n').slice(0, NEIGHBOUR_LENGTH)];
}

function contextSimilarity(a: string, b: string): number {
  return similarity(collapseWhitespace(a), collapseWhitespace(b));
}

/**
 * Scores a candidate range against the last known quote and its context. With
 * the old version at hand, context is the rest of the quote's line plus its
 * neighbouring lines there; without it, the stored prefix/suffix.
 */
class Scorer {
  private readonly surroundings: Surroundings;
  private readonly neighbours: [string, string] | null;

  constructor(
    private readonly content: string,
    private readonly reference: AnchorSnapshot,
    private readonly originalQuote: string,
    oldContent: string | null,
  ) {
    this.surroundings = surroundingsOf(reference);
    this.neighbours = oldContent === null ? null : neighboursIn(oldContent, reference);
  }

  score(range: Range): Candidate {
    const text = this.content.slice(range.start, range.end);
    const textSim = Math.max(textSimilarity(text, this.reference.quote), textSimilarity(text, this.originalQuote));
    const here = surroundingsIn(this.content, range);
    const lineContext =
      (contextSimilarity(here.before, this.surroundings.before) + contextSimilarity(here.after, this.surroundings.after)) / 2;
    const [neighbourBefore, neighbourAfter] = this.neighbourSides(range);
    const neighbourContext = (neighbourBefore + neighbourAfter) / 2;
    // Neighbouring lines say more about where a line is than its own remainder does.
    const context = (lineContext + 2 * neighbourContext) / 3;
    const lineLength = distinctiveLength(here.before + text + here.after);
    return {
      range,
      text,
      textSimilarity: textSim,
      lineContext,
      lineLength,
      neighbourContext,
      intactSide: Math.max(neighbourBefore, neighbourAfter),
      context,
      score: textSim + context,
    };
  }

  private neighbourSides(range: Range): [number, number] {
    if (this.neighbours) {
      const [previous, next] = neighboursIn(this.content, range);
      return [contextSimilarity(previous, this.neighbours[0]), contextSimilarity(next, this.neighbours[1])];
    }
    const { prefix, suffix } = this.reference;
    const before = this.content.slice(Math.max(0, range.start - prefix.length), range.start);
    const after = this.content.slice(range.end, range.end + suffix.length);
    return [similarity(before, prefix), similarity(after, suffix)];
  }
}

// ---------------------------------------------------------------- quote search

/**
 * Where quote search may look. With a diff available, a hit must lie mostly in
 * text the diff marks as inserted: an occurrence in unchanged text existed in
 * the old version too, at a different place, so it is a different copy (think
 * boilerplate paragraphs, table cells, repeated words). A moved paragraph shows
 * up as an insertion, so it is still found. Without a diff anything goes.
 */
interface SearchScope {
  windows: Range[];
  inserted: Range[] | null;
}

const WHOLE_DOC: SearchScope = { windows: [{ start: 0, end: Infinity }], inserted: null };
const MIN_INSERTED_SHARE = 0.5;

/**
 * Inserted text, plus coarse hunks when the quote occurs exactly once in both
 * versions: then that one occurrence is the quote, wherever the diff lost it.
 */
function diffScope(mapping: DiffMapping, content: string): SearchScope {
  const { quote } = mapping.snapshot;
  const unique = (text: string) => {
    const first = text.indexOf(quote);
    return first !== -1 && text.indexOf(quote, first + 1) === -1;
  };
  const inserted =
    mapping.coarse.length > 0 && unique(mapping.oldContent) && unique(content)
      ? [...mapping.inserted, ...mapping.coarse].sort((x, y) => x.start - y.start)
      : mapping.inserted;
  return { windows: inserted, inserted };
}

/** Starts of `needle` in `content` that can lie mostly inside one of `windows`. */
function occurrencesIn(content: string, needle: string, windows: Range[]): number[] {
  const starts = new Set<number>();
  const reach = needle.length;
  for (const window of windows) {
    const from = Math.max(0, window.start - reach);
    const to = Math.min(content.length, window.end + reach);
    for (const start of indexesOf(content.slice(from, to), needle)) starts.add(from + start);
  }
  return [...starts];
}

/** Fraction of `range` covered by the sorted, disjoint `inserted` ranges. */
function insertedShare(range: Range, inserted: Range[]): number {
  let lo = 0;
  let hi = inserted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (inserted[mid]!.end <= range.start) lo = mid + 1;
    else hi = mid;
  }
  let covered = 0;
  for (let i = lo; i < inserted.length && inserted[i]!.start < range.end; i++) {
    covered += Math.min(range.end, inserted[i]!.end) - Math.max(range.start, inserted[i]!.start);
  }
  return covered / Math.max(range.end - range.start, 1);
}

function inScope(range: Range, scope: SearchScope): boolean {
  return scope.inserted === null || insertedShare(range, scope.inserted) >= MIN_INSERTED_SHARE;
}

/** Length of a quote that counts towards it being distinctive: indentation and line breaks do not. */
function distinctiveLength(text: string): number {
  return collapseWhitespace(text).length;
}

/**
 * A short quote is generic (a word, a table cell, a `return err` line): its
 * location only counts if the quote plus the rest of its line are long enough
 * to be distinctive together, or its neighbouring lines mostly match, or the
 * neighbouring lines on one side are (nearly) untouched.
 */
function isDistinctiveEnough(quote: string, candidate: Candidate): boolean {
  if (distinctiveLength(quote) >= DISTINCTIVE_QUOTE_LENGTH) return true;
  return (
    candidate.lineLength >= DISTINCTIVE_QUOTE_LENGTH ||
    candidate.neighbourContext >= SHORT_QUOTE_MIN_CONTEXT ||
    candidate.intactSide >= INTACT_SIDE_CONTEXT
  );
}

function occursOnce(text: string, needle: string): boolean {
  const first = text.indexOf(needle);
  return first !== -1 && text.indexOf(needle, first + 1) === -1;
}

/** A search hit for a short quote must, in addition, have the rest of its line unchanged. */
function isTrustworthyHit(quote: string, hit: Candidate): boolean {
  if (hit.textSimilarity < FUZZY_MIN_SIMILARITY) return false;
  if (distinctiveLength(quote) >= DISTINCTIVE_QUOTE_LENGTH) return true;
  return hit.lineContext >= 1 && isDistinctiveEnough(quote, hit);
}

/** Exact occurrences of any of `quotes` in scope; if none, fuzzy ones (when `fuzzy`). */
function findHits(content: string, quotes: string[], scope: SearchScope, scorer: Scorer, fuzzy: boolean): Candidate[] {
  const [quote] = quotes as [string];
  const exact = quotes
    .flatMap((q) => occurrencesIn(content, q, scope.windows).map((start) => ({ start, end: start + q.length })))
    .filter((range) => inScope(range, scope))
    .map((range) => scorer.score(range))
    .filter((hit) => isTrustworthyHit(quote, hit));
  if (exact.length > 0 || !fuzzy) return exact;
  for (const q of quotes) {
    const hits = findFuzzy(content, q, scope, scorer).filter((hit) => isTrustworthyHit(quote, hit));
    if (hits.length > 0) return hits;
  }
  return [];
}

function findFuzzy(content: string, quote: string, scope: SearchScope, scorer: Scorer): Candidate[] {
  const maxErrors = Math.floor(quote.length * FUZZY_ERROR_RATIO);
  if (maxErrors === 0) return [];
  const hits: Candidate[] = [];
  const reach = quote.length + maxErrors;
  for (const window of scope.windows) {
    const from = Math.max(0, window.start - reach);
    let text = content.slice(from, Math.min(content.length, window.end + reach));
    // approxSearch only reports the best matches: blank out better ones outside scope and look again.
    for (let attempt = 0; attempt < FUZZY_ATTEMPTS; attempt++) {
      const matches = approxSearch(text, quote, maxErrors).map((m) => ({ start: from + m.start, end: from + m.end }));
      const inside = matches.filter((range) => inScope(range, scope));
      if (inside.length > 0 || matches.length === 0) {
        hits.push(...inside.map((range) => scorer.score(range)));
        break;
      }
      for (const { start, end } of matches) text = text.slice(0, start - from) + '\0'.repeat(end - start) + text.slice(end - from);
    }
  }
  return hits;
}
