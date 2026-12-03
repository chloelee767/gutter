// gutter's editor context menu, in place of Monaco's: rows from the action table, acting on the editor clicked.
import type { ActionId } from './actiontable';
import { actionContext, runFrom } from './commands';
import { menuModel, type MenuModel } from './contextmenu';
import { editors } from './editors.svelte';
import { locations } from './locations.svelte';
import { monaco } from './monaco';
import { settings } from './settings.svelte';

type ICodeEditor = monaco.editor.ICodeEditor;

export const contextMenu = $state<{ open: boolean; x: number; y: number; model: MenuModel }>({
  open: false,
  x: 0,
  y: 0,
  model: { entries: [], reason: null },
});

let invoker: ICodeEditor | null = null;

/**
 * Monaco's `onContextMenu` (its own menu is off; it moves the cursor to the click). Text and the keyboard's menu key
 * get gutter's menu; anything else (line numbers, injected text, widgets, the picker's preview) keeps the browser's.
 */
export function onEditorContextMenu(editor: ICodeEditor, e: monaco.editor.IEditorMouseEvent): void {
  const { MouseTargetType } = monaco.editor;
  const target = e.target;
  // injectedText (inline hints, ghost text) is internal to Monaco's target data.
  const onText = target.type === MouseTargetType.CONTENT_TEXT && !(target.detail as { injectedText?: unknown }).injectedText;
  const keyboard = target.type === MouseTargetType.TEXTAREA;
  if (!onText && !keyboard && target.type !== MouseTargetType.CONTENT_EMPTY) return;
  if (locations.open) return;
  e.event.preventDefault();
  const at = { x: e.event.browserEvent.clientX, y: e.event.browserEvent.clientY };
  // A right-click on a card that is not the active one: the editor becomes active once its focus has landed.
  setTimeout(() => {
    if (editor !== editors.activeEditor()) return;
    if (keyboard) openAtCursor(editor);
    else openContextMenu(editor, at);
  });
}

/** Shift+F10 / the menu key: under the cursor. */
export function openAtCursor(editor: ICodeEditor): void {
  if (editor !== editors.activeEditor()) return;
  const position = editor.getPosition();
  const at = position && editor.getScrolledVisiblePosition(position);
  const rect = editor.getDomNode()?.getBoundingClientRect();
  if (!at || !rect) return;
  openContextMenu(editor, { x: rect.left + at.left, y: rect.top + at.top + at.height });
}

function openContextMenu(editor: ICodeEditor, at: { x: number; y: number }): void {
  invoker = editor;
  contextMenu.model = menuModel(actionContext(), settings.vimKeys);
  contextMenu.x = at.x;
  contextMenu.y = at.y;
  contextMenu.open = true;
}

export function closeContextMenu(opts: { refocus?: boolean } = {}): void {
  if (!contextMenu.open) return;
  contextMenu.open = false;
  if (opts.refocus ?? true) invoker?.focus();
  invoker = null;
}

/** Back in the editor first: the actions read its cursor and selection, and those that open a UI take focus from it. */
export function runMenuItem(id: ActionId): void {
  const editor = invoker;
  closeContextMenu();
  runFrom(editor, id);
}
