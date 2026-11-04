import { chmodSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { GutterError } from './contracts.js';

const checkedDirs = new Set<string>();

/** mkdir -p with mode 0700; also tightens a directory created by older versions. */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (checkedDirs.has(dir)) return;
  if ((statSync(dir).mode & 0o077) !== 0) chmodSync(dir, 0o700);
  checkedDirs.add(dir);
}

export function writeFileAtomic(file: string, data: string): void {
  ensurePrivateDir(dirname(file));
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, data, { mode: 0o600 });
    renameSync(temp, file);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

export interface LockOptions {
  retryMs?: number;
  /** How long to wait. Longer than `staleMs`, so a hung holder is eventually taken over. */
  timeoutMs?: number;
  /** A lock held longer than this is abandoned; one whose holder pid is dead is abandoned at once. */
  staleMs?: number;
}

interface LockOwner {
  pid: number;
  acquiredAt: number;
  token: string;
}

/** Raw lock content; `null` when it is not a readable file (e.g. a lock dir from older versions). */
function readRaw(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function parseOwner(raw: string | null): LockOwner | null {
  try {
    const owner = JSON.parse(raw ?? '') as LockOwner;
    return Number.isInteger(owner.pid) && typeof owner.acquiredAt === 'number' ? owner : null;
  } catch {
    return null;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function tryCreate(lockFile: string, owner: LockOwner): boolean {
  try {
    writeFileSync(lockFile, JSON.stringify(owner), { flag: 'wx', mode: 0o600 });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
}

/**
 * Removes the lock only if it still has the content we inspected: it is
 * atomically renamed aside first, and put back if someone re-acquired it in between.
 */
function removeIfUnchanged(lockFile: string, inspectedRaw: string | null): void {
  const aside = `${lockFile}.${process.pid}.${randomBytes(4).toString('hex')}.old`;
  try {
    renameSync(lockFile, aside);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  if (readRaw(aside) !== inspectedRaw) {
    try {
      linkSync(aside, lockFile);
    } catch {
      // Yet another process created a lock in the meantime; it keeps it.
    }
  }
  rmSync(aside, { recursive: true, force: true });
}

/** Removes the lock if its holder crashed or held it longer than `staleMs`. */
function breakIfAbandoned(lockFile: string, staleMs: number): boolean {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(lockFile).mtimeMs;
  } catch {
    return true;
  }
  const raw = readRaw(lockFile);
  const owner = parseOwner(raw);
  // An unparsable lock may be one being written right now, so only its age can condemn it.
  const age = Date.now() - (owner?.acquiredAt ?? mtimeMs);
  const abandoned = (owner !== null && !isAlive(owner.pid)) || age > staleMs;
  if (abandoned) removeIfUnchanged(lockFile, raw);
  return abandoned;
}

/** Cross-process mutex: a lock file created with O_EXCL that records its holder's pid. */
export async function withLock<T>(lockFile: string, fn: () => Promise<T> | T, options: LockOptions = {}): Promise<T> {
  const { retryMs = 20, timeoutMs = 15_000, staleMs = 10_000 } = options;
  ensurePrivateDir(dirname(lockFile));
  const owner: LockOwner = { pid: process.pid, acquiredAt: 0, token: randomBytes(8).toString('hex') };
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    owner.acquiredAt = Date.now();
    if (tryCreate(lockFile, owner)) break;
    if (breakIfAbandoned(lockFile, staleMs)) continue;
    if (Date.now() > deadline) throw new GutterError('CONFLICT', `timed out waiting for lock ${lockFile}`);
    await sleep(retryMs);
  }

  try {
    return await fn();
  } finally {
    const raw = readRaw(lockFile);
    if (parseOwner(raw)?.token === owner.token) removeIfUnchanged(lockFile, raw);
  }
}
