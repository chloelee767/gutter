# GitHub permalink Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Right-click (and palette) "Open GitHub permalink" / "Copy GitHub permalink" for the selected lines, never giving a silently wrong link.

**Architecture:** `ReviewService.permalink()` (new `src/core/permalink.ts`) inspects git state and returns `{ url, exact, reason? }`; one GET endpoint exposes it; the web adds two Monaco actions on the comment controller's editors (so path/side come from the existing attach options) and toasts gain an action button for the "use HEAD link anyway" offer.

**Tech Stack:** TypeScript, Node `node:http`, git subprocesses, Svelte 5 + Monaco, vitest.

**Spec:** `docs/superpowers/specs/2026-11-20-github-permalink-design.md`

## Global Constraints

- Package manager: `corepack pnpm ...` (not bare `pnpm`). Single test file: `corepack pnpm vitest run <file>`. Checks: `corepack pnpm check`.
- Tests use real git repos in temp dirs, no mocking git; no network (fake `github.com` remote URL + hand-made remote-tracking ref).
- Errors: `throw new GutterError(code, message)` (`src/core/contracts.ts`).
- Never use the em dash character in code or docs; use `--`.
- Comments only for non-obvious "why".
- Link shape: `https://github.com/<owner>/<repo>/blob/<sha>/<path>#L<a>` or `#L<a>-L<b>`. Path relative to the git toplevel, each segment URL-encoded.
- Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Review Focus

- File path with spaces / `#` / unicode: link must be URL-encoded (tested in Task 1).
- Files review rooted in a git subfolder: link path must include the subfolder prefix (Task 1).
- Single-line selection: `#L5`, not `#L5-L5` (Task 1).
- Unsaved editor edits on the new side: refuse, since server cannot see the buffer (Task 3, manual check).
- `startLine > endLine` or `< 1` from a hand-crafted request: `INVALID` (Task 1).

---

### Task 1: Core permalink logic

**Files:**
- Modify: `src/shared/types.ts` (add `Permalink`)
- Modify: `src/core/git.ts` (two helpers)
- Create: `src/core/permalink.ts`
- Modify: `src/core/contracts.ts` (`ReviewService.permalink`)
- Modify: `src/core/review.ts` (implement, delegating to `permalink.ts`)
- Test: `src/core/permalink.test.ts`

**Interfaces:**
- Produces:
  - `interface Permalink { url: string | null; exact: boolean; reason?: string }` in `src/shared/types.ts`.
  - `git.ts`: `isOnRemote(repo: string, oid: string, remote: string): Promise<boolean>` (true if any ref under `refs/remotes/<remote>/` contains `oid`; uses `git for-each-ref --contains`); `existsAtCommit(repo: string, oid: string, path: string): Promise<boolean>` (`cat-file -e <oid>:<path>`); `modifiedVsHead(repo: string, path: string): Promise<boolean>` (`git diff --quiet HEAD -- <path>` exit 1).
  - `permalink.ts`: `githubPermalink(input: PermalinkInput, req: PermalinkRequest): Promise<Permalink>` where `PermalinkInput = { target: Target; repoRoot: string; headRoot: string; git: boolean; baseOid: string | null; headOid: string | null }` and `PermalinkRequest = { path: string; side: Side; startLine: number; endLine: number }`.
  - `ReviewService.permalink(reviewId: string, req: PermalinkRequest): Promise<Permalink>` (export `PermalinkRequest` from `src/shared/types.ts` too, so web and server share it).

Test setup (follow `src/core/files.test.ts`: `isolateGitConfig`, `tempDir`, `initRepo`, `createStore`, `createCommentService`, `createReviewService({ store, comments, userHome })`). A helper-free `beforeEach` makes a repo with `docs/my file #1.md` (3 lines) committed, runs `git remote add origin git@github.com:acme/widget.git`, and `git update-ref refs/remotes/origin/main HEAD` to mark `HEAD` as pushed. Each test registers a review (`service.register(repo, target)`) and calls `service.permalink(id, req)`.

- [ ] **Step 1: Write failing tests** in `src/core/permalink.test.ts`, one `it` each, asserting the exact `Permalink` objects (`<sha>` = `gitSync(repo,'rev-parse','HEAD')`):
  - `exact link for a clean pushed file`: local review, new side lines 2-3 -> `{ url: 'https://github.com/acme/widget/blob/<sha>/docs/my%20file%20%231.md#L2-L3', exact: true }`.
  - `single line has no range`: lines 2-2 -> url ends `#L2`.
  - `modified file offers a HEAD link`: edit the file on disk -> `{ url: <same HEAD url>, exact: false, reason: 'docs/my file #1.md has local changes; line numbers may not match GitHub' }`.
  - `untracked file has no link`: new untracked file -> `url: null, exact: false`, reason `<path> is not in HEAD, so it is not on GitHub`.
  - `unpushed HEAD has no link`: commit again without updating the remote ref -> `url: null, exact: false`, reason `commit <short> is not on origin (not pushed, or fetch needed)` where `<short>` = first 7 chars of the new HEAD.
  - `old side uses the base oid`: commit a change, review `{ kind: 'local', base: 'HEAD~1', mergeBase: false }` with the older commit marked pushed, side `'old'` -> url contains the base sha, `exact: true`.
  - `files review in a git subfolder keeps the prefix`: commit `sub/dir/a.txt`, register `{ kind: 'files' }` with root `<repo>/sub`, request path `dir/a.txt` line 1 -> url ends `/blob/<sha>/sub/dir/a.txt#L1`, `exact: true`.
  - `plain folder is unavailable`: files review on a non-git temp dir -> rejects `GutterError` code `UNAVAILABLE`.
  - `no GitHub remote is unavailable`: `git remote set-url origin /tmp/x` -> rejects `UNAVAILABLE`.
  - `invalid line range is rejected`: `startLine: 3, endLine: 2` and `startLine: 0` -> reject `INVALID`.
  - `pr target uses the head oid without a pushed check`: copy the fake-`gh` PR setup from `src/core/review.test.ts` around line 460, request new side -> `exact: true` with the PR head sha.

- [ ] **Step 2: Run** `corepack pnpm vitest run src/core/permalink.test.ts`. Expected: FAIL (`service.permalink is not a function`).

- [ ] **Step 3: Implement the three `git.ts` helpers and `githubPermalink`** per the Interfaces block. Algorithm for `githubPermalink`, in order:
  1. Validate lines (`Number.isInteger`, `1 <= startLine <= endLine`) and `validateRelPath(path)` -> `INVALID`.
  2. `!input.git` -> `UNAVAILABLE` "not a git repository, so there is no GitHub link".
  3. Remote: `pickRemote(await githubRemoteUrls(await remoteUrls(repoRoot)), target.kind === 'pr' ? { owner, repo } : undefined)`; null -> `UNAVAILABLE` "no GitHub remote found".
  4. Commit: side `old` -> `baseOid` (null -> `INVALID` "this review has no old side"); side `new` -> `headOid ?? resolveCommit(repoRoot, 'HEAD')`.
  5. File path = posix of `relative(await toplevel(headRoot), headRoot)` joined with `path`, each segment `encodeURIComponent`-ed for the URL (use the unencoded form for git calls).
  6. Pushed: `target.kind === 'pr' || await isOnRemote(repoRoot, oid, remote.name)`; not pushed -> `{ url: null, exact: false, reason: 'commit <7 chars> is not on <remote> (not pushed, or fetch needed)' }`.
  7. `!existsAtCommit(...)` -> `{ url: null, exact: false, reason: '<path> is not in HEAD, so it is not on GitHub' }` (for non-local targets say `<short oid>` instead of `HEAD`).
  8. Working-tree check only when side is `new` and `headOid === null`: `modifiedVsHead(headRoot, path)` -> `{ url, exact: false, reason: '<path> has local changes; line numbers may not match GitHub' }`.
  9. Else `{ url, exact: true }`.

  Implement `ReviewService.permalink` in `review.ts` as `async permalink(reviewId, req)`: `const r = await this.resolve(reviewId, false); return githubPermalink({ target: r.record.target, repoRoot: r.repoRoot, headRoot: r.headRoot, git: r.git, baseOid: r.baseOid, headOid: r.headOid }, req)`. Add the method to the `ReviewService` interface in `contracts.ts` with a one-line doc comment.

- [ ] **Step 4: Run** `corepack pnpm vitest run src/core/permalink.test.ts` and `corepack pnpm check`. Expected: PASS, no type errors.

- [ ] **Step 5: Commit** `feat(core): build GitHub permalinks with exactness checks`.

---

### Task 2: HTTP endpoint and web API wrapper

**Files:**
- Modify: `src/server/api.ts` (new route near `/files/all`)
- Modify: `web/src/lib/api.ts`
- Test: `src/server/server.test.ts`

**Interfaces:**
- Consumes: `ReviewService.permalink`, `Permalink`, `PermalinkRequest` (Task 1).
- Produces: `GET /api/reviews/:id/permalink?path=&side=&startLine=&endLine=` -> `Permalink`; `api.permalink(id: string, req: PermalinkRequest): Promise<Permalink>` in `web/src/lib/api.ts`.

- [ ] **Step 1: Write failing test** in `server.test.ts` (reuses the existing `repo`/`reviewId`/`json` fixtures): `it('permalink: modified file gives a non-exact HEAD link or unavailable without a remote')`:
  - Without a remote: `api('/api/reviews/<id>/permalink?path=notes.txt&side=new&startLine=1&endLine=2')` -> status 400 or 404 mapped from `UNAVAILABLE`? Check how `UNAVAILABLE` maps in `src/server/http.ts` and assert that status.
  - After `git remote add origin git@github.com:acme/widget.git` plus `git update-ref refs/remotes/origin/main HEAD` in `repo`: `json<Permalink>(...)` for the clean `notes.txt` equals `{ url: 'https://github.com/acme/widget/blob/<sha>/notes.txt#L1-L2', exact: true }`; for the edited `main.go` returns `exact: false` with `url` set.
  - Missing/invalid `side` -> 400 (`INVALID`).

- [ ] **Step 2: Run** `corepack pnpm vitest run src/server/server.test.ts -t permalink`. Expected: FAIL (404 route).

- [ ] **Step 3: Add the route** using the existing `query(url, name)` helper; parse `side` (`'old'|'new'`, else `INVALID`) and line numbers with `Number(...)` (non-integer is caught by core validation). Add the `api.permalink` wrapper building the query string with `enc`.

- [ ] **Step 4: Run** `corepack pnpm vitest run src/server/server.test.ts` and `corepack pnpm check`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(server): GET /api/reviews/:id/permalink`.

---

### Task 3: Web actions, toast button, palette

**Files:**
- Modify: `web/src/lib/toasts.svelte.ts` (`Toast.action?: { label: string; run(): void }`, `pushToast` takes an optional 4th arg `action`; an action toast is not coalesced)
- Modify: `web/src/components/Toasts.svelte` (render the button; clicking runs it then dismisses)
- Modify: `web/src/lib/state.svelte.ts` (`notify` passes `action` through)
- Create: `web/src/lib/permalink.ts`
- Modify: `web/src/lib/comments/controller.svelte.ts` (register two actions next to `addCommentAction`)
- Modify: `web/src/lib/commands.ts` (two palette entries)

**Interfaces:**
- Consumes: `api.permalink` (Task 2), `copyText(text, what)` from `web/src/lib/actions.ts`, `notify` from `state.svelte.ts`, `app.review` for the review id.
- Produces: `permalinkAt(req: PermalinkRequest, mode: 'open' | 'copy'): Promise<void>` in `web/src/lib/permalink.ts`.

- [ ] **Step 1: Implement `permalinkAt`**: call `api.permalink(app.review.id, req)`.
  - `exact`: act (`open` -> `window.open(url, '_blank', 'noopener')`; `copy` -> `copyText(url, 'Copied permalink')`).
  - Not exact with `url === null`: `notify('No permalink: <reason>', 'error')`.
  - Not exact with a `url`: `notify('No exact permalink: <reason>', 'error', { label: 'Use HEAD link anyway (lines may differ)', run: act })`.
  - API errors (`ApiRequestError`): `notify(err.message, 'error')`.

- [ ] **Step 2: Toast action button** as specified in Files. The button reuses existing button classes in `Toasts.svelte`; it sits after the message.

- [ ] **Step 3: Register actions in the controller**: `permalinkActions(): monaco.IDisposable[]` mirroring `addCommentAction` (same `addAction` feature check; skip silently if missing). Ids `gutter.permalink.open` ("Open GitHub permalink") and `gutter.permalink.copy` ("Copy GitHub permalink"), `contextMenuGroupId: '1_modification'`, `contextMenuOrder: 1` and `2`, no keybindings. `run` takes `selectionToLines(editor.getSelection())`, and when `opts.side === 'new' && opts.isDirty()` shows `notify('Save the file first: unsaved edits change the line numbers', 'error')` and returns; otherwise `void permalinkAt({ path: opts.path, side: opts.side, ...range }, mode)`. Push both disposables into the constructor's `disposables` list.

- [ ] **Step 4: Palette**: in `commands.ts` add `{ id: 'permalink-open', label: 'Open GitHub permalink for selection' }` and `{ id: 'permalink-copy', label: 'Copy GitHub permalink for selection' }`; `run` calls `editors.activeEditor()?.getAction('gutter.permalink.open')?.run()` (and `.copy`), so path/side come from the controller. Not in `DIFF_ONLY` (files reviews support it).

- [ ] **Step 5: Verify** `corepack pnpm check` passes. Then drive the real app (use the `run` skill, building with `corepack pnpm build` and `gutter` on a temp git repo with a fake `github.com` origin + remote-tracking ref; pick a free port per CLAUDE.md global rules): right-click a clean file selection -> Copy shows a toast and the clipboard has the expected URL; edit the file on disk -> toast with "Use HEAD link anyway" button works; type in the editor without saving -> "Save the file first" toast; palette entries work. Report what was and was not checked.

- [ ] **Step 6: Commit** `feat(web): open/copy GitHub permalink from the editor`.

---

### Task 4: Docs and PR

**Files:**
- Modify: `docs/DESIGN.md` (HTTP API table row for `GET /api/reviews/:id/permalink`; a "Permalinks" bullet in Web UI with the exactness rules from the spec, the unsaved-edits refusal, and the "pushed-ness is as of the last fetch" limitation)

- [ ] **Step 1: Edit `docs/DESIGN.md`** as above (no em dashes).
- [ ] **Step 2: Run** `corepack pnpm test` and `corepack pnpm check` (delegate the full test run to a test-runner subagent). Expected: all pass; report any pre-existing skips.
- [ ] **Step 3: Commit** `docs: describe GitHub permalinks`, push `feat/github-permalink`, open the PR against `main` (`gh pr create --base main`), description per the `pr-description`-style summary: what, the exactness rules, how it was verified, limitations. End with the Claude Code attribution line.
