// Global keyboard shortcuts (capture phase, so they work while Monaco has focus); the help listing is in shortcuthelp.ts.
import {
  back,
  forward,
  nextFile,
  openPalette,
  toggleFlowMode,
  toggleSidebar,
  toggleViewedAndAdvance,
} from './actions';
import { editors } from './editors.svelte';
import { inStream } from './flow.svelte';
import { handleStreamKey } from './flowkeys';
import { focusedCodeEditor, locations, showLocations } from './locations.svelte';
import { handlePeekKey } from './peekkeys';
import { IS_MAC } from './shortcuthelp';
import { handleVimKey, handleVimSearchKey, handleVimTreeFilterKey, installVim } from './vim/dispatch';
import { workspace } from './workspace.svelte';

export { formatKeys, IS_MAC, SHORTCUT_GROUPS, shortcutGroups, type ShortcutGroup, type ShortcutInfo } from './shortcuthelp';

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
  return workspace.paletteOpen || workspace.helpOpen || workspace.conflict !== null || locations.open;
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

  if (mod && !e.altKey && !e.shiftKey && (code === 'KeyP' || code === 'KeyK')) {
    openPalette();
    return true;
  }
  if (mod && !e.altKey && !e.shiftKey && code === 'KeyS') {
    if (!foreign) onSave();
    return true; // never the browser's "save page"
  }
  if (anyOverlayOpen()) return false;
  if (handleVimSearchKey(e) || handleVimTreeFilterKey(e)) return true;
  if (foreign) return false;
  if (handlePeekKey(e)) return true;
  const stream = inStream();

  if (code === 'F12' && !e.altKey && (e.shiftKey || mod)) {
    const editor = focusedCodeEditor();
    if (!editor) return false;
    void showLocations(e.shiftKey ? 'references' : 'implementations', editor);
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
  if (!stream && code === 'F7' && !mod && !e.altKey) {
    return editors.goToChange(e.shiftKey ? 'previous' : 'next');
  }
  if (e.key === '?' && !mod && !e.altKey && !isAnyTextInput(e.target)) {
    workspace.helpOpen = true;
    return true;
  }
  // The stream has no cursor: vim's editor keys would act on the single-file editor hidden behind it.
  if (stream && handleStreamKey(e)) return true;
  if (stream && !(e.target instanceof Element && e.target.closest('[data-vim-pane]'))) return false;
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
