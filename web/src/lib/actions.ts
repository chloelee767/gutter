// User-level actions shared by shortcuts, the command palette and toolbar buttons.
import { api } from './api';
import { editors } from './editors.svelte';
import { adjacentFile, findEntry, setViewed } from './files';
import { back, forward, navigate } from './navigation';
import { settings, updateSettings, type SidebarTab } from './settings.svelte';
import { app, applyReview, notify } from './state.svelte';
import { workspace } from './workspace.svelte';

export function openFile(path: string): void {
  navigate({ kind: 'review-file', path });
}

export function nextFile(direction: 1 | -1): void {
  const next = adjacentFile(workspace.currentPath, direction);
  if (next) openFile(next.path);
  else notify(direction === 1 ? 'Last file' : 'First file');
}

export function nextUnviewedFile(): void {
  const next = adjacentFile(workspace.currentPath, 1, { unviewedOnly: true });
  if (next) openFile(next.path);
  else notify('All files viewed');
}

/** Alt+V: mark the current file viewed and move on; on an already viewed file, unmark it. */
export async function toggleViewedAndAdvance(): Promise<void> {
  const path = workspace.currentPath;
  const entry = path ? findEntry(path) : null;
  if (!entry) return;
  if (entry.viewed) {
    await setViewed(entry, false);
    return;
  }
  await setViewed(entry, true);
  const next = adjacentFile(entry.path, 1, { unviewedOnly: true });
  if (next) openFile(next.path);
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
  updateSettings({ [key]: !settings[key] });
  editors.applySettings();
}

export function changeFontSize(delta: number): void {
  updateSettings({ fontSize: Math.max(9, Math.min(24, settings.fontSize + delta)) });
  editors.applySettings();
}

export function toggleSidebar(): void {
  updateSettings({ sidebarCollapsed: !settings.sidebarCollapsed });
}

export function showSidebarTab(tab: SidebarTab): void {
  updateSettings({ sidebarTab: tab, sidebarCollapsed: false });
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

export { back, forward };
