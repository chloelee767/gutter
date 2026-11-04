// Managed, read-only worktrees under $GUTTER_HOME/worktrees (one per range/PR review).

import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { GutterError } from './contracts.js';
import { ensurePrivateDir, withLock } from './fs-atomic.js';
import { git, gitRaw } from './git.js';
import { worktreesDir } from './paths.js';

// Checkouts in managed worktrees must not run the user's hooks.
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];

/** Checkouts and clones of big repos take minutes; a dead holder is still detected at once by its pid. */
const SLOW_GIT_LOCK = { timeoutMs: 30 * 60_000, staleMs: 30 * 60_000, retryMs: 100 };

/** Cross-process lock for slow git operations on a managed dir (server, CLI and agents may race); `key` names the dir. */
export function withDirLock<T>(home: string, key: string, fn: () => Promise<T>): Promise<T> {
  return withLock(join(home, 'locks', `dir-${basename(key)}.lock`), fn, SLOW_GIT_LOCK);
}

export function worktreePath(home: string, repoRoot: string, reviewId: string): string {
  return join(worktreesDir(home), `${basename(repoRoot)}-${reviewId}`);
}

function assertManaged(home: string, path: string): void {
  const root = resolve(worktreesDir(home));
  if (!resolve(path).startsWith(root + sep)) throw new Error(`refusing to touch a worktree outside ${root}: ${path}`);
}

async function headOf(path: string): Promise<string | null> {
  if (!existsSync(join(path, '.git'))) return null;
  const result = await gitRaw(path, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => null);
  return result?.code === 0 ? result.stdout.toString('utf8').trim() : null;
}

/** Creates the worktree at `oid`, or moves it there. */
export async function ensureWorktree(home: string, repoRoot: string, path: string, oid: string): Promise<void> {
  assertManaged(home, path);
  if ((await headOf(path)) === oid) return;
  await withDirLock(home, path, () => checkoutWorktree(repoRoot, path, oid));
}

async function checkoutWorktree(repoRoot: string, path: string, oid: string): Promise<void> {
  const head = await headOf(path);
  if (head === oid) return;
  if (head !== null) {
    await git(path, [...NO_HOOKS, 'checkout', '--quiet', '--detach', '--force', oid]);
    return;
  }
  // Missing or broken (e.g. a half-created dir, or its repo registration was pruned).
  rmSync(path, { recursive: true, force: true });
  ensurePrivateDir(dirname(path));
  await git(repoRoot, ['worktree', 'prune']);
  await git(repoRoot, [...NO_HOOKS, 'worktree', 'add', '--quiet', '--force', '--detach', path, oid]);
}

export interface ManagedWorktree {
  path: string;
  /** Trailing review id of the directory name (`<repo>-<reviewId>`). */
  reviewId: string | null;
  /** Main repository, from the worktree's `.git` file. */
  repoRoot: string | null;
}

function repoOfWorktree(path: string): string | null {
  try {
    const dotGit = readFileSync(join(path, '.git'), 'utf8');
    const match = /^gitdir: (.+)$/m.exec(dotGit);
    if (!match) return null;
    const gitdir = isAbsolute(match[1]!) ? match[1]! : resolve(path, match[1]!);
    // <repo>/.git/worktrees/<name>
    const common = dirname(dirname(gitdir));
    return basename(common) === '.git' ? dirname(common) : common;
  } catch {
    return null;
  }
}

export function listManagedWorktrees(home: string): ManagedWorktree[] {
  const root = worktreesDir(home);
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  return names
    .map((name) => join(root, name))
    .filter((path) => {
      try {
        return statSync(path).isDirectory();
      } catch {
        return false;
      }
    })
    .map((path) => {
      const match = /-([0-9a-f]{16})$/.exec(basename(path));
      return { path, reviewId: match ? match[1]! : null, repoRoot: repoOfWorktree(path) };
    });
}

/** Removes a managed worktree (and its registration in the main repo when that still exists). */
export async function removeWorktree(home: string, worktree: ManagedWorktree): Promise<void> {
  assertManaged(home, worktree.path);
  const repo = worktree.repoRoot && existsSync(worktree.repoRoot) ? worktree.repoRoot : null;
  if (repo) {
    const removed = await gitRaw(repo, ['worktree', 'remove', '--force', '--force', worktree.path]);
    if (removed.code !== 0) rmSync(worktree.path, { recursive: true, force: true });
    await gitRaw(repo, ['worktree', 'prune']);
  } else {
    rmSync(worktree.path, { recursive: true, force: true });
  }
  if (existsSync(worktree.path)) throw new GutterError('CONFLICT', `could not remove ${worktree.path}`);
}

export function realpathOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}
