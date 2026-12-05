import type { FileStatus, Target } from '../../../src/shared/types';

export function targetLabel(target: Target): string {
  switch (target.kind) {
    case 'local':
      return target.mergeBase ? `${target.base}...working tree` : `working tree vs ${target.base}`;
    case 'range':
      return `${target.base}${target.mergeBase ? '...' : '..'}${target.head}`;
    case 'pr':
      return `${target.owner}/${target.repo}#${target.number}`;
    case 'files':
      return 'files';
  }
}

/** What is compared, base first, as in the review header: "HEAD → working tree". */
export function formatRevs(review: { target: Target; base?: { label: string } | null; head?: { label: string } }): {
  base: string | null;
  head: string;
} {
  const t = review.target;
  if (t.kind === 'files') return { base: null, head: 'files' };
  // `main...topic` and `main..topic` are different reviews: the three-dot one diffs from the merge base.
  const mergeBase = (base: string) => ('mergeBase' in t && t.mergeBase ? `${base} (merge base)` : base);
  if (review.head) return { base: review.base ? mergeBase(review.base.label) : null, head: review.head.label };
  if (t.kind === 'local') return { base: mergeBase(t.base), head: 'working tree' };
  if (t.kind === 'range') return { base: mergeBase(t.base), head: t.head };
  return { base: null, head: targetLabel(t) };
}

/** formatRevs as one line of text. */
export function revsLabel(review: Parameters<typeof formatRevs>[0]): string {
  const revs = formatRevs(review);
  return revs.base ? `${revs.base} → ${revs.head}` : revs.head;
}

export function statusLetter(status: FileStatus): string {
  switch (status) {
    case 'added':
      return 'A';
    case 'modified':
      return 'M';
    case 'deleted':
      return 'D';
    case 'renamed':
      return 'R';
    case 'copied':
      return 'C';
    case 'typechange':
      return 'T';
    case 'untracked':
      return 'U';
  }
}

export function statusWord(status: FileStatus): string {
  return status === 'untracked' ? 'untracked (new)' : status;
}

/** +/- line counts as shown in the file list and the headers; a zero count is not shown. */
export function formatCounts(additions: number, deletions: number): { add: string | null; del: string | null } {
  return { add: additions > 0 ? `+${additions}` : null, del: deletions > 0 ? `−${deletions}` : null };
}

const SHORT_LANGUAGES: Record<string, string> = { typescript: 'ts', javascript: 'js', python: 'py', rust: 'rs' };

/** A language server's language as the header pill names it. */
export function lspLanguageLabel(languageId: string): string {
  return SHORT_LANGUAGES[languageId] ?? languageId;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** When a trashed review is deleted for good, in days (rounded up); under a day left, or past, is "today". */
export function purgeIn(purgeAt: string, now: number): string {
  const msLeft = Date.parse(purgeAt) - now;
  if (msLeft < DAY_MS) return 'purged today';
  const days = Math.ceil(msLeft / DAY_MS);
  return days === 1 ? 'purged in 1 day' : `purged in ${days} days`;
}
