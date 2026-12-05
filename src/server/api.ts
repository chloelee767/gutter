import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, isAbsolute, join } from 'node:path';
import { defaultAuthor } from '../core/author.js';
import { GutterError, type CommentService, type CreateThreadInput, type LspHub } from '../core/contracts.js';
import { packageVersion } from '../core/package-root.js';
import type { GutterReviewService } from '../core/review.js';
import { parseOpenChoice, validateTarget } from '../core/targets.js';
import type { LspRequest, ReviewView, Side, ThreadStatus } from '../shared/types.js';
import type { EventHub } from './events.js';
import { optionalString, readJsonBody, requireBoolean, requireInteger, requireString, requireText, sendJson } from './http.js';
import { mimeType } from './mime.js';

export const FILE_BODY_LIMIT = 200 * 1024 * 1024;

export interface ApiContext {
  reviews: GutterReviewService;
  comments: CommentService;
  hub: LspHub;
  events: EventHub;
}

interface Request {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: string[];
  ctx: ApiContext;
}

type Handler = (request: Request) => Promise<unknown> | unknown;

interface Route {
  method: string;
  pattern: RegExp;
  handler: Handler;
}

const ID = '([A-Za-z0-9_-]+)';

const MAX_INPUT_LENGTH = 4096;

/** The trash can hold several copies of one review id (deleted, reopened, deleted again); the page shows one row per id. */
function newestPerReview<T extends { id: string; deletedAt: string }>(trashed: T[]): T[] {
  const newest = new Map<string, T>();
  for (const entry of trashed) {
    const seen = newest.get(entry.id);
    if (!seen || entry.deletedAt > seen.deletedAt) newest.set(entry.id, entry);
  }
  return [...newest.values()];
}

function requireInput(body: Record<string, unknown>): string {
  const input = requireString(body.input, 'input');
  if (input.length > MAX_INPUT_LENGTH) throw new GutterError('INVALID', `"input" is longer than ${MAX_INPUT_LENGTH} characters`);
  return input;
}

function query(url: URL, name: string): string {
  const value = url.searchParams.get(name);
  if (!value) throw new GutterError('INVALID', `missing ?${name}=`);
  return value;
}

function authorFrom(body: Record<string, unknown>): string {
  return optionalString(body.author, 'author')?.trim() || defaultAuthor();
}

/** Says which files have a language server, and starts the review's servers early so indexing overlaps with reading. */
function withLsp(ctx: ApiContext, view: ReviewView): ReviewView {
  view.lspFiles = ctx.hub.lspFiles();
  if (!view.features.diff) return view;
  try {
    const languages = new Set<string>();
    for (const file of view.files) {
      if (file.status === 'deleted') continue;
      const id = ctx.hub.languageFor(join(view.headRoot, file.path));
      if (id) languages.add(id);
    }
    if (languages.size > 0) ctx.hub.warm(view.headRoot, [...languages]);
  } catch (err) {
    console.error('gutter: could not start language servers:', err);
  }
  return view;
}

/** Exactly one of `{startLine, endLine}` (lines) or `{start, end}` (chars). */
function threadRange(body: Record<string, unknown>): { startLine: number; endLine: number } | { start: number; end: number } {
  const lines = body.startLine !== undefined || body.endLine !== undefined;
  const chars = body.start !== undefined || body.end !== undefined;
  if (lines === chars) throw new GutterError('INVALID', 'give either "startLine"/"endLine" or "start"/"end"');
  if (lines) return { startLine: requireInteger(body.startLine, 'startLine'), endLine: requireInteger(body.endLine, 'endLine') };
  return { start: requireInteger(body.start, 'start'), end: requireInteger(body.end, 'end') };
}

const ASSET_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);

async function sendAsset({ res, params, url, ctx }: Request): Promise<undefined> {
  const path = query(url, 'path');
  const extension = extname(path).toLowerCase();
  if (!ASSET_EXTENSIONS.has(extension)) throw new GutterError('INVALID', `not an image: ${path}`);
  const data = await ctx.reviews.readAsset(params[0]!, path);
  res.writeHead(200, {
    'Content-Type': mimeType(path),
    'Content-Length': data.length,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    // An SVG opened directly must not run scripts with the API's origin.
    ...(extension === '.svg' ? { 'Content-Security-Policy': 'sandbox' } : {}),
  });
  res.end(data);
  return undefined;
}

async function threadMutation(ctx: ApiContext, result: Promise<{ reviewId: string; threadId: string }>) {
  const { reviewId, threadId } = await result;
  ctx.events.threadsChanged(reviewId);
  const reviewCtx = await ctx.reviews.context(reviewId);
  return ctx.comments.resolveThread(reviewCtx, threadId);
}

const routes: Route[] = [
  { method: 'GET', pattern: /^\/api\/health$/, handler: () => ({ ok: true, version: packageVersion, pid: process.pid }) },
  { method: 'GET', pattern: /^\/api\/me$/, handler: () => ({ name: defaultAuthor() }) },
  { method: 'GET', pattern: /^\/api\/reviews$/, handler: ({ ctx }) => ctx.reviews.list() },
  {
    method: 'POST',
    pattern: /^\/api\/reviews$/,
    handler: async ({ req, ctx }) => {
      const body = await readJsonBody(req);
      const repoRoot = requireString(body.repoRoot, 'repoRoot');
      if (!isAbsolute(repoRoot)) throw new GutterError('INVALID', 'repoRoot must be an absolute path');
      return { id: await ctx.reviews.register(repoRoot, validateTarget(body.target)) };
    },
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/api/reviews/${ID}$`),
    handler: async ({ params, ctx }) => withLsp(ctx, await ctx.reviews.view(params[0]!)),
  },
  {
    method: 'DELETE',
    pattern: new RegExp(`^/api/reviews/${ID}$`),
    handler: async ({ params, ctx }) => {
      await ctx.reviews.deleteReview(params[0]!);
      return { ok: true };
    },
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/api/reviews/${ID}/refresh$`),
    handler: async ({ params, ctx }) => withLsp(ctx, await ctx.reviews.view(params[0]!, { refresh: true })),
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/api/reviews/${ID}/file$`),
    handler: ({ params, url, ctx }) => ctx.reviews.fileDiff(params[0]!, query(url, 'path')),
  },
  {
    method: 'PUT',
    pattern: new RegExp(`^/api/reviews/${ID}/file$`),
    handler: async ({ req, params, ctx }) => {
      const body = await readJsonBody(req, FILE_BODY_LIMIT);
      return ctx.reviews.saveFile(
        params[0]!,
        requireString(body.path, 'path'),
        requireText(body.content, 'content'),
        requireText(body.baseHash ?? '', 'baseHash'),
      );
    },
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/api/reviews/${ID}/files/all$`),
    handler: async ({ params, ctx }) => ({ paths: await ctx.reviews.allFiles(params[0]!) }),
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/api/reviews/${ID}/permalink$`),
    handler: ({ params, url, ctx }) => {
      const side = query(url, 'side');
      if (side !== 'old' && side !== 'new') throw new GutterError('INVALID', '"side" must be "old" or "new"');
      return ctx.reviews.permalink(params[0]!, {
        path: query(url, 'path'),
        side,
        startLine: requireInteger(Number(query(url, 'startLine')), 'startLine'),
        endLine: requireInteger(Number(query(url, 'endLine')), 'endLine'),
      });
    },
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/api/reviews/${ID}/tree$`),
    handler: ({ params, url, ctx }) => ctx.reviews.listTree(params[0]!, url.searchParams.get('dir') ?? ''),
  },
  { method: 'GET', pattern: new RegExp(`^/api/reviews/${ID}/asset$`), handler: sendAsset },
  {
    method: 'POST',
    pattern: /^\/api\/inspect$/,
    handler: async ({ req, ctx }) => ctx.reviews.inspectInput(requireInput(await readJsonBody(req))),
  },
  {
    method: 'POST',
    pattern: /^\/api\/open$/,
    handler: async ({ req, ctx }) => {
      const body = await readJsonBody(req);
      return ctx.reviews.openInput(requireInput(body), parseOpenChoice(body.choice));
    },
  },
  { method: 'GET', pattern: /^\/api\/trash$/, handler: async ({ ctx }) => newestPerReview(await ctx.reviews.listTrash()) },
  {
    method: 'POST',
    pattern: new RegExp(`^/api/trash/${ID}/restore$`),
    handler: async ({ params, ctx }) => {
      await ctx.reviews.restoreReview(params[0]!);
      return { ok: true };
    },
  },
  {
    method: 'DELETE',
    pattern: new RegExp(`^/api/trash/${ID}$`),
    handler: async ({ params, ctx }) => {
      await ctx.reviews.purgeReview(params[0]!);
      return { ok: true };
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/fs$/,
    handler: async ({ url, ctx }) => {
      const reviewId = query(url, 'review');
      const opened = await ctx.reviews.openFile(reviewId, query(url, 'path'), (abs) => ctx.hub.isAllowed(reviewId, abs));
      if (opened.relPath !== null && !(await ctx.reviews.isGit(reviewId))) {
        ctx.events.fileServed(await ctx.reviews.headRootOf(reviewId), opened.relPath);
      }
      return opened;
    },
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/api/reviews/${ID}/threads$`),
    handler: async ({ req, params, ctx }) => {
      const body = await readJsonBody(req);
      const input: CreateThreadInput = {
        path: requireString(body.path, 'path'),
        side: requireString(body.side, 'side') as Side,
        contentHash: requireString(body.contentHash, 'contentHash'),
        body: requireString(body.body, 'body'),
        author: authorFrom(body),
        ...threadRange(body),
      };
      const reviewCtx = await ctx.reviews.context(params[0]!);
      const thread = await ctx.comments.createThread(reviewCtx, input);
      ctx.events.threadsChanged(params[0]!);
      return thread;
    },
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/api/threads/${ID}/replies$`),
    handler: async ({ req, params, ctx }) => {
      const body = await readJsonBody(req);
      return threadMutation(ctx, ctx.comments.reply(params[0]!, { body: requireString(body.body, 'body'), author: authorFrom(body) }));
    },
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/api/threads/${ID}/status$`),
    handler: async ({ req, params, ctx }) => {
      const body = await readJsonBody(req);
      const status = requireString(body.status, 'status') as ThreadStatus;
      return threadMutation(ctx, ctx.comments.setStatus(params[0]!, status, authorFrom(body)));
    },
  },
  {
    method: 'PATCH',
    pattern: new RegExp(`^/api/comments/${ID}$`),
    handler: async ({ req, params, ctx }) => {
      const body = await readJsonBody(req);
      return threadMutation(ctx, ctx.comments.editComment(params[0]!, requireString(body.body, 'body')));
    },
  },
  {
    method: 'DELETE',
    pattern: new RegExp(`^/api/comments/${ID}$`),
    handler: async ({ params, ctx }) => {
      const { reviewId, deletedThread } = await ctx.comments.deleteComment(params[0]!);
      ctx.events.threadsChanged(reviewId);
      return { deletedThread };
    },
  },
  {
    method: 'DELETE',
    pattern: new RegExp(`^/api/threads/${ID}$`),
    handler: async ({ params, ctx }) => {
      const { reviewId } = await ctx.comments.deleteThread(params[0]!);
      ctx.events.threadsChanged(reviewId);
      return { ok: true };
    },
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/api/reviews/${ID}/viewed$`),
    handler: async ({ req, params, ctx }) => {
      const body = await readJsonBody(req);
      const hash = optionalString(body.hash, 'hash') ?? '';
      await ctx.reviews.setViewed(params[0]!, requireString(body.path, 'path'), requireBoolean(body.viewed, 'viewed'), hash);
      return { ok: true };
    },
  },
  {
    method: 'POST',
    pattern: new RegExp(`^/api/reviews/${ID}/lsp$`),
    handler: async ({ req, params, ctx }) => {
      const reviewId = params[0]!;
      const body = await readJsonBody(req, FILE_BODY_LIMIT);
      const request: LspRequest = {
        method: requireString(body.method, 'method'),
        params: body.params ?? null,
        ...(optionalString(body.languageId, 'languageId') ? { languageId: body.languageId as string } : {}),
      };
      const policy = await ctx.reviews.readPolicy(reviewId);
      const allowRead = (abs: string) => policy.isReadable(abs) || ctx.hub.isAllowed(reviewId, abs);
      return ctx.hub.request({ reviewId, headRoot: policy.headRoot, allowRead }, request);
    },
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/api/reviews/${ID}/lsp/status$`),
    handler: async ({ params, ctx }) => ctx.hub.status(await ctx.reviews.headRootOf(params[0]!)),
  },
  {
    method: 'GET',
    pattern: new RegExp(`^/api/reviews/${ID}/events$`),
    handler: async ({ params, res, ctx }) => {
      await ctx.events.subscribe(params[0]!, res);
      return undefined;
    },
  },
];

export async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL, ctx: ApiContext): Promise<void> {
  const pathMatches = routes.filter((route) => route.pattern.test(url.pathname));
  if (pathMatches.length === 0) throw new GutterError('NOT_FOUND', `no such endpoint: ${url.pathname}`);
  const method = req.method === 'HEAD' ? 'GET' : req.method;
  const route = pathMatches.find((r) => r.method === method);
  if (!route) {
    res.writeHead(405, { Allow: pathMatches.map((r) => r.method).join(', ') });
    res.end();
    return;
  }
  const params = route.pattern.exec(url.pathname)!.slice(1);
  const result = await route.handler({ req, res, url, params, ctx });
  if (result !== undefined) sendJson(res, 200, result);
}
