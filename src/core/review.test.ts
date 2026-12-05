import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCommentService } from './comments.js';
import { GutterError } from './contracts.js';
import { sha256Hex } from './hash.js';
import { createReviewService, type LocalReviewService } from './review.js';
import { createStore } from './store.js';
import { commitAll, gitSync, initRepo, isolateGitConfig, tempDir, writeExecutable, writeFiles } from './test-repo.js';

beforeAll(() => isolateGitConfig());

let dir: string;
let repo: string;
let home: string;
let service: LocalReviewService;

function newService(opts: { refreshPrOnFirstLoad?: boolean; notice?: (message: string) => void } = {}) {
  const store = createStore({ home });
  return createReviewService({ store, comments: createCommentService(store), ...opts });
}

beforeEach(() => {
  dir = tempDir();
  repo = join(dir, 'repo');
  mkdirSync(repo);
  home = join(dir, 'home');
  service = newService();
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function register(args: string[] = []) {
  const { repoRoot, target } = await service.parseTarget(repo, args);
  return service.register(repoRoot, target);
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

describe('local changes', () => {
  beforeEach(() => {
    initRepo(repo, {
      'main.go': 'package main\n\nfunc main() {}\n',
      'old name.txt': 'one\ntwo\nthree\nfour\nfive\n',
      'gone.txt': 'bye\n',
      'touched.txt': 'same\n',
      'go.sum': 'x v1 h1:abc\n',
    });
  });

  it('lists modified, added, untracked, deleted and renamed files', async () => {
    writeFiles(repo, { 'main.go': 'package main\n\nfunc main() { println() }\n', 'staged.go': 'package main\n' });
    gitSync(repo, 'add', 'staged.go');
    writeFiles(repo, { 'dir/ünïcode file.txt': 'a\nb\n', 'line\nbreak.txt': 'x\n' });
    unlinkSync(join(repo, 'gone.txt'));
    gitSync(repo, 'mv', 'old name.txt', 'new name.txt');
    writeFileSync(join(repo, 'touched.txt'), 'same\n'); // stat-only change

    const id = await register();
    const view = await service.view(id);
    expect(view).toMatchObject({ title: 'Local changes vs HEAD', editable: true, headRoot: repo, repoRoot: repo, repoName: 'repo' });
    expect(view.head).toEqual({ label: 'working tree', oid: null, shortOid: null });
    expect(view.base.oid).toBe(gitSync(repo, 'rev-parse', 'HEAD'));

    const byPath = Object.fromEntries(view.files.map((f) => [f.path, f]));
    expect(Object.keys(byPath).sort()).toEqual(['dir/ünïcode file.txt', 'gone.txt', 'line\nbreak.txt', 'main.go', 'new name.txt', 'staged.go'].sort());
    expect(byPath['main.go']).toMatchObject({ status: 'modified', additions: 1, deletions: 1, binary: false, generated: false });
    expect(byPath['staged.go']).toMatchObject({ status: 'added', additions: 1, deletions: 0 });
    expect(byPath['dir/ünïcode file.txt']).toMatchObject({ status: 'untracked', additions: 2, newHash: sha256Hex('a\nb\n') });
    expect(byPath['gone.txt']).toMatchObject({ status: 'deleted', deletions: 1, newHash: null });
    expect(byPath['new name.txt']).toMatchObject({ status: 'renamed', oldPath: 'old name.txt', additions: 0, deletions: 0 });
  });

  it('serves both sides of a file and its hashes', async () => {
    writeFiles(repo, { 'main.go': 'package main\n\nfunc main() { println() }\n' });
    const id = await register();
    const diff = await service.fileDiff(id, 'main.go');
    expect(diff).toMatchObject({
      path: 'main.go',
      oldPath: null,
      status: 'modified',
      languageId: 'go',
      binary: false,
      tooLarge: false,
      absPath: join(repo, 'main.go'),
    });
    expect(diff.old).toEqual({ content: 'package main\n\nfunc main() {}\n', hash: sha256Hex('package main\n\nfunc main() {}\n'), size: 29 });
    expect(diff.new.content).toBe('package main\n\nfunc main() { println() }\n');

    gitSync(repo, 'mv', 'old name.txt', 'renamed.txt');
    const renamed = await service.fileDiff(id, 'renamed.txt');
    expect(renamed).toMatchObject({ status: 'renamed', oldPath: 'old name.txt' });
    expect(renamed.old.content).toBe(renamed.new.content);

    unlinkSync(join(repo, 'gone.txt'));
    const deleted = await service.fileDiff(id, 'gone.txt');
    expect(deleted).toMatchObject({ status: 'deleted', new: { content: null, hash: null, size: 0 } });
    expect(deleted.old.content).toBe('bye\n');

    expect((await rejection(service.fileDiff(id, 'nope.txt'))).code).toBe('FILE_MISSING');
    expect((await rejection(service.fileDiff(id, '../etc/passwd'))).code).toBe('INVALID');
  });

  it('flags binary, generated and symlinked files', async () => {
    writeFileSync(join(repo, 'blob.bin'), Buffer.from([0, 1, 2, 3]));
    writeFiles(repo, {
      'go.sum': 'x v1 h1:abc\ny v2 h1:def\n',
      'api.pb.go': 'package api\n',
      'gen.go': '// Code generated by stringer. DO NOT EDIT.\npackage main\n',
      'vendor.js': 'x\n',
      'notgen.pb.go': 'package api\n',
      '.gitattributes': 'vendor.js linguist-generated\nnotgen.pb.go -linguist-generated\n',
    });
    symlinkSync('main.go', join(repo, 'link'));
    const id = await register();
    const files = Object.fromEntries((await service.view(id)).files.map((f) => [f.path, f]));
    expect(files['blob.bin']).toMatchObject({ binary: true, additions: -1 });
    expect(files['go.sum']!.generated).toBe(true);
    expect(files['api.pb.go']!.generated).toBe(true);
    expect(files['gen.go']!.generated).toBe(true);
    expect(files['vendor.js']!.generated).toBe(true);
    expect(files['notgen.pb.go']!.generated).toBe(false);
    expect(files['.gitattributes']!.generated).toBe(false);
    expect(files['link']).toMatchObject({ status: 'untracked', newHash: sha256Hex('main.go') });

    const binary = await service.fileDiff(id, 'blob.bin');
    expect(binary).toMatchObject({ binary: true, new: { content: null, hash: null, size: 4 } });
    expect((await service.fileDiff(id, 'link')).new.content).toBe('main.go');
  });

  it('shows submodules as "Subproject commit"', async () => {
    const sub = join(dir, 'sub');
    mkdirSync(sub);
    initRepo(sub, { 'x.txt': 'x\n' });
    const subOid = gitSync(sub, 'rev-parse', 'HEAD');
    gitSync(repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sub, 'vendor/sub');
    const id = await register();
    const files = (await service.view(id)).files;
    expect(files.find((f) => f.path === 'vendor/sub')).toMatchObject({ status: 'added', binary: false });
    const diff = await service.fileDiff(id, 'vendor/sub');
    expect(diff.new.content).toBe(`Subproject commit ${subOid}\n`);
    expect(diff.old.content).toBeNull();
  });

  it('tracks viewed state by new-side hash', async () => {
    writeFiles(repo, { 'main.go': 'package main // v2\n' });
    const id = await register();
    const diff = await service.fileDiff(id, 'main.go');
    await service.setViewed(id, 'main.go', true, diff.new.hash!);
    expect((await service.view(id)).files.find((f) => f.path === 'main.go')!.viewed).toBe(true);
    writeFiles(repo, { 'main.go': 'package main // v3\n' });
    expect((await service.view(id)).files.find((f) => f.path === 'main.go')!.viewed).toBe(false);
    await service.setViewed(id, 'main.go', false, '');
    expect((await createStore({ home }).read(id))!.viewed['main.go']).toBeUndefined();
  });

  it('diffs against the merge base for `gutter <rev>`', async () => {
    gitSync(repo, 'checkout', '-q', '-b', 'feature');
    writeFiles(repo, { 'feature.txt': 'f\n' });
    const featureBase = gitSync(repo, 'rev-parse', 'HEAD');
    commitAll(repo, 'feature');
    gitSync(repo, 'checkout', '-q', 'main');
    writeFiles(repo, { 'mainonly.txt': 'm\n' });
    commitAll(repo, 'main moves on');
    gitSync(repo, 'checkout', '-q', 'feature');
    writeFiles(repo, { 'wip.txt': 'w\n' });

    const id = await register(['main']);
    const view = await service.view(id);
    expect(view.title).toBe('main...working tree');
    expect(view.base.oid).toBe(featureBase);
    expect(view.files.map((f) => f.path)).toEqual(['feature.txt', 'wip.txt']);
  });

  it('rejects unknown revisions and non-repos clearly', async () => {
    expect((await rejection(service.parseTarget(repo, ['nosuchbranch']))).message).toBe('unknown revision: nosuchbranch');
    expect((await rejection(service.parseTarget(repo, ['main..nope']))).message).toBe('unknown revision: nope');
    expect((await rejection(service.parseTarget(dir, []))).message).toMatch(/not a git repository/);
  });

  it('saves files with conflict detection, keeping the file mode', async () => {
    chmodSync(join(repo, 'main.go'), 0o755);
    const id = await register();
    const diff = await service.fileDiff(id, 'main.go');

    const { hash } = await service.saveFile(id, 'main.go', 'package main // edited\n', diff.new.hash!);
    expect(hash).toBe(sha256Hex('package main // edited\n'));
    expect(statSync(join(repo, 'main.go')).mode & 0o777).toBe(0o755);

    expect((await rejection(service.saveFile(id, 'main.go', 'stale', diff.new.hash!))).code).toBe('CONFLICT');
    await service.saveFile(id, 'pkg/new.go', 'package pkg\n', '');
    expect(existsSync(join(repo, 'pkg/new.go'))).toBe(true);
    expect((await rejection(service.saveFile(id, 'pkg/new.go', 'x', ''))).code).toBe('CONFLICT');
    expect((await rejection(service.saveFile(id, '.git/config', 'x', ''))).code).toBe('INVALID');

    symlinkSync(dir, join(repo, 'escape'));
    expect((await rejection(service.saveFile(id, 'escape/evil.txt', 'x', ''))).message).toMatch(/escapes/);
  });

  it('never writes into .git, whatever the case or a symlink says', async () => {
    const id = await register();
    expect((await rejection(service.saveFile(id, '.GIT/hooks/pre-commit', '#!/bin/sh\n', ''))).message).toMatch(/inside \.git/);
    symlinkSync('.git', join(repo, 'gitlink'));
    expect((await rejection(service.saveFile(id, 'gitlink/hooks/pre-commit', '#!/bin/sh\n', ''))).message).toMatch(/inside \.git/);
    expect(existsSync(join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it('refuses to save over a file that is not UTF-8 (it would be corrupted)', async () => {
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]); // "café\n" in Latin-1
    writeFileSync(join(repo, 'latin1.txt'), latin1);
    const id = await register();
    const diff = await service.fileDiff(id, 'latin1.txt');
    const err = await rejection(service.saveFile(id, 'latin1.txt', diff.new.content + 'more\n', diff.new.hash!));
    expect(err.message).toMatch(/not valid UTF-8/);
    expect(readFileSync(join(repo, 'latin1.txt'))).toEqual(latin1);
  });

  it('does not read outside the head root through a symlinked directory', async () => {
    writeFileSync(join(dir, 'secret.txt'), 'secret\n');
    symlinkSync(dir, join(repo, 'escape'));
    const id = await register();
    expect((await rejection(service.fileDiff(id, 'escape/secret.txt'))).code).toBe('FILE_MISSING');
    const ctx = await service.context(id);
    expect(await ctx.getContent('escape/secret.txt', 'new')).toBeNull();
    expect(await ctx.getContent('../secret.txt', 'new')).toBeNull();
  });

  it('opens allowed files only', async () => {
    const id = await register();
    const opened = await service.openFile(id, join(repo, 'main.go'), () => false);
    expect(opened).toMatchObject({ relPath: 'main.go', editable: true, languageId: 'go', tooLarge: false, content: 'package main\n\nfunc main() {}\n' });

    writeFileSync(join(dir, 'secret.txt'), 'secret\n');
    expect((await rejection(service.openFile(id, join(dir, 'secret.txt'), () => false))).message).toMatch(/not allowed/);
    const extra = await service.openFile(id, join(dir, 'secret.txt'), (p) => p === join(dir, 'secret.txt'));
    expect(extra).toMatchObject({ relPath: null, editable: false, inReview: false });

    symlinkSync(join(dir, 'secret.txt'), join(repo, 'sneaky.txt'));
    expect((await rejection(service.openFile(id, join(repo, 'sneaky.txt'), () => false))).message).toMatch(/not allowed/);
    expect((await rejection(service.openFile(id, repo, () => false))).message).toMatch(/directory/);
    expect((await rejection(service.openFile(id, join(repo, 'nope.go'), () => false))).code).toBe('FILE_MISSING');
    writeFileSync(join(repo, 'bin.dat'), Buffer.from([1, 0, 2]));
    expect((await rejection(service.openFile(id, join(repo, 'bin.dat'), () => false))).message).toMatch(/binary/);

    const policy = await service.readPolicy(id);
    expect(policy.isReadable(join(repo, 'main.go'))).toBe(true);
    expect(policy.isReadable(join(repo, 'not', 'yet.go'))).toBe(true);
    expect(policy.isReadable(join(dir, 'secret.txt'))).toBe(false);
    expect(policy.isReadable(join(repo, 'sneaky.txt'))).toBe(false);
  });

  it('does not open files inside .git', async () => {
    const id = await register();
    symlinkSync('.git', join(repo, 'gitlink'));
    for (const path of [join(repo, '.git', 'config'), join(repo, '.GIT', 'config'), join(repo, 'gitlink', 'config')]) {
      expect((await rejection(service.openFile(id, path, () => true))).message).toMatch(/inside \.git/);
    }
  });

  it('marks opened files that are part of the diff', async () => {
    writeFiles(repo, { 'main.go': 'package main // v2\n' });
    const id = await register();
    await service.view(id);
    expect((await service.openFile(id, join(repo, 'main.go'), () => false)).inReview).toBe(true);
    expect((await service.openFile(id, join(repo, 'touched.txt'), () => false)).inReview).toBe(false);
  });

  it('lists all files at head, without deleted ones', async () => {
    unlinkSync(join(repo, 'gone.txt'));
    writeFiles(repo, { 'new.txt': 'n\n', 'ignored.log': 'x\n', '.gitignore': '*.log\n' });
    const id = await register();
    expect(await service.allFiles(id)).toEqual(['.gitignore', 'go.sum', 'main.go', 'new.txt', 'old name.txt', 'touched.txt']);
  });

  it('counts open threads per file and resolves them in the view', async () => {
    writeFiles(repo, { 'main.go': 'package main\n\nfunc main() { println() }\n' });
    const id = await register();
    const store = createStore({ home });
    const comments = createCommentService(store);
    const diff = await service.fileDiff(id, 'main.go');
    const ctx = await service.context(id);
    await comments.createThread(ctx, { path: 'main.go', side: 'new', startLine: 3, endLine: 3, contentHash: diff.new.hash!, body: 'why?', author: 'a' });
    await comments.createThread(ctx, { path: 'main.go', side: 'old', startLine: 1, endLine: 1, contentHash: diff.old.hash!, body: 'old', author: 'a' });
    const view = await service.view(id);
    expect(view.files.find((f) => f.path === 'main.go')!.threadCount).toBe(2);
    expect(view.threads.map((t) => t.resolution.state)).toEqual(['anchored', 'anchored']);
  });
});

describe('repos without commits', () => {
  it('diffs everything against the empty tree', async () => {
    initRepo(repo);
    writeFiles(repo, { 'a.txt': 'a\n' });
    const id = await register();
    const view = await service.view(id);
    expect(view.base).toEqual({ label: 'HEAD (no commits yet)', oid: null, shortOid: null });
    expect(view.files).toMatchObject([{ path: 'a.txt', status: 'untracked', additions: 1 }]);
    expect((await service.fileDiff(id, 'a.txt')).old.content).toBeNull();
  });
});

describe('ranges', () => {
  let first: string;
  let second: string;

  beforeEach(() => {
    initRepo(repo, { 'a.txt': 'a\n' });
    first = gitSync(repo, 'rev-parse', 'HEAD');
    gitSync(repo, 'checkout', '-q', '-b', 'topic');
    writeFiles(repo, { 'a.txt': 'a2\n', 'b.txt': 'b\n' });
    second = commitAll(repo, 'topic');
    gitSync(repo, 'checkout', '-q', 'main');
  });

  it('checks the head out into a managed worktree', async () => {
    const id = await register(['main..topic']);
    const view = await service.view(id);
    expect(view).toMatchObject({ title: 'main..topic', editable: false });
    expect(view.headRoot.startsWith(join(home, 'worktrees', 'repo-'))).toBe(true);
    expect(view.base).toMatchObject({ label: 'main', oid: first });
    expect(view.head).toMatchObject({ label: 'topic', oid: second, shortOid: second.slice(0, 7) });
    expect(view.files.map((f) => [f.path, f.status])).toEqual([
      ['a.txt', 'modified'],
      ['b.txt', 'added'],
    ]);
    expect((await service.fileDiff(id, 'a.txt')).new.content).toBe('a2\n');
    expect((await rejection(service.saveFile(id, 'a.txt', 'x', sha256Hex('a2\n')))).message).toMatch(/read-only/);
    expect((await service.openFile(id, join(view.headRoot, 'a.txt'), () => false)).editable).toBe(false);
    expect(gitSync(repo, 'status', '--porcelain')).toBe('');
  });

  it('follows the head when the branch moves', async () => {
    const id = await register(['main...topic']);
    const before = await service.view(id);
    gitSync(repo, 'checkout', '-q', 'topic');
    writeFiles(repo, { 'c.txt': 'c\n' });
    const third = commitAll(repo, 'more');
    const after = await service.view(id);
    expect(after.headRoot).toBe(before.headRoot);
    expect(after.head.oid).toBe(third);
    expect(gitSync(after.headRoot, 'rev-parse', 'HEAD')).toBe(third);
    expect(after.files.map((f) => f.path)).toEqual(['a.txt', 'b.txt', 'c.txt']);
  });

  it('deletes a review with its managed worktree', async () => {
    const id = await register(['main..topic']);
    const { headRoot } = await service.view(id);
    await service.deleteReview(id);
    expect(await createStore({ home }).read(id)).toBeNull();
    expect(existsSync(headRoot)).toBe(false);
    expect(gitSync(repo, 'worktree', 'list')).not.toContain(headRoot);
    expect((await rejection(service.view(id))).code).toBe('NOT_FOUND');
    expect((await rejection(service.deleteReview(id))).code).toBe('NOT_FOUND');
  });

  it('moves a deleted review to the trash and restores it with its comments and a fresh worktree', async () => {
    const id = await register(['main..topic']);
    const ctx = await service.context(id);
    await createCommentService(createStore({ home })).createThread(ctx, {
      path: 'a.txt', side: 'new', startLine: 1, endLine: 1, contentHash: sha256Hex('a2\n'), body: 'bring me back', author: 'a',
    });
    await service.deleteReview(id);

    expect(existsSync(ctx.headRoot)).toBe(false);
    expect(await service.list()).toEqual([]);
    const [trashed] = await service.listTrash();
    expect(trashed).toMatchObject({ id, openThreads: 1 });
    expect(Date.parse(trashed!.purgeAt) - Date.parse(trashed!.deletedAt)).toBe(7 * 24 * 60 * 60 * 1000);

    await service.restoreReview(id);
    const view = await service.view(id);
    expect(view.threads.map((t) => t.comments[0]!.body)).toEqual(['bring me back']);
    expect(existsSync(view.headRoot)).toBe(true);
    expect(await service.listTrash()).toEqual([]);
  });

  it('skips the trash for a permanent delete', async () => {
    const id = await register(['main..topic']);
    await service.deleteReview(id, { permanent: true });
    expect(await service.listTrash()).toEqual([]);
  });

  it('purges a trashed review', async () => {
    const id = await register();
    await service.deleteReview(id);
    await service.purgeReview(id);
    expect(await service.listTrash()).toEqual([]);
    expect((await rejection(service.restoreReview(id))).code).toBe('NOT_FOUND');
  });

  it('keeps a review that has threads when asked to delete it only without threads', async () => {
    const id = await register(['main..topic']);
    const ctx = await service.context(id);
    await createCommentService(createStore({ home })).createThread(ctx, {
      path: 'a.txt', side: 'new', startLine: 1, endLine: 1, contentHash: sha256Hex('a2\n'), body: 'keep me', author: 'a',
    });
    expect(await service.deleteReview(id, { onlyWithoutThreads: true })).toBe(false);
    expect((await createStore({ home }).read(id))?.threads).toHaveLength(1);
    expect(existsSync(ctx.headRoot)).toBe(true);
  });

  it('deletes a review without threads when asked to delete it only without threads', async () => {
    const id = await register(['main..topic']);
    const { headRoot } = await service.view(id);
    expect(await service.deleteReview(id, { onlyWithoutThreads: true })).toBe(true);
    expect(await createStore({ home }).read(id)).toBeNull();
    expect(existsSync(headRoot)).toBe(false);
  });

  it('deletes a local review without touching the working tree', async () => {
    const id = await register();
    await service.view(id);
    await service.deleteReview(id);
    expect(await createStore({ home }).read(id)).toBeNull();
    expect(existsSync(join(repo, 'a.txt'))).toBe(true);
  });

  it('lists and prunes managed worktrees of deleted reviews', async () => {
    const id = await register(['main..topic']);
    const { headRoot } = await service.view(id);
    expect(await service.listWorktrees()).toEqual([{ path: headRoot, reviewId: id, repoRoot: repo }]);
    expect(await service.pruneWorktrees()).toEqual([]);

    rmSync(join(home, 'reviews', `${id}.json`));
    expect((await service.listWorktrees())[0]!.reviewId).toBeNull();
    expect(await service.pruneWorktrees()).toEqual([headRoot]);
    expect(existsSync(headRoot)).toBe(false);
    expect(gitSync(repo, 'worktree', 'list')).not.toContain(headRoot);
  });

  it('creates the worktree once when several processes load the review at the same time', async () => {
    const id = await register(['main..topic']);
    // Separate service instances stand in for separate gutter processes (server, CLI, agent).
    const views = await Promise.all([newService(), newService(), newService(), newService()].map((s) => s.view(id)));
    expect(views.map((v) => v.files.length)).toEqual([2, 2, 2, 2]);
    expect(gitSync(views[0]!.headRoot, 'rev-parse', 'HEAD')).toBe(second);
    expect(gitSync(repo, 'worktree', 'list', '--porcelain')).not.toContain('prunable');
  });

  it('recreates a worktree that was deleted behind its back', async () => {
    const id = await register(['main..topic']);
    const { headRoot } = await service.view(id);
    rmSync(headRoot, { recursive: true, force: true });
    const view = await service.view(id);
    expect(gitSync(view.headRoot, 'rev-parse', 'HEAD')).toBe(second);
  });
});

describe('pull requests', () => {
  let bare: string;
  let binDir: string;
  let baseOid: string;
  let headOid: string;
  const PR_JSON = (headRefOid: string, baseRefOid: string) =>
    JSON.stringify({
      number: 7,
      title: 'Add b',
      body: 'Adds **b**',
      author: { login: 'octocat' },
      state: 'OPEN',
      url: 'https://github.com/acme/widget/pull/7',
      baseRefName: 'main',
      headRefName: 'add-b',
      baseRefOid,
      headRefOid,
    });

  beforeEach(() => {
    const upstream = join(dir, 'upstream');
    mkdirSync(upstream);
    initRepo(upstream, { 'a.txt': 'a\n' });
    baseOid = gitSync(upstream, 'rev-parse', 'HEAD');
    gitSync(upstream, 'checkout', '-q', '-b', 'add-b');
    writeFiles(upstream, { 'b.txt': 'b\n' });
    headOid = commitAll(upstream, 'add b');
    bare = join(dir, 'widget.git');
    gitSync(dir, 'clone', '-q', '--bare', upstream, bare);
    gitSync(bare, 'update-ref', 'refs/pull/7/head', headOid);
    gitSync(bare, 'branch', '-D', 'add-b');

    gitSync(dir, 'clone', '-q', bare, repo);
    gitSync(repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/widget.git');
    gitSync(repo, 'config', `url.${bare}.insteadOf`, 'https://github.com/acme/widget.git');

    binDir = join(dir, 'bin');
    writeFileSync(join(dir, 'pr.json'), PR_JSON(headOid, baseOid));
    writeExecutable(
      binDir,
      'gh',
      `#!/bin/sh
echo "$@" >> "${join(dir, 'gh.log')}"
if [ -f "${join(dir, 'offline')}" ]; then echo "error connecting to api.github.com" >&2; exit 1; fi
case "$1 $2" in
  "pr view") cat "${join(dir, 'pr.json')}" ;;
  "repo clone")
    dest="$4"
    if [ -f "${join(dir, 'slow-clone')}" ]; then
      git init -q "$dest"
      git -C "$dest" remote add origin https://github.com/acme/widget.git
      touch "${join(dir, 'clone-started')}"
      sleep 1
      echo "clone interrupted" >&2
      exit 1
    fi
    shift 5
    exec git clone -q "$@" "${bare}" "$dest" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`,
    );
    process.env.PATH = `${binDir}:${process.env.PATH}`;
  });

  afterEach(() => {
    process.env.PATH = process.env.PATH!.split(':').filter((p) => p !== binDir).join(':');
  });

  it('fetches the PR, checks out its head and diffs against the merge base', async () => {
    const id = await register(['pr', '7']);
    const view = await service.view(id);
    expect(view.target).toEqual({ kind: 'pr', owner: 'acme', repo: 'widget', number: 7 });
    expect(view.title).toBe('#7 Add b');
    expect(view.pr).toEqual({
      owner: 'acme',
      repo: 'widget',
      number: 7,
      url: 'https://github.com/acme/widget/pull/7',
      title: 'Add b',
      body: 'Adds **b**',
      author: 'octocat',
      state: 'OPEN',
      baseRef: 'main',
      headRef: 'add-b',
    });
    expect(view.base.oid).toBe(baseOid);
    expect(view.head).toMatchObject({ label: 'add-b', oid: headOid });
    expect(view.files.map((f) => f.path)).toEqual(['b.txt']);
    expect(view.warnings).toEqual([]);
    expect(gitSync(repo, 'rev-parse', 'refs/gutter/pr/7/head')).toBe(headOid);
    expect((await service.fileDiff(id, 'b.txt')).new.content).toBe('b\n');
  });

  it('falls back to the cached PR with a warning when offline', async () => {
    const id = await register(['pr', '7']);
    await service.view(id);
    writeFileSync(join(dir, 'offline'), '');
    const view = await newService().view(id, { refresh: true });
    expect(view.files.map((f) => f.path)).toEqual(['b.txt']);
    expect(view.warnings).toHaveLength(1);
    expect(view.warnings[0]).toMatch(/Could not refresh the PR from GitHub \(error connecting/);
  });

  it('fails clearly when offline without a cache', async () => {
    writeFileSync(join(dir, 'offline'), '');
    const id = await register(['pr', '7']);
    const err = await rejection(service.view(id));
    expect(err.code).toBe('UNAVAILABLE');
    expect(err.message).toMatch(/could not load PR acme\/widget#7/);
  });

  it('fetches only on the first load in a process, or on refresh', async () => {
    const id = await register(['pr', '7']);
    await service.view(id);
    await service.view(id);
    await service.fileDiff(id, 'b.txt');
    const ghCalls = () => (existsSync(join(dir, 'gh.log')) ? readFileSync(join(dir, 'gh.log'), 'utf8').trim().split('\n').length : 0);
    expect(ghCalls()).toBe(1);
    await service.view(id, { refresh: true });
    expect(ghCalls()).toBe(2);
  });

  it('picks up force-pushes on refresh', async () => {
    const id = await register(['pr', '7']);
    await service.view(id);
    const upstream = join(dir, 'upstream');
    gitSync(upstream, 'checkout', '-q', 'add-b');
    writeFiles(upstream, { 'c.txt': 'c\n' });
    const newHead = commitAll(upstream, 'add c');
    gitSync(bare, 'fetch', '-q', upstream, `+${newHead}:refs/pull/7/head`);
    writeFileSync(join(dir, 'pr.json'), PR_JSON(newHead, baseOid));
    const view = await service.view(id, { refresh: true });
    expect(view.head.oid).toBe(newHead);
    expect(view.files.map((f) => f.path)).toEqual(['b.txt', 'c.txt']);
  });

  it('loads a merged PR whose base branch was deleted', async () => {
    writeFileSync(join(dir, 'pr.json'), PR_JSON(headOid, baseOid).replace('"baseRefName":"main"', '"baseRefName":"deleted-stack-base"'));
    const id = await register(['pr', '7']);
    const view = await service.view(id);
    expect(view.base).toMatchObject({ label: 'deleted-stack-base', oid: baseOid });
    expect(view.files.map((f) => f.path)).toEqual(['b.txt']);
  });

  it('fetches a deleted base branch commit by its oid when it is not local', async () => {
    const upstream = join(dir, 'upstream');
    gitSync(upstream, 'checkout', '-q', '-b', 'stack-base', baseOid);
    writeFiles(upstream, { 'stack.txt': 's\n' });
    const stackOid = commitAll(upstream, 'stack base');
    gitSync(bare, 'fetch', '-q', upstream, `${stackOid}:refs/kept/stack-base`); // on GitHub but on no branch
    gitSync(bare, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    writeFileSync(join(dir, 'pr.json'), PR_JSON(headOid, stackOid).replace('"baseRefName":"main"', '"baseRefName":"stack-base"'));
    const id = await register(['pr', '7']);
    const view = await service.view(id);
    expect(view.base.oid).toBe(baseOid); // merge base of the stack base and the head
    expect(view.files.map((f) => f.path)).toEqual(['b.txt']);
  });

  it('clones the repo for a PR URL when the cwd is not a clone', async () => {
    const elsewhere = join(dir, 'elsewhere');
    mkdirSync(elsewhere);
    const notices: string[] = [];
    service = newService({ notice: (message) => notices.push(message) });
    const { repoRoot, target } = await service.parseTarget(elsewhere, ['https://github.com/acme/widget/pull/7']);
    expect(repoRoot).toBe(join(home, 'clones', 'acme', 'widget'));
    expect(notices).toEqual([`cloning acme/widget into ${repoRoot} (blobless), this may take a while`]);
    const id = await service.register(repoRoot, target);
    const view = await service.view(id);
    expect(view.files.map((f) => f.path)).toEqual(['b.txt']);
    // A second parse reuses the clone.
    expect((await service.parseTarget(elsewhere, ['pr', 'https://github.com/acme/widget/pull/7'])).repoRoot).toBe(repoRoot);
  });

  it('uses the cwd clone for a PR URL with a matching remote', async () => {
    const { repoRoot } = await service.parseTarget(join(repo), ['https://github.com/ACME/widget/pull/7']);
    expect(repoRoot).toBe(repo);
  });

  it('roots a web-opened PR at the main checkout when a known review lives in a linked worktree', async () => {
    const worktree = join(dir, 'wt');
    gitSync(repo, 'worktree', 'add', '-q', worktree, '-b', 'feature');
    const local = await service.parseTarget(worktree, []);
    await service.register(local.repoRoot, local.target);

    const cli = await service.parseTarget(worktree, ['pr', '7']);
    const cliId = await service.register(cli.repoRoot, cli.target);
    await service.deleteReview(cliId, { permanent: true });

    const web = await service.openInput('https://github.com/acme/widget/pull/7');
    expect(web.id).toBe(cliId);
    expect((await service.list()).find((r) => r.id === web.id)!.repoRoot).toBe(realpathSync(repo));
  });

  it('works from a worktree of a bare repository', async () => {
    const bareClone = join(dir, 'mine.git');
    gitSync(dir, 'clone', '-q', '--bare', bare, bareClone);
    gitSync(bareClone, 'remote', 'set-url', 'origin', 'https://github.com/acme/widget.git');
    gitSync(bareClone, 'config', `url.${bare}.insteadOf`, 'https://github.com/acme/widget.git');
    const workTree = join(dir, 'mine');
    gitSync(bareClone, 'worktree', 'add', '-q', workTree, 'main');
    const { repoRoot, target } = await service.parseTarget(workTree, ['pr', '7']);
    expect(repoRoot).toBe(workTree);
    const view = await service.view(await service.register(repoRoot, target));
    expect(view.files.map((f) => f.path)).toEqual(['b.txt']);
  });

  it('recognizes a remote that uses an ssh host alias of github.com', async () => {
    writeExecutable(binDir, 'ssh', '#!/bin/sh\nif [ "$2" = "gh-alias" ]; then echo "hostname github.com"; else echo "hostname $2"; fi\n');
    gitSync(repo, 'remote', 'set-url', 'origin', 'git@gh-alias:acme/widget.git');
    gitSync(repo, 'config', `url.${bare}.insteadOf`, 'git@gh-alias:acme/widget.git');
    const { repoRoot, target } = await service.parseTarget(repo, ['pr', '7']);
    expect({ repoRoot, target }).toEqual({ repoRoot: repo, target: { kind: 'pr', owner: 'acme', repo: 'widget', number: 7 } });
    expect((await service.view(await service.register(repoRoot, target))).files.map((f) => f.path)).toEqual(['b.txt']);
  });

  it('needs a GitHub remote for `pr <n>`', async () => {
    gitSync(repo, 'remote', 'remove', 'origin');
    expect((await rejection(service.parseTarget(repo, ['pr', '7']))).message).toMatch(/no GitHub remote/);
  });

  describe('openInput with a PR URL', () => {
    const url = 'https://github.com/acme/widget/pull/7';

    it('clones the repo when no known checkout matches', async () => {
      const opened = await service.openInput(url);
      expect(opened).toMatchObject({ path: null, restored: false });
      expect((await service.view(opened.id)).files.map((f) => f.path)).toEqual(['b.txt']);
      expect(existsSync(join(home, 'clones', 'acme', 'widget'))).toBe(true);
    });

    it('reuses a registered checkout instead of cloning', async () => {
      const first = await register(['pr', '7']);
      expect(await service.openInput(url)).toEqual({ id: first, path: null, restored: false });
      expect(existsSync(join(home, 'clones'))).toBe(false);
    });

    it('matches the checkout owner and repo case-insensitively', async () => {
      const first = await register(['pr', '7']);
      expect((await service.openInput('https://github.com/ACME/Widget/pull/7')).id).toBe(first);
      expect(existsSync(join(home, 'clones'))).toBe(false);
    });

    it('reports a missing gh as unavailable when a clone is needed', async () => {
      const saved = process.env.GUTTER_GH;
      process.env.GUTTER_GH = join(dir, 'no-such-gh');
      try {
        const err = await rejection(service.openInput(url));
        expect(err.code).toBe('UNAVAILABLE');
        expect(err.message).toMatch(/GitHub CLI/);
      } finally {
        if (saved === undefined) delete process.env.GUTTER_GH;
        else process.env.GUTTER_GH = saved;
      }
    });

    it('restores a trashed PR review', async () => {
      const { id } = await service.openInput(url);
      await service.deleteReview(id);
      expect(await service.openInput(url)).toEqual({ id, path: null, restored: true });
    });

    it('restores a trashed PR review that lives in the user checkout instead of cloning', async () => {
      const first = await register(['pr', '7']);
      await service.deleteReview(first);
      expect(await service.openInput(url)).toEqual({ id: first, path: null, restored: true });
      expect(existsSync(join(home, 'clones'))).toBe(false);
    });

    it('never reads a half-made clone that another open is still cloning', async () => {
      writeFileSync(join(dir, 'slow-clone'), '');
      const interrupted = rejection(service.openInput(url));
      while (!existsSync(join(dir, 'clone-started'))) await new Promise((r) => setTimeout(r, 20));
      rmSync(join(dir, 'slow-clone'));

      const second = await service.openInput(url);
      expect((await interrupted).code).toBe('UNAVAILABLE');
      expect((await service.view(second.id)).files.map((f) => f.path)).toEqual(['b.txt']);
    });

    it('refuses owner or repo names that would escape the clones dir or look like a gh flag', async () => {
      for (const bad of ['https://github.com/../../pull/7', 'https://github.com/acme/../pull/7', 'https://github.com/-x/widget/pull/7']) {
        expect((await rejection(service.openInput(bad))).code).toBe('INVALID');
      }
      expect(existsSync(repo)).toBe(true);
      expect(existsSync(join(home, 'clones'))).toBe(false);
    });
  });
});

describe('big diffs', () => {
  it('lists 5000 changed files quickly', async () => {
    initRepo(repo);
    const files: Record<string, string> = {};
    for (let i = 0; i < 5000; i++) files[`pkg${i % 50}/file${i}.go`] = `package pkg\n\nconst X${i} = ${i}\n`;
    writeFiles(repo, files);
    commitAll(repo, 'many');
    for (let i = 0; i < 5000; i++) files[`pkg${i % 50}/file${i}.go`] += `const Y${i} = ${i}\n`;
    writeFiles(repo, files);
    const id = await register();
    const started = performance.now();
    const view = await service.view(id);
    const elapsed = performance.now() - started;
    expect(view.files).toHaveLength(5000);
    expect(elapsed).toBeLessThan(2000);
  });
});
