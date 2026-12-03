// Global keyboard shortcuts (capture phase, so they work while Monaco has focus); the help listing is in shortcuthelp.ts.
import {
  back,
  forward,
  nextFile,
  openPalette,
  toggleFlowMode,
  toggleComments,
  toggleSidebar,
  toggleViewedAndAdvance,
} from './actions';
import { runAction } from './commands';
import { contextMenu } from './contextmenu.svelte';
import { editors } from './editors.svelte';
import { inStream } from './flow.svelte';
import { handleStreamKey } from './flowkeys';
import { locations } from './locations.svelte';
import { IS_MAC } from './keys';
import { settings } from './settings.svelte';
import { handleVimKey, handleVimSearchKey, handleVimTreeFilterKey, installVim, streamHasVimTarget } from './vim/dispatch';
import { isFindWidgetOpen } from './vim/search';
import { workspace } from './workspace.svelte';

function isModifier(e: KeyboardEvent): boolean {
  return IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/** Text inputs other than Monaco's own (comment composer, palette, filter box). */
export function isForeignTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const editable = target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
  if (!editable) return false;
  const inMonaco = target.closest('.monaco-editor');
  if (!inMonaco) return true;
  // Monaco's hidden input (textarea or EditContext div) vs. inputs hosted inside the editor (view zones, widgets).
  return !!target.closest('.view-zones, .overlayWidgets, .contentWidgets, .overflowingContentWidgets, .quick-input-widget');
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

/** Physical key (layout- and Option-independent: macOS Alt+J types "∆"); falls back to `key` when code is unset. */
function physicalKey(e: KeyboardEvent): string {
  if (e.code) return e.code;
  const k = e.key;
  if (k === '-' || k === '_') return 'Minus';
  if (/^[a-z]$/i.test(k)) return `Key${k.toUpperCase()}`;
  return k;
}

function handle(e: KeyboardEvent, onSave: () => void): boolean {
  const mod = isModifier(e);
  const code = physicalKey(e);
  const foreign = isForeignTextInput(e.target);
  const save = mod && !e.altKey && !e.shiftKey && code === 'KeyS';
  const palette = mod && !e.altKey && !e.shiftKey && (code === 'KeyP' || code === 'KeyK');
  if (palette) {
    // Never on top of another overlay (a popover closes as focus moves to the palette); never the browser's print.
    if (!anyOverlayOpen()) openPalette();
    return true;
  }
  // Menus and popovers own the keys while they have focus.
  const inPopover = contextMenu.open || (e.target instanceof Element && !!e.target.closest('.popover'));
  if (inPopover && !save) return false;
  if (save) {
    if (!foreign) onSave();
    return true; // never the browser's "save page"
  }
  if (anyOverlayOpen()) return false;
  if (handleVimSearchKey(e) || handleVimTreeFilterKey(e)) return true;
  if (foreign) return false;
  const stream = inStream();

  // Without a file on screen F12 stays the browser's (devtools).
  if (code === 'F12' && !e.altKey && (editors.activeEditor() || editors.renderedView())) {
    if (mod) runAction('implementations'); // Mod+Shift+F12 is Monaco's peek implementation: the same list here
    else runAction(e.shiftKey ? 'references' : 'definition');
    return true;
  }
  if (mod && e.shiftKey && !e.altKey && code === 'KeyO') {
    runAction('symbol-in-file');
    return true;
  }

  // Only for a markdown file that can switch: elsewhere the key stays the browser's paste-as-plain-text.
  if (!stream && mod && e.shiftKey && !e.altKey && code === 'KeyV' && editors.canToggleMarkdownView()) {
    void editors.toggleMarkdownView();
    return true;
  }

  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    if (code === 'KeyJ') {
      nextFile(1);
      return true;
    }
    if (code === 'KeyK') {
      nextFile(-1);
      return true;
    }
    if (code === 'KeyV') {
      void toggleViewedAndAdvance();
      return true;
    }
    if (code === 'KeyA') {
      toggleFlowMode();
      return true;
    }
    // Off macOS, Alt+C toggles case-sensitive search while an editor's find widget is open (macOS: Cmd+Alt+C).
    if (code === 'KeyC' && (IS_MAC || !isFindWidgetOpen(editors.focusedEditor()))) {
      toggleComments();
      return true;
    }
  }
  if (mod && !e.altKey && !e.shiftKey && code === 'KeyB') {
    toggleSidebar();
    return true;
  }
  if (e.ctrlKey && !e.metaKey && !e.altKey && code === 'Minus') {
    if (e.shiftKey) forward();
    else back();
    return true;
  }
  // Ctrl+G like VS Code; on macOS Cmd+G stays Monaco's "find next".
  if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && code === 'KeyG') {
    openPalette(':');
    return true;
  }
  if (code === 'F7' && !mod && !e.altKey) {
    return editors.goToChange(e.shiftKey ? 'previous' : 'next');
  }
  if (e.key === '?' && !mod && !e.altKey && !isAnyTextInput(e.target)) {
    workspace.helpOpen = true;
    return true;
  }
  if (stream && !(settings.vimKeys && streamHasVimTarget(e)) && handleStreamKey(e)) return true;
  return handleVimKey(e);
}

export function installShortcuts(opts: { onSave: () => void }): () => void {
  const listener = (e: KeyboardEvent) => {
    if (e.defaultPrevented && e.key !== 's') return;
    if (handle(e, opts.onSave)) {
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
