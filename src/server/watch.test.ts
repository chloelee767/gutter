import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { commitAll, gitSync, initRepo, isolateGitConfig, tempDir, writeFiles } from '../core/test-repo.js';
import { classifyChange, watchTree, type TreeWatcher } from './watch.js';

beforeAll(() => isolateGitConfig());

describe('classifyChange', () => {
  it('ignores .git internals except HEAD, index and refs', () => {
    expect(classifyChange('src/a.go')).toBe('src/a.go');
    expect(classifyChange('.git/objects/ab/cdef')).toBeNull();
    expect(classifyChange('.git/index.lock')).toBeNull();
    expect(classifyChange('.git/HEAD')).toBe('*');
    expect(classifyChange('.git/index')).toBe('*');
    expect(classifyChange('.git/refs/heads/main')).toBe('*');
    expect(classifyChange('.git/refs/gutter/pr/1/head')).toBeNull();
    expect(classifyChange(null)).toBe('*');
  });

  it('ignores hidden and junk paths in a non-git root', () => {
    expect(classifyChange('node_modules/x/index.js', { git: false })).toBeNull();
    expect(classifyChange('docs/.cache/x', { git: false })).toBeNull();
    expect(classifyChange('docs/a.md', { git: false })).toBe('docs/a.md');
    expect(classifyChange(null, { git: false })).toBe('*');
  });

  it('keeps git behaviour when git is true', () => {
    expect(classifyChange('node_modules/x/index.js', { git: true })).toBe('node_modules/x/index.js');
    expect(classifyChange('.git/HEAD', { git: true })).toBe('*');
    expect(classifyChange('.git/objects/ab/cdef', { git: true })).toBeNull();
  });
});

describe('watchTree', () => {
  let dir: string;
  let watcher: TreeWatcher | null = null;

  beforeEach(() => {
    dir = tempDir('gutter-watch-');
    initRepo(dir, { 'a.txt': 'a\n' });
  });

  afterEach(() => {
    watcher?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function nextChange(): Promise<string[] | null> {
    return new Promise((resolve) => {
      const listeners = pending;
      listeners.push(resolve);
    });
  }
  let pending: ((paths: string[] | null) => void)[] = [];
  const onChange = (paths: string[] | null) => pending.shift()?.(paths);

  /** Resolves once a reported change includes `path`; earlier batches (e.g. its parent dir) are skipped. */
  async function changeIncluding(path: string): Promise<void> {
    while (!(await nextChange())?.includes(path));
  }

  it.each([false, true])('reports changed paths (forcePoll=%s)', async (forcePoll) => {
    pending = [];
    watcher = watchTree(dir, onChange, { debounceMs: 30, pollMs: 50, forcePoll });
    expect(watcher.mode).toBe(forcePoll ? 'poll' : 'watch');
    await new Promise((r) => setTimeout(r, 200));
    const change = changeIncluding('sub dir/new file.txt');
    mkdirSync(join(dir, 'sub dir'));
    writeFileSync(join(dir, 'sub dir', 'new file.txt'), 'x\n');
    await change;
  });

  it('reports paths relative to a root that is a subfolder of the repo when polling', async () => {
    pending = [];
    writeFiles(dir, { 'sub/b.txt': 'b\n' });
    commitAll(dir, 'add sub');
    watcher = watchTree(join(dir, 'sub'), onChange, { debounceMs: 30, pollMs: 50, forcePoll: true });
    await new Promise((r) => setTimeout(r, 200));
    const change = nextChange();
    writeFileSync(join(dir, 'a.txt'), 'outside the root\n');
    writeFileSync(join(dir, 'sub', 'b.txt'), 'changed\n');
    expect(await change).toEqual(['b.txt']);
  });

  it('reports a moved HEAD as a global change when polling', async () => {
    pending = [];
    watcher = watchTree(dir, onChange, { debounceMs: 30, pollMs: 50, forcePoll: true });
    await new Promise((r) => setTimeout(r, 200));
    const change = nextChange();
    gitSync(dir, 'commit', '-q', '--allow-empty', '-m', 'second');
    expect(await change).toBeNull();
  });

  it('polls only the tracked files of a non-git root', async () => {
    pending = [];
    const folder = join(dir, 'folder');
    mkdirSync(folder);
    writeFileSync(join(folder, 'watched.md'), 'a\n');
    writeFileSync(join(folder, 'other.md'), 'a\n');
    watcher = watchTree(folder, onChange, { debounceMs: 30, pollMs: 50, forcePoll: true, git: false, tracked: () => ['watched.md'] });
    await new Promise((r) => setTimeout(r, 200));
    const change = nextChange();
    writeFileSync(join(folder, 'other.md'), 'changed but untracked\n');
    writeFileSync(join(folder, 'watched.md'), 'changed\n');
    expect(await change).toEqual(['watched.md']);
  });

  it('waits for a root that does not exist yet', async () => {
    pending = [];
    const later = join(dir, 'later');
    watcher = watchTree(later, onChange, { debounceMs: 30 });
    expect(watcher.mode).toBe('waiting');
    mkdirSync(later);
    await new Promise((r) => setTimeout(r, 1300));
    expect(watcher.mode).toBe('watch');
  });
});
