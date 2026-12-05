// Internal service boundaries. Implementations:
//   ReviewService  -> src/core/review.ts   (git, targets, PRs, worktrees, file contents, viewed state)
//   CommentService -> src/core/comments.ts (store, anchoring, thread CRUD)
//   LspHub         -> src/lsp/hub.ts       (language server processes, document sync, status)
// The server (src/server) and CLI (src/cli) only talk to these interfaces.

import type {
  FileDiff,
  InputInspection,
  LspFiles,
  LspRequest,
  LspResponse,
  LspStatus,
  OpenChoice,
  OpenedFile,
  OpenResult,
  Permalink,
  PermalinkRequest,
  ResolvedThread,
  ReviewRecord,
  ReviewSummary,
  ReviewView,
  Side,
  Target,
  ThreadStatus,
  TrashedReviewSummary,
  TreeListing,
} from '../shared/types.js';

export class GutterError extends Error {
  constructor(
    readonly code: 'INVALID' | 'NOT_FOUND' | 'FILE_MISSING' | 'AMBIGUOUS' | 'CONFLICT' | 'UNAVAILABLE',
    message: string,
  ) {
    super(message);
    this.name = 'GutterError';
  }
}

/** Resolved, loaded state of a review needed by comments + LSP. */
export interface ReviewContext {
  record: ReviewRecord;
  repoRoot: string;
  headRoot: string;
  editable: boolean;
  baseOid: string | null; // null: no base (files reviews)
  headOid: string | null; // null = working tree
  git: boolean; // the root is inside a git work tree
  /** Content of a repo-relative path on a side at the current base/head; null if absent/binary/too large. */
  getContent(path: string, side: Side): Promise<string | null>;
  /** Whether (path, side) is part of the current diff (side 'old' matches FileEntry.oldPath ?? path). */
  inDiff(path: string, side: Side): boolean;
}

/**
 * Persistence for ReviewRecords + snapshots (src/core/store.ts, ported from margin's store/fs-atomic).
 * Both ReviewService (viewed state, record creation) and CommentService (threads) write records,
 * so every read-modify-write goes through `update` (lock + atomic rename).
 */
export interface ReviewStore {
  readonly home: string; // GUTTER_HOME, default ~/.gutter
  read(reviewId: string): Promise<ReviewRecord | null>;
  /** Locked read-modify-write. `fn` may mutate and return the record; throws NOT_FOUND if missing. */
  update(reviewId: string, fn: (record: ReviewRecord) => ReviewRecord | void): Promise<ReviewRecord>;
  /** Create if missing (locked); returns the existing record otherwise. */
  ensure(record: ReviewRecord): Promise<ReviewRecord>;
  list(): Promise<ReviewRecord[]>;
  /**
   * Deletes the record (locked); throws NOT_FOUND if missing. Snapshots are left to GC.
   * `onlyWithoutThreads` keeps a record that has threads; resolves whether it was deleted.
   */
  remove(reviewId: string, opts?: { onlyWithoutThreads?: boolean }): Promise<boolean>;
  /** Like `remove`, but keeps the record in the trash (restorable) until `purgeExpiredTrash` deletes it. */
  trash(reviewId: string, opts?: { onlyWithoutThreads?: boolean }): Promise<boolean>;
  /** Trashed records, most recently deleted first; `deletedAt` is epoch ms. */
  listTrash(): Promise<{ record: ReviewRecord; deletedAt: number }[]>;
  /** Moves the most recently trashed record back; CONFLICT if the review exists again, NOT_FOUND if none is trashed. */
  restore(reviewId: string): Promise<void>;
  /** Deletes every trashed record of the review; NOT_FOUND if none. */
  purge(reviewId: string): Promise<void>;
  /** Deletes trashed records older than `trashRetentionDays`; resolves how many. */
  purgeExpiredTrash(): Promise<number>;
  writeSnapshot(content: string): Promise<string /* sha256 hex */>;
  readSnapshot(hash: string): Promise<string | null>;
  /** Snapshot GC (unreferenced and older than 7 days), at most daily. */
  collectGarbageIfDue(): Promise<{ removed: number } | null>;
}

/** ReviewService implementation is constructed with `{ store: ReviewStore, comments: CommentService }`;
 *  `view()` calls `comments.resolveAll(ctx)` to fill `ReviewView.threads` / `FileEntry.threadCount`. */
export interface ReviewService {
  /**
   * Parse a CLI target string ("", "main", "a..b", "a...b", "pr 12", a PR URL) relative to cwd's repo.
   * A single word naming a path is a files target; `path` is then root-relative ('' for the root), else null.
   * `root` (`--root`) overrides the files review root; it must contain the path.
   */
  parseTarget(cwd: string, args: string[], opts?: { root?: string }): Promise<{ repoRoot: string; target: Target; path: string | null }>;
  /**
   * Classify a pasted PR URL or absolute path (a leading `~` expands to the user's home), without side effects or network.
   * INVALID if it is neither, the path does not exist, or its files review root is refused (e.g. `/`, the user's home).
   */
  inspectInput(input: string): Promise<InputInspection>;
  /**
   * Open (register) a review from a pasted PR URL or path. `choice` applies to paths only and defaults to `files` outside git, `local` inside.
   * A trashed review with the same id is restored instead of recreated (`restored: true`).
   * `files` returns the root-relative `path` to focus; `branch` needs a revision or range (INVALID if empty or unknown); `local` and `branch` need a git work tree.
   */
  openInput(input: string, choice?: OpenChoice): Promise<OpenResult>;
  /** Create (or find) the review record; returns its id. Does not fetch/create worktrees. */
  register(repoRoot: string, target: Target): Promise<string>;
  list(): Promise<ReviewSummary[]>;
  /** Resolve base/head (creating/updating managed worktrees, fetching PRs if needed). */
  context(reviewId: string, opts?: { refresh?: boolean }): Promise<ReviewContext>;
  view(reviewId: string, opts?: { refresh?: boolean }): Promise<ReviewView>;
  fileDiff(reviewId: string, path: string): Promise<FileDiff>;
  saveFile(reviewId: string, path: string, content: string, baseHash: string): Promise<{ hash: string }>;
  allFiles(reviewId: string): Promise<string[]>;
  /** GitHub permalink for a line range; `exact` is false when the lines on GitHub may differ from what the user sees. */
  permalink(reviewId: string, req: PermalinkRequest): Promise<Permalink>;
  /** One directory of the head root (`dir` root-relative, '' for the root), see design 4.4. */
  listTree(reviewId: string, dir: string): Promise<TreeListing>;
  /** Read any allowed file (see DESIGN §2 Security). `extraAllowed` = LSP-returned paths. */
  openFile(reviewId: string, absPath: string, extraAllowed: (absPath: string) => boolean): Promise<OpenedFile>;
  setViewed(reviewId: string, path: string, viewed: boolean, hash: string): Promise<void>;
  /**
   * Deletes the review's managed worktree (if any) and moves its record to the trash, where `restoreReview` can bring it back
   * until `trashRetentionDays` pass; NOT_FOUND if missing. `permanent` skips the trash.
   * `onlyWithoutThreads` keeps a review that has threads (e.g. one another process commented on meanwhile); resolves whether it was deleted.
   */
  deleteReview(reviewId: string, opts?: { onlyWithoutThreads?: boolean; permanent?: boolean }): Promise<boolean>;
  /** Trashed reviews, most recently deleted first. */
  listTrash(): Promise<TrashedReviewSummary[]>;
  /** Brings a trashed review back (see `ReviewStore.restore`). */
  restoreReview(reviewId: string): Promise<void>;
  /** Permanently deletes a trashed review. */
  purgeReview(reviewId: string): Promise<void>;
  /** Managed worktrees (for `gutter worktrees`). */
  listWorktrees(): Promise<{ path: string; reviewId: string | null; repoRoot: string | null }[]>;
  pruneWorktrees(): Promise<string[]>;
}

/** A thread is anchored either to whole lines or (rendered views) to an exact char range. */
export type CreateThreadInput = {
  path: string;
  side: Side;
  contentHash: string;
  body: string;
  author: string;
} & ({ startLine: number; endLine: number } | { start: number; end: number });

export interface CommentService {
  /** Resolve every thread of the review against current content; persists updated `current` anchors. */
  resolveAll(ctx: ReviewContext): Promise<ResolvedThread[]>;
  /** Resolve one thread of `ctx`'s review (read fresh from the store); NOT_FOUND if it is gone. */
  resolveThread(ctx: ReviewContext, threadId: string): Promise<ResolvedThread>;
  createThread(ctx: ReviewContext, input: CreateThreadInput): Promise<ResolvedThread>;
  reply(threadId: string, input: { body: string; author: string }): Promise<{ reviewId: string; threadId: string }>;
  setStatus(threadId: string, status: ThreadStatus, author: string): Promise<{ reviewId: string; threadId: string }>;
  editComment(commentId: string, body: string): Promise<{ reviewId: string; threadId: string }>;
  deleteComment(commentId: string): Promise<{ reviewId: string; deletedThread: boolean }>;
  deleteThread(threadId: string): Promise<{ reviewId: string }>;
  /** Find a thread or comment by id or unique prefix (with or without t_/c_), across all reviews. */
  find(idOrPrefix: string): Promise<{ reviewId: string; threadId: string; commentId?: string }>;
  /** Store a snapshot of served content so later comments made against it can be re-anchored. */
  snapshot(content: string): Promise<string /* hash */>;
}

export interface LspHub {
  request(ctx: { reviewId: string; headRoot: string; allowRead: (absPath: string) => boolean }, req: LspRequest): Promise<LspResponse>;
  /** Start servers likely needed for a review (e.g. gopls for .go files) so indexing begins early. */
  warm(headRoot: string, languageIds: string[]): void;
  status(headRoot: string): LspStatus[];
  onStatus(listener: (status: LspStatus) => void): () => void;
  /** Disk changes under a head root (abs paths). */
  filesChanged(headRoot: string, absPaths: string[]): void;
  /** Absolute paths that LSP responses returned for this review (read allowlist). */
  isAllowed(reviewId: string, absPath: string): boolean;
  /** Language id (config key) for a path, or null if no server is configured. */
  languageFor(absPath: string): string | null;
  /** What languageFor() matches on, for the web to tell without asking. */
  lspFiles(): LspFiles;
  shutdown(): Promise<void>;
}
