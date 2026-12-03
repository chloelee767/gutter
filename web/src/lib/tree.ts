// File tree for the sidebar: nested dirs with single-child chains compressed ("a/b/c"), dirs before files.
import { compareEntries, comparePaths } from '../../../src/shared/pathorder';
import type { FileEntry } from '../../../src/shared/types';

export interface DirNode {
  kind: 'dir';
  name: string; // display name, possibly compressed ("pkg/foo")
  path: string; // full repo-relative dir path
  children: TreeNode[];
  fileCount: number;
}

export interface FileNode {
  kind: 'file';
  name: string;
  path: string;
  entry: FileEntry;
}

export type TreeNode = DirNode | FileNode;

export interface FileTree {
  main: DirNode;
  generated: DirNode | null; // generated files, shown in a collapsed group
  order: FileEntry[]; // depth-first display order: main files, then generated
}

export type Row =
  | { kind: 'dir'; key: string; depth: number; node: DirNode; collapsed: boolean }
  | { kind: 'file'; key: string; depth: number; node: FileNode }
  | { kind: 'group'; key: string; depth: number; label: string; count: number; collapsed: boolean };

function newDir(name: string, path: string): DirNode {
  return { kind: 'dir', name, path, children: [], fileCount: 0 };
}

function insertAll(entries: readonly FileEntry[]): DirNode {
  const root = newDir('', '');
  const dirs = new Map<string, DirNode>([['', root]]);
  for (const entry of entries) {
    const parts = entry.path.split('/');
    let parent = root;
    let dirPath = '';
    for (let i = 0; i < parts.length - 1; i++) {
      dirPath = dirPath ? `${dirPath}/${parts[i]}` : parts[i];
      let dir = dirs.get(dirPath);
      if (!dir) {
        dir = newDir(parts[i], dirPath);
        dirs.set(dirPath, dir);
        parent.children.push(dir);
      }
      parent = dir;
    }
    parent.children.push({ kind: 'file', name: parts[parts.length - 1], path: entry.path, entry });
  }
  return root;
}

function finish(dir: DirNode): number {
  let count = 0;
  for (let i = 0; i < dir.children.length; i++) {
    let child = dir.children[i];
    if (child.kind === 'dir') {
      while (child.children.length === 1 && child.children[0].kind === 'dir') {
        const only: DirNode = child.children[0];
        child = { ...only, name: `${child.name}/${only.name}` };
        dir.children[i] = child;
      }
      count += finish(child);
    } else {
      count++;
    }
  }
  dir.children.sort(compareEntries);
  dir.fileCount = count;
  return count;
}

export function buildDirTree(entries: readonly FileEntry[]): DirNode {
  const root = insertAll(entries);
  finish(root);
  return root;
}

function collectFiles(dir: DirNode, out: FileEntry[]): void {
  for (const child of dir.children) {
    if (child.kind === 'dir') collectFiles(child, out);
    else out.push(child.entry);
  }
}

export function buildFileTree(entries: readonly FileEntry[]): FileTree {
  const main = buildDirTree(entries.filter((e) => !e.generated));
  const genEntries = entries.filter((e) => e.generated);
  const generated = genEntries.length > 0 ? buildDirTree(genEntries) : null;
  const order: FileEntry[] = [];
  collectFiles(main, order);
  if (generated) collectFiles(generated, order);
  return { main, generated, order };
}

export const GENERATED_GROUP_KEY = 'group:generated';

function pushDir(dir: DirNode, depth: number, prefix: string, isCollapsed: (key: string) => boolean, rows: Row[]): void {
  for (const child of dir.children) {
    if (child.kind === 'dir') {
      const key = `${prefix}dir:${child.path}`;
      const collapsed = isCollapsed(key);
      rows.push({ kind: 'dir', key, depth, node: child, collapsed });
      if (!collapsed) pushDir(child, depth + 1, prefix, isCollapsed, rows);
    } else {
      rows.push({ kind: 'file', key: `${prefix}file:${child.path}`, depth, node: child });
    }
  }
}

/** Visible rows for rendering. The generated group is collapsed unless `isCollapsed(GENERATED_GROUP_KEY)` is false. */
export function visibleRows(tree: FileTree, isCollapsed: (key: string) => boolean): Row[] {
  const rows: Row[] = [];
  pushDir(tree.main, 0, '', isCollapsed, rows);
  if (tree.generated) {
    const collapsed = isCollapsed(GENERATED_GROUP_KEY);
    rows.push({ kind: 'group', key: GENERATED_GROUP_KEY, depth: 0, label: 'Generated', count: tree.generated.fileCount, collapsed });
    if (!collapsed) pushDir(tree.generated, 1, 'gen:', isCollapsed, rows);
  }
  return rows;
}

/** Keys of the dirs on the way to `path` (to expand them when revealing a file). */
export function ancestorKeys(tree: FileTree, path: string): string[] {
  const keys: string[] = [];
  const walk = (dir: DirNode, prefix: string): boolean => {
    for (const child of dir.children) {
      if (child.kind === 'file') {
        if (child.path === path) return true;
      } else if (path.startsWith(child.path + '/')) {
        keys.push(`${prefix}dir:${child.path}`);
        if (walk(child, prefix)) return true;
        keys.pop();
      }
    }
    return false;
  };
  if (walk(tree.main, '')) return keys;
  keys.length = 0;
  if (tree.generated && walk(tree.generated, 'gen:')) return [GENERATED_GROUP_KEY, ...keys];
  return [];
}

/**
 * Quick-open candidates in file-list order: the review's files as the diff file list shows them, then the repo's other
 * files as a folder tree lists them (in a files review, the whole list: its sidebar is that folder tree).
 */
export function paletteFileCandidates(files: readonly FileEntry[], allPaths: readonly string[]): { path: string; entry: FileEntry | null }[] {
  const out: { path: string; entry: FileEntry | null }[] = buildFileTree(files).order.map((f) => ({ path: f.path, entry: f }));
  const reviewPaths = new Set(files.map((f) => f.path));
  for (const p of [...allPaths].sort(comparePaths)) if (!reviewPaths.has(p)) out.push({ path: p, entry: null });
  return out;
}
