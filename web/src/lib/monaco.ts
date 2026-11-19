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

export { monaco };

declare global {
  interface Window {
    MonacoEnvironment?: { getWorker(workerId: string, label: string): Worker };
  }
}

window.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

// ---------- semantic tokens ----------

type Palette = Record<
  'type' | 'variable' | 'constant' | 'builtinConstant' | 'function' | 'keyword' | 'comment' | 'string' | 'number' | 'regexp' | 'operator' | 'label',
  string
>;

const DARK: Palette = {
  type: '4EC9B0',
  variable: '9CDCFE',
  constant: '4FC1FF',
  builtinConstant: '569CD6',
  function: 'DCDCAA',
  keyword: '569CD6',
  comment: '6A9955',
  string: 'CE9178',
  number: 'B5CEA8',
  regexp: 'D16969',
  operator: 'D4D4D4',
  label: 'C8C8C8',
};

const LIGHT: Palette = {
  type: '267F99',
  variable: '001080',
  constant: '0070C1',
  builtinConstant: '0000FF',
  function: '795E26',
  keyword: '0000FF',
  comment: '008000',
  string: 'A31515',
  number: '098658',
  regexp: '811F3F',
  operator: '000000',
  label: '000000',
};

function semanticRules(p: Palette): monaco.editor.ITokenThemeRule[] {
  const rules: monaco.editor.ITokenThemeRule[] = [];
  const add = (token: string, foreground: string) => rules.push({ token, foreground });
  for (const t of ['namespace', 'type', 'class', 'enum', 'interface', 'struct', 'typeParameter']) add(t, p.type);
  for (const t of ['parameter', 'variable', 'property', 'event']) add(t, p.variable);
  add('variable.readonly', p.constant);
  add('property.readonly', p.constant);
  add('enumMember', p.constant);
  add('variable.readonly.defaultLibrary', p.builtinConstant);
  add('variable.defaultLibrary', p.builtinConstant);
  for (const t of ['function', 'method']) add(t, p.function);
  for (const t of ['macro', 'keyword', 'modifier']) add(t, p.keyword);
  add('decorator', p.function);
  add('comment', p.comment);
  add('string', p.string);
  add('number', p.number);
  add('regexp', p.regexp);
  add('operator', p.operator);
  add('label', p.label);
  return rules;
}

monaco.editor.defineTheme('gutter-light', {
  base: 'vs',
  inherit: true,
  rules: semanticRules(LIGHT),
  colors: {
    'editor.background': '#ffffff',
    'editorGutter.background': '#ffffff',
    'editor.lineHighlightBackground': '#f6f7f9',
    'editor.lineHighlightBorder': '#00000000',
    'editorLineNumber.foreground': '#a6abb3',
    'editorLineNumber.activeForeground': '#3f444b',
    'editor.selectionBackground': '#c9dcff',
    'editor.inactiveSelectionBackground': '#e2e9f7',
    'editor.wordHighlightBackground': '#5a8de51f',
    'editor.wordHighlightStrongBackground': '#e5a03a26',
    'editorIndentGuide.background1': '#eceef1',
    'editorIndentGuide.activeBackground1': '#cfd3d9',
    'editorWidget.background': '#f8f8fa',
    'editorWidget.border': '#d9dbe0',
    'menu.background': '#f8f8fa',
    'menu.border': '#d9dbe0',
    'editorHoverWidget.background': '#fbfbfc',
    'editorHoverWidget.border': '#d9dbe0',
    'editorStickyScroll.background': '#ffffff',
    'editorStickyScroll.shadow': '#00000014',
    'diffEditor.insertedLineBackground': '#e6f6ea',
    'diffEditor.insertedTextBackground': '#abe2b9a6',
    'diffEditor.removedLineBackground': '#fcebec',
    'diffEditor.removedTextBackground': '#f5b7bba6',
    'diffEditor.diagonalFill': '#00000012',
    'diffEditor.unchangedRegionBackground': '#f3f4f6',
    'diffEditor.unchangedRegionForeground': '#5b616b',
    'diffEditor.unchangedCodeBackground': '#00000005',
    'diffEditorGutter.insertedLineBackground': '#d2efd9',
    'diffEditorGutter.removedLineBackground': '#f8d7da',
    'peekView.border': '#3b6fe0',
    'peekViewTitle.background': '#f1f4fa',
    'peekViewEditor.background': '#fbfcfe',
    'peekViewEditorGutter.background': '#fbfcfe',
    'peekViewResult.background': '#f6f7f9',
    'peekViewResult.selectionBackground': '#dbe5f9',
    'peekViewEditor.matchHighlightBackground': '#f5d78a80',
    'peekViewResult.matchHighlightBackground': '#f5d78a80',
    'focusBorder': '#3b6fe080',
    'scrollbarSlider.background': '#0000001f',
    'scrollbarSlider.hoverBackground': '#00000033',
    'scrollbarSlider.activeBackground': '#00000047',
    'editorOverviewRuler.border': '#00000000',
  },
});

monaco.editor.defineTheme('gutter-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: semanticRules(DARK),
  colors: {
    'editor.background': '#1b1c1f',
    'editorGutter.background': '#1b1c1f',
    'editor.lineHighlightBackground': '#23252a',
    'editor.lineHighlightBorder': '#00000000',
    'editorLineNumber.foreground': '#5b6068',
    'editorLineNumber.activeForeground': '#c3c7cd',
    'editor.selectionBackground': '#2f4a7a',
    'editor.inactiveSelectionBackground': '#2a3445',
    'editor.wordHighlightBackground': '#6b9cff26',
    'editor.wordHighlightStrongBackground': '#e5a03a2e',
    'editorIndentGuide.background1': '#2a2c31',
    'editorIndentGuide.activeBackground1': '#43464e',
    'editorWidget.background': '#232529',
    'editorWidget.border': '#363940',
    'menu.background': '#232529',
    'menu.border': '#363940',
    'editorHoverWidget.background': '#232529',
    'editorHoverWidget.border': '#363940',
    'editorStickyScroll.background': '#1b1c1f',
    'editorStickyScroll.shadow': '#00000066',
    'diffEditor.insertedLineBackground': '#2ea04318',
    'diffEditor.insertedTextBackground': '#2ea04350',
    'diffEditor.removedLineBackground': '#f8514918',
    'diffEditor.removedTextBackground': '#f8514950',
    'diffEditor.diagonalFill': '#ffffff10',
    'diffEditor.unchangedRegionBackground': '#202226',
    'diffEditor.unchangedRegionForeground': '#a0a5ad',
    'diffEditor.unchangedCodeBackground': '#ffffff04',
    'diffEditorGutter.insertedLineBackground': '#2ea04330',
    'diffEditorGutter.removedLineBackground': '#f8514930',
    'peekView.border': '#6b9cff',
    'peekViewTitle.background': '#22262e',
    'peekViewEditor.background': '#1e2024',
    'peekViewEditorGutter.background': '#1e2024',
    'peekViewResult.background': '#202226',
    'peekViewResult.selectionBackground': '#2f3a50',
    'peekViewEditor.matchHighlightBackground': '#e5a03a40',
    'peekViewResult.matchHighlightBackground': '#e5a03a40',
    'focusBorder': '#6b9cff80',
    'scrollbarSlider.background': '#ffffff1a',
    'scrollbarSlider.hoverBackground': '#ffffff2b',
    'scrollbarSlider.activeBackground': '#ffffff3b',
    'editorOverviewRuler.border': '#00000000',
  },
});

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => monaco.editor.setTheme(darkQuery.matches ? 'gutter-dark' : 'gutter-light');
applyTheme();
darkQuery.addEventListener('change', applyTheme);

// ---------- shared options ----------

export const MONO_FONT = "'SF Mono', SFMono-Regular, Menlo, 'JetBrains Mono', ui-monospace, Consolas, monospace";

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
    gotoLocation: {
      multiple: 'peek',
      multipleDefinitions: 'peek',
      multipleReferences: 'peek',
      multipleImplementations: 'peek',
      multipleTypeDefinitions: 'peek',
      multipleDeclarations: 'peek',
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
    contextmenu: true,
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
