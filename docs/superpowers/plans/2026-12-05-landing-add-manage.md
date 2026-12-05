# Landing page: add and manage reviews -- Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the landing page, add a review by pasting a GitHub PR URL or an absolute path, delete reviews (one or many, with Undo), and manage the trash (restore, delete forever, empty).

**Architecture:** Two new methods on the review service (`inspectInput`, `openInput`) wrap the CLI's existing `parseTarget` / `findFilesRoot` / `register` / clone logic so web and CLI cannot drift; five HTTP endpoints expose them plus the trash. The web adds an add box, selection + bulk actions (one API call per review) and a trash section; pure logic lives in small tested modules under `web/src/lib/`.

**Tech Stack:** TypeScript, Node >= 22 `node:http` (no framework), Svelte 5 runes, vitest (real git repos in temp dirs), pnpm via `corepack pnpm`.

**Spec:** `docs/superpowers/specs/2026-12-05-landing-add-manage-design.md` (approved 2026-12-05). Read it first; it is the source for every behavior below. Also read `CLAUDE.md` and `docs/DESIGN.md` §3, §4 (trash), §6.1, §7 *Landing*.

## Global Constraints

- Never use the em dash character in code, docs or commit messages; use `--`.
- Use `corepack pnpm ...` (plain `pnpm` may be a broken shim). Single test file: `corepack pnpm vitest run <path>`. Whole checks: `corepack pnpm test`, `corepack pnpm check`.
- Errors are `GutterError(code, message)` from `src/core/contracts.ts`; codes INVALID 400, NOT_FOUND 404, CONFLICT / AMBIGUOUS 409, UNAVAILABLE.
- Tests use real git repos in temp dirs (`src/core/test-repo.ts`); no mocking git. No real `gh` or network: PR tests use the `gh` stub in `review.test.ts` `describe('pull requests')`.
- Only full PR URLs are accepted (no repo URLs, no bare `#123`); relative paths are refused; a leading `~` is expanded with the server user's home (`userHome` of the service).
- `/api/inspect` is network-free. No `gh` preflight; no cancel for a running clone.
- Deleting a live review always goes through the trash (never `permanent`); only trashed reviews can be purged, and purge / empty trash ask for confirmation.
- New endpoints take filesystem paths and URLs that trigger a clone: before writing task 3, load the Carousell secure-coding guidance (skill `security:claude-enforce-security`, or Builder OS `security/claude-enforce-security`). Keep the existing guards (Host check, `X-Gutter: 1` on non-GET, cross-site refusal) by using the existing route table.
- Input caps: `input` <= 4096 chars, `choice.spec` <= 256 chars. `choice.spec` goes through `validateRevSpec` (no leading `-`).
- Commit messages: `feat:` / `fix:` / `docs:` style as in `git log`, ending with the line `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Svelte 5 runes; styling from `web/src/app.css` tokens (see `Landing.svelte`); toasts via `web/src/lib/toasts.svelte.ts`.

## Review Focus

Inputs the spec implies but its tasks do not obviously cover, most likely to bite first. Each has a test in the owning task.

1. Pasted input with surrounding whitespace or a newline, a trailing slash, `..` segments, or a symlinked path gives the same review id as the canonical path (task 1, task 2).
2. Adding the same input twice (double Enter, or it already exists), including two concurrent adds, yields one review and one id, no duplicate (task 2).
3. A Branch / range spec that is empty or starts with `-` is INVALID and never reaches git as an option; a branch named like an existing file is not AMBIGUOUS (task 2, task 3).
4. A bulk action where one review was already deleted or restored elsewhere: the others proceed, the failure is reported, failed rows stay selected (task 4, task 6, task 7).
5. A filter is active, then select-all / delete: only visible rows are affected (task 4, task 6).

## File Structure

| File | Responsibility |
|---|---|
| `src/shared/types.ts` | + `InputInspection`, `OpenChoice`, `OpenResult` |
| `src/core/contracts.ts` | + `inspectInput`, `openInput` on `ReviewService` |
| `src/core/review.ts` | `resolveInput` (shared), `inspectInput`, `openInput`, `ensureClone` (extracted from `parsePrTarget`), `findKnownCheckout` |
| `src/core/targets.ts` | + `parseOpenChoice(value: unknown): OpenChoice \| undefined` |
| `src/core/open-input.test.ts` (new) | inspect + non-PR open tests |
| `src/core/review.test.ts` | PR open tests inside `describe('pull requests')` |
| `src/server/api.ts`, `src/server/server.test.ts` | five endpoints + tests |
| `web/src/lib/{selection,bulk,addinput}.ts` (+ `.test.ts`) | pure web logic |
| `web/src/lib/api.ts`, `web/src/components/Icon.svelte` | wrappers, `trash` icon |
| `web/src/components/{AddReview,TrashSection}.svelte` (new), `Landing.svelte` | UI |
| `docs/DESIGN.md`, `README.md` | docs |

---

### Task 1: Shared types and `inspectInput`

**Files:**
- Modify: `src/shared/types.ts`, `src/core/contracts.ts` (`ReviewService`), `src/core/review.ts`
- Create: `src/core/open-input.test.ts`

**Interfaces:**
- Produces (types.ts):
  ```ts
  export type InputInspection =
    | { kind: 'pr'; owner: string; repo: string; number: number }
    | { kind: 'path'; absPath: string; isDir: boolean; git: { repoRoot: string } | null; filesRoot: { root: string; path: string } };
  export type OpenChoice = { mode: 'files' } | { mode: 'local' } | { mode: 'branch'; spec: string };
  export interface OpenResult { id: string; path: string | null; restored: boolean }
  ```
- Produces (service): `inspectInput(input: string): Promise<InputInspection>`; private `resolveInput(input: string): Promise<InputInspection>` is the same function (task 2 reuses it).

- [ ] **Step 1: Write failing tests** in `src/core/open-input.test.ts`. Set up like `roots.test.ts` (temp dir, real repo via `initRepo`, `createReviewService({ store, comments, userHome: join(dir, 'user-home') })`; paths via `realpathSync`). `describe('inspectInput')`:
  - PR URL with whitespace and newline: `inspectInput('  https://github.com/acme/widget/pull/7/files?x=1\n')` toEqual `{ kind: 'pr', owner: 'acme', repo: 'widget', number: 7 }`.
  - repo root: toEqual `{ kind: 'path', absPath: repo, isDir: true, git: { repoRoot: repo }, filesRoot: { root: repo, path: '' } }`.
  - file in repo `src/a.txt`: `isDir` false, `filesRoot` `{ root: repo, path: 'src/a.txt' }`.
  - plain folder outside git: `git` is null, `filesRoot.root` is the folder.
  - `~/notes` with `userHome` = `<dir>/user-home` (create `notes` there): `absPath` is the realpath of `<dir>/user-home/notes`.
  - Review Focus 1: `repo + '/'`, `repo + '/src/../'` and a symlink to `repo` all return the same `absPath` and `filesRoot` as `repo`.
  - an existing files review at `repo/sub` (registered with `{ kind: 'files' }`): inspecting `repo/sub/x.txt` gives `filesRoot.root === repo/sub`.
  - rejections, all `GutterError`: relative `foo` -> INVALID matching `/absolute path/`; `https://github.com/acme/widget` -> INVALID matching `/full URL/`; `''` and `'   '` -> INVALID; missing absolute path -> INVALID `/does not exist/`; the `userHome` folder itself -> INVALID (refused root).
- [ ] **Step 2: Run** `corepack pnpm vitest run src/core/open-input.test.ts`. Expected: FAIL (`inspectInput is not a function`).
- [ ] **Step 3: Add the types** to `src/shared/types.ts`, the two method signatures with doc comments to `ReviewService` in `contracts.ts` (`openInput` is declared now, implemented in task 2; add a throwing stub `async openInput(): Promise<OpenResult> { throw new GutterError('INTERNAL' ...)}` only if tsc requires it).
- [ ] **Step 4: Implement `inspectInput` / `resolveInput` in `review.ts`.** Trim; `parsePullRequestUrl` first (no network); otherwise expand `~` / `~/` with `this.userHome`, require `isAbsolute` (message: `use an absolute path or ~/...; a PR needs its full URL`), `resolve()` then `realpathOrSelf`, require existence (`does not exist: <input>`), then `findFilesRoot(abs, { existingRoots: <roots of files reviews from this.store.list()>, home: this.userHome, gutterHome: this.home })` (same call as `parseTarget`) and `gitRepoRoot(dirOf(abs), this.home).catch(() => null)` for `git`.
- [ ] **Step 5: Run** the test file and `corepack pnpm check`. Expected: PASS.
- [ ] **Step 6: Commit** `feat: inspect a pasted PR URL or path` (add the three source files and the test).

---

### Task 2: `openInput` for paths, trashed duplicates

**Files:**
- Modify: `src/core/review.ts`, `src/core/contracts.ts` (doc comment)
- Test: `src/core/open-input.test.ts`

**Interfaces:**
- Consumes: `resolveInput` (task 1), `parseTarget`, `parseDiffTarget` (private, same class), `register`, `store.read/listTrash`, `restoreReview`.
- Produces: `openInput(input: string, choice?: OpenChoice): Promise<OpenResult>`. Default choice: `local` for a path with `git`, else `files`. For PR input the choice is ignored; the PR branch is implemented in task 3 (until then PR input throws UNAVAILABLE `not implemented`, remove in task 3).

- [ ] **Step 1: Write failing tests** (`describe('openInput')`, add a thread for the restore test using the helper pattern in `src/core/comments.test.ts` around lines 60-76):
  - `files` on a folder: `view(id).target` is `{ kind: 'files' }`, result `path` `''`, `restored` false. `files` on `repo/src/a.txt`: `path` `'src/a.txt'`, root is `repo`.
  - defaults: `openInput(repo)` -> view target `{ kind: 'local', base: 'HEAD', mergeBase: false }`; a plain folder -> `files`.
  - `{ mode: 'local' }` on a non-git folder -> INVALID.
  - branch: `{ mode: 'branch', spec: 'topic' }` -> target `{ kind: 'local', base: 'topic', mergeBase: true }`; `spec: 'main..topic'` -> range target; unknown rev -> INVALID `/unknown revision/`.
  - Review Focus 3: `spec: '-x'` and `spec: ''` and `'  '` -> INVALID; with a directory named `topic` inside the repo and a branch `topic`, `spec: 'topic'` succeeds (not AMBIGUOUS).
  - Review Focus 1: input `'  ' + repo + '/\n'` and a symlink to `repo` return the same `id` as `repo`.
  - Review Focus 2: `openInput(repo)` twice gives one id and `list()` has length 1; `Promise.all` of two gives the same id and `list()` length 1.
  - trashed duplicate: open, add one thread, `deleteReview(id)`, open again -> `{ id, restored: true }`, `listTrash()` is empty, `list()[0].openThreads === 1`; a third open returns `restored: false`.
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement `openInput`.** Path flow: `files` -> `parseTarget(dirOf(absPath), [absPath])` (an absolute word always forces a path); `local` -> `parseTarget(git.repoRoot, [])` (INVALID `not in a git repository` when `git` is null); `branch` -> trim `spec`, reject empty, then `parseDiffTarget(git.repoRoot, [spec])` directly (never the path check). Then compute `reviewIdFor(repoRoot, target)`; if no live record (`store.read`) but a trashed one has that id, `restoreReview(id)` and treat CONFLICT / NOT_FOUND from it as "another open won the race"; else `register`. Return `path` only for files mode.
- [ ] **Step 4: Run** the file and `corepack pnpm check`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: open a pasted path as a files, local or branch review`.

---

### Task 3: `openInput` for PR URLs

**Files:**
- Modify: `src/core/review.ts`
- Test: `src/core/review.test.ts` (inside `describe('pull requests')`, reuse its `gh` stub, `repo`, `home`, `bare`)

**Interfaces:**
- Produces: private `ensureClone(ref: RepoRef): Promise<string>` (the lock + `cloneRepo` + cleanup tail of `parsePrTarget`, returning `realpathOrSelf(clone)`; `parsePrTarget` calls it, behavior unchanged); private `findKnownCheckout(ref: RepoRef): Promise<string | null>`.
- `openInput` PR branch: `const repoRoot = (await this.findKnownCheckout(ref)) ?? (await this.ensureClone(ref))`, target `{ kind: 'pr', owner, repo, number }`, then the same restore-or-register tail as task 2 (share it in a private method). `path` null.

- [ ] **Step 1: Write failing tests:**
  - no known checkout (fresh `home`, `repo` not registered): `openInput('https://github.com/acme/widget/pull/7')` -> `view(id).files` paths `['b.txt']`, `existsSync(join(home, 'clones', 'acme', 'widget'))` true, `path` null.
  - known checkout reuse: `const first = await register(['pr', '7'])` (cwd is `repo`, whose remote matches) then `openInput(url)` returns `{ id: first, restored: false }` and `home/clones` does not exist.
  - owner/repo case-insensitive: `https://github.com/ACME/Widget/pull/7` matches the same checkout.
  - gh missing: with `process.env.GUTTER_GH` set to a nonexistent path (restore it after), a PR needing a clone rejects `UNAVAILABLE` matching `/GitHub CLI/`.
  - a trashed PR review is restored by `openInput(url)` (`restored: true`).
- [ ] **Step 2: Run** `corepack pnpm vitest run src/core/review.test.ts -t "pull requests"`. Expected: new tests FAIL.
- [ ] **Step 3: Refactor** `parsePrTarget` to call the new `ensureClone` (no behavior change; existing PR tests must stay green).
- [ ] **Step 4: Implement `findKnownCheckout`:** candidates are the distinct `repoRoot`s of `this.store.list()` (newest `updatedAt` first, existing dirs only) followed by the gutter clone path if it exists; for each, `githubRemoteUrls(await remoteUrls(root))` + `pickRemote(remotes, ref)`; a candidate whose remotes cannot be read is skipped. Return the first match.
- [ ] **Step 5: Implement the PR branch of `openInput`** and remove the task-2 stub.
- [ ] **Step 6: Run** `corepack pnpm vitest run src/core` and `corepack pnpm check`. Expected: all PASS.
- [ ] **Step 7: Commit** `feat: open a pasted PR URL, reusing a known checkout before cloning`.

---

### Task 4: HTTP endpoints, DESIGN §6.1

**Files:**
- Modify: `src/server/api.ts`, `src/core/targets.ts`, `docs/DESIGN.md` (§6.1 table, and the "restore, list and purge are CLI-only" remark in the `DELETE /api/reviews/:id` row)
- Test: `src/server/server.test.ts`

**Interfaces:**
- Consumes: `ctx.reviews.inspectInput`, `openInput`, `listTrash`, `restoreReview`, `purgeReview`.
- Produces: `parseOpenChoice(value: unknown): OpenChoice | undefined` in `targets.ts` (undefined for `undefined`/`null`; throws INVALID for any other bad shape: unknown `mode`, `branch` without a non-empty string `spec`, `spec` > 256 chars or failing `validateRevSpec`). Endpoints exactly as in spec §5.2: `POST /api/inspect`, `POST /api/open`, `GET /api/trash`, `POST /api/trash/:id/restore`, `DELETE /api/trash/:id`, responses `InputInspection`, `OpenResult`, `TrashedReviewSummary[]`, `{ ok: true }`, `{ ok: true }`. `input` must be a string of 1..4096 chars.

- [ ] **Step 1: Write failing tests** (same style as the existing tests; `reviewId` is a live local review from `beforeEach`):
  - `POST /api/inspect` without `X-Gutter` -> 403; with it, `{ input: repo }` -> 200 `kind: 'path'` and `git.repoRoot === repo`; `{ input: 'foo' }` -> 400 INVALID.
  - `POST /api/open` `{ input: repo, choice: { mode: 'files' } }` -> 200 `{ id, path: '', restored: false }` and `GET /api/reviews` contains `id`.
  - 400s: non-string `input`; `input` of 5000 chars; `choice: { mode: 'nope' }`; `{ mode: 'branch' }`; `{ mode: 'branch', spec: '--output=x' }`.
  - trash flow: `DELETE /api/reviews/<reviewId>`, `GET /api/trash` lists it with `deletedAt` and `purgeAt`; `POST /api/trash/<id>/restore` -> 200 and it is back in `/api/reviews`; a second restore -> 404; delete again, re-register the same target via the service, restore -> 409; `DELETE /api/trash/<id>` -> 200 and the next `DELETE` -> 404.
- [ ] **Step 2: Run** `corepack pnpm vitest run src/server/server.test.ts`. Expected: new tests FAIL (404 route).
- [ ] **Step 3: Implement `parseOpenChoice`** and the five routes in `api.ts` using `readJsonBody` / `requireString` and the route table's existing patterns.
- [ ] **Step 4: Update DESIGN.md §6.1** with the five rows and the corrected DELETE remark.
- [ ] **Step 5: Run** `corepack pnpm test` and `corepack pnpm check`. Expected: PASS.
- [ ] **Step 6: Commit** `feat: inspect, open and trash endpoints`.

---

### Task 5: Web foundations (pure logic, API wrappers, icon)

**Files:**
- Create: `web/src/lib/selection.ts`, `bulk.ts`, `addinput.ts` and a `.test.ts` for each
- Modify: `web/src/lib/api.ts`, `web/src/components/Icon.svelte`

**Interfaces (all produced here, consumed by tasks 6 and 7):**
```ts
// selection.ts
export interface Selection { ids: ReadonlySet<string>; anchor: string | null }
export const emptySelection: Selection;
export function toggle(sel: Selection, id: string, order: readonly string[], range: boolean): Selection;
export function selectAll(order: readonly string[]): Selection;
export function pruneTo(sel: Selection, order: readonly string[]): Selection; // drops ids (and the anchor) not in order
// bulk.ts
export interface BulkResult { done: string[]; failed: { id: string; message: string }[] }
export async function runBulk(ids: readonly string[], run: (id: string) => Promise<unknown>): Promise<BulkResult>; // sequential, input order
// addinput.ts
export type PathChoice = 'local' | 'files' | 'branch';
export function defaultPathChoice(i: Extract<InputInspection, { kind: 'path' }>): PathChoice; // git ? 'local' : 'files'
export function buildChoice(i: InputInspection, picked: PathChoice, spec: string): OpenChoice | undefined; // undefined for a PR; branch spec trimmed
export function canSubmit(i: InputInspection, picked: PathChoice, spec: string): boolean; // branch needs a non-blank spec
export function pendingLabel(i: InputInspection): string; // 'acme/widget#456' | 'files review of <root>' | '<root>'
export function afterAddUrl(result: OpenResult, i: InputInspection): string; // '/r/<enc id>' + hash
```
`api.ts` gains `deleteReview(id)` (`DELETE /api/reviews/:id`), `inspect(input, opts?: Opts)`, `openInput(input, choice?)`, `listTrash()`, `restoreReview(id)`, `purgeReview(id)`, typed with the shared types.

- [ ] **Step 1: Write failing tests:**
  - selection: toggle adds then removes; shift-range from the anchor selects inclusive in both directions and unions with existing ids; a range whose anchor is not in `order` toggles the single id; `selectAll(order)`; `pruneTo` drops ids and the anchor missing from `order` (Review Focus 5: after a filter shrinks `order`, hidden ids are gone).
  - bulk: with `run` failing for the middle id, `done` and `failed` keep input order, `failed[0].message` is the thrown message, later ids still run (Review Focus 4); `run` is called one at a time.
  - addinput: `defaultPathChoice` for git vs non-git; `buildChoice` for PR is undefined, for `branch` trims the spec; `canSubmit` false for blank branch spec, true otherwise; `afterAddUrl` gives `/r/abc` for a PR and for local; `/r/abc#d=src` for a files result with `path: 'src'` on a dir inspection; `/r/abc#f=src/a.txt` for a file; `/r/abc` for files with `path: ''` (use `formatHash` from `urlstate.ts`).
- [ ] **Step 2: Run** `corepack pnpm vitest run web/src/lib/selection.test.ts web/src/lib/bulk.test.ts web/src/lib/addinput.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the three modules, the `api.ts` wrappers and a 16x16 `trash` path in `Icon.svelte`.
- [ ] **Step 4: Run** the three test files and `corepack pnpm check`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: web selection, bulk and add-input helpers`.

---

### Task 6: Add box, pending rows, selection and delete with Undo

**Files:**
- Create: `web/src/components/AddReview.svelte`
- Modify: `web/src/components/Landing.svelte`, `web/src/lib/toasts.svelte.ts`

**Interfaces:**
- Consumes: everything from task 5.
- `AddReview` props: `onsubmit(request: { input: string; inspection: InputInspection; choice: OpenChoice | undefined }): void`.
- `toasts.svelte.ts`: toasts with an `action` last 8000 ms (like errors) so Undo is usable; keep `toasts.test.ts` green.

- [ ] **Step 1: `AddReview.svelte`** per spec §5.3: on input change cancel the stale `api.inspect` (AbortController), debounce 300 ms, show the result under the box: PR -> "Pull request acme/widget #123"; git path -> radios Local changes (default) / Files (label shows `filesRoot.root`) / Branch or range with a text field (placeholder `main`); plain folder or file -> "Files review of <root>"; error -> the server message and Add disabled. Enter submits when `canSubmit`; Esc clears; the box is `class="input"` from `app.css`.
- [ ] **Step 2: `Landing.svelte` add flow.** `pending = $state<PendingAdd[]>` (`{ key: number; label: string; request; error: string | null }`) rendered as rows at the top of the list (spinner = `refresh` icon with a CSS rotate, label from `pendingLabel`, hint "a first clone can take minutes"). On submit call `api.openInput` without aborting on navigation. Success and not `restored`: `window.location.assign(afterAddUrl(...))` (route changes are full page loads). Success and `restored`: stay, reload list and trash, `pushToast('Restored <label> from trash', 'info', { label: 'Open', run })`. Failure: set `error` on the row with Retry (same request) and Dismiss; Dismiss is available while pending too and only removes the row.
- [ ] **Step 3: Selection and delete in `Landing.svelte`.** Rows become `li` containing a checkbox, the existing `<a class="row">` (clicking the checkbox must not navigate), and a hover/focus delete button (`trash` icon). Header checkbox calls `selectAll(shownIds)`; shift-click passes `range: true`; an `$effect` on `shownIds` applies `pruneTo` (Review Focus 5). With a non-empty selection a bar shows "N selected: Delete, Clear". Delete (bar or row button) calls `runBulk(ids, api.deleteReview)`, reloads the list, and `pushToast('Moved N reviews to trash', 'info', { label: 'Undo', run })` where Undo runs `runBulk(done, api.restoreReview)` and reloads (use singular for one review). If any failed, an error toast lists `<title>: <message>` for each; failed rows stay selected because they remain in the list (Review Focus 4).
- [ ] **Step 4: Verify.** `corepack pnpm check` and `corepack pnpm test` pass. Then in a browser (built-in browser per `~/.claude/CLAUDE.md`): `lsof -i :4499` free, `corepack pnpm build`, `GUTTER_HOME=$(mktemp -d) node bin/gutter.js serve --port 4499`, open `http://127.0.0.1:4499/`. Check: paste a folder path -> "Files review of ..." then Add navigates into it; paste a repo path -> three choices; garbage -> inline error; paste a PR URL while `gh` is unavailable (`GUTTER_GH=/nonexistent` on the server) -> pending row then error with Retry / Dismiss; tick two rows, shift-click a range, Delete -> toast with Undo -> Undo restores both; type a filter, select all, Delete -> only visible rows go.
- [ ] **Step 5: Commit** `feat: add reviews and bulk delete from the landing page`.

---

### Task 7: Trash section, docs

**Files:**
- Create: `web/src/components/TrashSection.svelte`
- Modify: `web/src/components/Landing.svelte`, `web/src/lib/format.ts` (+ `format.test.ts`), `docs/DESIGN.md` §7 *Landing*, `README.md`

**Interfaces:**
- Produces: `purgeIn(purgeAt: string, now: number): string` in `format.ts` -> `'purged today'` (< 1 day left or past), `'purged in 1 day'`, `'purged in N days'` (round up).
- `TrashSection` props: `items: TrashedReviewSummary[]`, `onchange(): void` (Landing reloads list and trash).

- [ ] **Step 1: Write failing test** in `format.test.ts` for the three `purgeIn` outputs (incl. a past `purgeAt`).
- [ ] **Step 2: Run** `corepack pnpm vitest run web/src/lib/format.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `purgeIn`; run the test.** Expected: PASS.
- [ ] **Step 4: `TrashSection.svelte`** per spec §5.3: hidden when `items` is empty; collapsed by default with the count in the header; rows show title, repo, deleted time (`relativeTime`), `purgeIn`, a checkbox (own `Selection` from `selection.ts`), Restore and Delete forever. A bar for the selection offers Restore and Delete forever; the header has Empty trash. Restore uses `runBulk(ids, api.restoreReview)`; Delete forever and Empty trash first show an inline confirmation "Delete N reviews for good? This removes their comments." with Confirm / Cancel (like the comment-delete confirmation), then `runBulk(ids, api.purgeReview)`. Failures (e.g. CONFLICT) show the server message in an error toast and the other rows proceed; always call `onchange()` afterwards.
- [ ] **Step 5: Wire into `Landing.svelte`:** load `api.listTrash()` with the reviews (a trash failure must not hide the review list), render `TrashSection` under the list.
- [ ] **Step 6: Docs.** DESIGN §7 *Landing*: add box, pending row, selection and Undo, trash section. README: one line under Usage that the home page can add and delete reviews.
- [ ] **Step 7: Verify.** `corepack pnpm test`, `corepack pnpm check`, `corepack pnpm build`. Browser (same server setup as task 6): delete two reviews -> Trash (2) appears collapsed; expand, restore one; select the other, Delete forever -> confirmation, confirm; delete one again, re-add the same folder path -> toast "Restored ... from trash" with its comments intact; Empty trash with confirmation; narrow the window to ~600px and check nothing scrolls sideways; make a CONFLICT (delete review, re-add via CLI `gutter <path>`, then Restore it from trash) -> error toast with the server message.
- [ ] **Step 8: Commit** `feat: manage the trash from the landing page`.

---

## Self-review

- **Spec coverage:** add box (inspect, choice, pending, navigate, restored toast) tasks 1-3, 6; PR checkout reuse and clone task 3; delete, bulk, Undo task 6; trash list / restore / purge / empty with confirm task 7; endpoints and DESIGN updates tasks 4, 7; README task 7; all eight spec §8 calls appear (Undo toast, collapsed trash, no shortcuts, no batch endpoints, restore-on-duplicate, POST inspect/open, navigate after add, relative paths refused). One deliberate deviation: a `restored` add stays on the page with a toast, because the full-page navigation would discard the toast.
- **Types:** `InputInspection`, `OpenChoice`, `OpenResult` are defined in task 1 and used with the same names in tasks 2-6; `Selection` helpers and `runBulk` defined in task 5 and consumed in 6-7; `parseOpenChoice` defined and used in task 4.
- **Proportion:** steps give signatures, test names with assertions and spec values; bodies are left to the implementer.
