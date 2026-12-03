// Every user action, once: its label, its keys and when it applies. The palette, the help overlay and button titles
// read it, and the key handlers look keys up here, so an action is named, advertised and bound the same wherever it
// shows up. Runners live in commands.ts (they need the editors); this module is pure so it can be tested in node.
import { formatKeys, IS_MAC, matchesChord } from './keys';

export type ActionId =
  | 'definition' | 'type-definition' | 'references' | 'implementations' | 'hover' | 'find' | 'add-comment'
  | 'next-comment' | 'prev-comment' | 'comments-drawer' | 'next-file' | 'prev-file' | 'next-unviewed' | 'prev-unviewed'
  | 'toggle-viewed' | 'mark-viewed' | 'mark-unviewed' | 'next-change' | 'prev-change' | 'collapse-unchanged'
  | 'expand-unchanged' | 'collapse-unchanged-here' | 'collapse-file' | 'focus-code' | 'flow-mode' | 'back' | 'forward' | 'palette'
  | 'symbol-in-file' | 'workspace-symbol' | 'go-to-line' | 'save' | 'markdown-view' | 'sidebar' | 'copy-path'
  | 'copy-selection' | 'permalink-open' | 'permalink-copy' | 'help' | 'refresh' | 'diff-mode' | 'whitespace' | 'wrap'
  | 'unchanged' | 'semantic' | 'vim' | 'minimap' | 'font-up' | 'font-down' | 'github';

export type HelpGroupId = 'navigation' | 'files' | 'code' | 'comments' | 'view';

export interface ActionDef {
  id: ActionId;
  label: string;
  /** Files reviews step through the files with open comments. */
  filesReviewLabel?: string;
  /** PR reviews: the label names what the action does to the PR. */
  prLabel?: string;
  /** Extra words the palette matches before the label ("toggle", "inline"). */
  keywords?: string;
  /** Global keys, in formatKeys() syntax; shortcuts.ts binds them. */
  keys?: string[];
  /** NORMAL-mode keys while vim keys are on. */
  vimKeys?: string[];
  /** Plain keys of the all-files view while vim keys are off; flowkeys.ts binds them. */
  streamKeys?: string[];
  helpGroup?: HelpGroupId;
  /** Never applies to a files review: hidden there. */
  diffOnly?: boolean;
  /** Only PR reviews have it: left out of the palette elsewhere. */
  prOnly?: boolean;
  /** Left out of the palette: it is open already, or another entry does the same. */
  notInPalette?: boolean;
  /** `diff`: an editor of a diff with unchanged lines hidden. */
  needs?: 'file' | 'editor' | 'diff' | 'lsp' | 'one-file' | 'stream';
  /** With `needs: 'editor'`: also runs in the rendered view (on the selected text). */
  inRendered?: boolean;
}

export const ACTIONS: readonly ActionDef[] = [
  // Navigation
  { id: 'palette', label: 'Go to file or command', keys: ['Mod+P', 'Mod+K'], streamKeys: ['/'], helpGroup: 'navigation', notInPalette: true },
  { id: 'go-to-line', label: 'Go to line', keys: ['Ctrl+G'], vimKeys: [':N'], helpGroup: 'navigation', needs: 'file' },
  { id: 'symbol-in-file', label: 'Go to symbol in file', keys: ['Mod+Shift+O'], helpGroup: 'navigation', needs: 'file' },
  { id: 'workspace-symbol', label: 'Go to symbol in workspace' },
  { id: 'back', label: 'Navigate back', keys: ['Ctrl+-'], vimKeys: ['<C-o>'], helpGroup: 'navigation' },
  { id: 'forward', label: 'Navigate forward', keys: ['Ctrl+Shift+-'], vimKeys: IS_MAC ? ['<C-i>'] : [], helpGroup: 'navigation' },
  { id: 'find', label: 'Find in file', keys: ['Mod+F'], vimKeys: ['/'], helpGroup: 'navigation', needs: 'editor' },

  // Files and review
  {
    id: 'next-file',
    label: 'Next file',
    filesReviewLabel: 'Next file with open comments',
    keys: ['Alt+J'],
    vimKeys: [']f'],
    streamKeys: ['J', 'n', ']f'],
    helpGroup: 'files',
  },
  {
    id: 'prev-file',
    label: 'Previous file',
    filesReviewLabel: 'Previous file with open comments',
    keys: ['Alt+K'],
    vimKeys: ['[f'],
    streamKeys: ['K', 'p', '[f'],
    helpGroup: 'files',
  },
  { id: 'next-unviewed', label: 'Next unviewed file', vimKeys: [']u'], streamKeys: [']u'], helpGroup: 'files', diffOnly: true },
  { id: 'prev-unviewed', label: 'Previous unviewed file', vimKeys: ['[u'], streamKeys: ['[u'], helpGroup: 'files', diffOnly: true },
  {
    id: 'toggle-viewed',
    label: 'Toggle viewed (and go to the next unviewed file)',
    keys: ['Alt+V'],
    streamKeys: ['v'],
    helpGroup: 'files',
    diffOnly: true,
  },
  { id: 'mark-viewed', label: 'Mark viewed and go to the next unviewed file', vimKeys: ['m'], streamKeys: ['m'], helpGroup: 'files', diffOnly: true },
  { id: 'mark-unviewed', label: 'Mark unviewed', vimKeys: ['M'], streamKeys: ['M'], helpGroup: 'files', diffOnly: true },
  { id: 'next-change', label: 'Next change', keys: ['F7'], vimKeys: [']c'], streamKeys: [']c'], helpGroup: 'files', diffOnly: true },
  { id: 'prev-change', label: 'Previous change', keys: ['Shift+F7'], vimKeys: ['[c'], streamKeys: ['[c'], helpGroup: 'files', diffOnly: true },
  { id: 'flow-mode', label: 'Switch all files / one file', keys: ['Alt+A'], vimKeys: ['gf'], streamKeys: ['o', 'Enter'], helpGroup: 'files', diffOnly: true },
  { id: 'focus-code', label: 'Focus the code', streamKeys: ['i'], helpGroup: 'files', diffOnly: true, needs: 'stream' },
  { id: 'collapse-file', label: 'Collapse / expand file', vimKeys: ['za'], streamKeys: ['x'], helpGroup: 'files', diffOnly: true, needs: 'stream' },
  { id: 'sidebar', label: 'Toggle file list', keys: ['Mod+B'], helpGroup: 'files' },
  { id: 'save', label: 'Save file', keys: ['Mod+S'], vimKeys: [':w'], helpGroup: 'files', needs: 'file' },
  { id: 'copy-path', label: 'Copy file path', needs: 'file' },
  { id: 'refresh', label: 'Refresh review', prLabel: 'Refresh (fetch the PR again)' },
  { id: 'github', label: 'Open PR on GitHub', prOnly: true },

  // Code (LSP)
  { id: 'definition', label: 'Go to definition', keys: ['F12', 'Mod+Click'], vimKeys: ['gd'], helpGroup: 'code', needs: 'lsp' },
  { id: 'type-definition', label: 'Go to type definition', vimKeys: ['gy'], helpGroup: 'code', needs: 'lsp' },
  { id: 'references', label: 'Find references', keys: ['Shift+F12'], vimKeys: ['gr'], helpGroup: 'code', needs: 'lsp' },
  { id: 'implementations', label: 'Find implementations', keys: ['Mod+F12', 'Mod+Shift+F12'], vimKeys: ['gi'], helpGroup: 'code', needs: 'lsp' },
  { id: 'hover', label: 'Show hover', vimKeys: ['K'], helpGroup: 'code', needs: 'lsp' },

  // Comments
  // On macOS Cmd+Opt+C is left to the browser's DevTools and Monaco's match-case toggle: Ctrl+Opt+C is the key there.
  {
    id: 'add-comment',
    label: 'Add comment',
    keys: [IS_MAC ? 'Ctrl+Alt+C' : 'Mod+Alt+C'],
    vimKeys: ['gcc', 'v gc'],
    helpGroup: 'comments',
    needs: 'editor',
    inRendered: true,
  },
  { id: 'next-comment', label: 'Next comment in this file', vimKeys: [']t'], helpGroup: 'comments' },
  { id: 'prev-comment', label: 'Previous comment in this file', vimKeys: ['[t'], helpGroup: 'comments' },
  { id: 'comments-drawer', label: 'Toggle comments', keys: ['Alt+C'], helpGroup: 'comments' },
  { id: 'copy-selection', label: 'Copy', needs: 'editor' },
  { id: 'permalink-open', label: 'Open GitHub permalink', needs: 'editor' },
  { id: 'permalink-copy', label: 'Copy GitHub permalink', needs: 'editor' },

  // View
  { id: 'markdown-view', label: 'Toggle rendered markdown', keys: ['Mod+Shift+V'], helpGroup: 'view', needs: 'one-file' },
  // The "Hide unchanged lines" toggle does the same in the palette.
  { id: 'collapse-unchanged', label: 'Collapse all unchanged lines', vimKeys: ['zM'], helpGroup: 'view', diffOnly: true, notInPalette: true },
  { id: 'expand-unchanged', label: 'Expand all unchanged lines', vimKeys: ['zR'], helpGroup: 'view', diffOnly: true, notInPalette: true },
  { id: 'collapse-unchanged-here', label: 'Collapse unchanged lines here', vimKeys: ['zc'], helpGroup: 'view', diffOnly: true, needs: 'diff' },
  { id: 'help', label: 'Keyboard shortcuts', keys: ['?'], helpGroup: 'view' },
  { id: 'diff-mode', label: 'Side-by-side diff', keywords: 'diff layout inline', diffOnly: true },
  { id: 'unchanged', label: 'Hide unchanged lines', diffOnly: true },
  { id: 'whitespace', label: 'Ignore whitespace', diffOnly: true },
  { id: 'wrap', label: 'Word wrap' },
  { id: 'semantic', label: 'Semantic highlighting' },
  { id: 'minimap', label: 'Minimap' },
  { id: 'vim', label: 'Vim keys' },
  { id: 'font-up', label: 'Increase font size' },
  { id: 'font-down', label: 'Decrease font size' },
];

const BY_ID = new Map(ACTIONS.map((a) => [a.id, a]));

export function action(id: ActionId): ActionDef {
  return BY_ID.get(id)!;
}

export interface ActionContext {
  /** The review has a diff (not a files review). */
  diff: boolean;
  /** A PR review (some labels name what the action does to the PR). */
  pr: boolean;
  /** The "Hide unchanged lines" setting. */
  hideUnchanged: boolean;
  /** The all-files view is shown. */
  stream: boolean;
  /** A file is shown (the all-files view always shows files). */
  file: boolean;
  /** The file shown can switch between rendered markdown and source. */
  markdown: boolean;
  viewKind: 'diff' | 'single' | 'rendered' | 'placeholder' | 'empty' | 'other';
  /** The code editor actions apply to, if any. */
  editor: { side: 'old' | 'new'; inDiff: boolean; oldSideResolvable: boolean; lspUnavailable: string | null } | null;
}

export type Availability = { state: 'enabled' } | { state: 'disabled'; reason: string } | { state: 'hidden' };

export const REASONS = {
  noFile: 'No file open',
  rendered: 'Not available in the rendered view',
  noEditor: 'No code editor',
  oldSide: 'Navigation on the old side works on unchanged lines only',
  noServer: 'No language server for this file',
  oneFile: 'Switch to one file to toggle rendered markdown',
  stream: 'Only in the all files view',
  notMarkdown: 'Not a markdown file',
  notDiff: 'Not a diff',
  unchangedShown: 'Unchanged lines are shown (Hide unchanged lines is off)',
} as const;

/** Actions that switch the open palette to one of its modes. */
export const PALETTE_PREFIX: Partial<Record<ActionId, string>> = { 'go-to-line': ':', 'symbol-in-file': '@', 'workspace-symbol': '#' };

const ENABLED: Availability = { state: 'enabled' };
const disabled = (reason: string): Availability => ({ state: 'disabled', reason });

/** Never applies to this review type: left out of the palette, the help and menus. */
export function isHidden(def: { diffOnly?: boolean }, diff: boolean): boolean {
  return !!def.diffOnly && !diff;
}

/**
 * Hidden: never applies to this review type. Disabled with a reason: unavailable right now. A language server that is
 * starting or was stopped counts as available (the request starts it and reports its own state). The reason given is
 * the broadest that applies: no file, the rendered view, no code editor, no language server for the file, then the
 * old side of a changed line (which a file without a server could not fix by moving the cursor).
 */
export function availability(def: ActionDef, ctx: ActionContext): Availability {
  if (isHidden(def, ctx.diff)) return { state: 'hidden' };
  if (def.needs && def.needs !== 'stream' && !ctx.file) return disabled(REASONS.noFile);
  switch (def.needs) {
    case 'one-file':
      if (ctx.stream) return disabled(REASONS.oneFile);
      return ctx.markdown ? ENABLED : disabled(REASONS.notMarkdown);
    case 'stream':
      return ctx.stream ? ENABLED : disabled(REASONS.stream);
    case 'editor':
    case 'diff':
    case 'lsp': {
      if (ctx.viewKind === 'rendered') return def.inRendered ? ENABLED : disabled(REASONS.rendered);
      const editor = ctx.editor;
      if (!editor) return disabled(REASONS.noEditor);
      if (def.needs === 'editor') return ENABLED;
      if (def.needs === 'diff') {
        if (!editor.inDiff) return disabled(REASONS.notDiff);
        return ctx.hideUnchanged ? ENABLED : disabled(REASONS.unchangedShown);
      }
      if (editor.lspUnavailable) return disabled(editor.lspUnavailable);
      return editor.side === 'old' && !editor.oldSideResolvable ? disabled(REASONS.oldSide) : ENABLED;
    }
    default:
      return ENABLED;
  }
}

export function actionLabel(def: ActionDef, review: { diff: boolean; pr: boolean }): string {
  return (!review.diff && def.filesReviewLabel) || (review.pr && def.prLabel) || def.label;
}

/**
 * The keys that work in this view, for a title: the first global key, then the first vim key (vim keys on) or the
 * first all-files-view key (vim keys off, in that view).
 */
export function actionKeysText(def: ActionDef, opts: { vimKeys: boolean; stream: boolean }): string {
  const extra = opts.vimKeys ? def.vimKeys?.[0] : opts.stream ? def.streamKeys?.[0] : undefined;
  return [def.keys?.[0], extra]
    .filter((k): k is string => !!k)
    .map(formatKeys)
    .join(', ');
}

/** "Next file (⌥J, ]f)": a button title. */
export function formatActionTitle(def: ActionDef, opts: { vimKeys: boolean; stream: boolean; diff: boolean; pr?: boolean }): string {
  const keys = actionKeysText(def, opts);
  const label = actionLabel(def, { diff: opts.diff, pr: !!opts.pr });
  return keys ? `${label} (${keys})` : label;
}

/** The action a global key runs (`keys`). */
export function actionForKey(e: Parameters<typeof matchesChord>[0], mac = IS_MAC): ActionId | null {
  return ACTIONS.find((a) => a.keys?.some((k) => matchesChord(e, k, mac)))?.id ?? null;
}

/** Keys that start a two-key sequence in the all-files view (`]f`, `gg`). */
export const STREAM_PREFIXES = [']', '[', 'g'];

/** The action an all-files-view key runs (`streamKeys`). */
export function actionForStreamKey(key: string): ActionId | null {
  return ACTIONS.find((a) => a.streamKeys?.includes(key))?.id ?? null;
}
