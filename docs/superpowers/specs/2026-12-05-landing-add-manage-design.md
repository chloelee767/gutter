# Landing page: add and manage reviews -- design

Status: draft for approval, 2026-12-05. Base: `main` at 5b9e513 (2026-12-05, "feat: soft-delete reviews into a trash with restore and purge").

## 1. Intent

The landing page (`/`, `web/src/components/Landing.svelte`) only lists reviews. To add one you open a terminal and run `gutter ...`; to delete one you must remember `gutter reviews rm|trash|restore|purge`.

The user often already has the landing page open. They want to paste a GitHub PR URL or a path **on the page** instead of switching to a terminal, and to manage reviews there too (delete, bulk delete, see the trash, restore, clear it). Reason given: the UI is easier to remember than the CLI, and pasting into an open page is less friction than a terminal.

## 2. Goals / non-goals / anti-goals

**Goals**
- An **add box** at the top of the landing page. Paste a GitHub PR URL or an absolute path; it works out what the input is, shows what will be created, and creates the review.
- **Delete** a review from the list, and **bulk delete** several at once (checkboxes).
- A **Trash** section: see trashed reviews and when each is purged for good; **restore** and **delete forever** one or several; **empty trash**.
- Everything the CLI does for these jobs, with identical semantics (same target parsing, same files-root rules, same trash).

**Non-goals**
- Repo URLs, `/tree/...` URLs, bare `#123` or `123` (no repo to resolve them against). Only full PR URLs.
- Relative paths (the server has no working directory) and a native folder picker (browsers do not give absolute paths).
- A background job system or live clone progress (see Approaches). No batch endpoints.
- New keyboard shortcuts for the landing page beyond what native controls give (Tab, Space on a checkbox, Enter in the add box).
- Renaming reviews, pinning, sorting options, changing `trashRetentionDays` from the UI.
- Any CLI change.

**Anti-goals** (a failure even if it technically works)
- Losing comments by accident: deleting a live review always goes through the trash and offers Undo; only trash rows can be purged, and purging asks for confirmation.
- A review silently created on a root the user did not mean (e.g. a file path in a repo quietly becoming a review of the whole repo): the page shows the resolved root before Add.
- A page that hangs or goes blank during a multi-minute clone.

## 3. Constraints

- Contracts: `src/shared/types.ts` (API types) and `src/core/contracts.ts` (service interfaces) are updated first; errors are `GutterError(code, message)`.
- Server is `node:http`, no framework; existing guards apply (127.0.0.1 bind, `Host` check, non-GET needs `X-Gutter: 1`, cross-site `Sec-Fetch-Site` refused). New endpoints take filesystem paths and URLs that trigger a `gh` clone, so the builder must load the repo's security guidance (Carousell secure-coding skill, `security:claude-enforce-security`) before writing them, and keep the checks in §5.
- Web is Svelte 5 runes; shared styling tokens come from `app.css`; toasts (`lib/toasts.svelte`) already support an action button (use it for Undo).
- Tests use real git repos in temp dirs, no mocking git (CLAUDE.md). Real `gh` and network are not used in tests: PR input is tested up to parsing and with the existing PR test setup in `review.test.ts` (see how `clones the repo for a PR URL` does it).
- No em dash anywhere in code or docs.

## 4. Approaches considered

How a slow PR add behaves (a first-time PR on a big repo is a blobless clone, which can take minutes):

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | One request that stays open until the review exists. The page shows a pending row. | Smallest change. A reload during the clone loses the pending row; the clone finishes anyway and re-adding the same URL opens the review at once (the existing clone lock and `ensure` are idempotent). |
| B | Server returns a job id; page polls or listens to an event stream; pending rows survive reload; real progress text. | Needs a job registry and a new event stream; about twice the server code for a case that is rare once repos are cloned. Can be added later without changing the add box. |
| C | Reject PRs that need a clone and tell the user to use the CLI. | Cheapest, but fails the "paste a URL instead of opening a terminal" goal for new repos. |

Chosen by the user: **A**. For delete and trash the user chose: **one call per review, report failures**, no batch endpoint.

For a pasted path to a git repo the user chose: **ask after pasting** (Local changes / Files / Branch or range), over always-files or auto-detect. Reason: bare `gutter` in a repo means local changes, `gutter <path>` means files; the path alone cannot say which.

## 5. Design

### 5.1 Service (`src/core/review.ts`, `contracts.ts`)

Two new methods on `GutterReviewService`, built on the existing `parseTarget`, `findFilesRoot`, `register` and clone logic so web and CLI cannot drift:

- `inspectInput(input: string): Promise<InputInspection>` -- no side effects, no network.
  - Trim. If `parsePullRequestUrl` matches: `{ kind: 'pr', owner, repo, number }`.
  - Else path: expand a leading `~` / `~/` with the server user's home; require an absolute path (else `INVALID`: "use an absolute path or ~/...; a PR needs its full URL"); require it to exist (else `INVALID`).
  - Path result: `{ kind: 'path', absPath, isDir, git: { repoRoot } | null, filesRoot: { root, path } }`. `filesRoot` comes from the same `findFilesRoot` the CLI uses (so a refused root such as `/` or `$HOME` surfaces its `INVALID` message here, before Add). `git` is set when the path is inside a git work tree (`gitRepoRoot`).
  - Anything else: `INVALID`: "not a GitHub PR URL or an existing path".
- `openInput(input: string, choice?: OpenChoice): Promise<{ id: string; path: string | null; restored: boolean }>`
  - `OpenChoice = { mode: 'files' } | { mode: 'local' } | { mode: 'branch'; spec: string }`; ignored for PR input; defaults to `files` for a plain folder or a file, `local` for a path inside a git repo.
  - PR: the web has no cwd, so `parsePrTarget`'s "reuse the cwd's checkout" step is replaced by a lookup (my call): among the `repoRoot`s of known reviews that are git repos (and the `~/.gutter/clones/<owner>/<repo>` clone, if present), take the first with a GitHub remote matching the PR's `owner/repo` (`githubRemoteUrls` + `pickRemote`, same matching as the CLI). That keeps a PR the user already reviews from the CLI inside their own checkout as one review, not a second empty one under a gutter clone. If none matches, clone into `~/.gutter/clones/<owner>/<repo>` exactly as today. The refactor should share the clone-and-register tail of `parsePrTarget` rather than copy it. Errors from `gh` (missing, unauthenticated, no network, private repo) pass through as `GutterError`.
  - `files`: `parseTarget(cwd = containing dir, [absPath])`. `local`: `parseTarget(repoRoot, [])`. `branch`: parse `spec` as a revision or range only (`parseDiffTarget`-level, made reachable from `openInput`), never as a path: the user explicitly picked Branch, so a spec like `main` that is also a file name is not `AMBIGUOUS` here. `spec` accepts what the CLI accepts (`main`, `a..b`, `a...b`); an unknown revision is `INVALID` and shows as the pending row's error.
  - Then `register(repoRoot, target)`. The returned `path` is the root-relative path for files mode (the web uses it for the `#f=` / `#d=` hash, same as the CLI), else `null`.
  - **Trashed duplicate (my call):** if a trashed record with the same review id exists, restore it instead of creating a fresh empty review, and return `restored: true` (so the toast can say "Restored from trash"). Without this the trashed comments would be stranded and a later Restore would hit `CONFLICT`.

### 5.2 HTTP API (`src/server/api.ts`; update DESIGN.md §6.1)

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/api/inspect` | `{ input }` | `InputInspection` (POST so it needs `X-Gutter`) |
| POST | `/api/open` | `{ input, choice? }` | `{ id, path, restored }` |
| GET | `/api/trash` | | `TrashedReviewSummary[]` |
| POST | `/api/trash/:id/restore` | | `{ ok }` (409 `CONFLICT` if the review exists again; 404 if not trashed) |
| DELETE | `/api/trash/:id` | | `{ ok }` -- purge for good (404 if not trashed) |

`DELETE /api/reviews/:id` already trashes. "Empty trash" and bulk actions are one call per id from the web. Inputs are length-capped and must be strings; `choice.spec` goes through the same `validateRevSpec` as the CLI (no leading `-`, so no git option injection). `/api/open` for a PR must be serialized per repo by the existing clone lock; two concurrent adds of one PR must not clone twice.

### 5.3 Web

Landing, top to bottom:

```
┌ Add a review ─────────────────────────────────────────┐
│ [ paste a GitHub PR URL or an absolute path…    ] [Add] │
│  ✓ Git repo ~/code/foo   (●) Local changes  ( ) Files  │
│                          ( ) Branch / range [ main    ] │
└───────────────────────────────────────────────────────┘
Reviews  [ ☐ select all ]                    [Filter…]
 ☐ ⎇ #123 Fix retries      acme/widget · 💬2        2h
 ☑ 📁 Files                ~/notes/proj              1d
 ⟳ Adding acme/widget#456…  (a first clone can take minutes)
 ┌ 1 selected:  [Delete]  [Clear] ┐
▸ Trash (3)  purged after 7 days             [Empty trash]
```

- **Add box.** On paste or after a 300 ms pause, call `/api/inspect` (cancel stale calls) and show the result under the box:
  - PR: "Pull request acme/widget #123". Add is enabled.
  - Path in a git repo: the Local changes / Files / Branch-or-range choice, default Local changes; the Files option shows the resolved root ("Files review of ~/code/foo") so the user sees the root the CLI rules picked. The Branch option shows a text field (placeholder `main`), required when selected.
  - Plain folder or a file: "Files review of <root>".
  - Error: the server's message, inline, Add disabled.
  - Enter in the box submits; Esc clears. Submitting calls `/api/open`.
- **Pending add.** The box clears and a pending row (spinner, label from the inspection) appears at the top of the list. On success the page navigates to `/r/<id>` (plus `#f=` / `#d=` for files mode with a path), as the CLI opens the review (my call; easy to change to "stay and highlight"). On failure the pending row stays with the error and a Retry / Dismiss. If `restored`, a toast says so. Pending state is client-only (approach A); the add request is not aborted if the user navigates away. Dismiss is available on a pending row at any time: it removes the row only and does not cancel the server (a hung clone cannot be cancelled from the page; my call, YAGNI). There is no preflight for `gh`: `/api/inspect` stays network-free, and `gh` problems show up as the add's error (auth and missing-binary failures happen at the start of the clone, not after minutes).
- **Delete.** Each row has a checkbox (not part of the row's link target; clicking it never navigates) and, on hover or focus, a delete button. The header checkbox selects all currently shown (filtered) rows; shift-click selects a range. With one or more selected, a bar shows "N selected: Delete, Clear". Delete calls `DELETE /api/reviews/:id` once per id (sequential is fine), removes the rows, and shows a toast "Moved N reviews to trash" with Undo, which restores exactly the ids that were deleted. Failures are listed in an error toast and those rows stay selected.
- **Trash section.** Hidden when empty; collapsed by default with the count. Each row: title, repo, deleted time, "purged in N days" (from `purgeAt`), checkbox, Restore, Delete forever. A bar with selection offers "Restore" and "Delete forever", and the section header has "Empty trash". Delete forever and Empty trash ask for confirmation inline ("Delete N reviews for good? This removes their comments."), like the comment-delete confirmation. Restore failing with `CONFLICT` shows the server message. Restored rows reappear in the list; the list and trash refresh after every action.
- Selection state, shift-range and "what is selected after the list changes" are a small pure module with unit tests (`web/src/lib/`). Split `Landing.svelte` into an add-box component, a review list and a trash list as the builder sees fit.
- `lib/api.ts` gets typed wrappers; `src/shared/types.ts` gets `InputInspection`, `OpenChoice`, `OpenResult`.

### 5.4 Docs

Update DESIGN.md §6.1 (endpoints), §7 *Landing* (add box, selection, trash section), the "restore, list and purge are CLI-only" remark in the `DELETE /api/reviews/:id` row, and the README's landing mention if there is one.

## 6. Testing

- Core (`review.test.ts` style, real temp git repos): `inspectInput` for PR URL, absolute path in a repo, plain folder, file, `~` expansion, relative path, missing path, refused root (`$HOME`); `openInput` for files / local / branch / range (a branch named like an existing file is not `AMBIGUOUS`), PR URL reuses a known review's checkout with a matching remote (a CLI review made in a user checkout and a web add of the same PR URL give one review id), else the gutter clone, trashed duplicate is restored and keeps its comments, files-mode path returns the right root-relative `path`.
- Server (`server.test.ts` style, ephemeral port): the five endpoints incl. the missing-`X-Gutter` rejection, trash list / restore / purge status codes, `CONFLICT` on restore after the review was re-added.
- Web: pure selection module; no component tests (none exist for landing today).
- Manual browser check at the end: add a PR URL and a path, bulk delete with Undo, restore, empty trash with confirmation, narrow window.

## 7. Left to the builder

- Exact component split, styling, icons, copy of messages, the debounce value, and whether the trash section remembers collapsed state.
- Whether `openInput`'s trashed-duplicate restore lives in the service or the store.
- Sequential vs small-concurrency bulk calls.

## 8. Calls I made (not decided by the user)

1. PR URLs only; no repo URLs or bare numbers.
2. Relative paths are refused; `~` is expanded.
3. Navigate into the review after a successful add (PR or path).
4. Adding something whose review is in the trash restores it.
5. Inspect and open are POST endpoints; no batch endpoints.
6. Undo toast for delete; confirmation only for purge and empty trash.
7. Trash section is collapsed by default and hidden when empty.
8. No new keyboard shortcuts.
9. A web-added PR reuses a known checkout with a matching GitHub remote before cloning, so CLI and web agree on one review per PR.
10. Branch / range input is never treated as a path.
11. No `gh` preflight and no cancel for a running clone; Dismiss only hides the pending row.
