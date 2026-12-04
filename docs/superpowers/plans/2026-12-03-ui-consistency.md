# UI consistency and polish -- implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. One task = one commit. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every action behaves the same and is named the same, whatever triggers it (key, vim key, context menu, palette, button). The UI looks like one compact, keyboard-first system.

**Architecture:** First, a token and shared-class foundation in `web/src/app.css`. Then one **action table** (`web/src/lib/actiontable.ts`) that the palette, help overlay, the new gutter context menu and button titles all read for label, keys and availability. Monaco's built-in navigation UIs (peek, quick outline, F1 palette, context menu) are replaced by gutter's: the locations picker, the palette and the context menu. The remaining commits fix behaviour gaps on top of that.

**Tech stack:** Svelte 5 runes, Monaco 0.57 (`monaco-editor/editor`), vitest (+ `// @vitest-environment happy-dom` for DOM tests), `node:http` server.

**Inputs:** the session's audits (scratch notes, not committed): `audit-actions.md` (ids **A1-A17**), `audit-visual.md` (**V1-V39**) and `audit-live.md` (**L1-L25**, how to run, screenshots). The design answers are in `plan-questions.md` (Q1-Q5, all recommendations accepted). The plan review is `plan-review.md` (**R1-R29**). The base is `ui-consistency` @ 9b18a36.

## Global constraints

- `corepack pnpm check && corepack pnpm test` pass after **every** commit. Single file: `corepack pnpm vitest run <file>`.
- Tests: real implementations, no mocking git or LSP. Test helpers stay logic-free. DOM logic goes in small pure functions, tested with happy-dom where it needs `Element`.
- Never use the em dash character; use `--`. Comment only the non-obvious "why".
- Click targets stay >= 22px high and wide. The visual mark may be smaller inside a larger hit area.
- Alt-letter shortcuts match on `e.code` (`physicalKey()` in `shortcuts.ts`), never `e.key`: macOS Option produces other characters.
- Update `docs/DESIGN.md`, `README.md` and the help text in the same commit that changes the behaviour they describe.
- Commit messages: conventional prefix (`feat:` / `fix:` / `style:` / `refactor:`), ending with the attribution line from the session.
- Manual verification: follow "How to run gutter for testing" in `audit-live.md` (session notes). Build with `corepack pnpm build` and serve on a free port (check `lsof -i :PORT`), using the `testrepo` diff review and the `mdfolder` files review.

### Availability rule (used by Tasks 5, 6, 7, 11)

- **Hidden everywhere** (palette, menu, help): actions that never apply to this review type. These are the diff-only actions in a files review; this matches DESIGN "Files review shell".
- **Shown disabled with a reason** (palette, menu; vim keys toast the same reason): contextual unavailability.
  - Rendered view: "Not available in the rendered view"
  - No code editor: "No code editor"
  - Old side of a changed line: "No language server answer for the old side of a changed line"
  - Rendered toggle in the stream: "Switch to one file to toggle rendered markdown"
  - Language server: the `LspStatus.message`, else "No language server for this file". This applies **only** when `statusForLanguage(lang)?.state === 'unavailable'`. `starting`, `indexing`, `stopped`, `error` and no status at all count as available: the request starts the server and reports its own state (`lsp.ts` `call()` already toasts).

## Review focus (failure modes no single test covers)

1. **Old-side (base) editor:** every LSP action, from any surface, either works through the base->head mapping or is disabled with the old-side reason. It is never silently a no-op (Tasks 5, 6, 7).
2. **Rendered markdown view:** LSP, comment-at-line and permalink actions are disabled with a reason in the palette and the menu, and vim `gd` / `gcc` / `/` toast the same reason (Tasks 5, 7).
3. **Focus after every overlay closes** (palette, picker, help, context menu, drawer, settings): focus returns where it was, or goes to the navigation target. It never lands on `body` unless that was the origin (Tasks 7, 8, 9).
4. **Same-file navigation stays in the current view:** a definition / reference / symbol in the same file never switches the stream to one-file view or pushes a full history entry. Only cross-file jumps follow `navigate()` (Tasks 6, 11).
5. **Lazily started language servers:** on a fresh page, or after the 30-minute idle stop, LSP actions are enabled and the first request starts the server (Tasks 5, 7).

## Execution waves (file overlap)

Tasks in one wave touch disjoint source files and may run in parallel worktrees. Waves run in order. The only shared files inside a wave are `docs/DESIGN.md` / `README.md`, where each task edits only its own paragraph.

| Wave | Tasks | Why this grouping |
|---|---|---|
| 1 | 1 -> 2 -> 3 | serial: each touches nearly every component's `<style>` |
| 2 | 4 \|\| 5 | 4 = `monaco.ts`, `main.ts`; 5 = action table, titles, `vim/dispatch.ts` |
| 3 | 6 \|\| 17 | 6 = LSP navigation; 17 = landing / server / overview (`Main.svelte` Overview branch: after 5, which also edits `Main.svelte`) |
| 4 | 7 \|\| 12 | 7 = context menu (`editors.svelte.ts`, `shortcuts.ts`, `ReviewPage.svelte`); 12 = filter (`panel.ts`, `RenderedDoc.svelte`, `CommentsPanel.svelte`) |
| 5 | 8 \|\| 16 | 8 needs 7's `contextMenu.open` and edits `shortcuts.ts` after it; 16 edits `editors.svelte.ts` after 7 |
| 6 | 9 \|\| 11 \|\| 13 | 9 = `shortcuts.ts` / flowkeys / dispatch / FlowShell / CommentsPanel / actiontable; 11 = `Palette.svelte`; 13 = ThreadCard / composers / `comments/ui.svelte.ts` / `comments/format.ts` / RenderedDoc hint |
| 7 | 10 | actions / `vim/review.ts` / `shortcuts.ts` / flowkeys / Main / FileTree / actiontable |
| 8 | 14 -> 15 | header / card / shell layout |

---

## Tasks

### Task 1: `style: design tokens`
Resolves V1, V2, V3, V4, V7, V8, V9, V10, V29, V30.

**Files:** `web/src/app.css`; the `<style>` blocks of every `web/src/components/**/*.svelte`; `web/src/lib/comments/comments.css`; `web/src/components/rendered-doc.css`; `FlowShell.svelte` (drop the `html.flow` toggle); `Toasts.svelte`.

**Approach:**
- Add the token set from "Proposed token set" in `audit-visual.md`, with these exact values. There is no `--card-header-h` token (R28): the card header height stays owned by `CARD_HEADER_H` in TS.
  - `--fs-xs 11px`, `--fs-lg 15px`, `--fs-xl 20px`
  - `--sp-1..7 = 2/4/6/8/12/16/24px`
  - `--radius-xs 3 / -sm 4 / (base) 6 / -lg 10 / -pill 999`
  - `--z-sticky 4 / -popover 50 / -overlay 100 / -dialog 150 / -toast 200`
  - `--backdrop rgba(0,0,0,.28)`, `--shadow-sm`, `--danger-fg`, `--danger-text`, `--accent-text`
  - `--bg-hover: color-mix(in srgb, var(--text) 6%, transparent)`
  - `--topbar-h 40px`, `--header-h 30px`, `--row-h 24px`, `--row-h-lg 26px`, `--control-h 26px`, `--control-h-sm 22px`, `--badge-h 18px`
- Replace every literal font-size, radius, z-index, backdrop and small-shadow value with a token: 10 / 10.5 -> xs, 11.5 / 12.5 -> small or code, headings -> lg / xl.
- Text on any `*-soft` background uses `*-text`.
- Remove `--statusbar-h`, `--border-soft`, `--card-border` (use `--border`), the `.flow` root block (merge its canvas / card tokens into `:root` light + dark) and the class toggle in `FlowShell.svelte`.
- Derive `--hl-pending` and `--hl-changed` in `rendered-doc.css` from `--accent` / `--warn`.
- Toasts: `bottom: 12px`.
- One focus rule: `outline: 2px solid var(--focus-ring)`, offset `-2px` inside rows / lists and `1px` on standalone controls. Inputs use `--focus-ring`.
- Intended visual changes (R29) -- list them in the commit body. Nothing else changes.
  - The toast offset.
  - Dark borders that used `--border-soft` (`#26282d` -> `--border`).
  - The body background becomes `--canvas` on every page, including Landing / NotFound.
  - Hover is now visible on the canvas.

**Tests:** none (CSS). Check: `grep -rnE 'font-size: *1[0-9](\.5)?px|z-index: *[0-9]{2,}|border-radius: *[0-9]+px' web/src` returns only intentional exceptions (logo, Monaco internals), and each one is listed in the commit body.

**Manual:**
- Light and dark: the stream, one-file view, palette, help, picker, toasts and drawer look the same as before, except for the listed changes.
- Landing and NotFound look right on the canvas background.

### Task 2: `style: shared badges, buttons, banners and empty states`
Resolves V13 (duplicate inline rule), V14, V15, V16, V17, V23, V25, V26 (inline code tokens only), V27, V28, L20.

**Files:** `app.css`, `comments.css`, `Main.svelte`, `FileCard.svelte`, `FlowShell.svelte`, `LspPill.svelte`, `Overview.svelte`, `Landing.svelte`, `LocationsPicker.svelte`, `Toasts.svelte`, `RenderedDoc.svelte`, `Stream.svelte`, `ThreadCard.svelte`, `CommentsPanel.svelte`, `Palette.svelte`, `SettingsMenu.svelte`, `FileTree.svelte`, `CommentBody.svelte`, `Icon.svelte`.

**Approach:**
- Global classes in `app.css`, replacing the local copies:
  - `.badge` (+ `.warn .danger .success .accent .outline`): height `--badge-h`, `--radius-pill`, `--fs-xs`, `padding 0 6px`, `*-text` colours.
  - `.btn` (default `--control-h`, `.sm` `--control-h-sm`; `.primary .ghost .danger .danger-solid`). One hover rule: `color-mix` toward `--text` 8%. `.gc-btn` becomes `.btn.sm`.
  - `.icon-btn` (26) / `.icon-btn.sm` (22). Icon sizes: 16 in toolbars, 14 inline, 12 in dense rows.
  - `.counts` (mono, `--fs-xs`).
  - `.banner` (`.info .warn .danger`).
  - `.empty-state` (`--fs-small`, `--text-muted`, padding `--sp-4`; error variant with a Retry `.btn.sm`).
  - `kbd.sm` for dense footers; delete the `CommentsPanel` kbd override.
  - Shared inline-code tokens `--code-bg` / `--code-inline-bg` used by `.markdown`, `.gc-md` and `.rendered-view .md`.
- `ThreadCard` uses `<Icon name="chevron-right">`.
- Dead code:
  - the empty `<script module>` in Palette
  - unused icons `eye` / `hash`
  - simplify `FileTree.counts()`
  - `.popover` padding defaults to 4px; drop both overrides
  - move the duplicate `.gutter-delete` inline rule to the "Monaco tweaks" section of `app.css`
- Toasts: the close button is an inline `.icon-btn.sm` (22px, R25) on the message's row (flex row, `align-items: start`).
- Loading copy: "Loading…", or "Loading <what>…" (eg. "Loading symbols…"). Skeletons stay in the stream.

**Tests:** none (CSS / markup). `corepack pnpm check` catches broken class / prop use.

**Manual:**
- "generated" and "unsaved" look identical in the one-file header, the card header and the top bar.
- The comment Reply / Resolve buttons have the same shape as the dialog buttons.
- The toast close button sits on the message's row.

### Task 3: `style: shared overlay shell, menus and list rows`
Resolves V13 (tree CSS), V19, V20 (visual), V21, V22, V36.

**Files:** `app.css`, `Palette.svelte`, `LocationsPicker.svelte`, `HelpOverlay.svelte`, `ConflictDialog.svelte`, `SettingsMenu.svelte`, `LspPill.svelte`, `comments.css` (`.gc-menu`), `FileTree.svelte`, `FolderTree.svelte`, `CommentsPanel.svelte`, `Main.svelte` (markdown seg), `FlowShell.svelte` (view seg).

**Approach:**
- `.overlay-backdrop` + `.overlay-panel`: `--backdrop`, `--radius-lg`, `--bg-elev`, `--shadow-pop`, `--z-overlay`. Panels sit at `top: 10vh`. Key hints always go in a `.overlay-footer`: move the LocationsPicker header hint there and include `j/k`, `Tab`, `o/Enter`, `q/Esc`. ConflictDialog uses `--z-dialog`.
- `.menu-row` (26px) for `.popover` menus and `.gc-menu`, which now reuses `.popover`. Task 7's context menu uses these too.
- Selection: selected / current = `--bg-active`; keyboard focus = the inset focus ring. Drop the solid-accent LocationsPicker row and its `#fff` mark override.
- Row heights: `--row-h` (24) in panels, `--row-h-lg` (26) in modals. Modal and drawer headers 36px. Palette query 36px.
- One `.seg` (the FlowShell track + thumb style, 22px) used by FlowShell, the Main markdown toggle and the CommentsPanel filters.
- `.tree-row` global block shared by FileTree / FolderTree (fix the mis-indented `.dirname`).

**Tests:** none.

**Manual:**
- The palette, picker, help and conflict dialog share the backdrop, radius and footer hints.
- The tree, palette, picker and drawer use the same selected-row colour, and keyboard focus is visible in each.

### Task 4: `style: Monaco chrome matches the CSS tokens`
Resolves V5, V6, V39. Revised per R1.

**Files:** `web/src/lib/monaco.ts`, `web/src/main.ts`, `web/src/lib/monacotheme.test.ts` (new).

**Approach:**
- Monaco only accepts `#rgb` / `#rrggbb` / `#rrggbbaa`; anything else becomes red. So Monaco does **not** read CSS variables at runtime. Instead, `monaco.ts` keeps a **hex mirror**: `export const THEME_TOKENS = { light: {...}, dark: {...} }`. Each entry maps a token name to the token's hex value (eg. `'--bg-elev': '#f7f7f8'`) and is written as hex in both `app.css` and the mirror.
  - Monaco colours set from it:
    - `--bg-elev` -> `editorWidget.background`, `menu.background`, `editorHoverWidget.background`, `editorSuggestWidget.background`
    - `--border-strong` -> the widget, hover and suggest borders
    - `--accent` -> `focusBorder` with an `80` alpha suffix, and the list / input focus colours
    - list hover and active backgrounds -> hex literals equal to how `--bg-hover` / `--bg-active` render on `--bg`
  - Drop the `peekView*` keys: peek is gone after Task 6.
- `MONO_FONT` is exported from `monaco.ts`. `app.css` keeps the same string, and the test checks that they match.
- `main.ts` imports `./app.css` before `App.svelte`. Themes do not read CSS, but this keeps load order sane for future readers.

**Tests (`monacotheme.test.ts`, node env, reads `web/src/app.css` with `fs`):**
- `every THEME_TOKENS value equals the token's hex in app.css` (light `:root` and the dark media block; parse `--name: #hex;` with a regex).
- `every colour passed to defineTheme is a #hex string` (export the two theme objects as `LIGHT_THEME` / `DARK_THEME`).
- `MONO_FONT equals --font-mono in app.css`.

**Manual:**
- The hover, find and suggest widgets match the popover colours in light and dark.
- No red anywhere in Monaco chrome, in either `vite dev` or the build.

### Task 5: `feat: one action table for palette, help and button titles`
Resolves A11 (key string), A12, A14, L14, L15, L16 (missing commands).

**Files:**
- Create: `web/src/lib/actiontable.ts`, `web/src/lib/actiontable.test.ts`
- Modify:
  - `commands.ts`, `shortcuthelp.ts` (+ `shortcuthelp.test.ts`), `HelpOverlay.svelte`, `Palette.svelte`, `actions.ts`
  - `lsp.ts` (export `canResolveTarget`)
  - `vim/dispatch.ts` (rendered-view reasons)
  - `comments/ui.svelte.ts` (`addCommentKeys` reads the table)
  - titles in `Main.svelte`, `FileCard.svelte`, `FlowShell.svelte`, `SettingsMenu.svelte`, plus the `CommentsPanel.svelte` empty-state hint
  - `docs/DESIGN.md` (shortcuts / palette paragraphs; the files-review sentence at `:167` stays true: diff-only actions are hidden)

**Interfaces (produces):**
```ts
export type ActionId = 'definition' | 'type-definition' | 'references' | 'implementations' | 'hover' | 'add-comment'
  | 'next-comment' | 'prev-comment' | 'comments-drawer' | 'next-file' | 'prev-file' | 'next-unviewed' | 'prev-unviewed'
  | 'toggle-viewed' | 'mark-viewed' | 'mark-unviewed' | 'next-change' | 'prev-change' | 'collapse-unchanged-here'
  | 'collapse-file' | 'flow-mode' | 'back' | 'forward' | 'palette' | 'symbol-in-file' | 'workspace-symbol' | 'go-to-line'
  | 'save' | 'markdown-view' | 'sidebar' | 'copy-path' | 'copy-selection' | 'permalink-open' | 'permalink-copy' | 'help'
  | 'refresh' | 'diff-mode' | 'whitespace' | 'wrap' | 'unchanged' | 'semantic' | 'vim' | 'minimap' | 'font-up' | 'font-down' | 'github';
export interface ActionDef { id: ActionId; label: string; keys?: string[]; vimKeys?: string[]; streamKeys?: string[]; helpGroup?: HelpGroupId;
  diffOnly?: boolean; needs?: 'editor' | 'lsp' | 'lines' | 'one-file'; }
export const ACTIONS: readonly ActionDef[];
export interface ActionContext { diff: boolean; stream: boolean; viewKind: 'diff' | 'single' | 'rendered' | 'placeholder' | 'empty' | 'other';
  editor: { side: 'old' | 'new'; oldSideResolvable: boolean; lspUnavailable: string | null } | null; }
export type Availability = { state: 'enabled' } | { state: 'disabled'; reason: string } | { state: 'hidden' };
export function availability(def: ActionDef, ctx: ActionContext): Availability;   // pure; implements the Availability rule
export function actionContext(): ActionContext;                                     // reads app / workspace / editors / lsp
export function actionTitle(id: ActionId, vimKeys: boolean): string;               // "Next file (⌥J)" / "Next file (]f)"
export function action(id: ActionId): ActionDef;
```
- `lsp.ts`: `export function canResolveTarget(model: ITextModel, position: IPosition): boolean`. It wraps the existing `resolveTarget(model, position, false) !== null`, so there is one copy of the old-side logic (R27). `actionContext()` uses it for `oldSideResolvable`.
- `lspUnavailable` is set only when `statusForLanguage(lang)?.state === 'unavailable'` (R5, see the Availability rule).
- `commands.ts`: `RUNNERS: Record<ActionId, () => void>`. `commands()` returns `{ def, availability }[]` without the `hidden` ones (plus `github` only for PRs).
- **One canonical label** per action, eg.:
  - "Find references", "Find implementations", "Go to definition"
  - "Switch all files / one file"
  - "Toggle file list" (button and help agree)
  - "Toggle comments"
  - "Refresh review" ("Refresh (fetch the PR again)" for PRs)
  - "Ignore whitespace"
- **New runners** (in `actions.ts` unless noted):
  - `goToDefinition()`, `showHover()` -- editor triggers; Task 6 reroutes definition.
  - `addComment()`: `settings.vimKeys ? commentHere() : attachment.startCommentAtSelection()`. With vim on, a mouse selection is already VISUAL, which `commentHere` honours. With vim off, the Monaco selection is the intent (R6).
  - `nextThread(±1)` (`jumpThread`)
  - `prevUnviewedFile()`
  - `markViewed()`
  - `toggleComments()` (`flow.commentsOpen = !flow.commentsOpen`); delete `showSidebarTab`.
- **Key strings** owned by the table (R14):
  - Add comment = `Ctrl+Alt+C` on macOS, `Mod+Alt+C` elsewhere. `comments/ui.svelte.ts` `addCommentKeys` returns `action('add-comment').keys`.
  - Fold button = `zM`.
  - Card viewed title = `Alt+V` / `v`.
- **Help** (`shortcutGroups(review, vimKeys)`) is generated from the table, minus hidden actions.
  - Groups: Navigation, Files and review, Code (LSP), Comments, View, Palette prefixes. Then a static "Vim motions" group (motions, `zz`, `:N`, insert, undo), shown only when vim is on.
  - Each row shows `keys`, then `vimKeys` when vim is on.
  - With vim off, `streamKeys` are appended in their own column labelled "all files view" (R17): they only work there.
  - No duplicate rows. Section headings get a top margin. Rename "All files (new layout)".
  - Add the tree `v` key, the drawer `j/k/Enter/Esc` keys, and the stream `n p m M gg G ]f [f ]u [u Enter` keys.
  - Files reviews: diff-only rows are hidden, and the file-step labels say "with open comments" (replaces `FILES_REVIEW_LABELS`).
- **Palette:** disabled commands are dimmed with the reason on the right; Enter on one toasts the reason. `markdown-view` has `needs: 'one-file'`, so it is disabled in the stream (A12).
- **vim dispatch:** in the rendered view, `gd gy gi gr K gcc gc /` toast the reason from `availability()` instead of doing nothing (R19).
- **Button titles** use `actionTitle()`: the header arrows, fold button, viewed toggle, card path, sidebar, view seg, comments chip and palette chip.

**Tests (`actiontable.test.ts`):**
- `every action id is unique and every label is unique`
- `no two actions share a plain key or a vim key` (expand `keys` per platform with `formatKeys`)
- `diffOnly action in a files review -> hidden`
- `needs 'lsp' in the rendered view -> disabled, 'Not available in the rendered view'`
- `needs 'lsp' on the old side with oldSideResolvable false -> disabled, old-side reason`
- `needs 'lsp' with lspUnavailable 'gopls not found' -> disabled with that message`
- `needs 'lsp' with lspUnavailable null (no status yet / starting / stopped) -> enabled`
- `markdown-view in the stream -> disabled, 'Switch to one file to toggle rendered markdown'`

**Tests (`shortcuthelp.test.ts`, updated):**
- `files review help has no ]c row`
- `diff review, vim off: next file row shows Alt+J and, as all-files-view keys, J n ]f`
- `diff review, vim on: next file row shows Alt+J and ]f; no Vim motions group when vim is off`

**Manual:**
- `?` with vim on and off: the rows change, and there are no duplicates.
- Palette `>` in the rendered view: "Find references" is dimmed with the reason.
- Palette `>` in the files review: no "Next change" at all.
- Header button titles show the same keys as the help.
- `gd` in the rendered view toasts.

### Task 6: `fix: one UI for references, implementations and definitions`
Resolves A1, A2, A8 (`Mod+Shift+O`), A9, A10, A12 (F12 family focus), A16, L1, Q1, Q3. Revised per R2, R3, R11, R12, R20, R21.

**Files:**
- Create: `web/src/lib/editorcommands.ts`, `web/src/lib/locationrank.ts`, `web/src/lib/locationrank.test.ts`
- Delete: `web/src/lib/peekkeys.ts`
- Modify:
  - `lsp.ts` (`LocationQuery` gains `'definition' | 'typeDefinition'`)
  - `locations.svelte.ts`, `LocationsPicker.svelte` (accept)
  - `monaco.ts`, `shortcuts.ts`, `vim/commands.ts`, `actiontable.ts` / `commands.ts`
  - `ReviewPage.svelte` (call `installEditorCommands()`)
  - `docs/DESIGN.md`: `:27` (drop "peek references, quick outline"), `:165` (locations picker paragraph: no peek; `gd` on a declaration lists references), `:174` (`Mod+Shift+O` -> palette `@`; drop "so peek widgets can preview them"), `:177` (drop "peek previews stay read-only")

**Interfaces:**
```ts
// locations.svelte.ts
export function goToLocations(query: LocationQuery, editor: ICodeEditor): Promise<void>;
export function goToLocation(editor: ICodeEditor, uri: monaco.Uri, range: monaco.IRange): void;
// locationrank.ts (pure)
export function rankLocations(items: readonly { uri: string; line: number; col: number }[], origin: { uri: string; line: number; col: number },
  reviewPaths: ReadonlySet<string>, headRoot: string): { order: number[]; start: number };
export function jumpKind(originUri: string, targetUri: string): 'reveal' | 'navigate';
// editorcommands.ts
export function installEditorCommands(): monaco.IDisposable;
```
- `goToLocations` replaces `showLocations` for every caller:
  - **references:** opens the picker in the loading state immediately (as today).
  - **definition / typeDefinition / implementations:** request first, with no modal (R3). Then:
    - 0 results: toast `No <noun> found for <symbol>`.
    - 1 result: `goToLocation`.
    - more than 1: open the picker with the results.
  - **definition / typeDefinition, single result containing the cursor** (the cursor is on the declaration): run `goToLocations('references', editor)` (R21, VS Code behaviour, in the picker).
- `goToLocation` (used by the single-result path and by picker accept, `LocationsPicker.svelte`):
  - Same model as the origin (`jumpKind` = `'reveal'`): `jump(() => { editor.setPosition(...); editor.revealRangeInCenterIfOutsideViewport(range) })`. It stays in the current view (the stream stays the stream) and uses the coalescing jump list (R2).
  - Otherwise: `navigateToUri` (existing rules).
  - The origin URI for an old-side editor is its head URI.
- `rankLocations` takes the origin **already mapped to head** (uri + position, via the `linkBaseModel` data in `lsp.ts`; export `mapOriginToHead(model, position)` there). It returns the sort order plus the start index that skips the item under the cursor (R12, A16).
- `installEditorCommands` calls `monaco.editor.registerCommand` for these ids (R11). They are reachable through Monaco's own keybindings (`Alt+F12` / Linux `Ctrl+Shift+F10` peek definition, `Mod+Shift+F12` peek implementation, F1), through `editor.trigger` callers, and through Mod+click fallbacks. The table and help list only gutter's keys, but the Monaco keys do the same thing instead of opening a peek.
  - `editor.action.revealDefinition`, `peekDefinition`, `revealDeclaration`, `peekDeclaration` -> `goToLocations('definition')`
  - `editor.action.goToTypeDefinition`, `peekTypeDefinition` -> `'typeDefinition'`
  - `editor.action.goToReferences`, `referenceSearch.trigger` -> `'references'`
  - `editor.action.goToImplementation`, `peekImplementation` -> `'implementations'`
  - `editor.action.quickOutline` -> `openPalette('@')`
  - `editor.action.quickCommand` -> `openPalette('>')`
  - Each handler resolves the editor with `focusedCodeEditor() ?? editors.activeEditor()`.

**Approach:**
- `gotoLocation` in `baseEditorOptions`:
  - `multiple*: 'goto'`. Mod+click goes through Monaco's link gesture, which calls the action directly; with several targets it lands on the first, and no peek can open.
  - `alternativeDefinitionCommand`, `alternativeTypeDefinitionCommand`, `alternativeDeclarationCommand`: `''`. Our `goToLocations` does the declaration -> references fallback instead, so Mod+click on a declaration does nothing (documented).
- `shortcuts.ts` F12 family:
  - `F12` -> definition
  - `Shift+F12` -> references
  - `Mod+F12` and `Mod+Shift+F12` -> implementations
  - All of them work without text focus (`editors.activeEditor()`).
- `Mod+Shift+O` -> `openPalette('@')`.
- vim `gd` / `gy` / `gi` / `gr` call `goToLocations`.
- Delete `peekkeys.ts` and its call in `shortcuts.ts`, after `grep -rn "peek" web/src/lib web/src/components` shows no other user.

**Tests (`locationrank.test.ts`):**
- `same file first, then review files, then others, keeping server file order within a rank`
- `start skips the location under the cursor when there is more than one`
- `old-side origin mapped to head: same file ranks first and start skips the symbol itself` (A16)
- `single result under the cursor -> start 0`
- `jumpKind: same uri -> reveal; other uri -> navigate`

**Manual (testrepo):**
- On `Shape` (main.go:16): `gr`, `Shift+F12`, palette "Find references" and F1 > "Go to References" open the same picker, in the same order.
- In the stream, `gd` on a same-file symbol moves the cursor inside the card: no switch to one-file view, and `Ctrl-o` returns.
- In the stream, picking a same-file entry in `gr` also stays in the stream.
- `gd` / `F12` on a declaration opens the references picker, with no "Finding…" flash for a single definition.
- `Mod+Shift+F12` and `Alt+F12` never show a peek.
- `Mod+Shift+O` opens the palette with `@`.
- Old side of a changed file: `gr` ranks the same file first and starts past the symbol.

### Task 7: `feat: gutter editor context menu`
Resolves A7, A10, L2, L3, L4, V21 (Monaco menu), Q2. Revised per R4, R13, R14, R23, R24.

**Files:**
- Create: `web/src/components/ContextMenu.svelte`, `web/src/lib/contextmenu.svelte.ts`, `web/src/lib/contextmenu.test.ts`
- Modify:
  - `monaco.ts` (`contextmenu: false`)
  - `editors.svelte.ts` (subscribe `onContextMenu` in `trackEditor`; drop the `gutter.unchanged.collapse` addAction)
  - `FileCard.svelte` (drop `collapseHereAction`)
  - `comments/controller.svelte.ts` (remove `contextMenuGroupId` from the add-comment / permalink actions; keep their run functions exported for the table)
  - `shortcuts.ts`: while `contextMenu.open`, the capture handler returns `false` for everything except `Mod+S`, so the menu gets its keys. `anyOverlayOpen()` stays in `shortcuts.ts` and adds `contextMenu.open`.
  - `ReviewPage.svelte` (mount `<ContextMenu/>`), `unchanged.ts`
  - `docs/DESIGN.md` (comments, permalinks, re-collapsing paragraphs)

**Interfaces:**
```ts
export const MENU_ITEMS: readonly (ActionId | 'separator')[] = ['definition','type-definition','references','implementations','separator',
  'add-comment','collapse-unchanged-here','separator','copy-selection','permalink-copy','permalink-open'];
export interface MenuEntry { id: ActionId; label: string; keys: string; availability: Availability }
export interface MenuModel { entries: (MenuEntry | 'separator')[]; reason: string | null }   // reason = the shared disabled reason, shown once
export function menuModel(ctx: ActionContext, vimKeys: boolean): MenuModel;   // pure; drops hidden entries and separators at the ends / doubled
export function stepIndex(entries: MenuModel['entries'], from: number, dir: 1 | -1): number;   // skips separators and disabled, wraps
export const contextMenu: { open: boolean };   // $state
export function openContextMenu(editor: ICodeEditor, at: { x: number; y: number }): void;
export function closeContextMenu(opts?: { refocus?: boolean }): void;
```
- **`onContextMenu` handler (R4):**
  - Return early unless `e.target.type` is `CONTENT_TEXT` (6), `CONTENT_EMPTY` (7) or `TEXTAREA` (1), and skip `CONTENT_TEXT` with `detail.injectedText`. View zones (comment composers), the find widget and injected text keep the native menu.
  - Otherwise `e.event.preventDefault()` and open.
  - Monaco already moved the cursor (`contextmenu: false` path), so there is no cursor step.
  - A `TEXTAREA` target (ContextMenu key / Shift+F10) anchors at `editor.getScrolledVisiblePosition(cursor)` plus the editor DOM rect.
- **Menu:**
  - Rendered at the body level (`position: fixed`, `--z-popover`, `.popover` + `.menu-row`) and clamped to the viewport.
  - Keys: Up/Down and `j/k` step, Enter runs, Esc closes.
  - Closes on scroll (capture), window blur, resize, an outside pointerdown, or any run. Refocuses the editor on close unless the action navigated.
- **Disabled rows (R23):** dimmed, with the reason in `title`. When at least one row is disabled, one muted footer row shows the reason that `menuModel` picked, i.e. the reason shared by most disabled rows.
- **`copy-selection` (R24):** label "Copy". It copies `model.getValueInRange(selection)`, or the cursor line plus `\n` when the selection is empty, like `Mod+C` with `emptySelectionClipboard`. Uses `navigator.clipboard.writeText`. No Cut / Paste rows.
- **`collapse-unchanged-here`:** `editors.collapseUnchanged('cursor')` in both the stream and one-file view (one implementation, one toast: "No unchanged lines to collapse here"). Outside a diff editor it is disabled with "Not a diff".

**Tests (`contextmenu.test.ts`):**
- In the rendered, old-side (not resolvable) and LSP-unavailable contexts: the LSP rows are present, disabled, and `reason` is the table's reason.
- Files review: `collapse-unchanged-here` is absent (diff-only -> hidden).
- `no leading, trailing or double separators after hidden rows are dropped`
- `stepIndex skips separators and disabled rows and wraps`

**Manual:**
- Right-click near the bottom of a stream card (the L4 repro, OLD.md card): the menu is fully visible above the next card, and no browser menu appears too.
- Right-click inside a comment composer: the native menu appears (paste / spellcheck).
- The labels show `⇧F12` / `⌘F12` / `F12` / `⌃⌥C`, matching the help.
- With vim off, select 5 lines -> Add comment: the composer covers the 5 lines.
- Copy with an empty selection copies the line.
- `j/k` move in the menu, not the editor. Esc returns focus to the editor; scrolling closes the menu.
- "Collapse unchanged lines here" behaves the same in the stream and in one-file view.

### Task 8: `fix: overlays restore focus and do not stack`
Resolves A14 (picker `gg`), A15, V20 (behaviour), V32.

**Files:**
- Create: `web/src/lib/overlay.ts`, `web/src/lib/overlay.test.ts`
- Modify: `Palette.svelte`, `LocationsPicker.svelte`, `locations.svelte.ts`, `HelpOverlay.svelte`, `ConflictDialog.svelte`, `SettingsMenu.svelte`, `LspPill.svelte`, `lib/outside.ts`, `shortcuts.ts`

**Interfaces:**
- `export function trackOverlayFocus(fallback = () => editors.focus()): { restore(): void }`. It captures `document.activeElement` on open; `restore()` refocuses that element if it is still connected, else calls `fallback`.
- `anyOverlayOpen()` moves from `shortcuts.ts` to `overlay.ts` (including Task 7's `contextMenu.open`).

**Approach:**
- Non-navigating closes (Esc, backdrop, `q`) call `restore()`. Navigating closes (accept) leave focus to the navigation (Task 6 `goToLocation` / `editors.show`).
- Backdrops close on `click` everywhere: the Palette switches from `pointerdown`.
- `Mod+P` / `Mod+K` are ignored while another overlay is open.
- ConflictDialog: autofocus Cancel; Tab cycles inside the dialog (a focus trap on its buttons).
- SettingsMenu and the LspPill popover: focus the first row on open; Up/Down move; Esc closes and returns focus to the trigger button. `role="menu"` stays only on SettingsMenu; LspPill becomes a plain popover.
- LocationsPicker: `gg` = top (a prefix with the same 900ms timeout as `flowkeys.ts`), like vim and the stream; `G` stays bottom.

**Tests (`overlay.test.ts`, happy-dom):**
- `restore() refocuses the captured element`
- `restore() calls the fallback when the captured element was removed`

**Manual:**
- Open the palette from the file tree, press Esc: focus is back on the tree row.
- Open the picker, press `Mod+P`: nothing happens.
- Conflict dialog: Tab stays inside.
- Settings: the arrow keys move, and Esc returns focus to the gear.
- Picker: `gg` / `G` jump to the top / bottom.

### Task 9: `fix: comments drawer keyboard and toggle`
Resolves A3, L7. Revised per R10.

**Files:** `shortcuts.ts`, `flowkeys.ts`, `vim/dispatch.ts`, `vim/windows.ts`, `FlowShell.svelte`, `CommentsPanel.svelte`, `actions.ts`, `actiontable.ts`, `web/src/lib/vim/ownkeys.test.ts` (new), `docs/DESIGN.md` (layout paragraph: drawer keys)

**Interfaces:**
- In `vim/windows.ts`: `export const OWN_KEYS_SELECTOR = '[data-own-keys]'` and `export function ownsKeys(el: Element | null): boolean`.
- Only the **drawer** (`<aside class="drawer" data-own-keys>`) and the context menu have the attribute. The file tree keeps its existing `TREE_PANE_SELECTOR` handling, so `Ctrl-w l/w` still leave it.
- `handleStreamKey`, `resolveStreamTarget` and `resolveTarget` return `false` / `null` for targets where `ownsKeys` is true, **except** `Ctrl-w` chords, so `Ctrl-w l` leaves the drawer for the editor.

**Approach:**
- `Alt+C` (`e.code === 'KeyC'`, Alt only) -> `toggleComments()`. Opening the drawer focuses its current filter tab or first row.
  - It is skipped while the focused editor's find widget is visible (`.find-widget.visible` inside it): on Linux / Windows, Alt+C is Monaco's "toggle case-sensitive find" there. The find input itself is a foreign input and already skips the handler.
  - Checked: no gutter or vim binding uses Alt+C, and on macOS Monaco's find toggle is `Cmd+Alt+C`.
- In the drawer, Esc closes it and restores focus with Task 8's helper.
- Enter or a click on a drawer row jumps to the thread, then focuses the thread's editor (or the rendered view) at the thread line.
- Comments chip title: `actionTitle('comments-drawer')`.

**Tests (`ownkeys.test.ts`, happy-dom):**
- `ownsKeys is true inside [data-own-keys], false for body and for the tree pane`

**Manual (stream, vim on and off):**
- Open the drawer and press `j/k/v/m/x/o`: only the drawer list moves, and no file is marked viewed.
- Esc closes the drawer and focus returns.
- `Alt+C` toggles the drawer, also on macOS.
- Enter on a row puts the vim cursor on the thread line.
- `Ctrl-w l` from the drawer goes to the editor.
- `Ctrl-w l` from the tree still works.

### Task 10: `fix: one meaning for next file, next change and viewed`
Resolves A4, A5, A6, A13, L23, Q5. Revised per R7.

**Files:** `actions.ts`, `vim/review.ts`, `shortcuts.ts`, `flowkeys.ts`, `commands.ts`, `actiontable.ts`, `Main.svelte` (header arrows), `ReviewPage.svelte`, `FileTree.svelte`, `editors.svelte.ts` (delete `goToChange`), `docs/DESIGN.md` (shortcuts paragraph), `README.md` (shortcuts, if listed)

**Approach:**
- `openAtFirstHunk` and its landing queue **stay in `vim/review.ts`**, so there is one `landing` promise and fast `Alt+J ]c` is not overtaken. `review.ts` gains:
  - `export function toggleViewedAndAdvance(): Promise<void>`, moved from `actions.ts` and wrapped in `asLanding`. A viewed file is un-viewed with no advance; otherwise it marks the file and opens the next unviewed one with `openAtFirstHunk`.
- Every file-step trigger calls `review.stepFile(dir, 1, opts)` / `review.markViewedAndAdvance` / `review.toggleViewedAndAdvance`:
  - `Alt+J/K`
  - the Main header arrows
  - the palette runners
  - flowkeys `J K n p ]f [f ]u [u`
  - `Alt+V` / `v`
  - These callers are `shortcuts.ts`, `Main.svelte`, `commands.ts` and `flowkeys.ts`. None of them is imported by `review.ts`, so there is no cycle.
  - Delete `actions.nextFile`, `nextUnviewedFile` and `toggleViewedAndAdvance`.
- `F7` / `Shift+F7` and palette Next / Previous change -> `jumpHunk(±1, 1)`: it crosses files and toasts at the review's ends. Delete `editors.goToChange`.
- Viewed:
  - `m` = `markViewedAndAdvance` everywhere (flowkeys `m` too).
  - `v` / `Alt+V` = `toggleViewedAndAdvance`.
  - Checkboxes = toggle, no advance.
  - Tree `v` = toggle, no advance.
- `installShortcuts({ onSave: () => void saveWithFeedback() })` in `ReviewPage.svelte`: `Mod+S` gives the same toast as `:w`.
- FileTree (L23): when the current file changes, move the keyboard-focus row to it if the tree has focus; otherwise clear the stale focus highlight. Only one row is ever highlighted.

**Tests:** behaviour is editor-bound. If the first-change lookup is extracted as `firstChangeLine(lineChanges): number | null` in `vim/hunks.ts`, add to `hunks.test.ts`:
- `first hunk of a modified file`
- `added file -> line 1`
- `no changes -> null`

**Manual:**
- `Alt+J` to a file not seen before lands on its first change, the same as `]f`.
- `Alt+J` then `]c` quickly: the cursor ends on the second hunk, not overtaken.
- `F7` at the last change of a file goes to the next file's first change.
- Stream vim-off `m` on a viewed file keeps it viewed.
- `Mod+S` toasts "Saved …" / "No changes to save".
- After `Alt+V`, one tree row is highlighted.

### Task 11: `fix: palette navigation matches the rest of the app`
Resolves A8 (stream), A17, L16 (order).

**Files:** `Palette.svelte`, `docs/DESIGN.md` (palette paragraph)

**Approach:**
- `fileCandidates` uses `reviewTree(review).order` (tree order: non-generated, then generated), followed by the non-review files.
- `@` symbol pick and `:N` in the current file -> `jump(() => editors.revealLine(line, column))`. They stay in the current view, like `goToLocation`'s reveal branch (Task 6). Drop the `navigateToUri` branches.
- `#` workspace symbols use `goToLocation` semantics: reveal if the symbol is in the same file, otherwise navigate.
- Commands with `availability.state === 'disabled'` render dimmed with the reason (from Task 5). Nothing else changes in commands.

**Tests:** if a `paletteFileCandidates(review, allPaths)` helper is extracted, test `review files come first in tree order, then other files, without duplicates`.

**Manual:**
- With an empty query, the palette lists files in the same order as the tree.
- In the stream, `Mod+P @Helper30` (same file) stays in the stream.
- `Ctrl-o` after `:40` returns to the previous line.

### Task 12: `fix: comments filter only filters the drawer, per review`
Resolves L6, Q4. Revised per R16.

**Files:** `lib/comments/filter.svelte.ts`, `lib/comments/filter.test.ts` (new), `lib/comments/panel.ts` + `panel.test.ts`, `CommentsPanel.svelte`, `RenderedDoc.svelte`, `docs/DESIGN.md` (rendered markdown paragraph: delete "Resolved threads follow the comments drawer's open/resolved filter"; comments paragraph: the filter is per review and drawer-only)

**Interfaces:**
- `export function filterStorageKey(reviewId: string): string` -> `` `gutter:comments-filter:${reviewId}` ``
- `export function loadFilter(reviewId: string): ThreadFilter` (falls back to `'open'`; the old global key is ignored).
- `commentsFilter` holds `{ reviewId: string | null; value: ThreadFilter }`. The `filter` getter reloads when `app.review?.id !== reviewId`. There is no module-level `$effect` (that is `effect_orphan` in Svelte 5).

**Approach:**
- Delete `shownInDocument` from `panel.ts` (and its tests in `panel.test.ts`).
- RenderedDoc passes all of the file's threads to the rail and renders resolved ones collapsed, as Monaco zones do.
- The drawer empty state when the filter hides threads: "No resolved threads. Show all N".

**Tests (`filter.test.ts`):**
- `filterStorageKey is per review`
- `loadFilter falls back to open for an unknown stored value`
- `loadFilter ignores the old global key`

**Manual (the L6 repro):**
- Set the drawer filter to Resolved in the diff review and close the drawer.
- In the files review, comment on rendered `kitchen-sink.md`: the highlight and card show.
- The files review drawer filter is still Open.
- Resolved threads appear collapsed in the rendered rail.

### Task 13: `fix: comment chord docs and thread card polish`
Resolves A11 (docs), L5, L24. Revised per R14, R26.

**Files:** `ThreadCard.svelte`, `Composer.svelte`, `NewThreadComposer.svelte`, `lib/comments/format.ts` (+ `format.test.ts`), `RenderedDoc.svelte` (hint copy only), `README.md`, `docs/DESIGN.md`

**Approach:**
- The chord string comes from the table (Task 5) via `addCommentKeys`. This task only fixes the docs: README, DESIGN (comments + rendered paragraphs) and the rendered hint copy say `Ctrl+Alt+C` on macOS (`Mod+Alt+C` elsewhere).
- ThreadCard:
  - The resolved summary keeps "Resolved by X" and drops the redundant "resolved" pill.
  - The reply composer gets Cancel. It clears an empty draft; otherwise it collapses and keeps the draft, like the new-thread composer.
  - The delete confirmation replaces the action row under the body, instead of being inserted between the author and the body.
  - The `⋯` button toggles: ignore the window mousedown that starts on the button itself.
- `export function threadLocationLabel(thread: ThreadView, opts: { rendered: boolean }): string` in `comments/format.ts`:
  - `''` for a `chars` thread in the rendered view
  - `L9` / `L9-12`
  - ` old` suffix for base-side threads, in both side-by-side and inline layouts (R26)

**Tests (`format.test.ts`):**
- `chars thread in the rendered view has no line label`
- `old-side thread is labelled "L3 old"`
- `range "L9-12"`

**Manual:**
- README matches the help (`⌃⌥C` on macOS).
- Resolve a thread: one indicator.
- Reply -> Cancel works.
- Delete: the confirmation appears where the buttons were.
- `⋯` opens and closes on repeated clicks.
- In an inline diff, an old-side thread says "old".

### Task 14: `feat: compact headers and one viewed toggle`
Resolves V12, V18, V24, V31, V33, V34, V35, L12, L13, L17, L21, L22.

**Files:**
- Create: `web/src/components/ViewedToggle.svelte`
- Modify:
  - `FlowShell.svelte`, `Main.svelte`, `FileCard.svelte`
  - `lib/flow.svelte.ts` (`CARD_HEADER_H = 32`; FileCard sets `style:--card-header-h` from it if CSS needs the value)
  - `Stream.svelte`, `FileTree.svelte`
  - `Icon.svelte` (add `gear`), `SettingsMenu.svelte` (gear)
  - `LspPill.svelte`
  - `lib/format.ts` + `lib/format.test.ts` (new)
  - `docs/DESIGN.md` (header diagram)

**Approach:**
- Heights: top bar `--topbar-h` (40), one-file header `--header-h` (30), card header 32, card gap 8px, stage insets 8px.
- Remove Main's "All files" pill; the top-bar seg is the only control.
- `ViewedToggle` (`checked`, `compact`, `title`, `onchange`), used in Main, FileCard and FileTree:
  - default: a 22px pill with a check
  - `compact`: a 14px square mark inside a 22px hit area (R25)
- Status letter (A/M/D/R/U, coloured) everywhere, including card headers (replaces the dot).
- `export function formatCounts(additions: number, deletions: number): { add: string | null; del: string | null }` hides zero counts. Used by the tree, card and header.
- Path click:
  - card path = open the file on its own
  - one-file header path = plain selectable text
  - copy = an always-visible `.icon-btn.sm` in both headers
- Vim mode + cursor are shown in the top bar in both views (stream: the cursor card's editor position).
- The viewed count shows only in the top bar; drop it from the tree summary. The stream intro keeps the PR text and drops the duplicate files / +- line.
- Settings icon = gear.
- The LSP pill shows language ids (`go`, `ts`). The popover wraps long roots, shows a `title` tooltip on them, and never clips the state badge.

**Tests (`format.test.ts`):**
- `formatCounts(3, 0) -> { add: '+3', del: null }`
- `formatCounts(0, 0) -> both null`

**Manual:**
- Devtools: top bar 40px, card header 32px.
- Stream at 1512px shows more of each file than `01-landing-diff.png`.
- The viewed toggle looks the same in the tree, card and header, and the tree toggle is clickable across 22px.
- `NORMAL 12:4` shows in the stream.
- Clicking the card path opens the file; the copy icon copies.

### Task 15: `feat: narrow windows and a resizable drawer`
Resolves V37, L9, L10, L11. Revised per R8.

**Files:**
- Create: `Resizer.svelte`
- Modify: `FlowShell.svelte`, `lib/settings.svelte.ts` + `settings.test.ts`, `FileCard.svelte`, `RenderedDoc.svelte` / `rendered-doc.css`, `comments.css`, `docs/DESIGN.md` (layout paragraph)

**Approach:**
- `settings.drawerWidth`: default 360, clamped 280..50vw. It uses the same `Resizer.svelte` as the rail (extract it).
- No remount on a layout switch (R8): when `inline` changes, FileCard calls `diff.updateOptions({ renderSideBySide: !inline })` and refreshes its comment attachments, as `editors.svelte.ts:369` already does for the one-file view. Delete the teardown / `mountEditor` effect for that case.
  - The breakpoint stays at 1000px of stream width. Opening the drawer at default widths may still switch diffs to inline: that is intended, but now there is no skeleton flash and no height jump.
- Below 900px of window width:
  - The file list is hidden (not persisted); `Mod+B` shows it as an overlay over the stage.
  - The header hides the revs label, the progress track and the `Mod+P` kbd hint.
  - The header never overflows horizontally (`min-width: 0`, ellipsis on the repo name).
- Card header truncation: badges and counts shrink first; the basename always shows, and the directory part gets the ellipsis.
- Thread cards: `max-width: 100%`.
- Rendered markdown rail: `width: min(280px, 35%)`, or a 24px gutter when the file has no threads.

**Tests (`settings.test.ts`):**
- `drawerWidth is clamped and persisted like sidebarWidth`

**Manual:**
- At 600px and 900px (the `31-width-600.png` repro): no horizontal page scroll, the gear is reachable and the card path is readable.
- Toggle the drawer at 1512px: no skeleton flash, the scroll position is kept, and comment zones stay in place.
- The drawer resizes and its width survives a reload.

### Task 16: `fix: back / forward reveals a target hidden in a collapsed region`
Resolves L8. Revised per R9.

**Files:** `lib/editors.svelte.ts` (the history-restore path), `lib/navigation.ts` (only if the restore hook lives there)

**Approach:**
- Monaco reveals hidden lines by itself on any cursor change other than a content flush (`hideUnchangedRegionsFeature.js:69-91`), but `restoreViewState` does not trigger it.
- So after the view state is restored, call `editor.setPosition(editor.getPosition())` with a non-flush source, then `revealPositionInCenterIfOutsideViewport`. Do not look for a reveal helper in `unchanged.ts`: there is none.

**Tests:** none (needs a live diff editor).

**Manual (the L8 repro):** `gd` on `Helper30`, then `Ctrl-o`, then `Ctrl-i`: the cursor is visible at 91:10 each time, and the region is expanded.

### Task 17: `fix: landing, not-found and overview pages`
Resolves V11, V38, L18, L19.

**Files:**
- Create: `TopBar.svelte`
- Modify: `Landing.svelte`, `NotFound.svelte`, `Overview.svelte`, `Main.svelte` (Overview branch only), `web/src/lib/format.ts` (`formatRevs`), `src/server/static.ts`, `src/server/server.test.ts`

**Approach:**
- Base -> head order everywhere: the landing shows `HEAD → working tree`, like the header, through one `formatRevs(review)` helper.
- NotFound gets the landing's top bar (extracted as `TopBar.svelte`).
- Server: an unknown path that has no file extension and is outside `/api/` and `/assets/` serves `index.html` with status 404, so the SPA shows the styled NotFound. Paths with an extension keep the plain-text 404.
- Overview: keep only the files-review card. Delete the PR header / diff facts / description branches and their CSS. New copy: "Pick a file in the file list (Mod+B) or press Mod+P." with formatted keys.
- Landing rows: padding 8/12; page top padding 16.

**Tests (`server.test.ts`):**
- `GET /nonsense/path -> 404 with the SPA index html`
- `GET /missing.js -> 404 text`
- `GET /r/<id> -> 200 index`

**Manual:**
- `/nonsense/path` shows the styled not-found page with the top bar.
- The landing revs order matches the review header.
- The files review overview has no "Files tab".

---

## Decisions (feed the user report)

- **References, implementations and definitions with several results use one list UI, the gutter picker.** Monaco's peek is gone: every Monaco command id is overridden and `gotoLocation.multiple*` is set to `goto`. The picker is keyboard-first, ranks review files first, and behaves the same whatever triggers it.
- **A single result jumps directly, with no flashing modal.** This covers definition, type definition and implementations. **Same-file jumps stay in the current view** (the stream stays the stream) and use the jump list; cross-file jumps open the file as before.
- **`gd` / `F12` on a declaration lists its references in the picker**, as in VS Code. Mod+click on a declaration does nothing.
- **gutter's own context menu replaces Monaco's.**
  - Its items, labels and keys come from the action table, and it is rendered at body level, so it is never clipped.
  - Disabled items show the reason once.
  - Comment boxes and the find input keep the browser menu.
  - Copy with nothing selected copies the line, like `Mod+C`. There are no Cut / Paste items; the keyboard still works.
- **Dropped:** Peek Definition, Go to / Peek Declaration, Change All Occurrences, Monaco quick outline (`Mod+Shift+O` -> palette `@`), Monaco F1 palette (-> palette `>`) and `peekkeys.ts`. Each was a second UI for an existing action. Monaco's own peek keys now run the gutter equivalent.
- **One action table** feeds the palette, help, context menu and button titles: one label and one key string per action.
- **Availability:**
  - Actions that never apply to the review type (diff-only actions in a files review) are hidden everywhere.
  - Actions unavailable in the current context are shown disabled with the reason, and the vim keys toast the same reason. The contexts are the rendered view, the old side of a changed line, a language server that is unavailable, and the rendered toggle while in the all-files view.
  - A language server that is still starting or was stopped after idle counts as available.
- **The help follows the vim setting.** With vim off, the all-files-view keys are labelled as such.
- **`F7` = `]c`:** it crosses files, so a review has one "next change".
- **Next file lands on the first change** on first visit, from every trigger, through one landing queue.
- **Viewed:**
  - `m` always marks (never un-views) and advances.
  - `v` / `Alt+V` toggle, then advance.
  - Checkboxes toggle in place.
- **Add comment uses the selection with vim off, and the VISUAL range / cursor line with vim on**, from every trigger.
- **`Mod+S` gives the same feedback as `:w`.**
- **The comments filter only filters the drawer and is stored per review.** Editors and the rendered view always show every thread, with resolved ones collapsed.
- **Comments drawer:** `Alt+C` toggles it (part of the `Alt+J/K/V/A` family; it yields to Monaco's find case toggle while find is open). Esc closes it and returns focus. Its keys belong to it, but `Ctrl-w` still moves between panes.
- **Add comment is advertised as `⌃⌥C` on macOS**, because `⌘⌥C` opens Chrome DevTools.
- **Overlays restore focus**, and `Mod+P` does not open on top of another overlay.
- **Compact chrome:** top bar 40px, one-file header 30px, card header 32px, card gap 8px. Click targets stay >= 22px. The duplicate "All files" button is removed.
- **One of each:** viewed toggle, badge, button, segmented control, overlay shell and selection colour.
- **Status letter everywhere**, replacing the card dot.
- **Path click:** the card path opens the file on its own; the one-file header path is plain text; copy is always a visible icon.
- **Zero counts are hidden.**
- **Gear icon** for settings.
- **The LSP pill shows language ids.**
- **Narrow windows (<900px):** the file list becomes an overlay and the header drops extras.
- **A side-by-side / inline switch no longer remounts editors.** Opening the drawer may still switch the diff layout, but without a flash.
- **Monaco widget colours mirror the CSS tokens as hex**, and a test keeps the mirror in sync.
- **Unknown URLs show the styled not-found page.**

## Won't fix / deferred

- **L25 (a whitespace-only change looks like a rewrite):** deferred. It needs per-hunk whitespace detection or a server flag, and `renderWhitespace: 'boundary'` adds noise everywhere. Ignore whitespace is in the palette and settings.
- **V26 (the hljs palette differs from the Monaco token palette):** deferred. Rendered code blocks are documents, and mapping the palettes is sizeable for a cosmetic gain. Only the inline-code tokens are unified (Task 2).
- **V39 (a manual theme override, `[data-theme]`):** not requested; the system theme is followed consistently.
- **L13 (header arrows mean "file with comments" in files reviews):** kept by design (DESIGN, files review shell). Titles and help now say so through the action table.

## Changes after review

Every point in `plan-review.md` was checked against the code; all of them hold.

- **R1, Task 4:** hex mirror plus a sync test instead of runtime CSS reads (Monaco makes non-hex values red); `app.css` is imported first; `peekView*` keys dropped.
- **R2, Tasks 6 and 11:** `goToLocation`. Same-file results reveal in place through `jump()`; only cross-file results `navigate()`. There is a `jumpKind` test.
- **R3, Task 6:** definitions request first; the picker opens only for more than one result.
- **R4, Task 7:** filter by target type, `preventDefault`, anchor keyboard-opened menus, no redundant cursor move.
- **R5, Task 5:** disabled only for the `unavailable` state; starting / stopped / no status are enabled; the tests say so.
- **R6, Task 5:** `addComment` is selection-aware (vim off) or VISUAL-aware (vim on).
- **R7, Task 10:** the landing queue stays in `vim/review.ts`; callers use `review.stepFile`; no import cycle.
- **R8, Task 15:** `updateOptions` instead of a remount; hysteresis dropped.
- **R9, Task 16:** re-set the position after the view restore; no non-existent helper.
- **R10, Task 9:** only the drawer and the menu own their keys; the tree is unchanged; `Ctrl-w` passes through.
- **R11, Task 6:** the overrides are kept and documented as catching Monaco's own keys; no "unbound" claim.
- **R12, Task 6:** `rankLocations` returns `{ order, start }` and takes the origin already mapped to head.
- **R13:** the waves were redone. 7 then 8 run in order (Task 7 now edits `shortcuts.ts` itself); 16 runs after 7.
- **R14:** Task 5 owns the chord string; Task 7's keybinding-order step is dropped; Task 13 only fixes docs.
- **R15:** Task 17 moved to wave 3, after Task 5's `Main.svelte` edit.
- **R16, Task 12:** `panel.ts` `shownInDocument` is deleted (and its tests); filter state is keyed by review with no orphan `$effect`.
- **R17, Task 5:** one help rule (vim off: stream keys in an "all files view" column); the tests match it.
- **R18, Task 5:** `stream` added to `ActionContext`; the rendered toggle is disabled in the stream with a reason (A12).
- **R19, Task 5:** vim keys in the rendered view toast the availability reason.
- **R20:** each stale DESIGN line is assigned: `:27`, `:165`, `:174`, `:177` to Task 6; `:167` to Task 5.
- **R21, Task 6:** declaration -> references in the picker (per the lead).
- **R22:** the review-type rule hides actions everywhere; only contextual reasons are shown disabled.
- **R23, Task 7:** the reason is shown once in the footer row, plus `title`.
- **R24, Task 7:** Copy with an empty selection copies the line.
- **R25, Tasks 2 and 14:** 22px hit areas for the compact viewed toggle and the toast close button.
- **R26, Task 13:** the old-side label in both layouts.
- **R27, Task 5:** `canResolveTarget` exported from `lsp.ts` instead of duplicating the old-side mapping.
- **R28, Task 1:** no `--card-header-h` token; TS owns the height.
- **R29, Task 1:** the intended visual changes are listed and checked manually.
- **A12** is fully included: palette availability, the rendered toggle in the stream, F12 without focus (Task 6) and vim keys in the rendered view.

## As built

Where the delivered branch differs from the tasks above (each commit message says why):

- **Task 6:** the `jumpKind` helper and its test were dropped (R2's last sentence no longer holds); same-file results go through `jump()` directly. Mod+click on a declaration runs go to definition, which lists the references, instead of doing nothing.
- **Task 8:** `anyOverlayOpen()` stayed in `shortcuts.ts` rather than moving to `overlay.ts`.
- **Task 13:** "old" is a shared `OldSideBadge`, not an `L3 old` label suffix; the outdated-label test replaced the "L3 old" one.
- **Task 16:** the hidden target is revealed through the diff view model (`revealUnchangedAt` in `unchanged.ts`, a private Monaco API listed in `monaco-internals.d.ts`), since setting the position alone does not expand the region.
- **Availability rule:** the old-side reason reads "Navigation on the old side works on unchanged lines only"; a file with no configured language server (the review view's `lspFiles`) is disabled too, not only the `unavailable` state.
- **Self-review:** key handling also comes from the action table: `shortcuts.ts` and `flowkeys.ts` look keys up in it and vim maps its commands to actions (`VIM_ACTION`), all through `runAction`; a test checks every listed key is bound. The add-comment chord is one global key instead of a Monaco keybinding plus a rendered-view copy.
