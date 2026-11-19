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

const PLAN = '# Plan\n\nWe migrate the orders DB first.\nThen the rest.\n';
const PHRASE_AT = PLAN.indexOf('orders DB');

function addChars(ctx: ReviewContext, content: string, start: number, end: number) {
  return comments.createThread(ctx, { path: 'plan.md', side: 'new', start, end, contentHash: sha256Hex(content), body: 'why?', author: 'ann' });
}

describe('char-precise threads', () => {
  it('creates a chars thread', async () => {
    const { ctx } = await review('r1', { 'new:plan.md': PLAN });
    const thread = await addChars(ctx, PLAN, PHRASE_AT, PHRASE_AT + 9);
    expect(thread.granularity).toBe('chars');
    expect((await store.read('r1'))!.threads[0]!.granularity).toBe('chars');
    expect(thread.resolution).toMatchObject({ state: 'anchored', start: PHRASE_AT, end: PHRASE_AT + 9, startLine: 3, endLine: 3, text: 'orders DB' });
  });

  it('counts an end at a line start as the previous line', async () => {
    const { ctx } = await review('r1', { 'new:plan.md': PLAN });
    const lineEnd = PLAN.indexOf('Then');
    const thread = await addChars(ctx, PLAN, PHRASE_AT, lineEnd);
    expect(thread.resolution).toMatchObject({ startLine: 3, endLine: 3, text: 'orders DB first.\n' });
  });

  it('follows an insertion before it', async () => {
    const { ctx, contents } = await review('r1', { 'new:plan.md': PLAN });
    await addChars(ctx, PLAN, PHRASE_AT, PHRASE_AT + 9);
    contents.set('new:plan.md', 'Intro\n\n' + PLAN);
    const [resolved] = await comments.resolveAll(ctx);
    expect(resolved!.resolution).toMatchObject({ state: 'anchored', text: 'orders DB', startLine: 5, endLine: 5, start: PHRASE_AT + 7, end: PHRASE_AT + 16 });
  });

  it('reports text edited inside the range as changed', async () => {
    const { ctx, contents } = await review('r1', { 'new:plan.md': PLAN });
    await addChars(ctx, PLAN, PHRASE_AT, PHRASE_AT + 9);
    contents.set('new:plan.md', PLAN.replace('orders DB', 'orders database'));
    const [resolved] = await comments.resolveAll(ctx);
    expect(resolved!.resolution).toMatchObject({ state: 'changed', text: 'orders database', originalText: 'orders DB' });
  });

  it('orphans a deleted range near its old line', async () => {
    const { ctx, contents } = await review('r1', { 'new:plan.md': PLAN });
    await addChars(ctx, PLAN, PHRASE_AT, PHRASE_AT + 9);
    contents.set('new:plan.md', PLAN.replace('We migrate the orders DB first.\n', ''));
    const [resolved] = await comments.resolveAll(ctx);
    expect(resolved!.resolution).toMatchObject({ state: 'orphaned', start: null, end: null, startLine: null, nearLine: 3 });
  });

  it('re-anchors a comment made on a stale version onto the current text', async () => {
    const { ctx, contents } = await review('r1', { 'new:plan.md': PLAN });
    await comments.snapshot(PLAN);
    contents.set('new:plan.md', 'Intro\n\n' + PLAN);
    const thread = await addChars(ctx, PLAN, PHRASE_AT, PHRASE_AT + 9);
    expect(thread.anchor.original.docHash).toBe(sha256Hex(PLAN));
    expect(thread.resolution).toMatchObject({ state: 'anchored', text: 'orders DB', startLine: 5, start: PHRASE_AT + 7 });
  });

  it('refuses with CONFLICT when the text seen on a stale version is gone', async () => {
    const { ctx, contents } = await review('r1', { 'new:plan.md': PLAN });
    await comments.snapshot(PLAN);
    contents.set('new:plan.md', PLAN.replace('We migrate the orders DB first.\n', ''));
    await expect(addChars(ctx, PLAN, PHRASE_AT, PHRASE_AT + 9)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await store.read('r1'))!.threads).toHaveLength(0);
  });

  it('rejects invalid ranges', async () => {
    const emoji = 'Ship it \u{1F680} now\n';
    const { ctx } = await review('r1', { 'new:plan.md': PLAN, 'new:emoji.md': emoji });
    await expect(addChars(ctx, PLAN, 5, 5)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(addChars(ctx, PLAN, 6, 4)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(addChars(ctx, PLAN, -1, 4)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(addChars(ctx, PLAN, 0, PLAN.length + 1)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(addChars(ctx, PLAN, 0.5, 4)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(addChars(ctx, PLAN, PLAN.indexOf('\n\n'), PLAN.indexOf('We'))).rejects.toMatchObject({ code: 'INVALID' });
    const insidePair = emoji.indexOf('\u{1F680}') + 1;
    await expect(
      comments.createThread(ctx, { path: 'emoji.md', side: 'new', start: 0, end: insidePair, contentHash: sha256Hex(emoji), body: 'b', author: 'a' }),
    ).rejects.toMatchObject({ code: 'INVALID' });
    await expect(
      comments.createThread(ctx, { path: 'emoji.md', side: 'new', start: insidePair, end: emoji.length - 1, contentHash: sha256Hex(emoji), body: 'b', author: 'a' }),
    ).rejects.toMatchObject({ code: 'INVALID' });
    expect((await store.read('r1'))!.threads).toHaveLength(0);
  });

  it.each([
    ['CRLF', '# Plan\r\n\r\nWe migrate the orders DB first.\r\nThen the rest.\r\n'],
    ['a BOM', '\uFEFF# Plan\n\nWe migrate the orders DB first.\nThen the rest.\n'],
    ['mixed line breaks', '# Plan\r\n\nWe migrate\rthe orders DB first.\nThen the rest.\r\n'],
  ])('anchors on the text as it is on disk, with %s', async (_, content) => {
    const { ctx } = await review('r1', { 'new:plan.md': content });
    const at = content.indexOf('orders DB');
    const thread = await addChars(ctx, content, at, at + 9);
    expect(thread.resolution).toMatchObject({ state: 'anchored', start: at, end: at + 9, text: 'orders DB' });
  });

  it('keeps lines threads whole-line, without a granularity', async () => {
    const { ctx } = await review('r1', { 'new:plan.md': PLAN });
    const thread = await comments.createThread(ctx, { path: 'plan.md', side: 'new', startLine: 3, endLine: 3, contentHash: sha256Hex(PLAN), body: 'b', author: 'a' });
    expect(thread).not.toHaveProperty('granularity');
    expect(thread.resolution).toMatchObject({ start: PLAN.indexOf('We'), end: PLAN.indexOf('Then'), text: 'We migrate the orders DB first.\n' });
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
