// Vim key routing: resolves the context a key belongs to, feeds the key sequence, runs or routes the command,
// and installs the listeners vim needs outside handle(): Esc after Monaco, focus rules, selection -> VISUAL.
import { back, forward, markUnviewed, openPalette, setHideUnchanged, toggleFlowMode } from '../actions';
import type { ActionId } from '../actiontable';
import { actionAvailability } from '../commands';
import { editors } from '../editors.svelte';
import { hasDiff, NO_DIFF_NOTICE } from '../features';
import { activateCard, activeSurface, adjacentCard, cardFor, inStream, scrollStreamBy, settleStreamCursor, streamFile, streamScroller } from '../flow.svelte';
import { monaco } from '../monaco';
import { settings } from '../settings.svelte';
import { app } from '../state.svelte';
import { IS_MAC, KEY_SEQUENCE_TIMEOUT_MS } from '../keys';
import { jump } from '../navigation';
import { isRenderedScroll } from '../rendered';
import { pushToast, pushToastThrottled } from '../toasts.svelte';
import { workspace, type MainView } from '../workspace.svelte';
import {
  clampCursor,
  clearVisual,
  collapseVisual,
  enterVisualFromSelection,
  forgetWantedColumn,
  HINT_THROTTLE_MS,
  hideHover,
  isEditable,
  leaveInsertCursor,
  leaveVisualOnEmptySelection,
  runEditorCommand,
  syncVisual,
  undoQuietly,
  visualEditor,
  visualEnteredByMouse,
  type VimTarget,
} from './commands';
import { nextFocus, pointerSpot as spotOf, type FocusChange, type FocusHolder as Holder, type PointerSpot } from './focus';
import { KEYMAP, KeySequence, normalizeKey, undoChord, type FeedResult, type VimCommand, type VimContext } from './keymap';
import { isVimEditor, noteUserInput, onVimEditorRegistered, onVimModeChange, setVimMode, vim } from './mode.svelte';
import { commentHere, focusPane, jumpHunk, jumpThread, markViewedAndAdvance, stepFile } from './review';
import { acceptSearchOnEnter, searchFocusMoved } from './search';
import { ownKeysRoute, TREE_PANE_SELECTOR } from './windows';

type ICodeEditor = monaco.editor.ICodeEditor;

/** Where focus was: needed when the browser reports `relatedTarget === null` for a focus change. */
type FocusHolder = Holder<ICodeEditor>;

interface ContentHoverContribution extends monaco.editor.IEditorContribution {
  readonly isHoverVisible?: boolean;
}

interface KeyTarget extends VimTarget {
  context: VimContext;
  focused: boolean; // the editor has keyboard focus (vs. resolved from body focus)
}

const FILE_VIEWS: ReadonlySet<MainView['kind']> = new Set(['diff', 'single', 'rendered', 'placeholder', 'error']);
const EDITOR_VIEWS: ReadonlySet<MainView['kind']> = new Set(['diff', 'single']);
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Fn']);
const TEXT_INPUT = '.native-edit-context, .ime-text-area, textarea.inputarea';
/** Parts of an editor with selectable text of their own (not chrome): comment zones, find, peek, hover. */
const EDITOR_CONTENT = '.view-zones, .overlayWidgets, .contentWidgets, .overflowingContentWidgets';

const sequence = new KeySequence({ mac: IS_MAC });
let sequenceOwner: { context: VimContext; editor: ICodeEditor | null; model: monaco.editor.ITextModel | null; view: MainView } | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | undefined;
let onboarded = false;
let previousFocus: FocusHolder = 'elsewhere';
let focusSerial = 0;
let focusOutTimer: ReturnType<typeof setTimeout> | undefined;
let lastPointerDown: Element | null = null;
const escapesClosingHover = new WeakSet<KeyboardEvent>();

export function cancelPendingKeys(): void {
  sequence.reset();
  sequenceOwner = null;
  clearTimeout(pendingTimer);
  vim.pending = '';
}

function ownerOf(target: KeyTarget) {
  return { context: target.context, editor: target.editor, model: target.editor?.getModel() ?? null, view: workspace.view };
}

function startedHere(target: KeyTarget): boolean {
  const owner = sequenceOwner;
  if (!owner) return true;
  const now = ownerOf(target);
  return owner.context === now.context && owner.editor === now.editor && owner.model === now.model && owner.view === now.view;
}

function publishPending(target: KeyTarget): void {
  const pending = sequence.pending;
  vim.pending = pending;
  clearTimeout(pendingTimer);
  if (pending) {
    sequenceOwner = ownerOf(target);
    pendingTimer = setTimeout(cancelPendingKeys, KEY_SEQUENCE_TIMEOUT_MS);
  } else {
    sequenceOwner = null;
  }
}

/** A panel that owns its keys (the comments drawer): vim sees only `Ctrl-w` sequences, as in the tree. undefined = not such a panel. */
function ownKeysTarget(e: KeyboardEvent): KeyTarget | null | undefined {
  const route = ownKeysRoute(e, vim.pending);
  if (route === null) return undefined;
  return route === 'ctrl-w' ? { context: 'tree', editor: null, focused: false } : null;
}

/**
 * `hiddenFocus`: focus was left behind in a hidden editor (another layout is shown). It acts like body focus, and
 * the caller makes it NORMAL first, so nothing is ever typed into a file that is not on screen.
 */
function resolveTarget(e: KeyboardEvent): { target: KeyTarget | null; hiddenFocus: boolean } {
  const owner = ownKeysTarget(e);
  if (owner !== undefined) return { target: owner, hiddenFocus: false };
  if (inStream()) return { target: resolveStreamTarget(e), hiddenFocus: false };
  const focused = editors.focusedEditor();
  const shown = !!focused && editors.isShown(focused);
  if (focused && shown && isVimEditor(focused)) {
    if (vim.mode === 'insert') return { target: null, hiddenFocus: false };
    return { target: { context: vim.mode === 'normal' ? 'normal' : 'visual', editor: focused, focused: true }, hiddenFocus: false };
  }
  const hiddenFocus = !!focused && !shown;
  const el = e.target instanceof Element ? e.target : null;
  if (!hiddenFocus && el?.closest(TREE_PANE_SELECTOR)) return { target: { context: 'tree', editor: null, focused: false }, hiddenFocus };
  const kind = workspace.view.kind;
  if (kind === 'rendered' && el?.closest('[data-rendered-view]')) return { target: { context: 'normal', editor: null, focused: false }, hiddenFocus };
  if ((hiddenFocus || e.target === document.body) && FILE_VIEWS.has(kind)) {
    return { target: { context: 'normal', editor: EDITOR_VIEWS.has(kind) ? editors.activeEditor() : null, focused: false }, hiddenFocus };
  }
  return { target: null, hiddenFocus };
}

/**
 * The stream: the card editor with the keyboard, else (focus on the page or on a card's header) the code on screen,
 * with the cursor brought into the window first. Keys that press a focused control stay the control's.
 */
function resolveStreamTarget(e: KeyboardEvent): KeyTarget | null {
  const owner = ownKeysTarget(e);
  if (owner !== undefined) return owner;
  const focused = editors.focusedEditor();
  if (focused && isVimEditor(focused)) {
    return vim.mode === 'insert' ? null : { context: vim.mode === 'normal' ? 'normal' : 'visual', editor: focused, focused: true };
  }
  const el = e.target instanceof Element ? e.target : null;
  if (el?.closest(TREE_PANE_SELECTOR)) return { context: 'tree', editor: null, focused: false };
  const onPage = e.target === document.body || (!!el?.closest('[data-flow-stream]') && !el.closest('.monaco-editor'));
  if (!onPage) return null;
  if (e.key === ' ' && el?.closest('button, a, summary, label, input')) return null;
  return { context: 'normal', editor: settleStreamCursor(), focused: false };
}

/** Whether vim has code to act on in the stream (shortcuts.ts falls back to the plain stream keys otherwise). */
export function streamHasVimTarget(e: KeyboardEvent): boolean {
  const target = resolveStreamTarget(e);
  return !!target && (target.context === 'tree' || !!target.editor);
}

const lineHeightOf = (editor: ICodeEditor) => editor.getOption(monaco.editor.EditorOption.lineHeight);

/**
 * The stream scrolls as one page: scroll commands move it (the cursor follows into whichever file is on screen),
 * `zz zt zb` place the cursor line in the window, and `j` / `k` at the end of a file continue in the next one.
 * true = handled.
 */
async function routeInStream(command: VimCommand, count: number | null, target: KeyTarget): Promise<boolean> {
  const n = count ?? 1;
  const editor = target.editor;
  const page = streamScroller()?.clientHeight ?? 600;
  const scrolls: Partial<Record<VimCommand, number>> = {
    halfPageDown: page / 2,
    halfPageUp: -page / 2,
    pageDown: page * 0.9,
    pageUp: -page * 0.9,
    scrollLineDown: editor ? lineHeightOf(editor) : 20,
    scrollLineUp: editor ? -lineHeightOf(editor) : -20,
  };
  const delta = scrolls[command];
  if (delta !== undefined && target.context === 'normal') {
    scrollStreamBy(Math.round(delta * n));
    requestAnimationFrame(() => settleStreamCursor()?.focus());
    return true;
  }
  const surface = activeSurface();
  const line = editor?.getPosition()?.lineNumber;
  if (editor && surface && line && (command === 'scrollCenter' || command === 'scrollTop' || command === 'scrollBottom')) {
    surface.showLines(editor, line, line, command === 'scrollCenter' ? 'center' : command === 'scrollTop' ? 'top' : 'bottom');
    return true;
  }
  if (editor && surface && (command === 'down' || command === 'up') && target.context === 'normal') {
    const before = editor.getPosition();
    await runInEditor(command, count, target);
    const after = editor.getPosition();
    if (!before || !after || !before.equals(after)) return true;
    const next = adjacentCard(surface.path, command === 'down' ? 1 : -1);
    if (!next || !(await activateCard(next))) return true;
    cardFor(next)?.placeCursorAtEdge(command === 'down' ? 'first' : 'last');
    return true;
  }
  return false;
}

function blockedFeedback(result: Extract<FeedResult, { kind: 'hint' | 'swallow' }>, target: KeyTarget): void {
  const editable = !!target.editor && isEditable(target.editor);
  if (editable && !onboarded) {
    onboarded = true;
    pushToast('Vim keys on -- i to edit, ? for keys');
    return;
  }
  if (result.kind !== 'hint') return;
  const message = !editable
    ? 'Read-only file'
    : result.key === 'p' || result.key === 'P'
      ? `Paste: press i, then ${IS_MAC ? 'Cmd' : 'Ctrl'}+V`
      : 'Editing keys are not mapped -- press i to insert';
  pushToastThrottled(message, 'info', HINT_THROTTLE_MS);
}

/** The target's editor, focused (the body context is NORMAL whatever mode the editor was left in). */
function focusTarget(target: KeyTarget): ICodeEditor | null {
  const editor = target.editor;
  if (editor && !target.focused) {
    setVimMode('normal');
    editor.focus();
  }
  return editor;
}

async function runInEditor(command: VimCommand, count: number | null, target: KeyTarget): Promise<void> {
  noteUserInput();
  const editor = focusTarget(target);
  if (editor) await runEditorCommand(editor, command, count);
}

/** Vim commands that are table actions with a context: unavailable, they say why (eg. `gd` in the rendered view). */
const ACTION_OF: Partial<Record<VimCommand, ActionId>> = {
  definition: 'definition',
  typeDefinition: 'type-definition',
  implementation: 'implementations',
  references: 'references',
  hover: 'hover',
  comment: 'add-comment',
  find: 'find',
};

/** Commands not listed here run in the editor. */
async function route(command: VimCommand, count: number | null, target: KeyTarget): Promise<void> {
  const n = count ?? 1;
  const id = ACTION_OF[command];
  const state = id ? actionAvailability(id) : null;
  if (state?.state === 'disabled') {
    pushToast(state.reason);
    return;
  }
  if (inStream() && (await routeInStream(command, count, target))) return;
  const rendered = editors.renderedView();
  if (rendered && isRenderedScroll(command)) {
    rendered.scroll(command, count);
    return;
  }
  if (rendered && command === 'comment') {
    rendered.commentOnSelection();
    return;
  }
  if (rendered && (command === 'nextThread' || command === 'prevThread')) {
    await jump(() => rendered.stepThread(command === 'nextThread' ? 1 : -1, n));
    return;
  }
  switch (command) {
    case 'back':
      back();
      return;
    case 'forward':
      forward();
      return;
    case 'exLine':
      openPalette(':');
      return;
    case 'showUnchanged':
    case 'hideUnchanged':
      if (hasDiff(app.review)) setHideUnchanged(command === 'hideUnchanged');
      else pushToast(NO_DIFF_NOTICE);
      return;
    case 'collapseUnchanged':
      if (!editors.collapseUnchanged('cursor')) pushToast(hasDiff(app.review) ? 'No unchanged lines to collapse here' : NO_DIFF_NOTICE);
      return;
    case 'toggleFile':
      if (!inStream()) pushToast('za collapses a file in the all-files view');
      else if (cardFor(streamFile())?.collapsed()) void activateCard(streamFile()!);
      else cardFor(streamFile())?.toggleCollapsed();
      return;
    case 'switchView':
      toggleFlowMode();
      return;
    case 'nextHunk':
    case 'prevHunk':
      await jumpHunk(command === 'nextHunk' ? 1 : -1, n);
      return;
    case 'nextFile':
    case 'prevFile':
      await stepFile(command === 'nextFile' ? 1 : -1, n);
      return;
    case 'nextUnviewed':
    case 'prevUnviewed':
      await stepFile(command === 'nextUnviewed' ? 1 : -1, n, { unviewedOnly: true });
      return;
    case 'markViewed':
      await markViewedAndAdvance();
      return;
    case 'markUnviewed':
      await markUnviewed();
      return;
    case 'nextThread':
    case 'prevThread':
      if (!focusTarget(target)) {
        pushToast('No more comments in this file');
        return;
      }
      await jumpThread(command === 'nextThread' ? 1 : -1, n);
      return;
    case 'comment':
      if (focusTarget(target)) commentHere();
      return;
    case 'paneLeft':
      focusPane('left');
      return;
    case 'paneRight':
      focusPane('right');
      return;
    case 'paneNext':
      focusPane('next');
      return;
    default:
      await runInEditor(command, count, target);
  }
}

function runCommand(command: VimCommand, count: number | null, target: KeyTarget): void {
  // vim consumes the keydown that would normally close a hover.
  if (target.editor && command !== 'hover') hideHover(target.editor);
  route(command, count, target).catch((err) => console.error(err));
}

/** Runs before handle()'s foreign-input check: the find input is a foreign input. true = consumed. */
export function handleVimSearchKey(e: KeyboardEvent): boolean {
  return settings.vimKeys && acceptSearchOnEnter(e);
}

/**
 * The file tree's filter box is a text input, so only `Ctrl-w` sequences are vim there (`Ctrl-w l`: to the editor).
 * Runs before handle()'s foreign-input check. true = consumed.
 */
export function handleVimTreeFilterKey(e: KeyboardEvent): boolean {
  if (!settings.vimKeys || !(e.target instanceof HTMLElement) || !e.target.matches('[data-vim-pane="tree-filter"]')) return false;
  const startsCtrlW = e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'w';
  if (startsCtrlW) return handleVimKey(e);
  if (!vim.pending.startsWith('^W')) return false;
  // After Ctrl-w, a key that does not finish a pane binding is typed into the filter as usual (Esc cancels).
  const input = normalizeKey(e, IS_MAC);
  const token = input ? (input.ctrl ? `<C-${input.key}>` : input.key) : null;
  if (e.key === 'Escape' || (token && KEYMAP.some((b) => b.keys === `<C-w>${token}`))) return handleVimKey(e);
  if (!MODIFIER_KEYS.has(e.key)) cancelPendingKeys();
  return false;
}

/** true = consumed (the caller calls preventDefault + stopPropagation). */
export function handleVimKey(e: KeyboardEvent): boolean {
  if (!settings.vimKeys) {
    cancelPendingKeys();
    return false;
  }
  const { target, hiddenFocus } = resolveTarget(e);
  if (hiddenFocus && !MODIFIER_KEYS.has(e.key)) setVimMode('normal');
  if (!target) {
    cancelPendingKeys();
    return false;
  }
  // Monaco ignores Tab in a read-only editor, so the browser would move focus to a far-away button. Only on macOS:
  // elsewhere Ctrl-w closes the tab, and Tab is the only key that leaves the editor (no keyboard trap).
  if (IS_MAC && target.focused && e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
    cancelPendingKeys();
    return true;
  }
  const chord = target.focused && target.editor ? undoChord(e, IS_MAC) : null;
  if (chord && target.editor) {
    if (!isEditable(target.editor)) return false;
    cancelPendingKeys();
    undoQuietly(target.editor, chord);
    return true;
  }
  const input = normalizeKey(e, IS_MAC);
  if (!input) {
    if (!MODIFIER_KEYS.has(e.key)) cancelPendingKeys();
    return false;
  }
  const seq = sequence;
  // Clearing vim.pending from outside (toggling vim) also cancels the sequence.
  if (!startedHere(target) || seq.pending !== vim.pending) seq.reset();
  // A mouse selection enters VISUAL by accident as often as on purpose: NORMAL-only keys leave it and run as NORMAL.
  const fallback = target.context === 'visual' && visualEnteredByMouse() ? 'normal' : null;
  const result = seq.feed(input, target.context, fallback);
  publishPending(target);
  switch (result.kind) {
    case 'pass':
      return false;
    case 'pending':
    case 'cancelled':
      return true;
    case 'hint':
    case 'swallow':
      // The rendered view has no editing keys to explain; unbound keys keep their browser meaning (Space scrolls).
      if (workspace.view.kind === 'rendered') return false;
      if (!e.repeat) blockedFeedback(result, target);
      return true;
    case 'command':
      if (e.repeat && !result.repeat) return true;
      if (result.viaFallback && target.editor) {
        collapseVisual(target.editor);
        runCommand(result.command, result.count, { ...target, context: 'normal' });
      } else {
        runCommand(result.command, result.count, target);
      }
      return true;
  }
}

function vimEditorContaining(node: Node): ICodeEditor | null {
  return monaco.editor.getEditors().find((editor) => isVimEditor(editor) && editor.getContainerDomNode().contains(node)) ?? null;
}

function inViewZones(editor: ICodeEditor, node: Node): boolean {
  const zones = (node instanceof Element ? node : node.parentElement)?.closest('.view-zones');
  return !!zones && editor.getContainerDomNode().contains(zones);
}

/** The editor's own text input (not one of a nested peek editor). */
function isTextInputOf(editor: ICodeEditor, el: Element): boolean {
  return el.matches(TEXT_INPUT) && el.closest('.monaco-editor') === editor.getDomNode();
}

function holderOf(el: Element): FocusHolder {
  const editor = vimEditorContaining(el);
  return editor ? { editor, zone: inViewZones(editor, el), textInput: isTextInputOf(editor, el) } : 'elsewhere';
}

/** The holder's editor, or the diff editor hosting it (gutter, sash, unchanged-region widgets live there). */
function insideHolderEditor(holder: FocusHolder, el: Element): boolean {
  if (holder === 'elsewhere') return false;
  const container = holder.editor.getContainerDomNode();
  if (container.contains(el)) return true;
  const diffEditor = el.closest('.monaco-diff-editor');
  return !!diffEditor && diffEditor.contains(container);
}

function pointerSpot(holder: FocusHolder, el: Element): PointerSpot {
  return spotOf({
    insideHolderEditor: insideHolderEditor(holder, el),
    inEditorWidget: !!el.closest(EDITOR_CONTENT),
    inHiddenLinesBar: !!el.closest('.diff-hidden-lines-widget'),
  });
}

/** Applies the focus rules (`nextFocus` in focus.ts); the mode only while vim is on. */
function applyFocusChange(change: FocusChange<ICodeEditor>): void {
  const update = nextFocus(previousFocus, vim.mode, change);
  previousFocus = update.holder;
  if (!settings.vimKeys) return;
  setVimMode(update.mode);
  if (update.refocus && update.holder !== 'elsewhere') update.holder.editor.focus();
}

// relatedTarget is null for a window switch, but also when focus left body (a click on non-focusable UI) or a
// widget removed from the DOM (palette item, peek/rename close), so the previous holder is tracked instead.
function onFocusIn(e: FocusEvent): void {
  cancelPendingKeys();
  if (!(e.target instanceof Element)) return;
  const from = e.relatedTarget instanceof Element ? holderOf(e.relatedTarget) : null;
  const to = holderOf(e.target);
  searchFocusMoved(e.target, to !== 'elsewhere' && to.textInput ? to.editor : null);
  focusSerial++;
  lastPointerDown = null; // only a pointerdown that dropped focus to body (no focusin after it) counts
  applyFocusChange({ kind: 'in', to, from });
}

const focusOnBody = () => !document.activeElement || document.activeElement === document.body;

/**
 * Focus lost to nothing: decided once the browser settles, and only while body holds focus in a focused window. A
 * window switch (no document focus) or a removed widget (Monaco refocuses the editor) keeps the previous holder.
 */
function onFocusOut(e: FocusEvent): void {
  if (e.relatedTarget !== null || !(e.target instanceof Element)) return;
  const lost = e.target;
  const serial = focusSerial;
  clearTimeout(focusOutTimer);
  focusOutTimer = setTimeout(() => {
    const leftPage = serial === focusSerial && document.hasFocus() && focusOnBody() && lost.isConnected;
    if (leftPage) applyFocusChange({ kind: 'lost-to-body', pointer: lastPointerDown ? pointerSpot(previousFocus, lastPointerDown) : null });
  }, 0);
}

/** With focus already on body (after a chrome click), a click outside the editor fires no focusout. */
function onPointerDown(e: PointerEvent): void {
  noteUserInput();
  lastPointerDown = e.target instanceof Element ? e.target : null;
  if (lastPointerDown && focusOnBody()) applyFocusChange({ kind: 'pointerdown-on-body', pointer: pointerSpot(previousFocus, lastPointerDown) });
}

function isHoverVisible(editor: ICodeEditor): boolean {
  return !!editor.getContribution<ContentHoverContribution>('editor.contrib.contentHover')?.isHoverVisible;
}

/** Capture phase, before Monaco's onKeyDown hides the hover (it does not stop propagation): that Esc closed a widget. */
function noteEscapeClosingHover(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return;
  const editor = editors.focusedEditor();
  if (editor && isHoverVisible(editor)) escapesClosingHover.add(e);
}

/** Bubble phase: only Esc that Monaco did not handle (it stops propagation when it closes a widget or a selection). */
function onEscape(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || e.isComposing || !settings.vimKeys || escapesClosingHover.has(e)) return;
  const editor = editors.focusedEditor();
  if (!editor || !isVimEditor(editor)) return;
  if (vim.mode === 'insert') {
    setVimMode('normal');
    leaveInsertCursor(editor);
  } else if (vim.mode !== 'normal') {
    collapseVisual(editor);
  }
}

function onSelection(editor: ICodeEditor, e: monaco.editor.ICursorSelectionChangedEvent): void {
  if (e.source === 'vim') return;
  forgetWantedColumn();
  const byUser = e.source === 'mouse' || e.source === 'keyboard';
  if (byUser) noteUserInput();
  if (!settings.vimKeys || vim.mode === 'insert') return;
  if (vim.mode === 'normal') {
    if (byUser && !e.selection.isEmpty()) enterVisualFromSelection(editor, e.selection, e.source === 'mouse');
    // A click past the line end: the block cursor sits on the last character, like `$`.
    else if (e.source === 'mouse' && e.selection.isEmpty()) clampCursor(editor);
    return;
  }
  const owner = visualEditor();
  if (owner && owner !== editor) return;
  if (e.selection.isEmpty()) {
    const old = e.oldSelections?.[0];
    const cancelled = e.source === 'keyboard' && !!old && old.getPosition().equals(e.selection.getPosition());
    leaveVisualOnEmptySelection(editor, cancelled);
  } else if (byUser) {
    syncVisual(editor, e.selection);
  }
}

export function installVim(): () => void {
  const attached = new WeakSet<ICodeEditor>();
  const disposables: monaco.IDisposable[] = [];
  const attach = (editor: ICodeEditor) => {
    if (attached.has(editor)) return;
    attached.add(editor);
    disposables.push(editor.onDidChangeCursorSelection((e) => onSelection(editor, e)));
  };
  monaco.editor.getEditors().filter(isVimEditor).forEach(attach);
  const stopRegistered = onVimEditorRegistered(attach);
  const stopModeChange = onVimModeChange(() => {
    cancelPendingKeys();
    if (vim.mode === 'normal' || vim.mode === 'insert') clearVisual();
  });
  window.addEventListener('keydown', noteEscapeClosingHover, true);
  window.addEventListener('keydown', onEscape);
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('focusout', onFocusOut, true);
  window.addEventListener('pointerdown', onPointerDown, true);
  return () => {
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('keydown', noteEscapeClosingHover, true);
    window.removeEventListener('keydown', onEscape);
    document.removeEventListener('focusin', onFocusIn, true);
    document.removeEventListener('focusout', onFocusOut, true);
    clearTimeout(focusOutTimer);
    stopModeChange();
    stopRegistered();
    for (const d of disposables) d.dispose();
    cancelPendingKeys();
    clearVisual();
  };
}
