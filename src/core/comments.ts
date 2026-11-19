import type { Anchor, Comment, ResolvedThread, Resolution, ReviewRecord, Side, Thread, ThreadStatus } from '../shared/types.js';
import { GutterError, type CommentService, type CreateThreadInput, type ReviewContext, type ReviewStore } from './contracts.js';
import { makeSnapshot, resolveAnchor, sameSnapshot, type CharResolution } from './anchor.js';
import { sha256Hex } from './hash.js';
import { isCommentId, isThreadId, matchesIdQuery, newId } from './ids.js';
import { validateRelPath } from './paths.js';
import { LineIndex, splitsSurrogatePair, type Range } from './text.js';

interface FileVersion {
  content: string;
  hash: string;
  lines: LineIndex;
}

interface ThreadOutcome {
  resolved: ResolvedThread;
  /** The anchor as read, when `resolved.anchor.current` moved and should be persisted. */
  movedFrom: Anchor | null;
}

type IdMatch = { reviewId: string; threadId: string; commentId?: string };

function now(): string {
  return new Date().toISOString();
}

function requireBody(body: unknown): string {
  if (typeof body !== 'string' || body.trim() === '') throw new GutterError('INVALID', 'comment body is empty');
  return body;
}

function normalizeAuthor(author: unknown): string {
  return (typeof author === 'string' && author.trim()) || 'anonymous';
}

function requireLine(value: unknown, name: string): number {
  if (!Number.isInteger(value) || (value as number) < 1) {
    throw new GutterError('INVALID', `${name} must be a positive integer`);
  }
  return value as number;
}

function requireOffset(value: unknown, name: string): number {
  if (!Number.isInteger(value) || (value as number) < 0) {
    throw new GutterError('INVALID', `${name} must be a non-negative integer`);
  }
  return value as number;
}

function requireCharRange(content: string, start: number, end: number): Range {
  if (start >= end) throw new GutterError('INVALID', `end ${end} must be after start ${start}`);
  if (end > content.length) throw new GutterError('INVALID', `chars ${start}-${end} are outside the file (${content.length} chars)`);
  if (splitsSurrogatePair(content, start) || splitsSurrogatePair(content, end)) {
    throw new GutterError('INVALID', `chars ${start}-${end} split a character`);
  }
  if (content.slice(start, end).trim() === '') throw new GutterError('INVALID', 'the selected text is only whitespace');
  return { start, end };
}

function requireLineRange(lines: LineIndex, startLine: number, endLine: number): Range {
  if (endLine > lines.lineCount) {
    throw new GutterError('INVALID', `lines ${startLine}-${endLine} are outside the file (${lines.lineCount} lines)`);
  }
  return lineRange(lines, startLine, endLine);
}

/** [start of startLine, end of endLine including its line terminator). */
export function lineRange(lines: LineIndex, startLine: number, endLine: number): Range {
  return { start: lines.lineStart(startLine), end: lines.lineEndWithNewline(endLine) };
}

function contentKey(path: string, side: Side): string {
  return `${side}\0${path}`;
}

function orphaned(thread: Thread, nearLine: number | null, inDiff: boolean): Resolution {
  return {
    state: 'orphaned',
    startLine: null,
    endLine: null,
    start: null,
    end: null,
    nearLine,
    text: null,
    originalText: thread.anchor.original.quote,
    inDiff,
  };
}

function toResolution(thread: Thread, found: CharResolution, file: FileVersion, inDiff: boolean): Resolution {
  if (found.state === 'orphaned' || found.start === null || found.end === null || found.startLine === null || found.endLine === null) {
    return orphaned(thread, found.nearLine, inDiff);
  }
  const range = thread.granularity === 'chars' ? { start: found.start, end: found.end } : lineRange(file.lines, found.startLine, found.endLine);
  return {
    state: found.state,
    startLine: found.startLine,
    endLine: found.endLine,
    start: range.start,
    end: range.end,
    nearLine: null,
    text: file.content.slice(range.start, range.end),
    originalText: thread.anchor.original.quote,
    inDiff,
  };
}

export class LocalCommentService implements CommentService {
  constructor(private readonly store: ReviewStore) {}

  async snapshot(content: string): Promise<string> {
    return this.store.writeSnapshot(content);
  }

  // ------------------------------------------------------------ resolving

  async resolveAll(ctx: ReviewContext): Promise<ResolvedThread[]> {
    const record = (await this.store.read(ctx.record.id)) ?? ctx.record;
    return this.resolveThreads(ctx, record, record.threads);
  }

  async resolveThread(ctx: ReviewContext, threadId: string): Promise<ResolvedThread> {
    const record = await this.store.read(ctx.record.id);
    const thread = record?.threads.find((t) => t.id === threadId);
    if (!record || !thread) throw new GutterError('NOT_FOUND', `thread ${threadId} not found in review ${ctx.record.id}`);
    const [resolved] = await this.resolveThreads(ctx, record, [thread]);
    return resolved!;
  }

  /**
   * Resolves `threads` file by file (so the content and the diffs against it are
   * computed once per file), then persists anchors that moved.
   */
  private async resolveThreads(ctx: ReviewContext, record: ReviewRecord, threads: Thread[]): Promise<ResolvedThread[]> {
    const byFile = new Map<string, Thread[]>();
    for (const thread of threads) {
      const key = contentKey(thread.path, thread.side);
      const group = byFile.get(key);
      if (group) group.push(thread);
      else byFile.set(key, [thread]);
    }

    const outcomes = new Map<string, ThreadOutcome>();
    const filesWithMoves: FileVersion[] = [];
    for (const group of byFile.values()) {
      const { path, side } = group[0]!;
      const file = await this.loadFile(ctx, path, side);
      const inDiff = ctx.inDiff(path, side);
      let moved = false;
      for (const thread of group) {
        const outcome = await this.resolveOne(thread, file, inDiff);
        outcomes.set(thread.id, outcome);
        moved ||= outcome.movedFrom !== null;
      }
      if (moved && file) filesWithMoves.push(file);
    }

    if (filesWithMoves.length > 0) await this.persistMoves(record.id, filesWithMoves, outcomes);
    return threads.map((thread) => outcomes.get(thread.id)!.resolved);
  }

  private async loadFile(ctx: ReviewContext, path: string, side: Side): Promise<FileVersion | null> {
    const content = await ctx.getContent(path, side);
    if (content === null) return null;
    return { content, hash: sha256Hex(content), lines: new LineIndex(content) };
  }

  private async snapshotsFor(anchor: Anchor): Promise<Map<string, string>> {
    const snapshots = new Map<string, string>();
    for (const hash of new Set([anchor.current.docHash, anchor.original.docHash])) {
      const content = await this.store.readSnapshot(hash);
      if (content !== null) snapshots.set(hash, content);
    }
    return snapshots;
  }

  private async resolveOne(thread: Thread, file: FileVersion | null, inDiff: boolean): Promise<ThreadOutcome> {
    const { anchor } = thread;
    if (!file) {
      const old = await this.store.readSnapshot(anchor.current.docHash);
      const nearLine = old === null ? null : new LineIndex(old).lineOf(anchor.current.start);
      return { resolved: { ...thread, resolution: orphaned(thread, nearLine, inDiff) }, movedFrom: null };
    }
    const fastPath = anchor.current.docHash === file.hash && file.content.slice(anchor.current.start, anchor.current.end) === anchor.current.quote;
    const snapshots = fastPath ? new Map<string, string>() : await this.snapshotsFor(anchor);
    const { resolution, current } = resolveAnchor(anchor, file.content, file.hash, (hash) => snapshots.get(hash) ?? null, file.lines);
    const moved = !sameSnapshot(current, anchor.current);
    return {
      resolved: {
        ...thread,
        anchor: moved ? { original: anchor.original, current } : anchor,
        resolution: toResolution(thread, resolution, file, inDiff),
      },
      movedFrom: moved ? anchor : null,
    };
  }

  /**
   * Sticky tracking: stores where anchors moved to, so the next diff is small.
   * A thread changed or deleted since it was read is left alone. Failing to
   * persist is not fatal: the anchors are simply re-resolved next time.
   */
  private async persistMoves(reviewId: string, files: FileVersion[], outcomes: Map<string, ThreadOutcome>): Promise<void> {
    try {
      // The new `current`s point into these versions; later diffs start from them.
      for (const file of files) await this.store.writeSnapshot(file.content);
      await this.store.update(reviewId, (fresh) => {
        for (const thread of fresh.threads) {
          const outcome = outcomes.get(thread.id);
          if (!outcome?.movedFrom || JSON.stringify(thread.anchor) !== JSON.stringify(outcome.movedFrom)) continue;
          thread.anchor = outcome.resolved.anchor;
        }
      });
    } catch (err) {
      if (err instanceof GutterError && err.code === 'NOT_FOUND') return;
      process.emitWarning(`gutter: could not save re-anchored comments of review ${reviewId}: ${(err as Error).message}`);
    }
  }

  // ------------------------------------------------------------ creating

  async createThread(ctx: ReviewContext, input: CreateThreadInput): Promise<ResolvedThread> {
    const body = requireBody(input.body);
    validateRelPath(input.path);
    if (input.side !== 'old' && input.side !== 'new') throw new GutterError('INVALID', `invalid side: ${String(input.side)}`);
    const chars = 'start' in input;
    let rangeIn: (seen: FileVersion) => Range;
    if (chars) {
      const start = requireOffset(input.start, 'start');
      const end = requireOffset(input.end, 'end');
      rangeIn = (seen) => requireCharRange(seen.content, start, end);
    } else {
      const startLine = requireLine(input.startLine, 'startLine');
      const endLine = requireLine(input.endLine, 'endLine');
      if (endLine < startLine) throw new GutterError('INVALID', `endLine ${endLine} is before startLine ${startLine}`);
      rangeIn = (seen) => requireLineRange(seen.lines, startLine, endLine);
    }

    const file = await this.loadFile(ctx, input.path, input.side);
    if (!file) throw new GutterError('FILE_MISSING', `${input.path} does not exist on the ${input.side} side (or is binary/too large)`);
    const seen = input.contentHash === file.hash ? file : await this.seenVersion(input.contentHash);
    const anchor = this.anchorRange(file, seen, rangeIn(seen));
    await this.store.writeSnapshot(file.content);

    const taken = await this.allIds();
    const createdAt = now();
    const comment: Comment = { id: newId('c', taken), author: normalizeAuthor(input.author), body, createdAt };
    const thread: Thread = {
      id: newId('t', taken),
      path: input.path,
      side: input.side,
      anchor,
      status: 'open',
      createdAt,
      comments: [comment],
      ...(chars ? { granularity: 'chars' as const } : {}),
    };
    await this.store.update(ctx.record.id, (record) => {
      record.threads.push(thread);
      record.updatedAt = createdAt;
    });
    return (await this.resolveOne(thread, file, ctx.inDiff(thread.path, thread.side))).resolved;
  }

  /**
   * Anchors a range of the version the user saw. When that is not the current
   * content, the anchor is built on the seen version and resolved to the
   * current one; the original keeps what the user saw.
   */
  private anchorRange(file: FileVersion, seen: FileVersion, range: Range): Anchor {
    const seenSnapshot = makeSnapshot(seen.content, seen.hash, range);
    if (seen === file) return { original: seenSnapshot, current: seenSnapshot };

    const seenAnchor = { original: seenSnapshot, current: seenSnapshot };
    const lookup = (hash: string) => (hash === seen.hash ? seen.content : null);
    const { resolution, current } = resolveAnchor(seenAnchor, file.content, file.hash, lookup, file.lines);
    if (resolution.state === 'orphaned') throw new GutterError('CONFLICT', 'file changed since you viewed it; reload and try again');
    return { original: seenSnapshot, current };
  }

  private async seenVersion(contentHash: string): Promise<FileVersion> {
    const content = typeof contentHash === 'string' ? await this.store.readSnapshot(contentHash) : null;
    if (content === null) throw new GutterError('CONFLICT', 'file changed since you viewed it; reload and try again');
    return { content, hash: contentHash, lines: new LineIndex(content) };
  }

  private async allIds(): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const record of await this.store.list()) {
      for (const thread of record.threads) {
        ids.add(thread.id);
        for (const comment of thread.comments) ids.add(comment.id);
      }
    }
    return ids;
  }

  // ------------------------------------------------------------ finding

  async find(idOrPrefix: string): Promise<IdMatch> {
    return this.findMatching(idOrPrefix, { threads: true, comments: true });
  }

  private async findMatching(idOrPrefix: string, kinds: { threads: boolean; comments: boolean }): Promise<IdMatch> {
    const query = typeof idOrPrefix === 'string' ? idOrPrefix.trim() : '';
    if (!query) throw new GutterError('INVALID', 'id is empty');
    const wantThreads = kinds.threads && !isCommentId(query);
    const wantComments = kinds.comments && !isThreadId(query);
    const matches: (IdMatch & { id: string })[] = [];
    for (const record of await this.store.list()) {
      for (const thread of record.threads) {
        if (wantThreads && matchesIdQuery(thread.id, query)) {
          matches.push({ id: thread.id, reviewId: record.id, threadId: thread.id });
        }
        if (!wantComments) continue;
        for (const comment of thread.comments) {
          if (matchesIdQuery(comment.id, query)) {
            matches.push({ id: comment.id, reviewId: record.id, threadId: thread.id, commentId: comment.id });
          }
        }
      }
    }
    const kind = wantThreads && wantComments ? 'thread or comment' : wantThreads ? 'thread' : 'comment';
    const exact = matches.find((match) => match.id === query);
    const picked = exact ?? matches[0];
    if (!picked) throw new GutterError('NOT_FOUND', `no ${kind} matches "${query}"`);
    if (!exact && matches.length > 1) {
      const ids = [...new Set(matches.map((match) => match.id))].sort().join(', ');
      throw new GutterError('AMBIGUOUS', `"${query}" matches several: ${ids}`);
    }
    const { id: _id, ...match } = picked;
    return match;
  }

  // ------------------------------------------------------------ mutating

  private async mutateThread(threadIdOrPrefix: string, mutate: (thread: Thread) => void): Promise<{ reviewId: string; threadId: string }> {
    const { reviewId, threadId } = await this.findMatching(threadIdOrPrefix, { threads: true, comments: false });
    await this.store.update(reviewId, (record) => {
      const thread = record.threads.find((t) => t.id === threadId);
      if (!thread) throw new GutterError('NOT_FOUND', `thread ${threadId} was deleted`);
      mutate(thread);
      record.updatedAt = now();
    });
    return { reviewId, threadId };
  }

  async reply(threadId: string, input: { body: string; author: string }): Promise<{ reviewId: string; threadId: string }> {
    const body = requireBody(input.body);
    const taken = await this.allIds();
    const comment: Comment = { id: newId('c', taken), author: normalizeAuthor(input.author), body, createdAt: now() };
    return this.mutateThread(threadId, (thread) => {
      thread.comments.push(comment);
    });
  }

  async setStatus(threadId: string, status: ThreadStatus, author: string): Promise<{ reviewId: string; threadId: string }> {
    if (status !== 'open' && status !== 'resolved') throw new GutterError('INVALID', `invalid status: ${String(status)}`);
    return this.mutateThread(threadId, (thread) => {
      thread.status = status;
      if (status === 'resolved') {
        thread.resolvedAt = now();
        thread.resolvedBy = normalizeAuthor(author);
      } else {
        delete thread.resolvedAt;
        delete thread.resolvedBy;
      }
    });
  }

  async editComment(commentId: string, body: string): Promise<{ reviewId: string; threadId: string }> {
    const newBody = requireBody(body);
    const found = await this.findMatching(commentId, { threads: false, comments: true });
    await this.store.update(found.reviewId, (record) => {
      const comment = record.threads.find((t) => t.id === found.threadId)?.comments.find((c) => c.id === found.commentId);
      if (!comment) throw new GutterError('NOT_FOUND', `comment ${found.commentId} was deleted`);
      comment.body = newBody;
      comment.updatedAt = now();
      record.updatedAt = comment.updatedAt;
    });
    return { reviewId: found.reviewId, threadId: found.threadId };
  }

  async deleteComment(commentId: string): Promise<{ reviewId: string; deletedThread: boolean }> {
    const found = await this.findMatching(commentId, { threads: false, comments: true });
    let deletedThread = false;
    await this.store.update(found.reviewId, (record) => {
      const thread = record.threads.find((t) => t.id === found.threadId);
      if (!thread?.comments.some((c) => c.id === found.commentId)) {
        throw new GutterError('NOT_FOUND', `comment ${found.commentId} was deleted`);
      }
      deletedThread = thread.comments[0]!.id === found.commentId;
      if (deletedThread) record.threads = record.threads.filter((t) => t.id !== thread.id);
      else thread.comments = thread.comments.filter((c) => c.id !== found.commentId);
      record.updatedAt = now();
    });
    return { reviewId: found.reviewId, deletedThread };
  }

  async deleteThread(threadId: string): Promise<{ reviewId: string }> {
    const found = await this.findMatching(threadId, { threads: true, comments: false });
    await this.store.update(found.reviewId, (record) => {
      if (!record.threads.some((t) => t.id === found.threadId)) {
        throw new GutterError('NOT_FOUND', `thread ${found.threadId} was deleted`);
      }
      record.threads = record.threads.filter((t) => t.id !== found.threadId);
      record.updatedAt = now();
    });
    return { reviewId: found.reviewId };
  }
}

export function createCommentService(store: ReviewStore): CommentService {
  return new LocalCommentService(store);
}
