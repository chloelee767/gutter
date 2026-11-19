// Global keyboard shortcuts (capture phase, so they work while Monaco has focus) and the help listing.
import type { ReviewView } from '../../../src/shared/types';
import {
  back,
  forward,
  nextFile,
  openPalette,
  toggleSidebar,
  toggleViewedAndAdvance,
} from './actions';
import { editors } from './editors.svelte';
import { hasDiff } from './features';
import { handleVimKey, handleVimSearchKey, handleVimTreeFilterKey, installVim } from './vim/dispatch';
import { workspace } from './workspace.svelte';

export const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Render a key combo for display ("Mod+Shift+O" -> "⌘⇧O" on macOS, "Ctrl+Shift+O" elsewhere). */
export function formatKeys(combo: string): string {
  return combo
    .split(' ')
    .map((chord) => {
      const parts = chord.split(/\+(?=.)/); // a trailing '+' is the key itself ("Click +")
      if (!IS_MAC) return parts.map((p) => (p === 'Mod' ? 'Ctrl' : p)).join('+');
      const sym: Record<string, string> = { Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Enter: '↩', Up: '↑', Down: '↓', Left: '←', Right: '→' };
      return parts.map((p) => sym[p] ?? p).join('');
    })
    .join(' ');
}

export interface ShortcutInfo {
  keys: string[];
  label: string;
}

export interface ShortcutGroup {
  title: string;
  vim?: boolean;
  items: ShortcutInfo[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'Files',
    items: [
      { keys: ['Mod+P', 'Mod+K'], label: 'Go to file / command palette' },
      { keys: ['Alt+J', 'Alt+K'], label: 'Next / previous file' },
      { keys: ['Alt+V'], label: 'Toggle viewed (and go to next unviewed file)' },
      { keys: ['F7', 'Shift+F7'], label: 'Next / previous change' },
      { keys: ['Mod+S'], label: 'Save file (editable reviews)' },
      { keys: ['Mod+B'], label: 'Toggle sidebar' },
    ],
  },
  {
    title: 'Code navigation (LSP)',
    items: [
      { keys: ['F12', 'Mod+Click'], label: 'Go to definition' },
      { keys: ['Alt+F12'], label: 'Peek definition' },
      { keys: ['Shift+F12'], label: 'Peek references' },
      { keys: ['Mod+F12'], label: 'Go to implementations' },
      { keys: ['Mod+Shift+O'], label: 'Go to symbol in file (outline)' },
      { keys: ['Mod+P then @'], label: 'Symbols in file (palette)' },
      { keys: ['Mod+P then #'], label: 'Workspace symbols' },
      { keys: ['Ctrl+-', 'Ctrl+Shift+-'], label: 'Navigate back / forward' },
      { keys: ['Mouse 4', 'Mouse 5'], label: 'Navigate back / forward' },
    ],
  },
  {
    title: 'Comments',
    items: [
      { keys: ['Ctrl+Alt+C'], label: 'Comment on selected lines' },
      { keys: ['Click +'], label: 'Comment on a line (drag for a range)' },
    ],
  },
  {
    title: 'Palette prefixes',
    items: [
      { keys: [':'], label: 'Go to line' },
      { keys: ['>'], label: 'Commands' },
      { keys: ['@'], label: 'Symbols in the current file' },
      { keys: ['#'], label: 'Workspace symbols' },
    ],
  },
  {
    title: 'Editor',
    items: [
      { keys: ['Mod+F'], label: 'Find in file' },
      { keys: ['Ctrl+G'], label: 'Go to line (palette)' },
      { keys: ['?'], label: 'This help' },
      { keys: ['Esc'], label: 'Close overlay / peek' },
    ],
  },
  {
    title: 'Vim (NORMAL mode)',
    vim: true,
    items: [
      { keys: ['j', 'k', 'h', 'l'], label: 'Move (counts: 5j)' },
      { keys: ['w', 'b', 'e'], label: 'Words' },
      { keys: ['0', '^', '$'], label: 'Line start / first non-blank / end' },
      { keys: ['{', '}'], label: 'Previous / next empty line' },
      { keys: ['gg', 'G'], label: 'First / last line ({N}G: line N)' },
      { keys: ['H', 'L'], label: 'Top / bottom of screen' },
      { keys: ['M'], label: 'Middle of screen (in VISUAL; in NORMAL, M marks unviewed)' },
      { keys: ['zz', 'zt', 'zb'], label: 'Scroll cursor to center / top / bottom' },
      { keys: ['zR', 'zM'], label: 'Show / hide unchanged regions' },
      { keys: ['<C-d>', '<C-u>'], label: 'Half page down / up (macOS)' },
      { keys: ['<C-f>', '<C-b>'], label: 'Page down / up (macOS)' },
      { keys: ['<C-e>', '<C-y>'], label: 'Scroll one line (macOS; elsewhere these Ctrl keys keep their usual meaning)' },
      { keys: ['/', 'n', 'N'], label: 'Find (Enter accepts), next / previous match' },
      { keys: ['*', '#'], label: 'Next / previous occurrence' },
      { keys: [':N', ':w'], label: 'Go to line / save (:wq, :x too; :q explains how to close)' },
      { keys: [']c', '[c'], label: 'Next / previous change (crosses files)' },
      { keys: [']f', '[f'], label: 'Next / previous file' },
      { keys: [']u', '[u'], label: 'Next / previous unviewed file' },
      { keys: ['m'], label: 'Mark viewed and go to the next unviewed file (never un-views)' },
      { keys: ['M'], label: 'Mark unviewed' },
      { keys: [']t', '[t'], label: 'Next / previous comment in this file' },
      { keys: ['gcc'], label: 'Comment on line' },
      { keys: ['v gc', 'V gc'], label: 'Comment on selection' },
      { keys: ['gd', 'gy', 'gi', 'gr', 'K'], label: 'Definition / type definition / implementations / references / hover' },
      { keys: ['<C-o>', '<C-i>'], label: 'Back / forward (<C-i> macOS only)' },
      { keys: ['<C-w>h', '<C-w>l', '<C-w>w'], label: 'Focus left / right / next pane (macOS; the browser takes Ctrl+W elsewhere)' },
      { keys: ['v', 'V', 'y'], label: 'Visual / visual line / copy' },
      { keys: ['i', 'a', 'I', 'A', 'o', 'O'], label: 'Insert (editable files)' },
      { keys: ['u', '<C-r>'], label: 'Undo / redo (editable files)' },
      { keys: ['Esc'], label: 'Close widget, leave insert / visual' },
      { keys: ['Enter', 'Space', '/'], label: `File tree: open + focus editor / preview / filter (Esc back to the list${IS_MAC ? ', <C-w>l to the editor' : ''})` },
    ],
  },
];

const DIFF_ONLY = ' (diff reviews only)';

/** Help labels that differ in a files review: file steps go through commented files; diff keys only show a notice. */
const FILES_REVIEW_LABELS: Record<string, string> = {
  'Next / previous file': 'Next / previous file with open comments',
  'Toggle viewed (and go to next unviewed file)': 'Toggle viewed' + DIFF_ONLY,
  'Next / previous change': 'Next / previous change' + DIFF_ONLY,
  'Show / hide unchanged regions': 'Show / hide unchanged regions' + DIFF_ONLY,
  'Next / previous change (crosses files)': 'Next / previous change' + DIFF_ONLY,
  'Next / previous unviewed file': 'Next / previous unviewed file' + DIFF_ONLY,
  'Mark viewed and go to the next unviewed file (never un-views)': 'Mark viewed' + DIFF_ONLY,
  'Mark unviewed': 'Mark unviewed' + DIFF_ONLY,
};

/** The help listing for a review (labels follow its features). */
export function shortcutGroups(review: ReviewView | null): ShortcutGroup[] {
  if (hasDiff(review)) return SHORTCUT_GROUPS;
  return SHORTCUT_GROUPS.map((g) => ({ ...g, items: g.items.map((item) => ({ ...item, label: FILES_REVIEW_LABELS[item.label] ?? item.label })) }));
}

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
  return workspace.paletteOpen || workspace.helpOpen || workspace.conflict !== null;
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
