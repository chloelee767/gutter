// `gutter comments`: review threads with their code, laid out for an agent addressing feedback.

import type { ReviewContext } from '../core/contracts.js';
import type { Comment, ResolvedThread, ReviewRecord, RevInfo, Side, Target, ThreadStatus, AnchorState } from '../shared/types.js';
import { commentHeader, indent, lineSpan } from './format.js';

const CONTEXT_LINES = 3;
const MAX_ANCHOR_LINES = 40;

export interface CodeLine {
  line: number;
  text: string;
  commented: boolean;
}

export interface AgentThread {
  id: string;
  status: ThreadStatus;
  state: AnchorState;
  path: string;
  side: Side;
  startLine: number | null;
  endLine: number | null;
  nearLine: number | null;
  inDiff: boolean;
  /** Current code around the commented lines (null when outdated or the file is gone). */
  code: CodeLine[] | null;
  /** The commented lines as they were when the comment was made. */
  originalText: string;
  /** Char-precise threads (made in the rendered view): the exact text commented on; null for line threads. */
  quote: string | null;
  comments: Comment[];
  resolvedBy?: string;
  resolvedAt?: string;
}

export interface AgentReview {
  review: {
    id: string;
    title: string;
    target: Target;
    repoRoot: string;
    headRoot: string;
    editable: boolean;
    base: RevInfo | null;
    head: RevInfo;
  };
  /** Files reviews: the root-relative file or folder the threads are limited to; null = all. */
  filter: string | null;
  counts: { open: number; resolved: number };
  threads: AgentThread[];
}

function splitLines(content: string): string[] {
  const lines = content.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map((l) => l.replace(/\r$/, ''));
}

function codeAround(content: string, start: number, end: number): CodeLine[] {
  const lines = splitLines(content);
  const from = Math.max(1, start - CONTEXT_LINES);
  const to = Math.min(lines.length, end + CONTEXT_LINES);
  const out: CodeLine[] = [];
  for (let n = from; n <= to; n++) out.push({ line: n, text: lines[n - 1] ?? '', commented: n >= start && n <= end });
  return out;
}

export async function buildAgentReview(
  record: ReviewRecord,
  ctx: ReviewContext,
  threads: ResolvedThread[],
  info: { base: RevInfo | null; head: RevInfo },
  includeResolved: boolean,
  filter: string | null = null,
): Promise<AgentReview> {
  const shown = threads.filter((t) => includeResolved || t.status === 'open');
  const agentThreads: AgentThread[] = [];
  for (const t of shown) {
    const r = t.resolution;
    let code: CodeLine[] | null = null;
    if (r.state !== 'orphaned' && r.startLine !== null && r.endLine !== null) {
      const content = await ctx.getContent(t.path, t.side);
      if (content !== null) code = codeAround(content, r.startLine, r.endLine);
    }
    agentThreads.push({
      id: t.id,
      status: t.status,
      state: r.state,
      path: t.path,
      side: t.side,
      startLine: r.startLine,
      endLine: r.endLine,
      nearLine: r.nearLine,
      inDiff: r.inDiff,
      code,
      originalText: r.originalText,
      quote: t.granularity === 'chars' ? r.originalText : null,
      comments: t.comments,
      ...(t.resolvedBy ? { resolvedBy: t.resolvedBy } : {}),
      ...(t.resolvedAt ? { resolvedAt: t.resolvedAt } : {}),
    });
  }
  return {
    review: {
      id: record.id,
      title: record.title,
      target: record.target,
      repoRoot: ctx.repoRoot,
      headRoot: ctx.headRoot,
      editable: ctx.editable,
      base: info.base,
      head: info.head,
    },
    filter,
    counts: {
      open: threads.filter((t) => t.status === 'open').length,
      resolved: threads.filter((t) => t.status === 'resolved').length,
    },
    threads: agentThreads,
  };
}

function rev(info: RevInfo | null): string {
  if (!info) return 'none';
  return info.shortOid ? `${info.label} (${info.shortOid})` : info.label;
}

function renderCode(lines: CodeLine[]): string[] {
  const width = String(lines.at(-1)?.line ?? 1).length;
  const commented = lines.filter((l) => l.commented);
  const elided = commented.length > MAX_ANCHOR_LINES;
  const out: string[] = [];
  let skipped = 0;
  for (const l of lines) {
    const index = commented.indexOf(l);
    if (elided && index >= MAX_ANCHOR_LINES / 2 && index < commented.length - MAX_ANCHOR_LINES / 2) {
      skipped++;
      continue;
    }
    if (skipped > 0) {
      out.push(`    ${' '.repeat(width)} ┊ ... ${skipped} more commented lines ...`);
      skipped = 0;
    }
    out.push(`  ${l.commented ? '>' : ' '} ${String(l.line).padStart(width)} │ ${l.text}`.trimEnd());
  }
  return out;
}

function renderOriginal(text: string): string[] {
  const lines = splitLines(text);
  const shown = lines.slice(0, MAX_ANCHOR_LINES);
  const out = shown.map((l) => `    - ${l}`.trimEnd());
  if (lines.length > shown.length) out.push(`    ... ${lines.length - shown.length} more lines`);
  return out;
}

function sideNote(t: AgentThread, review: AgentReview['review']): string {
  if (t.side === 'new') return review.editable ? 'new side: the file in your working tree' : `new side: ${rev(review.head)}`;
  return `OLD side: the base version (${rev(review.base)}); this comments on removed or replaced code`;
}

export function renderAgentReview(view: AgentReview, includeResolved: boolean, now = Date.now()): string[] {
  const { review, counts } = view;
  const out: string[] = [];
  const files = review.target.kind === 'files';
  if (files) {
    out.push(`Review ${review.id}: ${review.repoRoot} -- files review`);
    if (view.filter !== null) out.push(`  showing threads under: ${view.filter}`);
  } else {
    out.push(`Review ${review.id}: ${review.title}`);
    out.push(`  base: ${rev(review.base)}   head: ${rev(review.head)}`);
    out.push(`  repo: ${review.repoRoot}`);
    if (review.headRoot !== review.repoRoot) out.push(`  head files (read-only checkout): ${review.headRoot}`);
  }
  const hidden = includeResolved ? '' : counts.resolved > 0 ? ` (${counts.resolved} resolved not shown; --all includes them)` : '';
  out.push(`  ${counts.open} open, ${counts.resolved} resolved${hidden}`);

  if (view.threads.length === 0) {
    out.push('', includeResolved ? 'No comment threads.' : 'No open comment threads.');
    return out;
  }

  for (const t of view.threads) {
    out.push('');
    const where = t.state === 'orphaned' ? `${t.path} (outdated)` : `${t.path}:${lineSpan(t.startLine, t.endLine)}`;
    out.push(`━━ ${t.id} · ${t.status} · ${where}`);
    if (t.quote !== null) out.push(`   on: ${JSON.stringify(t.quote)}`);
    if (!files) out.push(`   ${sideNote(t, review)}${t.inDiff ? '' : '; file is no longer part of the diff'}`);
    if (t.state === 'orphaned') {
      out.push(`   OUTDATED: the commented code no longer exists${t.nearLine ? ` (it was near line ${t.nearLine})` : ''}. It was:`);
      out.push(...renderOriginal(t.originalText));
    } else {
      if (t.state === 'changed') {
        out.push('   The commented code changed since the comment was made. It was:');
        out.push(...renderOriginal(t.originalText));
        out.push('   Now (">" marks the commented lines):');
      }
      if (t.code) out.push(...renderCode(t.code));
      else out.push('   (file content unavailable: binary, too large, or missing)');
    }
    for (const c of t.comments) {
      out.push(`   ${commentHeader(c, now)}`);
      out.push(...indent(c.body, '     '));
    }
    if (t.status === 'resolved' && t.resolvedBy) out.push(`   (resolved by ${t.resolvedBy})`);
  }

  out.push('');
  out.push('To address a thread: change the code, then `gutter reply <thread-id> -m "..."` to explain,');
  out.push('or `gutter resolve <thread-id> -m "..."` when fully addressed. See `gutter guide`.');
  return out;
}
