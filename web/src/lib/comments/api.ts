import type { ResolvedThread, Side, ThreadStatus } from '../../../../src/shared/types';
import { request } from '../http';

const enc = encodeURIComponent;

export interface CreateThreadInput {
  path: string;
  side: Side;
  startLine: number;
  endLine: number;
  contentHash: string | null;
  body: string;
  author?: string;
}

export const commentsApi = {
  createThread: (reviewId: string, input: CreateThreadInput) => request<ResolvedThread>('POST', `/api/reviews/${enc(reviewId)}/threads`, input),
  reply: (threadId: string, body: string, author?: string) => request<ResolvedThread>('POST', `/api/threads/${enc(threadId)}/replies`, { body, author }),
  setStatus: (threadId: string, status: ThreadStatus, author?: string) =>
    request<ResolvedThread>('POST', `/api/threads/${enc(threadId)}/status`, { status, author }),
  editComment: (commentId: string, body: string) => request<ResolvedThread>('PATCH', `/api/comments/${enc(commentId)}`, { body }),
  deleteComment: (commentId: string) =>
    request<{ deletedThread: boolean }>('DELETE', `/api/comments/${enc(commentId)}`),
  deleteThread: (threadId: string) => request<{ ok: boolean }>('DELETE', `/api/threads/${enc(threadId)}`),
};
