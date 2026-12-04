// Rendered markdown view: which files render, which threads highlight where, and where links inside a document go.
import type { ResolvedThread } from '../../../src/shared/types';
import { resolveRelativePath } from './render/markdown';
import type { HighlightRange, SourceRange } from './render/sourcemap';
import type { TextOffsets } from './textoffsets';
import type { VimCommand } from './vim/keymap';

const MARKDOWN_EXT = /\.(md|markdown|mdx)$/i;
const EXTERNAL_URL = /^[a-z][a-z0-9+.-]*:|^\/\//i;

/** A URL with a scheme (`https:`, `mailto:`) or protocol-relative: the browser follows it. */
export function isExternalHref(href: string): boolean {
  return EXTERNAL_URL.test(href);
}

export function isMarkdownPath(path: string): boolean {
  return MARKDOWN_EXT.test(path);
}

/**
 * Highlights, in the rendered model text, for the threads on `path` that resolve to a place in the current (head)
 * content, in either granularity. None when the model could not be matched to the disk text the offsets are in.
 * Classes follow margin's: `m-<state>`, plus `m-resolved`. The active thread is marked in the DOM.
 */
export function highlightsFor(threads: readonly ResolvedThread[], path: string, offsets: TextOffsets | null): HighlightRange[] {
  if (!offsets) return [];
  const out: HighlightRange[] = [];
  for (const t of threads) {
    const { start, end, state } = t.resolution;
    if (t.path !== path || t.side !== 'new' || state === 'orphaned' || start == null || end == null) continue;
    out.push({
      id: t.id,
      start: offsets.toModel(start),
      end: offsets.toModel(end),
      className: t.status === 'resolved' ? `m-${state} m-resolved` : `m-${state}`,
    });
  }
  return out;
}

/**
 * The disk text range a selection in the rendered view may be commented on: null when it maps to nothing (only
 * generated text, such as a list bullet or a rendered checkbox), to whitespace only, or when the rendered model
 * text could not be matched to the disk text.
 */
export function commentableSelection(range: SourceRange | null, source: string, offsets: TextOffsets | null): { start: number; end: number } | null {
  if (!range || !offsets || source.slice(range.start, range.end).trim() === '') return null;
  return { start: offsets.toDisk(range.start), end: offsets.toDisk(range.end) };
}

/** UTF-16 offset where 1-based `line` starts; lines past the end map to the end of the text. */
export function lineToOffset(source: string, line: number): number {
  let offset = 0;
  for (let i = 1; i < line; i++) {
    const nl = source.indexOf('\n', offset);
    if (nl < 0) return source.length;
    offset = nl + 1;
  }
  return offset;
}

export type LinkTarget = { kind: 'review-file'; path: string } | { kind: 'review-dir'; path: string } | { kind: 'external' };

/**
 * Where a link written in the document at `docRelPath` points: a file or (ending in `/`) a folder under the review
 * root (`/x` is root-relative), an external URL, or null (a fragment only, the root itself, or a path escaping the root).
 */
export function linkTarget(headRoot: string, docRelPath: string, href: string): LinkTarget | null {
  if (isExternalHref(href)) return { kind: 'external' };
  const pathPart = href.replace(/[?#][\s\S]*$/, '');
  if (!pathPart) return null;
  const root = headRoot.replace(/\/+$/, '');
  const slash = docRelPath.lastIndexOf('/');
  const docDir = slash >= 0 ? `${root}/${docRelPath.slice(0, slash)}` : root;
  let abs: string;
  try {
    abs = pathPart.startsWith('/') ? resolveRelativePath(root, `.${pathPart}`) : resolveRelativePath(docDir, pathPart);
  } catch {
    return null; // malformed escape (`%zz`)
  }
  const rel = abs.startsWith(`${root}/`) ? abs.slice(root.length + 1).replace(/\/+$/, '') : '';
  // URL resolution leaves encoded `/` and `\` alone and decodes them only afterwards: `x%2F..` would escape the root.
  const unsafe = rel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..' || seg.includes('\0') || seg.includes('\\'));
  if (!rel || unsafe) return null;
  return pathPart.endsWith('/') ? { kind: 'review-dir', path: rel } : { kind: 'review-file', path: rel };
}

/** Keys that move the rendered view (vim NORMAL keys, which move the cursor in Monaco). */
export type RenderedScroll = Extract<
  VimCommand,
  'down' | 'up' | 'scrollLineDown' | 'scrollLineUp' | 'halfPageDown' | 'halfPageUp' | 'pageDown' | 'pageUp' | 'firstLine' | 'lastLine'
>;

const RENDERED_SCROLLS: ReadonlySet<string> = new Set<RenderedScroll>([
  'down', 'up', 'scrollLineDown', 'scrollLineUp', 'halfPageDown', 'halfPageUp', 'pageDown', 'pageUp', 'firstLine', 'lastLine',
]);

export function isRenderedScroll(command: VimCommand): command is RenderedScroll {
  return RENDERED_SCROLLS.has(command);
}

/** What the editor controller drives in a mounted rendered view (RenderedDoc.svelte). */
export interface RenderedDocHandle {
  /** Scroll the element rendering 1-based source `line` to the top. */
  revealLine(line: number): void;
  /** Scroll to a thread on this file and activate its card; false if it is not on this file. */
  revealThread(threadId: string): boolean;
  /** Source line of the element at the top of the viewport. */
  topLine(): number;
  scrollTop(): number;
  setScrollTop(top: number): void;
  scroll(command: RenderedScroll, count: number | null): void;
  /** `]t` / `[t`: the next / previous thread in document order. */
  stepThread(direction: 1 | -1, count: number): void;
  /** Add comment: opens a composer for the selected text, or says to select some. */
  commentOnSelection(): void;
  focus(): void;
}
