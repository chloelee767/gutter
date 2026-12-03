import type { ActionId } from '../actiontable';

export type VimContext = 'normal' | 'visual' | 'tree';

export interface KeyInput {
  key: string;
  ctrl: boolean;
}

export type VimCommand =
  | 'left' | 'right' | 'down' | 'up' | 'wordNext' | 'wordPrev' | 'wordEnd'
  | 'lineStart' | 'lineFirstNonBlank' | 'lineEnd' | 'paragraphPrev' | 'paragraphNext' | 'firstLine' | 'lastLine'
  | 'halfPageDown' | 'halfPageUp' | 'pageDown' | 'pageUp' | 'scrollLineDown' | 'scrollLineUp'
  | 'viewportTop' | 'viewportMiddle' | 'viewportBottom' | 'scrollCenter' | 'scrollTop' | 'scrollBottom'
  | 'showUnchanged' | 'hideUnchanged' | 'collapseUnchanged' | 'toggleFile' | 'switchView'
  | 'find' | 'findNext' | 'findPrev' | 'wordUnderCursorNext' | 'wordUnderCursorPrev' | 'exLine'
  | 'nextHunk' | 'prevHunk' | 'nextFile' | 'prevFile' | 'nextUnviewed' | 'prevUnviewed'
  | 'markViewed' | 'markUnviewed' | 'nextThread' | 'prevThread' | 'comment'
  | 'definition' | 'typeDefinition' | 'implementation' | 'references' | 'hover' | 'back' | 'forward'
  | 'undo' | 'redo' | 'insert' | 'append' | 'insertLineStart' | 'appendLineEnd' | 'openBelow' | 'openAbove'
  | 'visual' | 'visualLine' | 'yank' | 'paneLeft' | 'paneRight' | 'paneNext';

export interface KeyBinding {
  keys: string;
  command: VimCommand;
  contexts: readonly VimContext[];
  repeat?: boolean;
  macOnly?: boolean;
}

export type FeedResult =
  | { kind: 'command'; command: VimCommand; count: number | null; repeat: boolean; viaFallback?: true }
  | { kind: 'pending'; display: string }
  | { kind: 'cancelled' }
  | { kind: 'hint'; key: string }
  | { kind: 'swallow' }
  | { kind: 'pass' };

type KeyEventLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'keyCode'>;

const N: readonly VimContext[] = ['normal'];
const NV: readonly VimContext[] = ['normal', 'visual'];
const V: readonly VimContext[] = ['visual'];
const ALL: readonly VimContext[] = ['normal', 'visual', 'tree'];

const bind = (
  keys: string,
  command: VimCommand,
  contexts: readonly VimContext[],
  flags: { repeat?: true; macOnly?: true } = {},
): KeyBinding => ({ keys, command, contexts, ...flags });

export const KEYMAP: readonly KeyBinding[] = [
  bind('h', 'left', NV, { repeat: true }),
  bind('l', 'right', NV, { repeat: true }),
  bind('j', 'down', NV, { repeat: true }),
  bind('k', 'up', NV, { repeat: true }),
  bind('w', 'wordNext', NV, { repeat: true }),
  bind('b', 'wordPrev', NV, { repeat: true }),
  bind('e', 'wordEnd', NV, { repeat: true }),
  bind('0', 'lineStart', NV),
  bind('^', 'lineFirstNonBlank', NV),
  bind('$', 'lineEnd', NV),
  bind('{', 'paragraphPrev', NV, { repeat: true }),
  bind('}', 'paragraphNext', NV, { repeat: true }),
  bind('gg', 'firstLine', NV),
  bind('G', 'lastLine', NV),
  bind('<C-d>', 'halfPageDown', NV, { repeat: true, macOnly: true }),
  bind('<C-u>', 'halfPageUp', NV, { repeat: true, macOnly: true }),
  bind('<C-f>', 'pageDown', NV, { repeat: true, macOnly: true }),
  bind('<C-b>', 'pageUp', NV, { repeat: true, macOnly: true }),
  bind('<C-e>', 'scrollLineDown', N, { repeat: true, macOnly: true }),
  bind('<C-y>', 'scrollLineUp', N, { repeat: true, macOnly: true }),
  bind('H', 'viewportTop', NV),
  bind('M', 'viewportMiddle', V),
  bind('L', 'viewportBottom', NV),
  bind('zz', 'scrollCenter', NV),
  bind('zt', 'scrollTop', NV),
  bind('zb', 'scrollBottom', NV),
  bind('zR', 'showUnchanged', N),
  bind('zM', 'hideUnchanged', N),
  bind('zc', 'collapseUnchanged', N),
  bind('za', 'toggleFile', N),
  bind('gf', 'switchView', N),
  bind('/', 'find', N),
  bind('n', 'findNext', N, { repeat: true }),
  bind('N', 'findPrev', N, { repeat: true }),
  bind('*', 'wordUnderCursorNext', N),
  bind('#', 'wordUnderCursorPrev', N),
  bind(':', 'exLine', N),
  bind(']c', 'nextHunk', NV, { repeat: true }),
  bind('[c', 'prevHunk', NV, { repeat: true }),
  bind(']f', 'nextFile', N, { repeat: true }),
  bind('[f', 'prevFile', N, { repeat: true }),
  bind(']u', 'nextUnviewed', N),
  bind('[u', 'prevUnviewed', N),
  bind('m', 'markViewed', N),
  bind('M', 'markUnviewed', N),
  bind(']t', 'nextThread', N, { repeat: true }),
  bind('[t', 'prevThread', N, { repeat: true }),
  bind('gcc', 'comment', N),
  bind('gc', 'comment', V),
  bind('gd', 'definition', N),
  bind('gy', 'typeDefinition', N),
  bind('gi', 'implementation', N),
  bind('gr', 'references', N),
  bind('K', 'hover', N),
  bind('<C-o>', 'back', N),
  bind('<C-i>', 'forward', N, { macOnly: true }),
  bind('<C-w>h', 'paneLeft', ALL),
  bind('<C-w><C-h>', 'paneLeft', ALL),
  bind('<C-w>l', 'paneRight', ALL),
  bind('<C-w><C-l>', 'paneRight', ALL),
  bind('<C-w>w', 'paneNext', ALL),
  bind('<C-w><C-w>', 'paneNext', ALL),
  bind('v', 'visual', NV),
  bind('V', 'visualLine', NV),
  bind('y', 'yank', V),
  bind('u', 'undo', N, { repeat: true }),
  bind('<C-r>', 'redo', N, { repeat: true }),
  bind('i', 'insert', N),
  bind('a', 'append', N),
  bind('I', 'insertLineStart', N),
  bind('A', 'appendLineEnd', N),
  bind('o', 'openBelow', N),
  bind('O', 'openAbove', N),
];

/** Vim commands that are actions of the action table: their availability, reason and keys' listing come from there. */
export const VIM_ACTION: Partial<Record<VimCommand, ActionId>> = {
  definition: 'definition',
  typeDefinition: 'type-definition',
  implementation: 'implementations',
  references: 'references',
  hover: 'hover',
  comment: 'add-comment',
  find: 'find',
  exLine: 'go-to-line',
  back: 'back',
  forward: 'forward',
  showUnchanged: 'expand-unchanged',
  hideUnchanged: 'collapse-unchanged',
  collapseUnchanged: 'collapse-unchanged-here',
  toggleFile: 'collapse-file',
  switchView: 'flow-mode',
  nextHunk: 'next-change',
  prevHunk: 'prev-change',
  nextFile: 'next-file',
  prevFile: 'prev-file',
  nextUnviewed: 'next-unviewed',
  prevUnviewed: 'prev-unviewed',
  markViewed: 'mark-viewed',
  markUnviewed: 'mark-unviewed',
  nextThread: 'next-comment',
  prevThread: 'prev-comment',
};

const HINT_KEYS = new Set('xXrRdDcCsSJpP');
const MAX_COUNT = 9999;
const CTRL_W = '<C-w>';

export function normalizeKey(e: KeyEventLike, mac: boolean): KeyInput | null {
  if (e.isComposing || e.keyCode === 229 || e.metaKey) return null;
  if (e.key === 'Escape') return { key: 'Escape', ctrl: false };
  const printable = e.key.length === 1;
  const letter = /^[a-zA-Z]$/.test(e.key);
  if (e.ctrlKey && e.altKey) {
    if (mac) return null;
    return printable && !letter ? { key: e.key, ctrl: false } : null;
  }
  if (e.ctrlKey) {
    if (e.shiftKey || !letter) return null;
    return { key: e.key.toLowerCase(), ctrl: true };
  }
  // Off macOS Alt+letter is a shortcut (Monaco's find toggles Alt+C/W/R/P), not a typed letter.
  if (e.altKey && !mac && letter) return null;
  return printable ? { key: e.key, ctrl: false } : null;
}

export function undoChord(e: KeyEventLike, mac: boolean): 'undo' | 'redo' | null {
  const key = e.key.toLowerCase();
  if (mac ? e.metaKey : e.ctrlKey) {
    if (key === 'z') return e.shiftKey ? 'redo' : 'undo';
  }
  if (!mac && e.ctrlKey && key === 'y') return 'redo';
  return null;
}

export class KeySequence {
  private count: number | null = null;
  private prefix = '';
  private readonly mac: boolean;

  constructor(opts: { mac: boolean }) {
    this.mac = opts.mac;
  }

  get pending(): string {
    return `${this.count ?? ''}${this.prefix.replaceAll(CTRL_W, '^W')}`;
  }

  reset(): void {
    this.count = null;
    this.prefix = '';
  }

  /** `fallback`: also match that context's bindings where `context` has none (marked `viaFallback`). */
  feed(input: KeyInput, context: VimContext, fallback: VimContext | null = null): FeedResult {
    if (!input.ctrl && input.key === 'Escape') {
      const wasPending = this.pending !== '';
      this.reset();
      return wasPending ? { kind: 'cancelled' } : { kind: 'pass' };
    }
    const token = input.ctrl ? `<C-${input.key}>` : input.key;
    if (token === '?') {
      this.reset();
      return { kind: 'pass' };
    }

    if (this.prefix === '' && context !== 'tree' && !input.ctrl && /^[0-9]$/.test(token) && (token !== '0' || this.count !== null)) {
      this.count = Math.min(MAX_COUNT, (this.count ?? 0) * 10 + Number(token));
      return { kind: 'pending', display: this.pending };
    }

    const candidate = this.prefix + token;
    const platformBindings = KEYMAP.filter((b) => this.mac || !b.macOnly);
    const bindings = platformBindings.filter((b) => b.contexts.includes(context));
    const fallbackBindings = fallback ? platformBindings.filter((b) => b.contexts.includes(fallback)) : [];
    const exact = bindings.find((b) => b.keys === candidate);
    const fallbackExact = exact ? undefined : fallbackBindings.find((b) => b.keys === candidate);
    if (exact || fallbackExact) {
      const binding = (exact ?? fallbackExact)!;
      const count = this.count;
      this.reset();
      return { kind: 'command', command: binding.command, count, repeat: binding.repeat ?? false, ...(exact ? {} : { viaFallback: true as const }) };
    }
    if ([...bindings, ...fallbackBindings].some((b) => b.keys.startsWith(candidate))) {
      this.prefix = candidate;
      return { kind: 'pending', display: this.pending };
    }

    const hadPending = this.pending !== '';
    this.reset();
    if (hadPending) return { kind: 'swallow' };
    if (context === 'tree') return { kind: 'pass' };
    // A vim Ctrl chord unbound in this mode must not reach the browser either (Ctrl+O opens a file, Ctrl+R reloads).
    if (input.ctrl) return platformBindings.some((b) => b.keys.startsWith(token)) ? { kind: 'swallow' } : { kind: 'pass' };
    if (input.key.length !== 1) return { kind: 'pass' };
    return HINT_KEYS.has(token) ? { kind: 'hint', key: token } : { kind: 'swallow' };
  }
}
