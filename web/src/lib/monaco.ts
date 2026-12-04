// The only place that configures Monaco: bundle entry points, workers, themes and shared editor options.
//
// We load the editor core + all editor contributions + Monarch syntax definitions, but NOT Monaco's built-in
// TS/CSS/HTML/JSON language services: language intelligence comes from real language servers via lsp.ts, and the
// in-browser services would show bogus diagnostics (they cannot see the rest of the project).
import * as monaco from 'monaco-editor/editor';
import 'monaco-editor/internal/common/workers';
import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/definitions/register.all';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { settings } from './settings.svelte';
import { DARK_THEME, LIGHT_THEME, MONO_FONT } from './monacotheme';

export { monaco, MONO_FONT };

declare global {
  interface Window {
    MonacoEnvironment?: { getWorker(workerId: string, label: string): Worker };
  }
}

window.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

monaco.editor.defineTheme('gutter-light', LIGHT_THEME);
monaco.editor.defineTheme('gutter-dark', DARK_THEME);

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => monaco.editor.setTheme(darkQuery.matches ? 'gutter-dark' : 'gutter-light');
applyTheme();
darkQuery.addEventListener('change', applyTheme);

// ---------- shared options ----------

/** Above this size (either side) we skip diff computation and show the new side only. */
export const DIFF_SIZE_LIMIT = 5 * 1024 * 1024;

export function baseEditorOptions(): monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions {
  return {
    automaticLayout: true,
    fontFamily: MONO_FONT,
    fontSize: settings.fontSize,
    lineHeight: Math.round(settings.fontSize * 1.55),
    fontLigatures: false,
    minimap: { enabled: settings.minimap, renderCharacters: false, scale: 1 },
    scrollBeyondLastLine: false,
    renderWhitespace: 'selection',
    glyphMargin: true,
    folding: true,
    showFoldingControls: 'mouseover',
    lineNumbersMinChars: 4,
    lineDecorationsWidth: 6,
    wordWrap: settings.wordWrap ? 'on' : 'off',
    'semanticHighlighting.enabled': settings.semanticHighlighting,
    stickyScroll: { enabled: true, maxLineCount: 4 },
    definitionLinkOpensInPeek: false,
    // gutter's own commands replace Monaco's (editorcommands.ts); any Monaco path left over jumps instead of peeking.
    gotoLocation: {
      multiple: 'goto',
      multipleDefinitions: 'goto',
      multipleReferences: 'goto',
      multipleImplementations: 'goto',
      multipleTypeDefinitions: 'goto',
      multipleDeclarations: 'goto',
    },
    hover: { enabled: 'on', delay: 350, sticky: true, above: false },
    occurrencesHighlight: 'singleFile',
    fixedOverflowWidgets: true,
    renderLineHighlight: 'line',
    renderLineHighlightOnlyWhenFocus: true,
    smoothScrolling: false,
    mouseWheelZoom: false,
    padding: { top: 6, bottom: 6 },
    scrollbar: { verticalScrollbarSize: 12, horizontalScrollbarSize: 12, useShadows: false, alwaysConsumeMouseWheel: false },
    overviewRulerBorder: false,
    unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: true },
    quickSuggestions: false,
    suggestOnTriggerCharacters: false,
    wordBasedSuggestions: 'off',
    parameterHints: { enabled: false },
    codeLens: false,
    lightbulb: { enabled: monaco.editor.ShowLightbulbIconMode.Off },
    inlayHints: { enabled: 'off' },
    links: true,
    contextmenu: false, // gutter's own menu (contextmenu.svelte.ts)
    largeFileOptimizations: true,
    maxTokenizationLineLength: 4000,
    stopRenderingLineAfter: 10000,
    readOnlyMessage: { value: 'This file is read-only here (base side, or not under an editable working tree).' },
    tabSize: 4,
    detectIndentation: true,
  };
}

export function diffEditorOptions(renderSideBySide: boolean): monaco.editor.IStandaloneDiffEditorConstructionOptions {
  return {
    ...baseEditorOptions(),
    renderSideBySide,
    useInlineViewWhenSpaceIsLimited: false, // the shell decides (it must know the mode to place comment zones)
    hideUnchangedRegions: { enabled: settings.hideUnchanged, contextLineCount: 3, minimumLineCount: 5, revealLineCount: 20 },
    ignoreTrimWhitespace: settings.ignoreWhitespace,
    maxComputationTime: 5000,
    maxFileSize: 50,
    originalEditable: false,
    renderMarginRevertIcon: false,
    renderGutterMenu: false, // its revert action would silently edit the working tree
    renderOverviewRuler: true,
    renderIndicators: true,
    enableSplitViewResizing: true,
    diffAlgorithm: 'advanced',
    experimental: { showMoves: true },
    diffCodeLens: false,
  };
}

/** Options that follow settings, applied to live editors when settings change. */
export function liveEditorOptions(): monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions {
  const base = baseEditorOptions();
  return {
    fontSize: base.fontSize,
    lineHeight: base.lineHeight,
    minimap: base.minimap,
    wordWrap: base.wordWrap,
    'semanticHighlighting.enabled': base['semanticHighlighting.enabled'],
  };
}
