// Unsent comment text, persisted in localStorage so a reload, closing a file or a re-render never loses it.
// One key per draft: new-thread composers (by review + path/side/lines or char range), replies (by thread) and edits
// (by comment).

import type { Side } from '../../../../src/shared/types';

const PREFIX = 'gutter:draft:v1:';
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface LineDraftRef {
  path: string;
  side: Side;
  startLine: number;
  endLine: number;
}

export interface CharRangeDraftRef {
  path: string;
  side: Side;
  /** Char offsets [start, end) into the file content. */
  range: { start: number; end: number };
}

export type NewThreadDraftRef = LineDraftRef | CharRangeDraftRef;

export interface StoredDraft {
  body: string;
  savedAt: number;
  /** New-thread drafts: hash of the content the lines referred to. */
  contentHash?: string | null;
}

export interface NewThreadDraft extends LineDraftRef, StoredDraft {}
export interface CharRangeDraft extends CharRangeDraftRef, StoredDraft {}

const spanKey = (ref: NewThreadDraftRef) => ('range' in ref ? `c:${ref.range.start}-${ref.range.end}` : `${ref.startLine}-${ref.endLine}`);

export const draftKeys = {
  // path goes last: it may contain ':'
  newThread: (reviewId: string, ref: NewThreadDraftRef) => `${PREFIX}${reviewId}:new:${ref.side}:${spanKey(ref)}:${ref.path}`,
  reply: (reviewId: string, threadId: string) => `${PREFIX}${reviewId}:reply:${threadId}`,
  edit: (reviewId: string, commentId: string) => `${PREFIX}${reviewId}:edit:${commentId}`,
};

const NEW_RE = /^new:(old|new):(c:)?(\d+)-(\d+):(.+)$/;

export function parseNewThreadKey(key: string, reviewId: string): NewThreadDraftRef | null {
  const head = `${PREFIX}${reviewId}:`;
  if (!key.startsWith(head)) return null;
  const m = NEW_RE.exec(key.slice(head.length));
  if (!m) return null;
  const side = m[1] as Side;
  const [a, b, path] = [Number(m[3]), Number(m[4]), m[5]!];
  return m[2] ? { side, range: { start: a, end: b }, path } : { side, startLine: a, endLine: b, path };
}

export class DraftStore {
  constructor(private readonly storage: () => Storage | null = () => (typeof localStorage === 'undefined' ? null : localStorage)) {}

  get(key: string): StoredDraft | null {
    try {
      const raw = this.storage()?.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as StoredDraft;
      return typeof parsed?.body === 'string' ? parsed : null;
    } catch {
      return null;
    }
  }

  body(key: string): string {
    return this.get(key)?.body ?? '';
  }

  /** Saves the draft; whitespace-only text removes it. */
  set(key: string, body: string, extra: Omit<StoredDraft, 'body' | 'savedAt'> = {}): void {
    try {
      const s = this.storage();
      if (!s) return;
      if (!body.trim()) s.removeItem(key);
      else s.setItem(key, JSON.stringify({ ...extra, body, savedAt: Date.now() } satisfies StoredDraft));
    } catch {
      // storage unavailable or full: the draft only lives in memory
    }
  }

  remove(key: string): void {
    try {
      this.storage()?.removeItem(key);
    } catch {
      // ignore
    }
  }

  /** Line drafts of one file side, by start line. */
  listNewThreads(reviewId: string, path: string, side: Side): NewThreadDraft[] {
    const out: NewThreadDraft[] = [];
    for (const [ref, d] of this.newThreadDrafts(reviewId, path, side)) if (!('range' in ref)) out.push({ ...ref, ...d });
    return out.sort((a, b) => a.startLine - b.startLine);
  }

  /** Char-range drafts of one file side, by start offset. */
  listCharRangeDrafts(reviewId: string, path: string, side: Side): CharRangeDraft[] {
    const out: CharRangeDraft[] = [];
    for (const [ref, d] of this.newThreadDrafts(reviewId, path, side)) if ('range' in ref) out.push({ ...ref, ...d });
    return out.sort((a, b) => a.range.start - b.range.start);
  }

  private newThreadDrafts(reviewId: string, path: string, side: Side): [NewThreadDraftRef, StoredDraft][] {
    const out: [NewThreadDraftRef, StoredDraft][] = [];
    for (const key of this.keys()) {
      const ref = parseNewThreadKey(key, reviewId);
      if (!ref || ref.path !== path || ref.side !== side) continue;
      const d = this.get(key);
      if (d?.body.trim()) out.push([ref, d]);
    }
    return out;
  }

  prune(now = Date.now()): void {
    for (const key of this.keys()) {
      const d = this.get(key);
      if (!d || now - d.savedAt > MAX_AGE_MS) this.remove(key);
    }
  }

  private keys(): string[] {
    try {
      const s = this.storage();
      if (!s) return [];
      const keys: string[] = [];
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i);
        if (k?.startsWith(PREFIX)) keys.push(k);
      }
      return keys;
    } catch {
      return [];
    }
  }
}

export const drafts = new DraftStore();
