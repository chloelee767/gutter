import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Command, CommanderError, Option } from 'commander';
import { defaultAuthor } from '../core/author.js';
import { commonDir } from '../core/git.js';
import { GutterError } from '../core/contracts.js';
import { sha256Hex } from '../core/hash.js';
import { packageRoot, packageVersion } from '../core/package-root.js';
import { gutterHome } from '../core/paths.js';
import { describeTarget, reviewIdFor } from '../core/targets.js';
import { realpathOrSelf } from '../core/worktrees.js';
import { DEFAULT_PORT, type RunningServer } from '../server/index.js';
import { createCoreServices, type CoreServices } from '../server/services.js';
import type { ErrorCode, ResolvedThread, ReviewSummary, Side, Target, TrashedReviewSummary } from '../shared/types.js';
import { buildAgentReview, renderAgentReview } from './agent-view.js';
import { resolveBody } from './body.js';
import { relativeTime, threadHeader } from './format.js';
import { filesLocationHash, openBrowser, reviewUrl, runningServerUrl, serveForeground } from './serve.js';

export interface CliIO {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdout(text: string): void;
  stderr(text: string): void;
  readStdin(): Promise<string>;
  openBrowser(url: string): void;
  /** Tests: receive a server started by this command instead of it running until a signal. */
  onServer?(server: RunningServer): void;
}

const EXIT_CODES: Record<ErrorCode, number> = {
  INVALID: 1,
  UNAVAILABLE: 1,
  NOT_FOUND: 2,
  FILE_MISSING: 2,
  AMBIGUOUS: 3,
  CONFLICT: 3,
};

function isUnder(path: string, root: string): boolean {
  return path === root || path.startsWith(root + sep);
}

/** `path:12` or `path:12-14`. */
export function parseLocation(value: string): { path: string; startLine: number; endLine: number } {
  const match = /^(.+):(\d+)(?:-(\d+))?$/.exec(value);
  if (!match) throw new GutterError('INVALID', `expected <path>:<line>[-<line>], got ${JSON.stringify(value)}`);
  const startLine = Number(match[2]);
  const endLine = match[3] === undefined ? startLine : Number(match[3]);
  if (startLine < 1 || endLine < startLine) throw new GutterError('INVALID', `invalid line range in ${JSON.stringify(value)}`);
  return { path: match[1]!, startLine, endLine };
}

function parsePort(value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new GutterError('INVALID', `invalid port: ${JSON.stringify(value)}`);
  return port;
}

type ParsedTarget = { repoRoot: string; target: Target; path: string | null };

export function buildProgram(io: CliIO): Command {
  const home = gutterHome(io.env);
  const author = (explicit?: string) => defaultAuthor(explicit, io.env);
  const print = (lines: string | string[]) => io.stdout(Array.isArray(lines) ? lines.join('\n') : lines);
  const printJson = (value: unknown) => io.stdout(JSON.stringify(value, null, 2));
  const services = (refreshPrOnFirstLoad = false): CoreServices =>
    createCoreServices({ home, refreshPrOnFirstLoad, notice: (message) => io.stderr(`gutter: ${message}`) });
  const body = (option: string | undefined, required = true) => resolveBody(option, io.readStdin, required);

  /** Target args relative to cwd; a files target also prints its root on stderr (agents see where comments go). */
  async function parseTarget(core: CoreServices, target: string[], root?: string): Promise<ParsedTarget> {
    return announceRoot(await core.reviews.parseTarget(io.cwd, target, { root }));
  }

  function announceRoot(parsed: ParsedTarget): ParsedTarget {
    if (parsed.target.kind === 'files') io.stderr(`gutter: files review: ${parsed.repoRoot}`);
    return parsed;
  }

  /** Review id from --review (id prefix) or from the target args relative to cwd. Does not register. */
  async function findReview(
    core: CoreServices,
    target: string[],
    reviewOpt?: string,
    root?: string,
  ): Promise<{ id: string; exists: boolean; label: string; repoRoot?: string; filesPath?: string }> {
    if (reviewOpt) {
      if (root !== undefined) throw new GutterError('INVALID', '--root and --review cannot be used together; --review already names the review');
      const matches = (await core.reviews.list()).filter((r) => r.id.startsWith(reviewOpt));
      if (matches.length === 0) throw new GutterError('NOT_FOUND', `no review matches "${reviewOpt}" (see \`gutter reviews\`)`);
      if (matches.length > 1) throw new GutterError('AMBIGUOUS', `"${reviewOpt}" matches several reviews: ${matches.map((r) => r.id).join(', ')}`);
      return { id: matches[0]!.id, exists: true, label: matches[0]!.title };
    }
    const { repoRoot, target: parsed, path } = await parseTarget(core, target, root);
    const id = reviewIdFor(repoRoot, parsed);
    const exists = (await core.store.read(id)) !== null;
    return { id, exists, label: `${describeTarget(parsed)} in ${repoRoot}`, repoRoot, ...(path !== null ? { filesPath: path } : {}) };
  }

  /** Reviews of the same repository (any of its worktrees), e.g. the `gutter main` review when `gutter comments` looked for local changes. */
  async function reviewsOfRepo(core: CoreServices, repoRoot: string): Promise<ReviewSummary[]> {
    const common = await commonDir(repoRoot).catch(() => null);
    const sameRepo = async (root: string) => root === repoRoot || (common !== null && (await commonDir(root).catch(() => null)) === common);
    const all = await core.reviews.list();
    const same = await Promise.all(all.map((r) => sameRepo(r.repoRoot)));
    return all.filter((_, i) => same[i]);
  }

  async function registerReview(
    core: CoreServices,
    target: string[],
    opts: { review?: string; root?: string; side?: Side; commentedPath?: string } = {},
  ): Promise<{ id: string; path: string | null; created: boolean; filesRoot: string | null }> {
    if (opts.review) return { id: (await findReview(core, [], opts.review, opts.root)).id, path: null, created: false, filesRoot: null };
    const { repoRoot, target: parsed, path } = await (opts.commentedPath === undefined
      ? parseTarget(core, target, opts.root)
      : parseAddTarget(core, target, opts.commentedPath, opts.root));
    if (parsed.kind === 'files' && opts.side === 'old') throw oldSideInFilesReview();
    const created = (await core.store.read(reviewIdFor(repoRoot, parsed))) === null;
    return { id: await core.reviews.register(repoRoot, parsed), path, created, filesRoot: parsed.kind === 'files' ? repoRoot : null };
  }

  /**
   * The nearest files review above `root`, with its open threads under `path` (relative to `root`). The root rule never
   * picks a review above a git repo for the repo's paths, yet that review's UI shows the repo's files and takes comments
   * on them, so the CLI points at it rather than letting those comments go unseen.
   */
  async function outerFilesReview(core: CoreServices, root: string, path: string): Promise<{ root: string; path: string; openThreads: number } | null> {
    const realRoot = realpathOrSelf(root);
    const outer = (await core.store.list())
      .filter((r) => r.target.kind === 'files' && realpathOrSelf(r.repoRoot) !== realRoot && isUnder(realRoot, realpathOrSelf(r.repoRoot)))
      .sort((a, b) => b.repoRoot.length - a.repoRoot.length)[0];
    if (!outer) return null;
    const outerPath = relative(realpathOrSelf(outer.repoRoot), join(realRoot, path)).split(sep).join('/');
    const openThreads = outer.threads.filter((t) => t.status === 'open' && (t.path === outerPath || t.path.startsWith(outerPath + '/'))).length;
    return { root: outer.repoRoot, path: outerPath, openThreads };
  }

  function describeOuter(outer: { root: string; path: string; openThreads: number }): string {
    const threads = `${outer.openThreads} open thread${outer.openThreads === 1 ? '' : 's'}`;
    return `${outer.root} (files review) also covers it, with ${threads} under ${outer.path}`;
  }

  /**
   * `add`'s target: with a path target, an existing files review nearest the commented file wins over the target
   * word's root, so `gutter add proj/plan.md:3 -m ... .` lands in the `proj` review the user reads it in.
   */
  async function parseAddTarget(core: CoreServices, target: string[], commentedPath: string, root?: string): Promise<ParsedTarget> {
    const commented = resolve(io.cwd, commentedPath);
    if (existsSync(commented) && (await core.reviews.pathTargetWord(io.cwd, target)) !== null) {
      // Before the target word, whose root may be refused (e.g. `.` in $HOME) although the file's review would take it.
      // A file without an allowed root of its own falls through to the target word's error.
      const fromFile = await core.reviews.parseTarget(io.cwd, [commented], { root }).catch(() => null);
      if (fromFile && (await core.store.read(reviewIdFor(fromFile.repoRoot, fromFile.target))) !== null) return announceRoot(fromFile);
    }
    return announceRoot(await core.reviews.parseTarget(io.cwd, target, { root }));
  }

  function oldSideInFilesReview(): GutterError {
    return new GutterError('INVALID', 'a files review has no old side; drop --side old');
  }

  /** How a refused `add` names the review whose diff the file is not in. */
  function diffLabel(target: Target, title: string): string {
    return target.kind === 'local' && target.base === 'HEAD' ? 'local changes' : `the diff of ${title}`;
  }

  /** A path as the user would type it back in a shell command. */
  function shellWord(word: string): string {
    return /^[\w./@:+~-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
  }

  function warn(warnings: string[]) {
    for (const w of warnings) io.stderr(`gutter: warning: ${w}`);
  }

  async function threadJson(core: CoreServices, reviewId: string, threadId: string) {
    const ctx = await core.reviews.context(reviewId);
    return core.comments.resolveThread(ctx, threadId);
  }

  async function report(core: CoreServices, verb: string, result: { reviewId: string; threadId: string }, json: boolean) {
    const thread = await threadJson(core, result.reviewId, result.threadId);
    if (json) printJson(thread);
    else print(`${verb} ${threadHeader(thread)}`);
  }

  const jsonOption = () => new Option('--json', 'machine-readable output');
  const authorOption = () => new Option('--author <name>', 'comment author (default: $GUTTER_AUTHOR, git user.name, $USER)');
  const bodyOption = () => new Option('-m, --body <text>', 'comment body (markdown); "-m -" reads it from stdin');
  const reviewOption = () => new Option('--review <id>', 'review id or unique prefix (instead of a target)');
  const rootOption = () => new Option('--root <dir>', 'files review root for a path target (default: the review already covering it, its git repo, or its folder)');

  const program = new Command()
    .name('gutter')
    .description(
      'Review git diffs and GitHub PRs in the browser, with comments and LSP code navigation.\n' +
        'target: (none) = local changes vs HEAD | <rev> | <a>..<b> | <a>...<b> | pr <n|url> | <PR url> | <path> (files review)\n' +
        'Agents: run `gutter guide` first.',
    )
    .version(packageVersion)
    // `gutter serve --port N`: options after a subcommand are the subcommand's, not the root command's.
    .enablePositionalOptions()
    .showHelpAfterError()
    .exitOverride()
    .configureOutput({
      writeOut: (s) => io.stdout(s.replace(/\n$/, '')),
      writeErr: (s) => io.stderr(s.replace(/\n$/, '')),
    })
    .argument('[target...]', 'what to review')
    .option('--no-open', 'print the URL without opening a browser')
    .option('--port <port>', 'port to start the server on if none is running', String(DEFAULT_PORT))
    .option('--refresh', 'PRs: re-fetch from GitHub even if fetched recently')
    .addOption(rootOption())
    .action(async (target: string[], opts: { open: boolean; port: string; refresh?: boolean; root?: string }) => {
      const core = services(true);
      const { id, path } = await registerReview(core, target, { root: opts.root }).catch((err: unknown) => {
        // `gutter comment` (a typo of a command) reads as a revision named "comment".
        if (target.length === 1 && err instanceof GutterError && err.message.startsWith('unknown revision')) {
          throw new GutterError(err.code, `${err.message} (and not a gutter command; see \`gutter --help\`)`);
        }
        throw err;
      });
      const described = await core.reviews.describe(id, { refresh: opts.refresh });
      warn(described.warnings);
      let base = await runningServerUrl(home);
      if (!base) base = (await serveForeground(core, parsePort(opts.port), io)).url;
      const isDir = path ? (statSync(join(described.ctx.repoRoot, path), { throwIfNoEntry: false })?.isDirectory() ?? false) : false;
      const url = reviewUrl(base, id, path ? filesLocationHash(path, isDir) : '');
      print(url);
      if (opts.open) io.openBrowser(url);
    });

  program
    .command('serve')
    .description('run the web server in the foreground (port auto-increments if busy); Ctrl-C stops it')
    .option('--port <port>', 'first port to try', String(DEFAULT_PORT))
    .action(async (opts: { port: string }) => {
      const running = await runningServerUrl(home);
      if (running) throw new GutterError('CONFLICT', `a gutter server is already running at ${running}`);
      await serveForeground(services(true), parsePort(opts.port), io);
    });

  const reviews = program
    .command('reviews')
    .description('list known reviews, newest first (`reviews rm <id>` moves one to the trash; see `reviews trash`)')
    .addOption(jsonOption())
    .action(async (opts: { json?: boolean }) => {
      const list = await services().reviews.list();
      if (opts.json) return printJson(list);
      if (list.length === 0) return print('No reviews yet. Run `gutter` in a git repository.');
      print(
        list.map((r) => `${r.id}  ${r.title}  [${r.repoName}: ${describeTarget(r.target)}]  ${r.openThreads} open, ${r.resolvedThreads} resolved  · ${relativeTime(r.updatedAt)}`),
      );
    });

  reviews
    .command('rm')
    .description('move a review to the trash (its comment threads are kept, its managed worktree is removed); `reviews restore` undoes it until the trash expires')
    .argument('<review-id>', 'review id or unique prefix (see `gutter reviews`)')
    .addOption(jsonOption())
    .action(async (reviewId: string, opts: { json?: boolean }) => {
      const core = services();
      await core.store.purgeExpiredTrash();
      const found = await findReview(core, [], reviewId);
      await core.reviews.deleteReview(found.id);
      const { purgeAt } = (await core.reviews.listTrash()).find((r) => r.id === found.id)!;
      if (opts.json) return printJson({ deleted: found.id, restorableUntil: purgeAt });
      print(`Deleted review ${found.id} (${found.label}). Restore it with \`gutter reviews restore ${found.id}\` before ${purgeAt.slice(0, 10)}.`);
    });

  /** The trashed review matching an id or unique prefix. */
  async function findTrashed(core: CoreServices, idOrPrefix: string): Promise<TrashedReviewSummary> {
    const matches = (await core.reviews.listTrash()).filter((r) => r.id.startsWith(idOrPrefix));
    if (matches.length === 0) throw new GutterError('NOT_FOUND', `no trashed review matches "${idOrPrefix}" (see \`gutter reviews trash\`)`);
    const ids = [...new Set(matches.map((r) => r.id))];
    if (ids.length > 1) throw new GutterError('AMBIGUOUS', `"${idOrPrefix}" matches several trashed reviews: ${ids.join(', ')}`);
    return matches[0]!;
  }

  reviews
    .command('trash')
    .description('list deleted reviews that can still be restored, most recently deleted first')
    .addOption(jsonOption())
    .action(async (opts: { json?: boolean }) => {
      const core = services();
      await core.store.purgeExpiredTrash();
      const list = await core.reviews.listTrash();
      if (opts.json) return printJson(list);
      if (list.length === 0) return print('The trash is empty.');
      print(
        list.map(
          (r) =>
            `${r.id}  ${r.title}  [${r.repoName}: ${describeTarget(r.target)}]  ${r.openThreads} open, ${r.resolvedThreads} resolved  · deleted ${relativeTime(r.deletedAt)}, purged on ${r.purgeAt.slice(0, 10)}`,
        ),
      );
    });

  reviews
    .command('restore')
    .description('bring a review back from the trash')
    .argument('<review-id>', 'review id or unique prefix (see `gutter reviews trash`)')
    .addOption(jsonOption())
    .action(async (reviewId: string, opts: { json?: boolean }) => {
      const core = services();
      await core.store.purgeExpiredTrash();
      const found = await findTrashed(core, reviewId);
      await core.reviews.restoreReview(found.id);
      if (opts.json) return printJson({ restored: found.id });
      print(`Restored review ${found.id} (${found.title})`);
    });

  reviews
    .command('purge')
    .description('permanently delete a review in the trash now')
    .argument('<review-id>', 'review id or unique prefix (see `gutter reviews trash`)')
    .addOption(jsonOption())
    .action(async (reviewId: string, opts: { json?: boolean }) => {
      const core = services();
      await core.store.purgeExpiredTrash();
      const found = await findTrashed(core, reviewId);
      await core.reviews.purgeReview(found.id);
      if (opts.json) return printJson({ purged: found.id });
      print(`Permanently deleted review ${found.id} (${found.title})`);
    });

  program
    .command('comments')
    .description('comment threads with file:line and the code they are on (the view for agents)')
    .argument('[target...]', 'which review (default: local changes in the current repo); a path: its files review, filtered to that file or folder')
    .addOption(reviewOption())
    .addOption(rootOption())
    .option('--all', 'include resolved threads')
    .option('--refresh', 'PRs: re-fetch from GitHub first')
    .addOption(jsonOption())
    .action(async (target: string[], opts: { review?: string; root?: string; all?: boolean; refresh?: boolean; json?: boolean }) => {
      const core = services();
      const found = await findReview(core, target, opts.review, opts.root);
      if (!found.exists && found.filesPath !== undefined) {
        const word = shellWord(target.join(' ').trim());
        const outer = opts.root === undefined ? await outerFilesReview(core, found.repoRoot!, found.filesPath) : null;
        if (outer) {
          throw new GutterError(
            'NOT_FOUND',
            `No files review covers ${word} in ${found.repoRoot}; ${describeOuter(outer)}: gutter comments --root ${shellWord(outer.root)} ${word}`,
          );
        }
        throw new GutterError('NOT_FOUND', `No files review covers ${word}; open one with \`gutter ${word}\``);
      }
      if (!found.exists) {
        const others = found.repoRoot ? await reviewsOfRepo(core, found.repoRoot) : [];
        if (opts.json) {
          const otherReviews = others.map((r) => ({ id: r.id, title: r.title, target: r.target, openThreads: r.openThreads }));
          return printJson({ review: null, counts: { open: 0, resolved: 0 }, threads: [], otherReviews });
        }
        if (others.length === 0) return print(`No review yet for ${found.label}; nothing to show.`);
        return print([
          `No review yet for ${found.label}. Other reviews of this repository:`,
          ...others.map((r) => `  ${r.id}  ${r.title}  (${r.openThreads} open)  ->  gutter comments --review ${r.id.slice(0, 8)}`),
        ]);
      }
      const described = await core.reviews.describe(found.id, { refresh: opts.refresh });
      warn(described.warnings);
      const filter = found.filesPath || null;
      const threads = (await core.comments.resolveAll(described.ctx)).filter(
        (t) => filter === null || t.path === filter || t.path.startsWith(filter + '/'),
      );
      const record = (await core.store.read(found.id)) ?? described.ctx.record;
      const view = await buildAgentReview(record, described.ctx, threads, described, Boolean(opts.all), filter);
      if (opts.json) return printJson(view);
      print(renderAgentReview(view, Boolean(opts.all)));
    });

  program
    .command('add')
    .description('add a comment thread on lines of a file in the diff (or, with a path target such as `.`, in the files review)')
    .argument('<location>', '<path>:<line>[-<line>] (path relative to the cwd or review root)')
    .argument('[target...]', 'which review (default: local changes in the current repo); a path such as `.`: its files review')
    .addOption(bodyOption())
    .addOption(new Option('--side <side>', 'new (head) or old (base) side').choices(['new', 'old']).default('new'))
    .addOption(reviewOption())
    .addOption(rootOption())
    .addOption(authorOption())
    .addOption(jsonOption())
    .action(async (location: string, target: string[], opts: { body?: string; side: Side; review?: string; root?: string; author?: string; json?: boolean }) => {
      const core = services();
      const loc = parseLocation(location);
      const text = (await body(opts.body))!;
      const { id, created, filesRoot } = await registerReview(core, target, { review: opts.review, root: opts.root, side: opts.side, commentedPath: loc.path });
      const outer = created && filesRoot !== null && opts.root === undefined ? await outerFilesReview(core, filesRoot, '') : null;
      if (outer) warn([`this comment starts a new files review at ${filesRoot}, but ${describeOuter(outer)}; to comment there instead, pass --root ${shellWord(outer.root)}`]);
      // A refused add leaves no trace: the review needs to exist to be resolved, so one made here is removed again,
      // unless someone commented on it meanwhile (e.g. in the browser while a PR was being fetched).
      const thread = await addThread(core, id, location, loc, text, opts).catch(async (err: unknown) => {
        if (created) await core.reviews.deleteReview(id, { onlyWithoutThreads: true, permanent: true }).catch(() => {});
        throw err;
      });
      if (opts.json) printJson(thread);
      else print(`Added ${threadHeader(thread)}`);
    });

  async function addThread(
    core: CoreServices,
    id: string,
    location: string,
    loc: ReturnType<typeof parseLocation>,
    text: string,
    opts: { side: Side; author?: string },
  ): Promise<ResolvedThread> {
    const ctx = await core.reviews.context(id);
    if (opts.side === 'old' && ctx.baseOid === null) throw oldSideInFilesReview();
    const given = repoRelativePath(loc.path, [ctx.headRoot, ctx.repoRoot]);
    // Old-side threads live on the old path; agents naturally give the current (new) one.
    const path = opts.side === 'old' ? (core.reviews.oldPathOf(id, given) ?? given) : given;
    const content = await ctx.getContent(path, opts.side);
    if (content === null) throw new GutterError('FILE_MISSING', `${path} does not exist on the ${opts.side} side (or is binary/too large)`);
    // The web UI allows comments outside the diff; agents asked for a diff review mean the diff.
    if (!ctx.inDiff(path, opts.side)) {
      throw new GutterError(
        'INVALID',
        `${path} is not in ${diffLabel(ctx.record.target, ctx.record.title)}; to comment on the file as-is, add \`.\` (files review): gutter add ${shellWord(location)} -m ... .`,
      );
    }
    return core.comments.createThread(ctx, {
      path,
      side: opts.side,
      startLine: loc.startLine,
      endLine: loc.endLine,
      contentHash: sha256Hex(content),
      body: text,
      author: author(opts.author),
    });
  }

  function repoRelativePath(input: string, roots: string[]): string {
    const cwd = realpathOrSelf(io.cwd);
    const abs = realpathOrSelf(resolve(cwd, input));
    for (const root of roots.map(realpathOrSelf)) {
      if (isUnder(abs, root) && abs !== root) return relative(root, abs).split(sep).join('/');
    }
    if (isAbsolute(input) || input.split('/')[0] === '..') throw new GutterError('INVALID', `${input} is outside the review's repository`);
    return input.replace(/^(\.\/)+/, '');
  }

  program
    .command('reply')
    .description('reply to a thread')
    .argument('<thread-id>')
    .addOption(bodyOption())
    .addOption(authorOption())
    .addOption(jsonOption())
    .action(async (id: string, opts: { body?: string; author?: string; json?: boolean }) => {
      const core = services();
      const result = await core.comments.reply(id, { body: (await body(opts.body))!, author: author(opts.author) });
      await report(core, 'Replied to', result, Boolean(opts.json));
    });

  program
    .command('resolve')
    .description('resolve a thread, optionally with a closing reply')
    .argument('<thread-id>')
    .addOption(bodyOption())
    .addOption(authorOption())
    .addOption(jsonOption())
    .action(async (id: string, opts: { body?: string; author?: string; json?: boolean }) => {
      const core = services();
      const who = author(opts.author);
      const text = await body(opts.body, false);
      if (text !== undefined) await core.comments.reply(id, { body: text, author: who });
      await report(core, 'Resolved', await core.comments.setStatus(id, 'resolved', who), Boolean(opts.json));
    });

  program
    .command('reopen')
    .description('reopen a resolved thread')
    .argument('<thread-id>')
    .addOption(authorOption())
    .addOption(jsonOption())
    .action(async (id: string, opts: { author?: string; json?: boolean }) => {
      const core = services();
      await report(core, 'Reopened', await core.comments.setStatus(id, 'open', author(opts.author)), Boolean(opts.json));
    });

  program
    .command('edit')
    .description('replace the body of a comment')
    .argument('<comment-id>')
    .addOption(bodyOption())
    .addOption(jsonOption())
    .action(async (id: string, opts: { body?: string; json?: boolean }) => {
      const core = services();
      await report(core, 'Edited comment in', await core.comments.editComment(id, (await body(opts.body))!), Boolean(opts.json));
    });

  program
    .command('rm')
    .description('delete a thread (t_...) or one comment (c_...); deleting a root comment deletes its thread')
    .argument('<id>')
    .addOption(jsonOption())
    .action(async (id: string, opts: { json?: boolean }) => {
      const core = services();
      const found = await core.comments.find(id);
      let deleted: { kind: 'thread' | 'comment'; id: string };
      if (found.commentId) {
        const { deletedThread } = await core.comments.deleteComment(found.commentId);
        deleted = deletedThread ? { kind: 'thread', id: found.threadId } : { kind: 'comment', id: found.commentId };
      } else {
        await core.comments.deleteThread(found.threadId);
        deleted = { kind: 'thread', id: found.threadId };
      }
      if (opts.json) printJson(deleted);
      else print(`Deleted ${deleted.kind} ${deleted.id}`);
    });

  program
    .command('worktrees')
    .description(`managed worktrees (read-only checkouts of range/PR heads under ${join(home, 'worktrees')})`)
    .option('--prune', 'remove worktrees whose review is gone')
    .addOption(jsonOption())
    .action(async (opts: { prune?: boolean; json?: boolean }) => {
      const core = services();
      if (opts.prune) {
        const removed = await core.reviews.pruneWorktrees();
        if (opts.json) return printJson({ removed });
        return print(removed.length === 0 ? 'Nothing to prune.' : removed.map((p) => `Removed ${p}`));
      }
      const list = await core.reviews.listWorktrees();
      if (opts.json) return printJson(list);
      if (list.length === 0) return print('No managed worktrees.');
      print(list.map((w) => `${w.path}  ${w.reviewId ? `review ${w.reviewId}` : '(review gone; `--prune` removes it)'}  repo: ${w.repoRoot ?? '?'}`));
    });

  program
    .command('guide')
    .description('print the guide for AI agents using this CLI')
    .action(() => {
      io.stdout(readFileSync(join(packageRoot, 'docs', 'AGENT_GUIDE.md'), 'utf8').replace(/\n$/, ''));
    });

  return program;
}

/** Runs the CLI; resolves with the exit code. A command that starts a server resolves once it is listening. */
export async function runCli(argv: string[], io: CliIO): Promise<number> {
  const program = buildProgram(io);
  try {
    await program.parseAsync(argv, { from: 'user' });
    return 0;
  } catch (err) {
    if (err instanceof CommanderError) return err.exitCode;
    if (err instanceof GutterError) {
      io.stderr(`gutter: ${err.message}`);
      return EXIT_CODES[err.code];
    }
    io.stderr(`gutter: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    return 1;
  }
}

