# Vim Navigation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Vim-style keyboard navigation for reviewing diffs in gutter -- lines, hunks (across files), files, comment threads, diff sides, sidebar -- on by default, with a minimal NORMAL/INSERT/VISUAL mode so editable local reviews stay safe.

**Architecture:** A custom navigation layer (no `monaco-vim`). Pure modules under `web/src/lib/vim/` (`keymap`, `motions`, `hunks`, `stops`, `windows`, `ex`, `focus`) hold the key-sequence state machine, cursor motions, hunk/thread stepping, pane and focus rules, and are unit-tested. A thin dispatcher hooks into the existing capture-phase handler in `web/src/lib/shortcuts.ts` and drives Monaco and gutter actions. NORMAL mode is enforced by making the main editors Monaco-`readOnly` (plus a block cursor), so nothing can type into a file outside INSERT.

**Tech Stack:** Svelte 5 runes, Monaco 0.57 (`monaco-editor/editor` ESM entry), vitest, TypeScript.

**Spec:** this document, "Part 1 -- Design" (brainstorming outcome with the partner's answers and two review rounds folded in).

---

## Part 1 -- Design

### 1.1 Intent

gutter exists to read code under review quickly. Vim users want to move through a review without the mouse: line motions, hunk to hunk (`]c` like vimdiff) and file to file, comment threads, old/new sides, LSP jumps with a jump list. The request is navigation; editing stays Monaco's normal editing, entered explicitly with `i`.

### 1.2 Goals / non-goals / anti-goals

- **Goals:** curated vim motions with counts; review navigation (`]c [c ]f [f ]u [u ]t [t m M`); side and sidebar focus (`Ctrl-w`); LSP (`gd gy gi gr K`) and a jump list (`Ctrl-o Ctrl-i`); visual selection for `gc` (comment) and `y` (copy); `/ n N * #`; `:N :w :wq :x :q`; showcmd + mode chip; on by default with an off switch.
- **Non-goals:** vim editing (operators + motions, registers, `.`, text objects, macros), `f/t`, `%`, marks, user keymaps, j/k inside the peek references tree, `grr`/`gri`.
- **Anti-goals:** a stray key edits a file in NORMAL; vim steals a shortcut that already works (Alt+J/K/V, F7, Mod+P/K, Mod+B, Mod+F, Mod+S, Ctrl+G, Ctrl+-, Mod+Alt+C / Ctrl+Alt+C, F12 family, Mod+Shift+O / Ctrl+Shift+O, `?`); Esc discards a comment draft; keys typed into the composer, palette, filter or find box are read as vim.

### 1.3 Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| **A. Custom navigation layer** | No dependency, works on Monaco 0.57, one place for every context (editor, body, placeholder views, tree). Curated motion set, no vim editing. | **Picked.** |
| B. `monaco-vim` 0.4.4 + gutter commands via `Vim.defineAction` | Real vim, but broken on Monaco >= 0.56 (deep imports `monaco-editor/esm/vs/...` resolve to `esm/vs/esm/vs/...`; fix PR #172 unmerged; #175 `ShiftCommand` arity), `@ts-nocheck` CodeMirror port, 3 instances per diff, still needs our layer for tree/body, conflicts with `?`, `:`, comment inputs. | Rejected for now. |
| C. A now, `monaco-vim` later for editable editors | Same cost as A today. | Kept possible: `vim/mode.svelte.ts` and `applyEditability` are the seams where monaco-vim could later own NORMAL in editable editors. |

### 1.4 Modes

| Mode | Where | Typing | Cursor | Chip |
|---|---|---|---|---|
| NORMAL | every main editor (diff original, diff modified, plain code editor) | blocked: Monaco `readOnly`; unmapped printable keys swallowed | block | `NORMAL` |
| INSERT | only editors whose model is editable (local review new side, plain files under an editable head root) | Monaco as today | line | `INSERT` |
| VISUAL / V-LINE | any main editor | blocked | block | `VISUAL` / `V-LINE` |

- One global mode (`vim.mode`). Peek-preview and other Monaco-internal editors are never vim editors.
- **Mode becomes NORMAL when:** a different file is shown; vim is toggled; focus moves into a comment zone (composer, reply, edit box); focus enters a main editor from a *different* main editor or from another element of the page (sidebar, palette, toolbar). **Mode is kept when:** the window regains focus (alt-tab back from a terminal: `relatedTarget === null`); focus returns from the same editor's widgets (find, peek, rename, hover). Decision table: `modeAfterFocus` in `vim/focus.ts`.
- **Entering VISUAL without `v`:** a non-empty selection made by mouse or keyboard (`source === 'mouse' | 'keyboard'`, e.g. drag, Shift+arrows, Cmd+A) in NORMAL enters VISUAL, so `y` and `gc` work on it. Selections set by vim itself (`source === 'vim'`) or by Monaco APIs (find matches) never change the mode.
- **Leaving VISUAL:** `v`/`V` toggles, Esc, `y`, `gc`, or a mouse/keyboard selection change that empties the selection. vim's own `setSelection(..., 'vim')` never leaves VISUAL.
- NORMAL in an editable editor: `readOnlyMessage` is `NORMAL mode -- press i to edit` (Monaco shows it when Enter/Backspace/paste reach the editor). Read-only editors keep today's message.
- **Undo/redo in NORMAL/VISUAL on editable files:** `u`, `Ctrl-r`, and also Mod+Z / Mod+Shift+Z (and Ctrl+Y off macOS) call `model.undo()` / `model.redo()` directly, since Monaco's own commands refuse `readOnly` editors. `u` / `Ctrl-r` toast `Undid N change(s)` / `Redid N change(s)` or `Already at oldest change` / `Already at newest change`; the Mod chords stay quiet.
- `Mod+S` saves in every mode (handled before vim; `editors.save()` checks the model's editability).
- `i a I A o O` in a read-only editor: no mode change, toast `Read-only file` (throttled).
- Editing keys in NORMAL/VISUAL (`x X r R d D c C s S J`): toast `Editing keys are not mapped -- press i to insert`; `p P`: `Paste: press i, then Cmd+V` (`Ctrl+V` off macOS); in read-only editors `Read-only file`. All hint toasts throttled to one per 5 s.
- **Onboarding:** the first time per page load that typing is blocked in an editable editor (a swallowed printable or hint key in NORMAL), toast `Vim keys on -- i to edit, ? for keys` instead of the hint.

### 1.5 Esc rules (in order)

1. A pending key sequence (`g`, `]`, `3`, `Ctrl-w`): cancel it, consume Esc (capture phase).
2. Otherwise Esc is not consumed in the capture phase. Monaco closes an open widget (suggest, find, peek, hover, parameter hints) or cancels a selection / secondary cursors; Monaco calls `stopPropagation` on keys it handles. **Closing a widget keeps the current mode** (vim-like: the widget consumed the Esc); the focus rule "return from the same editor's widget" keeps it too.
3. A bubble-phase `window` keydown listener sees only Esc nobody stopped (no `defaultPrevented` check: the Firefox/Safari textarea path calls `preventDefault` on every Esc): INSERT -> NORMAL; VISUAL/V-LINE -> collapse to the cursor, NORMAL.
4. Accepted quirk: INSERT with a selection needs two Esc (Monaco's `cancelSelection` takes the first).
- Composer / reply / edit box: vim fully off while it has focus. Today's Composer Esc never discards text (untouched -> closes; otherwise blurs and returns focus to the editor keeping the draft); focus entering the zone already set NORMAL, so the editor comes back in NORMAL. `Mod+Enter` submits (exists).

### 1.6 Contexts and key normalization

The vim dispatcher runs inside `handle()` in `shortcuts.ts` **after** every existing branch, including `?` (moved above the vim call), and after the overlay and foreign-input checks -- except a small `/`-search hook that runs before the foreign-input check (1.9). Palette, help, conflict dialog, composer, filter box, find input and peek editors are untouched.

| Focus | Context | Editor |
|---|---|---|
| A main editor's text input | `normal` / `visual` from `vim.mode`; INSERT -> vim does nothing (Esc via 1.5) | that editor |
| `document.body`, or the main-area root `[data-vim-pane="main"]` itself, with `workspace.view.kind` in `diff`, `single`, `placeholder`, `error` | `normal` | `editors.activeEditor()` for `diff`/`single` (focused before an editor command), else `null` |
| File tree list `[data-vim-pane="tree"]` | `tree`: only `Ctrl-w` sequences | `null` |
| Anything else (buttons in thread zones, toolbar, menus) | -- | -- |

Editor commands need an editor and are swallowed without one; review-level commands (`]c [c ]f [f ]u [u m M ]t [t`, `:`, `Ctrl-o/i`, `Ctrl-w`, `zR zM`) work with `editor === null` (binary/too-large placeholders, load errors, body focus).

`normalizeKey(e, mac)`:
- `isComposing` or `keyCode === 229` (IME) -> null; Meta -> null; `Escape` -> `Escape`.
- Ctrl+Alt: macOS -> null (Ctrl+Alt+C is the comment action); elsewhere AltGr -> plain `e.key` only when it is not an ASCII letter, else null.
- Ctrl without Alt: Shift -> null (Ctrl+Shift+O outline etc.); ASCII letter -> `<C-x>` lowercased; else null.
- Alt without Ctrl: printable `e.key` (Option-symbol layouts, e.g. German macOS `]` = Option+6; Alt+J/K/V were matched earlier).
- Plain printable (incl. Shift) -> `e.key`; named keys (arrows, F-keys, Enter, Tab, Backspace, Page*) -> null, so Monaco gets them.

Key repeat: only bindings flagged `repeat` run on auto-repeat (motions, scrolls, `n N`, `u`, `Ctrl-r`, `]c [c ]f [f ]t [t`); other repeated keys are swallowed silently (a held `c` after `]c` shows nothing).

### 1.7 Keymap (NORMAL unless noted; `{N}` = optional count, default 1)

| Keys | Action | Notes |
|---|---|---|
| `{N}h` `{N}l` | left / right within the line | |
| `{N}j` `{N}k` | down / up | NORMAL: by view line (Monaco `cursorMove wrappedLine`), so hidden unchanged regions are skipped like folds. VISUAL: by model line |
| `{N}w` `{N}b` `{N}e` | next word start / previous word start / end of word | vim word classes; `w` crosses line ends, stops on empty lines; `e` lands on the last char |
| `0` `^` `{N}$` | column 1 / first non-blank / last char (`N$`: N-1 lines down) | `0` is a motion only without a pending count |
| `{N}{` `{N}}` | previous / next empty line | |
| `gg` `G` `{N}gg` `{N}G` | first / last / line N | jump list |
| `{N}Ctrl-d` `{N}Ctrl-u` | half page down / up | **macOS only** |
| `{N}Ctrl-f` `{N}Ctrl-b` | page down / up | **macOS only** |
| `{N}Ctrl-e` `{N}Ctrl-y` | scroll one line, cursor stays | **macOS only** |
| `H` `M` `L` | viewport top / middle / bottom | |
| `zz` `zt` `zb` | cursor line to center / top / bottom | |
| `zR` `zM` | show all unchanged regions / hide them | toggles the persisted `hideUnchanged` setting |
| `/` | find (Monaco find widget) | Enter accepts: widget closes, cursor on the match start, NORMAL, jump list; Esc cancels and restores the cursor |
| `{N}n` `{N}N` | next / previous match | re-shows the find bar without taking focus (Esc hides it); jump list |
| `{N}*` `{N}#` | next / previous occurrence of the word under the cursor | jump list |
| `:` | palette in `:` mode | `:N`, `:N:C` (jump list), `:w`, `:wq`, `:x` save; `:q` toasts `Nothing to quit -- close the tab` |
| `{N}]c` `{N}[c` | next / previous change | crosses files (1.8); no jump-list entry within a file |
| `{N}]f` `{N}[f` | next / previous file | same order and generated rule as Alt+J/K, no wrap; first visit lands on the first hunk, revisits restore the view |
| `{N}]u` `{N}[u` | next / previous unviewed file | wraps; landing as `]f` |
| `m` | mark viewed (never un-views) and go to the next unviewed file | on an already viewed file: just advance; landing as `]f` |
| `M` | mark unviewed (no advance) | Alt+V stays a toggle |
| `{N}]t` `{N}[t` | next / previous comment thread in this file (active side; inline: all) | jump list; steps thread by thread, also on the same line |
| `gcc` | comment on the cursor line | |
| `gc` (VISUAL) | comment on the selected lines (any non-empty selection, incl. mouse) | |
| `gd` `gy` `gi` `gr` `K` | definition / type definition / implementations / references (peek) / hover | LSP jumps already push history; `gr` is immediate |
| `Ctrl-o` `Ctrl-i` | navigate back / forward | count ignored; `Ctrl-i` **macOS only** (elsewhere Ctrl+Shift+- / Mouse 5) |
| `Ctrl-w h` `Ctrl-w l` (also `Ctrl-w Ctrl-h`, `Ctrl-w Ctrl-l`) | focus pane left / right: tree, old, new | cursor line mapped to the other side; inline / single: tree <-> editor only; `Ctrl-w h` opens a collapsed sidebar on Files |
| `Ctrl-w w` / `Ctrl-w Ctrl-w` | cycle tree -> old -> new -> tree | |
| `v` `V` | VISUAL / V-LINE (same key leaves, the other switches) | |
| `y` (VISUAL) | copy, toast `Copied N lines`, NORMAL | |
| `{N}u` `{N}Ctrl-r` | undo / redo | editable files; toasts (1.4) |
| `i` `a` `I` `A` `o` `O` | INSERT at cursor / after / first non-blank / line end / new line below / above | editable files |
| `Esc` | 1.5 | |
| `?` | help (unchanged, handled before vim) | |
| File tree (vim on): `Enter` / `Space` / `/` | open + focus the editor / open, keep focus / focus filter | filter-box Enter and row clicks unchanged |

Counts work on every motion and every `]x` / `[x`; max 9999. Showcmd shows pending input (`3`, `g`, `]`, `^W`, `12]`), cleared on completion, Esc, or after 1000 ms. Off macOS, Monaco's and the browser's own Ctrl bindings (Ctrl+D/U/F/B/E/Y/I) are left alone; help says so. `Ctrl-o` and `Ctrl-r` are bound everywhere (they preventDefault the browser's open-file / reload); `Ctrl-w` cannot work off macOS (the browser closes the tab first).

All commands hide an open hover first (`editor.action.hideHover`), except `K`, because vim consumes the keydown that would normally hide it.

### 1.8 `]c` / `[c`

- Within a file: hunks on the side the cursor is on (old side when the original editor is active in side-by-side; otherwise new; inline: always new). A hunk with nothing on this side (pure deletion on the new side, pure insertion on the old side) starts at the line after its anchor, clamped to `[1, lineCount]`. `]c` goes to the first hunk starting after the cursor line; `[c` to the last starting before it.
- Past the last hunk: the first hunk of the next eligible file in review order; `[c` before the first: the previous eligible file's last hunk. Counts carry across files. No per-crossing toast.
- End of review: move to the farthest hunk reached and toast `Last change in review` / `First change in review`. When no hunk was reached at all, return to the original file and position (if the walk opened other files) and toast the same. No wrap.
- Eligible files: not binary; `additions + deletions > 0`; not generated unless the current file is generated (same rule as Alt+J/K and `]f`). Viewed files are not skipped. A file that turns out to have no hunks once loaded (ignore-whitespace, placeholder > 50 MB, load error) is passed through without consuming the count.
- Single-layout files (added, deleted, > 5 MB diff skipped): one hunk spanning the whole file.
- Landing: new side (or the only side); cursor on the hunk's first line at the first non-blank; the hunk is centered when it fits with 5 lines of context above and below, otherwise its start is put 5 lines below the viewport top. Files opened by the walk get one history entry each (`navigate`); moves within a file do not.
- Non-review file shown (plain file after LSP navigation, dependency): toast `Not a diff -- ]f opens the next review file`.
- While a walk is in flight, further `]c` / `[c` are ignored.

### 1.9 Search, jump list, landing

- `/`: vim records the jump origin (`beginJump`) and opens Monaco find. While this `/` session is active, the capture handler intercepts plain Enter in the find input (before the foreign-input check): `preventDefault`, close the widget (`closeFindWidget`), focus the editor, collapse the selection to the current match's start, `commitJump`. If no match is selected, toast `Pattern not found`. Esc in the find input: Monaco closes it; on the focus return vim restores the origin cursor. Mod+F (not `/`) is a plain Monaco find session.
- `n` / `N`: Monaco `editor.action.nextMatchFindAction` / `previousMatchFindAction` (they keep the search string and re-show the bar without focusing it). Monaco searches from the selection end, so for `n` vim first moves the cursor one character right; after the action it collapses the match selection to its start.
- `*` / `#`: `editor.action.nextSelectionMatchFindAction` / `previousSelectionMatchFindAction`, collapsed the same way.
- Jump list = gutter navigation history (`navigation.ts`). New: `beginJump()` saves the current position into the current history entry; `commitJump()` pushes an entry for the new position when the line changed; `jump(move)` wraps both. Used by `gg G {N}G`, `:N` (palette line items, for everyone), `/` accept, `n N * #`, `]t`. Not `]c`, not `j/k`.
- `]f [f ]u [u m`: on the first visit of a file in this page load (no remembered view state), land on its first hunk with the 1.8 reveal rule; revisits restore the remembered view state.

### 1.10 Discoverability

- Settings menu row `Vim keys`, palette command `Toggle vim keys (now on|off)`; setting `vimKeys`, default `true`, persisted.
- Status bar: mode chip always visible while vim is on and a file view is shown (read-only editors included), plus showcmd.
- Help overlay: `Vim (NORMAL mode)` group always shown; when off, title suffix `(off -- turn on in View settings)`; notes the macOS-only keys.
- Palette commands show the vim key next to the regular one while vim is on.
- The onboarding toast (1.4) replaces a first-run tip.

### 1.11 Calls I made

1. NORMAL = Monaco `readOnly` on editable editors: blocks IME, paste, drag-drop and macOS Ctrl editing keybindings in one place. Side effect: Mod+V is blocked in NORMAL (the `p` hint says how to paste).
2. Generated files skipped by `]c` unless the current file is generated; binary and no-change files always skipped; viewed files not skipped.
3. `]c` crossing lands on the new side; multi-file counts leave one history entry per opened file.
4. `Ctrl-o` / `Ctrl-i` ignore counts (sequential `history.back()` is unreliable; bounded `history.go(-n)` is YAGNI).
5. `y` exists only in VISUAL (no `yy`).
6. `Ctrl-w h` from the leftmost editor opens a collapsed sidebar and switches to Files.
7. `:w`, `:wq`, `:x`, `:q` and the `:N` jump-list entry apply regardless of the vim setting.
8. `j/k` in VISUAL move by model lines (computing view-line targets needs Monaco internals); a selection may then reveal a hidden unchanged region.
9. `n` nudges one character right before Monaco's next-match; `/` Enter is intercepted rather than using Monaco's `find.closeOnResult` (which would move to the second match).
10. `]f`/`]u`/`m` first-hunk landing applies to the vim keys only; Alt+J/K keep today's behaviour.

### 1.12 Follow-ups (not in this plan)

- `]t` / `[t` across files in Comments-tab order, and over both sides in side-by-side (needs a shared ordering of old- and new-side threads; the in-file stepping by index in `vim/stops.ts` is the base).
- j/k inside the peek references tree.
- Real vim editing via monaco-vim once Monaco >= 0.56 support lands upstream (approach C).
- `j` / `k` (and `G`) cannot reach a hidden head or tail unchanged region: the cursor stops at the last shown line, silently (round-1 explore report). Needs Monaco's hidden areas, which are not public API.

---

## Global Constraints

- Monaco is imported only via `./monaco` (or types) in app code; `web/src/lib/monaco.ts` stays the only place that configures Monaco. No new runtime dependencies.
- Commands: `corepack pnpm test`, `corepack pnpm check`, `corepack pnpm build`; single file: `corepack pnpm vitest run <path>`.
- Never use the em dash character in code, docs, or UI copy; use `--`.
- Self-documenting code; comments only for non-obvious "why".
- Tests: vitest, simple, logic-free helpers (plain object builders), no mocking of Monaco; pure modules import only types.
- Setting key `vimKeys`, default `true`, in `gutter.settings.v1`. Pending timeout `1000` ms. Hint throttle `5000` ms. Max count `9999`. Hunk reveal context `5` lines. `waitForDiff` gives up after `6000` ms.
- Monaco trigger/selection source for everything vim does: `'vim'`.
- Exact copy: `NORMAL mode -- press i to edit` (readOnlyMessage); toasts `Vim keys on -- i to edit, ? for keys`, `Editing keys are not mapped -- press i to insert`, `Paste: press i, then Cmd+V` / `Paste: press i, then Ctrl+V`, `Read-only file`, `Copied N line(s)`, `Undid N change(s)`, `Redid N change(s)`, `Already at oldest change`, `Already at newest change`, `Last change in review`, `First change in review`, `Not a diff -- ]f opens the next review file`, `No more comments in this file`, `Last comment in this file`, `First comment in this file`, `Pattern not found`, `Nothing to quit -- close the tab`. Plurals: `1 line` / `2 lines`, `1 change` / `2 changes`.
- Existing shortcuts keep priority: vim runs only after every existing branch of `handle()` (including `?`) has declined the key.

## Review Focus

1. **Focus origins**: alt-tab back keeps INSERT; closing find/peek keeps the mode; returning from the composer is NORMAL; switching sides or coming from the sidebar is NORMAL. Pinned by `modeAfterFocus` tests (Task 4) and E2E (Task 6, 10).
2. **Nothing types in NORMAL on an editable file** (IME, Cmd+V, macOS Ctrl+K/H/O, Enter, Backspace, Tab). The Task 5 unit test only covers the `blocksTyping` predicate; typing is pinned by E2E (Task 6, 10).
3. **Chords that must stay with their owners**: Ctrl+Alt+C (comment), Ctrl+Shift+O (outline), `?`, AltGr/Option symbol layouts. Pinned by `normalizeKey` / keymap tests (Task 1).
4. **Files without hunks in a walk**, and the walk that finds nothing: passes through without consuming the count, never loops, returns to the origin. Pinned by `planHunkJump` tests (Task 3) and E2E (Task 8).
5. **Visual selections from outside vim** (mouse drag, Shift+arrows, find matches): mouse/keyboard enter VISUAL, find matches and vim's own selections never flip the mode. Pinned by `visualFromSelection` tests (Task 2) and E2E (Task 7).

---

## Part 2 -- Implementation

### File structure

| File | Responsibility |
|---|---|
| Create `web/src/lib/vim/keymap.ts` (+ test) | `normalizeKey`, `undoChord`, `KEYMAP`, `KeySequence` (counts, prefixes, contexts, repeat, hints). Pure. |
| Create `web/src/lib/vim/motions.ts` (+ test) | `motionTarget`, `clampNormal`, `visualSelection`, `visualFromSelection` over a `TextLines` view. Pure. |
| Create `web/src/lib/vim/hunks.ts` (+ test) | `hunkRanges`, `stepTargets`, `hunkFileOrder`, `planHunkJump`, `hunkReveal`. Pure. |
| Create `web/src/lib/vim/stops.ts` (+ test) | `stepStops` for `]t` by index. Pure. |
| Create `web/src/lib/vim/types.ts`, `windows.ts`, `ex.ts`, `focus.ts` (+ tests) | `VimMode` type; `paneTarget`; `parseLineQuery`; `modeAfterFocus`. Pure. |
| Modify `web/src/lib/linemap.ts` (+ test) | `newLineToOriginalAnchor`. |
| Create `web/src/lib/vim/mode.svelte.ts` (+ test) | mode/showcmd state, vim-editor registry, `blocksTyping`, listeners. Leaf. |
| Create `web/src/lib/vim/commands.ts` | editor commands: motions, scroll, visual, yank, undo, insert entry, LSP, search. |
| Create `web/src/lib/vim/review.ts` | `jumpHunk`, `stepFile`, `markViewedAndAdvance`, `markUnviewed`, `jumpThread`, `commentHere`, `focusPane`. |
| Create `web/src/lib/vim/dispatch.ts` | `handleVimKey`, `handleVimSearchKey`, Esc bubble, focus rules, selection listener, timers. |
| Modify `web/src/lib/shortcuts.ts` | move `?` above vim; call the vim hooks; help group. |
| Modify `web/src/lib/settings.svelte.ts`, `models.ts`, `editors.svelte.ts`, `navigation.ts`, `actions.ts`, `commands.ts`, `workspace.svelte.ts`, `comments/index.ts`, `comments/controller.svelte.ts` | see tasks. |
| Modify `web/src/components/Palette.svelte`, `StatusBar.svelte`, `SettingsMenu.svelte`, `HelpOverlay.svelte`, `FileTree.svelte`, `Main.svelte` | see tasks. |
| Modify `docs/DESIGN.md`, `README.md` | docs. |

---

### Task 1: Key-sequence state machine (`vim/keymap.ts`)

**Files:**
- Create: `web/src/lib/vim/keymap.ts`
- Test: `web/src/lib/vim/keymap.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type VimContext = 'normal' | 'visual' | 'tree';
  export interface KeyInput { key: string; ctrl: boolean }
  export type VimCommand =
    | 'left' | 'right' | 'down' | 'up' | 'wordNext' | 'wordPrev' | 'wordEnd'
    | 'lineStart' | 'lineFirstNonBlank' | 'lineEnd' | 'paragraphPrev' | 'paragraphNext' | 'firstLine' | 'lastLine'
    | 'halfPageDown' | 'halfPageUp' | 'pageDown' | 'pageUp' | 'scrollLineDown' | 'scrollLineUp'
    | 'viewportTop' | 'viewportMiddle' | 'viewportBottom' | 'scrollCenter' | 'scrollTop' | 'scrollBottom'
    | 'showUnchanged' | 'hideUnchanged'
    | 'find' | 'findNext' | 'findPrev' | 'wordUnderCursorNext' | 'wordUnderCursorPrev' | 'exLine'
    | 'nextHunk' | 'prevHunk' | 'nextFile' | 'prevFile' | 'nextUnviewed' | 'prevUnviewed'
    | 'markViewed' | 'markUnviewed' | 'nextThread' | 'prevThread' | 'comment'
    | 'definition' | 'typeDefinition' | 'implementation' | 'references' | 'hover' | 'back' | 'forward'
    | 'undo' | 'redo' | 'insert' | 'append' | 'insertLineStart' | 'appendLineEnd' | 'openBelow' | 'openAbove'
    | 'visual' | 'visualLine' | 'yank' | 'paneLeft' | 'paneRight' | 'paneNext';
  export interface KeyBinding { keys: string; command: VimCommand; contexts: readonly VimContext[]; repeat?: boolean; macOnly?: boolean }
  export const KEYMAP: readonly KeyBinding[];
  export type FeedResult =
    | { kind: 'command'; command: VimCommand; count: number | null; repeat: boolean }
    | { kind: 'pending'; display: string }
    | { kind: 'cancelled' }                   // Esc while pending
    | { kind: 'hint'; key: string }           // x X r R d D c C s S J p P in normal/visual
    | { kind: 'swallow' }                     // unmapped printable in normal/visual, or unknown continuation
    | { kind: 'pass' };                       // not ours
  type KeyEventLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'keyCode'>;
  export function normalizeKey(e: KeyEventLike, mac: boolean): KeyInput | null;
  /** Mod+Z / Mod+Shift+Z, and Ctrl+Y off macOS. */
  export function undoChord(e: KeyEventLike, mac: boolean): 'undo' | 'redo' | null;
  export class KeySequence {
    constructor(opts: { mac: boolean });
    feed(input: KeyInput, context: VimContext): FeedResult;
    reset(): void;
    get pending(): string;
  }
  ```
- Notation in `KEYMAP.keys`: printable characters as-is (`'gg'`, `']c'`, `'zR'`), Ctrl chords `<C-x>` (`'<C-d>'`, `'<C-w>h'`, `'<C-w><C-h>'`). Escape is fed as `{ key: 'Escape', ctrl: false }`.
- Bindings: the 1.7 table. Contexts: everything `normal`; motions (`h j k l w b e 0 ^ $ { } gg G H M L <C-d> <C-u> <C-f> <C-b>`), `zz zt zb`, `]c [c`, `gc`, `y`, `v`, `V` also `visual` (`gc` and `y` visual-only; `gcc` normal-only); `<C-w>` sequences in all three contexts.
- `repeat: true`: `h j k l w b e { }`, `<C-d> <C-u> <C-f> <C-b> <C-e> <C-y>`, `n N`, `u <C-r>`, `]c [c ]f [f ]t [t`.
- `macOnly: true`: `<C-d> <C-u> <C-f> <C-b> <C-e> <C-y> <C-i>`.
- `?` is unbound in every context and returns `pass` (help is handled before vim; in INSERT it types).

- [ ] **Step 1: Write the failing tests** in `web/src/lib/vim/keymap.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { KeySequence, normalizeKey, undoChord } from './keymap';

const key = (k: string) => ({ key: k, ctrl: false });
const ctrl = (k: string) => ({ key: k, ctrl: true });
const ev = (over: Partial<KeyboardEvent>) =>
  ({ key: 'a', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 65, ...over }) as KeyboardEvent;

describe('KeySequence', () => {
  it('runs single-key motions without a count', () => {
    expect(new KeySequence({ mac: true }).feed(key('j'), 'normal')).toEqual({ kind: 'command', command: 'down', count: null, repeat: true });
  });

  it('applies a count to a motion and to a bracket command', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('5'), 'normal')).toEqual({ kind: 'pending', display: '5' });
    expect(s.feed(key('j'), 'normal')).toMatchObject({ command: 'down', count: 5 });
    s.feed(key('1'), 'normal');
    s.feed(key('2'), 'normal');
    expect(s.feed(key(']'), 'normal')).toEqual({ kind: 'pending', display: '12]' });
    expect(s.feed(key('c'), 'normal')).toMatchObject({ command: 'nextHunk', count: 12 });
  });

  it('treats 0 as line start unless a count is being typed', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('0'), 'normal')).toMatchObject({ command: 'lineStart' });
    s.feed(key('1'), 'normal');
    s.feed(key('0'), 'normal');
    expect(s.feed(key('G'), 'normal')).toMatchObject({ command: 'lastLine', count: 10 });
  });

  it('caps counts at 9999', () => {
    const s = new KeySequence({ mac: true });
    for (const d of '123456') s.feed(key(d), 'normal');
    expect(s.feed(key('j'), 'normal')).toMatchObject({ count: 9999 });
  });

  it('resolves g and z sequences', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('g'), 'normal')).toEqual({ kind: 'pending', display: 'g' });
    expect(s.feed(key('g'), 'normal')).toMatchObject({ command: 'firstLine' });
    s.feed(key('g'), 'normal');
    expect(s.feed(key('r'), 'normal')).toMatchObject({ command: 'references' });
    s.feed(key('z'), 'normal');
    expect(s.feed(key('R'), 'normal')).toMatchObject({ command: 'showUnchanged' });
  });

  it('comments with gcc in normal and gc in visual', () => {
    const s = new KeySequence({ mac: true });
    s.feed(key('g'), 'normal');
    expect(s.feed(key('c'), 'normal')).toEqual({ kind: 'pending', display: 'gc' });
    expect(s.feed(key('c'), 'normal')).toMatchObject({ command: 'comment' });
    s.feed(key('g'), 'visual');
    expect(s.feed(key('c'), 'visual')).toMatchObject({ command: 'comment' });
  });

  it('distinguishes m and M', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('m'), 'normal')).toMatchObject({ command: 'markViewed', repeat: false });
    expect(s.feed(key('M'), 'normal')).toMatchObject({ command: 'markUnviewed' });
  });

  it('accepts Ctrl-w with and without Ctrl on the second key', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(ctrl('w'), 'normal')).toEqual({ kind: 'pending', display: '^W' });
    expect(s.feed(key('h'), 'normal')).toMatchObject({ command: 'paneLeft' });
    s.feed(ctrl('w'), 'normal');
    expect(s.feed(ctrl('w'), 'normal')).toMatchObject({ command: 'paneNext' });
    s.feed(ctrl('w'), 'normal');
    expect(s.feed(ctrl('l'), 'normal')).toMatchObject({ command: 'paneRight' });
  });

  it('swallows an unknown continuation and resets', () => {
    const s = new KeySequence({ mac: true });
    s.feed(key(']'), 'normal');
    expect(s.feed(key('z'), 'normal')).toEqual({ kind: 'swallow' });
    expect(s.pending).toBe('');
  });

  it('cancels a pending sequence on Escape and passes Escape otherwise', () => {
    const s = new KeySequence({ mac: true });
    s.feed(key('3'), 'normal');
    s.feed(key('g'), 'normal');
    expect(s.feed(key('Escape'), 'normal')).toEqual({ kind: 'cancelled' });
    expect(s.pending).toBe('');
    expect(s.feed(key('Escape'), 'normal')).toEqual({ kind: 'pass' });
  });

  it('hints on editing keys and swallows other unmapped printables', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('x'), 'normal')).toEqual({ kind: 'hint', key: 'x' });
    expect(s.feed(key('p'), 'visual')).toEqual({ kind: 'hint', key: 'p' });
    expect(s.feed(key('q'), 'normal')).toEqual({ kind: 'swallow' });
  });

  it('passes ? so the help shortcut keeps working', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('?'), 'normal')).toEqual({ kind: 'pass' });
    expect(s.feed(key('?'), 'visual')).toEqual({ kind: 'pass' });
  });

  it('only knows Ctrl-w sequences in the tree', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('j'), 'tree')).toEqual({ kind: 'pass' });
    expect(s.feed(key('5'), 'tree')).toEqual({ kind: 'pass' });
    s.feed(ctrl('w'), 'tree');
    expect(s.feed(key('l'), 'tree')).toMatchObject({ command: 'paneRight' });
  });

  it('limits yank to visual mode', () => {
    const s = new KeySequence({ mac: true });
    expect(s.feed(key('y'), 'normal')).toEqual({ kind: 'swallow' });
    expect(s.feed(key('y'), 'visual')).toMatchObject({ command: 'yank' });
  });

  it('binds the scroll Ctrl keys and Ctrl-i only on macOS', () => {
    for (const k of ['d', 'u', 'f', 'b', 'e', 'y', 'i']) {
      expect(new KeySequence({ mac: true }).feed(ctrl(k), 'normal')).toMatchObject({ kind: 'command' });
      expect(new KeySequence({ mac: false }).feed(ctrl(k), 'normal')).toEqual({ kind: 'pass' });
    }
    expect(new KeySequence({ mac: false }).feed(ctrl('o'), 'normal')).toMatchObject({ command: 'back' });
    expect(new KeySequence({ mac: false }).feed(ctrl('r'), 'normal')).toMatchObject({ command: 'redo' });
  });

  it('passes unmapped Ctrl chords', () => {
    expect(new KeySequence({ mac: true }).feed(ctrl('k'), 'normal')).toEqual({ kind: 'pass' });
  });
});

describe('normalizeKey', () => {
  it('ignores IME composition and Meta chords', () => {
    expect(normalizeKey(ev({ isComposing: true }), true)).toBeNull();
    expect(normalizeKey(ev({ key: 'Process', keyCode: 229 }), true)).toBeNull();
    expect(normalizeKey(ev({ key: 'p', metaKey: true }), true)).toBeNull();
  });

  it('keeps printable keys and Escape, drops other named keys', () => {
    expect(normalizeKey(ev({ key: 'G', shiftKey: true }), true)).toEqual({ key: 'G', ctrl: false });
    expect(normalizeKey(ev({ key: 'Escape' }), true)).toEqual({ key: 'Escape', ctrl: false });
    expect(normalizeKey(ev({ key: 'ArrowDown' }), true)).toBeNull();
    expect(normalizeKey(ev({ key: 'F12' }), true)).toBeNull();
  });

  it('lowercases plain Ctrl letters', () => {
    expect(normalizeKey(ev({ key: 'W', ctrlKey: true }), true)).toEqual({ key: 'w', ctrl: true });
  });

  it('leaves Ctrl+Alt+C (comment) and Ctrl+Shift+O (outline) alone', () => {
    expect(normalizeKey(ev({ key: 'c', ctrlKey: true, altKey: true }), true)).toBeNull();
    expect(normalizeKey(ev({ key: 'c', ctrlKey: true, altKey: true }), false)).toBeNull();
    expect(normalizeKey(ev({ key: 'O', ctrlKey: true, shiftKey: true }), false)).toBeNull();
  });

  it('treats Option symbols and AltGr symbols as plain keys', () => {
    expect(normalizeKey(ev({ key: ']', altKey: true }), true)).toEqual({ key: ']', ctrl: false });
    expect(normalizeKey(ev({ key: ']', altKey: true, ctrlKey: true }), false)).toEqual({ key: ']', ctrl: false });
  });
});

describe('undoChord', () => {
  it('maps Mod+Z and Mod+Shift+Z', () => {
    expect(undoChord(ev({ key: 'z', metaKey: true }), true)).toBe('undo');
    expect(undoChord(ev({ key: 'z', metaKey: true, shiftKey: true }), true)).toBe('redo');
    expect(undoChord(ev({ key: 'z', ctrlKey: true }), false)).toBe('undo');
    expect(undoChord(ev({ key: 'Z', ctrlKey: true, shiftKey: true }), false)).toBe('redo');
  });

  it('maps Ctrl+Y off macOS only', () => {
    expect(undoChord(ev({ key: 'y', ctrlKey: true }), false)).toBe('redo');
    expect(undoChord(ev({ key: 'y', ctrlKey: true }), true)).toBeNull();
  });

  it('ignores Ctrl+Z on macOS', () => {
    expect(undoChord(ev({ key: 'z', ctrlKey: true }), true)).toBeNull();
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `corepack pnpm vitest run web/src/lib/vim/keymap.test.ts`
Expected: FAIL (`Cannot find module './keymap'`).

- [ ] **Step 3: Implement `web/src/lib/vim/keymap.ts`** with the Interfaces and the 1.6 normalization rules. State: `count: number | null`, `prefix: string`. A sequence is pending when some binding for the context (filtered by `mac`) strictly starts with it. Digits `1-9` (and `0` after a digit) accumulate only when `prefix === ''` and the context is not `tree`. Display: count + prefix with `<C-w>` rendered `^W`.

- [ ] **Step 4: Run to verify pass**

Run: `corepack pnpm vitest run web/src/lib/vim/keymap.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/vim/keymap.ts web/src/lib/vim/keymap.test.ts
git commit -m "feat(web): vim key-sequence state machine"
```

---

### Task 2: Cursor motions and visual selections (`vim/motions.ts`)

**Files:**
- Create: `web/src/lib/vim/motions.ts`
- Test: `web/src/lib/vim/motions.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface TextLines { lineCount: number; lineText(line: number): string } // 1-based
  export interface Pos { line: number; column: number }                            // 1-based, column = char index + 1
  export type Motion = 'left' | 'right' | 'down' | 'up' | 'wordNext' | 'wordPrev' | 'wordEnd'
    | 'lineStart' | 'lineFirstNonBlank' | 'lineEnd' | 'paragraphPrev' | 'paragraphNext' | 'firstLine' | 'lastLine';
  export function motionTarget(text: TextLines, from: Pos, motion: Motion, count: number | null): Pos;
  /** NORMAL block cursor: column in [1, max(1, line length)]. */
  export function clampNormal(text: TextLines, pos: Pos): Pos;
  export interface SelectionSpec { selectionStartLineNumber: number; selectionStartColumn: number; positionLineNumber: number; positionColumn: number }
  /** Monaco selection for a visual range; char mode includes the char under anchor and head. */
  export function visualSelection(text: TextLines, anchor: Pos, head: Pos, kind: 'char' | 'line'): SelectionSpec;
  /** Visual anchor/head from a Monaco selection made outside vim (mouse, Shift+arrows). */
  export function visualFromSelection(sel: SelectionSpec): { anchor: Pos; head: Pos };
  ```
- Semantics: word classes are blank (space, tab), word (`[\p{L}\p{N}_]`), other non-blank (punctuation). `wordNext` moves to the next word start, crossing line ends; an empty line is a stop; at the last word of the file it goes to the last char. `wordEnd` moves at least one char and lands on the last char of a word (empty lines are not stops). `wordPrev` mirrors `wordNext`. `lineEnd` with count N goes N-1 lines down. `paragraphNext`/`Prev`: next/previous line of length 0 (or the last/first line, `paragraphNext` at the last char). `firstLine`/`lastLine`: line `count` if given, else 1 / lineCount; column first non-blank. `down`/`up` (VISUAL only) keep the column, clamped. `count` is the repeat count for the others (null = 1). All results pass through `clampNormal`.

- [ ] **Step 1: Write the failing tests** in `web/src/lib/vim/motions.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { clampNormal, motionTarget, visualFromSelection, visualSelection } from './motions';

const text = (...lines: string[]) => ({ lineCount: lines.length, lineText: (n: number) => lines[n - 1] });
const at = (line: number, column: number) => ({ line, column });

describe('motionTarget', () => {
  it('w moves to the next word start, splitting words from punctuation', () => {
    const t = text('foo.bar baz');
    expect(motionTarget(t, at(1, 1), 'wordNext', null)).toEqual(at(1, 4));
    expect(motionTarget(t, at(1, 4), 'wordNext', null)).toEqual(at(1, 5));
    expect(motionTarget(t, at(1, 1), 'wordNext', 3)).toEqual(at(1, 9));
  });

  it('w wraps at the end of a line and stops on empty lines', () => {
    const t = text('one two', '', '  three');
    expect(motionTarget(t, at(1, 5), 'wordNext', null)).toEqual(at(2, 1));
    expect(motionTarget(t, at(2, 1), 'wordNext', null)).toEqual(at(3, 3));
  });

  it('w stops on the last char of the file', () => {
    expect(motionTarget(text('end'), at(1, 1), 'wordNext', null)).toEqual(at(1, 3));
  });

  it('e lands on the last char of the word, moving at least one char', () => {
    const t = text('foo bar', 'baz');
    expect(motionTarget(t, at(1, 1), 'wordEnd', null)).toEqual(at(1, 3));
    expect(motionTarget(t, at(1, 3), 'wordEnd', null)).toEqual(at(1, 7));
    expect(motionTarget(t, at(1, 7), 'wordEnd', null)).toEqual(at(2, 3));
  });

  it('b moves to the previous word start across lines', () => {
    const t = text('one two', 'three');
    expect(motionTarget(t, at(2, 1), 'wordPrev', null)).toEqual(at(1, 5));
    expect(motionTarget(t, at(1, 6), 'wordPrev', null)).toEqual(at(1, 5));
  });

  it('$ goes to the last char, N$ goes down first, and empty lines clamp to column 1', () => {
    const t = text('abc', 'defgh', '');
    expect(motionTarget(t, at(1, 1), 'lineEnd', null)).toEqual(at(1, 3));
    expect(motionTarget(t, at(1, 1), 'lineEnd', 2)).toEqual(at(2, 5));
    expect(motionTarget(t, at(3, 1), 'lineEnd', null)).toEqual(at(3, 1));
  });

  it('^ goes to the first non-blank and 0 to column 1', () => {
    const t = text('    x = 1');
    expect(motionTarget(t, at(1, 8), 'lineFirstNonBlank', null)).toEqual(at(1, 5));
    expect(motionTarget(t, at(1, 8), 'lineStart', null)).toEqual(at(1, 1));
  });

  it('} and { jump between empty lines', () => {
    const t = text('a', 'b', '', 'c', '', 'd');
    expect(motionTarget(t, at(1, 1), 'paragraphNext', null)).toEqual(at(3, 1));
    expect(motionTarget(t, at(1, 1), 'paragraphNext', 2)).toEqual(at(5, 1));
    expect(motionTarget(t, at(6, 1), 'paragraphPrev', null)).toEqual(at(5, 1));
    expect(motionTarget(t, at(6, 1), 'paragraphNext', null)).toEqual(at(6, 1));
  });

  it('G and gg go to a line by count at its first non-blank', () => {
    const t = text('a', '  b', 'c');
    expect(motionTarget(t, at(1, 1), 'lastLine', null)).toEqual(at(3, 1));
    expect(motionTarget(t, at(3, 1), 'firstLine', 2)).toEqual(at(2, 3));
    expect(motionTarget(t, at(1, 1), 'lastLine', 99)).toEqual(at(3, 1));
  });

  it('l stays on the line', () => {
    expect(motionTarget(text('ab', 'cd'), at(1, 2), 'right', 5)).toEqual(at(1, 2));
  });
});

describe('clampNormal', () => {
  it('keeps the block cursor on a character', () => {
    expect(clampNormal(text('abc'), at(1, 4))).toEqual(at(1, 3));
    expect(clampNormal(text(''), at(1, 3))).toEqual(at(1, 1));
  });
});

describe('visualSelection', () => {
  it('includes both ends in char mode, forwards and backwards', () => {
    const t = text('abcdef');
    expect(visualSelection(t, at(1, 2), at(1, 4), 'char')).toEqual({ selectionStartLineNumber: 1, selectionStartColumn: 2, positionLineNumber: 1, positionColumn: 5 });
    expect(visualSelection(t, at(1, 4), at(1, 2), 'char')).toEqual({ selectionStartLineNumber: 1, selectionStartColumn: 5, positionLineNumber: 1, positionColumn: 2 });
  });

  it('selects whole lines in line mode with the cursor on the head line', () => {
    const t = text('ab', 'cde', 'f');
    expect(visualSelection(t, at(1, 2), at(3, 1), 'line')).toEqual({ selectionStartLineNumber: 1, selectionStartColumn: 1, positionLineNumber: 3, positionColumn: 2 });
    expect(visualSelection(t, at(3, 1), at(1, 2), 'line')).toEqual({ selectionStartLineNumber: 3, selectionStartColumn: 2, positionLineNumber: 1, positionColumn: 1 });
  });
});

describe('visualFromSelection', () => {
  it('turns an exclusive forward selection into an inclusive head', () => {
    expect(visualFromSelection({ selectionStartLineNumber: 1, selectionStartColumn: 2, positionLineNumber: 1, positionColumn: 5 })).toEqual({ anchor: at(1, 2), head: at(1, 4) });
  });

  it('keeps a backward selection head as is', () => {
    expect(visualFromSelection({ selectionStartLineNumber: 2, selectionStartColumn: 5, positionLineNumber: 1, positionColumn: 3 })).toEqual({ anchor: at(2, 4), head: at(1, 3) });
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `corepack pnpm vitest run web/src/lib/vim/motions.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `web/src/lib/vim/motions.ts`** per the Interfaces (backward selections in `visualFromSelection`: the anchor is the exclusive end, so its column is reduced by one, min 1).

- [ ] **Step 4: Run to verify pass**

Run: `corepack pnpm vitest run web/src/lib/vim/motions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/vim/motions.ts web/src/lib/vim/motions.test.ts
git commit -m "feat(web): pure vim motions and visual selection mapping"
```

---

### Task 3: Hunk and thread stepping (`vim/hunks.ts`, `vim/stops.ts`)

**Files:**
- Create: `web/src/lib/vim/hunks.ts`, `web/src/lib/vim/hunks.test.ts`
- Create: `web/src/lib/vim/stops.ts`, `web/src/lib/vim/stops.test.ts`

**Interfaces:**
- Consumes: `LineChange` (`web/src/lib/linemap.ts`), `FileEntry` (`src/shared/types.ts`).
- Produces:
  ```ts
  // hunks.ts
  export interface Hunk { start: number; end: number }
  export function hunkRanges(changes: readonly LineChange[], side: 'old' | 'new', lineCount: number): Hunk[]; // ascending by start, deduped, clamped
  export type StepResult = { kind: 'line'; line: number } | { kind: 'exhausted'; remaining: number; last: number | null };
  export function stepTargets(starts: readonly number[], cursorLine: number, direction: 1 | -1, count: number): StepResult;
  export function hunkFileOrder(order: readonly FileEntry[], currentPath: string): string[];
  export interface HunkFile { path: string; hunks: Hunk[] | null } // null = not loaded yet
  export type HunkPlan =
    | { kind: 'move'; path: string; hunk: Hunk }
    | { kind: 'load'; path: string }
    | { kind: 'end'; path: string; hunk: Hunk | null };
  export function planHunkJump(files: readonly HunkFile[], currentPath: string, cursorLine: number, direction: 1 | -1, count: number): HunkPlan;
  export type HunkScroll = { kind: 'center' } | { kind: 'top'; line: number };
  export function hunkReveal(hunk: Hunk, visibleLines: number, context: number): HunkScroll;
  // stops.ts
  export type StopStep = { kind: 'index'; index: number } | { kind: 'exhausted'; last: number | null };
  /** Thread stops in display order (several may share a line). `currentIndex`: the stop last jumped to, if the cursor is still on its line. */
  export function stepStops(lines: readonly number[], currentIndex: number | null, cursorLine: number, direction: 1 | -1, count: number): StopStep;
  ```
- `hunkRanges`: per change, `start/end` from the side's fields; when the side's end is 0 (nothing on this side), `start = end = anchor + 1`; clamp to `[1, lineCount]`.
- `stepTargets` and `planHunkJump`: as 1.8 (step over hunk starts; enter other files from before the first line / after the last; `load` for unloaded files; `end` at the farthest hunk reached, or `hunk: null` with `path` = current when none).
- `hunkFileOrder`: current file plus files with `!binary && additions + deletions > 0 && (!generated || currentIsGenerated)`, in `order`.
- `hunkReveal`: `center` when `end - start + 1 + 2 * context <= visibleLines`, else `top` at `max(1, start - context)`.
- `stepStops`: with `currentIndex`, step by index (`currentIndex + direction * count`); without, the first stop with line `> cursorLine` (direction 1) or the last with line `< cursorLine` (-1), then further stops by index. Past the end: `exhausted` with `last` = the farthest index reached by this step, or null.

- [ ] **Step 1: Write the failing tests**

```ts
// hunks.test.ts
import { describe, expect, it } from 'vitest';
import type { FileEntry } from '../../../../src/shared/types';
import type { LineChange } from '../linemap';
import { hunkFileOrder, hunkRanges, hunkReveal, planHunkJump, stepTargets } from './hunks';

function change(os: number, oe: number, ms: number, me: number): LineChange {
  return { originalStartLineNumber: os, originalEndLineNumber: oe, modifiedStartLineNumber: ms, modifiedEndLineNumber: me };
}
function entry(path: string, over: Partial<FileEntry> = {}): FileEntry {
  return { path, status: 'modified', additions: 1, deletions: 1, binary: false, generated: false, newHash: 'h', viewed: false, threadCount: 0, ...over };
}
const h = (start: number, end = start) => ({ start, end });

describe('hunkRanges', () => {
  it('uses modified lines on the new side and original lines on the old side', () => {
    const changes = [change(3, 4, 3, 5), change(10, 10, 11, 11)];
    expect(hunkRanges(changes, 'new', 50)).toEqual([h(3, 5), h(11)]);
    expect(hunkRanges(changes, 'old', 50)).toEqual([h(3, 4), h(10)]);
  });

  it('puts a pure deletion on the new side (also inline mode) at the line after its anchor', () => {
    expect(hunkRanges([change(3, 4, 2, 0)], 'new', 20)).toEqual([h(3)]);
  });

  it('puts a pure insertion on the old side at the line after its anchor', () => {
    expect(hunkRanges([change(3, 0, 4, 5)], 'old', 20)).toEqual([h(4)]);
  });

  it('clamps deletions at the very start and end of the file', () => {
    expect(hunkRanges([change(1, 2, 0, 0)], 'new', 8)).toEqual([h(1)]);
    expect(hunkRanges([change(9, 10, 8, 0)], 'new', 8)).toEqual([h(8)]);
  });

  it('has no hunks without changes', () => {
    expect(hunkRanges([], 'new', 8)).toEqual([]);
  });
});

describe('stepTargets', () => {
  it('goes to the next start after the cursor, skipping the hunk it is in', () => {
    expect(stepTargets([5, 20, 40], 5, 1, 1)).toEqual({ kind: 'line', line: 20 });
    expect(stepTargets([5, 20, 40], 7, 1, 2)).toEqual({ kind: 'line', line: 40 });
  });

  it('goes to the previous start before the cursor', () => {
    expect(stepTargets([5, 20, 40], 25, -1, 1)).toEqual({ kind: 'line', line: 20 });
  });

  it('reports the remaining count and the farthest target when it runs out', () => {
    expect(stepTargets([5, 20], 10, 1, 3)).toEqual({ kind: 'exhausted', remaining: 2, last: 20 });
    expect(stepTargets([5, 20], 30, 1, 1)).toEqual({ kind: 'exhausted', remaining: 1, last: null });
  });
});

describe('hunkFileOrder', () => {
  it('skips binary, unchanged and generated files but keeps the current file', () => {
    const order = [entry('a'), entry('bin', { binary: true, additions: -1 }), entry('same', { additions: 0, deletions: 0 }), entry('gen', { generated: true }), entry('b')];
    expect(hunkFileOrder(order, 'a')).toEqual(['a', 'b']);
    expect(hunkFileOrder(order, 'same')).toEqual(['a', 'same', 'b']);
  });

  it('includes generated files when the current file is generated', () => {
    const order = [entry('a'), entry('gen1', { generated: true }), entry('gen2', { generated: true })];
    expect(hunkFileOrder(order, 'gen1')).toEqual(['a', 'gen1', 'gen2']);
  });

  it('includes added-only and deleted-only files', () => {
    const order = [entry('new', { status: 'added', deletions: 0 }), entry('gone', { status: 'deleted', additions: 0 })];
    expect(hunkFileOrder(order, 'new')).toEqual(['new', 'gone']);
  });
});

describe('planHunkJump', () => {
  it('moves within the current file', () => {
    const files = [{ path: 'a', hunks: [h(5), h(20, 22)] }, { path: 'b', hunks: null }];
    expect(planHunkJump(files, 'a', 6, 1, 1)).toEqual({ kind: 'move', path: 'a', hunk: h(20, 22) });
  });

  it('asks to load the next file when the current one runs out', () => {
    const files = [{ path: 'a', hunks: [h(5)] }, { path: 'b', hunks: null }];
    expect(planHunkJump(files, 'a', 6, 1, 1)).toEqual({ kind: 'load', path: 'b' });
  });

  it('carries the count across files', () => {
    const files = [{ path: 'a', hunks: [h(5), h(20)] }, { path: 'b', hunks: [h(3), h(8), h(12)] }];
    expect(planHunkJump(files, 'a', 10, 1, 3)).toEqual({ kind: 'move', path: 'b', hunk: h(8) });
  });

  it('lands on the last hunk of the previous file going backwards', () => {
    const files = [{ path: 'a', hunks: [h(3), h(30)] }, { path: 'b', hunks: [h(10)] }];
    expect(planHunkJump(files, 'b', 5, -1, 1)).toEqual({ kind: 'move', path: 'a', hunk: h(30) });
  });

  it('passes through files without hunks without consuming the count', () => {
    const files = [{ path: 'a', hunks: [] }, { path: 'ws-only', hunks: [] }, { path: 'c', hunks: [h(1), h(9)] }];
    expect(planHunkJump(files, 'a', 1, 1, 2)).toEqual({ kind: 'move', path: 'c', hunk: h(9) });
  });

  it('treats a single-layout file as one whole-file hunk', () => {
    const files = [{ path: 'a', hunks: [h(4)] }, { path: 'added', hunks: [h(1, 40)] }, { path: 'c', hunks: [h(2)] }];
    expect(planHunkJump(files, 'a', 4, 1, 1)).toEqual({ kind: 'move', path: 'added', hunk: h(1, 40) });
  });

  it('stops at the farthest hunk at the end of the review', () => {
    const files = [{ path: 'a', hunks: [h(5)] }, { path: 'b', hunks: [h(7)] }];
    expect(planHunkJump(files, 'a', 1, 1, 5)).toEqual({ kind: 'end', path: 'b', hunk: h(7) });
  });

  it('reports no hunk when there is none ahead', () => {
    const files = [{ path: 'a', hunks: [h(5)] }, { path: 'b', hunks: [] }];
    expect(planHunkJump(files, 'a', 9, 1, 1)).toEqual({ kind: 'end', path: 'a', hunk: null });
  });

  it('does not wrap at the start of the review', () => {
    const files = [{ path: 'a', hunks: [h(5)] }, { path: 'b', hunks: [h(7)] }];
    expect(planHunkJump(files, 'a', 5, -1, 1)).toEqual({ kind: 'end', path: 'a', hunk: null });
  });
});

describe('hunkReveal', () => {
  it('centers a hunk that fits with context', () => {
    expect(hunkReveal(h(100, 110), 40, 5)).toEqual({ kind: 'center' });
  });

  it('puts a tall hunk near the top with context', () => {
    expect(hunkReveal(h(100, 160), 40, 5)).toEqual({ kind: 'top', line: 95 });
    expect(hunkReveal(h(2, 90), 40, 5)).toEqual({ kind: 'top', line: 1 });
  });
});
```

```ts
// stops.test.ts
import { describe, expect, it } from 'vitest';
import { stepStops } from './stops';

describe('stepStops', () => {
  it('starts from the cursor line without a current stop', () => {
    expect(stepStops([4, 10, 20], null, 5, 1, 1)).toEqual({ kind: 'index', index: 1 });
    expect(stepStops([4, 10, 20], null, 15, -1, 1)).toEqual({ kind: 'index', index: 1 });
  });

  it('steps by index so threads on the same line are each visited', () => {
    expect(stepStops([10, 10, 20], 0, 10, 1, 1)).toEqual({ kind: 'index', index: 1 });
    expect(stepStops([10, 10, 20], 1, 10, 1, 1)).toEqual({ kind: 'index', index: 2 });
  });

  it('applies the count', () => {
    expect(stepStops([4, 10, 20], null, 1, 1, 3)).toEqual({ kind: 'index', index: 2 });
  });

  it('reports the farthest stop when it runs out', () => {
    expect(stepStops([4, 10], 0, 4, 1, 5)).toEqual({ kind: 'exhausted', last: 1 });
    expect(stepStops([4, 10], 1, 10, 1, 1)).toEqual({ kind: 'exhausted', last: null });
    expect(stepStops([], null, 1, 1, 1)).toEqual({ kind: 'exhausted', last: null });
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `corepack pnpm vitest run web/src/lib/vim/hunks.test.ts web/src/lib/vim/stops.test.ts`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement `hunks.ts` and `stops.ts`** per the Interfaces.

- [ ] **Step 4: Run to verify pass**

Run: `corepack pnpm vitest run web/src/lib/vim/hunks.test.ts web/src/lib/vim/stops.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/vim/hunks.ts web/src/lib/vim/hunks.test.ts web/src/lib/vim/stops.ts web/src/lib/vim/stops.test.ts
git commit -m "feat(web): hunk planning across files and thread stop stepping"
```

---

### Task 4: Panes, `:` queries, focus rules, side line mapping; palette `:` commands

**Files:**
- Create: `web/src/lib/vim/types.ts`; `web/src/lib/vim/windows.ts`, `ex.ts`, `focus.ts` and their `.test.ts`
- Modify: `web/src/lib/linemap.ts`, `web/src/lib/linemap.test.ts`
- Modify: `web/src/components/Palette.svelte` (line mode ~131-135, run handler ~181)

**Interfaces:**
- Produces:
  ```ts
  // windows.ts
  export type Pane = 'tree' | 'old' | 'new';
  export function paneTarget(available: readonly Pane[], current: Pane, move: 'left' | 'right' | 'next'): Pane | null; // left/right no wrap, next wraps
  // ex.ts
  export type LineQuery = { kind: 'line'; line: number; column: number | null } | { kind: 'save' } | { kind: 'quit' };
  export function parseLineQuery(term: string): LineQuery | null; // 'w' | 'wq' | 'x' -> save, 'q' -> quit
  // types.ts (new, type-only; mode.svelte.ts re-exports it in Task 5)
  export type VimMode = 'normal' | 'insert' | 'visual' | 'visual-line';
  // focus.ts
  import type { VimMode } from './types';
  export type FocusEvent = 'window' | 'widget-return' | 'zone-enter' | 'zone-return' | 'editor-switch' | 'page';
  export function modeAfterFocus(mode: VimMode, event: FocusEvent): VimMode;
  // linemap.ts
  /** Old-side line to put the cursor on for a new-side line: unchanged lines map 1:1; changed/added lines go to the end of the replaced block (or the line an insertion follows, min 1). */
  export function newLineToOriginalAnchor(newLine: number, changes: readonly LineChange[]): number;
  ```
- `modeAfterFocus`: `window` and `widget-return` keep the mode; `zone-enter`, `zone-return`, `editor-switch`, `page` -> `normal`.

- [ ] **Step 1: Write the failing tests**

```ts
// windows.test.ts
import { describe, expect, it } from 'vitest';
import { paneTarget } from './windows';

describe('paneTarget', () => {
  it('moves left and right without wrapping', () => {
    expect(paneTarget(['tree', 'old', 'new'], 'new', 'left')).toBe('old');
    expect(paneTarget(['tree', 'old', 'new'], 'old', 'left')).toBe('tree');
    expect(paneTarget(['tree', 'old', 'new'], 'tree', 'left')).toBeNull();
    expect(paneTarget(['tree', 'old', 'new'], 'new', 'right')).toBeNull();
  });

  it('skips the old side when it is not shown (inline, single file)', () => {
    expect(paneTarget(['tree', 'new'], 'new', 'left')).toBe('tree');
    expect(paneTarget(['tree', 'new'], 'tree', 'right')).toBe('new');
  });

  it('cycles with next', () => {
    expect(paneTarget(['tree', 'old', 'new'], 'new', 'next')).toBe('tree');
    expect(paneTarget(['tree', 'old', 'new'], 'tree', 'next')).toBe('old');
  });
});
```

```ts
// ex.test.ts
import { describe, expect, it } from 'vitest';
import { parseLineQuery } from './ex';

describe('parseLineQuery', () => {
  it('parses line and line:column', () => {
    expect(parseLineQuery('120')).toEqual({ kind: 'line', line: 120, column: null });
    expect(parseLineQuery('120:8')).toEqual({ kind: 'line', line: 120, column: 8 });
  });

  it('parses w, wq and x as save and q as quit', () => {
    expect(parseLineQuery('w')).toEqual({ kind: 'save' });
    expect(parseLineQuery('wq')).toEqual({ kind: 'save' });
    expect(parseLineQuery('x')).toEqual({ kind: 'save' });
    expect(parseLineQuery('q')).toEqual({ kind: 'quit' });
  });

  it('rejects anything else', () => {
    expect(parseLineQuery('')).toBeNull();
    expect(parseLineQuery('q!')).toBeNull();
    expect(parseLineQuery('12a')).toBeNull();
  });
});
```

```ts
// focus.test.ts
import { describe, expect, it } from 'vitest';
import { modeAfterFocus } from './focus';

describe('modeAfterFocus', () => {
  it('keeps INSERT when the window regains focus (alt-tab back)', () => {
    expect(modeAfterFocus('insert', 'window')).toBe('insert');
  });

  it('keeps the mode when a find/peek widget of the same editor closes', () => {
    expect(modeAfterFocus('insert', 'widget-return')).toBe('insert');
    expect(modeAfterFocus('visual', 'widget-return')).toBe('visual');
  });

  it('returns to NORMAL around comment zones, side switches and other page elements', () => {
    expect(modeAfterFocus('insert', 'zone-enter')).toBe('normal');
    expect(modeAfterFocus('insert', 'zone-return')).toBe('normal');
    expect(modeAfterFocus('insert', 'editor-switch')).toBe('normal');
    expect(modeAfterFocus('visual-line', 'page')).toBe('normal');
  });
});
```

Append to `linemap.test.ts`:

```ts
describe('newLineToOriginalAnchor', () => {
  it('maps unchanged lines', () => {
    expect(newLineToOriginalAnchor(8, [change(2, 3, 2, 5)])).toBe(6);
  });

  it('anchors replaced lines to the end of the replaced block', () => {
    expect(newLineToOriginalAnchor(4, [change(2, 3, 2, 5)])).toBe(3);
  });

  it('anchors inserted lines to the line the insertion follows', () => {
    expect(newLineToOriginalAnchor(5, [change(3, 0, 4, 5)])).toBe(3);
    expect(newLineToOriginalAnchor(1, [change(0, 0, 1, 2)])).toBe(1);
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `corepack pnpm vitest run web/src/lib/vim/windows.test.ts web/src/lib/vim/ex.test.ts web/src/lib/vim/focus.test.ts web/src/lib/linemap.test.ts`
Expected: FAIL (modules / export missing).

- [ ] **Step 3: Implement** the four functions (`newLineToOriginalAnchor` mirrors `oldLineToModifiedAnchor` with `mapNewToOld`).

- [ ] **Step 4: Run to verify pass**

Run: same command as Step 2.
Expected: PASS.

- [ ] **Step 5: Palette** -- replace the inline regex with `parseLineQuery`; items `{ kind: 'save' }` rendered `Save file (:w)` (runs `editors.save()`), `{ kind: 'quit' }` rendered `Quit` (toasts `Nothing to quit -- close the tab`); invalid-input message `Type a line number, e.g. :120 or :120:8, or w to save`. (The `:N` jump-list entry is added in Task 7.)

- [ ] **Step 6: Verify types**

Run: `corepack pnpm check`
Expected: no errors.

- [ ] **Step 7: Commit**

```bash
git add web/src/lib/vim/types.ts web/src/lib/vim/windows.ts web/src/lib/vim/windows.test.ts web/src/lib/vim/ex.ts web/src/lib/vim/ex.test.ts web/src/lib/vim/focus.ts web/src/lib/vim/focus.test.ts web/src/lib/linemap.ts web/src/lib/linemap.test.ts web/src/components/Palette.svelte
git commit -m "feat(web): vim pane, focus and line-mapping rules; :w/:wq/:x/:q in the palette"
```

---

### Task 5: Vim setting, mode state, and NORMAL = read-only editors

**Files:**
- Modify: `web/src/lib/settings.svelte.ts` (`vimKeys: boolean`, default `true`)
- Create: `web/src/lib/vim/mode.svelte.ts`, `web/src/lib/vim/mode.test.ts`
- Modify: `web/src/lib/models.ts:193-205` (inline `sync` -> exported `applyEditability`)
- Modify: `web/src/lib/editors.svelte.ts` (`trackEditor`; the `updateOptions({ readOnly: ... })` call sites ~479, ~496, ~540; file switch)
- Modify: `web/src/lib/actions.ts` (`toggleVimKeys`), `web/src/lib/commands.ts` (palette command), `web/src/components/SettingsMenu.svelte` (row)

**Interfaces:**
- Produces:
  ```ts
  // vim/mode.svelte.ts (imports settings and Monaco *types* only)
  export type { VimMode } from './types';
  export const vim: { mode: VimMode; pending: string }; // $state
  export function setVimMode(mode: VimMode): void;      // no-op when unchanged; notifies listeners
  export function onVimModeChange(listener: () => void): () => void;
  export function registerVimEditor(editor: monaco.editor.ICodeEditor): void;
  export function isVimEditor(editor: monaco.editor.ICodeEditor): boolean;
  export function blocksTyping(editor: monaco.editor.ICodeEditor): boolean; // settings.vimKeys && isVimEditor && mode !== 'insert'
  // models.ts
  export function applyEditability(editor: monaco.editor.ICodeEditor): void;
  // actions.ts
  export function toggleVimKeys(): void;
  // editors.svelte.ts
  focusedEditor(): ICodeEditor | null; // main editor whose text has focus
  ```
- `applyEditability`: `editable = entry?.editable ?? false` (`gutter-empty`: false); `readOnly: !editable || blocksTyping(editor)`; `readOnlyMessage: editable && blocksTyping(editor) ? { value: 'NORMAL mode -- press i to edit' } : baseEditorOptions().readOnlyMessage`; `cursorStyle: settings.vimKeys && isVimEditor(editor) && vim.mode !== 'insert' ? 'block' : 'line'`. `models.ts` subscribes once: `onVimModeChange(() => monaco.editor.getEditors().forEach(applyEditability))`.
- `toggleVimKeys`: flip the setting, `vim.pending = ''`, `setVimMode('normal')`, re-apply editability on all editors.
- `editors.svelte.ts`: `trackEditor` calls `registerVimEditor(editor)`; the three call sites become `applyEditability(editor)`; showing a different file key calls `setVimMode('normal')`. Focus-driven mode changes are Task 6 (do **not** reset the mode in `onDidFocusEditorText`).

- [ ] **Step 1: Write the failing test** `web/src/lib/vim/mode.test.ts`. It covers the `blocksTyping` predicate only; that typing is really blocked is checked in the browser (Step 5, Task 6, Task 10).

```ts
import { describe, expect, it } from 'vitest';
import { settings } from '../settings.svelte';
import { blocksTyping, registerVimEditor, setVimMode } from './mode.svelte';

const editor = {} as never;
const other = {} as never;

describe('blocksTyping', () => {
  it('blocks registered editors outside INSERT while vim is on', () => {
    registerVimEditor(editor);
    settings.vimKeys = true;
    setVimMode('normal');
    expect(blocksTyping(editor)).toBe(true);
    setVimMode('visual-line');
    expect(blocksTyping(editor)).toBe(true);
    setVimMode('insert');
    expect(blocksTyping(editor)).toBe(false);
  });

  it('never blocks unregistered editors (peek previews) or when vim is off', () => {
    setVimMode('normal');
    expect(blocksTyping(other)).toBe(false);
    settings.vimKeys = false;
    expect(blocksTyping(editor)).toBe(false);
    settings.vimKeys = true;
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `corepack pnpm vitest run web/src/lib/vim/mode.test.ts`
Expected: FAIL (module not found). If vitest cannot evaluate the runes module here, add `// @vitest-environment happy-dom` at the top (happy-dom is a devDependency).

- [ ] **Step 3: Implement** the Interfaces, the palette command `{ id: 'vim', label: \`Toggle vim keys (now ${onOff(settings.vimKeys)})\`, run: toggleVimKeys }`, and the SettingsMenu `Vim keys` `menuitemcheckbox` row.

- [ ] **Step 4: Run tests and checks**

Run: `corepack pnpm vitest run web/src/lib/vim && corepack pnpm check`
Expected: PASS, no type errors.

- [ ] **Step 5: Manual check** (Task 10 setup): in a local review the new side shows a block cursor; letters, Enter, Backspace, Cmd+V change nothing; Enter shows `NORMAL mode -- press i to edit`; toggling `Vim keys` off restores typing and the line cursor.

- [ ] **Step 6: Commit**

```bash
git add web/src/lib/settings.svelte.ts web/src/lib/vim/mode.svelte.ts web/src/lib/vim/mode.test.ts web/src/lib/models.ts web/src/lib/editors.svelte.ts web/src/lib/actions.ts web/src/lib/commands.ts web/src/components/SettingsMenu.svelte
git commit -m "feat(web): vim setting and NORMAL mode as read-only editors"
```

---

### Task 6: Dispatcher, editor commands, Esc and focus rules, status chip

**Files:**
- Create: `web/src/lib/vim/commands.ts`, `web/src/lib/vim/dispatch.ts`
- Modify: `web/src/lib/shortcuts.ts` (move the `?` branch above the vim call; call `handleVimKey(e)` as the last branch of `handle()`; `installShortcuts` installs `installVim()`)
- Modify: `web/src/components/Main.svelte` (`data-vim-pane="main"` on the main-area root), `web/src/components/StatusBar.svelte`

**Interfaces:**
- Consumes: Task 1 `KeySequence`, `normalizeKey`, `undoChord`; Task 2 `motionTarget`, `clampNormal`; Task 4 `modeAfterFocus`; Task 5 `vim`, `setVimMode`, `isVimEditor`; `editors.focusedEditor()`, `editors.activeEditor()`; `pushToast`, `pushToastThrottled` (`toasts.svelte.ts`); `back`, `forward`, `openPalette` (`actions.ts`); `getEntry` (`models.ts`); `IS_MAC` (`shortcuts.ts`).
- Produces:
  ```ts
  // dispatch.ts
  export function handleVimKey(e: KeyboardEvent): boolean; // true = consumed (caller preventDefault + stopPropagation)
  export function installVim(): () => void;                // Esc bubble listener, focusin rules, per-editor selection listeners
  // commands.ts
  export interface VimTarget { editor: monaco.editor.ICodeEditor | null }
  export function runEditorCommand(editor: monaco.editor.ICodeEditor, command: VimCommand, count: number | null): Promise<void>;
  export function isEditable(editor: monaco.editor.ICodeEditor): boolean;        // getEntry(model.uri)?.editable
  export function textLines(model: monaco.editor.ITextModel): TextLines;
  ```

`handleVimKey(e)`:
1. `!settings.vimKeys` -> false.
2. Resolve the target per the 1.6 contexts table (main editor text via `focusedEditor()`; body or `[data-vim-pane="main"]` with `workspace.view.kind` in `diff | single | placeholder | error`; `[data-vim-pane="tree"]`). None -> false. Main editor in INSERT -> false.
3. `undoChord(e, IS_MAC)` with a main editor in NORMAL/VISUAL: editable -> `model.undo()` / `model.redo()` (quiet), true; read-only -> false.
4. `input = normalizeKey(e, IS_MAC)`; null -> false.
5. `result = seq.feed(input, context)`; `vim.pending = seq.pending`; while pending, a 1000 ms timer resets `seq` and clears `vim.pending`.
6. `pass` -> false. `cancelled` / `pending` -> true. `swallow` / `hint` -> true, plus (not on `e.repeat`): in an editable editor, the first time this page load -> `Vim keys on -- i to edit, ? for keys`; otherwise `hint` toasts per 1.4 (throttled 5000 ms); `swallow` stays silent after onboarding. `command` with `e.repeat && !result.repeat` -> true without running.
7. Editor commands need `target.editor` (focused first when the context came from body); without one, swallow. `back`/`forward` -> actions; `exLine` -> `openPalette(':')`; `showUnchanged`/`hideUnchanged` -> `setHideUnchanged(false|true)` in `actions.ts` (`updateSettings({ hideUnchanged })` + `editors.applySettings()`); review-level commands -> Task 7/8 (not routed in this task; consumed and ignored).

`runEditorCommand` (`n = count ?? 1`, Monaco calls with source `'vim'`):
- Unless `command === 'hover'`: `editor.trigger('vim', 'editor.action.hideHover', null)` first.
- Motions in NORMAL: `down`/`up` -> `cursorMove { to, by: 'wrappedLine', value: n }` then `clampNormal`; the rest -> `motionTarget(textLines(model), pos, motion, count)`, `setPosition(target, 'vim')`, `revealPosition(target)` (minimal scroll); `firstLine`/`lastLine` reveal in center if outside the viewport.
- In VISUAL / V-LINE: target = `motionTarget(..., head, motion, count)` (`down`/`up` by model line; `viewport*` from `getVisibleRanges()`; half/full page as `down`/`up` with the visible line count); `head = target`; `setSelection(visualSelection(text, anchor, head, kind), 'vim')`; `revealPosition(head)`. No collapsing.
- `halfPageDown/Up` (NORMAL): `h = floor(visibleLines / 2) * n`; `cursorMove { to, by: 'wrappedLine', value: h }` + `editorScroll { to, by: 'line', value: h }`. `pageDown/Up`: `cursorMove` by `visibleLines * n` + reveal. `scrollLineDown/Up`: `editorScroll { by: 'line', value: n }`, keep the cursor in the viewport.
- `viewportTop/Middle/Bottom`: `cursorMove { to: 'viewPortTop' | 'viewPortCenter' | 'viewPortBottom' }` then `clampNormal`.
- `scrollCenter`: `revealLineInCenter(line)`; `scrollTop`: `setScrollTop(getTopForLineNumber(line))`; `scrollBottom`: `setScrollTop(getTopForLineNumber(line) + lineHeight - layoutInfo.height)`.
- `definition` `typeDefinition` `implementation` `references` `hover`: `editor.action.revealDefinition`, `editor.action.goToTypeDefinition`, `editor.action.goToImplementation`, `editor.action.referenceSearch.trigger`, `editor.action.showHover`.
- `undo`/`redo` (editable; else `Read-only file`): up to `n` times while `model.canUndo()` / `canRedo()`, await `model.undo()` / `redo()`; toast `Undid k change(s)` / `Redid k change(s)` or `Already at oldest change` / `Already at newest change`.
- `insert` `append` `insertLineStart` `appendLineEnd` `openBelow` `openAbove` (editable; else `Read-only file`): position the cursor (`a`: column + 1; `A`: line max column; `I`: first non-blank), `setVimMode('insert')`, then for `openBelow`/`openAbove` trigger `editor.action.insertLineAfter` / `editor.action.insertLineBefore`.
- `visual`/`visualLine`: `anchor = head = position`, mode `visual`/`visual-line`, `setSelection(visualSelection(...), 'vim')`; same key again -> collapse to head, NORMAL; the other key switches kind.
- `yank`: write `model.getValueInRange(selection)` with `navigator.clipboard.writeText`, toast `Copied N line(s)` (N = selected lines), or `Clipboard not available`; collapse, NORMAL.
- `find`/`findNext`/`findPrev`/`wordUnderCursorNext`/`wordUnderCursorPrev`: Task 7.

`installVim()`:
- **Esc** (bubble `window` keydown, no capture, no `defaultPrevented` check): `e.key === 'Escape' && !e.isComposing && settings.vimKeys` with a focused main editor: INSERT -> NORMAL; VISUAL kinds -> collapse to head, NORMAL.
- **Focus** (`document` `focusin`, capture): for `e.target` inside a vim editor's container: inside its `.view-zones` -> `zone-enter`; its text input -> classify `e.relatedTarget`: null -> `window`; inside the same editor's container, in `.view-zones` -> `zone-return`, elsewhere (find, peek, rename, hover widgets) -> `widget-return`; inside another vim editor -> `editor-switch`; anything else -> `page`. `setVimMode(modeAfterFocus(vim.mode, event))`.
- **Selection** (per vim editor, `onDidChangeCursorSelection`): ignore `e.source === 'vim'`. In NORMAL with a non-empty selection and `e.source` `mouse`/`keyboard` -> VISUAL with `visualFromSelection`. In VISUAL kinds: empty selection -> NORMAL; non-empty from `mouse`/`keyboard` -> re-sync `anchor`/`head` with `visualFromSelection`.
- Registering editors: `registerVimEditor` (Task 5) also lets `installVim` attach the selection listener (expose `onVimEditorRegistered(listener)` from `mode.svelte.ts` if needed).

StatusBar: while `settings.vimKeys` and the view is a file view (`diff`, `single`, `placeholder`, `error`), first item `<span class="vim-mode {vim.mode}">` with `NORMAL` / `INSERT` / `VISUAL` / `V-LINE`, then `<span class="showcmd">{vim.pending}</span>` when non-empty; INSERT uses an accent colour.

- [ ] **Step 1: Implement** `commands.ts`, `dispatch.ts`, the `shortcuts.ts` changes (`?` branch moved above; vim last), `data-vim-pane="main"` and the StatusBar chip.

- [ ] **Step 2: Type check and unit tests**

Run: `corepack pnpm check && corepack pnpm test`
Expected: no errors; all tests pass.

- [ ] **Step 3: Manual E2E** (Task 10 setup), local editable review and a read-only range review:
  - Motions and counts from 1.7: `h j k l w b e 0 ^ $ 3$ { } gg G 12G H M L zz zt zb`, and on macOS `Ctrl-d/u/f/b/e/y`; `e` lands on the word's last char; `w` at a line end goes to the next line; `$` on an empty line keeps column 1; `j/k` skip hidden unchanged regions; `zR`/`zM` show/hide them.
  - Holding `j` scrolls; holding the `c` of `]c` shows no toast; showcmd shows `5`, `g`, `gc`, `]`, `^W` and clears after ~1 s or Esc.
  - A hover open (mouse) disappears on `j`.
  - First blocked key in an editable editor shows `Vim keys on -- i to edit, ? for keys` once; later `x`/`dd` show the editing hint, `p` the paste hint, throttled.
  - `i` types; Esc -> NORMAL; `a A I o O` place cursor/line; `u`/`Ctrl-r` undo/redo with toasts, `Already at oldest change` at the bottom; Cmd+Z / Cmd+Shift+Z work in NORMAL; Mod+S saves in both modes.
  - In INSERT: Cmd+F then Esc keeps INSERT; Shift+F12 peek then Esc keeps INSERT; alt-tab to a terminal and back keeps INSERT; clicking the sidebar and back gives NORMAL; `Ctrl-w h` to the old side gives NORMAL.
  - `v` + `jjw` + `y` toasts `Copied 3 lines`; `V` + `j` + Esc clears; a mouse drag or Shift+Down enters VISUAL (chip), `y` copies; a mouse click returns to NORMAL.
  - NORMAL on an editable file: IME input (e.g. macOS Japanese), Cmd+V, Ctrl+K, Ctrl+H, Ctrl+O, Tab, Backspace change nothing.
  - Read-only side / range review: `i`, `u` toast `Read-only file`; motions work; chip NORMAL.
  - Unchanged with vim on and focus in the editor: Alt+J/K, Alt+V, F7/Shift+F7, Mod+P, Mod+K, Mod+B, Cmd+F, Mod+S, Ctrl+G, Ctrl+-, Ctrl+Shift+-, Ctrl+Alt+C (macOS) / Ctrl+Alt+C (Linux), F12, Shift+F12, Mod+F12, Alt+F12, Mod+Shift+O, `?` (help opens in NORMAL, `?` types in INSERT).
  - Tab to a thread card's Reply / Resolve button and press Enter / Space: the button acts; `j` there does nothing.
  - Palette, help overlay, conflict dialog open: vim keys do nothing behind them.
  - `gd gr gi gy K` on a Go identifier; `Ctrl-o` / `Ctrl-i` (macOS) return / go forward.

- [ ] **Step 4: Commit**

```bash
git add web/src/lib/vim/commands.ts web/src/lib/vim/dispatch.ts web/src/lib/vim/mode.svelte.ts web/src/lib/shortcuts.ts web/src/lib/actions.ts web/src/components/Main.svelte web/src/components/StatusBar.svelte
git commit -m "feat(web): vim dispatcher, motions, visual mode, Esc and focus rules"
```

---

### Task 7: Search and jump list

**Files:**
- Modify: `web/src/lib/navigation.ts` (`beginJump`, `commitJump`, `jump`)
- Modify: `web/src/lib/vim/commands.ts` (`find`, `findNext`, `findPrev`, `wordUnderCursorNext/Prev`, `firstLine`/`lastLine` via `jump`)
- Modify: `web/src/lib/vim/dispatch.ts` (`handleVimSearchKey`, find-session focus handling)
- Modify: `web/src/lib/shortcuts.ts` (call `handleVimSearchKey(e)` before the foreign-input check)
- Modify: `web/src/components/Palette.svelte` (`:N` via `jump`)

**Interfaces:**
- Produces:
  ```ts
  // navigation.ts
  export function beginJump(): void;   // save the current position into the current history entry
  export function commitJump(): void;  // push an entry for the editor's current position if its line differs from the saved one
  export function jump(move: () => void | Promise<void>): Promise<void>;
  // dispatch.ts
  export function handleVimSearchKey(e: KeyboardEvent): boolean; // Enter in the find input of an active `/` session
  ```
- `commitJump` pushes `{ loc, viewState }` from `editors.capture()` with `window.history.pushState` exactly like `navigate`, without calling `editors.show`.
- `/` session (`commands.ts` + `dispatch.ts`): `/` -> `beginJump()`, remember `origin = position` and the editor, trigger `actions.find`. `handleVimSearchKey`: plain Enter (no modifiers, not composing) with focus in that editor's find input -> preventDefault; trigger `closeFindWidget`; focus the editor; if the selection is non-empty, `setPosition(selection start, 'vim')` and `commitJump()`, else toast `Pattern not found`; end the session; return true. When focus returns from the widget without that Enter (Esc), restore `origin` and end the session. Mod+F never starts a session.
- `findNext`: for each of `n`: `setPosition(column + 1, 'vim')` (clamped), `await editor.getAction('editor.action.nextMatchFindAction')?.run()`, then collapse the selection to its start (`'vim'`). `findPrev`: same with `previousMatchFindAction`, no nudge. `wordUnderCursorNext/Prev`: `editor.action.nextSelectionMatchFindAction` / `previousSelectionMatchFindAction`, collapsed. All four via `jump(...)`.
- `firstLine`/`lastLine` (NORMAL) and Palette line items (`editors.revealLine`) via `jump(...)`.

- [ ] **Step 1: Implement** the Interfaces.

- [ ] **Step 2: Type check and unit tests**

Run: `corepack pnpm check && corepack pnpm test`
Expected: no errors; all tests pass.

- [ ] **Step 3: Manual E2E**:
  - `/foo` Enter: the find bar closes, the block cursor sits on the first match after the original cursor (verify typing already moved Monaco's selection to that match; if Monaco does not move it while typing, trigger `nextMatchFindAction` once before closing and update this plan), NORMAL; `Ctrl-o` returns to where `/` was pressed.
  - `/zzzz` Enter: `Pattern not found`, cursor unchanged. `/foo` Esc: cursor back at the origin.
  - `n` / `N` / `3n` step matches with keys still going to the editor; the find bar re-shows unfocused; Esc hides it; each step is a `Ctrl-o` stop.
  - `*` / `#` on an identifier; `Ctrl-o` walks back through them.
  - `gg`, `G`, `42G`, palette `:42` each create a `Ctrl-o` stop; `j/k` and `]c` within a file do not.
  - Cmd+F, type, Enter: Monaco's normal next-match behaviour (no vim interception).

- [ ] **Step 4: Commit**

```bash
git add web/src/lib/navigation.ts web/src/lib/vim/commands.ts web/src/lib/vim/dispatch.ts web/src/lib/shortcuts.ts web/src/components/Palette.svelte
git commit -m "feat(web): vim search session, n/N/*/#, and jump list entries"
```

---

### Task 8: Review navigation (`]c [c ]f [f ]u [u m M ]t [t gcc gc`)

**Files:**
- Create: `web/src/lib/vim/review.ts`
- Modify: `web/src/lib/navigation.ts` (`navigate` returns `Promise<void>`)
- Modify: `web/src/lib/editors.svelte.ts` (`hunkView`, `revealHunk`, `hasRememberedView`, `activeAttachment`)
- Modify: `web/src/lib/comments/index.ts`, `web/src/lib/comments/controller.svelte.ts`
- Modify: `web/src/lib/vim/dispatch.ts` (routing)

**Interfaces:**
- Consumes: Task 3 `hunkRanges`, `hunkFileOrder`, `planHunkJump`, `hunkReveal`, `stepStops`; Task 7 `jump`; `reviewTree()`, `adjacentFile()`, `findEntry()`, `setViewed()` (`files.ts`); `notify`.
- Produces:
  ```ts
  // navigation.ts
  export function navigate(loc: Location): Promise<void>; // resolves when editors.show() settles
  // editors.svelte.ts (EditorController)
  hunkView(opts?: { waitForDiff?: boolean }): Promise<{ path: string; hunks: Hunk[]; cursorLine: number } | null>;
  revealHunk(hunk: Hunk): void;              // cursor at hunk.start first non-blank; hunkReveal(hunk, visibleLines, 5)
  hasRememberedView(path: string): boolean;  // a view state exists for this review file (new side)
  activeAttachment(): CommentsAttachment | null;
  // comments/index.ts (CommentsAttachment)
  readonly editor: monaco.editor.ICodeEditor;
  threadStops(): { line: number; threadId: string }[]; // one per thread, display order: by afterLine, then order within the zone group
  startCommentAtSelection(): void;
  // vim/review.ts
  export function jumpHunk(direction: 1 | -1, count: number): Promise<void>;
  export function stepFile(direction: 1 | -1, count: number, opts?: { unviewedOnly?: boolean }): Promise<void>;
  export function markViewedAndAdvance(): Promise<void>;
  export function markUnviewed(): Promise<void>;
  export function jumpThread(direction: 1 | -1, count: number): Promise<void>;
  export function commentHere(): void;
  ```
- `hunkView`: null when the current location is not a review file (`workspace.currentPath === null`); `placeholder` / `error` views -> `hunks: []`, `cursorLine: 0`; `single` layout -> `[{ start: 1, end: lineCount }]`; `diff` -> `hunkRanges(diff.getLineChanges() ?? [], side, lineCount)` with `side = !workspace.inline && activeEditor() === diff.getOriginalEditor() ? 'old' : 'new'`. With `waitForDiff`, loop awaiting `onDidUpdateDiff` until `getLineChanges() !== null` (give up after 6000 ms -> `[]`), then wait one `requestAnimationFrame`.
- `jumpHunk` (ignored while one runs): origin = `{ path, line, column, side }` of the current position; build `files` from `hunkFileOrder(reviewTree().order, view.path)` (current file's hunks known, others `null`); loop at most `files.length + 1` times on `planHunkJump`: `load` -> `await navigate({ kind: 'review-file', path })`, fill its hunks from `hunkView({ waitForDiff: true })` (`[]` if the shown path differs); `move` -> navigate there if not shown, `editors.revealHunk(hunk)`, return; `end` -> with a hunk: as `move`; without: if the walk left the origin file, `await navigate(origin)`; toast `Last change in review` / `First change in review`; return. `hunkView()` null -> toast `Not a diff -- ]f opens the next review file`.
- `stepFile`: walk `adjacentFile(path, direction, opts)` up to `count` times; none -> today's messages (`Last file` / `First file` / `All files viewed`); else `openAtFirstHunk(path)`: `remembered = editors.hasRememberedView(path)`; `await navigate(...)`; if `!remembered`, reveal the first hunk of `await editors.hunkView({ waitForDiff: true })`.
- `markViewedAndAdvance`: if the current entry is not viewed, `await setViewed(entry, true)`; then the next unviewed file via `openAtFirstHunk`, or `All files viewed`. `markUnviewed`: `setViewed(entry, false)` when viewed; no navigation.
- `jumpThread`: `stops = editors.activeAttachment()?.threadStops() ?? []`; `currentIndex` = index of the last thread jumped to (module state `{ path, threadId }`) if the cursor is still on its line; `stepStops(...)` -> `index`: inside `jump(...)`: `setPosition(stop.line, 'vim')`, `revealThread(stop.threadId)`; `exhausted` with `last`: reveal it and toast `Last comment in this file` / `First comment in this file`; otherwise `No more comments in this file`.
- `commentHere`: `editors.activeAttachment()?.startCommentAtSelection()` (cursor line in NORMAL; the selection in VISUAL kinds); the composer taking focus sets NORMAL (`zone-enter`).
- Routing: `nextHunk`/`prevHunk` -> `jumpHunk(±1, n)`; `nextFile`/`prevFile` -> `stepFile(±1, n)`; `nextUnviewed`/`prevUnviewed` -> `stepFile(±1, n, { unviewedOnly: true })`; `markViewed` -> `markViewedAndAdvance()`; `markUnviewed` -> `markUnviewed()`; `nextThread`/`prevThread` -> `jumpThread`; `comment` -> `commentHere()`. All work with `editor === null` except `jumpThread`/`comment` (toast `No more comments in this file` / swallow).

- [ ] **Step 1: Implement** the Interfaces. `threadStops` comes from `computePlacement()` groups (`afterLine` and each `threads[i].thread.id`); `startCommentAtSelection` reuses the action's `run` closure.

- [ ] **Step 2: Type check and unit tests**

Run: `corepack pnpm check && corepack pnpm test`
Expected: no errors; all tests pass.

- [ ] **Step 3: Manual E2E** (Task 10 setup review):
  - `]c` walks hunks; a short hunk is centered, a tall one starts 5 lines below the top; at the last hunk it opens the next file at its first hunk with no toast; `[c` from the first hunk lands on the previous file's last hunk.
  - `3]c` with one hunk left lands on the second hunk of the next file.
  - Generated and binary files are skipped; added/deleted files count as one hunk; the whitespace-only file (ignore-whitespace on) is passed through.
  - At the last hunk of the review: `Last change in review`, no wrap; from a file after which nothing has hunks: back at the original position + toast.
  - Old side in side-by-side: `]c` follows old-side hunks; inline: new-side hunks incl. pure deletions.
  - From a binary placeholder with body focus: `]c`, `]f`, `m` work.
  - `]f` to a never-visited file lands on its first hunk; `[f` back restores where you were; `2]f`, `]u`, `[u` likewise.
  - `m` on an unviewed file marks it and advances; on a viewed file only advances; `M` unmarks without moving; Alt+V still toggles.
  - `]t`/`[t` on both sides and in inline mode (incl. old-side threads mapped into the modified editor, and two threads on one line): every thread is visited once, collapsed/resolved ones expand; `Ctrl-o` returns; no threads: `No more comments in this file`.
  - `gcc` opens the composer for the cursor line; `Vjj` + `gc` and a mouse selection + `gc` for the selected lines; typing goes to the composer; Esc keeps the draft and the editor is back in NORMAL; Mod+Enter submits.
  - Plain GOROOT file after `gd`: `]c` -> `Not a diff -- ]f opens the next review file`; `]f` opens the first review file; `i` -> `Read-only file`.

- [ ] **Step 4: Commit**

```bash
git add web/src/lib/vim/review.ts web/src/lib/navigation.ts web/src/lib/editors.svelte.ts web/src/lib/comments/index.ts web/src/lib/comments/controller.svelte.ts web/src/lib/vim/dispatch.ts
git commit -m "feat(web): vim review navigation across hunks, files and threads"
```

---

### Task 9: Panes and the file tree (`Ctrl-w`, Enter / Space / `/`)

**Files:**
- Modify: `web/src/lib/vim/review.ts` (`focusPane`)
- Modify: `web/src/lib/editors.svelte.ts` (`currentPane`, `availableSides`, `focusSide`)
- Modify: `web/src/lib/workspace.svelte.ts` (`treeFocusPending: false`)
- Modify: `web/src/lib/actions.ts` (`focusFileTree`, `openFile(path, opts?)`)
- Modify: `web/src/components/FileTree.svelte` (`data-vim-pane="tree"` on the list, keys, focus effect)
- Modify: `web/src/lib/vim/dispatch.ts` (routing)

**Interfaces:**
- Consumes: Task 4 `paneTarget`, `newLineToOriginalAnchor`, `oldLineToModifiedAnchor`, `mapColumn`; Task 8 `navigate(): Promise<void>`.
- Produces:
  ```ts
  // editors.svelte.ts
  currentPane(): 'old' | 'new' | null;   // focused main editor's side
  availableSides(): ('old' | 'new')[];   // ['old', 'new'] for a side-by-side diff, ['new'] otherwise
  focusSide(side: 'old' | 'new'): void;  // maps the cursor line to the other side, focuses, reveals if outside the viewport
  // actions.ts
  export function focusFileTree(): void;  // showSidebarTab('files'); workspace.treeFocusPending = true
  export function openFile(path: string, opts?: { focusEditor?: boolean }): void; // awaits navigate, then editors.focus()
  // vim/review.ts
  export function focusPane(move: 'left' | 'right' | 'next'): void;
  ```
- `focusSide`: new -> old via `newLineToOriginalAnchor`, old -> new via `oldLineToModifiedAnchor` (on `diff.getLineChanges() ?? []`); column via `mapColumn` on the two line texts, else first non-blank; `setPosition(..., 'vim')`; the diff editor keeps both sides' scroll in sync.
- `focusPane`: `current = focus in the tree ? 'tree' : editors.currentPane() ?? 'new'`; `available = ['tree', ...editors.availableSides()]`; target `tree` -> `focusFileTree()`, side -> `editors.focusSide(side)`.
- FileTree: `$effect`: when `workspace.treeFocusPending && listEl`, set it to `false`, select the current file and focus `listEl` (one-shot; a remount without a pending request does nothing). `onListKey`, only when `settings.vimKeys`: Enter on a file -> `openFile(path, { focusEditor: true })`; Space on a file -> `openFile(path)`; `/` -> `filterEl.focus()` + preventDefault. Directories, filter-box Enter, row clicks and vim-off behaviour are unchanged.

- [ ] **Step 1: Implement** the Interfaces and routing (`paneLeft/Right/Next` -> `focusPane('left'|'right'|'next')`).

- [ ] **Step 2: Type check and unit tests**

Run: `corepack pnpm check && corepack pnpm test`
Expected: no errors; all tests pass.

- [ ] **Step 3: Manual E2E**:
  - Side-by-side: `Ctrl-w h` new -> old -> tree, `Ctrl-w l` back; the cursor lands on the corresponding line (unchanged line: same code; changed line: end of the replaced block); viewports stay aligned; `Ctrl-w w` and `Ctrl-w Ctrl-w` cycle; `Ctrl-w Ctrl-h` / `Ctrl-w Ctrl-l` work.
  - Inline / added file: `Ctrl-w h` editor -> tree, `Ctrl-w l` back.
  - Sidebar collapsed (Mod+B) or on Comments: `Ctrl-w h` opens Files with the current file selected; collapsing and reopening the sidebar later does not steal focus.
  - Tree with vim on: Enter opens and focuses the editor; Space opens and keeps focus; `/` focuses the filter; filter Enter and row clicks behave as before. With vim off: Enter/Space/`/` behave exactly as before this branch.

- [ ] **Step 4: Commit**

```bash
git add web/src/lib/vim/review.ts web/src/lib/editors.svelte.ts web/src/lib/workspace.svelte.ts web/src/lib/actions.ts web/src/components/FileTree.svelte web/src/lib/vim/dispatch.ts
git commit -m "feat(web): Ctrl-w pane focus with line mapping and vim file tree keys"
```

---

### Task 10: Discoverability, docs, and the full E2E pass

**Files:**
- Modify: `web/src/lib/shortcuts.ts` (`SHORTCUT_GROUPS`: group type gets `vim?: boolean`; `Vim (NORMAL mode)` group)
- Modify: `web/src/components/HelpOverlay.svelte`, `web/src/lib/commands.ts` (`vimKeys?: string` on `Command`), `web/src/components/Palette.svelte:291`
- Modify: `docs/DESIGN.md` §7 Shortcuts bullet and §9 Code layout, `README.md:30`

**Interfaces:**
- Produces: `interface ShortcutGroup { title: string; vim?: boolean; items: ShortcutInfo[] }`.

- [ ] **Step 1: Help group** `Vim (NORMAL mode)` (formatKeys notation; `Ctrl+W H` renders `⌃W H` on macOS):
  - `['j', 'k', 'h', 'l']` Move (counts: `5j`); `['w', 'b', 'e']` Words; `['0', '^', '$']` Line start / first non-blank / end; `['{', '}']` Previous / next empty line; `['gg', 'G']` First / last line (`{N}G`: line N); `['H', 'M', 'L']` Top / middle / bottom of screen; `['zz', 'zt', 'zb']` Scroll cursor to center / top / bottom; `['zR', 'zM']` Show / hide unchanged regions
  - `['Ctrl+D', 'Ctrl+U', 'Ctrl+F', 'Ctrl+B', 'Ctrl+E', 'Ctrl+Y']` Half page / page / line scroll (macOS only; elsewhere these keep their usual meaning)
  - `['/', 'n', 'N']` Find (Enter accepts), next / previous match; `['*', '#']` Next / previous occurrence; `[':N', ':w']` Go to line / save (`:wq`, `:x` too)
  - `[']c', '[c']` Next / previous change (crosses files); `[']f', '[f']` Next / previous file; `[']u', '[u']` Next / previous unviewed file; `['m']` Mark viewed and go to the next unviewed file; `['M']` Mark unviewed; `[']t', '[t']` Next / previous comment in this file; `['gcc']` Comment on line; `['v gc', 'V gc']` Comment on selection
  - `['gd', 'gy', 'gi', 'gr', 'K']` Definition / type definition / implementations / references / hover; `['Ctrl+O', 'Ctrl+I']` Back / forward (Ctrl+I macOS only)
  - `['Ctrl+W H', 'Ctrl+W L', 'Ctrl+W W']` Focus left / right / next pane (macOS; the browser takes Ctrl+W elsewhere)
  - `['v', 'V', 'y']` Visual / visual line / copy; `['i', 'a', 'o', 'O']` Insert (editable files); `['u', 'Ctrl+R']` Undo / redo; `['Esc']` Close widget, leave insert / visual
  - `['Enter', 'Space', '/']` File tree: open + focus editor / preview / filter
- [ ] **Step 2: HelpOverlay** -- a `vim: true` group with `!settings.vimKeys` gets the title `Vim (NORMAL mode) (off -- turn on in View settings)`.
- [ ] **Step 3: Palette hints** -- `vimKeys`: next-file `]f`, prev-file `[f`, next-unviewed `]u`, viewed `m`, next-change `]c`, prev-change `[c`, back `Ctrl+O`, forward `Ctrl+I` (macOS only, else omit), save `:w`, references `gr`, implementations `gi`, type-definition `gy`; rendered as an extra `<kbd>` before `keys` when `settings.vimKeys`.
- [ ] **Step 4: Docs** -- `docs/DESIGN.md` §7 Shortcuts bullet, append: "Vim keys (on by default; View settings or the palette turn them off): NORMAL / INSERT / VISUAL (NORMAL keeps editors read-only; `i` edits), motions with counts, `/ n N * #`, `]c`/`[c` across files, `]f`/`[f`, `]u`/`[u`, `m`/`M`, `]t`/`[t`, `gcc`/`gc`, `gd gy gi gr K`, a jump list on `Ctrl-o`/`Ctrl-i`, `Ctrl-w h/l/w`, `:N :w :wq :x`; full list in the help overlay." §9: add `web/src/lib/vim/` (keymap, motions, hunks, stops, windows, ex, focus: pure + tested; mode, commands, review, dispatch). `README.md:30`: "... press `?` for the keyboard shortcuts, including vim keys (on by default; turn off in the View settings menu)."
- [ ] **Step 5: Check, test, build**

Run: `corepack pnpm check && corepack pnpm test && corepack pnpm build`
Expected: no errors; all tests pass; build succeeds.

- [ ] **Step 6: Full manual browser E2E** -- setup (check ports first; never kill processes you did not start):

```bash
lsof -i :4499 || true                        # pick another port if taken
export GUTTER_HOME=$(mktemp -d)              # keep reviews out of ~/.gutter
corepack pnpm build
# Test repo: copy fixtures/go-sample into a temp dir, git init + commit, then working-tree edits producing:
#   a modified Go file with 3+ hunks incl. a pure deletion and a tall hunk (> 40 lines), an added file, a deleted file,
#   a whitespace-only change, a generated file (`// Code generated ... DO NOT EDIT.`), a small binary file;
#   two comment threads on one line and one on the old side via `node <gutter>/bin/gutter.js add ...` (use --side old).
# Editable review: in the test repo run `node <gutter>/bin/gutter.js --no-open --port 4499` (Bash tool, run_in_background).
# Read-only review: commit the edits and open `node <gutter>/bin/gutter.js HEAD~1..HEAD --no-open --port 4499`.
```

Checklist (record failures with repro steps):
- [ ] Modes: NORMAL by default (chip, block cursor) in editable and read-only reviews; `i`/Esc; onboarding toast once; nothing types in NORMAL (letters, Enter, Backspace, Tab, Cmd+V, Ctrl+K/H/O, IME).
- [ ] Esc order: suggest/find/peek/hover close first and keep the mode; then INSERT -> NORMAL; then VISUAL -> NORMAL; Esc cancels a pending `3g`.
- [ ] Focus: alt-tab back keeps INSERT; sidebar/palette round trips give NORMAL; composer return gives NORMAL; `Ctrl-w` side switch gives NORMAL.
- [ ] Motions + counts (1.7), showcmd + timeout, held `j` repeats, held `c` after `]c` silent, hovers hide on motion, macOS-only Ctrl keys inert elsewhere (if a Linux/Windows browser is available).
- [ ] Visual: `v`/`V` with motions incl. `w e } G`, mouse drag and Shift+arrows enter VISUAL, `y` toast, `gc` on selections, find matches do not enter VISUAL.
- [ ] Search: `/` Enter / Esc / not found, `n N * #`, jump list for `gg G {N}G :N / n N * # ]t`, none for `j k ]c`.
- [ ] Hunks: in-file reveal rule, cross-file both directions, counts across files, skipping rules, end-of-review toasts and return to origin, old side, inline mode, from placeholders and body focus.
- [ ] Files: `]f [f ]u [u` + counts with first-hunk landing and view restore; `m` / `M`; Alt+J/K/V unchanged.
- [ ] Threads: `]t [t` both sides, inline, same-line threads; `gcc`, `V`+`gc`, mouse selection + `gc`; draft kept on Esc; Mod+Enter submits.
- [ ] Panes: `Ctrl-w h/l/w` and Ctrl variants with line mapping, inline, collapsed sidebar, Comments tab; one-shot tree focus.
- [ ] Tree (vim on): Enter, Space, `/`; vim off: unchanged.
- [ ] LSP + history: `gd gy gi gr K`; `Ctrl-o`/`Ctrl-i` for same-file and cross-file jumps; GOROOT file read-only, motions work, `]c` toast.
- [ ] `:42`, `:w`, `:wq`, `:x` (dirty file saved; read-only toasts `This file is read-only here`), `:q` toast.
- [ ] `zR` / `zM` and the View settings checkbox agree.
- [ ] Overlays (palette, help, conflict dialog: edit the file on disk while dirty, then save): vim inert behind them.
- [ ] Buttons in thread zones and the toolbar respond to Enter/Space; vim ignores them.
- [ ] Every shortcut listed in the help overlay outside the vim group still works with vim on.
- [ ] Vim off: typing, cursor, Esc, tree keys behave exactly as before this branch.
- [ ] Narrow window (< 1000 px, inline) and back: chip, `]c`, `Ctrl-w` correct.
- [ ] Help overlay shows the vim group and the off suffix; palette shows `]f` next to `Alt+J` only while vim is on.
- [ ] `git diff main -- . | grep -c $'\xe2\x80\x94'` prints `0` (no em dash).

- [ ] **Step 7: Stop the server** with TaskStop, remove the temp `GUTTER_HOME` and test repo.

- [ ] **Step 8: Commit**

```bash
git add web/src/lib/shortcuts.ts web/src/components/HelpOverlay.svelte web/src/lib/commands.ts web/src/components/Palette.svelte docs/DESIGN.md README.md
git commit -m "docs: vim keys in help, palette hints, design and README"
```

---

## Deviations

Recorded during implementation (subagent-driven, per-task spec + quality review, final whole-branch review).

1. **`M` collision (1.7):** the table bound `M` to both viewport-middle and mark-unviewed. NORMAL `M` = mark unviewed; `M` = viewport middle only in VISUAL. Help shows `H L` "Top / bottom of screen (M: middle, in VISUAL)".
2. **`visualFromSelection(text, sel)`** takes `TextLines` first (Task 2 signature had none): a forward selection ending at column 1 of a later line (Shift+Down, triple-click) maps its head to the previous line's end; the backward anchor likewise; an empty selection maps head = anchor.
3. **`stepStops`** reports the farthest stop reached when the first stop after the cursor is already the edge (count > 1).
4. **Placeholder / notice views** (`clearShown`) also reset the mode to NORMAL (1.4 "a different file is shown").
5. **Focus origins (1.4):** a null `relatedTarget` is not always "window regain"; the previous focus holder is tracked (focusin, focusout + deferred check, pointerdown on editor chrome), so body clicks / palette round trips give NORMAL and alt-tab back, peek/rename/find close and scrollbar/minimap/gutter clicks keep the mode.
6. **Esc over a hover (1.5):** Monaco's hover does not stop Esc; a capture-phase marker keeps the mode when Esc only closes a hover.
7. **j/k column memory:** vim-style remembered column (curswant); `j`/`k` do not move on the first/last line (Monaco's `allowMoveOnEdgeLine` would).
8. **Ctrl-d/u/f/b** move by view lines and keep the cursor's screen row via `setScrollTop`, then reveal horizontally only (`revealColumn`, `setScrollLeft`); **Ctrl-e/y** use `editorScroll` by `wrappedLine` + `revealCursor`. `hideHover` runs once in the dispatcher.
9. **Search:** `/` nudges the cursor one column right before opening find (Monaco's `cursorMoveOnType` matches at the start position inclusively); Enter on a seeded-but-untyped string runs next-match once; "found" is read from the find state. `*`/`#` select the keyword first so they always land on a different occurrence (follow the find widget's whole-word / case toggles; not vim whole-word). Search lives in new `vim/search.ts`.
10. **`]c` walk** awaits any in-flight load, yields silently to foreign navigation (show counter), waits for the diff before landing in reopened files, and waits for a pending `]f`/`]u`/`m` landing (so `]f]c` lands on the second hunk). VISUAL `]c` extends the selection.
11. **`Ctrl-w`** ends VISUAL first; body focus uses the active editor's side; `paneTarget` treats a hidden pane as rightmost and returns null for "no move"; on binary / too-large / error views Enter or `Ctrl-w l` from the tree moves focus to the body (review-level context). `revealColumn`/`textLines` moved to new `vim/view.ts` (import cycle).
12. **`[data-vim-pane="main"]`** removed (unreachable without a tabindex); the body is the review-level context.
13. **`gcc`** in NORMAL comments on the cursor line only (never a stale Monaco selection); VISUAL `gc` uses the selection.
14. **Off macOS:** Alt + ASCII letter is left to Monaco (find toggles Alt+C/W/R/P); in NORMAL/VISUAL a Ctrl chord bound in some mode is swallowed (Ctrl+O / Ctrl+R never reach the browser from VISUAL; on macOS Ctrl+E/Y/I in VISUAL are swallowed too).
15. **Esc from INSERT** moves the cursor one character left (vim), not past column 1.
16. **Peek previews are read-only while vim is on** (superseded round 1, M2): they are not vim editors, so no mode applies there; `readOnly` in every mode with the message `Read-only preview while vim keys are on -- open the file to edit`. With vim off they follow the model's editability as before.
17. Help insert row is `i a I A o O`; `:q` is mentioned in help and DESIGN; DESIGN notes the macOS-only Ctrl keys.

Round 1 fixes (review `REVIEW-round1.md`, `REPORT-explore.md`, `REPORT-auto.md`):

18. **Focus follows the shown file:** `reveal()` focuses the new editor whenever focus is on body or in either editor host (not in a comment zone), so also from the host that the switch hid (diff <-> single layout, both directions); `revealHunk` uses the same rule. The dispatcher treats focus left in a hidden editor like body focus (NORMAL, acts on `activeEditor()`), so keys never move or edit a file that is not on screen.
19. **Jump list coalescing (M1):** a jump less than 500 ms after the previous jump push, from the entry that push created and in the same file, updates that entry (`replaceState`) instead of pushing; `beginJump` no longer writes the URL (the 400 ms debounced hash does). At most one History API call per key, wrapped in try/catch (Safari throws when throttled). Pure rule: `coalescesWithPreviousJump` in `history.ts`.
20. **Chip = what the next key does (B2):** focus moving anywhere outside the editors and their own widgets (body after a non-chrome click, tree, palette, toolbar) sets NORMAL at once. Deviation 5 is kept: an editor-chrome click that drops focus to body (the comment glyph lane calls `preventDefault`) gives focus back to the editor and keeps the mode.
21. **`H` / `M` / `L`:** the target line is picked among the fully visible lines (visible ranges, so hidden regions are skipped), first non-blank, `setPosition` without a reveal (Monaco's cursor reveal pads by the sticky-scroll lines). Pure part: `screenLine` in `motions.ts`. Lines under the sticky-scroll header count as on screen.
22. **`Tab` / `Shift+Tab`** are swallowed in NORMAL / VISUAL when an editor has focus (Monaco ignores them in readOnly editors, so the browser moved focus to a far-away button). INSERT and body focus are unchanged.
23. **`zR` / `zM` and the View-menu toggle** reveal the cursor line (centered when off screen) after the regions change.
24. **File stepping deduped:** Alt+J/K, `]f [f ]u [u`, `m` and Alt+V share `adjacentFileTarget` / `markViewedTarget` (`actions.ts`); vim keeps only the first-hunk landing. No unviewed target: `No other unviewed files` while the current file is unviewed, else `All files viewed`. Alt+V and `m` on a plain (non-review) file now go to the next unviewed file (Alt+V did nothing there before); Alt+V toasts `All files viewed` when none is left.
25. **`]t` past the last thread** while the other side of a side-by-side diff has threads: `No more comments on this side -- Ctrl-w h for the old side` (on the new side) / `... -- Ctrl-w l for the new side` (on the old side). Broader than "threads only on the other side": the in-file message would be wrong in both cases.
26. **Landings give way to the user (m1):** the `]f [f ]u [u m` first-hunk landing and the `]c` walk's landing are skipped when the user acted while the file loaded: an editor command, a click, a mouse or keyboard cursor change, or a mode change (`noteUserInput` / `userInputCount` in `mode.svelte.ts`). Review-level keys (`]c` after `]f`) chain as before.
27. **`]c` walk:** a 10 s deadline per walk (toast `Gave up waiting for the file to load`; later `]c` works). `]c` / `[c` pressed during a walk are queued (signed sum) and walked from where it lands, instead of being dropped. The loop is `walkHunks` in `hunks.ts` with injected `load` / `show` (unit tested); `review.ts` wires it to `navigate` and `hunkView`.
28. **V-LINE `y`** copies whole lines from the visual anchor/head, also after a char-wise mouse or Shift+arrow selection.
29. **VISUAL entered with the mouse:** NORMAL-only keys (`gd`, `/`, `]f`, `:`...) leave VISUAL and run as NORMAL (`KeySequence.feed` fallback context, `viaFallback`). VISUAL from `v` / `V` or Shift+arrows still swallows them. Keys bound in VISUAL keep their VISUAL meaning (`M`, `gc`).
30. **Tree `Enter`** focuses the editor only when focus is still where it was when the load started.
31. **Palette:** "Toggle viewed" has no vim hint (`m` never un-views); vim hints use `<C-o>` / `<C-i>`.
32. **Help overlay:** Ctrl keys in vim notation in the vim group (`<C-w>h`, `<C-d>`...); alternatives are separated by commas in every group (`/` is a key). The Ctrl scroll row is split in three.
33. **Mode chip:** a pill per mode on the theme tokens (NORMAL neutral and bold, INSERT `--success`, VISUAL / V-LINE `--warn`); showcmd at 12 px semibold.
34. **Tree filter:** `data-vim-pane="tree-filter"`; `Ctrl-w` sequences work there (handled before the foreign-input check), so `Ctrl-w l` goes to the editor. Esc already cleared a non-empty filter and otherwise returned to the list; Enter still opens the first match. `j` / `k` in the list already worked (`onListKey`, pinned by E2E T2).
35. **Esc from a composer / reply / edit box** puts the cursor on the zone's line (first non-blank) whenever it is elsewhere, not only when it is off screen.
36. **Feedback:** `:w` / `:wq` / `:x` and the palette's Save toast `Saved <path>` or `No changes to save` (Mod+S stays quiet); toggling vim toasts `Vim keys on` / `Vim keys off`; `M` toasts `Marked unviewed`.
37. **First open of a diff** (no remembered view, no line or line 1): when line 1 is in a hidden unchanged region, the cursor moves to the first shown line once the diff is computed, so Ln/Col match the drawn cursor.
38. **`o` / `O`** type the newline like Enter (Monaco auto-indent), so the newline and the first typed word share one undo stop; `O` gives the new line the current line's indentation. Monaco still puts an undo stop between typed words, so vim's one-undo-per-insert is not reproduced.
39. **A click past the line end** in NORMAL puts the cursor on the last character, like `$`. A drag that starts past the end therefore anchors on the last character (vim-like, unlike Monaco with vim off).

Round 2 fixes (`REVIEW-round2.md`, `REPORT-explore-round2.md`):

40. **History writes (R2-M1, supersedes 19's "one call per key"):** every `pushState` / `replaceState` goes through one guarded writer. A refused push (Safari's throttle) rolls our entry back: the file still opens and the refused stop is not in the jump list; the first Ctrl-o (or Back) from that file shows the file before it (deviation 55). Chrome drops bursts silently instead of throwing, so there our history can still hold an entry the browser lacks. URL-only replaces (a coalesced jump, the debounced cursor hash) are throttled to one per 150 ms, trailing edge (`throttleDelay` in `history.ts`).
41. **Focus rules as a reducer:** `nextFocus` (`focus.ts`, table-tested) decides holder, mode and refocus; `dispatch.ts` only classifies the DOM and applies it. Editor content with its own selectable text (comment zones, overlay and content widgets) is not chrome: focus stays on body (NORMAL), so comment text can be selected and copied. Correction to 20: the comment glyph lane keeps focus by itself (`preventDefault`); the refocus path is for chrome clicks that do drop focus.
42. **Tab / Shift+Tab** are swallowed on macOS only (amends 22): elsewhere `Ctrl-w` closes the tab, so Tab must stay the way out of an editor (no keyboard trap).
43. **`O`** types Enter at the end of the line above, with Monaco's auto-indent like `o` (supersedes 38's "current line's indentation", which left the indent selected under a closing brace).
44. **Ctrl-w advice off macOS:** the `]t` other-side toast says `No more comments on this side -- click the old side for its comments`; help's tree row names `<C-w>l` on macOS only. No other vim copy names Ctrl-w off macOS (the help Ctrl-w row says macOS).
45. **Walk and landing deadlines are per step** (10 s per file load or diff wait). A timed-out walk returns to its origin, which also cancels the stalled load, unless someone else navigated meanwhile: then it stops silently (the decision is in `walkHunks`, unit tested). One `LandingGuard` (others' navigations, user input, mode) serves the `]c` walk and the `]f [f ]u [u m` landing.
46. **Vim-off gating:** the comment-box return to the zone's line, the first-file landing and the hidden-line clamping apply only with vim on; Alt+V is back to its old behaviour (nothing on a plain file, no toast at the end).
47. **Palette:** after a command that leaves focus nowhere (`:12`, `:w`, `:q`, a toggle), focus returns to the editor, as Esc already did.
48. **Hidden unchanged regions (R2-2, supersedes 37):** `gg` / `G` / `{N}G`, `:N`, `zM` and any vim reveal of an explicit line in a diff (links, `:1`) move a cursor inside a hidden region to the nearest shown line, first non-blank (`nearestShownLine` in `motions.ts`).
49. **Opening a review** (the page's first file, no line in the URL, no restored view) lands on the first hunk with vim on, like `]f`.
50. **`:N`** lands on the first non-blank with vim on, like `NG`.
51. **Chip contrast:** `--success-text` / `--warn-text` tokens (light `#176f33` / `#875a00`: 5.1:1 / 5.0:1 on their soft backgrounds; dark unchanged: 4.6:1 / 5.5:1).
52. **Single-layout side:** `currentPane()`, `activeSide()` and `availableSides()` report the side shown (`old` for a deleted file).
53. **Help layout:** the vim group gets its own row in three columns (dialog up to 1080 px), so it fits at 900 px without scrolling; `M` has its own row.
54. **Smaller fixes:** in the tree filter, a key after Ctrl-w that does not finish a pane binding is typed; `v` / `V` after a mouse selection make VISUAL deliberate again (no NORMAL fallback).

Round 3 fixes (`REVIEW-round3.md`):

55. **Refused push:** Back / Ctrl-o from a file whose push was refused shows the current entry (the file before it) instead of going past it; Back stays enabled meanwhile.
56. **Hidden-lines bar:** the diff editor's "N hidden lines" bar (`.diff-hidden-lines-widget`) is chrome, not selectable content: a click on it that drops focus gives it back and keeps the mode (deviation 5). Pure rule: `pointerSpot` in `focus.ts`.
57. **First-file landing** (deviation 49) is cleared when the page's first file is a placeholder or an error, so a later Alt+J does not land on a hunk.

Behaviour changes that still apply with vim off (deliberate):
- Focus follows the shown file when the layout switches (diff <-> single): a pre-existing bug (Alt+J into an added file left focus in the hidden diff editor).
- Jump-list coalescing and the guarded, throttled history writes: robustness for every navigation.
- View-menu "Hide unchanged regions" keeps the cursor line on screen (requested in round 1; the viewport jumped away).
- Palette: focus returns to the editor after a command (Esc already did); Save and `:w` toast `Saved <file>` / `No changes to save`; "Next unviewed file" says `No other unviewed files` while the current file is unviewed.
- Help: comma separators and the wider layout.

Known limit: an `n` burst that ends on its starting line leaves a duplicate Ctrl-o stop; dropping it would need `history.back()` and a popstate round trip. Measured `]f` landing latency, single layout -> diff, first visit: 64-81 ms (headless Chrome), so no fix was needed.

Known limits left as-is (see review notes): `*`/`#` substring matching; `n` after `#` searches forward; remembered column counts characters (tabs); return-to-origin restores the cursor but not the scroll; files a `]c` walk passed through count as visited for `]f`; a foreign navigation during the awaited `]f`/`m` landing (about 100-500 ms) is not detected by the following `]c` walk.

## Browser verification checklist (from reviews)

Beyond the Task 6-10 manual checklists above:
- Task 6: INSERT->status bar click->other side gives NORMAL; INSERT->palette :42 / @symbol gives NORMAL; INSERT+hover+Esc keeps INSERT; Shift+F12 peek/rename Esc keep INSERT (Chrome + Safari/Firefox); Esc in VISUAL leaves on first press with cursor at head, V-LINE on empty line; o/O in diff modified editor; Ctrl-d/u keep screen row across comment zones/hidden regions; Ctrl-e/y never stall; mouse drag/Shift+arrows/Cmd+A enter VISUAL, find matches and gd do not; no TDZ from shortcuts<->dispatch cycle.
- Task 6: long-line j/k reveal; INSERT + scrollbar/minimap/gutter/sash click then text keeps INSERT; Cmd+Tab back keeps INSERT; Cmd+Tab then click other editor -> NORMAL; status bar click then same editor -> NORMAL; peek/rename/find Esc keep INSERT; hover+Esc keeps INSERT, second Esc NORMAL; Safari/Firefox toolbar click activeElement.
- Task 7: focus lands in find input after `/`; widget X close restores origin; accept leaves block cursor at match start; n/N/*/# keep keys in editor, Esc hides bar w/o mode change; Ctrl-o/Ctrl-i one stop each for / n * gg G 42G :42 (old-side revealLine + new-side navigate); Shift+Enter in session = previous match; Mod+F type Enter not intercepted.
- Task 8: center vs top+5 with hideUnchanged on/off; landing after walk returns to a loaded file; whitespace-only/binary/generated skipped; origin return incl. old side; ]c ]f m from placeholder with body focus; ]f first visit vs [f restore; ]t both sides/inline mapped/same-line/collapsed expand/Ctrl-o; gcc, Vjj gc, mouse sel + gc, Esc keeps draft in NORMAL; VISUAL ]c extends selection; GOROOT ]c toast.
- Task 9: side-by-side Ctrl-w h/l/w/Ctrl-h/Ctrl-l landing line+col, viewports aligned, revealColumn on long lines; inline/added editor<->tree; collapsed sidebar / Comments tab -> Files with file selected; collapse/reopen doesn't steal focus; tree vim on Enter/Space//, vim off unchanged; placeholder body focus Ctrl-w h reaches tree; Ctrl-w from VISUAL.
- `]f]c`, `]u]c`, `m]c` typed fast on an unvisited file land on its second hunk; `]f]c` then Ctrl-o or a tree click within the load window (known limit above).
- Tree Enter / `Ctrl-w l` / `Ctrl-w w` on binary, too-large and error rows move focus to the body; `]f` and `Ctrl-w h` work from there.
- `gcc` after a multi-line Mod+F match then Esc comments on the cursor line only.
- Esc from INSERT at end of line, mid line, column 1, and with suggest / find / hover open.
- Off macOS: Alt+C/W/R/P find toggles work in the editor; Ctrl+O / Ctrl+R in VISUAL do nothing.
- Hard reload with vim on and off: no TDZ / "Cannot access before initialization" error (shortcuts.ts <-> dispatch.ts import cycle).
- Peek preview of an editable file: read-only while vim is on, in every mode (deviation 16).
- Hold `n` for 5 s in Safari and in Chrome, then `]f`, a tree click and Ctrl-o: the files open, no throttling error, one jump-list stop for the burst (deviations 19, 40).
- Vim on, in NORMAL and in INSERT: select comment text with the mouse, Cmd+C, paste elsewhere: the comment text (deviation 41).
- INSERT, then double-click "N hidden lines" and type: still INSERT, in the editor (deviation 56).
- `]c` with a stalled fetch (devtools network throttling), then click another file: not dragged back after 10 s (deviation 45).
- Off macOS: Tab / Shift+Tab leave a read-only editor (deviation 42).
