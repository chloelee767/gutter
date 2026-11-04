import { describe, expect, it } from 'vitest';
import { DraftStore, draftKeys, parseNewThreadKey } from './drafts';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
}

describe('draft keys', () => {
  it('round-trips new-thread keys, including paths with colons', () => {
    const ref = { path: 'dir/we:ird.go', side: 'old' as const, startLine: 3, endLine: 9 };
    expect(parseNewThreadKey(draftKeys.newThread('r1', ref), 'r1')).toEqual(ref);
  });

  it('does not parse keys of another review or other draft kinds', () => {
    const key = draftKeys.newThread('r1', { path: 'a.go', side: 'new', startLine: 1, endLine: 1 });
    expect(parseNewThreadKey(key, 'r2')).toBeNull();
    expect(parseNewThreadKey(draftKeys.reply('r1', 't_abc'), 'r1')).toBeNull();
  });

  it('separates replies and edits', () => {
    expect(draftKeys.reply('r1', 'x')).not.toBe(draftKeys.edit('r1', 'x'));
  });
});

describe('DraftStore', () => {
  it('saves, reads and removes drafts; blank text removes', () => {
    const storage = new MemoryStorage();
    const store = new DraftStore(() => storage);
    const key = draftKeys.reply('r1', 't1');
    store.set(key, 'wip');
    expect(store.body(key)).toBe('wip');
    store.set(key, '   ');
    expect(store.get(key)).toBeNull();
  });

  it('lists new-thread drafts of one file and side, sorted by line', () => {
    const storage = new MemoryStorage();
    const store = new DraftStore(() => storage);
    store.set(draftKeys.newThread('r1', { path: 'a.go', side: 'new', startLine: 9, endLine: 9 }), 'second', { contentHash: 'h' });
    store.set(draftKeys.newThread('r1', { path: 'a.go', side: 'new', startLine: 2, endLine: 4 }), 'first');
    store.set(draftKeys.newThread('r1', { path: 'a.go', side: 'old', startLine: 1, endLine: 1 }), 'old side');
    store.set(draftKeys.newThread('r1', { path: 'b.go', side: 'new', startLine: 1, endLine: 1 }), 'other file');
    store.set(draftKeys.newThread('r2', { path: 'a.go', side: 'new', startLine: 1, endLine: 1 }), 'other review');
    const list = store.listNewThreads('r1', 'a.go', 'new');
    expect(list.map((d) => [d.startLine, d.endLine, d.body, d.contentHash])).toEqual([
      [2, 4, 'first', undefined],
      [9, 9, 'second', 'h'],
    ]);
  });

  it('prunes drafts older than 30 days and unreadable entries', () => {
    const storage = new MemoryStorage();
    const store = new DraftStore(() => storage);
    const old = draftKeys.reply('r1', 'old');
    const fresh = draftKeys.reply('r1', 'fresh');
    storage.setItem(old, JSON.stringify({ body: 'x', savedAt: 0 }));
    storage.setItem(fresh, JSON.stringify({ body: 'y', savedAt: 40 * 86400_000 }));
    storage.setItem(draftKeys.reply('r1', 'junk'), '{not json');
    store.prune(41 * 86400_000);
    expect(store.get(old)).toBeNull();
    expect(store.body(fresh)).toBe('y');
    expect(storage.length).toBe(1);
  });

  it('survives storage that throws', () => {
    const store = new DraftStore(() => {
      throw new Error('denied');
    });
    expect(() => store.set('k', 'v')).not.toThrow();
    expect(store.body('k')).toBe('');
    expect(store.listNewThreads('r', 'a', 'new')).toEqual([]);
  });
});
