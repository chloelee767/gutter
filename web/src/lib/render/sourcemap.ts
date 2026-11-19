// Ported from margin: web/src/lib/render/sourcemap.ts (keep in sync).
/**
 * Maps rendered DOM text <-> markdown source offsets (UTF-16).
 *
 * Every element rendered from markdown carries data-src-start/end (see markdown.ts).
 * For each text node we greedily align its characters to the source inside the
 * nearest ranged ancestor, continuing after whatever earlier siblings consumed.
 * Unmatched (generated) characters get -1.
 */
import { SRC_END_ATTR, SRC_START_ATTR } from './markdown';

export interface SourceRange {
  start: number;
  end: number;
}

const charMaps = new WeakMap<Text, Int32Array>();
const sourceOf = new WeakMap<Text, string>();

export function getCharMap(node: Text): Int32Array | undefined {
  return charMaps.get(node);
}

interface Cursor {
  pos: number;
}

const entityCache = new Map<string, string | null>();

function decodeEntity(entity: string): string | null {
  const cached = entityCache.get(entity);
  if (cached !== undefined) return cached;
  let decoded: string | null = null;
  const numeric = /^&#(x[0-9a-f]+|[0-9]+);$/i.exec(entity);
  if (numeric) {
    const raw = numeric[1]!;
    const code = raw[0] === 'x' || raw[0] === 'X' ? parseInt(raw.slice(1), 16) : parseInt(raw, 10);
    try {
      decoded = code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '�';
    } catch {
      decoded = null;
    }
  } else if (typeof document !== 'undefined') {
    const el = document.createElement('textarea');
    el.innerHTML = entity;
    decoded = el.value !== entity ? el.value : null;
  }
  entityCache.set(entity, decoded);
  return decoded;
}

const ENTITY_RE = /&(?:#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,31});/iy;
const WORD_CHAR = /[\p{L}\p{N}]/u;
const WS_CHAR = /\s/;

/** Length of the entity at `pos` if it decodes to something, else 0. */
function entityAt(source: string, pos: number, hi: number): { length: number; decoded: string } | null {
  if (source[pos] !== '&') return null;
  ENTITY_RE.lastIndex = pos;
  const m = ENTITY_RE.exec(source);
  if (!m || pos + m[0].length > hi) return null;
  const decoded = decodeEntity(m[0]);
  return decoded ? { length: m[0].length, decoded } : null;
}

function alignText(text: string, source: string, cursor: Cursor, hi: number): Int32Array {
  const out = new Int32Array(text.length).fill(-1);
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    const pos = cursor.pos;
    const entity = pos < hi ? entityAt(source, pos, hi) : null;
    if (entity && text.startsWith(entity.decoded, i)) {
      for (let k = 0; k < entity.decoded.length; k++) out[i + k] = pos;
      i += entity.decoded.length;
      cursor.pos = pos + entity.length;
      continue;
    }
    if (pos < hi && source[pos] === ch) {
      out[i++] = pos;
      cursor.pos = pos + 1;
      continue;
    }
    if (WS_CHAR.test(ch)) {
      // Rendered whitespace may skip markup (`> `, indentation) but never real words:
      // a newline after a <br> must not jump to the next line break in the paragraph.
      for (let p = pos; p < hi; p++) {
        const c = source[p]!;
        if (c === ch) {
          out[i] = p;
          cursor.pos = p + 1;
          break;
        }
        if (WORD_CHAR.test(c)) break;
      }
      i++;
      continue;
    }
    const found = source.indexOf(ch, pos);
    if (found !== -1 && found < hi) {
      out[i] = found;
      cursor.pos = found + 1;
    }
    i++;
  }
  return out;
}

const LIST_MARKER_RE = /[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]+\[[ xX]\])?/y;
const FENCE_RE = /[ \t]*(?:`{3,}|~{3,}|-{3,})[^\n]*\n?/y;

/**
 * Where text inside an element starts in the source: skips opening syntax that contains
 * word characters (raw HTML tags, fence info strings, list markers) so text can't
 * accidentally align to it.
 */
function contentStart(el: Element, source: string, range: SourceRange): number {
  const { start, end } = range;
  const tag = el.tagName.toLowerCase();
  if (source[start] === '<' && source.slice(start + 1, start + 1 + tag.length).toLowerCase() === tag) {
    let quote: string | null = null;
    for (let p = start + 1 + tag.length; p < end; p++) {
      const c = source[p];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '>') return p + 1;
    }
    return start;
  }
  if (tag === 'li') {
    LIST_MARKER_RE.lastIndex = start;
    const m = LIST_MARKER_RE.exec(source);
    return m ? Math.min(start + m[0].length, end) : start;
  }
  if (tag === 'pre' || tag === 'code') {
    FENCE_RE.lastIndex = start;
    const m = FENCE_RE.exec(source);
    return m ? Math.min(start + m[0].length, end) : start;
  }
  return start;
}

function readRange(el: Element, lo: number, hi: number): SourceRange | null {
  const s = el.getAttribute(SRC_START_ATTR);
  const e = el.getAttribute(SRC_END_ATTR);
  if (s === null || e === null) return null;
  let start = Number(s);
  let end = Number(e);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  start = Math.max(start, lo);
  end = Math.min(end, hi);
  return start <= end ? { start, end } : null;
}

/** Builds (or rebuilds) the char map for every text node under `root`. Never throws. */
export function buildSourceMap(root: Element, source: string): void {
  const rootRange = readRange(root, 0, source.length) ?? { start: 0, end: source.length };
  try {
    walk(root, rootRange.start, rootRange.end, { pos: rootRange.start }, source);
  } catch (err) {
    console.error('margin: buildSourceMap failed', err);
  }
}

function walk(node: Node, lo: number, hi: number, cursor: Cursor, source: string): void {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 3) {
      const text = child as Text;
      charMaps.set(text, alignText(text.data, source, cursor, hi));
      sourceOf.set(text, source);
    } else if (child.nodeType === 1) {
      const el = child as Element;
      const range = readRange(el, lo, hi);
      if (range) {
        walk(el, range.start, range.end, { pos: contentStart(el, source, range) }, source);
        cursor.pos = Math.max(cursor.pos, range.end);
      } else {
        walk(el, lo, hi, cursor, source);
      }
    }
  }
}

function mappedTextNodes(root: Node): Text[] {
  const doc = root.ownerDocument ?? document;
  const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
  const out: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (charMaps.has(n as Text)) out.push(n as Text);
  }
  return out;
}

const WS = /\s/;
const ESCAPABLE = /[!-/:-@[-`{-~]/;

function isEscaped(source: string, offset: number): boolean {
  return offset > 0 && source[offset - 1] === '\\' && ESCAPABLE.test(source[offset]!) && source[offset - 2] !== '\\';
}

const FOLLOWING = 4;

/** Text nodes inside `root` from the range's start boundary onwards, in document order. */
function* textNodesFrom(root: Node, range: Range): Generator<Text> {
  const doc = root.ownerDocument ?? document;
  const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
  const sc = range.startContainer;
  if (root.contains(sc)) {
    const child = sc.nodeType === 3 ? sc : sc.childNodes[range.startOffset];
    if (child) {
      walker.currentNode = child;
      if (child.nodeType === 3) yield child as Text;
    } else {
      let last: Node = sc;
      while (last.lastChild) last = last.lastChild;
      walker.currentNode = last;
    }
  }
  for (let n = walker.nextNode(); n; n = walker.nextNode()) yield n as Text;
}

function isAfterEnd(node: Node, range: Range): boolean {
  const ec = range.endContainer;
  if (ec.nodeType === 3) return node !== ec && !!(ec.compareDocumentPosition(node) & FOLLOWING);
  const stop = ec.childNodes[range.endOffset];
  if (stop) return stop === node || stop.contains(node) || !!(stop.compareDocumentPosition(node) & FOLLOWING);
  return !ec.contains(node) && !!(ec.compareDocumentPosition(node) & FOLLOWING);
}

interface TextPoint {
  node: Text;
  offset: number;
}

const INLINE_TAGS = new Set([
  'A', 'ABBR', 'B', 'CODE', 'DEL', 'EM', 'I', 'INS', 'KBD', 'MARK', 'S', 'SPAN', 'STRONG', 'SUB', 'SUP', 'U',
]);

function srcAttr(el: Element, attr: string): number | null {
  const v = el.getAttribute(attr);
  if (v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function onlyWhitespaceBetween(el: Element, point: TextPoint, side: 'before' | 'after'): boolean {
  const doc = el.ownerDocument ?? document;
  const walker = doc.createTreeWalker(el, 4 /* SHOW_TEXT */);
  let seen = false;
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    if (n === point.node) {
      seen = true;
      const rest = side === 'before' ? n.data.slice(0, point.offset) : n.data.slice(point.offset);
      if (/\S/.test(rest)) return false;
      continue;
    }
    if ((side === 'before') === !seen && /\S/.test(n.data)) return false;
  }
  return true;
}

/**
 * A selection that covers an inline element's whole text and continues past it would
 * otherwise cut the element's markup in half (`Bold** cell`). Extend such edges to the
 * element's full source range so stored quotes stay balanced.
 */
function extendToInlineEdges(range: SourceRange, first: TextPoint, last: TextPoint, root: Node | null): SourceRange {
  let { start, end } = range;
  const inlineAncestors = (node: Node) => {
    const out: Element[] = [];
    for (let el = node.parentElement; el && el !== root && INLINE_TAGS.has(el.tagName); el = el.parentElement) {
      if (el.tagName === 'CODE' && el.parentElement?.tagName === 'PRE') break;
      out.push(el);
    }
    return out;
  };
  for (const el of inlineAncestors(first.node)) {
    if (el.contains(last.node) || !onlyWhitespaceBetween(el, first, 'before')) break;
    const s = srcAttr(el, SRC_START_ATTR);
    if (s !== null) start = Math.min(start, s);
  }
  for (const el of inlineAncestors(last.node)) {
    if (el.contains(first.node) || !onlyWhitespaceBetween(el, last, 'after')) break;
    const e = srcAttr(el, SRC_END_ATTR);
    if (e !== null) end = Math.max(end, e);
  }
  return { start, end };
}

/**
 * Maps a DOM selection range to a source range. Returns null when nothing mappable
 * (non-whitespace, inside `root`) is selected. Leading/trailing whitespace is trimmed.
 */
export function selectionToSource(range: Range, root?: Node): SourceRange | null {
  try {
    const scope = root ?? range.commonAncestorContainer;
    const segments: { node: Text; from: number; to: number }[] = [];
    for (const node of textNodesFrom(scope, range)) {
      if (isAfterEnd(node, range)) break;
      if (!charMaps.has(node)) continue;
      const from = node === range.startContainer ? range.startOffset : 0;
      const to = node === range.endContainer ? range.endOffset : node.length;
      if (to > from) segments.push({ node, from, to });
    }
    const chars: number[] = [];
    let lastNonWs = -1;
    let firstPoint: TextPoint | null = null;
    let lastPoint: TextPoint | null = null;
    for (const seg of segments) {
      const map = charMaps.get(seg.node)!;
      for (let i = seg.from; i < seg.to; i++) {
        const isWs = WS.test(seg.node.data[i]!);
        if (isWs && lastNonWs === -1) continue;
        chars.push(map[i]!);
        if (!isWs) {
          lastNonWs = chars.length - 1;
          firstPoint ??= { node: seg.node, offset: i };
          lastPoint = { node: seg.node, offset: i + 1 };
        }
      }
    }
    if (lastNonWs === -1 || !firstPoint || !lastPoint) return null;
    chars.length = lastNonWs + 1;
    const first = chars.find((o) => o >= 0);
    if (first === undefined) return null;
    let last = -1;
    for (const o of chars) if (o >= first && o > last) last = o;
    const source = sourceOf.get(segments[0]!.node) ?? '';
    const start = isEscaped(source, first) ? first - 1 : first;
    const end = last + (entityAt(source, last, source.length)?.length ?? 1);
    return extendToInlineEdges({ start, end }, firstPoint, lastPoint, root ?? null);
  } catch (err) {
    console.error('margin: selectionToSource failed', err);
    return null;
  }
}

export interface HighlightRange {
  id: string;
  start: number;
  end: number;
  className?: string;
}

export const MARK_CLASS = 'm-hl';

const SKIP_WS_PARENTS = new Set([
  'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'UL', 'OL', 'DL', 'BLOCKQUOTE', 'SECTION', 'DIV',
  'DETAILS', 'PRE',
]);

/** Offset per char; unmatched chars between two matched chars borrow the previous one. */
function effectiveOffsets(map: Int32Array): { eff: Int32Array; next: Int32Array } {
  const eff = new Int32Array(map.length).fill(-1);
  const next = new Int32Array(map.length).fill(-1);
  let n = -1;
  for (let i = map.length - 1; i >= 0; i--) {
    if (map[i]! >= 0) n = map[i]!;
    next[i] = n;
  }
  let prev = -1;
  for (let i = 0; i < map.length; i++) {
    if (map[i]! >= 0) prev = map[i]!;
    eff[i] = map[i]! >= 0 ? map[i]! : next[i]! >= 0 ? prev : -1;
  }
  return { eff, next };
}

/**
 * Wraps the text whose source offsets fall inside each range in <mark class="m-hl ...">.
 * Overlapping ranges produce nested marks (earlier-starting / longer range outermost).
 */
export function highlightRanges(root: Element, ranges: HighlightRange[]): void {
  const valid = ranges
    .filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start)
    .sort((a, b) => a.start - b.start || b.end - a.end);
  if (valid.length === 0) return;
  const doc = root.ownerDocument ?? document;
  try {
    for (const node of mappedTextNodes(root)) {
      const parent = node.parentNode;
      if (!parent) continue;
      if (!/\S/.test(node.data) && (parent === root || SKIP_WS_PARENTS.has((parent as Element).tagName))) continue;
      const map = charMaps.get(node)!;
      const { eff, next } = effectiveOffsets(map);
      const members: number[][] = [];
      let any = false;
      for (let i = 0; i < eff.length; i++) {
        const o = eff[i]!;
        const m: number[] = [];
        const n = map[i]! >= 0 ? o : next[i]!;
        if (o >= 0) {
          for (let r = 0; r < valid.length; r++) {
            const { start, end } = valid[r]!;
            if (o >= start && o < end && n >= start && n < end) m.push(r);
          }
        }
        if (m.length) any = true;
        members.push(m);
      }
      if (!any) continue;
      const frag = doc.createDocumentFragment();
      let i = 0;
      while (i < members.length) {
        let j = i + 1;
        const key = members[i]!.join(',');
        while (j < members.length && members[j]!.join(',') === key) j++;
        const piece = doc.createTextNode(node.data.slice(i, j));
        charMaps.set(piece, map.slice(i, j));
        const src = sourceOf.get(node);
        if (src !== undefined) sourceOf.set(piece, src);
        let outer: Node = piece;
        for (const r of [...members[i]!].reverse()) {
          const spec = valid[r]!;
          const mark = doc.createElement('mark');
          mark.className = spec.className ? `${MARK_CLASS} ${spec.className}` : MARK_CLASS;
          mark.setAttribute('data-thread', spec.id);
          mark.appendChild(outer);
          outer = mark;
        }
        frag.appendChild(outer);
        i = j;
      }
      parent.replaceChild(frag, node);
    }
  } catch (err) {
    console.error('margin: highlightRanges failed', err);
  }
}

/** Removes all highlight marks and re-merges the text nodes they split. */
export function clearHighlights(root: Element): void {
  const marks = Array.from(root.querySelectorAll(`mark.${MARK_CLASS}`));
  const parents = new Set<Node>();
  for (const mark of marks.reverse()) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parents.add(parent);
  }
  for (const parent of parents) {
    if (!parent.isConnected && !root.contains(parent)) continue;
    let child = parent.firstChild;
    while (child) {
      const next = child.nextSibling;
      if (child.nodeType === 3 && next && next.nodeType === 3) {
        const a = child as Text;
        const b = next as Text;
        const ma = charMaps.get(a);
        const mb = charMaps.get(b);
        if (ma && mb) {
          const merged = new Int32Array(ma.length + mb.length);
          merged.set(ma);
          merged.set(mb, ma.length);
          a.data += b.data;
          charMaps.set(a, merged);
          parent.removeChild(b);
          continue;
        }
      }
      child = next;
    }
  }
}

/** Top (px, relative to `root`'s top edge) of each highlight id's first mark. */
export function markTops(root: Element): Map<string, number> {
  const base = root.getBoundingClientRect().top;
  const tops = new Map<string, number>();
  for (const mark of Array.from(root.querySelectorAll<HTMLElement>(`mark.${MARK_CLASS}[data-thread]`))) {
    const id = mark.dataset.thread!;
    if (tops.has(id)) continue;
    tops.set(id, visibleRect(mark, root).top - base);
  }
  return tops;
}

/** Client rect of `el`, or of its nearest rendered ancestor when it's hidden (e.g. in a closed <details>). */
export function visibleRect(el: Element, root: Element): DOMRect {
  for (let node: Element | null = el; node && node !== root; node = node.parentElement) {
    const rect = node.getClientRects()[0];
    if (rect) return rect;
  }
  return root.getBoundingClientRect();
}

export const ANCHOR_CLASS = 'm-anchor';

const CONTAINER_TAGS = new Set(['BLOCKQUOTE', 'UL', 'OL', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'DETAILS', 'SECTION', 'DIV']);
const PLACE_BEFORE_TAGS = new Set(['HR', 'IMG', 'BR', 'INPUT', 'UL', 'OL', 'TABLE', 'DETAILS']);

/**
 * The element a source offset that renders no text belongs to: the innermost
 * non-container element containing it (a code fence line -> its <pre>, `---` -> <hr>),
 * else the first element after it (blank lines, link reference definitions).
 */
function anchorTarget(root: Element, offset: number): Element | null {
  let containing: Element | null = null;
  let following: Element | null = null;
  for (const el of Array.from(root.querySelectorAll(`[${SRC_START_ATTR}]`))) {
    const s = srcAttr(el, SRC_START_ATTR);
    const e = srcAttr(el, SRC_END_ATTR);
    if (s === null || e === null) continue;
    if (s <= offset && offset < e) containing = el;
    else if (s >= offset) {
      following = el;
      break;
    }
  }
  if (containing && !CONTAINER_TAGS.has(containing.tagName)) return containing;
  return following ?? containing ?? root.lastElementChild;
}

/**
 * Ranges whose source renders no text get no <mark>. Give each an empty anchor mark
 * (styled as a margin marker) at the nearest rendered element so every thread stays
 * visible, measurable and reachable.
 */
export function anchorUnmarked(root: Element, ranges: HighlightRange[]): void {
  const marked = new Set(
    Array.from(root.querySelectorAll<HTMLElement>(`mark.${MARK_CLASS}[data-thread]`), (m) => m.dataset.thread),
  );
  const doc = root.ownerDocument ?? document;
  for (const r of ranges) {
    if (marked.has(r.id) || !Number.isFinite(r.start)) continue;
    let target = anchorTarget(root, r.start);
    if (!target) continue;
    const table = target.closest('table');
    if (table && root.contains(table)) target = table;
    const mark = doc.createElement('mark');
    mark.className = [MARK_CLASS, ANCHOR_CLASS, r.className].filter(Boolean).join(' ');
    mark.setAttribute('data-thread', r.id);
    if (PLACE_BEFORE_TAGS.has(target.tagName) && target.parentNode) target.parentNode.insertBefore(mark, target);
    else target.insertBefore(mark, target.firstChild);
    marked.add(r.id);
  }
}

export function firstMark(root: Element, id: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`mark.${MARK_CLASS}[data-thread="${id.replace(/["\\]/g, '\\$&')}"]`);
}

/** Source offset of a single DOM point (used for tests / debugging). */
export function pointToSource(node: Text, offset: number): number | null {
  const map = charMaps.get(node);
  if (!map) return null;
  const v = map[Math.min(offset, map.length - 1)];
  return v === undefined || v < 0 ? null : v;
}
