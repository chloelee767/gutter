import type { Comment, ResolvedThread } from '../shared/types.js';

export function relativeTime(iso: string, now = Date.now()): string {
  const seconds = Math.round((now - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return iso.slice(0, 10);
}

export function lineSpan(start: number | null, end: number | null): string {
  if (start === null) return '?';
  return end === null || end === start ? String(start) : `${start}-${end}`;
}

/** "path:12-14" for anchored threads, "path (outdated, near 12)" for orphaned ones. */
export function threadLocation(thread: ResolvedThread): string {
  const r = thread.resolution;
  if (r.state === 'orphaned') return `${thread.path} (outdated${r.nearLine ? `, was near line ${r.nearLine}` : ''})`;
  return `${thread.path}:${lineSpan(r.startLine, r.endLine)}`;
}

export function threadHeader(thread: ResolvedThread): string {
  return [thread.id, thread.status, thread.resolution.state, `${threadLocation(thread)} (${thread.side} side)`].join(' · ');
}

export function commentHeader(comment: Comment, now = Date.now()): string {
  return `${comment.author} · ${relativeTime(comment.createdAt, now)}${comment.updatedAt ? ' (edited)' : ''} · ${comment.id}`;
}

export function indent(text: string, prefix: string): string[] {
  return text.split('\n').map((line) => (prefix + line).trimEnd());
}
