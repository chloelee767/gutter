// Watches a head root for file changes (DESIGN §6.3): recursive fs.watch, polling fallback.

import { existsSync, statSync, watch, type FSWatcher } from 'node:fs';
import { join, sep } from 'node:path';
import { gitRaw, splitNul } from '../core/git.js';
import { isJunkPath } from '../core/tree.js';

export interface WatchOptions {
  debounceMs?: number;
  pollMs?: number;
  /** Skip fs.watch (tests, or platforms where it is unreliable). */
  forcePoll?: boolean;
  /** The root is in a git work tree (default true). */
  git?: boolean;
  /** Without git, the polling fallback checks only these root-relative paths (it never walks the root). */
  tracked?: () => string[];
}

export interface TreeWatcher {
  readonly mode: 'watch' | 'poll' | 'waiting';
  close(): void;
}

/** Changed repo-relative paths; `null` = something changed that affects everything (e.g. HEAD moved). */
export type ChangeListener = (paths: string[] | null) => void;

const MAX_WAIT_MS = 1000;

/** null = ignore; '*' = unknown/global change; otherwise a repo-relative path. Without git, hidden and junk paths are ignored. */
export function classifyChange(filename: string | null, opts: { git: boolean } = { git: true }): string | null {
  if (filename === null) return '*';
  const path = sep === '/' ? filename : filename.split(sep).join('/');
  if (!opts.git) return isJunkPath(path) ? null : path;
  if (path === '.git' || path.startsWith('.git/')) {
    const rest = path.slice('.git/'.length);
    if (rest === 'HEAD' || rest === 'index') return '*';
    if (rest.startsWith('refs/') && !rest.startsWith('refs/gutter/')) return '*';
    return null;
  }
  return path;
}

export function watchTree(root: string, onChange: ChangeListener, opts: WatchOptions = {}): TreeWatcher {
  const debounceMs = opts.debounceMs ?? 300;
  const pollMs = opts.pollMs ?? 2000;
  const git = opts.git ?? true;
  let closed = false;
  let mode: TreeWatcher['mode'] = 'waiting';
  let fsWatcher: FSWatcher | null = null;
  let timer: NodeJS.Timeout | null = null;
  let firstPendingAt = 0;
  let pending = new Set<string>();
  let pendingAll = false;
  let pollTimer: NodeJS.Timeout | null = null;
  let retryTimer: NodeJS.Timeout | null = null;

  const flush = () => {
    timer = null;
    const paths = pendingAll ? null : [...pending].sort();
    pending = new Set();
    pendingAll = false;
    if (!closed && (paths === null || paths.length > 0)) onChange(paths);
  };

  const record = (change: string) => {
    if (change === '*') pendingAll = true;
    else pending.add(change);
    const now = Date.now();
    if (!timer) firstPendingAt = now;
    else clearTimeout(timer);
    // Debounce, but never hold changes back longer than MAX_WAIT_MS during a burst.
    timer = setTimeout(flush, now - firstPendingAt > MAX_WAIT_MS ? 0 : debounceMs);
  };

  let previous: Map<string, string> | null = null;
  const poll = async () => {
    pollTimer = null;
    if (closed) return;
    const snapshot = await (git ? pollSnapshot(root) : trackedSnapshot(root, opts.tracked?.() ?? [])).catch(() => null);
    if (snapshot && previous) {
      if (snapshot.get('\0HEAD') !== previous.get('\0HEAD')) record('*');
      for (const [path, sig] of snapshot) {
        if (path.startsWith('\0')) continue;
        const before = previous.get(path);
        // Without git, a path new to the snapshot was just opened by a client, not changed.
        if (before === undefined ? git : before !== sig) record(path);
      }
      for (const path of previous.keys()) if (!path.startsWith('\0') && !snapshot.has(path)) record(path);
    }
    if (snapshot) previous = snapshot;
    if (!closed) pollTimer = setTimeout(() => void poll(), pollMs);
  };

  const startPolling = () => {
    mode = 'poll';
    void poll();
  };

  const start = () => {
    retryTimer = null;
    if (closed) return;
    if (!existsSync(root)) {
      // A managed worktree that has not been created yet.
      retryTimer = setTimeout(start, 1000);
      return;
    }
    if (opts.forcePoll) return startPolling();
    try {
      fsWatcher = watch(root, { recursive: true, persistent: false }, (_event, filename) => {
        const change = classifyChange(filename === null ? null : String(filename), { git });
        if (change !== null) record(change);
      });
      fsWatcher.on('error', () => {
        fsWatcher?.close();
        fsWatcher = null;
        if (!closed) startPolling();
      });
      mode = 'watch';
    } catch {
      startPolling();
    }
  };

  start();
  return {
    get mode() {
      return mode;
    },
    close() {
      closed = true;
      fsWatcher?.close();
      for (const t of [timer, pollTimer, retryTimer]) if (t) clearTimeout(t);
    },
  };
}

function fileSignature(abs: string): string {
  try {
    const info = statSync(abs);
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    return 'missing';
  }
}

/** path -> "mtime:size" for the given paths. */
async function trackedSnapshot(root: string, paths: string[]): Promise<Map<string, string>> {
  return new Map(paths.map((path) => [path, fileSignature(join(root, path))]));
}

/** path -> "mtime:size" for every changed/untracked file, plus "\0HEAD" -> HEAD oid. */
async function pollSnapshot(root: string): Promise<Map<string, string>> {
  const [status, head] = await Promise.all([
    gitRaw(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']),
    gitRaw(root, ['rev-parse', 'HEAD']),
  ]);
  if (status.code !== 0) throw new Error(status.stderr);
  const snapshot = new Map<string, string>([['\0HEAD', head.stdout.toString('utf8').trim()]]);
  for (const entry of splitNul(status.stdout.toString('utf8'))) {
    const path = entry.slice(3);
    snapshot.set(path, `${entry.slice(0, 2)}:${fileSignature(join(root, path))}`);
  }
  return snapshot;
}
