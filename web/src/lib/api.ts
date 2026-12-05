// Typed wrappers for every gutter HTTP endpoint (DESIGN §6.1).
import type {
  FileDiff,
  InputInspection,
  LspRequest,
  LspResponse,
  LspStatus,
  OpenChoice,
  OpenedFile,
  OpenResult,
  Permalink,
  PermalinkRequest,
  ResolvedThread,
  ReviewSummary,
  ReviewView,
  Side,
  Target,
  ThreadStatus,
  TrashedReviewSummary,
  TreeListing,
} from '../../../src/shared/types';
import { request } from './http';

export { ApiRequestError } from './http';

const enc = encodeURIComponent;
type Opts = { signal?: AbortSignal };

export const api = {
  health: () => request<{ ok: boolean; version: string; pid: number }>('GET', '/api/health'),
  me: () => request<{ name: string }>('GET', '/api/me'),

  listReviews: () => request<ReviewSummary[]>('GET', '/api/reviews'),
  registerReview: (repoRoot: string, target: Target) => request<{ id: string }>('POST', '/api/reviews', { repoRoot, target }),
  getReview: (id: string, opts?: Opts) => request<ReviewView>('GET', `/api/reviews/${enc(id)}`, undefined, opts),
  refreshReview: (id: string) => request<ReviewView>('POST', `/api/reviews/${enc(id)}/refresh`),
  deleteReview: (id: string) => request<{ ok: boolean }>('DELETE', `/api/reviews/${enc(id)}`),

  inspect: (input: string, opts?: Opts) => request<InputInspection>('POST', '/api/inspect', { input }, opts),
  openInput: (input: string, choice?: OpenChoice) => request<OpenResult>('POST', '/api/open', { input, choice }),
  listTrash: () => request<TrashedReviewSummary[]>('GET', '/api/trash'),
  restoreReview: (id: string) => request<{ ok: boolean }>('POST', `/api/trash/${enc(id)}/restore`),
  purgeReview: (id: string) => request<{ ok: boolean }>('DELETE', `/api/trash/${enc(id)}`),

  getFile: (id: string, path: string, opts?: Opts) =>
    request<FileDiff>('GET', `/api/reviews/${enc(id)}/file?path=${enc(path)}`, undefined, opts),
  saveFile: (id: string, path: string, content: string, baseHash: string) =>
    request<{ hash: string }>('PUT', `/api/reviews/${enc(id)}/file`, { path, content, baseHash }),
  allFiles: (id: string) => request<{ paths: string[] }>('GET', `/api/reviews/${enc(id)}/files/all`),
  permalink: (id: string, r: PermalinkRequest) =>
    request<Permalink>('GET', `/api/reviews/${enc(id)}/permalink?path=${enc(r.path)}&side=${r.side}&startLine=${r.startLine}&endLine=${r.endLine}`),
  tree: (id: string, dir: string) => request<TreeListing>('GET', `/api/reviews/${enc(id)}/tree?dir=${enc(dir)}`),
  /** URL of an image under the root (rendered markdown `<img>`). */
  assetUrl: (id: string, path: string) => `/api/reviews/${enc(id)}/asset?path=${enc(path)}`,
  openFs: (id: string, absPath: string, opts?: Opts) =>
    request<OpenedFile>('GET', `/api/fs?review=${enc(id)}&path=${enc(absPath)}`, undefined, opts),

  createThread: (
    id: string,
    input: { path: string; side: Side; contentHash: string; body: string; author?: string } & (
      | { startLine: number; endLine: number }
      | { start: number; end: number }
    ),
  ) => request<ResolvedThread>('POST', `/api/reviews/${enc(id)}/threads`, input),
  reply: (threadId: string, body: string, author?: string) =>
    request<ResolvedThread>('POST', `/api/threads/${enc(threadId)}/replies`, { body, author }),
  setThreadStatus: (threadId: string, status: ThreadStatus, author?: string) =>
    request<ResolvedThread>('POST', `/api/threads/${enc(threadId)}/status`, { status, author }),
  editComment: (commentId: string, body: string) => request<ResolvedThread>('PATCH', `/api/comments/${enc(commentId)}`, { body }),
  deleteComment: (commentId: string) => request<{ deletedThread: boolean }>('DELETE', `/api/comments/${enc(commentId)}`),
  deleteThread: (threadId: string) => request<{ ok: boolean }>('DELETE', `/api/threads/${enc(threadId)}`),

  setViewed: (id: string, path: string, viewed: boolean, hash: string) =>
    request<{ ok: boolean }>('POST', `/api/reviews/${enc(id)}/viewed`, { path, viewed, hash }),

  lsp: (id: string, req: LspRequest, opts?: Opts) => request<LspResponse>('POST', `/api/reviews/${enc(id)}/lsp`, req, opts),
  lspStatus: (id: string) => request<LspStatus[]>('GET', `/api/reviews/${enc(id)}/lsp/status`),

  eventsUrl: (id: string) => `/api/reviews/${enc(id)}/events`,
};
