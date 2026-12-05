# gutter

Review git diffs and GitHub PRs locally in the browser, with inline comment threads and IDE-grade code navigation (go to definition, references, hover, implementations, symbols) powered by language servers. Also reviews plain files and folders (git optional), with a rendered markdown view you can comment on.

Everything runs on your machine: a small local server (127.0.0.1 only) plus a CLI. Comments live in `~/.gutter`, never in your repo.

## Install

Requires Node >= 22 and git. For PRs: the [GitHub CLI](https://cli.github.com) (`gh auth login`). For Go navigation: `gopls` (`go install golang.org/x/tools/gopls@latest`).

```sh
git clone <this repo> gutter && cd gutter
corepack pnpm install && corepack pnpm build
pnpm add -g "$PWD"        # or: npm install -g .
```

## Usage

```sh
gutter                    # local changes: working tree + index + untracked files vs HEAD (editable)
gutter main               # your branch vs its merge base with main, plus uncommitted changes
gutter a..b               # commit range (head checked out read-only in a managed worktree)
gutter a...b              # same, diffed against merge-base(a, b)
gutter pr 123             # a PR of the current repo's GitHub remote (upstream, then origin)
gutter https://github.com/owner/repo/pull/123   # any PR; clones the repo (blobless) if needed
gutter docs/plan.md       # files review: a file or folder as it is, no diff (git optional); `./main` if a revision has the same name
gutter . --root ~/notes   # files review rooted at ~/notes instead of the default root
```

A path opens a **files review** rooted at its git repo (or an existing files review of a folder inside the repo); outside git, at an existing files review covering it, else its folder (`/`, your home directory and folders containing it are refused). `gutter` prints the root on stderr. A lazy folder tree replaces the diff file list (git-ignored files are hidden in git roots; hidden and junk folders such as `node_modules` in plain folders). Markdown files open in a rendered view with a comment rail: select text and comment on that exact range. `Mod+Shift+V` toggles rendered / source (rendered is the default in files reviews, source in diff reviews).

`gutter` registers the review, reuses a running server or starts one in the foreground (port 4488, or the next free one), and opens `http://127.0.0.1:<port>/r/<review-id>`. `--no-open` only prints the URL; `--port` picks the port; `gutter serve` just runs the server. Ctrl-C stops the server and its language servers.

The home page (`/`) can also add a review (paste a PR URL or a path), delete reviews in bulk (with Undo) and restore or purge them from its Trash section.

In the UI press `?` for the keyboard shortcuts (file navigation, viewed state, comments, go to definition / references, palette), including vim keys (on by default; turn off in the View settings menu).

### Comments from the CLI (and for AI agents)

```sh
gutter comments [target] [--all] [--json]      # open threads with file:line and the code they are on
gutter comments <path>|. [--root D]            # a files review, filtered to that file or folder (never creates a review)
gutter add <path>:<line>[-<line>] -m "..." [--side old] [target]   # target `.` or a path: comment in the files review
gutter reply <thread-id> -m "..."              # -m - reads stdin
gutter resolve <thread-id> [-m "..."]
gutter reopen <thread-id>
gutter edit <comment-id> -m "..."
gutter rm <thread-id|comment-id>
gutter reviews [--json]                        # known reviews
gutter reviews rm <review-id>                  # move a review to the trash (and remove its managed worktree)
gutter reviews trash [--json]                  # deleted reviews and when they are purged for good
gutter reviews restore <review-id>             # bring one back from the trash, comments included
gutter reviews purge <review-id>               # delete one in the trash for good, now
gutter worktrees [--prune]                     # managed worktrees; --prune removes ones whose review is gone
gutter guide                                   # guide for AI agents (docs/AGENT_GUIDE.md)
```

These work without a running server; the UI updates live when the CLI changes comments. Ids accept unique prefixes. Author: `--author`, else `$GUTTER_AUTHOR`, else `git config user.name`, else `$USER`. Exit codes: 0 ok, 1 usage/validation, 2 not found, 3 conflict/ambiguous.

To have an agent address review feedback, tell it: *"Run `gutter guide`, then address the open comments from `gutter comments`."*

## Configuration

| | |
|---|---|
| `GUTTER_HOME` | state directory (default `~/.gutter`): reviews, snapshots, managed worktrees, PR clones, `server.json` |
| `GUTTER_AUTHOR` | default comment author |
| `~/.gutter/config.json` | language server overrides: `{ "lsp": { "<languageId>": { "command": [...], "extensions": [...], "initializationOptions": {}, "settings": {} } } }` |
| `GUTTER_LOG_REQUESTS=1` | log HTTP requests |
| `GUTTER_LSP_LOG=1` | log language server activity to stderr |

### Example: Go build tags, go.work

gopls only navigates files included by the current build configuration. For files behind build tags (e.g. `//go:build integration`), gutter shows a hint; add the tags in `~/.gutter/config.json`:

```json
{ "lsp": { "go": { "settings": { "gopls": { "buildFlags": ["-tags=integration"] } } } } }
```

Multi-module repos: gopls navigates within each module out of the box; cross-module references need a `go.work` at the repo root. Note that PR / range reviews run in a managed worktree, which does not contain an untracked (gitignored) `go.work`.

## Troubleshooting

- **LSP pill says "unavailable"**: the language server binary was not found on the server's PATH. Install it, or point `lsp.<id>.command` in `~/.gutter/config.json` at it. Start `gutter` from a shell that has your usual PATH.
- **Navigation is disabled on the left (old) side**: old-side navigation works on unchanged lines only (they are mapped to the new side), so on a changed line it is disabled with that reason.
- **Stale UI after upgrading gutter**: stop the running server (Ctrl-C in its terminal, or `kill $(jq .pid ~/.gutter/server.json)`) and run `gutter` again.

## Development

```sh
corepack pnpm test             # vitest (real git repos in temp dirs; gopls tests skip if it is missing)
corepack pnpm check            # tsc + svelte-check
corepack pnpm dev              # Vite dev server for the web UI (proxies /api to GUTTER_API_PORT, default 4488)
```

See `docs/DESIGN.md` for the architecture.
