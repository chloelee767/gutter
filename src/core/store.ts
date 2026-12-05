import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ReviewRecord } from '../shared/types.js';
import { GutterError, type ReviewStore } from './contracts.js';
import { SHA256_HEX, sha256Hex } from './hash.js';
import { readTrashRetentionDays } from './config.js';
import { withLock, writeFileAtomic } from './fs-atomic.js';

export function defaultHome(): string {
  return process.env.GUTTER_HOME || join(homedir(), '.gutter');
}

/** Total UTF-16 units of snapshot text kept in memory. */
const SNAPSHOT_CACHE_CHARS = 32_000_000;
const TOUCH_INTERVAL_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
export const SNAPSHOT_MAX_AGE_MS = 7 * DAY_MS;
const SNAPSHOT_NAME = /^([0-9a-f]{64})\.txt$/;
/** `<reviewId>.<deletedAtMs>.json` */
const TRASH_NAME = /^([A-Za-z0-9_-]{1,128})\.(\d+)\.json$/;
/** Review ids end up in file names. */
const REVIEW_ID = /^[A-Za-z0-9_-]{1,128}$/;

function isReviewRecord(value: unknown): value is ReviewRecord {
  const record = value as ReviewRecord;
  return (
    typeof record === 'object' &&
    record !== null &&
    record.schemaVersion === 1 &&
    typeof record.id === 'string' &&
    Array.isArray(record.threads)
  );
}

function isFromNewerVersion(value: unknown): boolean {
  const version = (value as { schemaVersion?: unknown } | null)?.schemaVersion;
  return typeof version === 'number' && version > 1;
}

function readTextOrNull(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function readDirOrEmpty(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    if (err instanceof SyntaxError) return err;
    throw err;
  }
}

function serialize(record: ReviewRecord): string {
  return JSON.stringify(record, null, 2) + '\n';
}

export interface GcResult {
  removed: number;
}

export class FileReviewStore implements ReviewStore {
  private readonly snapshotCache = new Map<string, string>();
  private snapshotCacheChars = 0;
  private readonly touchedAt = new Map<string, number>();

  constructor(readonly home: string = defaultHome()) {}

  get reviewsDir(): string {
    return join(this.home, 'reviews');
  }

  get trashDir(): string {
    return join(this.home, 'trash');
  }

  get snapshotsDir(): string {
    return join(this.home, 'snapshots');
  }

  private get gcStampFile(): string {
    return join(this.home, 'gc-stamp');
  }

  reviewFile(reviewId: string): string {
    if (!REVIEW_ID.test(reviewId)) throw new GutterError('INVALID', `invalid review id: ${JSON.stringify(reviewId)}`);
    return join(this.reviewsDir, `${reviewId}.json`);
  }

  private lockFile(reviewId: string): string {
    return join(this.home, 'locks', `${reviewId}.lock`);
  }

  private snapshotFile(hash: string): string {
    return join(this.snapshotsDir, `${hash}.txt`);
  }

  /**
   * A corrupted record is moved aside (never silently discarded) and treated as absent.
   * A record from a newer gutter is left alone and refused.
   */
  private readRecordFile(file: string): ReviewRecord | null {
    const value = readJson(file);
    if (value === undefined) return null;
    if (isReviewRecord(value)) {
      if (typeof value.viewed !== 'object' || value.viewed === null) value.viewed = {};
      return value;
    }
    if (isFromNewerVersion(value)) {
      throw new GutterError('INVALID', `${file} was written by a newer version of gutter`);
    }
    const quarantined = `${file}.corrupt-${Date.now()}`;
    try {
      renameSync(file, quarantined);
    } catch (err) {
      // Another process moved it aside first.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    process.emitWarning(`gutter: corrupted store file moved to ${quarantined}`);
    return null;
  }

  async read(reviewId: string): Promise<ReviewRecord | null> {
    return this.readRecordFile(this.reviewFile(reviewId));
  }

  /** The file is only rewritten when the record actually changed. */
  async update(reviewId: string, fn: (record: ReviewRecord) => ReviewRecord | void): Promise<ReviewRecord> {
    const file = this.reviewFile(reviewId);
    return withLock(this.lockFile(reviewId), () => {
      const existing = this.readRecordFile(file);
      if (!existing) throw new GutterError('NOT_FOUND', `review ${reviewId} not found`);
      const before = serialize(existing);
      const record = fn(existing) ?? existing;
      if (record.id !== reviewId) throw new GutterError('INVALID', `cannot change a review's id (${reviewId} -> ${record.id})`);
      const after = serialize(record);
      if (after !== before) writeFileAtomic(file, after);
      return record;
    });
  }

  async ensure(record: ReviewRecord): Promise<ReviewRecord> {
    const file = this.reviewFile(record.id);
    return withLock(this.lockFile(record.id), () => {
      const existing = this.readRecordFile(file);
      if (existing) return existing;
      writeFileAtomic(file, serialize(record));
      return record;
    });
  }

  async remove(reviewId: string, opts: { onlyWithoutThreads?: boolean } = {}): Promise<boolean> {
    const file = this.reviewFile(reviewId);
    return withLock(this.lockFile(reviewId), () => {
      const existing = this.readRecordFile(file);
      if (!existing) throw new GutterError('NOT_FOUND', `review ${reviewId} not found`);
      if (opts.onlyWithoutThreads && existing.threads.length > 0) return false;
      rmSync(file);
      return true;
    });
  }

  async list(): Promise<ReviewRecord[]> {
    const records: ReviewRecord[] = [];
    for (const name of readDirOrEmpty(this.reviewsDir)) {
      if (!name.endsWith('.json')) continue;
      try {
        const record = this.readRecordFile(join(this.reviewsDir, name));
        if (record) records.push(record);
      } catch {
        // Unreadable (permissions, newer version): skip it rather than fail the whole listing.
      }
    }
    return records;
  }

  /**
   * Stores content by hash. An existing snapshot gets its mtime refreshed (at
   * most hourly), so garbage collection keeps versions that are still being served.
   */
  async writeSnapshot(content: string): Promise<string> {
    const hash = sha256Hex(content);
    const file = this.snapshotFile(hash);
    const touched = this.touchedAt.get(file);
    if (touched !== undefined && Date.now() - touched < TOUCH_INTERVAL_MS) return hash;
    if (existsSync(file)) {
      const now = new Date();
      try {
        utimesSync(file, now, now);
      } catch {
        writeFileAtomic(file, content);
      }
    } else {
      writeFileAtomic(file, content);
    }
    this.touchedAt.set(file, Date.now());
    this.cacheSnapshot(file, content);
    return hash;
  }

  async readSnapshot(hash: string): Promise<string | null> {
    return this.readSnapshotSync(hash);
  }

  /** Synchronous lookup, for the (synchronous) anchoring code. */
  readSnapshotSync(hash: string): string | null {
    if (!SHA256_HEX.test(hash)) return null;
    const file = this.snapshotFile(hash);
    const cached = this.snapshotCache.get(file);
    if (cached !== undefined) return cached;
    const content = readTextOrNull(file);
    if (content === null) return null;
    // A truncated or tampered file must not be taken for that version.
    if (sha256Hex(content) !== hash) return null;
    this.cacheSnapshot(file, content);
    return content;
  }

  private cacheSnapshot(key: string, content: string): void {
    if (this.snapshotCache.has(key) || content.length > SNAPSHOT_CACHE_CHARS / 4) return;
    while (this.snapshotCacheChars + content.length > SNAPSHOT_CACHE_CHARS) {
      this.uncacheSnapshot(this.snapshotCache.keys().next().value!);
    }
    this.snapshotCache.set(key, content);
    this.snapshotCacheChars += content.length;
  }

  private uncacheSnapshot(key: string): void {
    const content = this.snapshotCache.get(key);
    if (content === undefined) return;
    this.snapshotCache.delete(key);
    this.snapshotCacheChars -= content.length;
  }

  private trashEntries(reviewId?: string): { file: string; id: string; deletedAt: number }[] {
    const entries: { file: string; id: string; deletedAt: number }[] = [];
    for (const name of readDirOrEmpty(this.trashDir)) {
      const match = TRASH_NAME.exec(name);
      if (!match || (reviewId !== undefined && match[1] !== reviewId)) continue;
      entries.push({ file: join(this.trashDir, name), id: match[1]!, deletedAt: Number(match[2]) });
    }
    return entries.sort((a, b) => b.deletedAt - a.deletedAt);
  }

  /** Moves the record out of `reviews/`, keeping it restorable until `purgeExpiredTrash` removes it. */
  async trash(reviewId: string, opts: { onlyWithoutThreads?: boolean; now?: number } = {}): Promise<boolean> {
    const file = this.reviewFile(reviewId);
    return withLock(this.lockFile(reviewId), () => {
      const existing = this.readRecordFile(file);
      if (!existing) throw new GutterError('NOT_FOUND', `review ${reviewId} not found`);
      if (opts.onlyWithoutThreads && existing.threads.length > 0) return false;
      mkdirSync(this.trashDir, { recursive: true, mode: 0o700 });
      renameSync(file, join(this.trashDir, `${reviewId}.${opts.now ?? Date.now()}.json`));
      return true;
    });
  }

  /** Trashed reviews, most recently deleted first. */
  async listTrash(): Promise<{ record: ReviewRecord; deletedAt: number }[]> {
    const trashed: { record: ReviewRecord; deletedAt: number }[] = [];
    for (const entry of this.trashEntries()) {
      try {
        const record = this.readRecordFile(entry.file);
        if (record) trashed.push({ record, deletedAt: entry.deletedAt });
      } catch {
        // Unreadable: skip it rather than fail the whole listing.
      }
    }
    return trashed;
  }

  /** Puts the most recently trashed record of the review back. */
  async restore(reviewId: string): Promise<void> {
    const file = this.reviewFile(reviewId);
    return withLock(this.lockFile(reviewId), () => {
      const [latest] = this.trashEntries(reviewId);
      if (!latest) throw new GutterError('NOT_FOUND', `no trashed review ${reviewId}`);
      if (existsSync(file)) {
        throw new GutterError(
          'CONFLICT',
          `review ${reviewId} exists again (its target was opened after the delete); delete it first, or \`gutter reviews purge ${reviewId}\` the trashed one`,
        );
      }
      renameSync(latest.file, file);
    });
  }

  /** Permanently deletes every trashed record of the review. */
  async purge(reviewId: string): Promise<void> {
    this.reviewFile(reviewId);
    return withLock(this.lockFile(reviewId), () => {
      const entries = this.trashEntries(reviewId);
      if (entries.length === 0) throw new GutterError('NOT_FOUND', `no trashed review ${reviewId}`);
      for (const entry of entries) rmSync(entry.file, { force: true });
    });
  }

  /** Permanently deletes trashed records older than `trashRetentionDays` (config.json); resolves how many. */
  async purgeExpiredTrash(now = Date.now()): Promise<number> {
    const maxAgeMs = readTrashRetentionDays(this.home) * DAY_MS;
    let purged = 0;
    for (const entry of this.trashEntries()) {
      if (now - entry.deletedAt <= maxAgeMs) continue;
      rmSync(entry.file, { force: true });
      purged++;
    }
    return purged;
  }

  /** Runs `collectGarbage` unless it already ran (in any process) within the last day. */
  async collectGarbageIfDue(now = Date.now()): Promise<GcResult | null> {
    try {
      if (now - statSync(this.gcStampFile).mtimeMs < DAY_MS) return null;
    } catch {
      // Never ran.
    }
    writeFileAtomic(this.gcStampFile, new Date(now).toISOString() + '\n');
    return this.collectGarbage(now);
  }

  /**
   * Deletes snapshots that no thread refers to (as its original or current
   * version) and that were not written or served for `SNAPSHOT_MAX_AGE_MS`.
   */
  async collectGarbage(now = Date.now()): Promise<GcResult> {
    await this.purgeExpiredTrash(now);
    const referenced = new Set<string>();
    // A trashed review keeps its snapshots: restoring it needs them to re-anchor its comments.
    const recordFiles = [
      ...readDirOrEmpty(this.reviewsDir).filter((name) => name.endsWith('.json')).map((name) => join(this.reviewsDir, name)),
      ...this.trashEntries().map((entry) => entry.file),
    ];
    for (const file of recordFiles) {
      let record: ReviewRecord | null;
      try {
        record = this.readRecordFile(file);
      } catch {
        // Cannot tell what an unreadable record refers to: keep everything.
        return { removed: 0 };
      }
      for (const thread of record?.threads ?? []) {
        referenced.add(thread.anchor.original.docHash);
        referenced.add(thread.anchor.current.docHash);
      }
    }

    let removed = 0;
    for (const name of readDirOrEmpty(this.snapshotsDir)) {
      const hash = SNAPSHOT_NAME.exec(name)?.[1];
      if (!hash || referenced.has(hash)) continue;
      const file = join(this.snapshotsDir, name);
      try {
        if (now - statSync(file).mtimeMs <= SNAPSHOT_MAX_AGE_MS) continue;
        rmSync(file);
        this.uncacheSnapshot(file);
        this.touchedAt.delete(file);
        removed++;
      } catch {
        // Already gone.
      }
    }
    return { removed };
  }
}

export function createStore(opts: { home?: string } = {}): FileReviewStore {
  return new FileReviewStore(opts.home ?? defaultHome());
}
