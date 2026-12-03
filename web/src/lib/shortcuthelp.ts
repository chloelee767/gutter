// The keyboard help listing (HelpOverlay), generated from the action table plus a few keys that are not actions.
import type { ReviewView } from '../../../src/shared/types';
import { ACTIONS, actionLabel, isHidden, type HelpGroupId } from './actiontable';
import { hasDiff } from './features';
import { IS_MAC } from './keys';

export interface ShortcutInfo {
  label: string;
  keys: string[];
  /** Keys of the all-files view (vim keys off): only work there, so the help shows them in their own column. */
  streamKeys?: string[];
}

export interface ShortcutGroup {
  title: string;
  /** Long: laid out in columns across the dialog. */
  wide?: boolean;
  items: ShortcutInfo[];
}

interface StaticRow extends ShortcutInfo {
  diffOnly?: boolean;
}

const GROUPS: { id: HelpGroupId; title: string; extra?: StaticRow[] }[] = [
  {
    id: 'navigation',
    title: 'Navigation',
    extra: [
      { label: 'Navigate back / forward (mouse)', keys: ['Mouse 4', 'Mouse 5'] },
      { label: 'Scroll', keys: [], streamKeys: ['j', 'k', 'd', 'u', 'gg', 'G'] },
    ],
  },
  {
    id: 'files',
    title: 'Files and review',
    extra: [
      { label: 'File list: move, open (Space: preview)', keys: ['j', 'k', 'Enter', 'Space'] },
      { label: 'File list: toggle viewed', keys: ['v'], diffOnly: true },
    ],
  },
  { id: 'code', title: 'Code (LSP)' },
  {
    id: 'comments',
    title: 'Comments',
    extra: [
      { label: 'Comment on a line (drag for a range)', keys: ['Click +'] },
      { label: 'Comments list: move, open', keys: ['j', 'k', 'Enter'] },
    ],
  },
  { id: 'view', title: 'View', extra: [{ label: 'Close overlay or widget', keys: ['Esc'] }] },
];

const PALETTE_PREFIXES: ShortcutGroup = {
  title: 'Palette prefixes',
  items: [
    { keys: [':'], label: 'Go to line' },
    { keys: ['>'], label: 'Commands' },
    { keys: ['@'], label: 'Symbols in this file' },
    { keys: ['#'], label: 'Workspace symbols' },
  ],
};

/** Vim keys that are not actions: motions, scrolling, editing. */
const VIM_MOTIONS: { title: string; items: StaticRow[] } = {
  title: 'Vim motions',
  items: [
    { keys: ['j', 'k', 'h', 'l'], label: 'Move (counts: 5j)' },
    { keys: ['w', 'b', 'e'], label: 'Words' },
    { keys: ['0', '^', '$'], label: 'Line start / first non-blank / end' },
    { keys: ['{', '}'], label: 'Previous / next empty line' },
    { keys: ['gg', 'G'], label: 'First / last line ({N}G: line N)' },
    { keys: ['H', 'M', 'L'], label: 'Top / middle (VISUAL) / bottom of screen' },
    { keys: ['zz', 'zt', 'zb'], label: 'Scroll cursor to center / top / bottom' },
    { keys: ['<C-d>', '<C-u>'], label: 'Half page down / up (macOS)' },
    { keys: ['<C-f>', '<C-b>'], label: 'Page down / up (macOS)' },
    { keys: ['<C-e>', '<C-y>'], label: 'Scroll one line (macOS; elsewhere these Ctrl keys keep their usual meaning)' },
    { keys: ['n', 'N'], label: 'Next / previous match' },
    { keys: [']c', '[c'], label: 'Changes: continue into the next / previous file', diffOnly: true },
    { keys: [':wq', ':x', ':q'], label: 'Save; :q explains how to close' },
    { keys: ['j', 'k', '<C-d>', '<C-u>', 'gg', 'G'], label: 'Rendered markdown: scroll' },
    { keys: ['*', '#'], label: 'Next / previous occurrence' },
    { keys: ['<C-w>h', '<C-w>l', '<C-w>w'], label: 'Focus left / right / next pane (macOS; the browser takes Ctrl+W elsewhere)' },
    { keys: ['v', 'V', 'y'], label: 'Visual / visual line / copy' },
    { keys: ['i', 'a', 'I', 'A', 'o', 'O'], label: 'Insert (editable files)' },
    { keys: ['u', '<C-r>'], label: 'Undo / redo (editable files)' },
    { keys: ['Esc'], label: 'Leave insert / visual' },
    { keys: ['/'], label: `File list: filter (Esc back to the list${IS_MAC ? ', <C-w>l to the editor' : ''})` },
  ],
};

/** The help for a review: actions that never apply to it are left out; vim keys only while they are on. */
export function shortcutGroups(review: ReviewView | null, vimKeys: boolean): ShortcutGroup[] {
  const diff = hasDiff(review);
  // The all-files view only exists in diff reviews.
  const streamKeysOf = (keys: string[] | undefined) => (!vimKeys && diff ? keys : undefined);
  const groups: ShortcutGroup[] = GROUPS.map((g) => {
    const fromActions: ShortcutInfo[] = ACTIONS.filter((a) => a.helpGroup === g.id && !isHidden(a, diff)).map((a) => ({
      label: actionLabel(a, { diff, pr: !!review?.pr }),
      keys: [...(a.keys ?? []), ...(vimKeys ? (a.vimKeys ?? []) : [])],
      streamKeys: streamKeysOf(a.streamKeys),
    }));
    const extra: ShortcutInfo[] = (g.extra ?? [])
      .filter((row) => !isHidden(row, diff))
      .map((row) => ({ label: row.label, keys: row.keys, streamKeys: streamKeysOf(row.streamKeys) }));
    const items = [...fromActions, ...extra].filter((item) => item.keys.length > 0 || (item.streamKeys?.length ?? 0) > 0);
    return { title: g.title, items };
  });
  groups.push(PALETTE_PREFIXES);
  if (vimKeys) {
    const items = VIM_MOTIONS.items.filter((row) => !isHidden(row, diff)).map((row) => ({ label: row.label, keys: row.keys }));
    groups.push({ title: VIM_MOTIONS.title, wide: true, items });
  }
  return groups;
}
