import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCommentService } from './comments.js';
import { createReviewService, type LocalReviewService } from './review.js';
import { createStore } from './store.js';
import { gitSync, initRepo, isolateGitConfig, tempDir, writeFiles } from './test-repo.js';
import { forcesPath } from './targets.js';

beforeAll(() => isolateGitConfig());

let dir: string;
let service: LocalReviewService;

beforeEach(() => {
  dir = tempDir();
  const store = createStore({ home: join(dir, 'gutter-home') });
  service = createReviewService({ store, comments: createCommentService(store), userHome: join(dir, 'user-home') });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('plain folders', () => {
  let notes: string;

  beforeEach(() => {
    notes = join(dir, 'notes');
    writeFiles(notes, { 'sub/x.md': '# x\n', 'top.md': 'top\n' });
  });

  it('defaults to the folder of a lone file', async () => {
    expect(await service.parseTarget(notes, ['sub/x.md'])).toEqual({ repoRoot: join(notes, 'sub'), target: { kind: 'files' }, path: 'x.md' });
  });

  it('defaults to the folder named', async () => {
    expect(await service.parseTarget(notes, ['.'])).toEqual({ repoRoot: notes, target: { kind: 'files' }, path: '' });
  });

  it('reuses the nearest existing files review', async () => {
    await service.register(notes, { kind: 'files' });
    expect(await service.parseTarget(notes, ['sub/x.md'])).toEqual({ repoRoot: notes, target: { kind: 'files' }, path: 'sub/x.md' });

    await service.register(join(notes, 'sub'), { kind: 'files' });
    expect(await service.parseTarget(notes, ['sub/x.md'])).toEqual({ repoRoot: join(notes, 'sub'), target: { kind: 'files' }, path: 'x.md' });
    expect(await service.parseTarget(notes, ['top.md'])).toEqual({ repoRoot: notes, target: { kind: 'files' }, path: 'top.md' });
  });

  it('ignores an existing review of a sibling folder sharing a name prefix', async () => {
    writeFiles(join(dir, 'notes-old'), { 'a.md': 'a\n' });
    await service.register(notes, { kind: 'files' });
    expect((await service.parseTarget(dir, ['notes-old/a.md'])).repoRoot).toBe(join(dir, 'notes-old'));
  });

  it('uses --root when it contains the path', async () => {
    expect(await service.parseTarget(dir, [join(notes, 'sub/x.md')], { root: notes })).toEqual({
      repoRoot: notes,
      target: { kind: 'files' },
      path: 'sub/x.md',
    });
  });

  it('refuses a --root that does not contain the path', async () => {
    mkdirSync(join(dir, 'other'));
    await expect(service.parseTarget(dir, [join(notes, 'sub/x.md')], { root: join(dir, 'other') })).rejects.toMatchObject({ code: 'INVALID' });
  });

  it('refuses --root without a path target', async () => {
    await expect(service.parseTarget(notes, [], { root: notes })).rejects.toMatchObject({ code: 'INVALID' });
  });

  it('treats ../x as a path, not a range', async () => {
    expect(await service.parseTarget(join(notes, 'sub'), ['../top.md'])).toEqual({ repoRoot: notes, target: { kind: 'files' }, path: 'top.md' });
  });

  it('rejects a forced path that does not exist', async () => {
    await expect(service.parseTarget(notes, ['./missing.md'])).rejects.toMatchObject({ code: 'INVALID' });
  });

  it('refuses a file directly in the home directory', async () => {
    const userHome = join(dir, 'user-home');
    writeFiles(userHome, { 'notes.txt': 'x\n' });
    await expect(service.parseTarget(userHome, ['notes.txt'])).rejects.toMatchObject({
      code: 'INVALID',
      message: `refusing to open ${userHome} (your home directory) as a files review root; move the file into a folder, or pass --root <subfolder>`,
    });
  });

  it('refuses a folder containing the home directory, as a path, as --root and on register', async () => {
    mkdirSync(join(dir, 'user-home'));
    const refusal = {
      code: 'INVALID',
      message: `refusing to open ${dir} (a folder containing your home directory) as a files review root; move the file into a folder, or pass --root <subfolder>`,
    };
    await expect(service.parseTarget(dir, ['.'])).rejects.toMatchObject(refusal);
    await expect(service.parseTarget(dir, [join(notes, 'top.md')], { root: dir })).rejects.toMatchObject(refusal);
    await expect(service.register(dir, { kind: 'files' })).rejects.toMatchObject({ code: 'INVALID' });
  });
});

describe('git repositories', () => {
  let repo: string;

  beforeEach(() => {
    repo = join(dir, 'repo');
    mkdirSync(repo);
    initRepo(repo, { 'pkg/a.go': 'package pkg\n', 'README.md': 'hi\n' });
  });

  it('roots a path at the git toplevel', async () => {
    expect(await service.parseTarget(join(repo, 'pkg'), ['.'])).toEqual({ repoRoot: repo, target: { kind: 'files' }, path: 'pkg' });
    expect(await service.parseTarget(repo, ['pkg/a.go'])).toEqual({ repoRoot: repo, target: { kind: 'files' }, path: 'pkg/a.go' });
  });

  it('does not let a review of a folder above the repo take paths in the repo', async () => {
    const outer = join(dir, 'outer');
    const inner = join(outer, 'repo');
    writeFiles(outer, { 'x.txt': 'x\n' });
    mkdirSync(inner);
    initRepo(inner, { 'pkg/a.go': 'package pkg\n' });
    expect((await service.parseTarget(outer, ['x.txt'])).repoRoot).toBe(outer);
    await service.register(outer, { kind: 'files' });

    expect(await service.parseTarget(join(inner, 'pkg'), ['.'])).toEqual({ repoRoot: inner, target: { kind: 'files' }, path: 'pkg' });
  });

  it('reuses the nearest files review at or below the toplevel', async () => {
    await service.register(join(repo, 'pkg'), { kind: 'files' });
    expect(await service.parseTarget(repo, ['pkg/a.go'])).toEqual({ repoRoot: join(repo, 'pkg'), target: { kind: 'files' }, path: 'a.go' });
    expect(await service.parseTarget(repo, ['README.md'])).toEqual({ repoRoot: repo, target: { kind: 'files' }, path: 'README.md' });
  });

  it('rejects a word that is both a revision and a path', async () => {
    mkdirSync(join(repo, 'main'));
    await expect(service.parseTarget(repo, ['main'])).rejects.toMatchObject({
      code: 'AMBIGUOUS',
      message: '`main` is both a revision and a path; use `./main` for the path',
    });
    expect(await service.parseTarget(repo, ['./main'])).toEqual({ repoRoot: repo, target: { kind: 'files' }, path: 'main' });
  });

  it('keeps diff targets unchanged', async () => {
    gitSync(repo, 'branch', 'feature');
    expect(await service.parseTarget(repo, ['main'])).toEqual({ repoRoot: repo, target: { kind: 'local', base: 'main', mergeBase: true }, path: null });
    expect(await service.parseTarget(repo, ['main..feature'])).toEqual({
      repoRoot: repo,
      target: { kind: 'range', base: 'main', head: 'feature', mergeBase: false },
      path: null,
    });
    expect(await service.parseTarget(repo, [])).toEqual({ repoRoot: repo, target: { kind: 'local', base: 'HEAD', mergeBase: false }, path: null });
  });
});

describe('forcesPath', () => {
  it('forces ., .., ./, ../ and / prefixes', () => {
    for (const word of ['.', '..', './main', '../x', '/abs']) expect(forcesPath(word)).toBe(true);
    for (const word of ['main', 'a..b', '..b', '.hidden', 'HEAD']) expect(forcesPath(word)).toBe(false);
  });
});
