// Fuzzy matching for file paths and symbol names (fzf-v1 style: greedy forward scan, backward tightening,
// then scoring by match positions). Linear per candidate, so filtering tens of thousands of paths stays fast.

export interface FuzzyMatch {
  score: number;
  positions: number[]; // indices into the target, ascending
}

const SCORE_MATCH = 16;
const BONUS_SLASH = 12;
const BONUS_SEPARATOR = 9;
const BONUS_CAMEL = 7;
const BONUS_CONSECUTIVE = 6;
const BONUS_BASENAME = 4;
const PENALTY_GAP_START = 3;
const PENALTY_GAP_EXTEND = 1;

function isSeparator(ch: string): boolean {
  return ch === '_' || ch === '-' || ch === '.' || ch === ' ' || ch === ':';
}

function isUpper(ch: string): boolean {
  return ch >= 'A' && ch <= 'Z';
}

function isLowerOrDigit(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
}

function boundaryBonus(target: string, i: number): number {
  if (i === 0) return BONUS_SLASH;
  const prev = target[i - 1];
  if (prev === '/' || prev === '\\') return BONUS_SLASH;
  if (isSeparator(prev)) return BONUS_SEPARATOR;
  if (isUpper(target[i]) && isLowerOrDigit(prev)) return BONUS_CAMEL;
  return 0;
}

/** Match `query` (lowercase, no spaces) as a subsequence of target[from..]; returns positions or null. */
function matchPositions(queryLower: string, target: string, targetLower: string, from: number): number[] | null {
  let qi = 0;
  let end = -1;
  for (let i = from; i < targetLower.length && qi < queryLower.length; i++) {
    if (targetLower[i] === queryLower[qi]) {
      qi++;
      if (qi === queryLower.length) end = i;
    }
  }
  if (end < 0) return null;
  // Backward tightening: from the end, match the query in reverse to find the shortest window.
  const positions = new Array<number>(queryLower.length);
  qi = queryLower.length - 1;
  for (let i = end; i >= from && qi >= 0; i--) {
    if (targetLower[i] === queryLower[qi]) {
      positions[qi] = i;
      qi--;
    }
  }
  // Prefer word boundaries: move each position (left to right) to a later boundary occurrence if one exists
  // before the next matched position. Cheap and improves "fb" -> "foo_bar" style matches.
  for (let p = 0; p < positions.length; p++) {
    const limit = p + 1 < positions.length ? positions[p + 1] : targetLower.length;
    if (boundaryBonus(target, positions[p]) > 0) continue;
    if (p > 0 && positions[p] === positions[p - 1] + 1) continue;
    for (let i = positions[p] + 1; i < limit; i++) {
      if (targetLower[i] === queryLower[p] && boundaryBonus(target, i) > 0) {
        positions[p] = i;
        break;
      }
    }
  }
  return positions;
}

function scorePositions(target: string, positions: number[], basenameStart: number): number {
  let score = 0;
  let prev = -2;
  for (const pos of positions) {
    score += SCORE_MATCH + boundaryBonus(target, pos);
    if (pos >= basenameStart) score += BONUS_BASENAME;
    if (pos === prev + 1) score += BONUS_CONSECUTIVE;
    else if (prev >= 0) score -= PENALTY_GAP_START + Math.min(pos - prev - 2, 20) * PENALTY_GAP_EXTEND;
    prev = pos;
  }
  return score - target.length * 0.05;
}

function matchTerm(term: string, target: string, targetLower: string): FuzzyMatch | null {
  const slash = target.lastIndexOf('/');
  const basenameStart = slash + 1;
  const full = matchPositions(term, target, targetLower, 0);
  if (!full) return null;
  let best: FuzzyMatch = { score: scorePositions(target, full, basenameStart), positions: full };
  if (basenameStart > 0) {
    const inBase = matchPositions(term, target, targetLower, basenameStart);
    if (inBase) {
      const score = scorePositions(target, inBase, basenameStart);
      if (score > best.score) best = { score, positions: inBase };
    }
  }
  // An exact substring anywhere usually beats a scattered match.
  const idx = targetLower.lastIndexOf(term);
  if (idx >= 0) {
    const positions = Array.from({ length: term.length }, (_, k) => idx + k);
    const score = scorePositions(target, positions, basenameStart);
    if (score > best.score) best = { score, positions };
  }
  return best;
}

/** Score `target` against `query` (case-insensitive; whitespace separates terms that must all match). */
export function fuzzyMatch(query: string, target: string): FuzzyMatch | null {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return { score: 0, positions: [] };
  const targetLower = target.toLowerCase();
  let score = 0;
  const positions = new Set<number>();
  for (const term of terms) {
    const m = matchTerm(term, target, targetLower);
    if (!m) return null;
    score += m.score;
    for (const p of m.positions) positions.add(p);
  }
  return { score, positions: [...positions].sort((a, b) => a - b) };
}

export interface Ranked<T> {
  item: T;
  match: FuzzyMatch;
}

/** Filter and rank items; stable for equal scores (keeps input order, e.g. review files before others). */
export function fuzzyFilter<T>(items: readonly T[], query: string, key: (item: T) => string, limit = Infinity): Ranked<T>[] {
  if (!query.trim()) return items.slice(0, limit).map((item) => ({ item, match: { score: 0, positions: [] } }));
  const out: (Ranked<T> & { index: number })[] = [];
  for (let i = 0; i < items.length; i++) {
    const match = fuzzyMatch(query, key(items[i]));
    if (match) out.push({ item: items[i], match, index: i });
  }
  out.sort((a, b) => b.match.score - a.match.score || a.index - b.index);
  return out.slice(0, limit).map(({ item, match }) => ({ item, match }));
}

/** Split `text` into segments for highlighting matched positions. */
export function highlightSegments(text: string, positions: readonly number[], offset = 0): { text: string; hit: boolean }[] {
  const hits = new Set<number>();
  for (const p of positions) if (p >= offset && p < offset + text.length) hits.add(p - offset);
  const segments: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const hit = hits.has(i);
    const last = segments[segments.length - 1];
    if (last && last.hit === hit) last.text += text[i];
    else segments.push({ text: text[i], hit });
  }
  return segments;
}

/** 0 = exact name, 1 = name prefix, 2 = other; compares the whole name and its last dotted segment ("pkg.Type.Method"). */
export function symbolTier(name: string, query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 2;
  const full = name.toLowerCase();
  const tail = full.slice(full.lastIndexOf('.') + 1);
  if (full === q || tail === q) return 0;
  if (full.startsWith(q) || tail.startsWith(q)) return 1;
  return 2;
}

/** fuzzyFilter for symbol names, with exact and prefix matches first. */
export function rankSymbols<T>(items: readonly T[], query: string, name: (item: T) => string, limit = Infinity): Ranked<T>[] {
  const ranked = fuzzyFilter(items, query, name);
  const tiers = new Map(ranked.map((r) => [r, symbolTier(name(r.item), query)]));
  return ranked.sort((a, b) => tiers.get(a)! - tiers.get(b)!).slice(0, limit); // sort is stable: score order within a tier
}
