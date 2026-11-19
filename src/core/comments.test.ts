import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ReviewRecord, Side } from '../shared/types.js';
import type { CommentService, ReviewContext } from './contracts.js';
import { createCommentService } from './comments.js';
import { createStore, type FileReviewStore } from './store.js';
import { sha256Hex } from './hash.js';

let home: string;
let store: FileReviewStore;
let comments: CommentService;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'gutter-comments-'));
  store = createStore({ home });
  comments = createCommentService(store);
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

function record(id: string): ReviewRecord {
  return {
    schemaVersion: 1,
    id,
    repoRoot: '/repo',
    target: { kind: 'local', base: 'HEAD', mergeBase: false },
    title: 'Local changes',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    threads: [],
    viewed: {},
  };
}

/** Files keyed by `${side}:${path}`; tests edit the map to simulate changes on disk. */
async function review(id: string, files: Record<string, string>, notInDiff: string[] = []) {
  const contents = new Map(Object.entries(files));
  const ctx: ReviewContext = {
    record: await store.ensure(record(id)),
    repoRoot: '/repo',
    headRoot: '/repo',
    editable: true,
    baseOid: 'base',
    headOid: null,
    git: true,
    getContent: async (path: string, side: Side) => contents.get(`${side}:${path}`) ?? null,
    inDiff: (path: string, side: Side) => !notInDiff.includes(`${side}:${path}`),
  };
  return { ctx, contents };
}

const MAIN = `package main

import "fmt"

func main() {
	fmt.Println("hello")
	if err := run(); err != nil {
		panic(err)
	}
}
`;

function add(ctx: ReviewContext, content: string, startLine: number, endLine = startLine, extra: { path?: string; side?: Side } = {}) {
  return comments.createThread(ctx, {
    path: extra.path ?? 'main.go',
    side: extra.side ?? 'new',
    startLine,
    endLine,
    contentHash: sha256Hex(content),
    body: 'please fix',
    author: 'ann',
  });
}

describe('createThread', () => {
  it('anchors whole lines of the current content and snapshots it', async () => {
    const { ctx } = await review('r1', { 'new:main.go': MAIN });
    const thread = await add(ctx, MAIN, 6, 7);

    expect(thread.id).toMatch(/^t_[a-z0-9]{6}$/);
    expect(thread.comments).toEqual([expect.objectContaining({ author: 'ann', body: 'please fix', id: expect.stringMatching(/^c_[a-z0-9]{6}$/) })]);
    expect(thread.anchor.original.quote).toBe('\tfmt.Println("hello")\n\tif err := run(); err != nil {\n');
    expect(thread.resolution).toEqual({
      state: 'anchored',
      startLine: 6,
      endLine: 7,
      start: MAIN.indexOf('\tfmt.Println'),
      end: MAIN.indexOf('\t\tpanic'),
      nearLine: null,
      text: '\tfmt.Println("hello")\n\tif err := run(); err != nil {\n',
      originalText: '\tfmt.Println("hello")\n\tif err := run(); err != nil {\n',
      inDiff: true,
    });
    expect(await store.readSnapshot(sha256Hex(MAIN))).toBe(MAIN);
    expect((await store.read('r1'))!.threads).toHaveLength(1);
  });

  it('anchors to the version the user saw and maps it to the current content', async () => {
    const { ctx, contents } = await review('r1', { 'new:main.go': MAIN });
    await comments.snapshot(MAIN);
    const edited = MAIN.replace('import "fmt"\n', 'import (\n\t"fmt"\n\t"os"\n)\n');
    contents.set('new:main.go', edited);

    const thread = await add(ctx, MAIN, 8);
    expect(thread.anchor.original.docHash).toBe(sha256Hex(MAIN));
    expect(thread.anchor.current.docHash).toBe(sha256Hex(edited));
    expect(thread.resolution).toMatchObject({ state: 'anchored', startLine: 11, endLine: 11, text: '\t\tpanic(err)\n' });
  });

  it('refuses with CONFLICT when the lines the user saw are gone', async () => {
    const { ctx, contents } = await review('r1', { 'new:main.go': MAIN });
    await comments.snapshot(MAIN);
    contents.set('new:main.go', 'package main\n\nfunc other() {}\n');
    await expect(add(ctx, MAIN, 6)).rejects.toMatchObject({ code: 'CONFLICT', message: 'file changed since you viewed it; reload and try again' });
  });

  it('refuses with CONFLICT when the seen version was never snapshotted', async () => {
    const { ctx, contents } = await review('r1', { 'new:main.go': MAIN });
    contents.set('new:main.go', MAIN + '\n// more\n');
    await expect(add(ctx, MAIN, 6)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('validates input', async () => {
    const { ctx } = await review('r1', { 'new:main.go': MAIN });
    await expect(add(ctx, MAIN, 0)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(add(ctx, MAIN, 5, 4)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(add(ctx, MAIN, 10, 11)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(add(ctx, MAIN, 1.5)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(
      comments.createThread(ctx, { path: 'main.go', side: 'new', startLine: 1, endLine: 1, contentHash: sha256Hex(MAIN), body: '  ', author: 'a' }),
    ).rejects.toMatchObject({ code: 'INVALID' });
    await expect(add(ctx, MAIN, 1, 1, { path: 'gone.go' })).rejects.toMatchObject({ code: 'FILE_MISSING' });
    await expect(add(ctx, MAIN, 1, 1, { side: 'old' })).rejects.toMatchObject({ code: 'FILE_MISSING' });
  });

  it('refuses paths that are not repo-relative, even when the context would serve them', async () => {
    const { ctx } = await review('r1', { 'new:../secret.txt': 'secret\n', 'new:/etc/hosts': 'hosts\n' });
    await expect(add(ctx, 'secret\n', 1, 1, { path: '../secret.txt' })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(add(ctx, 'hosts\n', 1, 1, { path: '/etc/hosts' })).rejects.toMatchObject({ code: 'INVALID' });
    expect((await store.read('r1'))!.threads).toHaveLength(0);
  });

  it('anchors the last line of a file without a trailing newline', async () => {
    const content = 'package a\n\nvar x = 1';
    const { ctx } = await review('r1', { 'new:a.go': content });
    const thread = await add(ctx, content, 3, 3, { path: 'a.go' });
    expect(thread.resolution).toMatchObject({ state: 'anchored', startLine: 3, endLine: 3, text: 'var x = 1' });
  });

  it('comments on the old side', async () => {
    const { ctx } = await review('r1', { 'old:main.go': MAIN, 'new:main.go': 'package main\n' });
    const thread = await add(ctx, MAIN, 8, 8, { side: 'old' });
    expect(thread).toMatchObject({ side: 'old', resolution: { state: 'anchored', startLine: 8, text: '\t\tpanic(err)\n' } });
  });
});

describe('resolveAll', () => {
  it('follows edits, persists the moved anchors and snapshots their version', async () => {
    const { ctx, contents } = await review('r1', { 'new:main.go': MAIN });
    const thread = await add(ctx, MAIN, 8);
    const edited = MAIN.replace('package main\n', 'package main\n\n// Command main.\n');
    contents.set('new:main.go', edited);

    const [resolved] = await comments.resolveAll(ctx);
    expect(resolved).toMatchObject({ id: thread.id, resolution: { state: 'anchored', startLine: 10, endLine: 10 } });
    const stored = (await store.read('r1'))!.threads[0]!;
    expect(stored.anchor.current.docHash).toBe(sha256Hex(edited));
    expect(stored.anchor.original.docHash).toBe(sha256Hex(MAIN));
    expect(await store.readSnapshot(sha256Hex(edited))).toBe(edited);
  });

  it('does not touch the record when nothing moved', async () => {
    const { ctx } = await review('r1', { 'new:main.go': MAIN });
    await add(ctx, MAIN, 8);
    const before = await store.read('r1');
    await comments.resolveAll(ctx);
    expect(await store.read('r1')).toEqual(before);
  });

  it('reports changed text and orphans removed code', async () => {
    const { ctx, contents } = await review('r1', { 'new:main.go': MAIN });
    const changed = await add(ctx, MAIN, 6);
    const removed = await add(ctx, MAIN, 7, 9);
    contents.set('new:main.go', MAIN.replace('"hello"', '"hello, world"').replace(/\tif err[\s\S]*?\t}\n/, '\trun()\n'));

    const resolved = await comments.resolveAll(ctx);
    expect(resolved.find((t) => t.id === changed.id)!.resolution).toMatchObject({
      state: 'changed',
      startLine: 6,
      text: '\tfmt.Println("hello, world")\n',
      originalText: '\tfmt.Println("hello")\n',
    });
    expect(resolved.find((t) => t.id === removed.id)!.resolution).toMatchObject({ state: 'orphaned', startLine: null, nearLine: 7 });
  });

  it('orphans threads of a missing file, near their last known line, and reports inDiff', async () => {
    const { ctx, contents } = await review('r1', { 'new:main.go': MAIN }, ['new:main.go']);
    await add(ctx, MAIN, 8);
    contents.delete('new:main.go');
    const [resolved] = await comments.resolveAll(ctx);
    expect(resolved!.resolution).toMatchObject({ state: 'orphaned', nearLine: 8, inDiff: false, originalText: '\t\tpanic(err)\n' });
  });

  it('reads threads fresh from the store, not from a stale context record', async () => {
    const { ctx } = await review('r1', { 'new:main.go': MAIN });
    const thread = await add(ctx, MAIN, 8);
    expect(ctx.record.threads).toHaveLength(0);
    expect((await comments.resolveAll(ctx)).map((t) => t.id)).toEqual([thread.id]);
    expect(await comments.resolveThread(ctx, thread.id)).toMatchObject({ id: thread.id, resolution: { state: 'anchored' } });
    await expect(comments.resolveThread(ctx, 't_zzzzzz')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('thread and comment mutations', () => {
  it('replies, resolves and reopens', async () => {
    const { ctx } = await review('r1', { 'new:main.go': MAIN });
    const thread = await add(ctx, MAIN, 8);

    expect(await comments.reply(thread.id, { body: 'done', author: 'bob' })).toEqual({ reviewId: 'r1', threadId: thread.id });
    expect(await comments.setStatus(thread.id, 'resolved', 'bob')).toEqual({ reviewId: 'r1', threadId: thread.id });
    let stored = (await store.read('r1'))!.threads[0]!;
    expect(stored.comments.map((c) => [c.author, c.body])).toEqual([
      ['ann', 'please fix'],
      ['bob', 'done'],
    ]);
    expect(stored).toMatchObject({ status: 'resolved', resolvedBy: 'bob', resolvedAt: expect.any(String) });

    await comments.setStatus(thread.id, 'open', 'ann');
    stored = (await store.read('r1'))!.threads[0]!;
    expect(stored.status).toBe('open');
    expect(stored).not.toHaveProperty('resolvedAt');
    expect(stored).not.toHaveProperty('resolvedBy');
  });

  it('rejects empty bodies and bad statuses', async () => {
    const { ctx } = await review('r1', { 'new:main.go': MAIN });
    const thread = await add(ctx, MAIN, 8);
    await expect(comments.reply(thread.id, { body: '', author: 'a' })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(comments.editComment(thread.comments[0]!.id, ' \n')).rejects.toMatchObject({ code: 'INVALID' });
    await expect(comments.setStatus(thread.id, 'closed' as 'open', 'a')).rejects.toMatchObject({ code: 'INVALID' });
  });

  it('edits a comment and records updatedAt', async () => {
    const { ctx } = await review('r1', { 'new:main.go': MAIN });
    const thread = await add(ctx, MAIN, 8);
    const commentId = thread.comments[0]!.id;
    expect(await comments.editComment(commentId, 'new text')).toEqual({ reviewId: 'r1', threadId: thread.id });
    expect((await store.read('r1'))!.threads[0]!.comments[0]).toMatchObject({ body: 'new text', updatedAt: expect.any(String) });
  });

  it('deletes a reply, and deleting the root comment deletes the thread', async () => {
    const { ctx } = await review('r1', { 'new:main.go': MAIN });
    const thread = await add(ctx, MAIN, 8);
    await comments.reply(thread.id, { body: 'reply', author: 'bob' });
    const replyId = (await store.read('r1'))!.threads[0]!.comments[1]!.id;

    expect(await comments.deleteComment(replyId)).toEqual({ reviewId: 'r1', deletedThread: false });
    expect((await store.read('r1'))!.threads[0]!.comments).toHaveLength(1);
    expect(await comments.deleteComment(thread.comments[0]!.id)).toEqual({ reviewId: 'r1', deletedThread: true });
    expect((await store.read('r1'))!.threads).toEqual([]);
  });

  it('deletes a thread', async () => {
    const { ctx } = await review('r1', { 'new:main.go': MAIN });
    const thread = await add(ctx, MAIN, 8);
    expect(await comments.deleteThread(thread.id)).toEqual({ reviewId: 'r1' });
    expect((await store.read('r1'))!.threads).toEqual([]);
    await expect(comments.deleteThread(thread.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('find', () => {
  it('finds threads and comments by id or unique prefix, with or without t_/c_, across reviews', async () => {
    const one = await review('r1', { 'new:main.go': MAIN });
    const two = await review('r2', { 'new:main.go': MAIN });
    const a = await add(one.ctx, MAIN, 8);
    const b = await add(two.ctx, MAIN, 6);
    const comment = b.comments[0]!;

    expect(await comments.find(a.id)).toEqual({ reviewId: 'r1', threadId: a.id });
    expect(await comments.find(a.id.slice(0, 6))).toEqual({ reviewId: 'r1', threadId: a.id });
    expect(await comments.find(b.id.slice(2))).toEqual({ reviewId: 'r2', threadId: b.id });
    expect(await comments.find(comment.id)).toEqual({ reviewId: 'r2', threadId: b.id, commentId: comment.id });
    expect(await comments.find(comment.id.slice(2))).toEqual({ reviewId: 'r2', threadId: b.id, commentId: comment.id });
  });

  it('lets mutations take prefixes too', async () => {
    const { ctx } = await review('r1', { 'new:main.go': MAIN });
    const thread = await add(ctx, MAIN, 8);
    await comments.reply(thread.id.slice(2, 6), { body: 'ok', author: 'bob' });
    expect((await store.read('r1'))!.threads[0]!.comments).toHaveLength(2);
  });

  it('reports AMBIGUOUS with the candidates, NOT_FOUND, and INVALID for an empty id', async () => {
    const { ctx } = await review('r1', { 'new:main.go': MAIN });
    await add(ctx, MAIN, 8);
    await add(ctx, MAIN, 6);
    await expect(comments.find('t_')).rejects.toMatchObject({ code: 'AMBIGUOUS', message: expect.stringMatching(/t_[a-z0-9]{6}, t_[a-z0-9]{6}/) });
    await expect(comments.find('zzzzzzz')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(comments.find('  ')).rejects.toMatchObject({ code: 'INVALID' });
  });
});
