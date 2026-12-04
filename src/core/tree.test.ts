import { mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCommentService } from './comments.js';
import { createReviewService } from './review.js';
import { createStore } from './store.js';
import { initRepo, isolateGitConfig, tempDir, writeFiles } from './test-repo.js';
import { isJunkPath, listDirectory, walkFiles } from './tree.js';

beforeAll(() => isolateGitConfig());

let dir: string;
let root: string;

beforeEach(() => {
  dir = tempDir();
  root = join(dir, 'root');
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('listDirectory (non-git)', () => {
  it('lists dirs first, skipping hidden and junk entries', async () => {
    writeFiles(root, { 'a.md': 'a', 'docs/b.md': 'b', '.hidden/x': 'x', 'node_modules/y': 'y', '.env': 'E' });
    const listing = await listDirectory(root, '', false);
    expect(listing).toEqual({
      dir: '',
      truncated: false,
      entries: [
        { name: 'docs', path: 'docs', kind: 'dir' },
        { name: 'a.md', path: 'a.md', kind: 'file' },
      ],
    });
  });

  it('lists a subdirectory with root-relative paths', async () => {
    writeFiles(root, { 'docs/b.md': 'b', 'docs/sub/c.md': 'c' });
    const listing = await listDirectory(root, 'docs', false);
    expect(listing.entries).toEqual([
      { name: 'sub', path: 'docs/sub', kind: 'dir' },
      { name: 'b.md', path: 'docs/b.md', kind: 'file' },
    ]);
  });

  it('sorts names ignoring case, dirs first', async () => {
    writeFiles(root, { 'B.md': 'b', 'a.md': 'a', 'Z/c.md': 'c', 'y/d.md': 'd' });
    const listing = await listDirectory(root, '', false);
    expect(listing.entries.map((e) => e.name)).toEqual(['y', 'Z', 'a.md', 'B.md']);
  });

  it('caps the entries and reports truncation', async () => {
    writeFiles(root, Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((n) => [`${n}.txt`, n])));
    const listing = await listDirectory(root, '', false, 5);
    expect(listing.entries).toHaveLength(5);
    expect(listing.truncated).toBe(true);
  });

  it('shows only symlinks whose target stays inside the root', async () => {
    const outside = join(dir, 'outside');
    writeFiles(outside, { 'secret.txt': 's' });
    writeFiles(root, { 'real.txt': 'r' });
    symlinkSync(outside, join(root, 'out-dir'));
    symlinkSync(join(outside, 'secret.txt'), join(root, 'out-file'));
    symlinkSync(join(root, 'real.txt'), join(root, 'in-file'));
    const listing = await listDirectory(root, '', false);
    expect(listing.entries.map((e) => `${e.kind}:${e.name}`)).toEqual(['file:in-file', 'file:real.txt']);
  });

  it('refuses a directory reached through a symlink out of the root', async () => {
    writeFiles(join(dir, 'outside'), { 'secret.txt': 's' });
    mkdirSync(root, { recursive: true });
    symlinkSync(join(dir, 'outside'), join(root, 'link'));
    await expect(listDirectory(root, 'link', false)).rejects.toMatchObject({ code: 'INVALID' });
  });
});

describe('listDirectory (git)', () => {
  it('drops .git and ignored entries but keeps other dotfiles', async () => {
    mkdirSync(root, { recursive: true });
    initRepo(root, { '.gitignore': 'out/\n*.log\n', '.github/ci.yml': 'ci', 'src/a.ts': 'a' });
    writeFiles(root, { 'out/x': 'x', 'a.log': 'log' });
    const listing = await listDirectory(root, '', true);
    expect(listing.entries.map((e) => e.name)).toEqual(['.github', 'src', '.gitignore']);
  });

  it('lists a tracked file that matches an ignore pattern', async () => {
    mkdirSync(root, { recursive: true });
    initRepo(root, { 'kept.log': 'tracked', 'src/a.ts': 'a' });
    writeFiles(root, { '.gitignore': '*.log\n', 'new.log': 'untracked' });
    const listing = await listDirectory(root, '', true);
    expect(listing.entries.map((e) => e.name)).toEqual(['src', '.gitignore', 'kept.log']);
  });

  it('drops ignored entries in a nested directory', async () => {
    mkdirSync(root, { recursive: true });
    initRepo(root, { '.gitignore': 'out/\n*.log\n', 'src/a.ts': 'a' });
    writeFiles(root, { 'src/out/x': 'x', 'src/b.log': 'log', 'src/sub/c.ts': 'c' });
    const listing = await listDirectory(root, 'src', true);
    expect(listing.entries.map((e) => e.path)).toEqual(['src/sub', 'src/a.ts']);
  });
});

describe('listDirectory errors', () => {
  it('refuses a file as the directory', async () => {
    writeFiles(root, { 'a.md': 'a' });
    await expect(listDirectory(root, 'a.md', false)).rejects.toMatchObject({ code: 'INVALID', message: 'not a directory: a.md' });
  });

  it('refuses to list .git, directly or through a symlink', async () => {
    mkdirSync(root, { recursive: true });
    initRepo(root, { 'a.md': 'a' });
    symlinkSync(join(root, '.git'), join(root, 'gitdir'));
    await expect(listDirectory(root, '.git', true)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(listDirectory(root, '.git/refs', true)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(listDirectory(root, 'gitdir', true)).rejects.toMatchObject({ code: 'INVALID' });
  });

  it('reports a vanished root as NOT_FOUND', async () => {
    await expect(listDirectory(root, '', false)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('walkFiles', () => {
  it('skips hidden and junk entries', async () => {
    writeFiles(root, { 'a.md': 'a', 'docs/b.md': 'b', '.hidden/x': 'x', 'docs/node_modules/y': 'y', '.env': 'E' });
    expect((await walkFiles(root)).sort()).toEqual(['a.md', 'docs/b.md']);
  });

  it('stops at the cap', async () => {
    writeFiles(root, Object.fromEntries(['a', 'b', 'c', 'd'].map((n) => [`${n}/f.txt`, n])));
    expect(await walkFiles(root, 3)).toHaveLength(3);
  });
});

describe('isJunkPath', () => {
  it('flags any hidden or junk segment', () => {
    expect(isJunkPath('a/node_modules/b.js')).toBe(true);
    expect(isJunkPath('a/.git/config')).toBe(true);
    expect(isJunkPath('a/b.md')).toBe(false);
  });
});

describe('service.allFiles / listTree for a non-git files review', () => {
  it('walks the folder and lists lazily', async () => {
    writeFiles(root, { 'b.md': 'b', 'a/c.md': 'c', 'node_modules/x.js': 'x' });
    const store = createStore({ home: join(dir, 'gutter-home') });
    const service = createReviewService({ store, comments: createCommentService(store), userHome: join(dir, 'home') });
    const id = await service.register(root, { kind: 'files' });
    expect(await service.allFiles(id)).toEqual(['a/c.md', 'b.md']);
    expect((await service.listTree(id, 'a')).entries).toEqual([{ name: 'c.md', path: 'a/c.md', kind: 'file' }]);
    await expect(service.listTree(id, '../x')).rejects.toMatchObject({ code: 'INVALID' });
  });
});
