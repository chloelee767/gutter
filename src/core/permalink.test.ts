import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCommentService } from './comments.js';
import { GutterError } from './contracts.js';
import { createReviewService, type LocalReviewService } from './review.js';
import { createStore } from './store.js';
import { commitAll, gitSync, initRepo, isolateGitConfig, tempDir, writeExecutable, writeFiles } from './test-repo.js';

beforeAll(() => isolateGitConfig());

const DOC = 'docs/my file #1.md';
const LOCAL = { kind: 'local', base: 'HEAD', mergeBase: false } as const;

let dir: string;
let repo: string;
let service: LocalReviewService;

function newService(): LocalReviewService {
  const store = createStore({ home: join(dir, 'gutter-home') });
  return createReviewService({ store, comments: createCommentService(store), userHome: join(dir, 'user-home') });
}

async function rejection(promise: Promise<unknown>): Promise<GutterError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(GutterError);
    return err as GutterError;
  }
  throw new Error('expected a rejection');
}

beforeEach(() => {
  dir = tempDir();
  repo = join(dir, 'repo');
  mkdirSync(repo);
  initRepo(repo, { [DOC]: 'one\ntwo\nthree\n' });
  gitSync(repo, 'remote', 'add', 'origin', 'git@github.com:acme/widget.git');
  gitSync(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  service = newService();
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('permalink', () => {
  it('exact link for a clean pushed file', async () => {
    const id = await service.register(repo, LOCAL);
    const sha = gitSync(repo, 'rev-parse', 'HEAD');
    expect(await service.permalink(id, { path: DOC, side: 'new', startLine: 2, endLine: 3 })).toEqual({
      url: `https://github.com/acme/widget/blob/${sha}/docs/my%20file%20%231.md#L2-L3`,
      exact: true,
    });
  });

  it('single line has no range', async () => {
    const id = await service.register(repo, LOCAL);
    const link = await service.permalink(id, { path: DOC, side: 'new', startLine: 2, endLine: 2 });
    expect(link.url).toMatch(/#L2$/);
  });

  it('modified file offers a HEAD link', async () => {
    const id = await service.register(repo, LOCAL);
    const sha = gitSync(repo, 'rev-parse', 'HEAD');
    writeFiles(repo, { [DOC]: 'one\nTWO\nthree\n' });
    expect(await service.permalink(id, { path: DOC, side: 'new', startLine: 2, endLine: 2 })).toEqual({
      url: `https://github.com/acme/widget/blob/${sha}/docs/my%20file%20%231.md#L2`,
      exact: false,
      reason: 'docs/my file #1.md has local changes; line numbers may not match GitHub',
    });
  });

  it('untracked file has no link', async () => {
    const id = await service.register(repo, LOCAL);
    writeFiles(repo, { 'new.txt': 'x\n' });
    expect(await service.permalink(id, { path: 'new.txt', side: 'new', startLine: 1, endLine: 1 })).toEqual({
      url: null,
      exact: false,
      reason: 'new.txt is not in HEAD, so it is not on GitHub',
    });
  });

  it('unpushed HEAD has no link', async () => {
    const id = await service.register(repo, LOCAL);
    writeFiles(repo, { [DOC]: 'one\nTWO\nthree\n' });
    const head = commitAll(repo, 'second');
    expect(await service.permalink(id, { path: DOC, side: 'new', startLine: 1, endLine: 1 })).toEqual({
      url: null,
      exact: false,
      reason: `commit ${head.slice(0, 7)} is not on origin (not pushed, or fetch needed)`,
    });
  });

  it('old side uses the base oid', async () => {
    const pushed = gitSync(repo, 'rev-parse', 'HEAD');
    writeFiles(repo, { [DOC]: 'one\nTWO\nthree\n' });
    commitAll(repo, 'second');
    const id = await service.register(repo, { kind: 'local', base: 'HEAD~1', mergeBase: false });
    expect(await service.permalink(id, { path: DOC, side: 'old', startLine: 2, endLine: 2 })).toEqual({
      url: `https://github.com/acme/widget/blob/${pushed}/docs/my%20file%20%231.md#L2`,
      exact: true,
    });
  });

  it('files review in a git subfolder keeps the prefix', async () => {
    writeFiles(repo, { 'sub/dir/a.txt': 'a\n' });
    const sha = commitAll(repo, 'add sub');
    gitSync(repo, 'update-ref', 'refs/remotes/origin/main', sha);
    const id = await service.register(join(repo, 'sub'), { kind: 'files' });
    expect(await service.permalink(id, { path: 'dir/a.txt', side: 'new', startLine: 1, endLine: 1 })).toEqual({
      url: `https://github.com/acme/widget/blob/${sha}/sub/dir/a.txt#L1`,
      exact: true,
    });
  });

  it('plain folder is unavailable', async () => {
    const folder = join(dir, 'plain');
    writeFiles(folder, { 'a.txt': 'a\n' });
    const id = await service.register(folder, { kind: 'files' });
    const err = await rejection(service.permalink(id, { path: 'a.txt', side: 'new', startLine: 1, endLine: 1 }));
    expect(err.code).toBe('UNAVAILABLE');
  });

  it('no GitHub remote is unavailable', async () => {
    gitSync(repo, 'remote', 'set-url', 'origin', join(dir, 'elsewhere'));
    const id = await service.register(repo, LOCAL);
    const err = await rejection(service.permalink(id, { path: DOC, side: 'new', startLine: 1, endLine: 1 }));
    expect(err.code).toBe('UNAVAILABLE');
  });

  it('invalid line range is rejected', async () => {
    const id = await service.register(repo, LOCAL);
    expect((await rejection(service.permalink(id, { path: DOC, side: 'new', startLine: 3, endLine: 2 }))).code).toBe('INVALID');
    expect((await rejection(service.permalink(id, { path: DOC, side: 'new', startLine: 0, endLine: 1 }))).code).toBe('INVALID');
  });
});

describe('permalink: range review', () => {
  it('is exact when the gutter home path goes through a symlink', async () => {
    mkdirSync(join(dir, 'real-home'));
    symlinkSync(join(dir, 'real-home'), join(dir, 'link-home'));
    const store = createStore({ home: join(dir, 'link-home') });
    const linked = createReviewService({ store, comments: createCommentService(store), userHome: join(dir, 'user-home') });
    writeFiles(repo, { [DOC]: 'one\nTWO\nthree\n' });
    const second = commitAll(repo, 'second');
    gitSync(repo, 'update-ref', 'refs/remotes/origin/main', second);
    const id = await linked.register(repo, { kind: 'range', base: 'HEAD~1', head: 'HEAD', mergeBase: false });
    expect(await linked.permalink(id, { path: DOC, side: 'new', startLine: 2, endLine: 2 })).toEqual({
      url: `https://github.com/acme/widget/blob/${second}/docs/my%20file%20%231.md#L2`,
      exact: true,
    });
  });
});

describe('permalink: pull request', () => {
  it('uses the head oid without a pushed check', async () => {
    const upstream = join(dir, 'upstream');
    mkdirSync(upstream);
    initRepo(upstream, { 'a.txt': 'a\n' });
    const baseOid = gitSync(upstream, 'rev-parse', 'HEAD');
    gitSync(upstream, 'checkout', '-q', '-b', 'add-b');
    writeFiles(upstream, { 'b.txt': 'b\n' });
    const headOid = commitAll(upstream, 'add b');
    const bare = join(dir, 'widget.git');
    gitSync(dir, 'clone', '-q', '--bare', upstream, bare);
    gitSync(bare, 'update-ref', 'refs/pull/7/head', headOid);
    gitSync(bare, 'branch', '-D', 'add-b');
    const prRepo = join(dir, 'pr-repo');
    gitSync(dir, 'clone', '-q', bare, prRepo);
    gitSync(prRepo, 'remote', 'set-url', 'origin', 'https://github.com/acme/widget.git');
    gitSync(prRepo, 'config', `url.${bare}.insteadOf`, 'https://github.com/acme/widget.git');

    const prJson = join(dir, 'pr.json');
    writeFileSync(
      prJson,
      JSON.stringify({
        number: 7,
        title: 'Add b',
        body: '',
        author: { login: 'octocat' },
        state: 'OPEN',
        url: 'https://github.com/acme/widget/pull/7',
        baseRefName: 'main',
        headRefName: 'add-b',
        baseRefOid: baseOid,
        headRefOid: headOid,
      }),
    );
    const binDir = join(dir, 'bin');
    writeExecutable(binDir, 'gh', `#!/bin/sh\ncase "$1 $2" in\n  "pr view") cat "${prJson}" ;;\n  *) echo "unexpected gh $*" >&2; exit 1 ;;\nesac\n`);
    const oldPath = process.env.PATH!;
    process.env.PATH = `${binDir}:${oldPath}`;
    try {
      const id = await service.register(prRepo, { kind: 'pr', owner: 'acme', repo: 'widget', number: 7 });
      expect(await service.permalink(id, { path: 'b.txt', side: 'new', startLine: 1, endLine: 1 })).toEqual({
        url: `https://github.com/acme/widget/blob/${headOid}/b.txt#L1`,
        exact: true,
      });
    } finally {
      process.env.PATH = oldPath;
    }
  });
});
