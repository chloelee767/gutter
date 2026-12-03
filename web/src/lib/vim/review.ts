// Review-level vim commands: changes across files (`]c [c`), files (`]f [f ]u [u`), viewed state (`m M`),
// comment threads in the file (`]t [t`), commenting (`gcc`, VISUAL `gc`) and pane focus (`Ctrl-w`). The change, file
// and viewed steps are also what every other trigger runs (F7, Alt+J/K/V, header arrows, palette, all-files keys).
import { adjacentFileTarget, focusEditorlessView, focusFileTree, markViewedTarget, toggleViewedTarget } from '../actions';
import { action, actionKeysText } from '../actiontable';
import { editors } from '../editors.svelte';
import { hasDiff, NO_DIFF_NOTICE } from '../features';
import { reviewTree } from '../files';
import { activateCard, cardFor, inStream, scrollToFile, setCursorCard, streamFile } from '../flow.svelte';
import { jump, navigate } from '../navigation';
import { IS_MAC } from '../keys';
import { settings } from '../settings.svelte';
import { app, notify, type Location } from '../state.svelte';
import { collapseVisual, forgetWantedColumn, moveVisualToLine, visualEditor } from './commands';
import { hunkFileOrder, StepTimeout, walkHunks, type Hunk } from './hunks';
import { landingTakesKeyboard, originOf, serialQueue } from './landing';
import { userInputCount, vim, type VimMode } from './mode.svelte';
import { stepStops } from './stops';
import { revealColumn } from './view';
import { ownsKeys, paneTarget, TREE_PANE_SELECTOR, type Pane } from './windows';

/** One step of a walk or landing (a file load, a diff) that takes longer than this is given up. */
const STEP_TIMEOUT_MS = 10_000;
const STALLED = 'Gave up waiting for the file to load';

const isVisualMode = () => vim.mode === 'visual' || vim.mode === 'visual-line';

let hunkWalkInFlight = false;
/** `]c` / `[c` pressed while a walk is in flight, signed by direction; walked once it lands. */
let queuedHunkSteps = 0;
/**
 * File steps (`]f`, Alt+J, `m`, ...) and hunk walks (`]c`, F7) run one after another: each starts from where the
 * previous one landed, so a fast `]f]c` is not overtaken by the landing on the first hunk.
 */
const landings = serialQueue();
let lastThread: { model: string; threadId: string } | null = null;

function inTime<T>(promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new StepTimeout()), STEP_TIMEOUT_MS);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/**
 * What a landing that waits for files checks before it moves the cursor: someone else navigated meanwhile (tree,
 * Alt+J, palette, Ctrl-o), or the user acted (`i`, typing, a click, a motion: user input or a mode change).
 */
interface LandingGuard {
  yielded(): boolean;
  userActed(): boolean;
  /** Our own navigation: the guard follows it (a new file starts in NORMAL). false when it was overtaken. */
  navigate(loc: Location): Promise<boolean>;
}

/** Whether the landing of a step triggered now takes the keyboard; decided once, at the trigger. */
function takesKeyboard(): boolean {
  const origin = originOf(document.activeElement, { stream: inStream() });
  return landingTakesKeyboard({ stream: inStream(), vimKeys: settings.vimKeys, origin });
}

/** Shows a review file for a landing: its card in the stream, else through navigation. */
function showFile(loc: Location, focus: boolean): Promise<void> {
  if (inStream() && loc.kind === 'review-file') return activateCard(loc.path, { focus }).then(() => {});
  return navigate(loc);
}

function landingGuard(focus: boolean): LandingGuard {
  const inputs = userInputCount();
  let mode: VimMode = vim.mode;
  let navigations = editors.navigationCount();
  const yielded = () => editors.navigationCount() !== navigations;
  return {
    yielded,
    userActed: () => userInputCount() !== inputs || vim.mode !== mode,
    async navigate(loc) {
      const shown = showFile(loc, focus);
      navigations = editors.navigationCount();
      await inTime(shown);
      mode = vim.mode;
      return !yielded();
    },
  };
}

/** Lands on a hunk in the shown file; in VISUAL (same editor) the selection is extended to it, like a motion. */
function landOnHunk(hunk: Hunk, focus: boolean): void {
  // Without the keyboard no focus event pins the card: the scroll-spy would otherwise make another card the keys' file.
  if (inStream()) setCursorCard(streamFile());
  editors.revealHunk(hunk, { focus });
  forgetWantedColumn();
  const editor = editors.activeEditor();
  const model = editor?.getModel();
  const pos = editor?.getPosition();
  if (!editor || !model || !pos) return;
  if (isVisualMode() && visualEditor() === editor) moveVisualToLine(editor, model, pos.lineNumber);
  revealColumn(editor, pos);
}

function reviewFile(path: string): Location {
  return { kind: 'review-file', path };
}

export async function jumpHunk(direction: 1 | -1, count: number): Promise<void> {
  if (!hasDiff(app.review)) {
    notify(NO_DIFF_NOTICE);
    return;
  }
  if (hunkWalkInFlight) {
    queuedHunkSteps += direction * count;
    return;
  }
  hunkWalkInFlight = true;
  queuedHunkSteps = 0;
  const focus = takesKeyboard();
  // In line with file steps: F7 then a quick `J` steps from where the walk landed.
  return landings.run(async () => {
    try {
      let steps = direction * count;
      while (steps !== 0) {
        const landed = await walkOnce(steps > 0 ? 1 : -1, Math.abs(steps), focus);
        steps = landed ? queuedHunkSteps : 0;
        queuedHunkSteps = 0;
      }
    } finally {
      hunkWalkInFlight = false;
      queuedHunkSteps = 0;
    }
  });
}

/**
 * Opens files through navigate(); gives up silently when someone else navigates meanwhile. A step that stalls
 * gives up with a toast, back in the origin file unless the user moved on. true = landed with more hunks ahead
 * (queued presses continue).
 */
async function walkOnce(direction: 1 | -1, count: number, focus: boolean): Promise<boolean> {
  let guard: LandingGuard | null = null;
  try {
    const walkGuard = (guard = landingGuard(focus));
    const view = (await inTime(editors.hunkView({ waitForDiff: true }))) ?? streamFileWithoutCode();
    if (walkGuard.yielded()) return false;
    if (!view) {
      const keys = actionKeysText(action('next-file'), { vimKeys: settings.vimKeys, stream: inStream() });
      notify(`Not a diff -- next file: ${keys}`);
      return false;
    }
    const origin: Location = editors.capture()?.loc ?? reviewFile(view.path);
    const outcome = await walkHunks(
      {
        files: hunkFileOrder(reviewTree().order, view.path).map((path) => ({ path, hunks: path === view.path ? view.hunks : null })),
        originPath: view.path,
        originLine: view.cursorLine,
        load: async (path) => {
          if (!(await walkGuard.navigate(reviewFile(path)))) return null;
          const loaded = await inTime(editors.hunkView({ waitForDiff: true }));
          if (walkGuard.yielded()) return null;
          // A redirect, placeholder or load error shows something else: passed through.
          return loaded?.path === path ? loaded.hunks : [];
        },
        // Back in the origin file after loading others: its hunks are on the origin side.
        show: (path) => walkGuard.navigate(path === view.path ? origin : reviewFile(path)),
        yielded: walkGuard.yielded,
      },
      direction,
      count,
    );
    const endMessage = direction === 1 ? 'Last change in review' : 'First change in review';
    switch (outcome.kind) {
      case 'stopped':
        return false;
      case 'timed-out':
        notify(STALLED);
        // Not left in a pass-through file at its top: back to where the walk started (this also cancels the load).
        if (outcome.leftOrigin) void showFile(origin, focus);
        return false;
      case 'none':
        notify(endMessage);
        return false;
      case 'land':
        if (walkGuard.userActed()) return false;
        landOnHunk(outcome.hunk, focus);
        if (outcome.end) notify(endMessage);
        return !outcome.end;
    }
  } catch (err) {
    // Stalled before the walk left the origin file (the `]f` landing, the first diff).
    if (!(err instanceof StepTimeout)) throw err;
    if (!guard?.yielded()) notify(STALLED);
    return false;
  }
}

/** In the all-files view, the file on screen without code (collapsed, binary, not loaded yet): walked from its top. */
function streamFileWithoutCode(): { path: string; hunks: Hunk[]; cursorLine: number } | null {
  const path = inStream() ? streamFile() : null;
  return path ? { path, hunks: [], cursorLine: 0 } : null;
}

/**
 * The landing of every next / previous file trigger: a file not shown before in this page load opens at its first
 * hunk; revisits restore the view. Without the keyboard, a collapsed card in the all-files view stays collapsed.
 */
async function openAtFirstHunk(path: string, focus: boolean): Promise<void> {
  if (!focus && inStream() && cardFor(path)?.collapsed()) {
    scrollToFile(path);
    return;
  }
  const guard = landingGuard(focus);
  const remembered = editors.hasRememberedView(path);
  let landed = false;
  try {
    if (!(await guard.navigate(reviewFile(path))) || remembered) return;
    const view = await inTime(editors.hunkView({ waitForDiff: true }));
    if (guard.yielded() || guard.userActed()) return;
    if (view?.path === path && view.hunks.length > 0) {
      landOnHunk(view.hunks[0], focus);
      landed = true;
    }
  } catch (err) {
    if (!(err instanceof StepTimeout)) throw err; // the file stays as shown, without a landing
  } finally {
    if (!landed && inStream() && !guard.yielded() && !guard.userActed()) showCardWithoutLanding(path, focus);
  }
}

/**
 * All-files view, a step that put the cursor on no hunk: a card without an editor (binary, too large, an error) still
 * becomes the keys' file, and a card that did not take the keyboard is still brought on screen, its cursor line marked.
 */
function showCardWithoutLanding(path: string, focus: boolean): void {
  if (streamFile() !== path) {
    // An editor left with the keyboard would make its own card the keys' file again.
    if (editors.hasEditorFocus() && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    scrollToFile(path);
    return;
  }
  if (focus) return;
  scrollToFile(path);
  setCursorCard(path);
  const editor = editors.activeEditor();
  if (editor) editors.markCursorLine(editor);
}

/** A file step: the keyboard is decided at the trigger; the target once the previous step landed. */
function fileStep(target: () => Promise<string | null> | string | null): Promise<void> {
  const focus = takesKeyboard();
  return landings.run(async () => {
    const path = await target();
    if (path) await openAtFirstHunk(path, focus);
  });
}

export function stepFile(direction: 1 | -1, count: number, opts: { unviewedOnly?: boolean } = {}): Promise<void> {
  // A held key repeats faster than files land: one step waits behind the running one, the rest are dropped.
  if (landings.waiting() > 0) return Promise.resolve();
  return fileStep(() => adjacentFileTarget(direction, count, opts));
}

/** `m`: never un-views. */
export function markViewedAndAdvance(): Promise<void> {
  return fileStep(markViewedTarget);
}

/** `v` / Alt+V: unmarks a viewed file in place; marking moves on. */
export function toggleViewedAndAdvance(): Promise<void> {
  return fileStep(toggleViewedTarget);
}

/** Thread stops of the other side exist: say where they are instead of "no more comments". */
function noMoreThreadsMessage(): string {
  const otherSide = editors.otherSideAttachment();
  if (!otherSide || otherSide.threadStops().length === 0) return 'No more comments in this file';
  const other = editors.activeSide() === 'new' ? 'old' : 'new';
  // Off macOS the browser takes Ctrl-w (it closes the tab): name what works there.
  if (!IS_MAC) return `No more comments on this side -- click the ${other} side for its comments`;
  return other === 'old' ? 'No more comments on this side -- Ctrl-w h for the old side' : 'No more comments on this side -- Ctrl-w l for the new side';
}

export async function jumpThread(direction: 1 | -1, count: number): Promise<void> {
  const attachment = editors.activeAttachment();
  const editor = attachment?.editor;
  const model = editor?.getModel();
  const pos = editor?.getPosition();
  if (!attachment || !editor || !model || !pos) {
    notify('No more comments in this file');
    return;
  }
  const stops = attachment.threadStops();
  const modelKey = model.uri.toString();
  const last = lastThread?.model === modelKey ? stops.findIndex((s) => s.threadId === lastThread!.threadId) : -1;
  const currentIndex = last >= 0 && stops[last].line === pos.lineNumber ? last : null;
  const step = stepStops(
    stops.map((s) => s.line),
    currentIndex,
    pos.lineNumber,
    direction,
    count,
  );
  const index = step.kind === 'index' ? step.index : step.last;
  if (index === null) {
    notify(noMoreThreadsMessage());
    return;
  }
  const stop = stops[index];
  await jump(() => {
    attachment.revealThread(stop.threadId);
    const landing = { lineNumber: stop.line, column: model.getLineFirstNonWhitespaceColumn(stop.line) || 1 };
    editor.setPosition(landing, 'vim');
    forgetWantedColumn();
    revealColumn(editor, landing);
  });
  lastThread = { model: modelKey, threadId: stop.threadId };
  if (step.kind === 'exhausted') notify(direction === 1 ? 'Last comment in this file' : 'First comment in this file');
}

/**
 * `gcc`: the composer for the cursor line, ignoring a selection left behind outside vim (a multi-line find match,
 * focus returning to an editor that holds one). VISUAL `gc`: the selected lines; the selection ends there.
 */
export function commentHere(): void {
  const attachment = editors.activeAttachment();
  if (!attachment) return;
  if (isVisualMode()) {
    attachment.startCommentAtSelection();
    collapseVisual(attachment.editor);
    return;
  }
  const line = attachment.editor.getPosition()?.lineNumber;
  if (line) attachment.startComment(line, line);
}

/** `Ctrl-w h/l/w`: tree, old side, new side; the cursor line follows to the other side. */
export function focusPane(move: 'left' | 'right' | 'next'): void {
  // Like vim, Ctrl-w ends VISUAL: the cursor maps from the head and no stale selection is left behind.
  const visual = isVisualMode() ? (visualEditor() ?? editors.activeEditor()) : null;
  if (visual) collapseVisual(visual);
  // The comments drawer is not one of the panes: any move leaves it for the code.
  if (ownsKeys(document.activeElement)) {
    editors.focus();
    return;
  }
  const inTree = !!document.activeElement?.closest(TREE_PANE_SELECTOR);
  const current: Pane = inTree ? 'tree' : (editors.currentPane() ?? editors.activeSide());
  const target = paneTarget(['tree', ...editors.availableSides()], current, move);
  if (target === 'tree') {
    focusFileTree();
  } else if (target) {
    editors.focusSide(target);
    forgetWantedColumn();
  } else if (inTree && move !== 'left') {
    focusEditorlessView();
  }
}
