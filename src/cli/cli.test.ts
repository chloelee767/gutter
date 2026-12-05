import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../core/hash.js';
import { gitSync, initRepo, isolateGitConfig, tempDir, writeFiles } from '../core/test-repo.js';
import { createCoreServices } from '../server/services.js';
import type { RunningServer } from '../server/index.js';
import type { ResolvedThread, ReviewSummary } from '../shared/types.js';
import type { AgentReview } from './agent-view.js';
import { parseLocation, runCli } from './program.js';
import { filesLocationHash } from './serve.js';

beforeAll(() => isolateGitConfig());

let dir: string;
let repo: string;
let opened: string[];
let servers: RunningServer[];

const MAIN_GO = `package main

import "fmt"

func main() {
	fmt.Println("hello")
}

func helper() int {
	return 1
}
`;

beforeEach(() => {
  dir = tempDir('gutter-cli-');
  repo = join(dir, 'repo');
  mkdirSync(repo);
  initRepo(repo, { 'main.go': MAIN_GO, 'pkg/util.go': 'package pkg\n\nfunc Util() {}\n' });
  writeFiles(repo, { 'main.go': MAIN_GO.replace('"hello"', '"hello, world"') });
  opened = [];
  servers = [];
});

afterEach(async () => {
  for (const s of servers) await s.close();
  rmSync(dir, { recursive: true, force: true });
});

async function gutter(args: string[], opts: { cwd?: string; stdin?: string } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, {
    cwd: opts.cwd ?? repo,
    env: { ...process.env, GUTTER_HOME: join(dir, 'home'), GUTTER_AUTHOR: 'tester' },
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    readStdin: async () => opts.stdin ?? '',
    openBrowser: (url) => opened.push(url),
    onServer: (s) => servers.push(s),
  });
  return { code, stdout: out.join('\n'), stderr: err.join('\n') };
}

async function gutterJson<T>(args: string[], opts: { cwd?: string; stdin?: string } = {}): Promise<T> {
  const { code, stdout, stderr } = await gutter([...args, '--json'], opts);
  expect(code, stderr).toBe(0);
  return JSON.parse(stdout) as T;
}

describe('parseLocation', () => {
  it('parses lines and ranges', () => {
    expect(parseLocation('a/b.go:3')).toEqual({ path: 'a/b.go', startLine: 3, endLine: 3 });
    expect(parseLocation('a:b.go:3-5')).toEqual({ path: 'a:b.go', startLine: 3, endLine: 5 });
    expect(() => parseLocation('a.go')).toThrow(/expected/);
    expect(() => parseLocation('a.go:5-3')).toThrow(/invalid line range/);
  });
});

describe('gutter (open)', () => {
  it('registers the review, starts a server and opens the browser', async () => {
    const { code, stdout } = await gutter([]);
    expect(code).toBe(0);
    expect(servers).toHaveLength(1);
    const url = stdout.split('\n').at(-1)!;
    expect(url).toMatch(new RegExp(`^${servers[0]!.url}/r/[0-9a-f]{16}$`));
    expect(opened).toEqual([url]);
    const res = await fetch(url.replace(/\/r\//, '/api/reviews/'));
    expect(res.status).toBe(200);
  });

  it('serves on the port given to `serve --port`', async () => {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));
    expect((await gutter(['serve', '--port', String(port)])).code).toBe(0);
    expect(servers.map((s) => s.port)).toEqual([port]);
  });

  it('rejects an invalid port', async () => {
    expect(await gutter(['serve', '--port', 'abc'])).toMatchObject({ code: 1, stderr: 'gutter: invalid port: "abc"' });
  });

  it('reuses a running server', async () => {
    await gutter(['--no-open']);
    const second = await gutter(['--no-open']);
    expect(servers).toHaveLength(1);
    expect(second.stdout).toMatch(new RegExp(`^${servers[0]!.url}/r/`));
    expect(opened).toEqual([]);
  });

  it('fails with exit 1 for an unknown revision', async () => {
    const { code, stderr } = await gutter(['nosuchbranch', '--no-open']);
    expect(code).toBe(1);
    expect(stderr).toBe('gutter: unknown revision: nosuchbranch (and not a gutter command; see `gutter --help`)');
    expect(servers).toHaveLength(0);
  });
});

describe('comments', () => {
  it('adds a thread and shows it with code context', async () => {
    const thread = await gutterJson<ResolvedThread>(['add', 'main.go:6', '-m', 'Use a constant?']);
    expect(thread).toMatchObject({ path: 'main.go', side: 'new', resolution: { state: 'anchored', startLine: 6, endLine: 6 } });
    expect(thread.comments).toMatchObject([{ author: 'tester', body: 'Use a constant?' }]);

    const { code, stdout } = await gutter(['comments']);
    expect(code).toBe(0);
    expect(stdout).toContain('Review ');
    expect(stdout).toContain(`━━ ${thread.id} · open · main.go:6`);
    expect(stdout).toContain('new side: the file in your working tree');
    expect(stdout).toContain('  > 6 │ \tfmt.Println("hello, world")');
    expect(stdout).toContain('    3 │ import "fmt"');
    expect(stdout).toContain('    9 │ func helper() int {');
    expect(stdout).toMatch(/tester · just now · c_[a-z0-9]{6}\n {5}Use a constant\?/);
  });

  it('resolves paths relative to the cwd', async () => {
    writeFiles(repo, { 'pkg/util.go': 'package pkg\n\nfunc Util() { _ = 1 }\n' });
    const thread = await gutterJson<ResolvedThread>(['add', 'util.go:3', '-m', 'x'], { cwd: join(repo, 'pkg') });
    expect(thread.path).toBe('pkg/util.go');
  });

  it('comments on the old side', async () => {
    const thread = await gutterJson<ResolvedThread>(['add', 'main.go:6', '--side', 'old', '-m', 'was fine']);
    expect(thread.resolution.text).toBe('\tfmt.Println("hello")\n');
    const { stdout } = await gutter(['comments']);
    expect(stdout).toContain('OLD side: the base version');
  });

  it('comments on the old side of a renamed file by its new path', async () => {
    gitSync(repo, 'mv', 'pkg/util.go', 'pkg/helpers.go');
    const thread = await gutterJson<ResolvedThread>(['add', 'pkg/helpers.go:3', '--side', 'old', '-m', 'old name']);
    expect(thread).toMatchObject({ path: 'pkg/util.go', side: 'old', resolution: { state: 'anchored', text: 'func Util() {}\n' } });
  });

  it('gives JSON for agents', async () => {
    await gutter(['add', 'main.go:9-11', '-m', 'Unused']);
    const view = await gutterJson<AgentReview>(['comments']);
    expect(view.review).toMatchObject({ title: 'Local changes vs HEAD', repoRoot: repo, headRoot: repo, editable: true });
    expect(view.counts).toEqual({ open: 1, resolved: 0 });
    expect(view.threads[0]).toMatchObject({ path: 'main.go', side: 'new', state: 'anchored', startLine: 9, endLine: 11, inDiff: true });
    expect(view.threads[0]!.code!.filter((l) => l.commented).map((l) => l.line)).toEqual([9, 10, 11]);
    expect(view.threads[0]!.code![0]).toEqual({ line: 6, text: '\tfmt.Println("hello, world")', commented: false });
  });

  it('marks changed and outdated threads', async () => {
    await gutter(['add', 'main.go:9-11', '-m', 'Remove helper']);
    await gutter(['add', 'main.go:6', '-m', 'Greeting']);
    writeFileSync(join(repo, 'main.go'), MAIN_GO.replace('"hello"', '"hi there"').replace(/\nfunc helper[\s\S]*$/, '\n'));
    const { stdout } = await gutter(['comments']);
    expect(stdout).toContain('OUTDATED: the commented code no longer exists');
    expect(stdout).toContain('    - func helper() int {');
  });

  it('replies, resolves, reopens, edits and deletes', async () => {
    const thread = await gutterJson<ResolvedThread>(['add', 'main.go:6', '-m', 'Why?']);
    const short = thread.id.slice(2, 5);

    const replied = await gutterJson<ResolvedThread>(['reply', short, '-m', '-'], { stdin: 'Because\nreasons\n' });
    expect(replied.comments.map((c) => c.body)).toEqual(['Why?', 'Because\nreasons']);

    expect((await gutter(['resolve', thread.id, '-m', 'Done'])).stdout).toMatch(/^Resolved t_\w+ · resolved/);
    expect((await gutter(['comments'])).stdout).toContain('0 open, 1 resolved (1 resolved not shown');
    expect((await gutter(['comments', '--all'])).stdout).toContain('(resolved by tester)');

    expect((await gutterJson<ResolvedThread>(['reopen', thread.id])).status).toBe('open');
    const edited = await gutterJson<ResolvedThread>(['edit', replied.comments[1]!.id, '-m', 'Edited']);
    expect(edited.comments[1]!.body).toBe('Edited');

    expect(await gutterJson(['rm', replied.comments[1]!.id])).toEqual({ kind: 'comment', id: replied.comments[1]!.id });
    expect(await gutterJson(['rm', thread.id])).toEqual({ kind: 'thread', id: thread.id });
    expect((await gutter(['comments'])).stdout).toContain('No open comment threads.');
  });

  it('uses documented exit codes', async () => {
    expect((await gutter(['reply', 't_zzzzzz', '-m', 'x'])).code).toBe(2);
    expect((await gutter(['add', 'main.go:999', '-m', 'x'])).code).toBe(1);
    expect((await gutter(['add', 'nope.go:1', '-m', 'x'])).code).toBe(2);
    expect(await gutter(['add', '../outside.go:1', '-m', 'x'])).toMatchObject({ code: 1, stderr: "gutter: ../outside.go is outside the review's repository" });
    const missingBody = await gutter(['add', 'main.go:1']);
    expect(missingBody).toMatchObject({ code: 1, stderr: 'gutter: comment body is missing; pass -m <text> or -m - to read stdin' });
    expect((await gutter(['frobnicate', 'a', 'b'])).code).toBe(1);
    expect(await gutter(['pr'])).toMatchObject({ code: 1, stderr: 'gutter: usage: gutter pr <number|url>' });
  });

  it('reports a review that does not exist yet without creating it', async () => {
    const { stdout } = await gutter(['comments', 'main']);
    expect(stdout).toMatch(/^No review yet for main in /);
    expect(await gutterJson<ReviewSummary[]>(['reviews'])).toEqual([]);
  });

  it('points at the other reviews of the repository when the asked-for one does not exist', async () => {
    await gutter(['add', 'main.go:6', '-m', 'x']);
    const [local] = await gutterJson<ReviewSummary[]>(['reviews']);
    const { stdout } = await gutter(['comments', 'main']);
    expect(stdout).toContain('No review yet for main in ');
    expect(stdout).toContain(`${local!.id}  Local changes vs HEAD  (1 open)  ->  gutter comments --review ${local!.id.slice(0, 8)}`);
    const json = await gutterJson<{ otherReviews: { id: string }[] }>(['comments', 'main']);
    expect(json.otherReviews.map((r) => r.id)).toEqual([local!.id]);
  });

  it('hints that a mistyped command is not a revision', async () => {
    expect(await gutter(['comment'])).toMatchObject({
      code: 1,
      stderr: 'gutter: unknown revision: comment (and not a gutter command; see `gutter --help`)',
    });
  });

  it('selects a review by id prefix', async () => {
    const thread = await gutterJson<ResolvedThread>(['add', 'main.go:6', '-m', 'x']);
    const [review] = await gutterJson<ReviewSummary[]>(['reviews']);
    const view = await gutterJson<AgentReview>(['comments', '--review', review!.id.slice(0, 6)], { cwd: dir });
    expect(view.threads.map((t) => t.id)).toEqual([thread.id]);
  });
});

describe('add refusal outside the diff', () => {
  it('refuses a file that is not in local changes', async () => {
    expect(await gutter(['add', 'pkg/util.go:1', '-m', 'x'])).toMatchObject({
      code: 1,
      stderr: 'gutter: pkg/util.go is not in local changes; to comment on the file as-is, add `.` (files review): gutter add pkg/util.go:1 -m ... .',
    });
    expect((await gutter(['add', 'main.go:1', '-m', 'x'])).code).toBe(0);
  });

  it('does not register a review when the add is refused', async () => {
    expect((await gutter(['add', 'pkg/util.go:1', '-m', 'x'])).code).toBe(1);
    expect((await gutter(['add', 'missing.md:1', '-m', 'x', '.'])).code).toBe(2);
    expect(await gutterJson<ReviewSummary[]>(['reviews'])).toEqual([]);
  });

  it('names the diff of other reviews', async () => {
    gitSync(repo, 'commit', '-qam', 'second');
    const { code, stderr } = await gutter(['add', 'pkg/util.go:1', '-m', 'x', 'HEAD~1']);
    expect(code).toBe(1);
    expect(stderr).toMatch(/^gutter: pkg\/util.go is not in the diff of .+; to comment on the file as-is, add `.` \(files review\): gutter add pkg\/util.go:1 -m \.\.\. \.$/);
  });

  it('comments on the unchanged file in the files review with `.`', async () => {
    const { code, stderr } = await gutter(['add', 'pkg/util.go:1', '-m', 'x', '.']);
    expect(code, stderr).toBe(0);
    expect(stderr).toBe(`gutter: files review: ${repo}`);
  });
});

describe('files reviews', () => {
  let notes: string;

  beforeEach(() => {
    notes = join(dir, 'notes');
    mkdirSync(join(notes, 'sub'), { recursive: true });
    writeFiles(notes, { 'plan.md': '# Plan\n\nShip it.\n', 'sub/x.md': 'x\n' });
  });

  it('opens a file or folder with a location hash and prints the root', async () => {
    const file = await gutter(['notes/plan.md', '--no-open'], { cwd: dir });
    expect(file.code, file.stderr).toBe(0);
    expect(file.stdout.split('\n').at(-1)).toMatch(/\/r\/[0-9a-f]{16}#f=plan\.md$/);
    expect(file.stderr).toContain(`gutter: files review: ${notes}`);
    const folder = await gutter(['notes/sub', '--no-open'], { cwd: dir });
    expect(folder.stdout.split('\n').at(-1)).toMatch(/\/r\/[0-9a-f]{16}#d=sub$/);
  });

  it('opens the root without a hash', async () => {
    const { stdout } = await gutter(['.', '--no-open'], { cwd: notes });
    expect(stdout.split('\n').at(-1)).toMatch(/\/r\/[0-9a-f]{16}$/);
  });

  it('does not create a review when listing comments', async () => {
    const { code, stdout, stderr } = await gutter(['comments', '.'], { cwd: notes });
    expect(code).toBe(2);
    expect(stdout + stderr).toContain('No files review covers .; open one with `gutter .`');
    expect(await gutterJson<ReviewSummary[]>(['reviews'])).toEqual([]);
  });

  it('adds and lists comments filtered to a file or folder', async () => {
    const added = await gutter(['add', 'plan.md:1', '-m', 'hi', '.'], { cwd: notes });
    expect(added.code, added.stderr).toBe(0);
    expect(added.stderr).toBe(`gutter: files review: ${notes}`);

    const onPlan = await gutterJson<AgentReview>(['comments', 'plan.md'], { cwd: notes });
    expect(onPlan.filter).toBe('plan.md');
    expect(onPlan.threads).toHaveLength(1);
    expect(onPlan.review.base).toBeNull();
    expect(onPlan.threads[0]!.quote).toBeNull();
    expect((await gutterJson<AgentReview>(['comments', 'sub'], { cwd: notes })).threads).toHaveLength(0);

    const all = await gutterJson<AgentReview>(['comments', '.'], { cwd: notes });
    expect(all.filter).toBeNull();
    expect(all.threads).toHaveLength(1);

    const fromSub = await gutterJson<AgentReview>(['comments', '.'], { cwd: join(notes, 'sub') });
    expect(fromSub.review.id).toBe(onPlan.review.id);
    expect(fromSub.filter).toBe('sub');
  });

  it('shows a files review header without base or diff notes', async () => {
    await gutter(['add', 'plan.md:3', '-m', 'hi', '.'], { cwd: notes });
    const { stdout, stderr } = await gutter(['comments', '.'], { cwd: notes });
    expect(stderr).toBe(`gutter: files review: ${notes}`);
    expect(stdout).toContain(`${notes} -- files review`);
    expect(stdout).not.toContain('base:');
    expect(stdout).not.toContain('no longer part of the diff');
    expect(stdout).not.toContain('new side:');
    expect(stdout).toContain('  > 3 │ Ship it.');
  });

  it('adds to the nearest review of the commented file, not of the target word', async () => {
    const opened = await gutter(['sub', '--no-open'], { cwd: notes });
    expect(opened.stderr).toContain(`gutter: files review: ${join(notes, 'sub')}`);

    const added = await gutter(['add', 'sub/x.md:1', '-m', 'hi', '.'], { cwd: notes });
    expect(added.code, added.stderr).toBe(0);
    expect(added.stderr).toBe(`gutter: files review: ${join(notes, 'sub')}`);
    const reviews = await gutterJson<ReviewSummary[]>(['reviews']);
    expect(reviews.map((r) => [r.repoRoot, r.openThreads])).toEqual([[join(notes, 'sub'), 1]]);
  });

  it('adds to the review of the commented file even when the target word has no allowed root', async () => {
    await gutter(['.', '--no-open'], { cwd: notes });
    const added = await gutter(['add', 'notes/plan.md:1', '-m', 'hi', '/'], { cwd: dir });
    expect(added.code, added.stderr).toBe(0);
    expect(added.stderr).toBe(`gutter: files review: ${notes}`);
  });

  describe('a git repo inside a files review', () => {
    let proj: string;

    beforeEach(async () => {
      proj = join(notes, 'proj');
      mkdirSync(proj);
      initRepo(proj, { 'plan.md': 'step 1\nstep 2\n', 'other.md': 'x\n' });
      expect((await gutter(['add', 'proj/plan.md:1', '-m', 'hi', '.'], { cwd: notes })).stderr).toBe(`gutter: files review: ${notes}`);
    });

    it('points comments at the outer review that has its threads', async () => {
      expect(await gutter(['comments', 'plan.md'], { cwd: proj })).toMatchObject({
        code: 2,
        stderr: [
          `gutter: files review: ${proj}`,
          `gutter: No files review covers plan.md in ${proj}; ${notes} (files review) also covers it, with 1 open thread under proj/plan.md: gutter comments --root ${notes} plan.md`,
        ].join('\n'),
      });
      expect((await gutter(['comments', 'other.md'], { cwd: proj })).stderr).toContain('with 0 open threads under proj/other.md');
    });

    it('warns when add creates a review inside the outer one', async () => {
      const added = await gutter(['add', 'plan.md:2', '-m', 'x', '.'], { cwd: proj });
      expect(added.code, added.stderr).toBe(0);
      expect(added.stderr).toBe(
        [
          `gutter: files review: ${proj}`,
          `gutter: warning: this comment starts a new files review at ${proj}, but ${notes} (files review) also covers it, with 1 open thread under proj; to comment there instead, pass --root ${notes}`,
        ].join('\n'),
      );
      expect((await gutter(['add', 'plan.md:2', '-m', 'x', '.'], { cwd: proj })).stderr).toBe(`gutter: files review: ${proj}`);
    });
  });

  it('refuses the old side', async () => {
    expect((await gutter(['add', 'plan.md:1', '-m', 'x', '--side', 'old', '.'], { cwd: notes })).code).toBe(1);
  });

  it('does not match a sibling folder sharing the filter as a prefix', async () => {
    writeFiles(notes, { 'subway/x.md': 'y\n' });
    await gutter(['add', 'subway/x.md:1', '-m', 'x', '.'], { cwd: notes });
    expect((await gutterJson<AgentReview>(['comments', 'sub'], { cwd: notes })).threads).toHaveLength(0);
    expect((await gutterJson<AgentReview>(['comments', 'subway'], { cwd: notes })).threads).toHaveLength(1);
  });

  it('refuses --root together with --review', async () => {
    await gutter(['add', 'plan.md:1', '-m', 'x', '.'], { cwd: notes });
    const [review] = await gutterJson<ReviewSummary[]>(['reviews']);
    expect(await gutter(['comments', '--review', review!.id, '--root', '.'], { cwd: notes })).toMatchObject({
      code: 1,
      stderr: 'gutter: --root and --review cannot be used together; --review already names the review',
    });
    expect((await gutter(['add', 'plan.md:1', '-m', 'x', '--review', review!.id, '--root', '.'], { cwd: notes })).code).toBe(1);
  });

  it('takes --root', async () => {
    const { code, stderr } = await gutter(['add', 'x.md:1', '-m', 'x', '--root', '..', '.'], { cwd: join(notes, 'sub') });
    expect(code, stderr).toBe(0);
    expect(stderr).toBe(`gutter: files review: ${notes}`);
    const view = await gutterJson<AgentReview>(['comments', '--root', 'notes', 'notes/sub'], { cwd: dir });
    expect(view.threads.map((t) => t.path)).toEqual(['sub/x.md']);
    expect((await gutter(['--root', 'notes', 'notes/sub/x.md', '--no-open'], { cwd: dir })).stdout).toMatch(/#f=sub\/x\.md$/);
  });

  it('encodes unicode paths in the hash like the web UI', async () => {
    writeFiles(notes, { '日本語 plan.md': 'x\n' });
    const { stdout } = await gutter(['notes/日本語 plan.md', '--no-open'], { cwd: dir });
    expect(stdout.split('\n').at(-1)).toMatch(/#f=%E6%97%A5%E6%9C%AC%E8%AA%9E%20plan\.md$/);
    expect(filesLocationHash('a b/@x/日.md', false)).toBe('#f=a%20b/@x/%E6%97%A5.md');
    expect(filesLocationHash('a b', true)).toBe('#d=a%20b');
  });

  it('handles paths with spaces', async () => {
    const spaced = join(dir, 'my notes');
    mkdirSync(spaced);
    writeFiles(spaced, { 'plan v2.md': 'one\ntwo\n' });
    const { stdout } = await gutter(['my notes/plan v2.md', '--no-open'], { cwd: dir });
    expect(stdout.split('\n').at(-1)).toMatch(/#f=plan%20v2\.md$/);
    const added = await gutter(['add', 'plan v2.md:1', '-m', 'x', '.'], { cwd: spaced });
    expect(added.code, added.stderr).toBe(0);
    expect(added.stdout).toContain('plan v2.md:1');
  });

  it('quotes the text of char-precise threads', async () => {
    await gutter(['add', 'plan.md:1', '-m', 'x', '.'], { cwd: notes });
    const core = createCoreServices({ home: join(dir, 'home') });
    const [review] = await core.reviews.list();
    const ctx = await core.reviews.context(review!.id);
    const content = (await ctx.getContent('plan.md', 'new'))!;
    await core.comments.createThread(ctx, { path: 'plan.md', side: 'new', start: 8, end: 12, contentHash: sha256Hex(content), body: 'why?', author: 't' });

    const { stdout } = await gutter(['comments', 'plan.md'], { cwd: notes });
    expect(stdout).toContain('on: "Ship"');
    const view = await gutterJson<AgentReview>(['comments', 'plan.md'], { cwd: notes });
    expect(view.threads.map((t) => t.quote)).toEqual([null, 'Ship']);
  });
});

describe('other commands', () => {
  it('lists reviews', async () => {
    await gutter(['add', 'main.go:6', '-m', 'x']);
    const { stdout } = await gutter(['reviews']);
    expect(stdout).toMatch(/^[0-9a-f]{16} {2}Local changes vs HEAD {2}\[repo: \(local changes\)\] {2}1 open, 0 resolved/);
  });

  it('prints the agent guide', async () => {
    const { code, stdout } = await gutter(['guide']);
    expect(code).toBe(0);
    expect(stdout).toContain('gutter comments');
  });

  it('moves a review to the trash by id prefix', async () => {
    await gutter(['add', 'main.go:6', '-m', 'x']);
    const [review] = await gutterJson<ReviewSummary[]>(['reviews']);
    const { code, stdout } = await gutter(['reviews', 'rm', review!.id.slice(0, 6)]);
    expect(code).toBe(0);
    expect(stdout).toMatch(new RegExp(`^Deleted review ${review!.id} \\(Local changes vs HEAD\\)\\. Restore it with \`gutter reviews restore ${review!.id}\` before \\d{4}-\\d{2}-\\d{2}\\.$`));
    expect(await gutterJson<ReviewSummary[]>(['reviews'])).toEqual([]);
    expect((await gutter(['reviews', 'rm', review!.id])).code).toBe(2);
  });

  it('lists the trash and restores from it by id prefix', async () => {
    expect((await gutter(['reviews', 'trash'])).stdout).toBe('The trash is empty.');
    await gutter(['add', 'main.go:6', '-m', 'x']);
    const [review] = await gutterJson<ReviewSummary[]>(['reviews']);
    await gutter(['reviews', 'rm', review!.id]);

    expect((await gutter(['reviews', 'trash'])).stdout).toMatch(new RegExp(`^${review!.id} {2}Local changes vs HEAD {2}.*1 open, 0 resolved {2}· deleted just now, purged on \\d{4}-\\d{2}-\\d{2}$`));
    expect(await gutter(['reviews', 'restore', review!.id.slice(0, 6)])).toMatchObject({ code: 0, stdout: `Restored review ${review!.id} (Local changes vs HEAD)` });
    expect((await gutterJson<ReviewSummary[]>(['reviews'])).map((r) => r.id)).toEqual([review!.id]);
    expect((await gutter(['reviews', 'trash'])).stdout).toBe('The trash is empty.');
  });

  it('refuses to restore a review whose target was opened again', async () => {
    await gutter(['add', 'main.go:6', '-m', 'x']);
    const [review] = await gutterJson<ReviewSummary[]>(['reviews']);
    await gutter(['reviews', 'rm', review!.id]);
    await gutter(['add', 'main.go:6', '-m', 'again']);
    expect((await gutter(['reviews', 'restore', review!.id])).code).toBe(3);
  });

  it('purges a review in the trash for good', async () => {
    await gutter(['add', 'main.go:6', '-m', 'x']);
    const [review] = await gutterJson<ReviewSummary[]>(['reviews']);
    await gutter(['reviews', 'rm', review!.id]);
    expect(await gutter(['reviews', 'purge', review!.id.slice(0, 6)])).toMatchObject({ code: 0, stdout: `Permanently deleted review ${review!.id} (Local changes vs HEAD)` });
    expect((await gutter(['reviews', 'trash'])).stdout).toBe('The trash is empty.');
    expect((await gutter(['reviews', 'restore', review!.id])).code).toBe(2);
  });

  it('lists and prunes worktrees', async () => {
    expect((await gutter(['worktrees'])).stdout).toBe('No managed worktrees.');
    expect((await gutter(['worktrees', '--prune'])).stdout).toBe('Nothing to prune.');
  });

  it('prints help and version with exit 0', async () => {
    expect((await gutter(['--help'])).code).toBe(0);
    expect((await gutter(['--version'])).stdout).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
