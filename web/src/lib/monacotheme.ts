// Monaco themes. Monaco only accepts #rgb / #rrggbb / #rrggbbaa colours (anything else renders red), so it cannot
// read the CSS variables in app.css. THEME_TOKENS mirrors the tokens it needs as hex; monacotheme.test.ts keeps the
// mirror equal to app.css. Pure data, no Monaco import, so the test runs in node.
import type { editor } from 'monaco-editor/editor';

type TokenName = '--bg' | '--bg-elev' | '--bg-active' | '--border-strong' | '--text' | '--accent' | '--danger';

export const THEME_TOKENS: Record<'light' | 'dark', Record<TokenName, string>> = {
  light: {
    '--bg': '#ffffff',
    '--bg-elev': '#f7f7f8',
    '--bg-active': '#e1e7f5',
    '--border-strong': '#cfd0d6',
    '--text': '#1f2328',
    '--accent': '#2f6be0',
    '--danger': '#cf222e',
  },
  dark: {
    '--bg': '#1b1c1f',
    '--bg-elev': '#202125',
    '--bg-active': '#2c3547',
    '--border-strong': '#3c3f47',
    '--text': '#e2e4e8',
    '--accent': '#6b9cff',
    '--danger': '#f47067',
  },
};

export const MONO_FONT = "'SF Mono', SFMono-Regular, Menlo, 'JetBrains Mono', ui-monospace, Consolas, monospace";

/** The share of --text in app.css's translucent --bg-hover. */
export const BG_HOVER_MIX = 0.06;

/** `color-mix(in srgb, fg pct%, bg)` as opaque hex, for tokens app.css defines as a translucent mix. */
export function mixHex(fg: string, bg: string, pct: number): string {
  const channel = (hex: string, i: number) => parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16);
  return (
    '#' +
    [0, 1, 2]
      .map((i) => Math.round(channel(fg, i) * pct + channel(bg, i) * (1 - pct)))
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
  );
}

type Palette = Record<
  'type' | 'variable' | 'constant' | 'builtinConstant' | 'function' | 'keyword' | 'comment' | 'string' | 'number' | 'regexp' | 'operator' | 'label',
  string
>;

const DARK_TOKENS: Palette = {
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

const LIGHT_TOKENS: Palette = {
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

function semanticRules(p: Palette): editor.ITokenThemeRule[] {
  const rules: editor.ITokenThemeRule[] = [];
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

/** Widget, menu and list colours (hover, find, suggest, the code action list), shared by both themes. */
function chromeColors(t: Record<TokenName, string>): Record<string, string> {
  const hover = mixHex(t['--text'], t['--bg-elev'], BG_HOVER_MIX); // --bg-hover on a popover
  return {
    'editorWidget.background': t['--bg-elev'],
    'editorWidget.border': t['--border-strong'],
    'widget.border': t['--border-strong'], // the find widget's border
    'errorForeground': t['--danger'], // find "No results"
    'inputValidation.errorBorder': t['--danger'],
    'editorHoverWidget.background': t['--bg-elev'],
    'editorHoverWidget.border': t['--border-strong'],
    'editorSuggestWidget.background': t['--bg-elev'],
    'editorSuggestWidget.border': t['--border-strong'],
    'menu.background': t['--bg-elev'],
    'menu.border': t['--border-strong'],
    'menu.foreground': t['--text'],
    'menu.selectionBackground': t['--bg-active'],
    'menu.selectionForeground': t['--text'],
    'input.background': t['--bg'],
    'input.border': t['--border-strong'],
    'input.foreground': t['--text'],
    'inputOption.activeBorder': t['--accent'],
    'focusBorder': t['--accent'] + '80',
    'list.focusOutline': t['--accent'] + '80',
    'list.hoverBackground': hover,
    'list.activeSelectionBackground': t['--bg-active'],
    'list.activeSelectionForeground': t['--text'],
    'list.inactiveSelectionBackground': t['--bg-active'],
    'list.focusBackground': t['--bg-active'],
    'list.focusForeground': t['--text'],
  };
}

export const LIGHT_THEME: editor.IStandaloneThemeData = {
  base: 'vs',
  inherit: true,
  rules: semanticRules(LIGHT_TOKENS),
  colors: {
    'editor.background': THEME_TOKENS.light['--bg'],
    'editorGutter.background': THEME_TOKENS.light['--bg'],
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
    'editorStickyScroll.background': THEME_TOKENS.light['--bg'],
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
    'scrollbarSlider.background': '#0000001f',
    'scrollbarSlider.hoverBackground': '#00000033',
    'scrollbarSlider.activeBackground': '#00000047',
    'editorOverviewRuler.border': '#00000000',
    ...chromeColors(THEME_TOKENS.light),
  },
};

export const DARK_THEME: editor.IStandaloneThemeData = {
  base: 'vs-dark',
  inherit: true,
  rules: semanticRules(DARK_TOKENS),
  colors: {
    'editor.background': THEME_TOKENS.dark['--bg'],
    'editorGutter.background': THEME_TOKENS.dark['--bg'],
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
    'editorStickyScroll.background': THEME_TOKENS.dark['--bg'],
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
    'scrollbarSlider.background': '#ffffff1a',
    'scrollbarSlider.hoverBackground': '#ffffff2b',
    'scrollbarSlider.activeBackground': '#ffffff3b',
    'editorOverviewRuler.border': '#00000000',
    ...chromeColors(THEME_TOKENS.dark),
  },
};
