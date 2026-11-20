# GitHub permalink (open / copy) -- design

## Intent
Right-click in the editor -> "Open GitHub permalink" / "Copy GitHub permalink" for the selected lines, to share a code location without leaving the review.

## Goals / non-goals / anti-goals
- Goals: works on both diff sides and in files reviews; link is a `blob/<sha>/<path>#L<a>-L<b>` URL; also in the command palette.
- Non-goals: rendered markdown view (no line numbers); posting anything to GitHub.
- Anti-goal: a link that silently points at the wrong line or 404s. When the link cannot be exact, say so.

## Approaches
- **A (chosen):** server builds the link (`GET /api/reviews/:id/permalink`), checking git state. Reuses `remoteUrls` / `pickRemote`; testable on real temp repos.
- B: web builds it from oids + remote added to `ReviewView`. Rejected: cannot cheaply tell modified / unpushed, so it would give wrong links.
- C: always link `HEAD`, no checks. Rejected: silently wrong.

## Design
`GET /api/reviews/:id/permalink?path=&side=&startLine=&endLine=` -> `{ url: string | null, exact: boolean, reason?: string }`.

- Commit: new side = head oid (`HEAD` for local and files reviews); old side = base oid. Path relative to the git toplevel. Remote = `pickRemote` (upstream, then origin).
- **Exact** when both hold:
  - the file is unmodified vs `HEAD` (new-side links in local and files reviews only);
  - the commit is on a remote-tracking ref of the picked remote (PR heads and bases skip this: always on GitHub). Based on the last fetch.
- **Not exact** (`exact: false`, `reason` set):
  - modified file or unpushed head: `url` is a best-effort `HEAD` link when the file exists at a pushed `HEAD`;
  - untracked file, unpushed `HEAD`, or deleted file: `url: null`.
- No GitHub remote, or a non-git folder: `UNAVAILABLE` with a message.
- Web: two context-menu actions beside "Add Comment" using the selected lines, and two palette commands using the cursor/selection. Exact: act at once. Not exact: error toast "No exact permalink: <reason>", with a "Use HEAD link anyway (lines may differ)" button when `url` is set. Toasts gain an optional action button.

## Tests / docs
- Core tests on real temp repos: fake `github.com` remote URL plus a hand-made remote-tracking ref (no network). Cases: exact, modified, untracked, unpushed, old side, deleted, no remote, non-git folder, PR.
- Update the HTTP API table and Web UI section of `docs/DESIGN.md`.

## Left to the builder
Exact menu placement and ordering, palette command ids, error-code mapping for `UNAVAILABLE`.
