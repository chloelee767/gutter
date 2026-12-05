import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ReviewRecord, Thread } from '../shared/types.js';
import { FileReviewStore, SNAPSHOT_MAX_AGE_MS, createStore } from './store.js';
import { withLock, writeFileAtomic } from './fs-atomic.js';
import { sha256Hex } from './hash.js';

let home: string;
let store: FileReviewStore;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'gutter-store-'));
  store = createStore({ home });
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

function record(id: string, threads: Thread[] = []): ReviewRecord {
  return {
    schemaVersion: 1,
    id,
    repoRoot: '/repo',
    target: { kind: 'local', base: 'HEAD', mergeBase: false },
    title: 'Local changes',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    threads,
    viewed: {},
  };
}

function thread(id: string, docHash = 'a'.repeat(64)): Thread {
  const snapshot = { start: 0, end: 1, quote: 'x', prefix: '', suffix: '', docHash };
  return {
    id,
    path: 'a.go',
    side: 'new',
    anchor: { original: snapshot, current: snapshot },
    status: 'open',
    createdAt: '2026-01-01T00:00:00.000Z',
    comments: [],
  };
}

const mode = (file: string) => statSync(file).mode & 0o777;

describe('FileReviewStore', () => {
  it('defaults home to $GUTTER_HOME', () => {
    const previous = process.env.GUTTER_HOME;
    process.env.GUTTER_HOME = join(home, 'custom');
    try {
      expect(createStore().home).toBe(join(home, 'custom'));
    } finally {
      if (previous === undefined) delete process.env.GUTTER_HOME;
      else process.env.GUTTER_HOME = previous;
    }
  });

  it('returns null for a review without a record', async () => {
    expect(await store.read('nope')).toBeNull();
  });

  it('refuses review ids that are not plain file names', async () => {
    await expect(store.read('../x')).rejects.toMatchObject({ code: 'INVALID' });
  });

  it('creates with ensure and returns the existing record afterwards', async () => {
    await store.ensure(record('r1'));
    const again = await store.ensure({ ...record('r1'), title: 'other' });
    expect(again.title).toBe('Local changes');
    expect((await store.read('r1'))!.title).toBe('Local changes');
  });

  it('writes private dirs and files', async () => {
    await store.ensure(record('r1'));
    await store.writeSnapshot('hello');
    expect(mode(join(home, 'reviews'))).toBe(0o700);
    expect(mode(join(home, 'snapshots'))).toBe(0o700);
    expect(mode(join(home, 'reviews', 'r1.json'))).toBe(0o600);
    expect(mode(join(home, 'snapshots', `${sha256Hex('hello')}.txt`))).toBe(0o600);
  });

  it('removes a record, throwing NOT_FOUND when it is already gone', async () => {
    await store.ensure(record('r1'));
    await store.remove('r1');
    expect(await store.read('r1')).toBeNull();
    await expect(store.remove('r1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('keeps a record that has threads when removing only without threads', async () => {
    await store.ensure(record('r1'));
    expect(await store.remove('r1', { onlyWithoutThreads: true })).toBe(true);
    expect(await store.read('r1')).toBeNull();
    await store.ensure(record('r2', [thread('t_a')]));
    expect(await store.remove('r2', { onlyWithoutThreads: true })).toBe(false);
    expect(await store.read('r2')).not.toBeNull();
  });

  it('update throws NOT_FOUND for a missing record', async () => {
    await expect(store.update('missing', () => undefined)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('update accepts a returned record as well as in-place mutation', async () => {
    await store.ensure(record('r1'));
    await store.update('r1', (r) => ({ ...r, title: 'returned' }));
    expect((await store.read('r1'))!.title).toBe('returned');
    await store.update('r1', (r) => void (r.title = 'mutated'));
    expect((await store.read('r1'))!.title).toBe('mutated');
  });

  it('does not lose updates from concurrent read-modify-write callers', async () => {
    await store.ensure(record('r1'));
    const ids = Array.from({ length: 25 }, (_, i) => `t_${i}`);
    await Promise.all(ids.map((id) => store.update('r1', (r) => void r.threads.push(thread(id)))));
    expect((await store.read('r1'))!.threads.map((t) => t.id).sort()).toEqual([...ids].sort());
  });

  it('does not lose updates across separate store instances', async () => {
    await store.ensure(record('r1'));
    const other = createStore({ home });
    await Promise.all([
      store.update('r1', (r) => void r.threads.push(thread('t_a'))),
      other.update('r1', (r) => void r.threads.push(thread('t_b'))),
      store.update('r1', (r) => void r.threads.push(thread('t_c'))),
    ]);
    expect((await store.read('r1'))!.threads).toHaveLength(3);
  });

  it('does not rewrite the file when nothing changed', async () => {
    await store.ensure(record('r1'));
    const file = store.reviewFile('r1');
    utimesSync(file, new Date(0), new Date(0));
    await store.update('r1', () => undefined);
    expect(statSync(file).mtimeMs).toBe(0);
  });

  it('releases the lock when the mutation throws', async () => {
    await store.ensure(record('r1'));
    await expect(
      store.update('r1', () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await store.update('r1', (r) => void r.threads.push(thread('t_a')));
    expect((await store.read('r1'))!.threads).toHaveLength(1);
  });

  it('moves a corrupted record aside instead of discarding it', async () => {
    mkdirSync(join(home, 'reviews'), { recursive: true });
    writeFileSync(store.reviewFile('r1'), '{ not json');
    expect(await store.read('r1')).toBeNull();
    expect(readdirSync(join(home, 'reviews')).some((f) => f.includes('.corrupt-'))).toBe(true);

    await store.ensure(record('r1'));
    expect((await store.read('r1'))!.id).toBe('r1');
  });

  it('refuses, but keeps, a record written by a newer version', async () => {
    mkdirSync(join(home, 'reviews'), { recursive: true });
    writeFileSync(store.reviewFile('r1'), JSON.stringify({ schemaVersion: 2, id: 'r1' }));
    await expect(store.read('r1')).rejects.toMatchObject({ code: 'INVALID' });
    expect(readdirSync(join(home, 'reviews'))).toEqual(['r1.json']);
  });

  it('lists all readable records and skips broken ones', async () => {
    await store.ensure(record('r1'));
    await store.ensure(record('r2'));
    writeFileSync(join(home, 'reviews', 'bad.json'), '[]');
    writeFileSync(join(home, 'reviews', 'newer.json'), JSON.stringify({ schemaVersion: 2, id: 'newer' }));
    expect((await store.list()).map((r) => r.id).sort()).toEqual(['r1', 'r2']);
  });

  it('stores snapshots by content hash, shared by all reviews', async () => {
    const hash = await store.writeSnapshot('hello');
    expect(hash).toBe(sha256Hex('hello'));
    expect(await createStore({ home }).readSnapshot(hash)).toBe('hello');
    expect(await store.readSnapshot('b'.repeat(64))).toBeNull();
    expect(await store.readSnapshot('../../etc/passwd')).toBeNull();
  });

  it('ignores a snapshot file whose content does not match its name', async () => {
    const hash = sha256Hex('hello');
    mkdirSync(join(home, 'snapshots'), { recursive: true });
    writeFileSync(join(home, 'snapshots', `${hash}.txt`), 'hel');
    expect(await store.readSnapshot(hash)).toBeNull();
  });
});

describe('trash', () => {
  const day = 24 * 60 * 60 * 1000;

  it('moves a record out of the live listing and brings it back with its threads', async () => {
    await store.ensure(record('r1', [thread('t_a')]));
    await store.trash('r1');
    expect(await store.read('r1')).toBeNull();
    expect(await store.list()).toEqual([]);
    expect((await store.listTrash()).map((t) => t.record.id)).toEqual(['r1']);

    await store.restore('r1');
    expect((await store.read('r1'))?.threads.map((t) => t.id)).toEqual(['t_a']);
    expect(await store.listTrash()).toEqual([]);
  });

  it('throws NOT_FOUND for a review that does not exist or is not trashed', async () => {
    await expect(store.trash('r1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(store.restore('r1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(store.purge('r1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('keeps a record that has threads when trashing only without threads', async () => {
    await store.ensure(record('r1', [thread('t_a')]));
    expect(await store.trash('r1', { onlyWithoutThreads: true })).toBe(false);
    expect(await store.read('r1')).not.toBeNull();
  });

  it('refuses to restore over a review that exists again', async () => {
    await store.ensure(record('r1', [thread('t_a')]));
    await store.trash('r1');
    await store.ensure(record('r1'));
    await expect(store.restore('r1')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await store.read('r1'))?.threads).toEqual([]);
    expect(await store.listTrash()).toHaveLength(1);
  });

  it('keeps every deletion of the same review and restores the newest', async () => {
    await store.ensure(record('r1', [thread('t_old')]));
    await store.trash('r1', { now: 1000 });
    await store.ensure(record('r1', [thread('t_new')]));
    await store.trash('r1', { now: 2000 });

    expect((await store.listTrash()).map((t) => t.deletedAt)).toEqual([2000, 1000]);
    await store.restore('r1');
    expect((await store.read('r1'))?.threads.map((t) => t.id)).toEqual(['t_new']);
    expect((await store.listTrash()).map((t) => t.deletedAt)).toEqual([1000]);
  });

  it('purges every trashed record of a review', async () => {
    await store.ensure(record('r1'));
    await store.trash('r1', { now: 1000 });
    await store.ensure(record('r1'));
    await store.trash('r1', { now: 2000 });
    await store.ensure(record('r2'));
    await store.trash('r2');

    await store.purge('r1');
    expect((await store.listTrash()).map((t) => t.record.id)).toEqual(['r2']);
  });

  it('purges only records past the retention window, without waiting for the daily GC', async () => {
    const now = Date.now();
    await store.ensure(record('old'));
    await store.trash('old', { now: now - 7 * day - 1000 });
    await store.ensure(record('recent'));
    await store.trash('recent', { now: now - 6 * day });
    writeFileSync(join(home, 'gc-stamp'), 'ran just now\n');

    expect(await store.purgeExpiredTrash(now)).toBe(1);
    expect((await store.listTrash()).map((t) => t.record.id)).toEqual(['recent']);
  });

  it('takes the retention window from config.json', async () => {
    const now = Date.now();
    await store.ensure(record('r1'));
    await store.trash('r1', { now: now - 2 * day });
    expect(await store.purgeExpiredTrash(now)).toBe(0);

    writeFileSync(join(home, 'config.json'), JSON.stringify({ trashRetentionDays: 1 }));
    expect(await store.purgeExpiredTrash(now)).toBe(1);
  });

  it('skips a corrupt trashed record when listing', async () => {
    await store.ensure(record('r1'));
    await store.trash('r1');
    writeFileSync(join(home, 'trash', 'r2.1000.json'), '{ not json');
    expect((await store.listTrash()).map((t) => t.record.id)).toEqual(['r1']);
  });

  it('keeps the snapshots of a trashed review through garbage collection, then lets them go once it is purged', async () => {
    const old = new Date(Date.now() - SNAPSHOT_MAX_AGE_MS - 60_000);
    const hash = await store.writeSnapshot('anchored text');
    utimesSync(join(home, 'snapshots', `${hash}.txt`), old, old);
    await store.ensure(record('r1', [thread('t_a', hash)]));
    await store.trash('r1');

    expect(await store.collectGarbage()).toEqual({ removed: 0 });
    expect(await store.readSnapshot(hash)).toBe('anchored text');

    await store.purge('r1');
    expect(await store.collectGarbage()).toEqual({ removed: 1 });
  });

  it('purges expired trash during garbage collection', async () => {
    await store.ensure(record('r1'));
    await store.trash('r1', { now: Date.now() - 8 * day });
    await store.collectGarbage();
    expect(await store.listTrash()).toEqual([]);
  });
});

describe('snapshot garbage collection', () => {
  const old = new Date(Date.now() - SNAPSHOT_MAX_AGE_MS - 60_000);

  function age(hash: string): void {
    utimesSync(join(home, 'snapshots', `${hash}.txt`), old, old);
  }

  it('deletes only unreferenced snapshots older than 7 days', async () => {
    const original = await store.writeSnapshot('original');
    const current = await store.writeSnapshot('current');
    const unreferencedOld = await store.writeSnapshot('old');
    const unreferencedNew = await store.writeSnapshot('new');
    const t = thread('t_a', original);
    t.anchor.current = { ...t.anchor.current, docHash: current };
    await store.ensure(record('r1', [t]));
    for (const hash of [original, current, unreferencedOld]) age(hash);

    expect(await store.collectGarbage()).toEqual({ removed: 1 });
    const fresh = createStore({ home });
    expect(await fresh.readSnapshot(original)).toBe('original');
    expect(await fresh.readSnapshot(current)).toBe('current');
    expect(await fresh.readSnapshot(unreferencedOld)).toBeNull();
    expect(await fresh.readSnapshot(unreferencedNew)).toBe('new');
  });

  it('runs at most daily', async () => {
    const hash = await store.writeSnapshot('old');
    age(hash);
    expect(await store.collectGarbageIfDue()).toEqual({ removed: 1 });
    const again = await store.writeSnapshot('old again');
    age(again);
    expect(await createStore({ home }).collectGarbageIfDue()).toBeNull();
    expect(await store.collectGarbageIfDue(Date.now() + 25 * 60 * 60 * 1000)).toEqual({ removed: 1 });
  });

  it('keeps everything when a record cannot be read', async () => {
    const hash = await store.writeSnapshot('old');
    age(hash);
    mkdirSync(join(home, 'reviews'), { recursive: true });
    writeFileSync(join(home, 'reviews', 'newer.json'), JSON.stringify({ schemaVersion: 2, id: 'newer' }));
    expect(await store.collectGarbage()).toEqual({ removed: 0 });
  });
});

describe('writeFileAtomic', () => {
  it('replaces the file without leaving temp files behind', () => {
    const file = join(home, 'sub', 'x.json');
    writeFileAtomic(file, 'one');
    writeFileAtomic(file, 'two');
    expect(readFileSync(file, 'utf8')).toBe('two');
    expect(readdirSync(join(home, 'sub'))).toEqual(['x.json']);
  });
});

describe('withLock', () => {
  it('serializes critical sections', async () => {
    const lock = join(home, 'locks', 'a.lock');
    let inside = 0;
    let maxInside = 0;
    await Promise.all(
      Array.from({ length: 10 }, () =>
        withLock(lock, async () => {
          inside++;
          maxInside = Math.max(maxInside, inside);
          await new Promise((r) => setTimeout(r, 2));
          inside--;
        }),
      ),
    );
    expect(maxInside).toBe(1);
  });

  it('breaks a stale lock', async () => {
    const lock = join(home, 'locks', 'b.lock');
    mkdirSync(lock, { recursive: true });
    utimesSync(lock, new Date(0), new Date(0));
    await expect(withLock(lock, () => 'ok', { timeoutMs: 200 })).resolves.toBe('ok');
  });

  it('times out on a live lock', async () => {
    const lock = join(home, 'locks', 'c.lock');
    mkdirSync(lock, { recursive: true });
    await expect(withLock(lock, () => 'ok', { timeoutMs: 100 })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('takes over at once a lock whose holder process is dead', async () => {
    const lock = join(home, 'locks', 'd.lock');
    const deadPid = spawnSync(process.execPath, ['-e', '']).pid;
    mkdirSync(join(home, 'locks'), { recursive: true });
    writeFileSync(lock, JSON.stringify({ pid: deadPid, acquiredAt: Date.now(), token: 'x' }));
    await expect(withLock(lock, () => 'ok', { timeoutMs: 200 })).resolves.toBe('ok');
  });

  it('waits for a lock whose holder is alive', async () => {
    const lock = join(home, 'locks', 'e.lock');
    mkdirSync(join(home, 'locks'), { recursive: true });
    writeFileSync(lock, JSON.stringify({ pid: process.pid, acquiredAt: Date.now(), token: 'x' }));
    await expect(withLock(lock, () => 'ok', { timeoutMs: 100 })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it("a holder whose stale lock was taken over does not release the new holder's lock", async () => {
    const lock = join(home, 'locks', 'f.lock');
    let inside = 0;
    let maxInside = 0;
    const critical = (ms: number) => async () => {
      inside++;
      maxInside = Math.max(maxInside, inside);
      await new Promise((r) => setTimeout(r, ms));
      inside--;
    };
    const slow = withLock(lock, async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    await new Promise((r) => setTimeout(r, 20));
    const usurper = withLock(lock, critical(120), { staleMs: 10 });
    await slow;
    const waiter = withLock(lock, critical(5));
    await Promise.all([usurper, waiter]);
    expect(maxInside).toBe(1);
  });
});
