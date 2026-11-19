import { existsSync, mkdirSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCommentService } from './comments.js';
import { GutterError } from './contracts.js';
import { sha256Hex } from './hash.js';
import { assertAllowedFilesRoot, createReviewService, type LocalReviewService } from './review.js';
import { createStore } from './store.js';
import { initRepo, isolateGitConfig, tempDir, writeFiles } from './test-repo.js';
import { worktreePath } from './worktrees.js';

beforeAll(() => isolateGitConfig());

const PLAN = '# Plan\n\nStep one.\nStep two.\n';

let dir: string;
let root: string;
let gutterHome: string;
let userHome: string;
let service: LocalReviewService;
let comments: ReturnType<typeof createCommentService>;

beforeEach(() => {
  dir = tempDir();
  root = join(dir, 'notes root');
  gutterHome = join(dir, 'gutter-home');
  userHome = join(dir, 'user-home');
  writeFiles(root, { 'notes/plan.md': PLAN, 'a.txt': 'hello\n' });
  const store = createStore({ home: gutterHome });
  comments = createCommentService(store);
  service = createReviewService({ store, comments, userHome });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function rejection(promise: Promise<unknown>): Promise<GutterError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(GutterError);
    return err as GutterError;
  }
  throw new Error('expected a rejection');
}

async function createPlanThread(id: string) {
  return comments.createThread(await service.context(id), {
    path: 'notes/plan.md',
    side: 'new',
    startLine: 3,
    endLine: 3,
    contentHash: sha256Hex(PLAN),
    body: 'why?',
    author: 'ann',
  });
}

for (const { name, git, setup } of [
  { name: 'plain folder', git: false, setup: () => {} },
  { name: 'git repo', git: true, setup: () => initRepo(root) },
]) {
  describe(`files review: ${name}`, () => {
    beforeEach(() => setup());

    it('registers and shapes the view', async () => {
      const id = await service.register(root, { kind: 'files' });
      const view = await service.view(id);
      expect(view).toMatchObject({
        title: 'Files',
        target: { kind: 'files' },
        repoRoot: root,
        headRoot: root,
        editable: true,
        files: [],
        base: null,
        head: { label: git ? 'working tree' : 'folder', oid: null, shortOid: null },
        features: { diff: false, viewed: false, git },
      });

      const ctx = await service.context(id);
      expect(ctx.baseOid).toBeNull();
      expect(ctx.git).toBe(git);
      expect(await ctx.getContent('notes/plan.md', 'old')).toBeNull();
      expect(await ctx.getContent('notes/plan.md', 'new')).toBe(PLAN);
      expect(ctx.inDiff('notes/plan.md', 'new')).toBe(true);
    });

    it('shows threads on any file as in the review', async () => {
      const id = await service.register(root, { kind: 'files' });
      const thread = await createPlanThread(id);
      const view = await service.view(id);
      expect(view.threads.map((t) => t.id)).toEqual([thread.id]);
      expect(view.threads[0]!.resolution).toMatchObject({ state: 'anchored', inDiff: true, text: 'Step one.\n' });
    });

    it('saves files and opens them as in the review', async () => {
      const id = await service.register(root, { kind: 'files' });
      expect(await service.saveFile(id, 'a.txt', 'bye\n', sha256Hex('hello\n'))).toEqual({ hash: sha256Hex('bye\n') });
      const opened = await service.openFile(id, join(root, 'a.txt'), () => false);
      expect(opened).toMatchObject({ relPath: 'a.txt', inReview: true, editable: true, content: 'bye\n' });
    });

    it('has no diff', async () => {
      const id = await service.register(root, { kind: 'files' });
      const err = await rejection(service.fileDiff(id, 'a.txt'));
      expect(err.code).toBe('INVALID');
      expect(err.message).toBe('files reviews have no diff; use /api/fs');
    });

    it('orphans threads of a file deleted on disk', async () => {
      const id = await service.register(root, { kind: 'files' });
      const thread = await createPlanThread(id);
      unlinkSync(join(root, 'notes/plan.md'));
      const view = await service.view(id);
      expect(view.threads.find((t) => t.id === thread.id)?.resolution.state).toBe('orphaned');
    });

    it('orphans threads of a file renamed on disk', async () => {
      const id = await service.register(root, { kind: 'files' });
      const thread = await createPlanThread(id);
      renameSync(join(root, 'notes/plan.md'), join(root, 'notes/plan v2.md'));
      const view = await service.view(id);
      expect(view.threads.find((t) => t.id === thread.id)?.resolution.state).toBe('orphaned');
    });

    it('deletes only the record', async () => {
      const id = await service.register(root, { kind: 'files' });
      const unmanaged = worktreePath(gutterHome, root, id);
      mkdirSync(unmanaged, { recursive: true });
      await service.deleteReview(id);
      expect(existsSync(unmanaged)).toBe(true);
      expect(await service.list()).toEqual([]);
      expect(await service.context(id).catch((err: GutterError) => err.code)).toBe('NOT_FOUND');
    });
  });
}

describe('files review registration', () => {
  it('accepts a subfolder of a git repo', async () => {
    initRepo(root);
    const id = await service.register(join(root, 'notes'), { kind: 'files' });
    expect((await service.view(id)).features.git).toBe(true);
  });

  it('realpaths the root', async () => {
    const id = await service.register(join(root, 'notes', '..'), { kind: 'files' });
    expect((await service.view(id)).repoRoot).toBe(root);
  });

  it('refuses a relative, missing or non-directory root', async () => {
    expect((await rejection(service.register('notes', { kind: 'files' }))).code).toBe('INVALID');
    expect(await rejection(service.register(join(root, 'missing'), { kind: 'files' }))).toMatchObject({
      code: 'INVALID',
      message: `does not exist: ${join(root, 'missing')}`,
    });
    expect(await rejection(service.register(join(root, 'a.txt'), { kind: 'files' }))).toMatchObject({
      code: 'INVALID',
      message: `not a directory: ${join(root, 'a.txt')}`,
    });
  });

  it('refuses the home directory as a root', async () => {
    writeFiles(userHome, { 'x.md': 'x\n' });
    const err = await rejection(service.register(userHome, { kind: 'files' }));
    expect(err.code).toBe('INVALID');
    expect(err.message).toContain('your home directory');
  });
});

describe('assertAllowedFilesRoot', () => {
  it('refuses / and $HOME', () => {
    const home = '/Users/me';
    expect(() => assertAllowedFilesRoot('/', home)).toThrow(
      new GutterError('INVALID', 'refusing to open / (the filesystem root) as a files review root; move the file into a folder, or pass --root <subfolder>'),
    );
    expect(() => assertAllowedFilesRoot(home, home)).toThrow(
      new GutterError('INVALID', 'refusing to open /Users/me (your home directory) as a files review root; move the file into a folder, or pass --root <subfolder>'),
    );
    expect(() => assertAllowedFilesRoot('/Users/me/notes', home)).not.toThrow();
  });
});
