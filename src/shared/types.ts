// Shared types: the contract between core, server, CLI and web.
// Keep this file dependency-free (it is compiled by both tsconfigs).

export type ErrorCode = 'INVALID' | 'NOT_FOUND' | 'FILE_MISSING' | 'AMBIGUOUS' | 'CONFLICT' | 'UNAVAILABLE';

export interface ApiError {
  error: { code: ErrorCode | 'INTERNAL'; message: string };
}

// ---------- targets / reviews ----------

export type Target =
  | { kind: 'local'; base: string; mergeBase: boolean } // head = working tree
  | { kind: 'range'; base: string; head: string; mergeBase: boolean } // head = managed worktree
  | { kind: 'pr'; owner: string; repo: string; number: number } // head = managed worktree
  | { kind: 'files' }; // no diff: review the files under ReviewRecord.repoRoot as they are

export type Side = 'old' | 'new';

export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'typechange' | 'untracked';

export interface FileEntry {
  path: string; // repo-relative, new path (old path for deletions)
  oldPath?: string; // renames/copies
  status: FileStatus;
  additions: number; // -1 when binary
  deletions: number;
  binary: boolean;
  generated: boolean;
  newHash: string | null; // sha256 of new-side content (null if deleted/binary-unknown)
  viewed: boolean; // viewed AND hash unchanged since
  threadCount: number; // open threads on this file
}

export interface RevInfo {
  label: string; // human label, e.g. "main", "HEAD", "working tree", "#123 head"
  oid: string | null; // null = working tree
  shortOid: string | null;
}

export interface PermalinkRequest {
  path: string; // as in the review (repo-relative; root-relative in files reviews)
  side: Side;
  startLine: number; // 1-based inclusive
  endLine: number;
}

/** `exact`: the link points at the lines the user sees. Otherwise `reason` says why; `url` is a best-effort link, or null if none is possible. */
export interface Permalink {
  url: string | null;
  exact: boolean;
  reason?: string;
}

export interface PullRequestInfo {
  owner: string;
  repo: string;
  number: number;
  url: string;
  title: string;
  body: string;
  author: string;
  state: string; // OPEN / MERGED / CLOSED
  baseRef: string;
  headRef: string;
}

export interface ReviewView {
  id: string;
  title: string; // e.g. "Local changes vs HEAD", "main...working tree", "#123 Fix foo"
  repoRoot: string; // main repo root (abs)
  repoName: string; // basename of repoRoot
  headRoot: string; // abs dir where head files live (working tree or managed worktree)
  editable: boolean; // head files may be edited/saved from the UI
  target: Target;
  base: RevInfo | null; // null: no base (files reviews)
  head: RevInfo;
  features: ReviewFeatures;
  pr?: PullRequestInfo;
  files: FileEntry[];
  threads: ResolvedThread[]; // all threads of the review (incl. files no longer in the diff)
  warnings: string[]; // non-fatal problems (e.g. "could not fetch PR, showing cached worktree")
  lspFiles?: LspFiles; // set by the HTTP API: which files have a language server configured
}

/** Files a language server is configured for: by exact basename, or by extension (lowercase, with the dot). */
export interface LspFiles {
  filenames: string[];
  extensions: string[];
}

/** What the UI offers for a review; web components read this rather than `target.kind`. */
export interface ReviewFeatures {
  diff: boolean;
  viewed: boolean;
  git: boolean;
}

export interface TreeEntry {
  name: string;
  path: string; // root-relative
  kind: 'dir' | 'file';
}

export interface TreeListing {
  dir: string;
  entries: TreeEntry[]; // dirs first, by name
  truncated: boolean;
}

export interface ReviewSummary {
  id: string;
  title: string;
  repoRoot: string;
  repoName: string;
  target: Target;
  openThreads: number;
  resolvedThreads: number;
  updatedAt: string;
}

export interface TrashedReviewSummary extends ReviewSummary {
  deletedAt: string; // ISO
  purgeAt: string; // ISO: when it is deleted for good
}

/** What a pasted PR URL or path points at, before anything is opened (see `ReviewService.inspectInput`). */
export type InputInspection =
  | { kind: 'pr'; owner: string; repo: string; number: number }
  | {
      kind: 'path';
      absPath: string;
      isDir: boolean;
      git: { repoRoot: string } | null; // set when the path is inside a git work tree
      filesRoot: { root: string; path: string }; // where a files review of it would be rooted, and the path within
    };

/** How to open a path input: a files review, local changes against HEAD, or a branch/range diff. Ignored for PR input. */
export type OpenChoice = { mode: 'files' } | { mode: 'local' } | { mode: 'branch'; spec: string };

export interface OpenResult {
  id: string;
  path: string | null; // root-relative path to focus for files reviews, else null
  restored: boolean; // the review was brought back from the trash
}

export interface FileSide {
  content: string | null; // null: absent on this side (added/deleted), binary, or too large
  hash: string | null; // sha256 hex of content
  size: number; // bytes (0 if absent)
}

export interface FileDiff {
  path: string;
  oldPath: string | null;
  status: FileStatus;
  languageId: string; // Monaco language id guess (e.g. "go", "typescript", "plaintext")
  binary: boolean;
  tooLarge: boolean; // a side exceeded the size limit; content null
  old: FileSide;
  new: FileSide;
  absPath: string; // abs path of the new side under headRoot (for LSP URIs)
}

export interface OpenedFile {
  absPath: string;
  relPath: string | null; // repo-relative if under headRoot
  inReview: boolean; // file is part of the review's diff
  content: string;
  hash: string;
  languageId: string;
  editable: boolean;
  tooLarge: boolean;
}

// ---------- comments ----------

export interface Comment {
  id: string; // "c_" + 6 [a-z0-9]
  author: string;
  body: string; // markdown
  createdAt: string; // ISO
  updatedAt?: string;
}

// Char-offset anchor (ported from margin). Offsets are UTF-16 into the file content.
export interface AnchorSnapshot {
  start: number;
  end: number;
  quote: string; // content.slice(start, end)
  prefix: string;
  suffix: string;
  docHash: string; // sha256 of the full content these offsets refer to
}

export interface Anchor {
  original: AnchorSnapshot;
  current: AnchorSnapshot;
}

export type ThreadStatus = 'open' | 'resolved';

export interface Thread {
  id: string; // "t_" + 6 [a-z0-9]
  path: string; // repo-relative path on its side (old path for side 'old' of a rename)
  side: Side;
  anchor: Anchor;
  status: ThreadStatus;
  createdAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
  comments: Comment[]; // [0] is the root comment
  granularity?: 'chars'; // absent = 'lines': the resolved range is widened to whole lines
}

export type AnchorState = 'anchored' | 'changed' | 'orphaned';

export interface Resolution {
  state: AnchorState;
  startLine: number | null; // 1-based inclusive; null when orphaned
  endLine: number | null;
  start: number | null; // char offsets (UTF-16) into the current content; null when orphaned
  end: number | null;
  nearLine: number | null; // orphaned: best guess of the old location
  text: string | null; // current text of the anchored lines
  originalText: string; // text when commented (anchor.original.quote)
  inDiff: boolean; // the thread's file is part of the review's current diff
}

export interface ResolvedThread extends Thread {
  resolution: Resolution;
}

export interface ReviewRecord {
  schemaVersion: 1;
  id: string;
  repoRoot: string; // root dir: git toplevel, or the folder for files reviews
  target: Target;
  title: string;
  createdAt: string;
  updatedAt: string;
  threads: Thread[];
  viewed: Record<string, string>; // path -> new-side hash when marked viewed
  pr?: CachedPullRequest; // PR targets: last PR metadata fetched from GitHub (offline fallback)
}

export interface CachedPullRequest extends PullRequestInfo {
  baseRefOid: string;
  headRefOid: string;
  fetchedAt: string; // ISO
}

// ---------- LSP ----------

export type LspState = 'starting' | 'indexing' | 'ready' | 'error' | 'unavailable' | 'stopped';

export interface LspStatus {
  languageId: string; // config key, e.g. "go"
  serverName: string; // e.g. "gopls"
  root: string;
  state: LspState;
  message: string | null; // progress title/message or error
  semanticTokensLegend: { tokenTypes: string[]; tokenModifiers: string[] } | null;
}

export interface LspRequest {
  method: string; // LSP method, or gutter/didChange | gutter/didClose
  params: unknown; // LSP params; uris are file:// absolute paths
  languageId?: string; // required for workspace/symbol fan-out restriction; inferred from uri otherwise
}

export interface LspResponse {
  result: unknown; // raw LSP result (null if none)
  // Set when the request could not be served; the client shows a notice.
  unavailable?: { state: LspState; message: string };
}

// ---------- SSE events (GET /api/reviews/:id/events) ----------

export type ReviewEvent =
  | { type: 'files'; paths: string[] } // head files changed on disk (repo-relative); [] = unknown, refetch all
  | { type: 'threads' } // comments changed
  | { type: 'lsp'; status: LspStatus };
