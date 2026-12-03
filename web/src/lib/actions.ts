// User-level actions shared by shortcuts, the command palette and toolbar buttons.
import type { FileEntry } from '../../../src/shared/types';
import { api } from './api';
import { editors } from './editors.svelte';
import { adjacentCommentedFile, commentedFiles, hasDiff, NO_DIFF_NOTICE, viewedEnabled } from './features';
import { adjacentFile, findEntry, setViewed } from './files';
import { activateCard, closeRailOverlayForNavigation, flow, inStream, revealInStream, scrollToFile, setCursorCard, showSidebar, sidebarShown, streamAvailable, streamFile } from './flow.svelte';
import { back, forward, navigate } from './navigation';
import { monaco } from './monaco';
import { trackOverlayFocusOrCode } from './overlayfocus';
import { applyEditability } from './models';
import { vim, setVimMode } from './vim/mode.svelte';
import { settings, updateSettings } from './settings.svelte';
import { app, applyReview, notify } from './state.svelte';
import { workspace } from './workspace.svelte';

export function openFile(path: string, opts: { focusEditor?: boolean } = {}): void {
  // From the narrow window's file list overlay, which goes away: the file takes the keyboard.
  const fromOverlay = closeRailOverlayForNavigation();
  const revealed = revealInStream({ kind: 'review-file', path });
  if (revealed) {
    if (fromOverlay) landFromOverlay(path, revealed);
    return;
  }
  const shown = navigate({ kind: 'review-file', path });
  if (!opts.focusEditor && !fromOverlay) return;
  const navigations = editors.navigationCount();
  const origin = document.activeElement;
  void shown.then(() => {
    // Moved on meanwhile (another file, the filter box, the palette): leave focus where the user put it.
    if (editors.navigationCount() !== navigations || (!fromOverlay && document.activeElement !== origin)) return;
    if (editors.availableSides().length > 0) editors.focus();
    else focusEditorlessView();
  });
}

/** In the all-files view, vim keys take the file's code; the view's own keys (vim off) work from the page. */
function landFromOverlay(path: string, revealed: Promise<void>): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  if (settings.vimKeys) void revealed.then(() => activateCard(path));
}

/**
 * Views without a code editor: binary, too-large and error views leave focus on body, where vim's review-level keys
 * work; the rendered markdown view takes it.
 */
export function focusEditorlessView(): void {
  const kind = workspace.view.kind;
  if (kind === 'rendered') {
    editors.focus();
    return;
  }
  if ((kind === 'placeholder' || kind === 'error') && document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

function currentEntry(): FileEntry | null {
  return workspace.currentPath ? findEntry(workspace.currentPath) : null;
}

function noAdjacentFileMessage(direction: 1 | -1, unviewedOnly: boolean): string {
  if (!unviewedOnly) return direction === 1 ? 'Last file' : 'First file';
  const current = currentEntry();
  return current && !current.viewed ? 'No other unviewed files' : 'All files viewed';
}

/**
 * The file `count` steps away in review order (Alt+J/K, `]f [f ]u [u`), or null with a toast. Plain steps stop at
 * the ends; unviewed steps wrap. Files reviews step through the files with open comments.
 */
export function adjacentFileTarget(direction: 1 | -1, count = 1, opts: { unviewedOnly?: boolean; quiet?: boolean } = {}): string | null {
  if (!hasDiff(app.review)) return adjacentCommentedTarget(direction, count, opts);
  let target: string | null = null;
  let from = workspace.currentPath;
  for (let i = 0; i < count; i++) {
    const next = adjacentFile(from, direction, opts.unviewedOnly ? { unviewedOnly: true } : {});
    if (!next) break;
    target = from = next.path;
  }
  if (!target && !opts.quiet) notify(noAdjacentFileMessage(direction, !!opts.unviewedOnly));
  return target;
}

function adjacentCommentedTarget(direction: 1 | -1, count: number, opts: { unviewedOnly?: boolean; quiet?: boolean }): string | null {
  if (opts.unviewedOnly) {
    if (!opts.quiet) notify(NO_DIFF_NOTICE);
    return null;
  }
  const paths = commentedFiles(app.review);
  const target = adjacentCommentedFile(paths, workspace.currentPath, direction, count);
  if (!target && !opts.quiet) {
    notify(paths.length === 0 ? 'No files with open comments' : direction === 1 ? 'Last file with open comments' : 'First file with open comments');
  }
  return target;
}

/** Marks the shown review file viewed (a plain file has nothing to mark); returns the next unviewed file to open. */
export async function markViewedTarget(): Promise<string | null> {
  if (!viewedEnabled(app.review)) {
    notify(NO_DIFF_NOTICE);
    return null;
  }
  const entry = currentEntry();
  if (entry && !entry.viewed) await setViewed(entry, true);
  return adjacentFileTarget(1, 1, { unviewedOnly: true });
}

/** Unmarks a viewed file in place (no next file); otherwise the same as markViewedTarget. */
export async function toggleViewedTarget(): Promise<string | null> {
  const entry = viewedEnabled(app.review) ? currentEntry() : null;
  if (!entry?.viewed) return markViewedTarget();
  await setViewed(entry, false);
  return null;
}

/** vim `M`: never toggles. */
export async function markUnviewed(): Promise<void> {
  if (!viewedEnabled(app.review)) {
    notify(NO_DIFF_NOTICE);
    return;
  }
  const entry = currentEntry();
  if (!entry) return;
  if (entry.viewed) await setViewed(entry, false);
  notify('Marked unviewed');
}

/** `:w` / `:wq` / `:x` and the palette's Save: Mod+S with feedback. */
export async function saveWithFeedback(): Promise<void> {
  const { result, path } = await editors.save();
  if (result === 'saved') notify(`Saved ${path ?? 'file'}`);
  else if (result === 'clean') notify('No changes to save');
}

export async function refresh(): Promise<void> {
  const review = app.review;
  if (!review) return;
  try {
    applyReview(await api.refreshReview(review.id));
    notify('Refreshed');
  } catch (err) {
    notify(`Refresh failed: ${(err as Error).message}`, 'error');
  }
}

export function toggleDiffMode(): void {
  updateSettings({ diffMode: workspace.inline ? 'side-by-side' : 'inline' });
  editors.applySettings();
  if (settings.diffMode === 'side-by-side' && workspace.inline) notify('Window too narrow for side-by-side; showing inline');
}

export function toggleSetting(key: 'ignoreWhitespace' | 'wordWrap' | 'hideUnchanged' | 'semanticHighlighting' | 'minimap'): void {
  if (key === 'hideUnchanged') {
    setHideUnchanged(!settings.hideUnchanged);
    return;
  }
  updateSettings({ [key]: !settings[key] });
  editors.applySettings();
}

export function setHideUnchanged(hide: boolean): void {
  const already = settings.hideUnchanged === hide;
  updateSettings({ hideUnchanged: hide });
  editors.applySettings();
  // Already hidden: collapse what was expanded by hand since.
  if (hide && already) editors.collapseUnchanged('all');
  editors.keepCursorInView();
}

export function toggleVimKeys(): void {
  updateSettings({ vimKeys: !settings.vimKeys });
  vim.pending = '';
  setVimMode('normal');
  // blocksTyping depends on the setting, so editors must be refreshed even when the mode did not change.
  monaco.editor.getEditors().forEach(applyEditability);
  notify(settings.vimKeys ? 'Vim keys on' : 'Vim keys off');
}

export function changeFontSize(delta: number): void {
  updateSettings({ fontSize: Math.max(9, Math.min(24, settings.fontSize + delta)) });
  editors.applySettings();
}

export function toggleSidebar(): void {
  showSidebar(!sidebarShown());
}

let drawerFocus: { restore(): void } | null = null;

/** The drawer takes the keyboard when it opens (FlowShell); closing it from inside gives the keyboard back. */
export function toggleComments(): void {
  if (flow.commentsOpen) {
    closeComments();
    return;
  }
  drawerFocus = trackOverlayFocusOrCode();
  flow.commentsOpen = true;
}

export function closeComments(): void {
  if (!flow.commentsOpen) return;
  const hadFocus = !!document.activeElement?.closest('[data-comments-drawer]');
  flow.commentsOpen = false;
  if (hadFocus) drawerFocus?.restore();
  drawerFocus = null;
}

/** All-files view: the keyboard into the code at the cursor (a landing without the keyboard left it marked). */
export function focusStreamCode(): void {
  if (editors.activeEditor()) editors.focus();
  else notify('No code on screen');
}

/** All-files view, vim keys off: an Esc nothing else used gives the keyboard back to the view's keys. */
export function leaveStreamCode(): void {
  const editor = editors.focusedEditor();
  if (!inStream() || !editor || !(document.activeElement instanceof HTMLElement)) return;
  document.activeElement.blur();
  editors.markCursorLine(editor);
}

export function focusFileTree(): void {
  showSidebar(true);
  workspace.treeFocusPending = true;
}

/** Flow layout: from the stream into the single-file view at the stream's file, and back to that file's card. */
export function toggleFlowMode(): void {
  if (!streamAvailable()) return;
  if (inStream()) {
    const path = streamFile() ?? workspace.currentPath;
    // With the cursor in that file, its line comes along.
    const editor = editors.focusedEditor();
    const line = editor ? editor.getPosition()?.lineNumber : undefined;
    const side = editor && editors.currentPane() === 'old' ? ('old' as const) : undefined;
    if (path) void navigate({ kind: 'review-file', path, line, side });
    else flow.mode = 'focus';
    return;
  }
  showStream();
}

export function showStream(): void {
  if (!streamAvailable()) return;
  const path = workspace.currentPath;
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  flow.mode = 'stream';
  setCursorCard(null);
  if (path && path !== flow.current) scrollToFile(path);
}

export function openPalette(initial = ''): void {
  workspace.paletteInitial = initial;
  workspace.paletteOpen = true;
}

export async function copyText(text: string, what = 'Copied'): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    notify(`${what}: ${text.length > 80 ? text.slice(0, 77) + '...' : text}`);
  } catch {
    notify('Clipboard not available', 'error');
  }
}

export function copyCurrentPath(): void {
  const view = workspace.view;
  if (view.kind === 'single' && view.opened) void copyText(view.opened.absPath, 'Copied path');
  else if (workspace.currentPath) void copyText(workspace.currentPath, 'Copied path');
}

/** The selection, or the cursor line with its newline when nothing is selected (like Mod+C). */
export function copySelection(): void {
  const editor = editors.activeEditor();
  const model = editor?.getModel();
  const selection = editor?.getSelection();
  if (!model || !selection) return;
  const text = selection.isEmpty() ? model.getLineContent(selection.positionLineNumber) + '\n' : model.getValueInRange(selection);
  void copyText(text);
}

/** Runs a Monaco command (or an action added with addAction) in the active editor. */
export function runInActiveEditor(id: string): void {
  const editor = editors.activeEditor();
  if (!editor) return;
  editor.focus();
  // Actions added with addAction() are found by getAction(); most built-in navigation is only a command.
  const added = editor.getAction(id);
  if (added) void added.run();
  else editor.trigger('gutter', id, null);
}

export { back, forward };
