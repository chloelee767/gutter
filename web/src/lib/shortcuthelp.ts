// The keyboard help listing (HelpOverlay, palette hints); no browser APIs beyond `navigator`, so it is unit-testable.
import type { ReviewView } from '../../../src/shared/types';
import { hasDiff } from './features';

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
    title: 'All files (new layout)',
    items: [
      { keys: ['Alt+A'], label: 'Switch between all files and one file' },
      { keys: ['Alt+J', 'Alt+K'], label: 'Next / previous file' },
      { keys: ['Alt+V'], label: 'Toggle viewed (and go to next unviewed file)' },
      { keys: ['j', 'k', 'd', 'u'], label: 'Vim keys off: scroll by lines / half pages' },
      { keys: ['J', 'K', 'v', 'x', 'o'], label: 'Vim keys off: next / previous file, viewed, collapse, open on its own' },
    ],
  },
  {
    title: 'Files',
    items: [
      { keys: ['Mod+P', 'Mod+K'], label: 'Go to file / command palette' },
      { keys: ['Alt+J', 'Alt+K'], label: 'Next / previous file' },
      { keys: ['Alt+V'], label: 'Toggle viewed (and go to next unviewed file)' },
      { keys: ['F7', 'Shift+F7'], label: 'Next / previous change' },
      { keys: ['Mod+S'], label: 'Save file (editable reviews)' },
      { keys: ['Mod+Shift+V'], label: 'Toggle rendered markdown / source' },
      { keys: ['Mod+B'], label: 'Toggle sidebar' },
    ],
  },
  {
    title: 'Code navigation (LSP)',
    items: [
      { keys: ['F12', 'Mod+Click'], label: 'Go to definition' },
      { keys: ['Alt+F12'], label: 'Peek definition' },
      { keys: ['Shift+F12'], label: 'Find references (list with preview)' },
      { keys: ['Mod+F12'], label: 'Find implementations' },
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
      { keys: ['zc'], label: 'Collapse the unchanged lines at the cursor again' },
      { keys: ['za'], label: 'Collapse / expand the file (all-files view)' },
      { keys: ['gf'], label: 'Switch between all files and one file' },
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
      { keys: ['j', 'k', '<C-d>', '<C-u>', 'gg', 'G'], label: 'Scroll rendered markdown' },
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
export const FILES_REVIEW_LABELS: Record<string, string> = {
  'Next / previous file': 'Next / previous file with open comments',
  'Toggle viewed (and go to next unviewed file)': 'Toggle viewed' + DIFF_ONLY,
  'Next / previous change': 'Next / previous change' + DIFF_ONLY,
  'Show / hide unchanged regions': 'Show / hide unchanged regions' + DIFF_ONLY,
  'Next / previous change (crosses files)': 'Next / previous change' + DIFF_ONLY,
  'Next / previous unviewed file': 'Next / previous unviewed file' + DIFF_ONLY,
  'Mark viewed and go to the next unviewed file (never un-views)': 'Mark viewed' + DIFF_ONLY,
  'Mark unviewed': 'Mark unviewed' + DIFF_ONLY,
  'Middle of screen (in VISUAL; in NORMAL, M marks unviewed)': 'Middle of screen (in VISUAL)',
};

/** The help listing for a review (labels follow its features). */
export function shortcutGroups(review: ReviewView | null): ShortcutGroup[] {
  if (hasDiff(review)) return SHORTCUT_GROUPS;
  return SHORTCUT_GROUPS.map((g) => ({ ...g, items: g.items.map((item) => ({ ...item, label: FILES_REVIEW_LABELS[item.label] ?? item.label })) }));
}
