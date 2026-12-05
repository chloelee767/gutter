import { mkdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCommentService } from './comments.js';
import { createReviewService, type LocalReviewService } from './review.js';
import { createStore } from './store.js';
import { initRepo, isolateGitConfig, tempDir, writeFiles } from './test-repo.js';

beforeAll(() => isolateGitConfig());

let dir: string;
let userHome: string;
let repo: string;
let service: LocalReviewService;

beforeEach(() => {
  dir = tempDir();
  userHome = join(dir, 'user-home');
  mkdirSync(userHome);
  repo = join(dir, 'repo');
  mkdirSync(repo);
  initRepo(repo, { 'src/a.txt': 'a\n' });
  const store = createStore({ home: join(dir, 'gutter-home') });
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
