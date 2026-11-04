import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { gitSync, initRepo, isolateGitConfig, tempDir } from '../core/test-repo.js';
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

  it.each([false, true])('reports changed paths (forcePoll=%s)', async (forcePoll) => {
    pending = [];
    watcher = watchTree(dir, onChange, { debounceMs: 30, pollMs: 50, forcePoll });
    expect(watcher.mode).toBe(forcePoll ? 'poll' : 'watch');
    await new Promise((r) => setTimeout(r, 200));
    const change = nextChange();
    mkdirSync(join(dir, 'sub dir'));
    writeFileSync(join(dir, 'sub dir', 'new file.txt'), 'x\n');
    expect(await change).toContain('sub dir/new file.txt');
  });

  it('reports a moved HEAD as a global change when polling', async () => {
    pending = [];
    watcher = watchTree(dir, onChange, { debounceMs: 30, pollMs: 50, forcePoll: true });
    await new Promise((r) => setTimeout(r, 200));
    const change = nextChange();
    gitSync(dir, 'commit', '-q', '--allow-empty', '-m', 'second');
    expect(await change).toBeNull();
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
