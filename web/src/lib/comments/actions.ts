// Comment mutations: call the server, apply the result to app state, report failures as notices.
// Each returns true on success so callers can clear drafts only then.

import type { Comment, ResolvedThread } from '../../../../src/shared/types';
import { ApiRequestError } from '../http';
import { app, notify, removeThread, upsertThread } from '../state.svelte';
import { commentsApi, type NewThreadInput } from './api';

/** Positions in an unsaved buffer don't match the file the server anchors to. */
export const DIRTY_MESSAGE = 'Save the file before commenting';

function report(action: string, err: unknown): false {
  const message = err instanceof ApiRequestError ? err.message : err instanceof Error ? err.message : String(err);
  notify(err instanceof ApiRequestError && err.status === 409 ? message : `Could not ${action}: ${message}`, 'error');
  return false;
}

export async function createThread(input: NewThreadInput): Promise<ResolvedThread | null> {
  const review = app.review;
  if (!review) return null;
  try {
    const thread = await commentsApi.createThread(review.id, { ...input, author: app.me || undefined });
    upsertThread(thread);
    return thread;
  } catch (err) {
    report('add comment', err);
    return null;
  }
}

export async function reply(thread: ResolvedThread, body: string): Promise<boolean> {
  try {
    upsertThread(await commentsApi.reply(thread.id, body, app.me || undefined));
    return true;
  } catch (err) {
    return report('reply', err);
  }
}

export async function setStatus(thread: ResolvedThread, status: 'open' | 'resolved'): Promise<boolean> {
  try {
    upsertThread(await commentsApi.setStatus(thread.id, status, app.me || undefined));
    return true;
  } catch (err) {
    return report(status === 'resolved' ? 'resolve' : 'reopen', err);
  }
}

export async function editComment(comment: Comment, body: string): Promise<boolean> {
  try {
    upsertThread(await commentsApi.editComment(comment.id, body));
    return true;
  } catch (err) {
    return report('save the edit', err);
  }
}

export async function deleteComment(thread: ResolvedThread, comment: Comment): Promise<boolean> {
  try {
    const { deletedThread } = await commentsApi.deleteComment(comment.id);
    if (deletedThread) removeThread(thread.id);
    else upsertThread({ ...thread, comments: thread.comments.filter((c) => c.id !== comment.id) });
    return true;
  } catch (err) {
    return report('delete', err);
  }
}

export function isOwn(comment: Comment): boolean {
  return !!app.me && comment.author === app.me;
}
