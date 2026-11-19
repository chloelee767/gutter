// Which folder a files review is rooted at, and which git repository a work tree belongs to.

import { statSync } from 'node:fs';
import { basename, dirname, relative, resolve, sep } from 'node:path';
import { GutterError } from './contracts.js';
import { commonDir, toplevel } from './git.js';
import { worktreesDir } from './paths.js';
import { realpathOrSelf } from './worktrees.js';

export function isUnder(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** Refuses files review roots that would expose everything below them: `/`, the user's home, or any folder containing it. */
export function assertAllowedFilesRoot(root: string, home: string): void {
  const abs = resolve(root);
  const homeAbs = resolve(home);
  const what =
    dirname(abs) === abs
      ? 'the filesystem root'
      : abs === homeAbs
        ? 'your home directory'
        : isUnder(homeAbs, abs)
          ? 'a folder containing your home directory'
          : null;
  if (what) {
    throw new GutterError('INVALID', `refusing to open ${root} (${what}) as a files review root; move the file into a folder, or pass --root <subfolder>`);
  }
}

/** Main repository of a work tree (the owner of linked worktrees). */
export async function mainRepoRoot(workTree: string): Promise<string> {
  const common = await commonDir(workTree);
  // A bare repository with linked worktrees has no main work tree: the work tree itself is the repo.
  return basename(common) === '.git' ? dirname(common) : workTree;
}

/** Realpath'd git toplevel of `cwd`; a gutter-managed worktree maps to its main repo. INVALID outside a work tree. */
export async function gitRepoRoot(cwd: string, gutterHome: string): Promise<{ repoRoot: string; workTree: string }> {
  const workTree = realpathOrSelf(await toplevel(cwd));
  if (!isUnder(workTree, realpathOrSelf(worktreesDir(gutterHome)))) return { repoRoot: workTree, workTree };
  return { repoRoot: realpathOrSelf(await mainRepoRoot(workTree)), workTree };
}

function toRelPath(from: string, to: string): string {
  return relative(from, to).split(sep).join('/');
}

/**
 * Root of the files review for an existing path (design 4.2), and the path relative to it ('' for the root):
 * `explicitRoot` (must contain the path), else the nearest existing files review root containing it,
 * else its git repository, else its folder (a file's parent folder).
 */
export async function findFilesRoot(
  absPath: string,
  opts: { explicitRoot?: string; existingRoots: string[]; home: string; gutterHome: string },
): Promise<{ root: string; path: string }> {
  const real = realpathOrSelf(absPath);
  const info = statSync(real, { throwIfNoEntry: false });
  if (!info) throw new GutterError('INVALID', `does not exist: ${absPath}`);
  const found = await pickRoot(real, info.isDirectory() ? real : dirname(real), opts);
  assertAllowedFilesRoot(found.root, realpathOrSelf(opts.home));
  return found;
}

async function pickRoot(
  real: string,
  dir: string,
  opts: { explicitRoot?: string; existingRoots: string[]; gutterHome: string },
): Promise<{ root: string; path: string }> {
  if (opts.explicitRoot !== undefined) {
    const root = realpathOrSelf(opts.explicitRoot);
    if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new GutterError('INVALID', `--root is not a directory: ${opts.explicitRoot}`);
    if (!isUnder(real, root)) throw new GutterError('INVALID', `${real} is not inside --root ${root}`);
    return { root, path: toRelPath(root, real) };
  }

  const nearest = opts.existingRoots
    .map(realpathOrSelf)
    .filter((root) => isUnder(real, root))
    .sort((a, b) => b.length - a.length)[0];
  if (nearest !== undefined) return { root: nearest, path: toRelPath(nearest, real) };

  const git = await gitRepoRoot(dir, opts.gutterHome).catch(() => null);
  // In a managed worktree the path maps to the same relative path in the main repo.
  if (git) return { root: git.repoRoot, path: toRelPath(git.workTree, real) };
  return { root: dir, path: toRelPath(dir, real) };
}
