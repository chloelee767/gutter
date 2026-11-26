// Keyboard support for the result tree of Monaco's peek widget (peek definition / references from the context menu).
// The standalone build ships the tree without the workbench's list commands, so arrows and Enter do nothing there.
import { monaco } from './monaco';
import { navigateToUri } from './navigation';

interface TreeLike {
  /** The wrapped tree: focus moves live there. */
  tree?: { focusNext(n?: number, loop?: boolean, browserEvent?: UIEvent): void; focusPrevious(n?: number, loop?: boolean, browserEvent?: UIEvent): void };
  getFocus(): unknown[];
  setSelection(elements: unknown[], browserEvent?: UIEvent): void;
  reveal?(element: unknown): void;
  expand?(element: unknown): unknown;
  toggleCollapsed?(element: unknown): unknown;
}

interface ReferencesController extends monaco.editor.IEditorContribution {
  closeWidget?(focusEditor?: boolean): void;
  _widget?: { _tree?: TreeLike };
}

function treeFor(node: Element): { tree: TreeLike; controller: ReferencesController } | null {
  for (const editor of monaco.editor.getEditors()) {
    if (!editor.getContainerDomNode().contains(node)) continue;
    const controller = editor.getContribution<ReferencesController>('editor.contrib.referencesController');
    const tree = controller?._widget?._tree;
    if (controller && tree?.tree && typeof tree.tree.focusNext === 'function') return { tree, controller };
  }
  return null;
}

/** A file row groups its references (`children`); a reference row has a range. */
const isFileRow = (element: unknown) => Array.isArray((element as { children?: unknown }).children);

/**
 * Natively the arrows only move a faint focus ring and Enter only previews. Here the selection follows the focus
 * (the preview shows it) and file rows open as they are reached. `preserveFocus` / `pinned` are what the tree's
 * opener reads from a keyboard event: this is a preview.
 */
function step(tree: TreeLike, e: KeyboardEvent, direction: 1 | -1): void {
  if (direction === 1) tree.tree!.focusNext(1, false, e);
  else tree.tree!.focusPrevious(1, false, e);
  const focused = tree.getFocus();
  if (focused.length === 0) return;
  if (isFileRow(focused[0])) void tree.expand?.(focused[0]);
  tree.reveal?.(focused[0]);
  tree.setSelection(focused, Object.assign(e, { preserveFocus: true, pinned: false }));
}

/**
 * Enter goes to the reference and closes the peek. Not through the tree's own "open": for a peek that keeps the
 * widget open on the target, and our navigation shows the target in the same editor.
 */
function open(tree: TreeLike, controller: ReferencesController): void {
  const focused = tree.getFocus()[0] as { uri?: monaco.Uri; range?: monaco.IRange } | undefined;
  if (!focused) return;
  if (isFileRow(focused)) {
    void tree.toggleCollapsed?.(focused);
    return;
  }
  if (!focused.uri || !focused.range) return;
  const { uri, range } = focused;
  controller.closeWidget?.(false);
  navigateToUri(uri, { lineNumber: range.startLineNumber, column: range.startColumn });
}

/** true = consumed. */
export function handlePeekKey(e: KeyboardEvent): boolean {
  if (e.metaKey || e.altKey || e.ctrlKey) return false;
  const node = e.target instanceof Element ? e.target.closest('.reference-zone-widget .ref-tree') : null;
  if (!node) return false;
  const found = treeFor(node);
  if (!found) return false;
  const { tree, controller } = found;
  try {
    switch (e.key) {
      case 'ArrowDown':
      case 'j':
        step(tree, e, 1);
        return true;
      case 'ArrowUp':
      case 'k':
        step(tree, e, -1);
        return true;
      case 'Enter':
        open(tree, controller);
        return true;
      case 'q':
        controller.closeWidget?.(true);
        return true;
      default:
        return false;
    }
  } catch (err) {
    console.warn('peek keyboard navigation failed:', err);
    return false;
  }
}
