// Definitions, type definitions, implementations and references, whatever triggers them (keys, vim, palette, Monaco's
// own commands): one result jumps there, several open a keyboard-first list with a preview in place of Monaco's peek.
import { editors } from './editors.svelte';
import { isInReview, rankLocations } from './locationrank';
import { findLocations, headUriOf, mapOriginToHead, type LocationQuery } from './lsp';
import { monaco } from './monaco';
import { jump, navigateToUri } from './navigation';
import { trackOverlayFocusOrCode } from './overlayfocus';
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
  definition: { one: 'definition', many: 'definitions' },
  typeDefinition: { one: 'type definition', many: 'type definitions' },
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

function toItems(found: monaco.languages.Location[], origin: ReturnType<typeof mapOriginToHead>): { items: LocationItem[]; start: number } {
  const review = app.review;
  const headRoot = review?.headRoot ?? '/';
  const reviewPaths = new Set((review?.files ?? []).filter((f) => f.status !== 'deleted').map((f) => f.path));
  const ranked = found.map((l) => ({ uri: l.uri.toString(), path: l.uri.scheme === 'file' ? l.uri.fsPath : null, range: l.range }));
  const { order, start } = rankLocations(ranked, origin, reviewPaths, headRoot);
  let previous = '';
  const items = order.map((i) => {
    const l = found[i];
    const key = ranked[i].uri;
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
      inReview: isInReview(ranked[i].path, reviewPaths, headRoot),
      lineText: model && l.range.startLineNumber <= model.getLineCount() ? model.getLineContent(l.range.startLineNumber) : null,
    };
    previous = key;
    return item;
  });
  return { items, start };
}

/** Where Esc and a backdrop click send focus back to, as for the palette. */
let focusOrigin: ReturnType<typeof trackOverlayFocusOrCode> | null = null;

function openPicker(query: LocationQuery, editor: monaco.editor.ICodeEditor, symbol: string): void {
  locations.origin = editor;
  focusOrigin = trackOverlayFocusOrCode();
  locations.query = query;
  locations.symbol = symbol;
  locations.items = [];
  locations.index = 0;
  locations.loading = true;
  locations.open = true;
}

/**
 * The symbol at the editor's cursor. References open the picker at once (they are always a list); the others ask
 * first and jump straight to a single result. Go to definition on the declaration itself lists its references.
 */
export async function goToLocations(query: LocationQuery, editor: monaco.editor.ICodeEditor): Promise<void> {
  const model = editor.getModel();
  const position = editor.getPosition();
  if (!model || !position) return;
  const run = ++serial;
  const symbol = model.getWordAtPosition(position)?.word ?? '';
  if (query === 'references') openPicker(query, editor, symbol);
  const found = await findLocations(query, model, position);
  if (run !== serial || (query === 'references' && !locations.open)) return;
  // Asked without a modal: a result that comes back after the reader moved on would yank the cursor away.
  if (query !== 'references' && (editor.getModel() !== model || !editor.getPosition()?.equals(position))) return;
  if (!found || found.length === 0) {
    // No answer from the server was already reported by the request (indexing, unavailable, old side).
    if (found) notify(`No ${NOUNS[query].many} found${symbol ? ` for ${symbol}` : ''}`);
    if (query === 'references') closeLocations();
    return;
  }
  const origin = mapOriginToHead(model, position);
  if (found.length === 1 && query !== 'references') {
    const only = found[0];
    const onDeclaration =
      (query === 'definition' || query === 'typeDefinition') &&
      origin !== null &&
      only.uri.toString() === origin.uri &&
      monaco.Range.containsPosition(only.range, origin.position);
    if (onDeclaration) await goToLocations('references', editor);
    else goToLocation(editor, only.uri, only.range);
    return;
  }
  if (query !== 'references') openPicker(query, editor, symbol);
  const { items, start } = toItems(found, origin);
  locations.loading = false;
  locations.items = items;
  locations.index = start;
}

/** The editor next to `origin` (itself, or the head side of its diff) that shows `uri`. */
function editorShowing(uri: string, origin: monaco.editor.ICodeEditor): monaco.editor.ICodeEditor | null {
  const diff = monaco.editor.getDiffEditors().find((d) => d.getOriginalEditor() === origin || d.getModifiedEditor() === origin);
  const candidates = diff ? [origin, diff.getModifiedEditor()] : [origin];
  return candidates.find((e) => e.getModel()?.uri.toString() === uri) ?? null;
}

/** In the file being read, the cursor moves in place (the all-files view stays); false for another file. */
function revealInPlace(origin: monaco.editor.ICodeEditor, uri: monaco.Uri, position: monaco.IPosition): boolean {
  const originModel = origin.getModel();
  const originUri = originModel ? headUriOf(originModel) : null;
  const target = originUri === uri.toString() ? editorShowing(uri.toString(), origin) : null;
  if (target) void jump(() => editors.revealPosition(target, position));
  return !!target;
}

/** Goes to one result: in place in the file being read, else it opens. */
export function goToLocation(origin: monaco.editor.ICodeEditor, uri: monaco.Uri, range: monaco.IRange): void {
  const position = { lineNumber: range.startLineNumber, column: range.startColumn };
  if (!revealInPlace(origin, uri, position)) navigateToUri(uri, position);
}

export function closeLocations(opts: { refocus?: boolean } = {}): void {
  serial++;
  locations.open = false;
  locations.loading = false;
  if (opts.refocus ?? true) focusOrigin?.restore();
  focusOrigin = null;
  locations.origin = null;
}
