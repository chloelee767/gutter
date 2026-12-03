// Monaco's own ways into its navigation UIs run gutter's equivalent instead (the locations picker, the palette):
// - its command ids (its keybindings such as Alt+F12 or F1, its context menu): registering an id again makes ours
//   the one Monaco's command service runs;
// - Mod+click: Monaco's link gesture keeps its underline, but the jump itself is gutter's go to definition.
import { openPalette } from './actions';
import type { ActionId } from './actiontable';
import { runAction } from './commands';
import { editors } from './editors.svelte';
import { locations } from './locations.svelte';
import { monaco } from './monaco';

const OVERRIDES: Record<string, ActionId | (() => void)> = {
  'editor.action.revealDefinition': 'definition',
  'editor.action.revealDefinitionAside': 'definition',
  'editor.action.peekDefinition': 'definition',
  'editor.action.revealDeclaration': 'definition',
  'editor.action.peekDeclaration': 'definition',
  'editor.action.goToTypeDefinition': 'type-definition',
  'editor.action.peekTypeDefinition': 'type-definition',
  'editor.action.goToReferences': 'references',
  'editor.action.referenceSearch.trigger': 'references',
  'editor.action.goToImplementation': 'implementations',
  'editor.action.peekImplementation': 'implementations',
  'editor.action.quickOutline': 'symbol-in-file',
  'editor.action.quickCommand': () => openPalette('>'),
};

/**
 * Actions run on the active editor, which follows focus among the review's editors. Another editor invoking one
 * (the picker's preview, with the active editor waiting behind the picker) is ignored rather than acting there.
 */
function runFrom(invoker: monaco.editor.ICodeEditor | null, run: ActionId | (() => void)): void {
  if (locations.open || (invoker && invoker !== editors.activeEditor())) return;
  if (typeof run === 'function') run();
  else runAction(run);
}

interface LinkGesture extends monaco.editor.IEditorContribution {
  gotoDefinition(position: monaco.IPosition, openToSide: boolean): Promise<unknown>;
}

const LINK_GESTURE = 'editor.contrib.gotodefinitionatposition';

/** Patches a private method (see monaco-internals.d.ts). Without it, Mod+click falls back to Monaco's own jump. */
function routeModClick(editor: monaco.editor.ICodeEditor): monaco.IDisposable {
  const gesture = editor.getContribution<LinkGesture>(LINK_GESTURE);
  if (!gesture) return { dispose: () => {} };
  const original = gesture.gotoDefinition;
  if (typeof original !== 'function') {
    console.warn(`Monaco's ${LINK_GESTURE} has no gotoDefinition: Mod+click uses Monaco's own go to definition`);
    return { dispose: () => {} };
  }
  gesture.gotoDefinition = async (position) => {
    editor.setPosition(position);
    runFrom(editor, 'definition');
  };
  return { dispose: () => (gesture.gotoDefinition = original) };
}

export function installEditorCommands(): monaco.IDisposable {
  const textFocused = () => monaco.editor.getEditors().find((e) => e.hasTextFocus()) ?? null;
  const registered = Object.entries(OVERRIDES).map(([id, run]) => monaco.editor.registerCommand(id, () => runFrom(textFocused(), run)));
  monaco.editor.getEditors().forEach(routeModClick);
  // Contributions are created after the editor is announced.
  const created = monaco.editor.onDidCreateEditor((editor) => queueMicrotask(() => routeModClick(editor)));
  return { dispose: () => [...registered, created].forEach((d) => d.dispose()) };
}
