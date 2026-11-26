// Command palette (">") entries.
import {
  back,
  changeFontSize,
  copyCurrentPath,
  forward,
  nextFile,
  nextUnviewedFile,
  refresh,
  saveWithFeedback,
  setUiLayout,
  showSidebarTab,
  toggleDiffMode,
  toggleFlowMode,
  toggleSetting,
  toggleSidebar,
  toggleVimKeys,
  toggleViewedAndAdvance,
} from './actions';
import { editors } from './editors.svelte';
import { showLocations } from './locations.svelte';
import type { LocationQuery } from './lsp';
import { hasDiff } from './features';
import { settings } from './settings.svelte';
import { IS_MAC } from './shortcuts';
import { app } from './state.svelte';
import { workspace } from './workspace.svelte';

export interface Command {
  id: string;
  label: string;
  keys?: string;
  vimKeys?: string;
  run(): void;
}

const onOff = (v: boolean) => (v ? 'on' : 'off');

/** Hidden in files reviews (no diff, no viewed state). */
const DIFF_ONLY = new Set(['diff-mode', 'whitespace', 'unchanged', 'viewed', 'next-unviewed', 'next-change', 'prev-change']);

export function commands(): Command[] {
  const list: Command[] = [
    { id: 'diff-mode', label: `Toggle diff layout (now ${workspace.inline ? 'inline' : 'side-by-side'})`, run: toggleDiffMode },
    { id: 'whitespace', label: `Toggle ignore whitespace (now ${onOff(settings.ignoreWhitespace)})`, run: () => toggleSetting('ignoreWhitespace') },
    { id: 'wrap', label: `Toggle word wrap (now ${onOff(settings.wordWrap)})`, run: () => toggleSetting('wordWrap') },
    { id: 'unchanged', label: `Toggle hide unchanged regions (now ${onOff(settings.hideUnchanged)})`, run: () => toggleSetting('hideUnchanged') },
    { id: 'semantic', label: `Toggle semantic highlighting (now ${onOff(settings.semanticHighlighting)})`, run: () => toggleSetting('semanticHighlighting') },
    { id: 'vim', label: `Toggle vim keys (now ${onOff(settings.vimKeys)})`, run: toggleVimKeys },
    { id: 'minimap', label: `Toggle minimap (now ${onOff(settings.minimap)})`, run: () => toggleSetting('minimap') },
    { id: 'font-up', label: 'Increase font size', run: () => changeFontSize(1) },
    { id: 'font-down', label: 'Decrease font size', run: () => changeFontSize(-1) },
    { id: 'refresh', label: app.review?.target.kind === 'pr' ? 'Refresh (fetch PR)' : 'Refresh review', run: () => void refresh() },
    { id: 'viewed', label: 'Toggle viewed for this file (and go to next unviewed)', keys: 'Alt+V', run: () => void toggleViewedAndAdvance() },
    { id: 'next-file', label: 'Next file', keys: 'Alt+J', vimKeys: ']f', run: () => nextFile(1) },
    { id: 'prev-file', label: 'Previous file', keys: 'Alt+K', vimKeys: '[f', run: () => nextFile(-1) },
    { id: 'next-unviewed', label: 'Next unviewed file', vimKeys: ']u', run: nextUnviewedFile },
    { id: 'next-change', label: 'Next change', keys: 'F7', vimKeys: ']c', run: () => editors.goToChange('next') },
    { id: 'prev-change', label: 'Previous change', keys: 'Shift+F7', vimKeys: '[c', run: () => editors.goToChange('previous') },
    { id: 'back', label: 'Navigate back', keys: 'Ctrl+-', vimKeys: '<C-o>', run: back },
    { id: 'forward', label: 'Navigate forward', keys: 'Ctrl+Shift+-', vimKeys: IS_MAC ? '<C-i>' : undefined, run: forward },
    { id: 'sidebar', label: 'Toggle sidebar', keys: 'Mod+B', run: toggleSidebar },
    { id: 'flow-mode', label: 'Switch between all files and single file', keys: 'Alt+A', run: toggleFlowMode },
    { id: 'ui-layout', label: settings.ui === 'flow' ? 'Use the classic layout' : 'Use the new layout', run: () => setUiLayout(settings.ui === 'flow' ? 'classic' : 'flow') },
    { id: 'tab-files', label: 'Show files', run: () => showSidebarTab('files') },
    { id: 'tab-comments', label: 'Show comments', run: () => showSidebarTab('comments') },
    { id: 'tab-overview', label: app.review?.pr ? 'Show PR description' : 'Show overview', run: () => showSidebarTab('overview') },
    { id: 'copy-path', label: 'Copy file path', run: copyCurrentPath },
    { id: 'permalink-open', label: 'Open GitHub permalink for selection', run: () => runEditorAction('gutter.permalink.open', true) },
    { id: 'permalink-copy', label: 'Copy GitHub permalink for selection', run: () => runEditorAction('gutter.permalink.copy', true) },
    { id: 'markdown-view', label: 'Toggle rendered markdown', keys: 'Mod+Shift+V', run: () => void editors.toggleMarkdownView() },
    { id: 'save', label: 'Save file', keys: 'Mod+S', vimKeys: ':w', run: () => void saveWithFeedback() },
    { id: 'help', label: 'Show keyboard shortcuts', keys: '?', run: () => (workspace.helpOpen = true) },
    { id: 'outline', label: 'Go to symbol in editor (outline)', keys: 'Mod+Shift+O', run: () => runEditorAction('editor.action.quickOutline') },
    { id: 'references', label: 'Find all references at cursor', keys: 'Shift+F12', vimKeys: 'gr', run: () => runLocations('references') },
    { id: 'implementations', label: 'Go to implementations at cursor', keys: 'Mod+F12', vimKeys: 'gi', run: () => runLocations('implementations') },
    { id: 'type-definition', label: 'Go to type definition at cursor', vimKeys: 'gy', run: () => runEditorAction('editor.action.goToTypeDefinition') },
  ];
  if (app.review?.pr) {
    const url = app.review.pr.url;
    list.push({ id: 'github', label: 'Open PR on GitHub', run: () => window.open(url, '_blank', 'noopener') });
  }
  return hasDiff(app.review) ? list : list.filter((c) => !DIFF_ONLY.has(c.id));
}

function runLocations(query: LocationQuery): void {
  const editor = editors.activeEditor();
  if (editor) void showLocations(query, editor);
}

function runEditorAction(id: string, registered = false): void {
  const editor = editors.activeEditor();
  if (!editor) return;
  editor.focus();
  // Actions added with addAction() are found by getAction(); built-in navigation is only a command.
  if (registered) {
    void editor.getAction(id)?.run();
    return;
  }
  // Most navigation commands are registered as commands, not editor actions (getAction() returns null).
  editor.trigger('palette', id, null);
}
