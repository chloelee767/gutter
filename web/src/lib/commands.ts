// What each action in the action table does, and the app state its availability is decided from.
import {
  back,
  changeFontSize,
  copyCurrentPath,
  copySelection,
  focusStreamCode,
  forward,
  markUnviewed,
  openPalette,
  refresh,
  runInActiveEditor,
  saveWithFeedback,
  setHideUnchanged,
  toggleComments,
  toggleDiffMode,
  toggleFlowMode,
  toggleSetting,
  toggleSidebar,
  toggleVimKeys,
} from './actions';
import {
  ACTIONS,
  action,
  actionKeysText,
  actionLabel,
  availability,
  formatActionTitle,
  PALETTE_PREFIX,
  REASONS,
  type ActionContext,
  type ActionDef,
  type ActionId,
  type Availability,
} from './actiontable';
import { editors } from './editors.svelte';
import type { monaco } from './monaco';
import { hasDiff, NO_DIFF_NOTICE } from './features';
import { cardFor, inStream, streamFile } from './flow.svelte';
import { goToLocations, locations } from './locations.svelte';
import { canResolveTarget, statusForLanguage, type LocationQuery } from './lsp';
import { jump } from './navigation';
import { hasLanguageServer } from './paths';
import { settings } from './settings.svelte';
import { app, notify } from './state.svelte';
import { commentHere, jumpHunk, jumpThread, markViewedAndAdvance, stepFile, toggleViewedAndAdvance } from './vim/review';
import { workspace } from './workspace.svelte';

function goToLocationsHere(query: LocationQuery): void {
  const editor = editors.activeEditor();
  if (editor) void goToLocations(query, editor);
}

/**
 * The rendered view: the selected text. Vim keys on: the VISUAL range or the cursor line. Off: the selected lines (a
 * mouse selection is the intent).
 */
function addComment(): void {
  const rendered = editors.renderedView();
  if (rendered) {
    rendered.commentOnSelection();
    return;
  }
  if (settings.vimKeys) {
    commentHere();
    return;
  }
  editors.activeAttachment()?.startCommentAtSelection();
}

function nextThread(direction: 1 | -1): void {
  const rendered = editors.renderedView();
  if (rendered) void jump(() => rendered.stepThread(direction, 1));
  else void jumpThread(direction, 1);
}

const RUNNERS: Record<ActionId, () => void> = {
  definition: () => goToLocationsHere('definition'),
  'type-definition': () => goToLocationsHere('typeDefinition'),
  references: () => goToLocationsHere('references'),
  implementations: () => goToLocationsHere('implementations'),
  hover: () => runInActiveEditor('editor.action.showHover'),
  find: () => runInActiveEditor('actions.find'),
  'add-comment': addComment,
  'next-comment': () => nextThread(1),
  'prev-comment': () => nextThread(-1),
  'comments-drawer': toggleComments,
  'next-file': () => void stepFile(1, 1),
  'prev-file': () => void stepFile(-1, 1),
  'next-unviewed': () => void stepFile(1, 1, { unviewedOnly: true }),
  'prev-unviewed': () => void stepFile(-1, 1, { unviewedOnly: true }),
  'toggle-viewed': () => void toggleViewedAndAdvance(),
  'mark-viewed': () => void markViewedAndAdvance(),
  'mark-unviewed': () => void markUnviewed(),
  'next-change': () => void jumpHunk(1, 1),
  'prev-change': () => void jumpHunk(-1, 1),
  'collapse-unchanged': () => setHideUnchanged(true),
  'expand-unchanged': () => setHideUnchanged(false),
  'collapse-unchanged-here': () => {
    if (!editors.collapseUnchanged('cursor')) notify('No unchanged lines to collapse here');
  },
  'focus-code': focusStreamCode,
  'collapse-file': () => cardFor(streamFile())?.toggleCollapsed(),
  'flow-mode': toggleFlowMode,
  back,
  forward,
  palette: () => openPalette(),
  'symbol-in-file': () => openPalette(PALETTE_PREFIX['symbol-in-file']!),
  'workspace-symbol': () => openPalette(PALETTE_PREFIX['workspace-symbol']!),
  'go-to-line': () => openPalette(PALETTE_PREFIX['go-to-line']!),
  save: () => void saveWithFeedback(),
  'markdown-view': () => void editors.toggleMarkdownView(),
  sidebar: toggleSidebar,
  'copy-path': copyCurrentPath,
  'copy-selection': copySelection,
  'permalink-open': () => runInActiveEditor('gutter.permalink.open'),
  'permalink-copy': () => runInActiveEditor('gutter.permalink.copy'),
  help: () => (workspace.helpOpen = true),
  refresh: () => void refresh(),
  'diff-mode': toggleDiffMode,
  whitespace: () => toggleSetting('ignoreWhitespace'),
  wrap: () => toggleSetting('wordWrap'),
  unchanged: () => toggleSetting('hideUnchanged'),
  semantic: () => toggleSetting('semanticHighlighting'),
  vim: toggleVimKeys,
  minimap: () => toggleSetting('minimap'),
  'font-up': () => changeFontSize(1),
  'font-down': () => changeFontSize(-1),
  github: () => {
    const url = app.review?.pr?.url;
    if (url) window.open(url, '_blank', 'noopener');
  },
};

/** On / off state of the setting toggles, shown next to them in the palette. */
const TOGGLE_STATE: Partial<Record<ActionId, () => boolean>> = {
  'diff-mode': () => settings.diffMode === 'side-by-side',
  whitespace: () => settings.ignoreWhitespace,
  wrap: () => settings.wordWrap,
  unchanged: () => settings.hideUnchanged,
  semantic: () => settings.semanticHighlighting,
  vim: () => settings.vimKeys,
  minimap: () => settings.minimap,
};

export function actionContext(): ActionContext {
  const stream = inStream();
  const kind = workspace.view.kind;
  const viewKind: ActionContext['viewKind'] =
    stream ? 'other' : kind === 'diff' || kind === 'single' || kind === 'rendered' || kind === 'placeholder' || kind === 'empty' ? kind : 'other';
  const editor = editors.activeEditor();
  const model = editor?.getModel();
  let editorContext: ActionContext['editor'] = null;
  if (editor && model) {
    const side = editors.activeSide();
    const position = editor.getPosition();
    const status = statusForLanguage(model.getLanguageId());
    editorContext = {
      side,
      inDiff: editors.activeInDiff(),
      oldSideResolvable: side === 'new' || (!!position && canResolveTarget(model, position)),
      lspUnavailable:
        status?.state === 'unavailable'
          ? status.message || REASONS.noServer
          : hasLanguageServer(app.review?.lspFiles, model.uri.path)
            ? null
            : REASONS.noServer,
    };
  }
  const file = stream || (kind !== 'empty' && kind !== 'loading');
  return {
    diff: hasDiff(app.review),
    pr: !!app.review?.pr,
    hideUnchanged: settings.hideUnchanged,
    stream,
    file,
    markdown: editors.canToggleMarkdownView(),
    viewKind,
    editor: editorContext,
  };
}

export function actionAvailability(id: ActionId): Availability {
  return availability(action(id), actionContext());
}

/** Whether the action can run now; if not, says why. */
export function checkAvailable(id: ActionId): boolean {
  const state = actionAvailability(id);
  if (state.state === 'enabled') return true;
  notify(state.state === 'disabled' ? state.reason : NO_DIFF_NOTICE);
  return false;
}

/** Runs an action from any surface (a key, the palette, a menu); an unavailable one says why instead. */
export function runAction(id: ActionId): void {
  if (checkAvailable(id)) RUNNERS[id]();
}

/**
 * Actions run on the active editor, which follows focus among the review's editors. Another editor invoking one
 * (the picker's preview, with the active editor waiting behind the picker) is ignored rather than acting there.
 */
export function runFrom(invoker: monaco.editor.ICodeEditor | null, run: ActionId | (() => void)): void {
  if (locations.open || (invoker && invoker !== editors.activeEditor())) return;
  if (typeof run === 'function') run();
  else runAction(run);
}

/** A button title with the keys that work here: "Next file (⌥J)". */
export function actionTitle(id: ActionId): string {
  return formatActionTitle(action(id), { vimKeys: settings.vimKeys, stream: inStream(), diff: hasDiff(app.review), pr: !!app.review?.pr });
}

/** The keys that work here, for a title worded differently from the action ("Open on its own (⌥A, o)"). */
export function actionKeys(id: ActionId): string {
  return actionKeysText(action(id), { vimKeys: settings.vimKeys, stream: inStream() });
}

/** The viewed checkbox toggles in place; its key also moves on. */
export function viewedCheckboxTitle(): string {
  const keys = actionKeys('toggle-viewed');
  return keys ? `Viewed (${keys}: toggle; marking also goes to the next unviewed file)` : 'Viewed';
}

/** The action's label for this review ("Next file with open comments" in a files review). */
export function labelOf(id: ActionId): string {
  return actionLabel(action(id), { diff: hasDiff(app.review), pr: !!app.review?.pr });
}

export interface PaletteCommand {
  def: ActionDef;
  label: string;
  /** Setting toggles: their current state. */
  on: boolean | null;
  /** What the palette matches: keywords, then the label. */
  search: string;
  availability: Exclude<Availability, { state: 'hidden' }>;
  /** The keys that work here, as button titles and the context menu show them. */
  keys: string;
}

export function commands(): PaletteCommand[] {
  const ctx = actionContext();
  const out: PaletteCommand[] = [];
  for (const def of ACTIONS) {
    if (def.notInPalette || (def.prOnly && !app.review?.pr)) continue;
    const state = availability(def, ctx);
    if (state.state === 'hidden') continue;
    const label = labelOf(def.id);
    const on = TOGGLE_STATE[def.id]?.() ?? null;
    const keywords = [on !== null ? 'toggle' : '', def.keywords ?? ''].filter(Boolean).join(' ');
    const keys = actionKeysText(def, { vimKeys: settings.vimKeys, stream: ctx.stream });
    out.push({ def, label, on, search: keywords ? `${keywords} ${label}` : label, availability: state, keys });
  }
  return out;
}
