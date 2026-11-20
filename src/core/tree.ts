// Directory listings for files reviews: lazy per-directory tree and a bounded walk for non-git roots.

import type { Dirent } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { TreeEntry, TreeListing } from '../shared/types.js';
import { GutterError } from './contracts.js';
import { checkIgnored } from './git.js';
import { isUnder } from './roots.js';

export const JUNK_NAMES: ReadonlySet<string> = new Set([
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.tox',
  'target',
  'dist',
  'build',
  '.next',
  '.cache',
  '.gradle',
  '.idea',
  '.DS_Store',
]);

function isSkippedName(name: string): boolean {
  return name.startsWith('.') || JUNK_NAMES.has(name);
}

export function isJunkPath(relPath: string): boolean {
  return relPath.split('/').some(isSkippedName);
}

/** Kind of an entry, or null when it should not be shown (special file, broken link, or a link leaving the root). */
async function entryKind(entry: Dirent, abs: string, realRoot: string): Promise<'dir' | 'file' | null> {
  if (!entry.isSymbolicLink()) return entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : null;
  try {
    if (!isUnder(await realpath(abs), realRoot)) return null;
    const info = await stat(abs);
    return info.isDirectory() ? 'dir' : info.isFile() ? 'file' : null;
  } catch {
    return null;
  }
}

function byDirsThenName(a: TreeEntry, b: TreeEntry): number {
  if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

export function isGitDirPath(relPath: string): boolean {
  // Case-insensitive: `.GIT` is `.git` on macOS and Windows file systems.
  return relPath.split(/[\\/]/).some((segment) => segment.toLowerCase() === '.git');
}

/** Lists one directory (`dir` is root-relative, '' for the root). In a git root, ignored entries and `.git` are dropped. */
export async function listDirectory(root: string, dir: string, git: boolean, cap = 5000): Promise<TreeListing> {
  const realRoot = await realpath(root).catch(() => {
    throw new GutterError('NOT_FOUND', `folder ${root} no longer exists`);
  });
  const absDir = join(root, dir);
  const realDir = await realpath(absDir).catch(() => {
    throw new GutterError('NOT_FOUND', `no such directory: ${dir}`);
  });
  if (!isUnder(realDir, realRoot)) throw new GutterError('INVALID', `${dir} is outside the review root`);
  if (isGitDirPath(relative(realRoot, realDir))) throw new GutterError('INVALID', `listing ${dir} is not allowed (inside .git)`);
  if (!(await stat(realDir)).isDirectory()) throw new GutterError('INVALID', `not a directory: ${dir}`);

  const dirents = await readdir(absDir, { withFileTypes: true });
  const candidates = dirents.filter((d) => (git ? d.name !== '.git' : !isSkippedName(d.name)));
  const ignored = git
    ? await checkIgnored(root, candidates.map((d) => (dir === '' ? d.name : `${dir}/${d.name}`)))
    : new Set<string>();

  const entries: TreeEntry[] = [];
  for (const d of candidates) {
    const path = dir === '' ? d.name : `${dir}/${d.name}`;
    if (ignored.has(path)) continue;
    const kind = await entryKind(d, join(absDir, d.name), realRoot);
    if (kind !== null) entries.push({ name: d.name, path, kind });
  }
  entries.sort(byDirsThenName);
  return { dir, entries: entries.slice(0, cap), truncated: entries.length > cap };
}

/** Bounded walk of a non-git root: skips hidden and junk entries; does not descend into symlinked directories. */
export async function walkFiles(root: string, cap = 50_000): Promise<string[]> {
  const realRoot = await realpath(root);
  const files: string[] = [];
  const pending = [''];
  while (pending.length > 0 && files.length < cap) {
    const dir = pending.pop()!;
    const dirents = await readdir(join(root, dir), { withFileTypes: true }).catch(() => []);
    for (const d of dirents) {
      if (isSkippedName(d.name)) continue;
      const path = dir === '' ? d.name : `${dir}/${d.name}`;
      if (d.isDirectory()) pending.push(path);
      else if ((await entryKind(d, join(root, path), realRoot)) === 'file') {
        files.push(path);
        if (files.length >= cap) break;
      }
    }
  }
  return files;
}
