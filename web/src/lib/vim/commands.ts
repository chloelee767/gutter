// Editor-level vim commands: motions, scrolling, visual mode, undo/redo, entering INSERT, search and LSP jumps.
import { showLocations } from '../locations.svelte';
import { getEntry } from '../models';
import { jump } from '../navigation';
import { monaco } from '../monaco';
import { pushToast, pushToastThrottled } from '../toasts.svelte';
import type { VimCommand } from './keymap';
import { setVimMode, vim } from './mode.svelte';
import { clampNormal, cursorAfterInsert, motionTarget, screenLine, verticalLanding, visualFromSelection, visualSelection, type Motion, type Pos, type TextLines } from './motions';
import { searchSteps, startSearch } from './search';
import { moveCursorToShownLine, revealColumn, textLines } from './view';

type ICodeEditor = monaco.editor.ICodeEditor;
type ITextModel = monaco.editor.ITextModel;

export interface VimTarget {
  editor: ICodeEditor | null;
}

interface VisualState {
  editor: ICodeEditor;
  anchor: Pos;
  head: Pos;
}

const SOURCE = 'vim';
const READ_ONLY = 'Read-only file';
export const HINT_THROTTLE_MS = 5000;

const MOTIONS = new Set<VimCommand>([
  'left', 'right', 'down', 'up', 'wordNext', 'wordPrev', 'wordEnd',
  'lineStart', 'lineFirstNonBlank', 'lineEnd', 'paragraphPrev', 'paragraphNext', 'firstLine', 'lastLine',
] satisfies Motion[]);

// Commands that keep vim's wanted column (curswant); every other command resets it.
const KEEPS_WANTED_COLUMN = new Set<VimCommand>([
  'down', 'up', 'halfPageDown', 'halfPageUp', 'pageDown', 'pageUp', 'scrollLineDown', 'scrollLineUp',
  'scrollCenter', 'scrollTop', 'scrollBottom', 'hover',
]);

let visual: VisualState | null = null;
let visualByMouse = false;
let wanted: { model: ITextModel; column: number } | null = null;

const toPos = (p: monaco.IPosition): Pos => ({ line: p.lineNumber, column: p.column });
const toMonaco = (p: Pos): monaco.IPosition => ({ lineNumber: p.line, column: p.column });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function isEditable(editor: ICodeEditor): boolean {
  const model = editor.getModel();
  return !!model && (getEntry(model.uri)?.editable ?? false);
}

export function hideHover(editor: ICodeEditor): void {
  editor.trigger(SOURCE, 'editor.action.hideHover', null);
}

/** Keeps the NORMAL block cursor on a character (Monaco allows the column after the last one). */
export function clampCursor(editor: ICodeEditor): void {
  placeCursor(editor, clampNormal);
}

export function leaveInsertCursor(editor: ICodeEditor): void {
  placeCursor(editor, cursorAfterInsert);
}

function placeCursor(editor: ICodeEditor, place: (text: TextLines, pos: Pos) => Pos): void {
  const model = editor.getModel();
  const pos = editor.getPosition();
  if (!model || !pos) return;
  const target = place(textLines(model), toPos(pos));
  if (target.line !== pos.lineNumber || target.column !== pos.column) editor.setPosition(toMonaco(target), SOURCE);
}

/** A cursor move outside vim (mouse, keyboard, API) makes the remembered column stale. */
export function forgetWantedColumn(): void {
  wanted = null;
}

function takeWantedColumn(model: ITextModel, column: number): number {
  const result = wanted?.model === model ? wanted.column : column;
  wanted = { model, column: result };
  return result;
}

const isVisualMode = () => vim.mode === 'visual' || vim.mode === 'visual-line';
const visualKind = () => (vim.mode === 'visual-line' ? 'line' : 'char');

export function visualEditor(): ICodeEditor | null {
  return visual?.editor ?? null;
}

export function clearVisual(): void {
  visual = null;
  visualByMouse = false;
}

/** VISUAL was entered by a mouse selection (drag, double-click), not by `v` / `V` or Shift+arrows. */
export function visualEnteredByMouse(): boolean {
  return visualByMouse;
}

function currentVisual(editor: ICodeEditor, text: TextLines): VisualState {
  if (visual?.editor === editor) return visual;
  const selection = editor.getSelection();
  const pos = toPos(editor.getPosition() ?? { lineNumber: 1, column: 1 });
  visual = { editor, ...(selection ? visualFromSelection(text, selection) : { anchor: pos, head: pos }) };
  return visual;
}

/** A selection made outside vim (mouse drag, Shift+arrows, Cmd+A): adopt it as the visual range. */
export function syncVisual(editor: ICodeEditor, selection: monaco.Selection): void {
  const model = editor.getModel();
  if (!model) return;
  visual = { editor, ...visualFromSelection(textLines(model), selection) };
}

export function enterVisualFromSelection(editor: ICodeEditor, selection: monaco.Selection, byMouse: boolean): void {
  syncVisual(editor, selection);
  setVimMode('visual');
  visualByMouse = byMouse;
}

/** The selection was emptied outside vim; Esc's cancelSelection leaves the cursor past the head, so put it back. */
export function leaveVisualOnEmptySelection(editor: ICodeEditor, cancelled: boolean): void {
  if (cancelled && visual?.editor === editor) editor.setPosition(toMonaco(visual.head), SOURCE);
  setVimMode('normal');
}

export function collapseVisual(editor: ICodeEditor): void {
  const model = editor.getModel();
  if (model) editor.setPosition(toMonaco(currentVisual(editor, textLines(model)).head), SOURCE);
  setVimMode('normal');
}

function showVisual(editor: ICodeEditor, text: TextLines, state: VisualState): void {
  visual = state;
  editor.setSelection(visualSelection(text, state.anchor, state.head, visualKind()), SOURCE);
  editor.revealPosition(toMonaco(state.head));
}

function visibleLineCount(editor: ICodeEditor): number {
  const count = editor.getVisibleRanges().reduce((sum, r) => sum + r.endLineNumber - r.startLineNumber + 1, 0);
  return Math.max(1, count);
}

/** Model lines fully inside the viewport, in screen order (hidden unchanged regions are not in the visible ranges). */
function fullyVisibleLines(editor: ICodeEditor): number[] {
  const top = editor.getScrollTop();
  const bottom = top + editor.getLayoutInfo().height;
  const height = lineHeight(editor);
  const lines: number[] = [];
  for (const range of editor.getVisibleRanges()) {
    for (let line = range.startLineNumber; line <= range.endLineNumber; line++) {
      const lineTop = editor.getTopForLineNumber(line);
      if (lineTop >= top && lineTop + height <= bottom) lines.push(line);
    }
  }
  return lines;
}

function viewportLine(editor: ICodeEditor, command: 'viewportTop' | 'viewportMiddle' | 'viewportBottom', n: number): number {
  const where = command === 'viewportTop' ? 'top' : command === 'viewportBottom' ? 'bottom' : 'middle';
  return screenLine(fullyVisibleLines(editor), where, n) ?? editor.getPosition()!.lineNumber;
}

function lineHeight(editor: ICodeEditor): number {
  return editor.getOption(monaco.editor.EditorOption.lineHeight);
}

/** By view line, so hidden unchanged regions (Monaco hidden areas) are skipped like folds. */
function moveByViewLines(editor: ICodeEditor, model: ITextModel, to: 'down' | 'up', lines: number): void {
  const before = editor.getPosition()!;
  const column = takeWantedColumn(model, before.column);
  editor.trigger(SOURCE, 'cursorMove', { to, by: 'wrappedLine', value: lines });
  const after = editor.getPosition()!;
  const viewLineChanged = editor.getTopForPosition(after.lineNumber, after.column) !== editor.getTopForPosition(before.lineNumber, before.column);
  const landing = verticalLanding(textLines(model), toPos(before), toPos(after), viewLineChanged, column);
  if (landing.line === after.lineNumber && landing.column === after.column) return;
  // cursorMove revealed Monaco's landing, not this one (setPosition never reveals).
  editor.setPosition(toMonaco(landing), SOURCE);
  editor.revealPosition(toMonaco(landing));
}

function moveNormal(editor: ICodeEditor, model: ITextModel, motion: Motion, count: number | null): void {
  if (motion === 'down' || motion === 'up') {
    moveByViewLines(editor, model, motion, count ?? 1);
    return;
  }
  const target = toMonaco(motionTarget(textLines(model), toPos(editor.getPosition()!), motion, count));
  editor.setPosition(target, SOURCE);
  if (motion === 'firstLine' || motion === 'lastLine') {
    editor.revealPositionInCenterIfOutsideViewport(target);
    // `G` into a hidden tail, `5G` inside a hidden region: Monaco would draw the cursor on a shown neighbour.
    moveCursorToShownLine(editor);
  } else {
    editor.revealPosition(target);
  }
}

function moveVisual(editor: ICodeEditor, model: ITextModel, motion: Motion, count: number | null): void {
  const text = textLines(model);
  const state = currentVisual(editor, text);
  const vertical = motion === 'down' || motion === 'up';
  const from = vertical ? { line: state.head.line, column: takeWantedColumn(model, state.head.column) } : state.head;
  showVisual(editor, text, { ...state, head: motionTarget(text, from, motion, count) });
}

export function moveVisualToLine(editor: ICodeEditor, model: ITextModel, line: number): void {
  const text = textLines(model);
  const state = currentVisual(editor, text);
  showVisual(editor, text, { ...state, head: motionTarget(text, { line, column: 1 }, 'lineFirstNonBlank', null) });
}

/** Ctrl-d/u/f/b: move the cursor and scroll by the same amount, so it stays on the same screen row. */
function moveKeepingScreenRow(editor: ICodeEditor, model: ITextModel, to: 'down' | 'up', lines: number): void {
  const before = editor.getPosition()!;
  const maxOffset = Math.max(0, editor.getLayoutInfo().height - lineHeight(editor));
  const offset = Math.min(maxOffset, Math.max(0, editor.getTopForPosition(before.lineNumber, before.column) - editor.getScrollTop()));
  moveByViewLines(editor, model, to, lines);
  const after = editor.getPosition()!;
  editor.setScrollTop(editor.getTopForPosition(after.lineNumber, after.column) - offset);
  // The vertical scroll cancelled the pending horizontal reveal of the landing.
  revealColumn(editor, after);
}

function page(editor: ICodeEditor, model: ITextModel, command: 'halfPageDown' | 'halfPageUp' | 'pageDown' | 'pageUp', n: number): void {
  const visible = visibleLineCount(editor);
  const lines = (command === 'halfPageDown' || command === 'halfPageUp' ? Math.max(1, Math.floor(visible / 2)) : visible) * n;
  const to = command === 'halfPageDown' || command === 'pageDown' ? 'down' : 'up';
  if (isVisualMode()) moveVisual(editor, model, to, lines);
  else moveKeepingScreenRow(editor, model, to, lines);
}

function cursorLine(editor: ICodeEditor, model: ITextModel): number {
  return isVisualMode() ? currentVisual(editor, textLines(model)).head.line : editor.getPosition()!.lineNumber;
}

async function undoRedo(editor: ICodeEditor, model: ITextModel, which: 'undo' | 'redo', n: number): Promise<void> {
  if (!isEditable(editor)) {
    pushToastThrottled(READ_ONLY, 'info', HINT_THROTTLE_MS);
    return;
  }
  const possible = () => (which === 'undo' ? model.canUndo() : model.canRedo());
  let done = 0;
  while (done < n && possible()) {
    await (which === 'undo' ? model.undo() : model.redo());
    done++;
  }
  const selection = editor.getSelection();
  if (selection && !selection.isEmpty()) editor.setPosition(selection.getStartPosition(), SOURCE);
  clampCursor(editor);
  if (done === 0) pushToast(which === 'undo' ? 'Already at oldest change' : 'Already at newest change');
  else pushToast(`${which === 'undo' ? 'Undid' : 'Redid'} ${plural(done, 'change')}`);
}

/** Mod+Z / Mod+Shift+Z in NORMAL/VISUAL: Monaco's own undo commands refuse readOnly editors. */
export function undoQuietly(editor: ICodeEditor, which: 'undo' | 'redo'): void {
  const model = editor.getModel();
  if (!model) return;
  void Promise.resolve(which === 'undo' ? model.undo() : model.redo()).catch((err) => console.error(err));
}

type InsertCommand = 'insert' | 'append' | 'insertLineStart' | 'appendLineEnd' | 'openBelow' | 'openAbove';

function enterInsert(editor: ICodeEditor, model: ITextModel, command: InsertCommand): void {
  if (!isEditable(editor)) {
    pushToastThrottled(READ_ONLY, 'info', HINT_THROTTLE_MS);
    return;
  }
  const pos = editor.getPosition()!;
  const line = pos.lineNumber;
  const maxColumn = model.getLineMaxColumn(line);
  const column =
    command === 'append' ? Math.min(pos.column + 1, maxColumn)
    : command === 'appendLineEnd' ? maxColumn
    : command === 'insertLineStart' ? model.getLineFirstNonWhitespaceColumn(line) || maxColumn
    : pos.column;
  editor.setPosition({ lineNumber: line, column }, SOURCE);
  // Before editing: NORMAL is readOnly.
  setVimMode('insert');
  if (command === 'openBelow') openLineBelow(editor, model, line);
  if (command === 'openAbove') openLineAbove(editor, model, line);
}

/**
 * `o` / `O` type a newline like the Enter key (source 'keyboard': Monaco's auto-indent), so the text typed next
 * continues the same undo stop and one `u` takes back both. insertLineAfter/Before would leave two stops.
 */
function typeNewline(editor: ICodeEditor, at: monaco.IPosition): void {
  editor.setPosition(at, SOURCE);
  editor.trigger('keyboard', 'type', { text: '\n' });
}

function openLineBelow(editor: ICodeEditor, model: ITextModel, line: number): void {
  typeNewline(editor, { lineNumber: line, column: model.getLineMaxColumn(line) });
}

/** Enter at the end of the line above: the indentation is Monaco's auto-indent, as for `o` and Enter. */
function openLineAbove(editor: ICodeEditor, model: ITextModel, line: number): void {
  if (line > 1) {
    typeNewline(editor, { lineNumber: line - 1, column: model.getLineMaxColumn(line - 1) });
    return;
  }
  typeNewline(editor, { lineNumber: 1, column: 1 });
  editor.setPosition({ lineNumber: 1, column: 1 }, SOURCE);
}

function toggleVisual(editor: ICodeEditor, model: ITextModel, mode: 'visual' | 'visual-line'): void {
  if (vim.mode === mode) {
    collapseVisual(editor);
    return;
  }
  const text = textLines(model);
  const pos = clampNormal(text, toPos(editor.getPosition()!));
  const state = isVisualMode() ? currentVisual(editor, text) : { editor, anchor: pos, head: pos };
  visual = state;
  visualByMouse = false; // `v` / `V` make it a deliberate VISUAL
  setVimMode(mode);
  showVisual(editor, text, state);
}

/** V-LINE copies whole lines, also when a mouse or Shift+arrow selection left the Monaco selection char-wise. */
function linewiseContent(model: ITextModel, state: VisualState): string {
  const first = Math.min(state.anchor.line, state.head.line);
  const last = Math.max(state.anchor.line, state.head.line);
  return model.getValueInRange({ startLineNumber: first, startColumn: 1, endLineNumber: last, endColumn: model.getLineMaxColumn(last) }) + model.getEOL();
}

async function yank(editor: ICodeEditor, model: ITextModel): Promise<void> {
  const selection = editor.getSelection();
  if (!selection) return;
  const text = textLines(model);
  const state = currentVisual(editor, text);
  const linewise = visualKind() === 'line';
  const content = linewise ? linewiseContent(model, state) : model.getValueInRange(selection);
  const endsAtLineStart = selection.endColumn === 1 && selection.endLineNumber > selection.startLineNumber;
  const lines = linewise
    ? Math.abs(state.anchor.line - state.head.line) + 1
    : selection.endLineNumber - selection.startLineNumber + (endsAtLineStart ? 0 : 1);
  const headFirst = state.head.line < state.anchor.line || (state.head.line === state.anchor.line && state.head.column < state.anchor.column);
  editor.setPosition(toMonaco(clampNormal(text, headFirst ? state.head : state.anchor)), SOURCE);
  setVimMode('normal');
  try {
    await navigator.clipboard.writeText(content);
    pushToast(`Copied ${plural(lines, 'line')}`);
  } catch {
    pushToast('Clipboard not available', 'error');
  }
}

export async function runEditorCommand(editor: ICodeEditor, command: VimCommand, count: number | null): Promise<void> {
  const model = editor.getModel();
  if (!model || !editor.getPosition()) return;
  await execute(editor, model, command, count);
  if (!KEEPS_WANTED_COLUMN.has(command)) wanted = command === 'lineEnd' ? { model, column: Infinity } : null;
}

async function execute(editor: ICodeEditor, model: ITextModel, command: VimCommand, count: number | null): Promise<void> {
  const n = count ?? 1;
  if (MOTIONS.has(command)) {
    const motion = command as Motion;
    if (isVisualMode()) moveVisual(editor, model, motion, count);
    else if (motion === 'firstLine' || motion === 'lastLine') await jump(() => moveNormal(editor, model, motion, count));
    else moveNormal(editor, model, motion, count);
    return;
  }
  switch (command) {
    case 'find':
      startSearch(editor);
      return;
    case 'findNext':
    case 'findPrev':
    case 'wordUnderCursorNext':
    case 'wordUnderCursorPrev':
      await jump(() => searchSteps(editor, command, n));
      return;
    case 'halfPageDown':
    case 'halfPageUp':
    case 'pageDown':
    case 'pageUp':
      page(editor, model, command, n);
      return;
    case 'scrollLineDown':
    case 'scrollLineUp':
      // wrappedLine scrolls by pixels, so it never sticks at a hidden unchanged region the way `line` can.
      editor.trigger(SOURCE, 'editorScroll', { to: command === 'scrollLineDown' ? 'down' : 'up', by: 'wrappedLine', value: n, revealCursor: true });
      clampCursor(editor);
      return;
    case 'viewportTop':
    case 'viewportMiddle':
    case 'viewportBottom': {
      const line = viewportLine(editor, command, n);
      if (isVisualMode()) {
        moveVisualToLine(editor, model, line);
        return;
      }
      // No reveal: Monaco's cursor reveal pads by the sticky-scroll lines, so repeated L would walk down the file.
      editor.setPosition(toMonaco(motionTarget(textLines(model), { line, column: 1 }, 'lineFirstNonBlank', null)), SOURCE);
      return;
    }
    case 'scrollCenter':
      editor.revealLineInCenter(cursorLine(editor, model));
      return;
    case 'scrollTop':
      editor.setScrollTop(editor.getTopForLineNumber(cursorLine(editor, model)));
      return;
    case 'scrollBottom':
      editor.setScrollTop(editor.getTopForLineNumber(cursorLine(editor, model)) + lineHeight(editor) - editor.getLayoutInfo().height);
      return;
    case 'definition':
      editor.trigger(SOURCE, 'editor.action.revealDefinition', null);
      return;
    case 'typeDefinition':
      editor.trigger(SOURCE, 'editor.action.goToTypeDefinition', null);
      return;
    case 'implementation':
      void showLocations('implementations', editor);
      return;
    case 'references':
      void showLocations('references', editor);
      return;
    case 'hover':
      editor.trigger(SOURCE, 'editor.action.showHover', null);
      return;
    case 'undo':
    case 'redo':
      await undoRedo(editor, model, command, n);
      return;
    case 'insert':
    case 'append':
    case 'insertLineStart':
    case 'appendLineEnd':
    case 'openBelow':
    case 'openAbove':
      enterInsert(editor, model, command);
      return;
    case 'visual':
      toggleVisual(editor, model, 'visual');
      return;
    case 'visualLine':
      toggleVisual(editor, model, 'visual-line');
      return;
    case 'yank':
      await yank(editor, model);
      return;
  }
}
