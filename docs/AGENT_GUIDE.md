# gutter -- guide for AI agents

gutter is a local code-review tool: a human reviews a git diff (local changes, a branch, a range or a GitHub PR) in the browser and leaves comment threads on lines. It can also review plain files and folders with no diff (see "Files reviews"). Threads live in gutter's store (`~/.gutter`, or `$GUTTER_HOME`), never in the repo. You read them with the CLI, change the code with your normal tools, and reply/resolve with the CLI. No server is needed for any of this.

Set `GUTTER_AUTHOR` (e.g. `export GUTTER_AUTHOR=claude`) so your replies are attributed to you.

## Address review comments

1. **Read** the open threads, with the code they are on:
   ```
   gutter comments                  # review of local changes (working tree vs HEAD) in the current repo
   gutter comments main             # review of `gutter main` (your branch vs its merge base with main)
   gutter comments pr 123           # review of a PR
   gutter comments --review 1a2b3c  # any review by id prefix (ids: `gutter reviews`)
   ```
   Use the same target the human reviewed. If unsure, run `gutter reviews` and pick by title/repo.
2. **Edit** the files to address each thread (normal file edits in the repo).
3. **Reply** to explain what you changed, or to ask a question:
   ```
   gutter reply t_8f2k3a -m "Switched to a constant; see greeting.go."
   ```
4. **Resolve** threads you fully addressed (optionally with the closing reply in one step):
   ```
   gutter resolve t_8f2k3a -m "Done: extracted helper."
   ```
   Leave a thread open when you need the human's input; reply with the question instead.
5. Re-run `gutter comments` to check what is left.

Do not resolve threads you did not address. Do not delete or edit other people's comments.

## Reading `gutter comments`

```
Review 1a2b3c4d5e6f7a8b: Local changes vs HEAD
  base: HEAD (3f2a1bc)   head: working tree
  repo: /home/me/src/app
  2 open, 1 resolved (1 resolved not shown; --all includes them)

━━ t_8f2k3a · open · cmd/app/main.go:42-43
   new side: the file in your working tree
    39 │ func run() error {
    40 │ 	cfg := load()
    41 │
  > 42 │ 	if err := serve(cfg); err != nil {
  > 43 │ 		return err
    44 │ 	}
    45 │ 	return nil
   chloe · 2h ago · c_ab12cd
     Wrap this error with context?
```

- `━━ <thread-id> · <status> · <path>:<lines>`: paths are relative to the repo root. Line numbers are the *current* lines in the head version (for local reviews: your working tree), already adjusted for edits made since the comment.
- `>` marks the commented lines; the others are 3 lines of context. Lines are shown exactly (tabs included) after `│ `.
- **new side** = the head version (what you edit). **OLD side** = the base version: the comment is about code that was removed or replaced; the line numbers refer to the base file (`git show <base>:<path>`), not your working tree.
- **The commented code changed since the comment was made. It was:** -- you (or someone) already edited these lines; the old text follows with `- ` prefixes, then the current code. Check whether the edit addressed the comment.
- **OUTDATED** -- the commented code no longer exists; the original text is shown with `- ` prefixes and the approximate old line. Address it based on the original text, or reply that it no longer applies.
- `file is no longer part of the diff` -- the file has no changes versus base anymore.
- Each comment: `author · time · comment-id`, then its markdown body indented.
- For PR and range reviews the head is a read-only checkout (`head files: ...`); make the changes in your own clone/branch instead, then push.

`gutter comments --json` gives the same data as JSON:
```
{ review: { id, title, target, repoRoot, headRoot, editable, base, head },
  counts: { open, resolved },
  threads: [ { id, status, state: "anchored"|"changed"|"orphaned", path, side: "new"|"old",
               startLine, endLine, nearLine, inDiff,
               code: [ { line, text, commented } ] | null,   // current code with context; null when orphaned
               originalText,                                   // the commented lines when the comment was made
               comments: [ { id, author, body, createdAt, updatedAt? } ] } ] }
```
When no review matches the target, `review` is `null`, and `otherReviews: [ { id, title, target, openThreads } ]` lists the reviews of the same repository (any worktree of it); pick one with `--review <id>`.

## Adding comments

```
gutter add cmd/app/main.go:42 -m "body"              # one line (new side, local-changes review)
gutter add cmd/app/main.go:42-48 -m "body" main      # a line range, in the `gutter main` review
gutter add main.go:10 --side old -m "body"           # on the base version's line 10
```
Paths may be relative to the current directory or to the repo root. Bodies are markdown; `-m -` reads the body from stdin (use it for multi-line bodies; stdin is never read otherwise, so nothing hangs):
```
printf 'Line one\n\nLine two\n' | gutter reply t_8f2k3a -m -
```

## Files reviews

`gutter <path>` reviews a file or folder as it is, with no diff (git optional). Use `gutter comments <path>` for these; the human reviewed with `gutter <path>`.

```
gutter comments .                    # all threads of the files review covering the cwd
gutter comments docs/plan.md         # only threads on that file (a folder: everything under it)
gutter add docs/plan.md:12 -m "..." .      # comment on a line of a file in the files review
gutter reply|resolve ...             # unchanged: thread ids work across reviews
```

- Every command that resolves a files target prints the review root on stderr: `gutter: files review: /home/me/notes`. Check it: that is where your comments went.
- Root: in a git repo, the nearest existing files review covering the path inside the repo, else the repo. Outside git, the nearest existing files review covering the path, else its folder (a lone file: its parent folder). `--root <dir>` forces it (the path must be inside; not combinable with `--review`). `/`, `$HOME` and any folder containing `$HOME` are refused as roots.
- `gutter comments <path>` never creates a review: with none covering the path it exits 2 (`No files review covers <path>; open one with ...`). `gutter add ... <path>` creates it if needed; an existing files review nearer the commented file than `<path>`'s root takes the comment. A refused `add` creates no review.
- A non-git files review above a git repo can hold comments on the repo's files, but a path inside the repo resolves to the repo's own review. When `comments` or `add` notices such an outer review, it names it and the `--root <outer>` to pass to see or add to its threads.
- Output has no base/head, side or "not in diff" notes. The header is `Review <id>: <root> -- files review`; when you passed a file or folder, `showing threads under: <path>`. In `--json` that is `filter` (`null` for the whole root).
- Files reviews have no old side: `--side old` is an error. Paths are relative to the cwd or the root.
- If `add` (no target) says `<file> is not in local changes; to comment on the file as-is, add \`.\``, the file has no diff: re-run with `.` appended to comment in the files review instead.
- Threads made by selecting text in the rendered markdown view cover an exact character range, not whole lines. They show `on: "<quoted text>"` under the line span (`quote` in `--json`); address that text, not the whole line.

## Other commands

| Command | Purpose |
|---|---|
| `gutter reviews [--json]` | known reviews (id, title, repo, open/resolved counts) |
| `gutter reviews rm <review-id>` | move a review to the trash (only when asked to); its threads stay restorable with `gutter reviews restore <review-id>` until `trashRetentionDays` pass (default 7). `gutter reviews trash` lists the trash; `gutter reviews purge <review-id>` deletes one for good |
| `gutter reopen <thread-id>` | reopen a resolved thread |
| `gutter edit <comment-id> -m <body>` | replace a comment's body |
| `gutter rm <thread-id\|comment-id>` | delete a thread, or one comment (deleting a thread's first comment deletes the thread) |
| `gutter [target] [--no-open]` | open the review UI in the browser (for humans; starts a server if none runs); target may be a path (files review) |
| `gutter worktrees [--prune]` | managed read-only checkouts used for range/PR heads |

Ids: any unique prefix works, with or without `t_` / `c_`. `--json` works on comment commands (`add`, `reply`, `resolve`, `reopen`, `edit` print the resulting thread).

Exit codes: 0 ok, 1 usage/validation error, 2 not found, 3 conflict or ambiguous id. Errors go to stderr as `gutter: <message>`.
