import type { ResolvedThread } from '../../../../src/shared/types';

export function relativeTime(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const s = Math.round((now - t) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d ago`;
  const date = new Date(t);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric' });
}

export function absoluteTime(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? '' : new Date(t).toLocaleString();
}

export function plural(n: number, word: string, pluralWord = `${word}s`): string {
  return `${n} ${n === 1 ? word : pluralWord}`;
}

/** First non-empty line of a markdown body, with leading markdown markers stripped (for one-line summaries). */
export function firstLine(body: string): string {
  const line = body.split('\n').find((l) => l.trim() && !/^\s*```/.test(l)) ?? '';
  return line
    .trim()
    .replace(/^(#{1,6}\s+|>\s*|[-*+]\s+(\[[ x]\]\s+)?|\d+\.\s+)/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, '$2')
    .trim();
}

export function lineLabel(start: number, end: number): string {
  return start === end ? `L${start}` : `L${start}-${end}`;
}

/** "L12-14", "~L12" (outdated with a near line) or "outdated". */
export function threadLineLabel(thread: ResolvedThread): string {
  const r = thread.resolution;
  if (r.state === 'orphaned' || r.startLine == null || r.endLine == null) {
    return r.nearLine != null ? `~L${r.nearLine}` : 'outdated';
  }
  return lineLabel(r.startLine, r.endLine);
}

/**
 * Where a thread is, next to its badges (the side and outdated state are badges): its lines, nothing for a text
 * selection in the rendered view (its highlight shows where it is) or for an outdated thread with no line left.
 */
export function threadLocationLabel(thread: ResolvedThread, opts: { rendered: boolean }): string {
  if (opts.rendered && thread.granularity === 'chars') return '';
  const label = threadLineLabel(thread);
  return label === 'outdated' ? '' : label;
}
