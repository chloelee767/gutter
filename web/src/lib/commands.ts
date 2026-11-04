// Command palette (">") entries.
import {
  back,
  changeFontSize,
  copyCurrentPath,
  forward,
  nextFile,
  nextUnviewedFile,
  refresh,
  showSidebarTab,
  toggleDiffMode,
  toggleSetting,
  toggleSidebar,
  toggleViewedAndAdvance,
} from './actions';
import { editors } from './editors.svelte';
import { settings } from './settings.svelte';
import { app } from './state.svelte';
import { workspace } from './workspace.svelte';

export interface Command {
  id: string;
  label: string;
  keys?: string;
  run(): void;
}

const onOff = (v: boolean) => (v ? 'on' : 'off');

export function commands(): Command[] {
  const list: Command[] = [
    { id: 'diff-mode', label: `Toggle diff layout (now ${workspace.inline ? 'inline' : 'side-by-side'})`, run: toggleDiffMode },
    { id: 'whitespace', label: `Toggle ignore whitespace (now ${onOff(settings.ignoreWhitespace)})`, run: () => toggleSetting('ignoreWhitespace') },
    { id: 'wrap', label: `Toggle word wrap (now ${onOff(settings.wordWrap)})`, run: () => toggleSetting('wordWrap') },
    { id: 'unchanged', label: `Toggle hide unchanged regions (now ${onOff(settings.hideUnchanged)})`, run: () => toggleSetting('hideUnchanged') },
    { id: 'semantic', label: `Toggle semantic highlighting (now ${onOff(settings.semanticHighlighting)})`, run: () => toggleSetting('semanticHighlighting') },
    { id: 'minimap', label: `Toggle minimap (now ${onOff(settings.minimap)})`, run: () => toggleSetting('minimap') },
    { id: 'font-up', label: 'Increase font size', run: () => changeFontSize(1) },
    { id: 'font-down', label: 'Decrease font size', run: () => changeFontSize(-1) },
    { id: 'refresh', label: app.review?.target.kind === 'pr' ? 'Refresh (fetch PR)' : 'Refresh review', run: () => void refresh() },
    { id: 'viewed', label: 'Toggle viewed for this file (and go to next unviewed)', keys: 'Alt+V', run: () => void toggleViewedAndAdvance() },
    { id: 'next-file', label: 'Next file', keys: 'Alt+J', run: () => nextFile(1) },
    { id: 'prev-file', label: 'Previous file', keys: 'Alt+K', run: () => nextFile(-1) },
    { id: 'next-unviewed', label: 'Next unviewed file', run: nextUnviewedFile },
    { id: 'next-change', label: 'Next change', keys: 'F7', run: () => editors.goToChange('next') },
    { id: 'prev-change', label: 'Previous change', keys: 'Shift+F7', run: () => editors.goToChange('previous') },
    { id: 'back', label: 'Navigate back', keys: 'Ctrl+-', run: back },
    { id: 'forward', label: 'Navigate forward', keys: 'Ctrl+Shift+-', run: forward },
    { id: 'sidebar', label: 'Toggle sidebar', keys: 'Mod+B', run: toggleSidebar },
    { id: 'tab-files', label: 'Show files', run: () => showSidebarTab('files') },
    { id: 'tab-comments', label: 'Show comments', run: () => showSidebarTab('comments') },
    { id: 'tab-overview', label: app.review?.pr ? 'Show PR description' : 'Show overview', run: () => showSidebarTab('overview') },
    { id: 'copy-path', label: 'Copy file path', run: copyCurrentPath },
    { id: 'save', label: 'Save file', keys: 'Mod+S', run: () => void editors.save() },
    { id: 'help', label: 'Show keyboard shortcuts', keys: '?', run: () => (workspace.helpOpen = true) },
    { id: 'outline', label: 'Go to symbol in editor (outline)', keys: 'Mod+Shift+O', run: () => runEditorAction('editor.action.quickOutline') },
    { id: 'references', label: 'Find all references at cursor', keys: 'Shift+F12', run: () => runEditorAction('editor.action.referenceSearch.trigger') },
    { id: 'implementations', label: 'Go to implementations at cursor', keys: 'Mod+F12', run: () => runEditorAction('editor.action.goToImplementation') },
    { id: 'type-definition', label: 'Go to type definition at cursor', run: () => runEditorAction('editor.action.goToTypeDefinition') },
  ];
  if (app.review?.pr) {
    const url = app.review.pr.url;
    list.push({ id: 'github', label: 'Open PR on GitHub', run: () => window.open(url, '_blank', 'noopener') });
  }
  return list;
}

function runEditorAction(id: string): void {
  const editor = editors.activeEditor();
  if (!editor) return;
  editor.focus();
  // Most navigation commands are registered as commands, not editor actions (getAction() returns null).
  editor.trigger('palette', id, null);
}
