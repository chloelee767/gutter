# gutter -- design

Review git diffs locally in the browser -- your working tree, a branch, or a GitHub PR -- with inline comment threads and **IDE-grade code navigation powered by LSP** (go to definition, find references, hover, implementations, symbols). Navigation is the point: it is what GitHub's PR view lacks.

Sibling of [margin](https://github.com/chloelee767/margin) (comments on markdown); same stack and conventions, and gutter reuses margin's re-anchoring code.

## 1. Goals / non-goals

**Goals (P0)**
- Review without a diff: `gutter <path>` opens a file or folder as it is (a **files review**), git optional.
- View diffs: local changes (working tree + index + untracked vs `HEAD`), branch vs base (`gutter main`), arbitrary ranges (`a..b`, `a...b`), GitHub PRs (`gutter pr 123`, or a PR URL).
- Comment: line / line-range threads on either side of a diff, reply, resolve, edit, delete; comments survive edits and rebases (re-anchoring), and show as *outdated* when their code is gone.
- LSP navigation on any language with an LSP server; **Go (gopls) must work well**: hover, definition, type definition, implementation, references, document symbols, workspace symbols, document highlights, semantic tokens. Navigation works across files, into files not in the diff, and into dependencies (Go module cache, GOROOT). Back/forward history.
- Edit files (local mode), save to disk, LSP sees edits. Must cope with large files (multi-MB).
- Comment on rendered markdown: select text in a rendered `.md` and comment on that exact range (**char-precise threads**), in files and diff reviews.
- CLI usable by humans and AI agents: open the UI, list/add/reply/resolve comments (so an agent can address review comments).

**P1** (after P0 is solid): show existing GitHub PR review comments (read-only), PR description/overview, file-level and review-level comments.
**Non-goals:** posting to GitHub, multi-user, remote hosting, being a full IDE (no debugger, terminals, git operations other than read + worktree management).
**Anti-goals:** a comment silently attached to the wrong line; LSP features that silently return nothing (always surface "LSP not available / still indexing"); losing unsaved edits or draft comments.

## 2. Key decisions

| Topic | Decision | Why |
|---|---|---|
| Stack | TypeScript. Node >= 22 server + CLI (`node:http`, no framework), Svelte 5 + Vite SPA, pnpm. | Same as margin; one language. |
| Editor | **Monaco** (`monaco-editor` ESM, Vite workers). `DiffEditor` for diffs, `Editor` for plain files. | Virtualized (large files), built-in diff (side-by-side/inline, hide unchanged regions), and built-in LSP-shaped UI: hover, cmd-click definition, semantic tokens, editor opener for cross-file jumps. |
| LSP transport | Server spawns language servers (stdio, `vscode-jsonrpc`) and exposes a generic request endpoint; the web client registers Monaco providers that call it. No `monaco-languageclient`. | Thin, version-stable, server owns document sync and process lifetime; one LSP process serves all browser tabs. |
| Not `monaco.lsp` | Monaco >= 0.55 ships `lsp.MonacoLspClient` (one transport = one server, syncs every created model via `onDidCreateModel`). Rejected: base-side and dependency models would be opened on the server, no indexing-status hooks, one websocket per language server. | Control over sync, status UX and multi-server routing. |
| Head checkout | LSP needs the head revision on disk. Local / `<rev>` targets: the working tree itself (editable). Commit heads and PRs: a **managed worktree** (`git worktree add --detach`) under `~/.gutter/worktrees/`, read-only in the UI. | Real files on disk is what language servers expect. |
| Base-side navigation | Old-side (base) models are not on disk. LSP requests on the old side are mapped to the head side through the diff line mapping when the line is unchanged; on changed/deleted lines navigation is unavailable (UI says so). | Cheap; covers most reading. (Later: a base worktree + second LSP.) |
| Storage | `~/.gutter/` (override `GUTTER_HOME`): JSON per review + content-addressed snapshots; dirs 0700, files 0600; atomic writes + lock files (ported from margin). | Nothing in user repos. Greppable by agents. |
| Comment anchoring | Port margin's `anchor.ts`/`diff.ts`/`text.ts` (char-offset re-anchoring with snapshots). A line-range anchor is stored as the char range of whole lines. | Battle-tested; orphan rather than mis-attach. |
| Security | Bind 127.0.0.1; `Host` check; non-GET needs `X-Gutter: 1`; `/api/*` refuses cross-site `Sec-Fetch-Site`. File reads only under the review's head root, the repo root, GOROOT, GOMODCACHE, or a path an LSP response returned (allowlist). Writes only to files under an editable head root. | Same model as margin + a read allowlist. |

## 3. Concepts

- **Repo**: a git repository (main worktree root, `git rev-parse --show-toplevel` of where the CLI ran; for managed worktrees the *main* repo is the owner).
- **Target** (what is diffed):
  - `{ kind: 'local', base: string }` -- base rev spec, default `HEAD`; head = working tree. `gutter main` = `{ kind:'local', base:'main', mergeBase:true }`: base is `merge-base(main, HEAD)`.
  - `{ kind: 'range', base: string, head: string, mergeBase: boolean }` -- `a..b` (mergeBase false) / `a...b` (true). If `head` resolves to the commit checked out in the working tree *and* the tree is clean, still use a managed worktree (keeps it stable/read-only). 
  - `{ kind: 'pr', owner, repo, number }` -- resolved with `gh pr view`; fetch `refs/pull/N/head` and the base branch from the remote matching `owner/repo`; base = `merge-base(baseOid, headOid)` (GitHub's three-dot), head = managed worktree at `headOid`. Refreshing updates the worktree (`git checkout --detach --force <newOid>`).
  - `{ kind: 'files' }` -- no diff and no base: the files under the review's root, as they are (head = the root itself, editable; no `git` calls for non-git roots). One per root; `targetKey = 'files'`, `ReviewRecord.repoRoot` holds the root (git toplevel, or a plain folder). `schemaVersion` stays 1 (all changes are additive). Title `Files`.
- **Review**: a target in a repo. `reviewId = sha1(repoRoot + "\0" + targetKey).slice(0, 16)`; `targetKey`: `local:<base>[:mb]`, `range:<base>..<head>` / `range:<base>...<head>`, `pr:<owner>/<repo>#<n>`. Base/head oids are re-resolved on every load (HEAD moves; PRs get pushes); comments re-anchor.
- **Files root** (`findFilesRoot` in `src/core/roots.ts`, returns `{ root, path }`, `path` relative to the root, `''` for the root itself): for a path (a file starts from its folder), (1) `--root <dir>` if given (must contain the path; needs a path target; INVALID with `--review`), else (2) in a git work tree: the nearest existing files review root containing the path at or below the git toplevel, else the toplevel (a managed worktree maps to its main repo); a review of a folder above the repo never takes the repo's paths, else (3) outside git: the nearest existing files review root containing the path, else its folder. Roots are compared on realpaths. `/`, `$HOME` and any folder containing it are refused (`INVALID`) because `/api/fs` reads anything under the root. A path that is also a revision name is `AMBIGUOUS`; `./name` forces the path.
- **Known limitation**: if a files review exists for `~/notes/proj` and the user later opens `~/notes`, two reviews overlap (the new outer one does not absorb the inner one). The CLI keeps picking the nearest.
- **Known limitation**: a non-git review (`~/notes`) still shows a nested git repo (`~/notes/proj`) and takes comments on its files, but the CLI run for a path in the repo never picks it (rule 2). So the same file's comments can split across `~/notes` and `~/notes/proj`. The CLI points at the outer review instead of hiding it: `gutter comments` names it (with its open threads under the path and a `--root` hint) when the repo has no review, and an `add` that starts the repo's review warns. (Possible follow-up: show a nested repo in a non-git tree as an entry that opens its own review.)
- **Head root**: absolute dir where head files live (working tree or managed worktree). LSP workspace root = head root.
- **Side**: `'old'` (base) or `'new'` (head).

## 4. Storage

```
$GUTTER_HOME (default ~/.gutter)
  reviews/<reviewId>.json      ReviewRecord
  snapshots/<sha256>.txt       file contents comments were anchored to (content-addressed, shared)
  worktrees/<repoName>-<reviewId>/   managed worktrees
  server.json                  { port, pid, startedAt, version }
  config.json                  user config (LSP servers, `trashRetentionDays`, etc.), optional
  trash/<reviewId>.<deletedAtMs>.json   reviews deleted with `reviews rm` (the record verbatim), restorable until purged
  locks/<reviewId>.lock
```

`ReviewRecord` (see `src/shared/types.ts`, the source of truth for all shared types):
```ts
{ schemaVersion: 1, id, repoRoot, target, title, createdAt, updatedAt,
  threads: Thread[], viewed: Record<path, contentHash /* new-side hash when marked */> }
```
A file counts as *viewed* only while its current new-side hash equals the stored one (GitHub semantics: changes un-view it).

Snapshot GC: snapshots not referenced by any thread (of a live or a trashed review) and older than 7 days are deleted on server start (at most daily).

Trash: `reviews rm` renames the record into `trash/` (so `store.list()` and `read()`, which only look at `reviews/`, no longer see it) and removes the managed worktree; `restore` renames it back and the worktree is recreated on the next load. Records older than `trashRetentionDays` (`config.json`, a number > 0, default 7) are deleted for good by `purgeExpiredTrash`: on every server GC check (hourly) and at the start of each `gutter reviews` trash command, ungated by the daily snapshot GC stamp.

## 5. Comments and anchoring

```ts
interface LineAnchorSnapshot extends AnchorSnapshot { startLine: number; endLine: number } // 1-based inclusive, informative
interface Thread {
  id: 't_xxxxxx'; path: string /* repo-relative, new path for renames */; side: 'old'|'new';
  anchor: { original: AnchorSnapshot; current: AnchorSnapshot }; // margin AnchorSnapshot: start/end char offsets of whole lines, quote, prefix, suffix, docHash
  status: 'open'|'resolved'; createdAt; resolvedAt?; resolvedBy?; comments: Comment[] }
```
- Creating: client sends `{ path, side, startLine, endLine, contentHash }` (hash of the content the user saw). Server converts to the char range `[lineStart(startLine), lineEnd(endLine) incl. trailing \n)`, snapshots the content, stores the thread. If `contentHash` differs from the current content, re-anchor from the snapshot of the seen version (the server snapshots every version it serves via `/file`); orphaned -> 409.
- Resolving (every review load): for each thread, take the current content of `path` on `side` (renames: the thread's path is matched against `path` and `oldPath` of file entries; old side uses `oldPath`), run margin's `resolveAnchor`, then convert the resolved char range to lines. States: `anchored`, `changed` (text differs: still shown at the new place, marked "code changed"), `orphaned` (shown as **outdated**: in the comments panel and, if `nearLine` is known, as a collapsed outdated thread at that line). File no longer in the diff -> thread is still listed, state from resolving against the file at head (if it exists), with a "not in diff" note.
- `current` is persisted after resolution (sticky tracking), `original` only changes on explicit reattach (P1).

- **Char-precise threads** (`granularity: 'chars'`, set when the create body carries `{ start, end }` instead of `{ startLine, endLine }`): the anchor is the exact selected char range, not whole lines. Offsets are UTF-16 into the content the user saw (validated: `0 <= start < end <= length`, not splitting a surrogate pair, not all whitespace). Resolution keeps the exact resolved range; `startLine`/`endLine` are the lines it touches (an `end` at a line start belongs to the previous line) and `text` is the exact range. Absent `granularity` means `'lines'`: today's behaviour, range widened to whole lines.
- `Resolution.start` / `Resolution.end` are the char offsets (UTF-16) into the current content for both granularities; `null` when orphaned. The rendered markdown view highlights from them. Offsets are always into the file as on disk; the web translates them to and from Monaco's model text, which drops a leading BOM and normalises mixed line breaks (`web/src/lib/textoffsets.ts`). If the two cannot be matched, the web refuses char comments and skips char highlights rather than mis-anchor.
- **Known limitation**: the server splits lines on `\n` only, while Monaco also breaks on a lone `\r`. In a file with lone-`\r` line breaks, line numbers (line threads, `startLine`/`endLine`, CLI code context) disagree with the UI; char ranges and quotes are exact.

Authors: `--author`, else `$GUTTER_AUTHOR`, else `git config user.name`, else `$USER`. Comment bodies are markdown.

## 6. Server

`gutter` reuses a running server (`server.json`, health check) or starts one in the foreground; default port 4488 (next free up to +20). One server serves all reviews and repos.

### 6.1 HTTP API (JSON; errors `{ error: { code, message } }` -> 400 INVALID / 404 NOT_FOUND|FILE_MISSING / 409 CONFLICT|AMBIGUOUS / 500)

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/api/health` | | `{ ok, version, pid }` |
| GET | `/api/me` | | `{ name }` |
| GET | `/api/reviews` | | `ReviewSummary[]` (known reviews, newest first) |
| POST | `/api/reviews` | `{ repoRoot, target }` (target may be `{ kind: 'files' }`, `repoRoot` the root) | `{ id }` -- register (CLI uses this) |
| GET | `/api/reviews/:id` | | `ReviewView` (re-resolves base/head, file list, all threads) |
| DELETE | `/api/reviews/:id` | | `{ ok }` -- moves the record to the trash and deletes its managed worktree (`/api/trash` lists, restores and purges; snapshots are left to GC) |
| POST | `/api/reviews/:id/refresh` | | `ReviewView` (PR: re-fetch + update worktree) |
| GET | `/api/reviews/:id/file` | `?path=` | `FileDiff` (both sides' content; snapshots served versions) |
| PUT | `/api/reviews/:id/file` | `{ path, content, baseHash }` (body limit 200MB) | `{ hash }`; 409 if disk hash != baseHash; 400 if head not editable |
| GET | `/api/reviews/:id/files/all` | | `{ paths: string[] }` all tracked + untracked-not-ignored files at head (quick open) |
| GET | `/api/reviews/:id/permalink` | `?path=&side=&startLine=&endLine=` (same `path` as the review's file entries; root-relative in files reviews) | `Permalink` `{ url: string \| null, exact, reason? }`; 503 UNAVAILABLE for a non-git folder or no GitHub remote; see §7 *GitHub permalinks* |
| GET | `/api/reviews/:id/tree` | `?dir=<root-relative>` (default root) | `TreeListing` `{ dir, entries: { name, path, kind: 'dir'\|'file' }[], truncated }`, dirs first; files reviews' lazy folder tree. Git roots drop `.git` and git-ignored entries; plain folders skip hidden entries and a junk list (`node_modules`, `.venv`, `venv`, `__pycache__`, `target`, `dist`, `build`, ...); cap 5000 entries per directory (`truncated`); symlinks shown only if they stay under the root |
| GET | `/api/reviews/:id/asset` | `?path=<root-relative>` | image bytes (png, jpg, jpeg, gif, webp, svg) for rendered markdown `<img>`; stricter than `/api/fs`: only files under the head root (no repo root, GOROOT or LSP paths), never `.git`, also after realpath; svg gets `Content-Security-Policy: sandbox` |
| POST | `/api/inspect` | `{ input }` (string, 1..4096 chars: a GitHub PR URL, an absolute path or `~/...`) | `InputInspection`; 400 INVALID for anything else, a missing path, or a PR URL whose owner/repo is not a GitHub name. Starts no clone |
| POST | `/api/open` | `{ input, choice? }` (`input` as above; `choice` is `{ mode: 'files' }`, `{ mode: 'local' }` or `{ mode: 'branch', spec }` with `spec` <= 256 chars and a valid rev spec; a PR URL ignores `choice`; default is `local` in a git work tree, else `files`) | `OpenResult` `{ id, path, restored }` -- registers the review, restoring a trashed one with the same id; a PR URL reuses a known checkout or clones first; 409 CONFLICT / AMBIGUOUS from the service |
| GET | `/api/trash` | | `TrashedReviewSummary[]` (`ReviewSummary` plus `deletedAt`, `purgeAt`) |
| POST | `/api/trash/:id/restore` | | `{ ok }`; 404 if not in the trash, 409 if the same review was registered again meanwhile |
| DELETE | `/api/trash/:id` | | `{ ok }` -- deletes the trashed review for good; 404 if not in the trash |
| GET | `/api/fs` | `?review=&path=<abs>` | `OpenedFile` (allowlist, §2) |
| POST | `/api/reviews/:id/threads` | `{ path, side, contentHash, body, author? }` plus `{ startLine, endLine }` (lines) or `{ start, end }` (char range, `granularity: 'chars'`) | `ResolvedThread` |
| POST | `/api/threads/:id/replies` | `{ body, author? }` | `ResolvedThread` |
| POST | `/api/threads/:id/status` | `{ status, author? }` | `ResolvedThread` |
| PATCH | `/api/comments/:id` | `{ body }` | `ResolvedThread` |
| DELETE | `/api/comments/:id` | | `{ deletedThread }` (deleting root comment deletes the thread) |
| DELETE | `/api/threads/:id` | | `{ ok }` |
| POST | `/api/reviews/:id/viewed` | `{ path, viewed, hash }` | `{ ok }` |
| POST | `/api/reviews/:id/lsp` | `LspRequest` | `LspResponse` |
| GET | `/api/reviews/:id/lsp/status` | | `LspStatus[]` |
| GET | `/api/reviews/:id/events` | | SSE: `files` (head files changed on disk: `{ paths }`), `threads` (store changed), `lsp` (`LspStatus`), heartbeat every 15s |

Files reviews: `ReviewView.features = { diff, viewed, git }` is `{ false, false, <root is git> }` (all true for diff targets), `base` is `null`, `head.label` is `working tree` (git root) or `folder`, `files` is `[]`. `/file` (diff) is `INVALID` ("files reviews have no diff; use /api/fs"); `/files/all` is the quick-open list (git: tracked + untracked-not-ignored; plain folders: a bounded walk, cap 50,000). Web components read `features`, not `target.kind`.

Static: `dist/web`, SPA fallback; the SPA route is `/r/<reviewId>`. Any other path without a file extension (outside `/api/` and `/assets/`) gets `index.html` with status 404, so the SPA shows its styled not-found page; missing files keep a plain-text 404.

### 6.2 Git (`src/core/git.ts`)
All via `git` subprocesses (`execFile`, `maxBuffer` large, `-c core.quotepath=false`, NUL-separated output `-z`). Key operations: resolve rev, merge-base, `diff --name-status -z -M` + `--numstat -z` between base oid and (working tree | head oid), untracked files (`ls-files --others --exclude-standard -z`), `cat-file --batch` / `show <oid>:<path>` for old content, binary detection (numstat `-`, or NUL byte in first 8KB), *generated* detection (`.gitattributes` `linguist-generated`, first 1KB contains `Code generated` + `DO NOT EDIT`, well-known names: `go.sum`, `*.pb.go`, `pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `*.min.js`). Generated files are collapsed (not auto-opened, not counted as unviewed) but viewable.

### 6.3 File watching
Per head root with an open SSE client: `fs.watch(root, { recursive: true })`, ignoring `.git/` except `HEAD`, `index`, `refs/`; debounce 300ms; emit `files` with changed root-relative paths; also forwards to the LSP hub (`workspace/didChangeWatchedFiles`). Fallback polling if `fs.watch` throws. Non-git roots also ignore the junk list in events, and their polling fallback stats only the files the server has served (it never walks the root).

### 6.4 LSP hub (`src/lsp/`)
- `LspHub.get(headRoot, languageId)` -> lazily spawned `LspServer` (one per root+server config). Idle shutdown after 30 min without requests; restart on crash (max 3 times / 5 min, then status `error`).
- Server configs: built-ins below, overridable/extended via `~/.gutter/config.json` `{ "lsp": { "<languageId>": { "command": [...], "extensions": [...], "initializationOptions": {}, "settings": {} } } }`. A missing binary -> status `unavailable` with a message naming the command.

| languageId | command | extensions |
|---|---|---|
| go | `gopls` (also tries `$(go env GOPATH)/bin/gopls`) | .go (+ go.mod/go.work via gopls' own handling: `go.mod` languageId `go.mod`) |
| typescript / javascript (+react variants) | `typescript-language-server --stdio` | .ts .tsx .mts .cts .js .jsx .mjs .cjs |
| python | `pyright-langserver --stdio` (fallback `basedpyright-langserver`, `pylsp`) | .py |
| rust | `rust-analyzer` | .rs |
| c / cpp | `clangd` | .c .h .cc .cpp .hpp .cxx |
| java | `jdtls` | .java |
- gopls: `initializationOptions`/settings `{ semanticTokens: true, hoverKind: 'FullDocumentation', linksInHover: true, usePlaceholders: false }`; answer `workspace/configuration` from settings; answer `client/registerCapability`, `window/workDoneProgress/create`, `workspace/workspaceFolders` properly; track `$/progress` into `LspStatus` (`starting` / `indexing` with message / `ready` / `error` / `unavailable`).
- Document sync (full sync, `TextDocumentSyncKind.Full` sent regardless): before any `textDocument/*` request for a URI, the hub ensures it is opened (disk content, or the client's latest unsaved content). Client sends unsaved edits with `LspRequest.method = 'gutter/didChange'` `{ uri, text }` (debounced) and `gutter/didClose`. Disk changes from the watcher -> `didChange` for open docs not dirty in any client, plus `didChangeWatchedFiles`.
- Generic request: `LspRequest = { method, params, languageId? }`. Allowed methods: `textDocument/{hover,definition,declaration,typeDefinition,implementation,references,documentHighlight,documentSymbol,semanticTokens/full,semanticTokens/range,signatureHelp,foldingRange,prepareCallHierarchy,codeLens?}`, `callHierarchy/{incomingCalls,outgoingCalls}`, `workspace/symbol` (fan out to all running servers of the root, or `languageId`), plus `gutter/didChange`, `gutter/didClose`. The response also returns `semanticTokensLegend` on demand via `LspStatus.legend`.
- Every `Location`/`LocationLink` URI in a response is added to the review's read allowlist so the client can `GET /api/fs` it.
- URIs: `file://` absolute paths of the head root (or dependencies). Requests must target the head root or allowlisted files; base-side mapping is done by the client.

## 7. Web UI

```
┌─ top bar (40px): ☰ · gutter · repo · base → head · #123 ↗ · NORMAL 12:4 · [All files|One file] · 3/12 · 💬2 · ⌕ · go ts · ⚙ ┐
├─ file list (resizable, Mod+B) ─┬─ stage ──────────────────────────────────────────────┬─ comments drawer ─┤
│ filter…                        │ All files: every diff file as a card in one scroll   │ threads by file   │
│ ▾ pkg/foo                      │   or                                                 │ (toggled from the │
│    M bar.go   +12 −3  💬2 ✓     │ One file: Monaco DiffEditor / Editor for one file    │  header)          │
│    A baz.go   +40              │   (vim keys, editing, files outside the diff)        │                   │
└────────────────────────────────┴──────────────────────────────────────────────────────┴───────────────────┘

card header (32px):     ⌄ M pkg/foo/bar.go ⧉ +12 −3 ·············· ≑ 💬2 [✓ Viewed]
one-file header (30px): ‹ › M pkg/foo/bar.go ⧉ +12 −3 [Rendered|Source] ···· ≑ [✓ Viewed] ˄ ˅
```

- **Chrome** is compact so code gets the screen: top bar 40px, one-file header 30px, card header 32px, 8px between cards and around the stage; click targets stay at least 22px. Each control and fact appears once: the view switch is the top bar's `All files | One file`; viewed progress is only in the top bar (the file list's summary has the files and +/- totals); the vim mode and cursor position are in the top bar in both views (in the all-files view, the card holding the cursor). One `ViewedToggle` (pill with a check; the file list uses its compact mark, with a 22px hit area) and one status letter (A/M/D/R/U, coloured) everywhere; zero +/- counts are hidden. Clicking a card's path opens the file on its own; the one-file header's path is plain selectable text; copying the path is an always-visible icon in both headers. The LSP pill names language ids (`go`, `ts`); its popover has the server names and roots. The settings button is a gear.
- **Panels and narrow windows**: the file list and the comments drawer are resizable (drag their inner edge; at least 180 / 280px, at most half the window, and the stage keeps 480px beside the other panel; widths persist). Where the drawer would leave the stage under 480px it opens over the stage. The all-files view's diffs go inline below 1000px of stream width, so opening the drawer can switch them: the layout changes in place (`updateOptions`), with no remount, skeleton flash or lost scroll position; while a panel edge is dragged the layout waits for the drop. Below 900px of window width the file list is hidden (not saved as collapsed) and `Mod+B` shows it over the stage, taking the keyboard: `Esc`, `Mod+B` or a click outside closes it and gives the keyboard back, focus moving elsewhere closes it in place, and opening a file closes it and gives the file the keyboard (vim keys on; otherwise the view's own keys); the drawer also opens over the stage; the top bar drops the base -> head label, the progress track and the `Mod+P` hint, and the repo name truncates (below 700px the cursor position and the LSP language names go first), so nothing scrolls sideways. In headers the directory truncates first, then the +/- counts; the file name and warning badges (unsaved, changed on disk, read-only) stay. A rendered markdown file's comment rail is `min(280px, 35%)` wide, or a 24px margin when the file has no threads and the stage is narrower than about 1100px (wider, the column stays reserved so starting a comment does not move the text).
- **Layout** (`components/flow/FlowShell.svelte`): a header, the file list on the canvas, and one stage with two views. *All files* (the stream, `components/flow/`): every file of the diff as a card in one scroll, in tree order; viewed and generated files start collapsed. Each card's Monaco editor is only as tall as the visible part of the file: the card reserves the full content height, the editor sticks under the card's sticky header, and the stream's scroll position drives the editor's `scrollTop` (so a long file costs one screen of lines). Editors mount near the viewport; comments, LSP navigation, editing and saving work in them. The card holding the cursor lends its editors to the editor controller (`EditorSurface` in `lib/flow.svelte.ts`), so vim keys work across the stream: motions, `]c`/`[c`, `]f`/`[f`, `]t`, `gcc`, `Ctrl-w h/l`, `m`; scroll commands (`Ctrl-d/u/f/b/e/y`) scroll the stream and the cursor follows into the file on screen (it also follows wheel scrolling, like vim keeps the cursor in the window); `j`/`k` at the end of a file continue in the next card; `za` collapses / expands the file, `gf` switches views. There is no jump list inside the stream (`Ctrl-o` only leaves jumps made out of it). *One file* (focus): the single editor (`Main.svelte`: jump list, rendered markdown, files outside the diff). Picking a file, line or thread (tree, comments drawer, palette) stays in the stream, and so does a definition or reference in the same file; a jump to another file opens the single-file view, and Back returns to the stream where it was left. With vim keys off (or no code on screen): `j/k`, `d/u`, `gg/G`, `J/K` (file), `v` (toggle viewed), `m` (mark viewed), `x` (collapse), `i` (keyboard into the code at the cursor; an Esc that Monaco or a comment box does not use gives it back), `o`/`Enter` (open on its own); `Alt+A` switches views. Files reviews have the single-file view only. The comments drawer (`Alt+C` or the comments chip) takes the keyboard when it opens: its keys are its own (`j/k`, arrows, `Enter` jumps to the thread and gives the keyboard to its line), so no stream or vim key reaches the files behind it; `Esc` closes it and gives focus back; with vim keys on macOS, `Ctrl-w h/l/w` leave it for the code. `Alt+C` yields to Monaco's case-sensitive find toggle while an editor's find widget is open (off macOS).
- **Re-collapsing unchanged lines** (`lib/unchanged.ts`, uses the diff editor's view model): `zc` hides the expanded region at the cursor again (all of them when the cursor is on a change), `zM` all; also the fold button in a file's header and "Collapse unchanged lines here" in the context menu (the same `editors.collapseUnchanged('cursor')` in both views; disabled with a reason while "Hide unchanged lines" is off).
- **Locations picker** (`LocationsPicker.svelte`, `lib/locations.svelte.ts`): one UI for definitions, type definitions, implementations and references, whatever triggers them (keys, vim keys, palette, context menu). References open a list with a preview at once; the others ask first: one result goes straight there, several open the list, none toasts. Go to definition on the declaration itself lists its references (like VS Code). In the list arrows or `j/k` move, `gg`/`G` top / bottom, `Tab` next file, `Enter` goes there; results in the current file (an old-side cursor counts as its head file), then in the review, come first, and the selection starts past the symbol under the cursor. A result in the file being read moves the cursor in place (the all-files view stays, the one-file view adds a jump-list entry); another file opens through navigation. Monaco has no peek here: its navigation command ids (`Alt+F12`, `Mod+Shift+F12`, F1, quick outline) are re-registered to run gutter's picker and palette (`lib/editorcommands.ts`). Mod+click keeps Monaco's link underline, but the click runs the same go to definition (its handler on Monaco's link gesture is replaced).
- **Editor context menu** (`ContextMenu.svelte`, `lib/contextmenu.ts` rows, `lib/contextmenu.svelte.ts` state): replaces Monaco's (`contextmenu: false`). Right-click on code, the menu key or `Shift+F10` opens it on the editor clicked; its rows (go to definition / type definition, find references / implementations, add comment, collapse unchanged lines here, copy, copy / open GitHub permalink) take their labels, keys and availability from the action table. Actions that never apply to the review type are left out; the rest are dimmed when unavailable, with the reason in their tooltip and once under the rows. It is fixed at body level, flips and clamps to stay in the window, and takes the keys while open (arrows or `j/k`, `Enter`, `Esc`); it closes on scroll, resize, blur, a click outside or a run, and focus goes back to the editor before the action runs. Line numbers, injected text and comment boxes (view zones) keep the browser's menu. Copy copies the selection, or the cursor line when nothing is selected (like `Mod+C`); there is no Cut / Paste row (the keys work).
- **Landing (`/`)**: list of known reviews (repo, base → head as in the review header, open comment count, updated); the not-found pages share its top bar. A files review with nothing open (no root README) shows an overview card. Opening a review: `/r/<id>`; current file in the URL hash (`#f=<path>&l=<line>`), so reload/back works.
- **Files review shell** (`features.diff` false): the header shows `files` in place of `base → head`. The file list is a lazy folder tree (`/tree`, expanded folders remembered per review in `localStorage`, open-comment counts rolled up onto folders, a notice when `truncated`, filter = fuzzy over the quick-open list fetched on first keystroke). Files open as plain head-side files (`#f=<path>`, folders `#d=<path>`, which `gutter <path>` sets); LSP jumps into the root stay in the review. Header: path, `unsaved` badge, rendered/source toggle for markdown; no status letters, +/- counts, Viewed or "not in diff". The header shows no viewed progress; the landing list tags files reviews. Diff-only settings and help (viewed, change navigation, unchanged lines) are hidden; `Alt+J/K` and `]f/[f` step through files with open comments; `Alt+V`, `]u/[u`, `]c/[c` and `zR/zM` only say there is no diff.
- **Rendered markdown view** (ported from margin: `web/src/lib/render/{markdown,sourcemap}.ts`, `web/src/lib/rail.ts`, kept close to margin's for diffing; shown by `RenderedDoc.svelte`): for `.md` / `.markdown` / `.mdx` shown as a single head-side file, a document column plus a right comment rail inside one scroller. The text is the editor model's, so disk reloads re-render and keep scroll. Every anchored or changed thread on the file with a resolved `start/end` (either granularity) highlights its range (a line thread lights the whole item); cards align to their highlight (`layoutRail`, collisions stack, the active card is pinned). Orphaned threads are listed in a banner ("N comments lost their place") with their original text. Every thread shows, as in the editors; resolved ones are collapsed. Commenting: select text, then the floating "Comment" bubble or `Ctrl+Alt+C` (macOS; `Mod+Alt+C` elsewhere), opens a composer card in the rail; `selectionToSource` maps the selection to a source char range, sent as `{ start, end }` with the hash of that source (a selection that maps to no source text, or only whitespace, is refused). Disabled with a notice while the file has unsaved edits. Cards reuse the Monaco thread components (reply, resolve, edit, delete, drafts keyed by range). Keys: `j/k`, `Ctrl-d/u`, `gg/G` scroll; `]t/[t` next/previous thread. Links and images: `markdown.ts` takes a `rewriteUrl` hook; images load from `/asset`, links to files under the root navigate within the app, external links open in a new tab. A `data-gutter-path` attribute written in a document is stripped by sanitising; in-app links get it only from the hook. Dangerous HTML (scripts, `<style>`, event handlers) is sanitised.
- **Rendered vs source**: header toggle `Rendered | Source`, `Mod+Shift+V` (only for a markdown file that can switch), remembered separately for files reviews (default `rendered`) and diff reviews (default `source`). In diff reviews the rendered view shows the head (new) side; old-side threads do not appear in it and navigating to one opens the diff. Navigating by line or thread keeps the current view. In Monaco, a `chars` thread's card sits under its last line and its exact range gets an inline highlight.
- **File tree**: compressed directories, status letter (A/M/D/R/U), +/- counts, comment count, viewed toggle; generated files dimmed and collapsed under "Generated"; filter box (fuzzy). First file opens automatically.
- **Diff view**: Monaco DiffEditor; `hideUnchangedRegions` on (toggle), side-by-side by default (inline below 1000px or by toggle), ignore-whitespace toggle, word-wrap toggle; light/dark follows the system. New side editable in local mode only (an `unsaved` badge, Mod+S saves, 409 -> conflict dialog: reload or overwrite). On a disk change: clean editor reloads keeping view state; dirty editor shows a banner. Binary / too-large (> 50MB) files show a placeholder; > 5MB diff computation is skipped (new-side only, notice). Deleted file: old side only; added: new side only.
- **Comments**: hovering the line-number area shows a "+" glyph; click (or drag across lines, or select and press Ctrl+Alt+C on macOS, Mod+Alt+C elsewhere / context menu "Add comment") opens a composer as a view zone below the last line. Threads render as view zones (Svelte components mounted into the zone DOM node; height tracked with ResizeObserver). Thread: comments (author, relative time, markdown via `marked` + `DOMPurify`), reply, resolve/reopen, edit/delete own comments, collapse; resolved threads collapsed to a one-line summary ("Resolved by X"). A thread's place reads the same on its card (expanded or collapsed), in the new-comment composer and in the drawer: the lines (`L9-12`; none for a text selection in the rendered view or an outdated thread with no line left) and an `old` badge for the base side, in either diff layout. The reply box's Cancel discards the reply, like the new-comment composer's; Esc keeps the text. Deleting asks for confirmation under the comment. Changed/outdated badges. Drafts saved to `localStorage` per review+anchor and restored. The comments drawer lists all threads by file (filter: open/resolved/outdated, remembered per review; it filters only the drawer, never what editors or the rendered view show), click jumps.
- **GitHub permalinks**: the editor context menu and the palette ("Copy / Open GitHub permalink") build `https://github.com/<owner>/<repo>/blob/<sha>/<path>#L<a>-L<b>` for the selected lines (`#L<a>` for one line); path relative to the git toplevel, URL-encoded. Remote = `pickRemote` (upstream, then origin; the PR's repo for PR reviews). Commit = head oid for the new side (`HEAD` for local and files reviews), base oid for the old side. The server marks the link `exact` only if the commit is on a remote-tracking ref of that remote (PR reviews skip this: GitHub has the PR head) and, for a working-tree new side, the file equals `HEAD`. Otherwise `exact: false` with a `reason`: a file with local changes still gets a best-effort `HEAD` link (the toast offers it behind a button, "Use HEAD link anyway"); an untracked or deleted file, or a commit not on the remote, gets `url: null`. The web also refuses a new-side link while the editor has unsaved edits (the server only sees disk). Pushed-ness is as of the last fetch. Not available in the rendered markdown view (no line numbers).
- **LSP providers** (registered for every Monaco language, dispatching by model URI): hover, definition, declaration, typeDefinition, implementation, references, documentHighlight, documentSymbol (palette `@`, also Mod+Shift+O), document semantic tokens (legend from status), workspace symbols in the palette. Before returning cross-file locations, the client fetches those files (`/api/fs`) and creates Monaco models, which the locations picker previews. `registerEditorOpener` routes cross-file jumps to the app's navigation: file in the review -> diff view of it at that line (new side); otherwise -> plain file view (read-only unless under an editable head root).
- **Navigation history**: every jump (definition, reference, palette, file tree) pushes `{ file, mode, position }`, except that fast jumps within one file update the last entry and re-selecting the open file adds none (leaving the all-files view for it does, so Back returns to the one-file view first); Back/Forward via toolbar buttons, Ctrl+- / Ctrl+Shift+-, mouse buttons 3/4.
- **Action table** (`lib/actiontable.ts`): every user action once, with its label, keys (global, vim, and the all-files view's plain keys), help group and when it applies. The palette's commands, the help overlay and button titles are generated from it, and the key handlers look their keys up in it (`shortcuts.ts` the global keys, `flowkeys.ts` the all-files view's, vim's through `VIM_ACTION` in `vim/keymap.ts`; a test checks every listed key is bound), so an action has one name, one key string and one runner everywhere; `lib/commands.ts` holds what each action runs (`runAction`) and builds the context its availability is decided from. Availability: actions that never apply to the review type (diff-only actions in a files review) are hidden everywhere; actions unavailable right now are shown disabled with the reason (no file open, the rendered view, no code editor, the old side of a changed line, a language server reported unavailable or none configured for the file (the review view's `lspFiles`, the server's own matching rule), the rendered toggle in the all-files view), and the vim keys for them toast the same reason. A language server that is starting, indexing or stopped after idle counts as available: the request starts it.
- **Overlays and popovers** (`lib/overlay.ts`): the palette, help, locations picker, conflict dialog and context menu do not stack (Mod+P does nothing while one is open). A close that does not navigate (Esc, a backdrop click, `q`) gives focus back to where the overlay was opened from (the context menu: its editor); opened from the page, focus goes into the code only where a landing from the page would (not in the all-files view with vim keys off) (`trackOverlayFocus`); a navigating close leaves focus to the navigation. Backdrops close on a click that starts and ends on them. The settings, language-server and comment `⋯` popovers take focus on open (Up/Down or `j/k` move through their rows), Esc returns it to their button, and they close on a click outside or when focus moves out (Mod+P opens the palette from one). The conflict dialog focuses Cancel and keeps Tab inside.
- **Palette (Mod+P)**: files (review files first, in the file list's order, then all files), `@` symbols in current file, `#` workspace symbols (LSP), `:` go to line, `>` commands (the action table; setting toggles show on / off, disabled ones show their reason and Enter only repeats it). `:N`, `@` and a `#` symbol in the file being read move the cursor in place like a definition (the all-files view stays; a jump-list entry, so `Ctrl-o` returns); a `#` symbol in another file opens it.
- **Shortcuts**: Alt+J / Alt+K next/prev file; F7 / Shift+F7 next/prev change, across files like `]c`/`[c`; Alt+V toggle viewed (and go to next unviewed); Alt+C comments drawer; Ctrl+Alt+C comment on macOS (Chrome takes Cmd+Opt+C for DevTools), Mod+Alt+C elsewhere; Mod+P palette; Mod+B file list; F12 / Mod+click definition; Shift+F12 references; Mod+F12 implementations (the F12 keys work without the editor focused); Mod+Shift+O symbol in file; `?` help overlay (when not typing). Vim keys (on by default; View settings or the palette turn them off): NORMAL / INSERT / VISUAL (NORMAL keeps editors read-only; `i` edits), motions with counts, `/ n N * #`, `]c`/`[c` across files, `]f`/`[f`, `]u`/`[u`, `m`/`M`, `]t`/`[t`, `gcc`/`gc`, `gd gy gi gr K`, `zR`/`zM` (expand / collapse all unchanged lines), a jump list on `Ctrl-o`/`Ctrl-i` (`Ctrl-i` macOS only), `Ctrl-w h/l/w` and `Ctrl-d/u/f/b/e/y` scrolling (these Ctrl keys are macOS only: on other platforms the browser or OS keeps them, and Ctrl-w closes the tab), `:N :w :wq :x :q`; full list in the help overlay. Each of these has one meaning whatever triggers it (keys, vim keys, all-files-view keys, header arrows, palette): every next / previous file lands on the file's first change on the first visit in a page load and restores the view on a revisit; `m` marks viewed and moves on, never un-views; `v` / Alt+V un-views a viewed file in place and marks an unviewed one and moves on; the viewed checkboxes and the file list's `v` toggle in place. Whether a landing takes the keyboard is decided once, at the trigger (the palette counts where it was opened from): from the code it does; from the page it does except in the all-files view with vim keys off, where the view's plain keys need it (an editable file would type them); from elsewhere (file list, drawer) it does not. A landing without the keyboard marks the cursor line (one mark, gone once the cursor or the keyboard moves), and in the all-files view leaves a collapsed card collapsed; a step that reaches no change (binary, rename only, a revisit) still scrolls to the card and makes it the keys' file. File steps and change steps run one after another, so a fast `J` or `]c` starts where the previous step landed; a held `J` queues at most one step. In the all-files view F7 / `]c` also start from a card without code on screen (collapsed, binary). Mod+S and `:w` both say what was saved. The help follows the vim setting: vim keys and a "Vim motions" group only while they are on; with them off, the all-files view's plain keys get their own column.
- **LSP status**: pill in the top bar; when a provider is invoked while indexing / unavailable, show a transient notice instead of silently doing nothing.

## 8. CLI (`gutter`)

```
gutter [target] [--no-open] [--port N]   open the UI for a review (starts the server in the foreground if none)
       target: (none) | <rev> | <a>..<b> | <a>...<b> | pr <n|url> | <github PR url> | <path>
       a single target word that is an existing path is a files target (`./x`, `/x`, `.`, `..` always mean a path; a word that is
       both a path and a revision is AMBIGUOUS, exit 3: use `./name`); `gutter <path>` opens the UI at that file (#f=) or folder (#d=)
       --root <dir>   files root for a path target (on gutter, comments, add); errors without a path target or with --review
gutter serve [--port 4488]
gutter reviews [--json]                  known reviews
gutter reviews rm <id>                   move a review to the trash and remove its managed worktree
gutter reviews trash [--json]            deleted reviews, with when each is purged for good
gutter reviews restore <id>              bring a review back from the trash (CONFLICT if its target was opened again since)
gutter reviews purge <id>                delete a trashed review for good, now
gutter comments [target] [--all] [--json]   threads with file:line and code context (agent view)
gutter comments <path>|. [--root D]      a files target: that root's files review filtered to the file/folder; never creates a record
                                         (none covers it: exit 2, "No files review covers <path>; open one with `gutter <path>`")
gutter add <path>:<line>[-<line>] -m <body> [--side old] [target]   target `.`/path: comment in the files review (creates it if needed; an existing files review nearer the commented file wins; a refused add leaves no new review behind)
gutter reply <thread-id> -m <body>       (-m - reads stdin)
gutter resolve <thread-id> [-m <body>] / gutter reopen <thread-id>
gutter edit <comment-id> -m <body> / gutter rm <thread-id|comment-id>
gutter worktrees [--prune]               managed worktrees
gutter guide                             agent guide (docs/AGENT_GUIDE.md)
```
- Every command that resolves a files target prints `gutter: files review: <root>` on stderr.
- `comments --json` gains `filter` (`<path>` or `null`) and, for char-precise threads, `quote`; the human view prints `on: "<quote>"` under the thread header and, for files reviews, the header `<root> -- files review` with no base/head or "not in diff" notes. `--side old` in a files review is `INVALID`.
- `add` without a files target refuses a file that is not in the review's diff (exit 1): `foo.md is not in local changes; to comment on the file as-is, add \`.\` (files review): gutter add foo.md:3 -m ... .` (the web UI still allows non-diff comments in diff reviews).

CLI works without a running server (reads/writes the store directly; locks make it safe). Ids accept unique prefixes. Exit codes: 0 ok, 1 usage/validation, 2 not found, 3 conflict/ambiguous.

## 9. Code layout

```
src/shared/types.ts     API + store types (imported by server and web)
src/core/               roots.ts (files root finding), tree.ts (lazy directory listing), git.ts, targets.ts, review.ts (ReviewService), github.ts, worktrees.ts,
                        store.ts, anchor.ts, diff.ts, text.ts (ported from margin), comments.ts, config.ts, paths.ts
src/lsp/                hub.ts, server.ts (one LSP process), configs.ts, documents.ts, status.ts
src/server/             index.ts, http.ts, api.ts, events.ts, watch.ts, static.ts
src/cli/                index.ts + commands
web/src/                App.svelte, lib/ (api, monaco setup, lsp providers, navigation, drafts), components/
web/src/lib/vim/        keymap, motions, hunks, stops, windows, ex, focus (pure + tested); mode, commands, view, search, review, dispatch
```

## 10. Testing

- vitest. Core: real temp git repos (no mocking git). Anchoring: margin's tests ported. LSP: integration tests against real `gopls` on a fixture Go module in `fixtures/go-sample` (skipped with a message if gopls is missing). Server: HTTP tests on an ephemeral port. Web: pure logic modules (tree building, navigation history, line mapping) unit-tested.
- Manual/agent E2E in a browser against this repo and a real Go repo.
