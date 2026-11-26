// The locations picker: references / implementations of the symbol at the cursor as a keyboard-first list with a
// preview, in place of Monaco's peek widget (whose result tree has no keyboard support in the standalone build).
import { findLocations, type LocationQuery } from './lsp';
import { monaco } from './monaco';
import { labelPath } from './paths';
import { app, notify } from './state.svelte';

export interface LocationItem {
  uri: monaco.Uri;
  range: monaco.IRange;
  /** Index of the first item of this file: the list draws a file heading above it. */
  firstOfFile: boolean;
  dir: string;
  name: string;
  inReview: boolean;
  lineText: string | null;
}

const NOUNS: Record<LocationQuery, { one: string; many: string }> = {
  references: { one: 'reference', many: 'references' },
  implementations: { one: 'implementation', many: 'implementations' },
};

class LocationsPicker {
  open = $state(false);
  loading = $state(false);
  query = $state<LocationQuery>('references');
  symbol = $state('');
  items = $state.raw<LocationItem[]>([]);
  index = $state(0);
  origin: monaco.editor.ICodeEditor | null = null;

  get title(): string {
    const noun = NOUNS[this.query];
    if (this.loading) return `Finding ${noun.many}…`;
    return `${this.items.length} ${this.items.length === 1 ? noun.one : noun.many}`;
  }
}

export const locations = new LocationsPicker();

let serial = 0;

function fileRank(uri: monaco.Uri, originUri: string, reviewPaths: Set<string>, headRoot: string): number {
  if (uri.toString() === originUri) return 0;
  return uri.scheme === 'file' && uri.fsPath.startsWith(headRoot) && reviewPaths.has(uri.fsPath.slice(headRoot.length)) ? 1 : 2;
}

function toItems(found: monaco.languages.Location[], origin: monaco.editor.ITextModel): LocationItem[] {
  const review = app.review;
  const headRoot = review ? (review.headRoot.endsWith('/') ? review.headRoot : review.headRoot + '/') : '/';
  const reviewPaths = new Set((review?.files ?? []).filter((f) => f.status !== 'deleted').map((f) => f.path));
  const originUri = origin.uri.toString();
  const order = new Map<string, number>();
  for (const l of found) if (!order.has(l.uri.toString())) order.set(l.uri.toString(), order.size);
  const sorted = [...found].sort((a, b) => {
    const rank = fileRank(a.uri, originUri, reviewPaths, headRoot) - fileRank(b.uri, originUri, reviewPaths, headRoot);
    if (rank !== 0) return rank;
    const file = order.get(a.uri.toString())! - order.get(b.uri.toString())!;
    if (file !== 0) return file;
    return a.range.startLineNumber - b.range.startLineNumber || a.range.startColumn - b.range.startColumn;
  });
  let previous = '';
  return sorted.map((l) => {
    const key = l.uri.toString();
    const label = labelPath(l.uri.fsPath, { headRoot: review?.headRoot, repoRoot: review?.repoRoot });
    const shown = label.prefix ? `${label.prefix}/${label.rest}` : label.rest;
    const slash = shown.lastIndexOf('/');
    const model = monaco.editor.getModel(l.uri);
    const item: LocationItem = {
      uri: l.uri,
      range: l.range,
      firstOfFile: key !== previous,
      dir: slash >= 0 ? shown.slice(0, slash + 1) : '',
      name: shown.slice(slash + 1),
      inReview: fileRank(l.uri, '', reviewPaths, headRoot) === 1,
      lineText: model && l.range.startLineNumber <= model.getLineCount() ? model.getLineContent(l.range.startLineNumber) : null,
    };
    previous = key;
    return item;
  });
}

/** Opens the picker for the symbol at the editor's cursor. */
export async function showLocations(query: LocationQuery, editor: monaco.editor.ICodeEditor): Promise<void> {
  const model = editor.getModel();
  const position = editor.getPosition();
  if (!model || !position) return;
  const run = ++serial;
  locations.origin = editor;
  locations.query = query;
  locations.symbol = model.getWordAtPosition(position)?.word ?? '';
  locations.items = [];
  locations.index = 0;
  locations.loading = true;
  locations.open = true;
  const found = await findLocations(query, model, position);
  if (run !== serial || !locations.open) return;
  locations.loading = false;
  if (!found || found.length === 0) {
    // No answer from the server was already reported by the request (indexing, unavailable, old side).
    if (found) notify(`No ${NOUNS[query].many} found${locations.symbol ? ` for ${locations.symbol}` : ''}`);
    closeLocations();
    return;
  }
  const items = toItems(found, model);
  locations.items = items;
  const here = items.findIndex((item) => item.uri.toString() === model.uri.toString() && monaco.Range.containsPosition(item.range, position));
  // Start on the first result that is not the symbol under the cursor.
  locations.index = here === 0 && items.length > 1 ? 1 : 0;
}

export function closeLocations(opts: { refocus?: boolean } = {}): void {
  serial++;
  locations.open = false;
  locations.loading = false;
  if (opts.refocus ?? true) locations.origin?.focus();
  locations.origin = null;
}

/** The code editor with keyboard focus, if it shows a file a language server can answer for. */
export function focusedCodeEditor(): monaco.editor.ICodeEditor | null {
  return monaco.editor.getEditors().find((e) => e.hasTextFocus()) ?? null;
}
