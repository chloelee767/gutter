// SSE fan-out per review: `files` (head files changed on disk), `threads` (store changed), `lsp` (status).

import { readFileSync, unwatchFile, watchFile, type Stats } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { LspHub } from '../core/contracts.js';
import { gitRaw, splitNul } from '../core/git.js';
import { sha256Hex } from '../core/hash.js';
import { reviewFile } from '../core/paths.js';
import type { GutterReviewService } from '../core/review.js';
import { realpathOrSelf } from '../core/worktrees.js';
import type { ReviewEvent, ReviewRecord } from '../shared/types.js';
import { watchTree, type TreeWatcher, type WatchOptions } from './watch.js';

const HEARTBEAT_MS = 15_000;

export interface EventHubOptions {
  home: string;
  reviews: GutterReviewService;
  hub: LspHub;
  /** Poll interval for the review record (CLI writes happen in other processes). */
  recordPollMs?: number;
  watch?: WatchOptions;
}

/** What clients render from a record: everything except the sticky `current` anchors the server itself persists. */
function threadSignature(file: string): string | null {
  try {
    const record = JSON.parse(readFileSync(file, 'utf8')) as ReviewRecord;
    const visible = record.threads.map((t) => ({ ...t, anchor: t.anchor.original }));
    return sha256Hex(JSON.stringify(visible));
  } catch {
    return null;
  }
}

/** HEAD oid and the repo-relative paths that differ from it (modified, deleted, untracked). */
async function gitState(headRoot: string): Promise<{ head: string | null; dirty: string[] } | null> {
  try {
    const [status, head] = await Promise.all([
      gitRaw(headRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']),
      gitRaw(headRoot, ['rev-parse', '--verify', '-q', 'HEAD']),
    ]);
    if (status.code !== 0) return null;
    const dirty = splitNul(status.stdout.toString('utf8')).map((entry) => entry.slice(3));
    return { head: head.code === 0 ? head.stdout.toString('utf8').trim() : null, dirty };
  } catch {
    return null;
  }
}

interface Channel {
  reviewId: string;
  headRoot: string;
  realHeadRoot: string;
  clients: Set<ServerResponse>;
  recordFile: string;
  signature: string | null;
  onRecordStat: (current: Stats, previous: Stats) => void;
}

interface RootWatch {
  watcher: TreeWatcher;
  git: boolean;
  channels: Set<Channel>;
  /** HEAD at the last rescan (null = unknown). */
  head: string | null;
  /** Paths that may differ from `head`: dirty at the last rescan, or reported changed since. */
  touched: Set<string>;
}

export class EventHub {
  private readonly channels = new Map<string, Channel>();
  private readonly roots = new Map<string, RootWatch>();
  /** Git state of roots nobody watches any more: changes made meanwhile are caught up when watching resumes. */
  private readonly unwatched = new Map<string, Pick<RootWatch, 'head' | 'touched'>>();
  /** Root-relative paths served to clients per head root: what the watcher polls without git. */
  private readonly served = new Map<string, Set<string>>();
  private readonly heartbeat: NodeJS.Timeout;
  private readonly unsubscribeLsp: () => void;

  constructor(private readonly opts: EventHubOptions) {
    this.heartbeat = setInterval(() => this.sendHeartbeat(), HEARTBEAT_MS);
    this.heartbeat.unref();
    this.unsubscribeLsp = opts.hub.onStatus((status) => {
      const root = realpathOrSelf(status.root);
      for (const channel of this.channels.values()) {
        if (channel.headRoot === status.root || channel.realHeadRoot === root) this.send(channel, { type: 'lsp', status });
      }
    });
  }

  /** Throws (before any SSE headers are written) if the review does not exist. */
  async subscribe(reviewId: string, res: ServerResponse): Promise<void> {
    const headRoot = await this.opts.reviews.headRootOf(reviewId);
    const git = await this.opts.reviews.isGit(reviewId);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');

    const channel = this.channels.get(reviewId) ?? this.openChannel(reviewId, headRoot, git);
    channel.clients.add(res);
    for (const status of this.opts.hub.status(headRoot)) this.write(res, { type: 'lsp', status });

    res.on('close', () => {
      channel.clients.delete(res);
      if (channel.clients.size === 0) this.closeChannel(channel);
    });
  }

  /** Re-check a review's threads now (after an API mutation) instead of waiting for the poll. */
  threadsChanged(reviewId: string): void {
    const channel = this.channels.get(reviewId);
    if (channel) this.checkThreads(channel);
  }

  /** A file under `headRoot` was served to a client (`/api/fs`). */
  fileServed(headRoot: string, relPath: string): void {
    let paths = this.served.get(headRoot);
    if (!paths) this.served.set(headRoot, (paths = new Set()));
    paths.add(relPath);
  }

  /** Number of SSE clients per review (for tests/diagnostics). */
  clientCount(reviewId: string): number {
    return this.channels.get(reviewId)?.clients.size ?? 0;
  }

  watchMode(headRoot: string): TreeWatcher['mode'] | null {
    return this.roots.get(headRoot)?.watcher.mode ?? null;
  }

  private openChannel(reviewId: string, headRoot: string, git: boolean): Channel {
    const recordFile = reviewFile(this.opts.home, reviewId);
    const channel: Channel = {
      reviewId,
      headRoot,
      realHeadRoot: realpathOrSelf(headRoot),
      clients: new Set(),
      recordFile,
      signature: threadSignature(recordFile),
      onRecordStat: (current, previous) => {
        if (current.mtimeMs !== previous.mtimeMs || current.ino !== previous.ino || current.size !== previous.size) {
          this.checkThreads(channel);
        }
      },
    };
    watchFile(recordFile, { interval: this.opts.recordPollMs ?? 500, persistent: false }, channel.onRecordStat);
    this.channels.set(reviewId, channel);

    let root = this.roots.get(headRoot);
    if (!root) {
      const watchOptions = { ...this.opts.watch, git, tracked: () => [...(this.served.get(headRoot) ?? [])] };
      const created: RootWatch = {
        channels: new Set(),
        git,
        watcher: watchTree(headRoot, (paths) => this.onFilesChanged(created, headRoot, paths), watchOptions),
        head: null,
        touched: new Set(),
      };
      root = created;
      this.roots.set(headRoot, root);
      const previous = this.unwatched.get(headRoot);
      if (previous) {
        this.unwatched.delete(headRoot);
        created.head = previous.head;
        created.touched = previous.touched;
        void this.rescanForLsp(created, headRoot);
      } else if (git) {
        void gitState(headRoot).then((state) => {
          if (!state || created.head !== null) return;
          created.head = state.head;
          for (const p of state.dirty) created.touched.add(p);
        });
      }
    }
    root.channels.add(channel);
    return channel;
  }

  private closeChannel(channel: Channel): void {
    unwatchFile(channel.recordFile, channel.onRecordStat);
    this.channels.delete(channel.reviewId);
    const root = this.roots.get(channel.headRoot);
    if (!root) return;
    root.channels.delete(channel);
    if (root.channels.size === 0) {
      root.watcher.close();
      this.roots.delete(channel.headRoot);
      this.unwatched.set(channel.headRoot, { head: root.head, touched: root.touched });
    }
  }

  private onFilesChanged(root: RootWatch, headRoot: string, paths: string[] | null): void {
    if (paths) {
      for (const p of paths) root.touched.add(p);
      this.opts.hub.filesChanged(headRoot, paths.map((p) => join(headRoot, p)));
    } else {
      void this.rescanForLsp(root, headRoot);
    }
    for (const channel of root.channels) this.send(channel, { type: 'files', paths: paths ?? [] });
  }

  /**
   * Unknown change set (HEAD moved, index rewritten, watcher overflow; the watcher drops the paths it saw):
   * tell the LSP hub about every file that may have changed -- files a checkout/reset made clean included,
   * since language servers do not watch unopened files themselves.
   */
  private async rescanForLsp(root: RootWatch, headRoot: string): Promise<void> {
    if (!root.git) return;
    try {
      const state = await gitState(headRoot);
      if (!state) return;
      const paths = new Set([...root.touched, ...state.dirty]);
      if (root.head && state.head && root.head !== state.head) {
        const diff = await gitRaw(headRoot, ['diff', '--name-only', '--no-renames', '-z', root.head, state.head]);
        if (diff.code === 0) for (const p of splitNul(diff.stdout.toString('utf8'))) paths.add(p);
      }
      root.head = state.head;
      root.touched = new Set(state.dirty);
      if (paths.size > 0) this.opts.hub.filesChanged(headRoot, [...paths].map((p) => join(headRoot, p)));
    } catch (err) {
      console.error('gutter: rescanning changed files failed:', err);
    }
  }

  private checkThreads(channel: Channel): void {
    const signature = threadSignature(channel.recordFile);
    if (signature === channel.signature) return;
    channel.signature = signature;
    this.send(channel, { type: 'threads' });
  }

  private send(channel: Channel, event: ReviewEvent): void {
    for (const client of channel.clients) this.write(client, event);
  }

  private write(client: ServerResponse, event: ReviewEvent): void {
    client.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }

  private sendHeartbeat(): void {
    for (const channel of this.channels.values()) for (const client of channel.clients) client.write(': heartbeat\n\n');
  }

  close(): void {
    clearInterval(this.heartbeat);
    this.unsubscribeLsp();
    for (const channel of [...this.channels.values()]) {
      for (const client of channel.clients) client.end();
      this.closeChannel(channel);
    }
  }
}
