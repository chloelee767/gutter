import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLspHub } from '../lsp/hub.js';
import { sha256Hex } from '../core/hash.js';
import { gitSync, initRepo, isolateGitConfig, tempDir, writeFiles } from '../core/test-repo.js';
import type { FileDiff, OpenedFile, Permalink, ResolvedThread, ReviewSummary, ReviewView, TreeListing } from '../shared/types.js';
import { startServer, type RunningServer } from './index.js';
import { createCoreServices, type CoreServices } from './services.js';

beforeAll(() => isolateGitConfig());

let dir: string;
let repo: string;
let services: CoreServices;
let server: RunningServer;
let reviewId: string;

beforeEach(async () => {
  dir = tempDir('gutter-server-');
  repo = join(dir, 'repo');
  mkdirSync(repo);
  initRepo(repo, { 'main.go': 'package main\n\nfunc main() {}\n', 'notes.txt': 'one\ntwo\nthree\n' });
  writeFiles(repo, { 'main.go': 'package main\n\nfunc main() { println("hi") }\n' });

  const webDir = join(dir, 'web');
  mkdirSync(join(webDir, 'assets'), { recursive: true });
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>gutter</title>');
  writeFileSync(join(webDir, 'assets', 'app.js'), 'console.log(1)');

  services = createCoreServices({ home: join(dir, 'home') });
  const hub = createLspHub({ home: services.home, log: () => {} });
  server = await startServer({ ...services, hub }, { port: 0, webDir, recordPollMs: 50, watch: { debounceMs: 50 } });
  reviewId = await services.reviews.register(repo, { kind: 'local', base: 'HEAD', mergeBase: false });
});

afterEach(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

function api(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.method && init.method !== 'GET') headers.set('X-Gutter', '1');
  if (init.body) headers.set('Content-Type', 'application/json');
  return fetch(server.url + path, { ...init, headers });
}

async function json<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await api(path, init);
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as T;
}

function send<T>(method: string, path: string, body: unknown): Promise<T> {
  return json<T>(path, { method, body: JSON.stringify(body) });
}

function rawGet(path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: server.port, path, headers }, (res) => {
      res.resume();
      resolve(res.statusCode!);
    });
    req.on('error', reject);
    req.end();
  });
}

/** Opens an SSE stream; `next()` resolves with the next named event. */
async function openEvents(path: string) {
  const controller = new AbortController();
  const res = await fetch(server.url + path, { signal: controller.signal });
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  async function next(type: string, timeoutMs = 5000): Promise<unknown> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const match = new RegExp(`event: ${type}\\ndata: (.*)\\n\\n`).exec(buffer);
      if (match) {
        buffer = buffer.slice(match.index + match[0].length);
        return JSON.parse(match[1]!);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`no ${type} event received; got: ${buffer}`);
      const chunk = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no ${type} event received; got: ${buffer}`)), remaining)),
      ]);
      if (chunk.done) throw new Error('stream closed');
      buffer += decoder.decode(chunk.value);
    }
  }

  /** Next `files` event that includes `path`; fs.watch may report other batches first (e.g. under load). */
  async function nextFilesWith(path: string): Promise<{ type: 'files'; paths: string[] }> {
    for (;;) {
      const event = (await next('files')) as { type: 'files'; paths: string[] };
      if (event.paths.includes(path)) return event;
    }
  }

  return { next, nextFilesWith, close: () => controller.abort() };
}

describe('security checks', () => {
  it('rejects a foreign Host header', async () => {
    expect(await rawGet('/api/health', { Host: `evil.example:${server.port}` })).toBe(403);
    expect(await rawGet('/api/health', { Host: `localhost:${server.port}` })).toBe(200);
    expect(await rawGet('/api/health', { Host: `127.0.0.1:${server.port}` })).toBe(200);
  });

  it('requires X-Gutter on non-GET requests', async () => {
    const res = await fetch(`${server.url}/api/reviews/${reviewId}/viewed`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: { code: 'INVALID', message: 'missing X-Gutter: 1 header' } });
  });

  it('refuses cross-site browser requests to the API', async () => {
    expect(await rawGet('/api/reviews', { Host: `127.0.0.1:${server.port}`, 'Sec-Fetch-Site': 'cross-site' })).toBe(403);
    expect(await rawGet('/api/reviews', { Host: `127.0.0.1:${server.port}`, 'Sec-Fetch-Site': 'same-site' })).toBe(403);
    expect(await rawGet('/api/reviews', { Host: `127.0.0.1:${server.port}`, 'Sec-Fetch-Site': 'same-origin' })).toBe(200);
    expect(await rawGet('/api/reviews', { Host: `127.0.0.1:${server.port}`, 'Sec-Fetch-Site': 'none' })).toBe(200);
  });

  it('limits request bodies', async () => {
    const res = await api(`/api/reviews/${reviewId}/viewed`, { method: 'POST', body: JSON.stringify({ path: 'x'.repeat(2 * 1024 * 1024) }) });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe('request body too large');
  });
});

describe('static files', () => {
  it('serves the SPA for / and /r/*, assets, and 404s otherwise', async () => {
    const index = await api('/');
    expect(index.headers.get('cache-control')).toBe('no-cache');
    expect(await index.text()).toContain('<title>gutter</title>');
    const spaRoute = await api(`/r/${reviewId}`);
    expect(spaRoute.headers.get('cache-control')).toBe('no-cache');
    expect(await spaRoute.text()).toContain('<title>gutter</title>');
    const asset = await api('/assets/app.js');
    expect(asset.headers.get('cache-control')).toContain('immutable');
    expect(await asset.text()).toBe('console.log(1)');
    expect((await api('/assets/../../repo/main.go')).status).toBe(404);
  });

  it('GET /nonsense/path -> 404 with the SPA index html (it shows the not-found page)', async () => {
    const res = await api('/nonsense/path');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toContain('<title>gutter</title>');
  });

  it('GET /missing.js -> 404 text', async () => {
    const res = await api('/missing.js');
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('not found\n');
  });

  it('GET /assets/missing -> 404 text', async () => {
    const res = await api('/assets/missing');
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('not found\n');
  });

  it('GET /r/<id> -> 200 index', async () => {
    const res = await api(`/r/${reviewId}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<title>gutter</title>');
  });

  it('answers unknown API paths with a JSON 404', async () => {
    const res = await api('/api/nope');
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe('NOT_FOUND');
  });
});

describe('reviews API', () => {
  it('reports health and the current user', async () => {
    expect(await json('/api/health')).toMatchObject({ ok: true, pid: process.pid });
    expect(await json<{ name: string }>('/api/me')).toHaveProperty('name');
  });

  it('registers and lists reviews', async () => {
    const { id } = await send<{ id: string }>('POST', '/api/reviews', { repoRoot: repo, target: { kind: 'local', base: 'HEAD', mergeBase: false } });
    expect(id).toBe(reviewId);
    const list = await json<ReviewSummary[]>('/api/reviews');
    expect(list).toMatchObject([{ id: reviewId, repoName: 'repo', openThreads: 0 }]);

    const bad = await api('/api/reviews', { method: 'POST', body: JSON.stringify({ repoRoot: dir, target: { kind: 'local', base: 'HEAD' } }) });
    expect(bad.status).toBe(400);
  });

  it('deletes reviews', async () => {
    expect((await api(`/api/reviews/${reviewId}`, { method: 'DELETE' })).status).toBe(200);
    expect(await json<ReviewSummary[]>('/api/reviews')).toEqual([]);
    expect((await api(`/api/reviews/${reviewId}`, { method: 'DELETE' })).status).toBe(404);
  });

  it('returns the review view, file diffs and all files', async () => {
    const view = await json<ReviewView>(`/api/reviews/${reviewId}`);
    expect(view.files.map((f) => f.path)).toEqual(['main.go']);
    expect(view.lspFiles?.extensions).toContain('.go');
    expect(view.lspFiles?.filenames).toContain('go.mod');
    const diff = await json<FileDiff>(`/api/reviews/${reviewId}/file?path=main.go`);
    expect(diff).toMatchObject({ status: 'modified', languageId: 'go', new: { content: 'package main\n\nfunc main() { println("hi") }\n' } });
    expect(await json(`/api/reviews/${reviewId}/files/all`)).toEqual({ paths: ['main.go', 'notes.txt'] });
    expect((await api('/api/reviews/0000000000000000')).status).toBe(404);
    expect((await api(`/api/reviews/${reviewId}/file?path=..%2Fx`)).status).toBe(400);
    expect((await api(`/api/reviews/${reviewId}/refresh`, { method: 'POST' })).status).toBe(200);
  });

  it('serves GitHub permalinks and refuses when there is no GitHub remote', async () => {
    const link = (path: string) => `/api/reviews/${reviewId}/permalink?path=${path}&side=new&startLine=1&endLine=2`;
    expect((await api(link('notes.txt'))).status).toBe(503);

    gitSync(repo, 'remote', 'add', 'origin', 'git@github.com:acme/widget.git');
    gitSync(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    const sha = gitSync(repo, 'rev-parse', 'HEAD');
    expect(await json<Permalink>(link('notes.txt'))).toEqual({ url: `https://github.com/acme/widget/blob/${sha}/notes.txt#L1-L2`, exact: true });
    expect(await json<Permalink>(link('main.go'))).toMatchObject({ exact: false, url: `https://github.com/acme/widget/blob/${sha}/main.go#L1-L2` });
    expect((await api(`/api/reviews/${reviewId}/permalink?path=notes.txt&side=middle&startLine=1&endLine=2`)).status).toBe(400);
    expect((await api(`/api/reviews/${reviewId}/permalink?path=notes.txt&side=new&startLine=x&endLine=2`)).status).toBe(400);
  });

  it('saves files with conflict detection', async () => {
    const diff = await json<FileDiff>(`/api/reviews/${reviewId}/file?path=notes.txt`);
    const saved = await send<{ hash: string }>('PUT', `/api/reviews/${reviewId}/file`, { path: 'notes.txt', content: 'edited\n', baseHash: diff.new.hash });
    expect(saved.hash).toBe(sha256Hex('edited\n'));
    const conflict = await api(`/api/reviews/${reviewId}/file`, {
      method: 'PUT',
      body: JSON.stringify({ path: 'notes.txt', content: 'again\n', baseHash: diff.new.hash }),
    });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe('CONFLICT');
  });

  it('opens files through the allowlist', async () => {
    const opened = await json<OpenedFile>(`/api/fs?review=${reviewId}&path=${encodeURIComponent(join(repo, 'notes.txt'))}`);
    expect(opened).toMatchObject({ relPath: 'notes.txt', editable: true });
    writeFileSync(join(dir, 'outside.txt'), 'x\n');
    const denied = await api(`/api/fs?review=${reviewId}&path=${encodeURIComponent(join(dir, 'outside.txt'))}`);
    expect(denied.status).toBe(400);
  });

  it('marks files viewed', async () => {
    const view = await json<ReviewView>(`/api/reviews/${reviewId}`);
    await send('POST', `/api/reviews/${reviewId}/viewed`, { path: 'main.go', viewed: true, hash: view.files[0]!.newHash });
    expect((await json<ReviewView>(`/api/reviews/${reviewId}`)).files[0]!.viewed).toBe(true);
  });

  it('answers LSP status and requests', async () => {
    expect(Array.isArray(await json(`/api/reviews/${reviewId}/lsp/status`))).toBe(true);
    const res = await api(`/api/reviews/${reviewId}/lsp`, {
      method: 'POST',
      body: JSON.stringify({
        method: 'textDocument/hover',
        params: { textDocument: { uri: `file://${join(repo, 'main.go')}` }, position: { line: 2, character: 6 } },
      }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toHaveProperty('result');
  });
});

describe('comments API', () => {
  async function createThread(): Promise<ResolvedThread> {
    const diff = await json<FileDiff>(`/api/reviews/${reviewId}/file?path=main.go`);
    return send<ResolvedThread>('POST', `/api/reviews/${reviewId}/threads`, {
      path: 'main.go',
      side: 'new',
      startLine: 3,
      endLine: 3,
      contentHash: diff.new.hash,
      body: 'Why print?',
      author: 'alice',
    });
  }

  it('creates, replies to, resolves, edits and deletes threads', async () => {
    const thread = await createThread();
    expect(thread).toMatchObject({ path: 'main.go', side: 'new', status: 'open', resolution: { state: 'anchored', startLine: 3, endLine: 3 } });
    expect(thread.comments).toMatchObject([{ author: 'alice', body: 'Why print?' }]);

    const replied = await send<ResolvedThread>('POST', `/api/threads/${thread.id}/replies`, { body: 'Debugging', author: 'bob' });
    expect(replied.comments.map((c) => c.author)).toEqual(['alice', 'bob']);

    const resolved = await send<ResolvedThread>('POST', `/api/threads/${thread.id}/status`, { status: 'resolved', author: 'alice' });
    expect(resolved).toMatchObject({ status: 'resolved', resolvedBy: 'alice' });

    const edited = await send<ResolvedThread>('PATCH', `/api/comments/${replied.comments[1]!.id}`, { body: 'Debugging only' });
    expect(edited.comments[1]!.body).toBe('Debugging only');

    expect(await json(`/api/comments/${replied.comments[1]!.id}`, { method: 'DELETE' })).toEqual({ deletedThread: false });
    expect(await json(`/api/threads/${thread.id}`, { method: 'DELETE' })).toEqual({ ok: true });
    expect((await json<ReviewView>(`/api/reviews/${reviewId}`)).threads).toEqual([]);
  });

  it('rejects comments outside the file', async () => {
    const diff = await json<FileDiff>(`/api/reviews/${reviewId}/file?path=main.go`);
    const res = await api(`/api/reviews/${reviewId}/threads`, {
      method: 'POST',
      body: JSON.stringify({ path: 'main.go', side: 'new', startLine: 99, endLine: 99, contentHash: diff.new.hash, body: 'x' }),
    });
    expect(res.status).toBe(400);
  });
});

describe('files review', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3]);
  let folder: string;
  let filesId: string;

  beforeEach(async () => {
    folder = join(dir, 'my notes');
    writeFiles(folder, { 'plan.md': '# Plan\n\nShip **it** soon.\n', 'docs/a.md': 'a\n', 'a.txt': 'text\n', 'img/logo.svg': '<svg/>' });
    writeFileSync(join(folder, 'img', 'a.png'), png);
    writeFileSync(join(dir, 'secret.png'), png);
    symlinkSync(join(dir, 'secret.png'), join(folder, 'link.png'));
    ({ id: filesId } = await send<{ id: string }>('POST', '/api/reviews', { repoRoot: folder, target: { kind: 'files' } }));
  });

  async function openPlan(): Promise<OpenedFile> {
    return json<OpenedFile>(`/api/fs?review=${filesId}&path=${encodeURIComponent(join(folder, 'plan.md'))}`);
  }

  it('has no diff features', async () => {
    const view = await json<ReviewView>(`/api/reviews/${filesId}`);
    expect(view).toMatchObject({ target: { kind: 'files' }, files: [], features: { diff: false, viewed: false, git: false } });
    expect((await api(`/api/reviews/${filesId}/file?path=plan.md`)).status).toBe(400);
  });

  it('lists the tree lazily', async () => {
    expect(await json<TreeListing>(`/api/reviews/${filesId}/tree?dir=`)).toEqual({
      dir: '',
      truncated: false,
      entries: [
        { name: 'docs', path: 'docs', kind: 'dir' },
        { name: 'img', path: 'img', kind: 'dir' },
        { name: 'a.txt', path: 'a.txt', kind: 'file' },
        { name: 'plan.md', path: 'plan.md', kind: 'file' },
      ],
    });
    expect((await json<TreeListing>(`/api/reviews/${filesId}/tree?dir=docs`)).entries).toEqual([{ name: 'a.md', path: 'docs/a.md', kind: 'file' }]);
    expect((await api(`/api/reviews/${filesId}/tree?dir=plan.md`)).status).toBe(400);
    expect((await api(`/api/reviews/${filesId}/tree?dir=..%2Fx`)).status).toBe(400);
    expect((await api(`/api/reviews/${filesId}/tree?dir=nope`)).status).toBe(404);
  });

  it('serves image assets under the root only', async () => {
    const res = await api(`/api/reviews/${filesId}/asset?path=img/a.png`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await res.arrayBuffer())).toEqual(png);

    const svg = await api(`/api/reviews/${filesId}/asset?path=img/logo.svg`);
    expect(svg.headers.get('content-type')).toBe('image/svg+xml');
    expect(svg.headers.get('content-security-policy')).toBe('sandbox');

    expect((await api(`/api/reviews/${filesId}/asset?path=link.png`)).status).toBe(400);
    expect((await api(`/api/reviews/${filesId}/asset?path=..%2Fsecret.png`)).status).toBe(400);
    const text = await api(`/api/reviews/${filesId}/asset?path=a.txt`);
    expect(text.status).toBe(400);
    expect((await text.json()).error.code).toBe('INVALID');
    const missing = await api(`/api/reviews/${filesId}/asset?path=img/nope.png`);
    expect(missing.status).toBe(404);
    expect((await missing.json()).error.code).toBe('FILE_MISSING');
  });

  it('refuses an asset reached through a symlink into .git', async () => {
    mkdirSync(join(folder, '.git'));
    writeFileSync(join(folder, '.git', 'x.png'), png);
    symlinkSync(join(folder, '.git', 'x.png'), join(folder, 'img', 'g.png'));
    expect((await api(`/api/reviews/${filesId}/asset?path=img/g.png`)).status).toBe(400);
    expect((await api(`/api/reviews/${filesId}/asset?path=.git%2Fx.png`)).status).toBe(400);
  });

  it('creates char-range threads', async () => {
    const opened = await openPlan();
    const start = opened.content.indexOf('**it**');
    const thread = await send<ResolvedThread>('POST', `/api/reviews/${filesId}/threads`, {
      path: 'plan.md',
      side: 'new',
      start,
      end: start + '**it**'.length,
      contentHash: opened.hash,
      body: 'What is it?',
    });
    expect(thread).toMatchObject({ granularity: 'chars', resolution: { state: 'anchored', start, end: start + 6, startLine: 3, endLine: 3 } });
  });

  it('rejects a thread with both or neither ranges', async () => {
    const opened = await openPlan();
    const base = { path: 'plan.md', side: 'new', contentHash: opened.hash, body: 'x' };
    for (const range of [{ start: 0, end: 1, startLine: 1, endLine: 1 }, {}, { start: 0, endLine: 1 }]) {
      const res = await api(`/api/reviews/${filesId}/threads`, { method: 'POST', body: JSON.stringify({ ...base, ...range }) });
      expect(res.status, JSON.stringify(range)).toBe(400);
    }
  });

  it('opens and saves files', async () => {
    const opened = await openPlan();
    expect(opened).toMatchObject({ relPath: 'plan.md', inReview: true, editable: true });
    await send('PUT', `/api/reviews/${filesId}/file`, { path: 'plan.md', content: 'edited\n', baseHash: opened.hash });
    expect((await openPlan()).content).toBe('edited\n');
  });

  it('sends files events', async () => {
    const events = await openEvents(`/api/reviews/${filesId}/events`);
    try {
      await new Promise((r) => setTimeout(r, 200)); // let the watcher start
      writeFileSync(join(folder, 'docs', 'a.md'), 'changed\n');
      expect(await events.nextFilesWith('docs/a.md')).toEqual({ type: 'files', paths: ['docs/a.md'] });
    } finally {
      events.close();
    }
  });
});

describe('events', () => {
  it('sends threads events for store changes from any process', async () => {
    const events = await openEvents(`/api/reviews/${reviewId}/events`);
    try {
      const ctx = await services.reviews.context(reviewId);
      const diff = await services.reviews.fileDiff(reviewId, 'main.go');
      // Written straight to the store, as the CLI does.
      await services.comments.createThread(ctx, {
        path: 'main.go',
        side: 'new',
        startLine: 1,
        endLine: 1,
        contentHash: diff.new.hash!,
        body: 'from the CLI',
        author: 'agent',
      });
      expect(await events.next('threads')).toEqual({ type: 'threads' });
    } finally {
      events.close();
    }
  });

  it('sends files events for changes under the head root', async () => {
    const events = await openEvents(`/api/reviews/${reviewId}/events`);
    try {
      await new Promise((r) => setTimeout(r, 200)); // let the watcher start
      writeFileSync(join(repo, 'notes.txt'), 'changed\n');
      expect(await events.nextFilesWith('notes.txt')).toEqual({ type: 'files', paths: ['notes.txt'] });
    } finally {
      events.close();
    }
  });

  it('404s for an unknown review', async () => {
    expect((await api('/api/reviews/0000000000000000/events')).status).toBe(404);
  });
});

describe('inspect and open', () => {
  it('requires X-Gutter on POST /api/inspect', async () => {
    const res = await fetch(`${server.url}/api/inspect`, { method: 'POST', body: JSON.stringify({ input: repo }) });
    expect(res.status).toBe(403);
  });

  it('inspects a path', async () => {
    const inspection = await send<{ kind: string; git: { repoRoot: string } }>('POST', '/api/inspect', { input: repo });
    expect(inspection.kind).toBe('path');
    expect(inspection.git.repoRoot).toBe(repo);
  });

  it('400s for an input that is neither a PR URL nor an absolute path', async () => {
    const res = await api('/api/inspect', { method: 'POST', body: JSON.stringify({ input: 'foo' }) });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INVALID');
  });

  it('opens a path as a files review', async () => {
    const opened = await send<{ id: string; path: string; restored: boolean }>('POST', '/api/open', { input: repo, choice: { mode: 'files' } });
    expect(opened).toEqual({ id: expect.any(String), path: '', restored: false });
    const reviews = await json<ReviewSummary[]>('/api/reviews');
    expect(reviews.map((r) => r.id)).toContain(opened.id);
  });

  it.each([
    ['a non-string input', { input: 5 }],
    ['an empty input', { input: '' }],
    ['an input over 4096 chars', { input: '/' + 'a'.repeat(5000) }],
    ['an unknown mode', { input: repo, choice: { mode: 'nope' } }],
    ['a branch without a spec', { input: repo, choice: { mode: 'branch' } }],
    ['a branch spec that is a git option', { input: repo, choice: { mode: 'branch', spec: '--output=x' } }],
    ['a branch spec over 256 chars', { input: repo, choice: { mode: 'branch', spec: 'a'.repeat(257) } }],
  ])('400s for %s', async (_name, body) => {
    const res = await api('/api/open', { method: 'POST', body: JSON.stringify(body) });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INVALID');
  });

  it('400s inspecting a PR URL whose owner is not a GitHub name', async () => {
    const res = await api('/api/inspect', { method: 'POST', body: JSON.stringify({ input: 'https://github.com/-x/widget/pull/7' }) });
    expect(res.status).toBe(400);
  });
});

describe('trash', () => {
  it('lists, restores and purges a trashed review', async () => {
    await json(`/api/reviews/${reviewId}`, { method: 'DELETE' });
    expect(await json<ReviewSummary[]>('/api/reviews')).toEqual([]);

    const trash = await json<(ReviewSummary & { deletedAt: string; purgeAt: string })[]>('/api/trash');
    expect(trash).toHaveLength(1);
    expect(trash[0]!.id).toBe(reviewId);
    expect(trash[0]!.deletedAt).toEqual(expect.any(String));
    expect(trash[0]!.purgeAt).toEqual(expect.any(String));

    expect(await json(`/api/trash/${reviewId}/restore`, { method: 'POST' })).toEqual({ ok: true });
    expect((await json<ReviewSummary[]>('/api/reviews')).map((r) => r.id)).toEqual([reviewId]);
    expect((await api(`/api/trash/${reviewId}/restore`, { method: 'POST' })).status).toBe(404);

    await json(`/api/reviews/${reviewId}`, { method: 'DELETE' });
    expect(await services.reviews.register(repo, { kind: 'local', base: 'HEAD', mergeBase: false })).toBe(reviewId);
    expect((await api(`/api/trash/${reviewId}/restore`, { method: 'POST' })).status).toBe(409);

    expect(await json(`/api/trash/${reviewId}`, { method: 'DELETE' })).toEqual({ ok: true });
    expect((await api(`/api/trash/${reviewId}`, { method: 'DELETE' })).status).toBe(404);
  });

  it('lists one row per review, the newest trashed copy, when the same review was deleted twice', async () => {
    const target = { kind: 'local', base: 'HEAD', mergeBase: false } as const;
    await services.store.trash(reviewId, { now: 1_000 });
    await services.reviews.register(repo, target);
    await services.store.trash(reviewId, { now: 2_000 });

    const trash = await json<{ id: string; deletedAt: string }[]>('/api/trash');
    expect(trash.map((r) => r.id)).toEqual([reviewId]);
    expect(trash[0]!.deletedAt).toBe(new Date(2_000).toISOString());

    expect(await json(`/api/trash/${reviewId}/restore`, { method: 'POST' })).toEqual({ ok: true });
    expect(await json<{ id: string }[]>('/api/trash')).toEqual([expect.objectContaining({ id: reviewId })]);
    expect(await json(`/api/trash/${reviewId}`, { method: 'DELETE' })).toEqual({ ok: true });
    expect(await json('/api/trash')).toEqual([]);
  });

  it('requires X-Gutter to restore or purge', async () => {
    expect((await fetch(`${server.url}/api/trash/${reviewId}/restore`, { method: 'POST' })).status).toBe(403);
    expect((await fetch(`${server.url}/api/trash/${reviewId}`, { method: 'DELETE' })).status).toBe(403);
  });
});
