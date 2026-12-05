import { mkdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCommentService } from './comments.js';
import { createReviewService, type LocalReviewService } from './review.js';
import { sha256Hex } from './hash.js';
import { createStore, type FileReviewStore } from './store.js';
import { commitAll, gitSync, initRepo, isolateGitConfig, tempDir, writeFiles } from './test-repo.js';

beforeAll(() => isolateGitConfig());

let dir: string;
let userHome: string;
let repo: string;
let store: FileReviewStore;
let service: LocalReviewService;

beforeEach(() => {
  dir = tempDir();
  userHome = join(dir, 'user-home');
  mkdirSync(userHome);
  repo = join(dir, 'repo');
  mkdirSync(repo);
  initRepo(repo, { 'src/a.txt': 'a\n' });
  store = createStore({ home: join(dir, 'gutter-home') });
  service = createReviewService({ store, comments: createCommentService(store), userHome });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('inspectInput', () => {
  it('recognizes a PR URL, ignoring whitespace, trailing path and query', async () => {
    expect(await service.inspectInput('  https://github.com/acme/widget/pull/7/files?x=1\n')).toEqual({
      kind: 'pr',
      owner: 'acme',
      repo: 'widget',
      number: 7,
    });
  });

  it('describes a repo root', async () => {
    expect(await service.inspectInput(repo)).toEqual({
      kind: 'path',
      absPath: repo,
      isDir: true,
      git: { repoRoot: repo },
      filesRoot: { root: repo, path: '' },
    });
  });

  it('describes a file in a repo', async () => {
    expect(await service.inspectInput(join(repo, 'src/a.txt'))).toEqual({
      kind: 'path',
      absPath: join(repo, 'src/a.txt'),
      isDir: false,
      git: { repoRoot: repo },
      filesRoot: { root: repo, path: 'src/a.txt' },
    });
  });

  it('describes a plain folder outside git', async () => {
    const notes = join(dir, 'notes');
    writeFiles(notes, { 'x.md': 'x\n' });
    expect(await service.inspectInput(notes)).toEqual({
      kind: 'path',
      absPath: notes,
      isDir: true,
      git: null,
      filesRoot: { root: notes, path: '' },
    });
  });

  it('expands ~ with the user home', async () => {
    mkdirSync(join(userHome, 'notes'));
    const result = await service.inspectInput('~/notes');
    expect(result).toMatchObject({ kind: 'path', absPath: realpathSync(join(userHome, 'notes')) });
  });

  it('gives the same answer for a trailing slash, a .. segment and a symlink', async () => {
    const link = join(dir, 'link');
    symlinkSync(repo, link);
    const expected = await service.inspectInput(repo);
    expect(await service.inspectInput(repo + '/')).toEqual(expected);
    expect(await service.inspectInput(repo + '/src/../')).toEqual(expected);
    expect(await service.inspectInput(link)).toEqual(expected);
  });

  it('roots a file under the nearest existing files review', async () => {
    writeFiles(repo, { 'sub/x.txt': 'x\n' });
    await service.register(join(repo, 'sub'), { kind: 'files' });
    const result = await service.inspectInput(join(repo, 'sub/x.txt'));
    expect(result).toMatchObject({ kind: 'path', filesRoot: { root: join(repo, 'sub'), path: 'x.txt' } });
  });

  describe('rejects', () => {
    it('a relative path', async () => {
      await expect(service.inspectInput('foo')).rejects.toMatchObject({ name: 'GutterError', code: 'INVALID', message: expect.stringMatching(/absolute path/) });
    });

    it('a repo URL without a PR number', async () => {
      await expect(service.inspectInput('https://github.com/acme/widget')).rejects.toMatchObject({
        name: 'GutterError',
        code: 'INVALID',
        message: expect.stringMatching(/full URL/),
      });
    });

    it.each(['https://github.com/-x/widget/pull/7', 'https://github.com/../widget/pull/7', 'https://github.com/acme/../pull/7'])(
      'the PR URL %s, whose owner or repo is not a GitHub name',
      async (url) => {
        await expect(service.inspectInput(url)).rejects.toMatchObject({ name: 'GutterError', code: 'INVALID' });
      },
    );

    it('input containing a NUL byte', async () => {
      await expect(service.inspectInput(`${repo}/a\0b`)).rejects.toMatchObject({ name: 'GutterError', code: 'INVALID' });
      await expect(service.openInput(`${repo}/a\0b`)).rejects.toMatchObject({ name: 'GutterError', code: 'INVALID' });
    });

    it('empty and blank input', async () => {
      await expect(service.inspectInput('')).rejects.toMatchObject({ name: 'GutterError', code: 'INVALID' });
      await expect(service.inspectInput('   ')).rejects.toMatchObject({ name: 'GutterError', code: 'INVALID' });
    });

    it('a missing absolute path', async () => {
      await expect(service.inspectInput(join(dir, 'nope'))).rejects.toMatchObject({
        name: 'GutterError',
        code: 'INVALID',
        message: expect.stringMatching(/does not exist/),
      });
    });

    it('the user home itself', async () => {
      await expect(service.inspectInput(userHome)).rejects.toMatchObject({ name: 'GutterError', code: 'INVALID' });
    });
  });
});

describe('openInput', () => {
  it('opens a folder as a files review rooted at it', async () => {
    const result = await service.openInput(repo, { mode: 'files' });
    expect(result).toEqual({ id: expect.any(String), path: '', restored: false });
    const view = await service.view(result.id);
    expect(view.target).toEqual({ kind: 'files' });
    expect(view.repoRoot).toBe(repo);
  });

  it('opens a file as a files review rooted at its repo, focusing the file', async () => {
    const result = await service.openInput(join(repo, 'src/a.txt'), { mode: 'files' });
    expect(result).toMatchObject({ path: 'src/a.txt', restored: false });
    const view = await service.view(result.id);
    expect(view.target).toEqual({ kind: 'files' });
    expect(view.repoRoot).toBe(repo);
  });

  it('defaults to local changes inside git', async () => {
    const { id, path } = await service.openInput(repo);
    expect(path).toBeNull();
    expect((await service.view(id)).target).toEqual({ kind: 'local', base: 'HEAD', mergeBase: false });
  });

  it('defaults to a files review outside git', async () => {
    const notes = join(dir, 'notes');
    writeFiles(notes, { 'x.md': 'x\n' });
    const { id } = await service.openInput(notes);
    expect((await service.view(id)).target).toEqual({ kind: 'files' });
  });

  it('rejects local changes outside git', async () => {
    const notes = join(dir, 'notes');
    writeFiles(notes, { 'x.md': 'x\n' });
    await expect(service.openInput(notes, { mode: 'local' })).rejects.toMatchObject({
      name: 'GutterError',
      code: 'INVALID',
      message: expect.stringMatching(/not in a git repository/),
    });
  });

  describe('branch', () => {
    beforeEach(() => {
      gitSync(repo, 'checkout', '-q', '-b', 'topic');
      writeFiles(repo, { 'b.txt': 'b\n' });
      commitAll(repo, 'on topic');
      gitSync(repo, 'checkout', '-q', 'main');
    });

    it('diffs a branch against its merge base', async () => {
      const { id } = await service.openInput(repo, { mode: 'branch', spec: 'topic' });
      expect((await service.view(id)).target).toEqual({ kind: 'local', base: 'topic', mergeBase: true });
    });

    it('diffs a range', async () => {
      const { id } = await service.openInput(repo, { mode: 'branch', spec: 'main..topic' });
      expect((await service.view(id)).target).toEqual({ kind: 'range', base: 'main', head: 'topic', mergeBase: false });
    });

    it('rejects an unknown revision', async () => {
      await expect(service.openInput(repo, { mode: 'branch', spec: 'nope' })).rejects.toMatchObject({
        name: 'GutterError',
        code: 'INVALID',
        message: expect.stringMatching(/unknown revision/),
      });
    });

    it.each(['-x', '', '  ', 'https://github.com/acme/widget/pull/7'])('rejects the spec %j', async (spec) => {
      await expect(service.openInput(repo, { mode: 'branch', spec })).rejects.toMatchObject({ name: 'GutterError', code: 'INVALID' });
    });

    it('opens a branch literally named pr', async () => {
      gitSync(repo, 'branch', 'pr', 'topic');
      const { id } = await service.openInput(repo, { mode: 'branch', spec: 'pr' });
      expect((await service.view(id)).target).toEqual({ kind: 'local', base: 'pr', mergeBase: true });
    });

    it('treats the spec as a revision even when a folder has the same name', async () => {
      writeFiles(repo, { 'topic/x.txt': 'x\n' });
      const { id } = await service.openInput(repo, { mode: 'branch', spec: 'topic' });
      expect((await service.view(id)).target).toEqual({ kind: 'local', base: 'topic', mergeBase: true });
    });
  });

  describe('identity', () => {
    it('gives the same id for surrounding whitespace, a trailing slash and a symlink', async () => {
      const link = join(dir, 'link');
      symlinkSync(repo, link);
      const { id } = await service.openInput(repo);
      expect((await service.openInput('  ' + repo + '/\n')).id).toBe(id);
      expect((await service.openInput(link)).id).toBe(id);
      expect(await service.list()).toHaveLength(1);
    });

    it('gives the same id when opened twice', async () => {
      const first = await service.openInput(repo);
      const second = await service.openInput(repo);
      expect(second.id).toBe(first.id);
      expect(await service.list()).toHaveLength(1);
    });

    it('gives one review for concurrent opens', async () => {
      const [first, second] = await Promise.all([service.openInput(repo), service.openInput(repo)]);
      expect(second.id).toBe(first.id);
      expect(await service.list()).toHaveLength(1);
    });
  });

  describe('trashed duplicate', () => {
    async function openCommentedThenTrash() {
      writeFiles(repo, { 'src/a.txt': 'a2\n' });
      const { id } = await service.openInput(repo);
      await createCommentService(store).createThread(await service.context(id), {
        path: 'src/a.txt', side: 'new', startLine: 1, endLine: 1, contentHash: sha256Hex('a2\n'), body: 'bring me back', author: 'a',
      });
      await service.deleteReview(id);
      return id;
    }

    it('restores it with its comments instead of creating a new review', async () => {
      const id = await openCommentedThenTrash();
      expect(await service.openInput(repo)).toEqual({ id, path: null, restored: true });
      expect(await service.listTrash()).toEqual([]);
      const summaries = await service.list();
      expect(summaries).toHaveLength(1);
      expect(summaries[0]).toMatchObject({ id, openThreads: 1 });
      expect(await service.openInput(repo)).toMatchObject({ id, restored: false });
    });

    it('restores once and reports the same id when two opens race', async () => {
      const id = await openCommentedThenTrash();
      const results = await Promise.all([service.openInput(repo), service.openInput(repo)]);
      expect(results.map((r) => r.id)).toEqual([id, id]);
      expect(results.filter((r) => r.restored)).toHaveLength(1);
      expect(await service.list()).toHaveLength(1);
      expect(await service.listTrash()).toEqual([]);
    });
  });

  it('does not open a PR yet', async () => {
    await expect(service.openInput('https://github.com/acme/widget/pull/7')).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });
});
