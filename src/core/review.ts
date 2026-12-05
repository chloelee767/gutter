// ReviewService: targets -> base/head revisions, file lists, file contents, viewed state.

import { randomBytes } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { chmod, lstat, mkdir, readFile, readlink, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type {
  CachedPullRequest,
  FileDiff,
  FileEntry,
  FileSide,
  FileStatus,
  InputInspection,
  OpenChoice,
  OpenedFile,
  OpenResult,
  Permalink,
  PermalinkRequest,
  PullRequestInfo,
  ResolvedThread,
  ReviewRecord,
  ReviewSummary,
  ReviewView,
  RevInfo,
  Side,
  Target,
  TrashedReviewSummary,
  TreeListing,
} from '../shared/types.js';
import { languageIdForPath } from '../shared/languages.js';
import { GutterError, type CommentService, type ReviewContext, type ReviewService, type ReviewStore } from './contracts.js';
import { readTrashRetentionDays } from './config.js';
import { sha256Hex } from './hash.js';
import {
  CommandError,
  EMPTY_TREE,
  SUBMODULE_MODE,
  ZERO_OID,
  allWorkTreeFiles,
  checkAttr,
  countLines,
  diffEntries,
  git,
  gitRaw,
  isBinary,
  mergeBase,
  objectExists,
  readBlob,
  remoteUrls,
  runProcess,
  toplevel,
  tryResolveCommit,
  untrackedFiles,
} from './git.js';
import { cloneRepo, githubRemoteUrls, parsePullRequestUrl, pickRemote, viewPullRequest, type PullRequestDetails, type RepoRef } from './github.js';
import { githubPermalink } from './permalink.js';
import { isGitDirPath, listDirectory, walkFiles } from './tree.js';
import { clonesDir, isValidRelPath, validateRelPath } from './paths.js';
import { assertAllowedFilesRoot, findFilesRoot, gitRepoRoot, isUnder, mainRepoRoot } from './roots.js';
import { defaultTitle, forcesPath, parseTargetArgs, reviewIdFor, validateTarget, type TargetSpec } from './targets.js';
import { ensureWorktree, listManagedWorktrees, realpathOrSelf, removeWorktree, withDirLock, worktreePath } from './worktrees.js';

export const MAX_SIDE_BYTES = 50 * 1024 * 1024;
/** A PR fetched this recently (e.g. by the CLI just before it opened the browser) is not re-fetched on first load. */
const PR_FRESH_MS = 60_000;
/** Local-mode file lists are reused by fileDiff for this long (committed heads are immutable). */
const LOCAL_ENTRIES_TTL_MS = 2_000;
const READ_CONCURRENCY = 32;

const GENERATED_NAMES = new Set([
  'go.sum',
  'go.work.sum',
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'npm-shrinkwrap.json',
  'Cargo.lock',
  'poetry.lock',
  'composer.lock',
  'Gemfile.lock',
]);
const GENERATED_SUFFIXES = ['.pb.go', '.pb.gw.go', '.min.js', '.min.css', '_pb2.py', '_pb2_grpc.py'];

interface DiffEntry {
  path: string;
  oldPath?: string;
  status: FileStatus;
  additions: number;
  deletions: number;
  binary: boolean;
  oldMode: string;
  newMode: string;
  oldOid: string;
  newOid: string;
}

interface Resolved {
  record: ReviewRecord;
  repoRoot: string;
  headRoot: string;
  editable: boolean;
  baseOid: string | null;
  headOid: string | null;
  base: RevInfo | null;
  head: RevInfo;
  git: boolean;
  pr?: PullRequestInfo;
  warnings: string[];
}

interface SideRead {
  exists: boolean;
  content: string | null;
  data: Buffer | null;
  size: number;
  binary: boolean;
  tooLarge: boolean;
}

const ABSENT: SideRead = { exists: false, content: null, data: null, size: 0, binary: false, tooLarge: false };

export interface ReadPolicy {
  headRoot: string;
  editable: boolean;
  /** Whether a (not necessarily existing) absolute path may be read: head root, repo root, GOROOT, GOMODCACHE. */
  isReadable(absPath: string): boolean;
}

/** ReviewService plus the hooks the server needs beyond the shared contract. */
export interface GutterReviewService extends ReviewService {
  readonly home: string;
  readPolicy(reviewId: string): Promise<ReadPolicy>;
  /** Head root without resolving revisions (cheap; the dir may not exist yet). */
  headRootOf(reviewId: string): Promise<string>;
  /** Whether the head root is in a git work tree (diff reviews always are; files reviews ask git). */
  isGit(reviewId: string): Promise<boolean>;
  /** Bytes of a file under the head root (its real path must stay there; `.git` refused). */
  readAsset(reviewId: string, path: string): Promise<Buffer>;
  /** Paths of the last computed file list (for `OpenedFile.inReview`). */
  cachedPaths(reviewId: string): Set<string> | null;
  /** Old path of a renamed/copied file in the last computed file list (by its new path), else null. */
  oldPathOf(reviewId: string, path: string): string | null;
  /** The single target word when it names a path, i.e. when `parseTarget` gives a files target; null for diff targets. */
  pathTargetWord(cwd: string, args: string[]): Promise<string | null>;
  /** `context()` plus the resolved revision labels and warnings (for the CLI). */
  describe(reviewId: string, opts?: { refresh?: boolean }): Promise<ReviewDescription>;
}

export interface ReviewDescription {
  ctx: ReviewContext;
  base: RevInfo | null;
  head: RevInfo;
  pr?: PullRequestInfo;
  warnings: string[];
}

export interface ReviewServiceOptions {
  store: ReviewStore;
  comments: CommentService;
  /** Re-fetch a PR from GitHub on its first load in this process (default true). False: use the cached PR when there is one. */
  refreshPrOnFirstLoad?: boolean;
  /** Progress notes for slow, silent work (e.g. cloning a PR's repo); the CLI prints them to stderr. */
  notice?: (message: string) => void;
  /** The user's home directory, refused as a files review root (default `os.homedir()`). */
  userHome?: string;
}

function shortOid(oid: string | null): string | null {
  return oid ? oid.slice(0, 7) : null;
}

/** Owners start with an alphanumeric (so never "." / ".." or a leading "-" that gh would read as a flag); a repo may not be "." or "..". Guards the clone path and the gh argv. */
function assertGithubRepoName(ref: RepoRef): void {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(ref.owner) || ref.repo === '.' || ref.repo === '..') {
    throw new GutterError('INVALID', `not a GitHub repository: ${ref.owner}/${ref.repo}`);
  }
}

function errorMessage(err: unknown): string {
  if (err instanceof CommandError) return err.stderr.trim().split('\n').at(-1) || err.message;
  return err instanceof Error ? err.message : String(err);
}

function inGitWorkTree(dir: string): Promise<boolean> {
  return toplevel(dir).then(
    () => true,
    () => false,
  );
}

export { assertAllowedFilesRoot, validateRelPath };

const STATUS_BY_LETTER: Record<string, FileStatus> = {
  A: 'added',
  C: 'copied',
  D: 'deleted',
  M: 'modified',
  R: 'renamed',
  T: 'typechange',
  U: 'modified',
  X: 'modified',
};

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function byPath(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function fromBuffer(data: Buffer): SideRead {
  const binary = isBinary(data);
  return { exists: true, content: binary ? null : data.toString('utf8'), data, size: data.length, binary, tooLarge: false };
}

function fromText(text: string): SideRead {
  return fromBuffer(Buffer.from(text, 'utf8'));
}

function toFileSide(side: SideRead): FileSide {
  return { content: side.content, hash: side.content === null ? null : sha256Hex(side.content), size: side.size };
}

function isGeneratedByName(path: string): boolean {
  const name = basename(path);
  return GENERATED_NAMES.has(name) || GENERATED_SUFFIXES.some((s) => name.endsWith(s));
}

function hasGeneratedHeader(data: Buffer | null): boolean {
  if (!data) return false;
  const head = data.subarray(0, 1024).toString('utf8');
  return head.includes('Code generated') && head.includes('DO NOT EDIT');
}

/** realpath of a path that may not exist yet: resolves its nearest existing ancestor. */
function realpathOfNearest(path: string): string {
  const missing: string[] = [];
  for (let current = path; ; current = dirname(current)) {
    try {
      return join(realpathSync(current), ...missing.reverse());
    } catch {
      if (dirname(current) === current) return path;
      missing.push(basename(current));
    }
  }
}

export class LocalReviewService implements GutterReviewService {
  readonly home: string;
  private readonly store: ReviewStore;
  private readonly comments: CommentService;
  private readonly refreshPrOnFirstLoad: boolean;
  private readonly notice: (message: string) => void;
  private readonly userHome: string;
  private readonly prLoaded = new Set<string>();
  private readonly entryCache = new Map<string, { key: string; at: number; entries: DiffEntry[] }>();
  private readonly recordShapes = new Map<string, { repoRoot: string; target: Target }>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private goRootsPromise: Promise<string[]> | null = null;

  constructor(opts: ReviewServiceOptions) {
    this.store = opts.store;
    this.comments = opts.comments;
    this.home = opts.store.home;
    this.refreshPrOnFirstLoad = opts.refreshPrOnFirstLoad ?? true;
    this.notice = opts.notice ?? (() => {});
    this.userHome = opts.userHome ?? homedir();
  }

  // ------------------------------------------------------------ targets & registration

  async parseTarget(cwd: string, args: string[], opts: { root?: string } = {}): Promise<{ repoRoot: string; target: Target; path: string | null }> {
    const pathWord = await this.pathTargetWord(cwd, args);
    if (pathWord !== null) {
      const existingRoots = (await this.store.list()).filter((r) => r.target.kind === 'files').map((r) => r.repoRoot);
      const { root, path } = await findFilesRoot(resolve(cwd, pathWord), {
        explicitRoot: opts.root === undefined ? undefined : resolve(cwd, opts.root),
        existingRoots,
        home: this.userHome,
        gutterHome: this.home,
      });
      return { repoRoot: root, target: { kind: 'files' }, path };
    }
    if (opts.root !== undefined) throw new GutterError('INVALID', '--root needs a path target, e.g. gutter --root <dir> <path>');
    return { ...(await this.parseDiffTarget(cwd, args)), path: null };
  }

  async inspectInput(input: string): Promise<InputInspection> {
    return this.resolveInput(input);
  }

  async openInput(input: string, choice?: OpenChoice): Promise<OpenResult> {
    const inspection = await this.resolveInput(input);
    if (inspection.kind === 'pr') {
      const ref: RepoRef = { owner: inspection.owner, repo: inspection.repo };
      const repoRoot = (await this.findKnownCheckout(ref)) ?? (await this.ensureClone(ref));
      const { id, restored } = await this.openOrRestore(repoRoot, { kind: 'pr', ...ref, number: inspection.number });
      return { id, path: null, restored };
    }

    const { absPath, git } = inspection;
    const mode: OpenChoice = choice ?? { mode: git ? 'local' : 'files' };
    let opened: { repoRoot: string; target: Target; path: string | null };
    switch (mode.mode) {
      case 'files':
        opened = await this.parseTarget(dirname(absPath), [absPath]);
        break;
      case 'local':
        if (!git) throw new GutterError('INVALID', 'not in a git repository');
        opened = await this.parseTarget(git.repoRoot, []);
        break;
      case 'branch': {
        if (!git) throw new GutterError('INVALID', 'not in a git repository');
        const spec = mode.spec.trim();
        if (spec === '') throw new GutterError('INVALID', 'enter a branch, revision or range');
        // A PR URL would parse as a PR target and start a clone; a branch input never means that.
        if (parsePullRequestUrl(spec)) throw new GutterError('INVALID', `not a branch or revision: ${spec}`);
        // A branch named `pr` is a revision here; as a CLI word it would be the `pr` subcommand.
        const revision: TargetSpec = spec === 'pr' ? { kind: 'local', base: 'pr', mergeBase: true } : parseTargetArgs([spec]);
        opened = { ...(await this.resolveDiffSpec(git.repoRoot, revision)), path: null };
        break;
      }
    }
    const { id, restored } = await this.openOrRestore(opened.repoRoot, opened.target);
    return { id, path: opened.target.kind === 'files' ? opened.path : null, restored };
  }

  /** Registers the review, first bringing back a trashed one with the same id so its comments return. */
  private async openOrRestore(repoRoot: string, target: Target): Promise<{ id: string; restored: boolean }> {
    const id = reviewIdFor(realpathOrSelf(repoRoot), validateTarget(target));
    let restored = false;
    if (!(await this.store.read(id)) && (await this.store.listTrash()).some((t) => t.record.id === id)) {
      try {
        await this.restoreReview(id);
        restored = true;
      } catch (err) {
        // Another open restored it (or recreated it) first; register below finds that record.
        if (!(err instanceof GutterError && (err.code === 'CONFLICT' || err.code === 'NOT_FOUND'))) throw err;
      }
    }
    if (!restored) await this.register(repoRoot, target);
    return { id, restored };
  }

  private async resolveInput(input: string): Promise<InputInspection> {
    const text = input.trim();
    if (text.includes('\0')) throw new GutterError('INVALID', 'not a path or PR URL');
    const pr = parsePullRequestUrl(text);
    if (pr) {
      assertGithubRepoName(pr);
      return { kind: 'pr', ...pr };
    }

    const expanded = text === '~' || text.startsWith('~/') ? join(this.userHome, text.slice(1)) : text;
    if (!isAbsolute(expanded)) throw new GutterError('INVALID', 'use an absolute path or ~/...; a PR needs its full URL');
    const absPath = realpathOrSelf(resolve(expanded));
    const info = statSync(absPath, { throwIfNoEntry: false });
    if (!info) throw new GutterError('INVALID', `does not exist: ${text}`);

    const isDir = info.isDirectory();
    const existingRoots = (await this.store.list()).filter((r) => r.target.kind === 'files').map((r) => r.repoRoot);
    const filesRoot = await findFilesRoot(absPath, { existingRoots, home: this.userHome, gutterHome: this.home });
    const git = await gitRepoRoot(isDir ? absPath : dirname(absPath), this.home).then(
      ({ repoRoot }) => ({ repoRoot }),
      () => null,
    );
    return { kind: 'path', absPath, isDir, git, filesRoot };
  }

  /** The single target word when it names a path (`./x`, `../x`, `/x`, `.`, `..`, or an existing path that is not also a revision). */
  async pathTargetWord(cwd: string, args: string[]): Promise<string | null> {
    const words = args.map((a) => a.trim()).filter((a) => a !== '');
    if (words.length !== 1) return null;
    const word = words[0]!;
    const exists = existsSync(resolve(cwd, word));
    if (forcesPath(word)) {
      if (!exists) throw new GutterError('INVALID', `does not exist: ${word}`);
      return word;
    }
    if (!exists) return null;
    const repo = await toplevel(cwd).catch(() => null);
    if (repo && (await tryResolveCommit(repo, word).catch(() => null))) {
      throw new GutterError('AMBIGUOUS', `\`${word}\` is both a revision and a path; use \`./${word}\` for the path`);
    }
    return word;
  }

  private parseDiffTarget(cwd: string, args: string[]): Promise<{ repoRoot: string; target: Target }> {
    return this.resolveDiffSpec(cwd, parseTargetArgs(args));
  }

  private async resolveDiffSpec(cwd: string, spec: TargetSpec): Promise<{ repoRoot: string; target: Target }> {
    if (spec.kind === 'pr') return this.parsePrTarget(cwd, spec);

    const { repoRoot } = await gitRepoRoot(cwd, this.home);
    if (spec.kind === 'local') {
      if (!(await tryResolveCommit(repoRoot, spec.base)) && !(spec.base === 'HEAD' && !(await tryResolveCommit(repoRoot, 'HEAD')))) {
        throw new GutterError('INVALID', `unknown revision: ${spec.base}`);
      }
      return { repoRoot, target: spec };
    }
    for (const rev of [spec.base, spec.head]) {
      if (!(await tryResolveCommit(repoRoot, rev))) throw new GutterError('INVALID', `unknown revision: ${rev}`);
    }
    return { repoRoot, target: spec };
  }

  private async parsePrTarget(cwd: string, spec: { number: number; owner?: string; repo?: string }) {
    const cwdRepo = await toplevel(cwd)
      .then((root) => mainRepoRoot(root))
      .then(realpathOrSelf)
      .catch(() => null);
    const remotes = cwdRepo ? await githubRemoteUrls(await remoteUrls(cwdRepo)) : new Map<string, string>();
    let ref: RepoRef;
    if (spec.owner && spec.repo) {
      ref = { owner: spec.owner, repo: spec.repo };
    } else {
      if (!cwdRepo) throw new GutterError('INVALID', `not in a git repository: run inside a clone of the PR's repo, or pass the PR URL`);
      const picked = pickRemote(remotes);
      if (!picked) throw new GutterError('INVALID', `no GitHub remote in ${cwdRepo}; pass the PR URL instead`);
      ref = { owner: picked.owner, repo: picked.repo };
    }
    const target: Target = { kind: 'pr', owner: ref.owner, repo: ref.repo, number: spec.number };
    if (cwdRepo && pickRemote(remotes, ref)) return { repoRoot: cwdRepo, target };

    return { repoRoot: await this.ensureClone(ref), target };
  }

  /** A checkout whose GitHub remote is `ref`: repos of live and trashed reviews (most recently used first), then gutter's own clone. */
  private async findKnownCheckout(ref: RepoRef): Promise<string | null> {
    const clone = this.clonePath(ref);
    const records = [...(await this.store.list()), ...(await this.store.listTrash()).map((t) => t.record)]
      .filter((r) => r.target.kind !== 'files')
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    // A review made in a linked worktree counts as its main checkout, as for a CLI `pr` run there.
    const mainRoots = await Promise.all(
      records.filter((r) => existsSync(r.repoRoot)).map((r) => mainRepoRoot(r.repoRoot).then(realpathOrSelf, () => null)),
    );
    // The gutter clone is checked separately, under the clone lock.
    const candidates = [...new Set(mainRoots)].filter(
      (root): root is string => root !== null && root !== clone && root !== realpathOrSelf(clone),
    );
    for (const root of candidates) {
      if (await this.hasGithubRemote(root, ref)) return root;
    }
    if (!existsSync(clone)) return null;
    // Another open may be mid-clone: `.git` appears before the fetch finishes, and a failed clone is deleted.
    return withDirLock(this.home, this.cloneLockKey(ref), async () =>
      existsSync(join(clone, '.git')) && (await this.hasGithubRemote(clone, ref)) ? realpathOrSelf(clone) : null,
    );
  }

  private async hasGithubRemote(root: string, ref: RepoRef): Promise<boolean> {
    try {
      if ((await toplevel(root).then(realpathOrSelf)) !== realpathOrSelf(root)) return false;
      return pickRemote(await githubRemoteUrls(await remoteUrls(root)), ref) !== null;
    } catch {
      return false; // unreadable remotes: not a usable candidate
    }
  }

  private cloneLockKey(ref: RepoRef): string {
    return `clone-${ref.owner.toLowerCase()}-${ref.repo.toLowerCase()}`;
  }

  private clonePath(ref: RepoRef): string {
    return join(clonesDir(this.home), ref.owner.toLowerCase(), ref.repo.toLowerCase());
  }

  private async ensureClone(ref: RepoRef): Promise<string> {
    assertGithubRepoName(ref);
    const clone = this.clonePath(ref);
    await withDirLock(this.home, this.cloneLockKey(ref), async () => {
      if (existsSync(join(clone, '.git'))) return;
      await rm(clone, { recursive: true, force: true });
      this.notice(`cloning ${ref.owner}/${ref.repo} into ${clone} (blobless), this may take a while`);
      try {
        await cloneRepo(ref, clone);
      } catch (err) {
        await rm(clone, { recursive: true, force: true });
        if (err instanceof GutterError) throw err;
        throw new GutterError('UNAVAILABLE', `could not clone ${ref.owner}/${ref.repo}: ${errorMessage(err)}`);
      }
    });
    return realpathOrSelf(clone);
  }

  async register(repoRoot: string, target: Target): Promise<string> {
    const valid = validateTarget(target);
    if (!isAbsolute(repoRoot)) throw new GutterError('INVALID', `repoRoot must be absolute: ${repoRoot}`);
    const root = realpathOrSelf(repoRoot);
    if (valid.kind === 'files') {
      const info = statSync(root, { throwIfNoEntry: false });
      if (!info) throw new GutterError('INVALID', `does not exist: ${repoRoot}`);
      if (!info.isDirectory()) throw new GutterError('INVALID', `not a directory: ${repoRoot}`);
      assertAllowedFilesRoot(root, realpathOrSelf(this.userHome));
    } else {
      const top = await toplevel(root).then(realpathOrSelf);
      if (top !== root) throw new GutterError('INVALID', `not the root of a git work tree: ${repoRoot} (root is ${top})`);
    }
    const id = reviewIdFor(root, valid);
    const now = new Date().toISOString();
    await this.store.ensure({
      schemaVersion: 1,
      id,
      repoRoot: root,
      target: valid,
      title: defaultTitle(valid),
      createdAt: now,
      updatedAt: now,
      threads: [],
      viewed: {},
    });
    return id;
  }

  async list(): Promise<ReviewSummary[]> {
    const records = await this.store.list();
    return records
      .map(summarize)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  }

  async listTrash(): Promise<TrashedReviewSummary[]> {
    const retentionMs = readTrashRetentionDays(this.home) * 24 * 60 * 60 * 1000;
    return (await this.store.listTrash()).map(({ record, deletedAt }) => ({
      ...summarize(record),
      deletedAt: new Date(deletedAt).toISOString(),
      purgeAt: new Date(deletedAt + retentionMs).toISOString(),
    }));
  }

  async restoreReview(reviewId: string): Promise<void> {
    await this.store.restore(reviewId);
  }

  async purgeReview(reviewId: string): Promise<void> {
    await this.store.purge(reviewId);
  }

  // ------------------------------------------------------------ resolution

  private async readRecord(reviewId: string): Promise<ReviewRecord> {
    const record = await this.store.read(reviewId);
    if (!record) throw new GutterError('NOT_FOUND', `review ${reviewId} not found`);
    this.recordShapes.set(reviewId, { repoRoot: record.repoRoot, target: record.target });
    return record;
  }

  /** Serializes resolution per review (worktree checkouts must not race). */
  private serialized<T>(reviewId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(reviewId) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const settled = run.catch(() => {});
    this.queues.set(reviewId, settled);
    void settled.then(() => {
      if (this.queues.get(reviewId) === settled) this.queues.delete(reviewId);
    });
    return run;
  }

  private resolve(reviewId: string, refresh: boolean): Promise<Resolved> {
    return this.serialized(reviewId, async () => {
      const record = await this.readRecord(reviewId);
      const { target } = record;
      if (!existsSync(record.repoRoot)) {
        throw new GutterError('NOT_FOUND', `${target.kind === 'files' ? 'folder' : 'repository'} ${record.repoRoot} no longer exists`);
      }
      switch (target.kind) {
        case 'local':
          return this.resolveLocal(record, target);
        case 'range':
          return this.resolveRange(record, target);
        case 'pr':
          return this.resolvePr(record, target, refresh);
        case 'files':
          return this.resolveFiles(record);
      }
    });
  }

  private async resolveFiles(record: ReviewRecord): Promise<Resolved> {
    const root = record.repoRoot;
    const git = await inGitWorkTree(root);
    return {
      record,
      repoRoot: root,
      headRoot: root,
      editable: true,
      baseOid: null,
      headOid: null,
      base: null,
      head: { label: git ? 'working tree' : 'folder', oid: null, shortOid: null },
      git,
      warnings: [],
    };
  }

  private async resolveLocal(record: ReviewRecord, target: Extract<Target, { kind: 'local' }>): Promise<Resolved> {
    const repo = record.repoRoot;
    let baseOid = await tryResolveCommit(repo, target.base);
    let label = target.base;
    if (!baseOid) {
      if (target.base !== 'HEAD' || (await tryResolveCommit(repo, 'HEAD'))) throw new GutterError('INVALID', `unknown revision: ${target.base}`);
      baseOid = EMPTY_TREE;
      label = 'HEAD (no commits yet)';
    } else if (target.mergeBase) {
      baseOid = await mergeBase(repo, baseOid, 'HEAD');
    }
    return {
      record,
      repoRoot: repo,
      headRoot: repo,
      editable: true,
      baseOid,
      headOid: null,
      base: { label, oid: baseOid === EMPTY_TREE ? null : baseOid, shortOid: baseOid === EMPTY_TREE ? null : shortOid(baseOid) },
      head: { label: 'working tree', oid: null, shortOid: null },
      git: true,
      warnings: [],
    };
  }

  private async resolveRange(record: ReviewRecord, target: Extract<Target, { kind: 'range' }>): Promise<Resolved> {
    const repo = record.repoRoot;
    const headOid = await tryResolveCommit(repo, target.head);
    if (!headOid) throw new GutterError('INVALID', `unknown revision: ${target.head}`);
    let baseOid = await tryResolveCommit(repo, target.base);
    if (!baseOid) throw new GutterError('INVALID', `unknown revision: ${target.base}`);
    if (target.mergeBase) baseOid = await mergeBase(repo, baseOid, headOid);
    const headRoot = worktreePath(this.home, repo, record.id);
    await ensureWorktree(this.home, repo, headRoot, headOid);
    return {
      record,
      repoRoot: repo,
      headRoot,
      editable: false,
      baseOid,
      headOid,
      base: { label: target.base, oid: baseOid, shortOid: shortOid(baseOid) },
      head: { label: target.head, oid: headOid, shortOid: shortOid(headOid) },
      git: true,
      warnings: [],
    };
  }

  private async fetchPrRefs(repo: string, ref: RepoRef, pr: PullRequestDetails): Promise<void> {
    const remotes = await githubRemoteUrls(await remoteUrls(repo));
    const remote = pickRemote(remotes, ref)?.name ?? (remotes.has('origin') ? 'origin' : `https://github.com/${ref.owner}/${ref.repo}.git`);
    const fetch = (refspecs: string[]) => gitRaw(repo, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--recurse-submodules=no', remote, ...refspecs]);
    const headSpec = `+refs/pull/${pr.number}/head:refs/gutter/pr/${pr.number}/head`;
    const baseSpecs = /^[^-:\s~^?*[\\][^:\s~^?*[\\]*$/.test(pr.baseRef) ? [`+refs/heads/${pr.baseRef}:refs/gutter/pr/${pr.number}/base`] : [];
    const both = await fetch([headSpec, ...baseSpecs]);
    if (both.code === 0 && (baseSpecs.length > 0 || (await objectExists(repo, pr.baseRefOid)))) return;
    // The base branch may be gone (e.g. a merged stacked PR); its commit usually still is on GitHub.
    if (both.code !== 0) {
      const head = await fetch([headSpec]);
      if (head.code !== 0) throw new CommandError('git', ['fetch', remote, headSpec], head.code, head.stderr);
    }
    if (await objectExists(repo, pr.baseRefOid)) return;
    const base = await fetch([pr.baseRefOid]);
    if (base.code !== 0) throw new CommandError('git', ['fetch', remote, pr.baseRefOid], base.code, base.stderr);
  }

  private async resolvePr(record: ReviewRecord, target: Extract<Target, { kind: 'pr' }>, refresh: boolean): Promise<Resolved> {
    const repo = record.repoRoot;
    const ref = { owner: target.owner, repo: target.repo };
    const warnings: string[] = [];
    let cached = record.pr;
    const fresh = cached !== undefined && Date.now() - Date.parse(cached.fetchedAt) < PR_FRESH_MS;
    const firstLoad = !this.prLoaded.has(record.id);
    if (refresh || !cached || (firstLoad && this.refreshPrOnFirstLoad && !fresh)) {
      try {
        const details = await viewPullRequest(ref, target.number);
        await this.fetchPrRefs(repo, ref, details);
        const next: CachedPullRequest = { ...details, fetchedAt: new Date().toISOString() };
        record = await this.store.update(record.id, (r) => {
          r.pr = next;
          r.title = defaultTitle(target, details.title);
        });
        cached = next;
      } catch (err) {
        if (!cached) {
          throw new GutterError('UNAVAILABLE', `could not load PR ${target.owner}/${target.repo}#${target.number}: ${errorMessage(err)}`);
        }
        warnings.push(`Could not refresh the PR from GitHub (${errorMessage(err)}); showing the version fetched at ${cached.fetchedAt}.`);
      }
      this.prLoaded.add(record.id);
    }

    const headOid = (await objectExists(repo, cached.headRefOid))
      ? cached.headRefOid
      : await tryResolveCommit(repo, `refs/gutter/pr/${target.number}/head`);
    if (!headOid) throw new GutterError('UNAVAILABLE', `PR head ${cached.headRefOid} is not available locally; refresh when online`);
    const baseTip = (await objectExists(repo, cached.baseRefOid))
      ? cached.baseRefOid
      : await tryResolveCommit(repo, `refs/gutter/pr/${target.number}/base`);
    if (!baseTip) throw new GutterError('UNAVAILABLE', `PR base ${cached.baseRef} is not available locally; refresh when online`);
    let baseOid: string;
    try {
      baseOid = await mergeBase(repo, baseTip, headOid);
    } catch (err) {
      warnings.push(`No merge base between ${cached.baseRef} and the PR head (${errorMessage(err)}); diffing against ${cached.baseRef} directly.`);
      baseOid = baseTip;
    }

    const headRoot = worktreePath(this.home, repo, record.id);
    await ensureWorktree(this.home, repo, headRoot, headOid);
    const { baseRefOid: _b, headRefOid: _h, fetchedAt: _f, ...pr } = cached;
    return {
      record,
      repoRoot: repo,
      headRoot,
      editable: false,
      baseOid,
      headOid,
      base: { label: cached.baseRef, oid: baseOid, shortOid: shortOid(baseOid) },
      head: { label: cached.headRef || `#${target.number} head`, oid: headOid, shortOid: shortOid(headOid) },
      git: true,
      pr,
      warnings,
    };
  }

  // ------------------------------------------------------------ file lists

  private async computeEntries(resolved: Resolved): Promise<DiffEntry[]> {
    const { repoRoot, baseOid, headOid } = resolved;
    if (baseOid === null) return [];
    const [{ raw, numstat }, untracked] = await Promise.all([
      diffEntries(repoRoot, baseOid, headOid),
      headOid === null ? untrackedFiles(repoRoot) : Promise.resolve([]),
    ]);
    const entries: DiffEntry[] = [];
    for (const r of raw) {
      const stats = numstat.get(r.path) ?? { additions: 0, deletions: 0 };
      const status = STATUS_BY_LETTER[r.status] ?? 'modified';
      const binary = stats.additions === -1;
      // Stat-only changes in the work tree: same mode, no content change.
      if (status === 'modified' && r.oldMode === r.newMode && !binary && stats.additions === 0 && stats.deletions === 0 && r.newMode !== SUBMODULE_MODE) {
        continue;
      }
      entries.push({
        path: r.path,
        ...(r.oldPath !== undefined ? { oldPath: r.oldPath } : {}),
        status,
        additions: binary ? -1 : stats.additions,
        deletions: binary ? 0 : stats.deletions,
        binary,
        oldMode: r.oldMode,
        newMode: r.newMode,
        oldOid: r.oldOid,
        newOid: r.newOid,
      });
    }
    const known = new Set(entries.map((e) => e.path));
    for (const path of untracked) {
      if (known.has(path)) continue;
      entries.push({
        path,
        status: 'untracked',
        additions: 0,
        deletions: 0,
        binary: false,
        oldMode: '000000',
        newMode: '100644',
        oldOid: '0'.repeat(40),
        newOid: '0'.repeat(40),
      });
    }
    entries.sort(byPath);
    this.entryCache.set(resolved.record.id, { key: `${baseOid}|${headOid}`, at: Date.now(), entries });
    return entries;
  }

  private async entriesForFile(resolved: Resolved, path: string): Promise<DiffEntry[]> {
    const cached = this.entryCache.get(resolved.record.id);
    const usable =
      cached &&
      cached.key === `${resolved.baseOid}|${resolved.headOid}` &&
      (resolved.headOid !== null || Date.now() - cached.at < LOCAL_ENTRIES_TTL_MS) &&
      cached.entries.some((e) => e.path === path);
    return usable ? cached.entries : this.computeEntries(resolved);
  }

  oldPathOf(reviewId: string, path: string): string | null {
    return this.entryCache.get(reviewId)?.entries.find((e) => e.path === path)?.oldPath ?? null;
  }

  cachedPaths(reviewId: string): Set<string> | null {
    const cached = this.entryCache.get(reviewId);
    return cached ? new Set(cached.entries.filter((e) => e.status !== 'deleted').map((e) => e.path)) : null;
  }

  // ------------------------------------------------------------ contents

  private async readNewSide(headRoot: string, path: string, entry?: DiffEntry): Promise<SideRead> {
    const abs = join(headRoot, path);
    // git never lists paths below a symlink; a client-supplied one must not read outside the head root.
    if (!isUnder(realpathOfNearest(dirname(abs)), realpathOrSelf(headRoot))) return ABSENT;
    let info;
    try {
      info = await lstat(abs);
    } catch {
      return ABSENT;
    }
    if (info.isSymbolicLink()) return fromText(await readlink(abs));
    if (info.isDirectory()) {
      if (entry?.newMode !== SUBMODULE_MODE && !existsSync(join(abs, '.git'))) return ABSENT;
      let oid = entry && !ZERO_OID.test(entry.newOid) ? entry.newOid : null;
      if (!oid) {
        const head = await gitRaw(abs, ['rev-parse', 'HEAD']).catch(() => null);
        oid = head?.code === 0 ? head.stdout.toString('utf8').trim() : 'unknown';
      }
      return fromText(`Subproject commit ${oid}\n`);
    }
    if (!info.isFile()) return ABSENT;
    if (info.size > MAX_SIDE_BYTES) return { ...ABSENT, exists: true, size: info.size, tooLarge: true };
    try {
      return fromBuffer(await readFile(abs));
    } catch {
      return ABSENT;
    }
  }

  private async readOldSide(repoRoot: string, baseOid: string | null, path: string, entry?: DiffEntry): Promise<SideRead> {
    if (baseOid === null || baseOid === EMPTY_TREE) return ABSENT;
    if (entry?.oldMode === SUBMODULE_MODE) return fromText(`Subproject commit ${entry.oldOid}\n`);
    const spec = entry && !ZERO_OID.test(entry.oldOid) ? entry.oldOid : `${baseOid}:${path}`;
    const blob = await readBlob(repoRoot, spec, MAX_SIDE_BYTES);
    if (blob.kind === 'missing') return ABSENT;
    if (blob.kind === 'tooLarge') return { ...ABSENT, exists: true, size: blob.size, tooLarge: true };
    return fromBuffer(blob.data);
  }

  private buildContext(resolved: Resolved, entries: DiffEntry[]): ReviewContext {
    const byNew = new Map<string, DiffEntry>();
    const byOld = new Map<string, DiffEntry>();
    for (const e of entries) {
      if (e.status !== 'deleted') byNew.set(e.path, e);
      if (e.status !== 'added' && e.status !== 'untracked') byOld.set(e.oldPath ?? e.path, e);
    }
    const contents = new Map<string, Promise<string | null>>();
    return {
      record: resolved.record,
      repoRoot: resolved.repoRoot,
      headRoot: resolved.headRoot,
      editable: resolved.editable,
      baseOid: resolved.baseOid,
      headOid: resolved.headOid,
      git: resolved.git,
      getContent: (path, side) => {
        if (!isValidRelPath(path)) return Promise.resolve(null);
        const key = `${side}\0${path}`;
        let content = contents.get(key);
        if (!content) {
          content = (
            side === 'old'
              ? this.readOldSide(resolved.repoRoot, resolved.baseOid, path, byOld.get(path))
              : this.readNewSide(resolved.headRoot, path, byNew.get(path))
          ).then((s) => s.content);
          contents.set(key, content);
        }
        return content;
      },
      inDiff: (path, side) => {
        if (resolved.baseOid === null) return side === 'new';
        return side === 'old' ? byOld.has(path) : byNew.has(path);
      },
    };
  }

  private async load(reviewId: string, refresh: boolean): Promise<{ resolved: Resolved; entries: DiffEntry[]; ctx: ReviewContext }> {
    const resolved = await this.resolve(reviewId, refresh);
    const entries = await this.computeEntries(resolved);
    return { resolved, entries, ctx: this.buildContext(resolved, entries) };
  }

  async context(reviewId: string, opts: { refresh?: boolean } = {}): Promise<ReviewContext> {
    return (await this.load(reviewId, opts.refresh ?? false)).ctx;
  }

  async describe(reviewId: string, opts: { refresh?: boolean } = {}): Promise<ReviewDescription> {
    const { resolved, ctx } = await this.load(reviewId, opts.refresh ?? false);
    return { ctx, base: resolved.base, head: resolved.head, ...(resolved.pr ? { pr: resolved.pr } : {}), warnings: resolved.warnings };
  }

  private async fileEntries(resolved: Resolved, entries: DiffEntry[], threads: ResolvedThread[]): Promise<FileEntry[]> {
    const { headRoot, record } = resolved;
    const live = entries.filter((e) => e.status !== 'deleted');
    const attrs = await checkAttr(headRoot, 'linguist-generated', live.map((e) => e.path)).catch(() => new Map<string, string>());
    return mapLimit(entries, READ_CONCURRENCY, async (e): Promise<FileEntry> => {
      const side = e.status === 'deleted' ? ABSENT : await this.readNewSide(headRoot, e.path, e);
      const attr = attrs.get(e.path);
      const generated = attr === 'set' || attr === 'true' ? true : attr === 'unset' || attr === 'false' ? false : isGeneratedByName(e.path) || hasGeneratedHeader(side.data);
      const binary = e.binary || side.binary;
      let additions = e.additions;
      if (e.status === 'untracked') additions = side.binary ? -1 : side.data ? countLines(side.data) : 0;
      const newHash = side.content === null ? null : sha256Hex(side.content);
      const viewedHash = record.viewed[e.path];
      const oldPath = e.oldPath ?? e.path;
      return {
        path: e.path,
        ...(e.oldPath !== undefined ? { oldPath: e.oldPath } : {}),
        status: e.status,
        additions,
        deletions: e.deletions,
        binary,
        generated,
        newHash,
        viewed: viewedHash !== undefined && viewedHash === (newHash ?? ''),
        threadCount: threads.filter(
          (t) => t.status === 'open' && (t.side === 'new' ? t.path === e.path && e.status !== 'deleted' : t.path === oldPath && e.status !== 'added' && e.status !== 'untracked'),
        ).length,
      };
    });
  }

  async view(reviewId: string, opts: { refresh?: boolean } = {}): Promise<ReviewView> {
    const { resolved, entries, ctx } = await this.load(reviewId, opts.refresh ?? false);
    const threads = await this.comments.resolveAll(ctx);
    const record = (await this.store.read(reviewId)) ?? resolved.record;
    const files = await this.fileEntries({ ...resolved, record }, entries, threads);
    return {
      id: record.id,
      title: record.title,
      repoRoot: resolved.repoRoot,
      repoName: basename(resolved.repoRoot),
      headRoot: resolved.headRoot,
      editable: resolved.editable,
      target: record.target,
      base: resolved.base,
      head: resolved.head,
      features: { diff: resolved.baseOid !== null, viewed: resolved.baseOid !== null, git: resolved.git },
      ...(resolved.pr ? { pr: resolved.pr } : {}),
      files,
      threads,
      warnings: resolved.warnings,
    };
  }

  async fileDiff(reviewId: string, path: string): Promise<FileDiff> {
    validateRelPath(path);
    if ((await this.shape(reviewId)).target.kind === 'files') throw new GutterError('INVALID', 'files reviews have no diff; use /api/fs');
    const resolved = await this.resolve(reviewId, false);
    const entries = await this.entriesForFile(resolved, path);
    const entry = entries.find((e) => e.path === path);
    const oldPath = entry?.oldPath ?? path;
    const [oldSide, newSide] = await Promise.all([
      entry && (entry.status === 'added' || entry.status === 'untracked')
        ? ABSENT
        : this.readOldSide(resolved.repoRoot, resolved.baseOid, oldPath, entry),
      entry?.status === 'deleted' ? ABSENT : this.readNewSide(resolved.headRoot, path, entry),
    ]);
    if (!oldSide.exists && !newSide.exists) throw new GutterError('FILE_MISSING', `${path} does not exist on either side`);
    let status: FileStatus = entry?.status ?? 'modified';
    // The work tree may have moved on since the list was computed.
    if (!newSide.exists && oldSide.exists) status = 'deleted';
    else if (newSide.exists && !oldSide.exists && status !== 'untracked') status = 'added';
    for (const side of [oldSide, newSide]) if (side.content !== null) await this.comments.snapshot(side.content);
    return {
      path,
      oldPath: entry?.oldPath ?? null,
      status,
      languageId: languageIdForPath(path),
      binary: Boolean(entry?.binary) || oldSide.binary || newSide.binary,
      tooLarge: oldSide.tooLarge || newSide.tooLarge,
      old: toFileSide(oldSide),
      new: toFileSide(newSide),
      absPath: join(resolved.headRoot, path),
    };
  }

  // ------------------------------------------------------------ editing

  async saveFile(reviewId: string, path: string, content: string, baseHash: string): Promise<{ hash: string }> {
    validateRelPath(path);
    if (typeof content !== 'string') throw new GutterError('INVALID', 'content must be a string');
    const { headRoot, editable } = await this.shape(reviewId);
    if (!editable) throw new GutterError('INVALID', 'this review is read-only (its head is not your working tree)');
    const refuseGitDir = () => new GutterError('INVALID', `refusing to write inside .git: ${path}`);
    if (isGitDirPath(path)) throw refuseGitDir();
    const realHead = await realpath(headRoot);
    const target = await this.writableTarget(realHead, join(realHead, path));
    if (isGitDirPath(relative(realHead, target))) throw refuseGitDir();

    let mode: number | undefined;
    let current: string | null = null;
    try {
      const info = await stat(target);
      if (!info.isFile()) throw new GutterError('INVALID', `not a regular file: ${path}`);
      mode = info.mode & 0o7777;
      const bytes = await readFile(target);
      current = bytes.toString('utf8');
      if (!Buffer.from(current, 'utf8').equals(bytes)) {
        throw new GutterError('INVALID', `${path} is not valid UTF-8 text; saving it from gutter would corrupt it`);
      }
    } catch (err) {
      if (err instanceof GutterError) throw err;
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    if (current === null ? baseHash !== '' : sha256Hex(current) !== baseHash) {
      throw new GutterError('CONFLICT', current === null ? `${path} was deleted on disk` : `${path} changed on disk since it was loaded`);
    }

    await mkdir(dirname(target), { recursive: true });
    const temp = `${target}.gutter-${randomBytes(4).toString('hex')}.tmp`;
    try {
      await writeFile(temp, content, mode === undefined ? undefined : { mode });
      if (mode !== undefined) await chmod(temp, mode);
      await rename(temp, target);
    } catch (err) {
      await rm(temp, { force: true });
      throw err;
    }
    this.entryCache.delete(reviewId);
    return { hash: sha256Hex(content) };
  }

  /** Real path to write for `abs`, which must stay under the (real) head root even through symlinks. */
  private async writableTarget(realHead: string, abs: string): Promise<string> {
    let existing = abs;
    const missing: string[] = [];
    for (;;) {
      try {
        const real = await realpath(existing);
        const target = join(real, ...missing.reverse());
        if (!isUnder(target, realHead) || target === realHead) throw new GutterError('INVALID', `path escapes the work tree: ${abs}`);
        return target;
      } catch (err) {
        if (err instanceof GutterError) throw err;
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        missing.push(basename(existing));
        const parent = dirname(existing);
        if (parent === existing) throw new GutterError('INVALID', `path escapes the work tree: ${abs}`);
        existing = parent;
      }
    }
  }

  async setViewed(reviewId: string, path: string, viewed: boolean, hash: string): Promise<void> {
    validateRelPath(path);
    await this.store.update(reviewId, (record) => {
      if (viewed) record.viewed[path] = hash ?? '';
      else delete record.viewed[path];
    });
  }

  async deleteReview(reviewId: string, opts: { onlyWithoutThreads?: boolean; permanent?: boolean } = {}): Promise<boolean> {
    return this.serialized(reviewId, async () => {
      const record = await this.readRecord(reviewId);
      // The record goes first so the thread check and the removal share the store's lock; a worktree left behind
      // by a failed removal has no review and `gutter worktrees --prune` removes it.
      const { permanent, ...removeOpts } = opts;
      const removed = permanent ? await this.store.remove(reviewId, removeOpts) : await this.store.trash(reviewId, removeOpts);
      if (!removed) return false;
      this.entryCache.delete(reviewId);
      this.recordShapes.delete(reviewId);
      this.prLoaded.delete(reviewId);
      if (record.target.kind === 'range' || record.target.kind === 'pr') {
        const path = worktreePath(this.home, record.repoRoot, reviewId);
        if (existsSync(path)) {
          await withDirLock(this.home, path, () => removeWorktree(this.home, { path, reviewId, repoRoot: record.repoRoot }));
        }
      }
      return true;
    });
  }

  // ------------------------------------------------------------ reading other files

  private async shape(reviewId: string): Promise<{ repoRoot: string; target: Target; headRoot: string; editable: boolean }> {
    const shape = this.recordShapes.get(reviewId) ?? (await this.readRecord(reviewId));
    const inPlace = shape.target.kind === 'local' || shape.target.kind === 'files';
    return {
      repoRoot: shape.repoRoot,
      target: shape.target,
      headRoot: inPlace ? shape.repoRoot : worktreePath(this.home, shape.repoRoot, reviewId),
      editable: inPlace,
    };
  }

  async headRootOf(reviewId: string): Promise<string> {
    return (await this.shape(reviewId)).headRoot;
  }

  async isGit(reviewId: string): Promise<boolean> {
    const { target, headRoot } = await this.shape(reviewId);
    return target.kind !== 'files' || inGitWorkTree(headRoot);
  }

  private goRoots(): Promise<string[]> {
    this.goRootsPromise ??= runProcess('go', ['env', 'GOROOT', 'GOMODCACHE'], { timeoutMs: 15_000 })
      .then((r) =>
        r.code === 0
          ? r.stdout
              .toString('utf8')
              .split('\n')
              .map((l) => l.trim())
              .filter((l) => isAbsolute(l) && existsSync(l))
              .map(realpathOrSelf)
          : [],
      )
      .catch(() => []);
    return this.goRootsPromise;
  }

  async readPolicy(reviewId: string): Promise<ReadPolicy> {
    return this.policyFor(await this.shape(reviewId));
  }

  private async policyFor({ repoRoot, headRoot, editable }: { repoRoot: string; headRoot: string; editable: boolean }): Promise<ReadPolicy> {
    const roots = [realpathOrSelf(headRoot), realpathOrSelf(repoRoot), ...(await this.goRoots())];
    return {
      headRoot,
      editable,
      isReadable: (absPath) => {
        if (typeof absPath !== 'string' || !isAbsolute(absPath) || absPath.includes('\0')) return false;
        const real = realpathOfNearest(resolve(absPath));
        return roots.some((root) => isUnder(real, root));
      },
    };
  }

  async openFile(reviewId: string, absPath: string, extraAllowed: (absPath: string) => boolean): Promise<OpenedFile> {
    if (typeof absPath !== 'string' || !isAbsolute(absPath)) throw new GutterError('INVALID', `path must be absolute: ${absPath}`);
    const shape = await this.shape(reviewId);
    const policy = await this.policyFor(shape);
    const filesReview = shape.target.kind === 'files';
    let real: string;
    try {
      real = await realpath(absPath);
    } catch {
      throw new GutterError('FILE_MISSING', `file not found: ${absPath}`);
    }
    // git internals (config may hold credentials in remote URLs) are never part of a review.
    if (isGitDirPath(real)) throw new GutterError('INVALID', `reading ${absPath} is not allowed (inside .git)`);
    const allowed = policy.isReadable(real) || extraAllowed(resolve(absPath)) || extraAllowed(real);
    if (!allowed) throw new GutterError('INVALID', `reading ${absPath} is not allowed (outside the review's files and dependencies)`);
    const info = await stat(real);
    if (info.isDirectory()) throw new GutterError('INVALID', `${absPath} is a directory`);
    if (!info.isFile()) throw new GutterError('INVALID', `${absPath} is not a regular file`);

    const realHead = realpathOrSelf(policy.headRoot);
    const relPath = isUnder(real, realHead) && real !== realHead ? relative(realHead, real).split(sep).join('/') : null;
    const languageId = languageIdForPath(real);
    const base = {
      absPath: resolve(absPath),
      relPath,
      inReview: relPath !== null && (filesReview || (this.cachedPaths(reviewId)?.has(relPath) ?? false)),
      languageId,
      editable: policy.editable && relPath !== null && !isGitDirPath(relPath),
    };
    if (info.size > MAX_SIDE_BYTES) return { ...base, content: '', hash: '', tooLarge: true };
    const data = await readFile(real);
    if (isBinary(data)) throw new GutterError('INVALID', `${absPath} is a binary file`);
    const content = data.toString('utf8');
    if (relPath !== null) await this.comments.snapshot(content);
    return { ...base, content, hash: sha256Hex(content), tooLarge: false };
  }

  async readAsset(reviewId: string, path: string): Promise<Buffer> {
    validateRelPath(path);
    const refused = () => new GutterError('INVALID', `reading ${path} is not allowed (outside the review root or inside .git)`);
    if (isGitDirPath(path)) throw refused();
    const headRoot = await this.headRootOf(reviewId);
    const realHead = await realpath(headRoot).catch(() => {
      throw new GutterError('NOT_FOUND', `${headRoot} does not exist`);
    });
    let real: string;
    try {
      real = await realpath(join(realHead, path));
    } catch {
      throw new GutterError('FILE_MISSING', `file not found: ${path}`);
    }
    if (!isUnder(real, realHead) || isGitDirPath(relative(realHead, real))) throw refused();
    const info = await stat(real).catch(() => {
      throw new GutterError('FILE_MISSING', `file not found: ${path}`);
    });
    if (!info.isFile()) throw new GutterError('INVALID', `not a regular file: ${path}`);
    if (info.size > MAX_SIDE_BYTES) throw new GutterError('INVALID', `${path} is too large`);
    return readFile(real);
  }

  async allFiles(reviewId: string): Promise<string[]> {
    const resolved = await this.resolve(reviewId, false);
    if (!resolved.git) return (await walkFiles(resolved.headRoot)).sort();
    const files = await allWorkTreeFiles(resolved.headRoot);
    if (resolved.headOid !== null) return files.sort();
    // Deleted-but-tracked files are still in the index.
    const present = await mapLimit(files, 64, async (p) => {
      try {
        await lstat(join(resolved.headRoot, p));
        return true;
      } catch {
        return false;
      }
    });
    return files.filter((_, i) => present[i]).sort();
  }

  async permalink(reviewId: string, req: PermalinkRequest): Promise<Permalink> {
    const r = await this.resolve(reviewId, false);
    return githubPermalink(
      { target: r.record.target, repoRoot: r.repoRoot, headRoot: r.headRoot, git: r.git, baseOid: r.baseOid, headOid: r.headOid },
      req,
    );
  }

  async listTree(reviewId: string, dir: string): Promise<TreeListing> {
    if (dir !== '') validateRelPath(dir);
    const resolved = await this.resolve(reviewId, false);
    return listDirectory(resolved.headRoot, dir, resolved.git);
  }

  // ------------------------------------------------------------ managed worktrees

  async listWorktrees(): Promise<{ path: string; reviewId: string | null; repoRoot: string | null }[]> {
    const worktrees = listManagedWorktrees(this.home);
    return Promise.all(
      worktrees.map(async (w) => ({
        path: w.path,
        reviewId: w.reviewId && (await this.store.read(w.reviewId).catch(() => null)) ? w.reviewId : null,
        repoRoot: w.repoRoot,
      })),
    );
  }

  async pruneWorktrees(): Promise<string[]> {
    const removed: string[] = [];
    for (const w of listManagedWorktrees(this.home)) {
      const alive = w.reviewId !== null && (await this.store.read(w.reviewId).catch(() => null)) !== null;
      if (alive) continue;
      await removeWorktree(this.home, w);
      removed.push(w.path);
    }
    const repos = new Set(
      (await this.store.list()).map((r) => r.repoRoot).filter((root) => existsSync(root)),
    );
    for (const repo of repos) await gitRaw(repo, ['worktree', 'prune']);
    return removed;
  }
}

function summarize(r: ReviewRecord): ReviewSummary {
  return {
    id: r.id,
    title: r.title,
    repoRoot: r.repoRoot,
    repoName: basename(r.repoRoot),
    target: r.target,
    openThreads: r.threads.filter((t) => t.status === 'open').length,
    resolvedThreads: r.threads.filter((t) => t.status === 'resolved').length,
    updatedAt: r.updatedAt,
  };
}

export function createReviewService(opts: ReviewServiceOptions): LocalReviewService {
  return new LocalReviewService(opts);
}
