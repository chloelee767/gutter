// Vim search on top of Monaco's find widget: the `/` session (Enter accepts, focus returning without it cancels)
// and n N * #. Monaco selects each match; vim keeps a collapsed cursor on the match start.
import { beginJump, commitJump } from '../navigation';
import { monaco } from '../monaco';
import { pushToast } from '../toasts.svelte';
import { keywordAt } from './motions';

type ICodeEditor = monaco.editor.ICodeEditor;

/** The parts of Monaco's FindReplaceState vim reads (not in the public types). */
interface FindState {
  readonly searchString: string;
  readonly matchesCount: number;
  readonly isRevealed: boolean;
}

interface FindController extends monaco.editor.IEditorContribution {
  getState(): FindState;
}

interface SearchSession {
  editor: ICodeEditor;
  model: monaco.editor.ITextModel;
  origin: monaco.IPosition;
}

export type SearchCommand = 'findNext' | 'findPrev' | 'wordUnderCursorNext' | 'wordUnderCursorPrev';

const SOURCE = 'vim';
const NOT_FOUND = 'Pattern not found';
const NEXT_MATCH = 'editor.action.nextMatchFindAction';
const PREV_MATCH = 'editor.action.previousMatchFindAction';
const NEXT_SELECTION_MATCH = 'editor.action.nextSelectionMatchFindAction';
const PREV_SELECTION_MATCH = 'editor.action.previousSelectionMatchFindAction';

let session: SearchSession | null = null;

function findState(editor: ICodeEditor): FindState | null {
  const controller = editor.getContribution<FindController>('editor.contrib.findController');
  return typeof controller?.getState === 'function' ? controller.getState() : null;
}

export function isFindWidgetOpen(editor: ICodeEditor | null): boolean {
  return !!editor && !!findState(editor)?.isRevealed;
}

function hasMatches(editor: ICodeEditor): boolean {
  const state = findState(editor);
  return !!state && state.searchString !== '' && state.matchesCount > 0;
}

async function runAction(editor: ICodeEditor, id: string): Promise<void> {
  await editor.getAction(id)?.run();
}

/** Monaco's next match may start at the cursor itself; vim's starts after it. */
function nudgeRight(editor: ICodeEditor, pos: monaco.IPosition): void {
  const maxColumn = editor.getModel()!.getLineMaxColumn(pos.lineNumber);
  editor.setPosition({ lineNumber: pos.lineNumber, column: Math.min(pos.column + 1, maxColumn) }, SOURCE);
}

function collapseToMatchStart(editor: ICodeEditor): void {
  const selection = editor.getSelection();
  if (selection) editor.setPosition(selection.getStartPosition(), SOURCE);
}

function moveTo(editor: ICodeEditor, pos: monaco.IPosition): void {
  editor.setPosition(pos, SOURCE);
  editor.revealPositionInCenterIfOutsideViewport(pos);
}

function inFindWidgetOf(editor: ICodeEditor, el: Element): boolean {
  const widget = el.closest('.find-widget');
  return !!widget && widget.closest('.monaco-editor') === editor.getDomNode();
}

/** `/`: open Monaco find; typing moves the selection to the first match from the (nudged) cursor. */
export function startSearch(editor: ICodeEditor): void {
  const model = editor.getModel();
  const origin = editor.getPosition();
  if (!model || !origin) return;
  beginJump();
  session = { editor, model, origin };
  // The find model starts searching at the cursor when it is created, so the nudge makes typing vim-like.
  nudgeRight(editor, origin);
  editor.trigger(SOURCE, 'actions.find', null);
}

/** Plain Enter in the find input of the active `/` session: accept the match. */
export function acceptSearchOnEnter(e: KeyboardEvent): boolean {
  const s = session;
  if (!s || e.key !== 'Enter' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.keyCode === 229) return false;
  const el = e.target instanceof Element ? e.target : null;
  if (!el?.matches('input, textarea') || !el.closest('.find-part') || !inFindWidgetOf(s.editor, el)) return false;
  session = null;
  accept(s).catch((err) => console.error(err));
  return true;
}

async function accept(s: SearchSession): Promise<void> {
  const { editor } = s;
  const sameModel = editor.getModel() === s.model;
  const found = sameModel && hasMatches(editor);
  // A seeded search string accepted without typing has not moved the selection yet.
  if (found && editor.getSelection()?.isEmpty()) await runAction(editor, NEXT_MATCH);
  editor.trigger(SOURCE, 'closeFindWidget', null);
  editor.focus();
  if (!sameModel) return;
  if (found) {
    collapseToMatchStart(editor);
    commitJump();
  } else {
    moveTo(editor, s.origin);
    pushToast(NOT_FOUND);
  }
}

/**
 * Every focusin: a `/` session lives while focus stays in its find widget. Focus coming back to the editor with
 * the widget closed (Esc, the close button) cancels the search and restores the cursor; anything else just ends
 * it, so a later Mod+F session is never intercepted.
 */
export function searchFocusMoved(target: Element, editorTextInput: ICodeEditor | null): void {
  const s = session;
  if (!s || inFindWidgetOf(s.editor, target)) return;
  session = null;
  const cancelled = editorTextInput === s.editor && s.editor.getModel() === s.model && !findState(s.editor)?.isRevealed;
  if (cancelled) moveTo(s.editor, s.origin);
}

/** One n / N step from the match start under the cursor; false (cursor unchanged) when nothing matches. */
async function step(editor: ICodeEditor, forward: boolean): Promise<boolean> {
  const from = editor.getSelection()!.getStartPosition();
  if (forward) nudgeRight(editor, from);
  else editor.setPosition(from, SOURCE);
  await runAction(editor, forward ? NEXT_MATCH : PREV_MATCH);
  if (!hasMatches(editor)) {
    editor.setPosition(from, SOURCE);
    return false;
  }
  collapseToMatchStart(editor);
  return true;
}

/**
 * `*` / `#`: Monaco searches from the selection end (next) or start (previous), so selecting the whole keyword
 * lands on another occurrence wherever the cursor is in it. false when the line has no keyword from the cursor.
 */
async function wordStep(editor: ICodeEditor, forward: boolean): Promise<boolean> {
  const pos = editor.getSelection()!.getStartPosition();
  const word = keywordAt(editor.getModel()!.getLineContent(pos.lineNumber), pos.column);
  if (!word) return false;
  editor.setSelection(new monaco.Selection(pos.lineNumber, word.start, pos.lineNumber, word.end), SOURCE);
  await runAction(editor, forward ? NEXT_SELECTION_MATCH : PREV_SELECTION_MATCH);
  collapseToMatchStart(editor);
  return true;
}

/** n N * # with a count; the find bar re-shows without focus, so keys keep going to the editor. */
export async function searchSteps(editor: ICodeEditor, command: SearchCommand, count: number): Promise<void> {
  const byWord = command === 'wordUnderCursorNext' || command === 'wordUnderCursorPrev';
  const forward = command === 'findNext' || command === 'wordUnderCursorNext';
  if (byWord && !(await wordStep(editor, forward))) return;
  // After the first `*` / `#` the keyword is the search string: further counts step like n / N.
  for (let i = byWord ? 1 : 0; i < count; i++) {
    if (!(await step(editor, forward))) {
      pushToast(NOT_FOUND);
      return;
    }
  }
}
