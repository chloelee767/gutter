// Global keyboard shortcuts (capture phase, so they work while Monaco has focus). The keys come from the action
// table (`keys`); the help listing is in shortcuthelp.ts.
import type { ActionId } from './actiontable';
import { actionForKey } from './actiontable';
import { runAction } from './commands';
import { contextMenu } from './contextmenu.svelte';
import { editors } from './editors.svelte';
import { inStream } from './flow.svelte';
import { handleStreamKey } from './flowkeys';
import { locations } from './locations.svelte';
import { IS_MAC } from './keys';
import { settings } from './settings.svelte';
import { handleVimKey, handleVimSearchKey, handleVimTreeFilterKey, installVim, streamHasVimTarget } from './vim/dispatch';
import { EDITOR_CONTENT } from './vim/landing';
import { isFindWidgetOpen } from './vim/search';
import { workspace } from './workspace.svelte';

/** Text inputs other than Monaco's own (comment composer, palette, filter box). */
export function isForeignTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const editable = target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
  if (!editable) return false;
  const inMonaco = target.closest('.monaco-editor');
  if (!inMonaco) return true;
  // Monaco's hidden input (textarea or EditContext div) vs. inputs hosted inside the editor (view zones, widgets).
  return !!target.closest(`${EDITOR_CONTENT}, .quick-input-widget`);
}

/** Any place where a key types text, including an editable Monaco (its EditContext input is a plain, non-editable div). */
function isAnyTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (isForeignTextInput(target)) return true;
  if (target.closest('.monaco-editor')) return !editors.focusedEditorIsReadOnly();
  return false;
}

function anyOverlayOpen(): boolean {
  return workspace.paletteOpen || workspace.helpOpen || workspace.conflict !== null || locations.open || contextMenu.open;
}

/** Where an action's key is not gutter's here, it keeps its browser (or Monaco) meaning. */
function keyIsOurs(id: ActionId, e: KeyboardEvent): boolean {
  switch (id) {
    // Monaco's own find in an editor, the browser's elsewhere.
    case 'find':
      return false;
    // Without a file on screen F12 stays the browser's (devtools).
    case 'definition':
    case 'references':
    case 'implementations':
      return !!(editors.activeEditor() || editors.renderedView());
    // Paste-as-plain-text stays the browser's in text; the all-files view says why it cannot switch.
    case 'markdown-view':
      return inStream() ? !isAnyTextInput(e.target) : editors.canToggleMarkdownView();
    // Off macOS, Alt+C toggles case-sensitive search while an editor's find widget is open (macOS: Cmd+Alt+C).
    case 'comments-drawer':
      return IS_MAC || !isFindWidgetOpen(editors.focusedEditor());
    case 'help':
      return !isAnyTextInput(e.target);
    default:
      return true;
  }
}

function handle(e: KeyboardEvent): boolean {
  const id = actionForKey(e);
  const foreign = isForeignTextInput(e.target);
  if (id === 'palette') {
    // Never on top of another overlay (a popover closes as focus moves to the palette); never the browser's print.
    if (!anyOverlayOpen()) runAction('palette');
    return true;
  }
  // Menus and popovers own the keys while they have focus.
  const inPopover = contextMenu.open || (e.target instanceof Element && !!e.target.closest('.popover'));
  const f7 = id === 'next-change' || id === 'prev-change';
  // Where F7 does nothing here (an overlay, a text input), it still never reaches the browser's caret browsing.
  if (f7 && (inPopover || anyOverlayOpen() || foreign)) return true;
  if (inPopover && id !== 'save') return false;
  if (id === 'save') {
    if (!foreign) runAction('save');
    return true; // never the browser's "save page"
  }
  if (anyOverlayOpen()) return false;
  if (handleVimSearchKey(e) || handleVimTreeFilterKey(e)) return true;
  if (foreign) return false;
  if (id && keyIsOurs(id, e)) {
    runAction(id);
    return true;
  }
  if (inStream() && !(settings.vimKeys && streamHasVimTarget(e)) && handleStreamKey(e)) return true;
  return handleVimKey(e);
}

export function installShortcuts(): () => void {
  const listener = (e: KeyboardEvent) => {
    if (e.defaultPrevented && e.key !== 's') return;
    if (handle(e)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  window.addEventListener('keydown', listener, true);
  const uninstallVim = installVim();
  return () => {
    window.removeEventListener('keydown', listener, true);
    uninstallVim();
  };
}
