// Monaco's private API that gutter relies on (pinned to monaco-editor 0.57; monacointernals.test.ts checks the
// methods still exist). Each use is guarded and falls back to Monaco's own behaviour or to a no-op:
// - editorcommands.ts: registers Monaco's internal command ids again (editor.action.revealDefinition, ...,
//   editor.action.showContextMenu), and patches
//   `gotoDefinition` of the editor.contrib.gotodefinitionatposition contribution (Mod+click).
// - unchanged.ts: the diff widget's `collapseAllUnchangedRegions` and `_diffModel` (unchanged regions,
//   `ensureOriginalLineIsVisible` / `ensureModifiedLineIsVisible`).
// - vim/search.ts: the editor.contrib.findController state and the find widget's DOM classes.
// - vim/dispatch.ts: editor.contrib.contentHover's `isHoverVisible`.
// - contextmenu.svelte.ts: a mouse target's `detail.injectedText` (not in monaco.d.ts).
// Focus and key routing also read Monaco's stable DOM class names (.monaco-editor, .view-zones, .overlayWidgets, ...).

// Monaco internals used by tests to get the text a model holds for a file, without a DOM-backed editor.
declare module 'monaco-editor/editor/common/model/pieceTreeTextBuffer/pieceTreeTextBufferBuilder' {
  export class PieceTreeTextBufferBuilder {
    acceptChunk(chunk: string): void;
    finish(normalizeEOL?: boolean): {
      create(defaultEOL: number): { textBuffer: { getLinesContent(): string[]; getEOL(): string } };
    };
  }
}
