// Monaco language feature providers backed by POST /api/reviews/:id/lsp.
//
// Providers are registered once for every language and dispatch on the model URI:
//   file://...      head side / on-disk files: sent to the language server as is
//   gutter-base://  old side: positions are mapped to the head side through the diff (unchanged lines only)
// Cross-file results get models created first (GET /api/fs) so the locations picker can preview them.
import type { LspResponse, LspStatus } from '../../../src/shared/types';
import { REASONS } from './actiontable';
import { api } from './api';
import { mapColumn, mapNewToOld, mapOldToNew, type LineChange } from './linemap';
import { BASE_SCHEME, ensureHeadModel, languageFor, modelHooks, type ModelEntry } from './models';
import { monaco } from './monaco';
import { SEMANTIC_LEGEND, remapSemanticTokens } from './semtokens';
import { app } from './state.svelte';
import { pushToastThrottled } from './toasts.svelte';
import { workspace } from './workspace.svelte';

type ITextModel = monaco.editor.ITextModel;
type CancellationToken = monaco.CancellationToken;

// ---------- LSP wire types (subset) ----------

interface LspPosition {
  line: number;
  character: number;
}
interface LspRange {
  start: LspPosition;
  end: LspPosition;
}
interface LspLocation {
  uri: string;
  range: LspRange;
}
interface LspLocationLink {
  originSelectionRange?: LspRange;
  targetUri: string;
  targetRange: LspRange;
  targetSelectionRange: LspRange;
}
type LspMarkedString = string | { language: string; value: string };
interface LspHover {
  contents: LspMarkedString | LspMarkedString[] | { kind: 'markdown' | 'plaintext'; value: string };
  range?: LspRange;
}
interface LspDocumentSymbol {
  name: string;
  detail?: string;
  kind: number;
  tags?: number[];
  range: LspRange;
  selectionRange: LspRange;
  children?: LspDocumentSymbol[];
}
interface LspSymbolInformation {
  name: string;
  kind: number;
  tags?: number[];
  containerName?: string;
  location: { uri: string; range?: LspRange };
}

// ---------- status ----------

const OLD_SIDE_NOTICE = REASONS.oldSide;

const semanticChange = new monaco.Emitter<void>();

function statusKey(s: LspStatus): string {
  return `${s.languageId}\0${s.root}`;
}

export function setLspStatuses(list: LspStatus[]): void {
  const hadLegend = new Set(workspace.lsp.filter((s) => s.semanticTokensLegend && s.state === 'ready').map(statusKey));
  workspace.lsp = list;
  if (list.some((s) => s.semanticTokensLegend && s.state === 'ready' && !hadLegend.has(statusKey(s)))) semanticChange.fire();
}

export function updateLspStatus(status: LspStatus): void {
  const list = workspace.lsp.filter((s) => statusKey(s) !== statusKey(status));
  list.push(status);
  list.sort((a, b) => a.languageId.localeCompare(b.languageId));
  setLspStatuses(list);
  if (status.state === 'ready' || status.state === 'indexing') unavailableUntil.delete(status.languageId);
}

let statusFetch: Promise<void> | null = null;

export function fetchLspStatus(): Promise<void> {
  const id = app.review?.id;
  if (!id) return Promise.resolve();
  statusFetch ??= api
    .lspStatus(id)
    .then(setLspStatuses)
    .catch(() => {})
    .finally(() => {
      statusFetch = null;
    });
  return statusFetch;
}

// Monaco language id -> LSP config keys (LspStatus.languageId) that may serve it.
const LANGUAGE_ALIASES: Record<string, string[]> = {
  typescript: ['typescript', 'javascript'],
  javascript: ['typescript', 'javascript'],
  c: ['cpp', 'c'],
  cpp: ['cpp', 'c'],
};

export function statusForLanguage(languageId: string | null): LspStatus | null {
  if (!languageId) return null;
  const candidates = LANGUAGE_ALIASES[languageId] ?? [languageId];
  for (const id of candidates) {
    const s = workspace.lsp.find((st) => st.languageId === id);
    if (s) return s;
  }
  return null;
}

// Languages the server said it cannot serve, to avoid hammering it on every hover.
const unavailableUntil = new Map<string, number>();

// ---------- base-side mapping ----------

export interface BaseLink {
  modified(): ITextModel | null;
  lineChanges(): LineChange[] | null;
}

const baseLinks = new Map<string, BaseLink>();

/** Called by the diff view while it shows `base` against a head model. */
export function linkBaseModel(base: ITextModel, link: BaseLink): monaco.IDisposable {
  const key = base.uri.toString();
  baseLinks.set(key, link);
  return { dispose: () => baseLinks.get(key) === link && baseLinks.delete(key) };
}

interface Target {
  model: ITextModel; // head-side model the request is about
  position: monaco.IPosition;
  /** Maps a head-side range back to the requesting (base) model; identity for head models. */
  back(range: monaco.IRange): monaco.IRange | null;
}

function identityTarget(model: ITextModel, position: monaco.IPosition): Target {
  return { model, position, back: (r) => r };
}

/** A language server request at `position` has a target: always on the new side, on unchanged lines of the old side. */
export function canResolveTarget(model: ITextModel, position: monaco.IPosition): boolean {
  return resolveTarget(model, position, false) !== null;
}

/** Where a request at `position` is made on the head side; null on a changed line of the old side. */
export function mapOriginToHead(model: ITextModel, position: monaco.IPosition): { uri: string; position: monaco.IPosition } | null {
  const t = resolveTarget(model, position, false);
  return t ? { uri: t.model.uri.toString(), position: t.position } : null;
}

/** The head-side model an editor's model stands for: itself, or for an old-side model the head of its diff. */
export function headUriOf(model: ITextModel): string | null {
  if (model.uri.scheme === 'file') return model.uri.toString();
  return baseLinks.get(model.uri.toString())?.modified()?.uri.toString() ?? null;
}

function resolveTarget(model: ITextModel, position: monaco.IPosition, explicit: boolean): Target | null {
  if (model.uri.scheme === 'file') return identityTarget(model, position);
  if (model.uri.scheme !== BASE_SCHEME) return null;
  const link = baseLinks.get(model.uri.toString());
  const head = link?.modified();
  const changes = link?.lineChanges();
  if (!link || !head || !changes) {
    if (explicit) pushToastThrottled(OLD_SIDE_NOTICE);
    return null;
  }
  const newLine = mapOldToNew(position.lineNumber, changes);
  const column =
    newLine === null || newLine > head.getLineCount()
      ? null
      : mapColumn(position.column, model.getLineContent(position.lineNumber), head.getLineContent(newLine));
  if (newLine === null || column === null) {
    if (explicit) pushToastThrottled(OLD_SIDE_NOTICE);
    return null;
  }
  const base = model;
  return {
    model: head,
    position: { lineNumber: newLine, column },
    back(range) {
      if (range.startLineNumber !== range.endLineNumber) return null;
      const oldLine = mapNewToOld(range.startLineNumber, link.lineChanges() ?? []);
      if (oldLine === null || oldLine > base.getLineCount()) return null;
      const newText = head.getLineContent(range.startLineNumber);
      const oldText = base.getLineContent(oldLine);
      const start = mapColumn(range.startColumn, newText, oldText);
      const end = mapColumn(range.endColumn, newText, oldText);
      if (start === null || end === null) return null;
      return { startLineNumber: oldLine, startColumn: start, endLineNumber: oldLine, endColumn: end };
    },
  };
}

// ---------- request plumbing ----------

function lspUri(model: ITextModel): string {
  return model.uri.toString();
}

function toLspPosition(p: monaco.IPosition): LspPosition {
  return { line: p.lineNumber - 1, character: p.column - 1 };
}

/** Server URIs are Node pathToFileURL() strings; normalize file URIs the way models are created. */
export function normalizeUri(raw: string): monaco.Uri {
  const uri = monaco.Uri.parse(raw);
  return uri.scheme === 'file' ? monaco.Uri.file(uri.fsPath) : uri;
}

function toRange(r: LspRange): monaco.IRange {
  return {
    startLineNumber: r.start.line + 1,
    startColumn: r.start.character + 1,
    endLineNumber: r.end.line + 1,
    endColumn: r.end.character + 1,
  };
}

function noticeFor(unavailable: NonNullable<LspResponse['unavailable']>, languageId: string): string {
  const name = statusForLanguage(languageId)?.serverName ?? languageId;
  if (unavailable.state === 'indexing' || unavailable.state === 'starting') {
    return `${name} is ${unavailable.state === 'starting' ? 'starting' : 'still indexing'}${unavailable.message ? ` (${unavailable.message})` : ''} -- try again in a moment`;
  }
  return unavailable.message || REASONS.noServer;
}

interface CallOptions<T> {
  explicit: boolean;
  languageId: string;
  /** What a null result means when the server did answer (locations: none found); default null = no answer. */
  answeredNull?: T;
}

async function call<T>(method: string, params: unknown, token: CancellationToken | null, opts: CallOptions<T>): Promise<T | null> {
  const reviewId = app.review?.id;
  if (!reviewId) return null;
  const blockedUntil = unavailableUntil.get(opts.languageId);
  if (blockedUntil && blockedUntil > Date.now() && !opts.explicit) return null;

  const controller = new AbortController();
  const sub = token?.onCancellationRequested(() => controller.abort());
  try {
    const uri = (params as { textDocument?: { uri?: string } } | null)?.textDocument?.uri;
    if (uri) await flushSync(uri);
    if (controller.signal.aborted) return null;
    const res = await api.lsp(reviewId, { method, params }, { signal: controller.signal });
    if (res.unavailable) {
      if (res.unavailable.state === 'unavailable' || res.unavailable.state === 'error') {
        unavailableUntil.set(opts.languageId, Date.now() + 60_000);
      }
      if (opts.explicit) pushToastThrottled(noticeFor(res.unavailable, opts.languageId), 'info', 4000);
      return null;
    }
    unavailableUntil.delete(opts.languageId);
    return (res.result ?? opts.answeredNull ?? null) as T | null;
  } catch (err) {
    if (controller.signal.aborted) return null;
    if (opts.explicit) pushToastThrottled(`LSP ${method} failed: ${(err as Error).message}`, 'error', 4000);
    return null;
  } finally {
    sub?.dispose();
  }
}

function positionParams(t: Target) {
  return { textDocument: { uri: lspUri(t.model) }, position: toLspPosition(t.position) };
}

// ---------- cross-file models ----------

const MAX_PREFETCH = 50;
const PREFETCH_CONCURRENCY = 8;
const PREFETCH_MAX_FILE_CHARS = 2 * 1024 * 1024; // bigger files open fine, just without a preview
const PREFETCH_MAX_TOTAL_CHARS = 20 * 1024 * 1024;

/** Create models for result URIs so the picker can preview them. Failures are ignored (best effort). */
export async function ensureModels(uris: monaco.Uri[], token: CancellationToken | null = null): Promise<void> {
  const reviewId = app.review?.id;
  if (!reviewId) return;
  const seen = new Set<string>();
  const missing: monaco.Uri[] = [];
  for (const uri of uris) {
    const key = uri.toString();
    if (seen.has(key) || uri.scheme !== 'file') continue;
    seen.add(key);
    if (!monaco.editor.getModel(uri)) missing.push(uri);
    if (missing.length >= MAX_PREFETCH) break;
  }
  const controller = new AbortController();
  const sub = token?.onCancellationRequested(() => controller.abort());
  let next = 0;
  let totalChars = 0;
  const worker = async () => {
    while (next < missing.length && !controller.signal.aborted && totalChars < PREFETCH_MAX_TOTAL_CHARS) {
      const uri = missing[next++];
      try {
        const file = await api.openFs(reviewId, uri.fsPath, { signal: controller.signal });
        totalChars += file.content.length;
        if (file.tooLarge || file.content.length > PREFETCH_MAX_FILE_CHARS || monaco.editor.getModel(uri)) continue;
        // Create at the result's URI (not file.absPath) so it matches what Monaco looks up.
        ensureHeadModel(uri.fsPath, file.content, file.hash, languageFor(uri.fsPath, file.languageId), file.editable);
      } catch {
        // not readable (or cancelled): the picker shows the location without a preview
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(PREFETCH_CONCURRENCY, missing.length) }, worker));
  } finally {
    sub?.dispose();
  }
}

type MonacoDefinition = monaco.languages.Location[] | monaco.languages.LocationLink[];

async function toMonacoLocations(result: unknown, t: Target, token: CancellationToken | null): Promise<MonacoDefinition | null> {
  if (!result) return null;
  const items = (Array.isArray(result) ? result : [result]) as (LspLocation | LspLocationLink)[];
  if (items.length === 0) return [];
  let out: MonacoDefinition;
  if ('targetUri' in items[0]) {
    out = (items as LspLocationLink[]).map((l) => {
      const link: monaco.languages.LocationLink = {
        uri: normalizeUri(l.targetUri),
        range: toRange(l.targetRange),
        targetSelectionRange: toRange(l.targetSelectionRange),
      };
      const origin = l.originSelectionRange ? t.back(toRange(l.originSelectionRange)) : null;
      if (origin) link.originSelectionRange = origin;
      return link;
    });
  } else {
    out = (items as LspLocation[]).map((l) => ({ uri: normalizeUri(l.uri), range: toRange(l.range) }));
  }
  await ensureModels(out.map((l) => l.uri), token);
  return out;
}

// ---------- hover ----------

function hoverContents(contents: LspHover['contents']): monaco.IMarkdownString[] {
  const list = Array.isArray(contents) ? contents : [contents];
  return list
    .map((c): monaco.IMarkdownString | null => {
      if (typeof c === 'string') return c ? { value: c } : null;
      if ('kind' in c) {
        if (!c.value) return null;
        return c.kind === 'markdown' ? { value: c.value } : { value: '```\n' + c.value + '\n```' };
      }
      return { value: '```' + c.language + '\n' + c.value + '\n```' };
    })
    .filter((c): c is monaco.IMarkdownString => c !== null);
}

// ---------- symbols ----------

function toSymbolKind(lspKind: number): monaco.languages.SymbolKind {
  // LSP SymbolKind is 1-based, Monaco's is 0-based with the same order.
  return Math.max(0, Math.min(25, lspKind - 1)) as monaco.languages.SymbolKind;
}

function toTags(tags: number[] | undefined): monaco.languages.SymbolTag[] {
  return (tags ?? []).includes(1) ? [monaco.languages.SymbolTag.Deprecated] : [];
}

function toDocumentSymbols(result: (LspDocumentSymbol | LspSymbolInformation)[]): monaco.languages.DocumentSymbol[] {
  return result.map((s) => {
    if ('location' in s) {
      const range = s.location.range ? toRange(s.location.range) : { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 };
      return { name: s.name, detail: '', kind: toSymbolKind(s.kind), tags: toTags(s.tags), containerName: s.containerName, range, selectionRange: range };
    }
    return {
      name: s.name,
      detail: s.detail ?? '',
      kind: toSymbolKind(s.kind),
      tags: toTags(s.tags),
      range: toRange(s.range),
      selectionRange: toRange(s.selectionRange),
      children: s.children ? toDocumentSymbols(s.children) : undefined,
    };
  });
}

export async function documentSymbols(model: ITextModel, token: CancellationToken | null = null): Promise<monaco.languages.DocumentSymbol[] | null> {
  if (model.uri.scheme !== 'file') return null;
  const result = await call<(LspDocumentSymbol | LspSymbolInformation)[]>(
    'textDocument/documentSymbol',
    { textDocument: { uri: lspUri(model) } },
    token,
    { explicit: false, languageId: model.getLanguageId() },
  );
  return result ? toDocumentSymbols(result) : null;
}

export interface WorkspaceSymbol {
  name: string;
  kind: monaco.languages.SymbolKind;
  containerName: string;
  uri: monaco.Uri;
  range: monaco.IRange | null;
}

const SERVER_LANGUAGES: Record<string, string> = { go: 'go', typescript: 'typescript', javascript: 'typescript', python: 'python', rust: 'rust', c: 'cpp', cpp: 'cpp', java: 'java' };

/** Built-in LSP config key (LspStatus.languageId) for a Monaco language id, if any. */
export function serverLanguageFor(monacoLanguageId: string | null): string | null {
  return (monacoLanguageId && SERVER_LANGUAGES[monacoLanguageId]) || null;
}

/** Workspace symbols; `languageId` (Monaco id of the current file) also starts that server if needed. */
export async function workspaceSymbols(query: string, languageId: string | null, signal: AbortSignal): Promise<WorkspaceSymbol[] | null> {
  const reviewId = app.review?.id;
  if (!reviewId) return null;
  const serverLanguage = statusForLanguage(languageId)?.languageId ?? (languageId ? SERVER_LANGUAGES[languageId] : undefined);
  const res = await api.lsp(reviewId, { method: 'workspace/symbol', params: { query }, ...(serverLanguage ? { languageId: serverLanguage } : {}) }, { signal });
  if (res.unavailable) {
    pushToastThrottled(noticeFor(res.unavailable, languageId ?? 'workspace'), 'info', 4000);
    return null;
  }
  const list = (res.result ?? []) as LspSymbolInformation[];
  return list.map((s) => ({
    // gopls qualifies names with the package path ("github.com/x/y/pkg.Type.Method"); keep "pkg.Type.Method".
    name: s.name.slice(s.name.lastIndexOf('/') + 1),
    kind: toSymbolKind(s.kind),
    containerName: s.containerName ?? '',
    uri: normalizeUri(s.location.uri),
    range: s.location.range ? toRange(s.location.range) : null,
  }));
}

// ---------- semantic tokens ----------

async function legendFor(languageId: string): Promise<LspStatus['semanticTokensLegend']> {
  let legend = statusForLanguage(languageId)?.semanticTokensLegend ?? null;
  if (!legend) {
    await fetchLspStatus();
    legend = statusForLanguage(languageId)?.semanticTokensLegend ?? null;
  }
  return legend;
}

/** Shaped like Monaco's CancellationError so Monaco does not report it as an unexpected error. */
function tokensUnavailable(): Error {
  const err = new Error('Canceled');
  err.name = 'Canceled';
  return err;
}

async function semanticTokens(model: ITextModel, method: string, params: unknown, token: CancellationToken): Promise<monaco.languages.SemanticTokens | null> {
  if (model.uri.scheme !== 'file') return null;
  const languageId = model.getLanguageId();
  const result = await call<{ data: number[]; resultId?: string }>(method, params, token, { explicit: false, languageId });
  if (!result || !Array.isArray(result.data) || token.isCancellationRequested) return null;
  const legend = await legendFor(languageId);
  if (!legend) return null;
  return { data: remapSemanticTokens(result.data, legend) };
}

// ---------- document sync ----------

// Per URI: a debounced didChange not sent yet, and the last sync request in flight. Requests about a URI wait for
// both (flushSync), so the server never answers against text older than what the user sees.
const pendingChanges = new Map<string, { timer: ReturnType<typeof setTimeout>; send: () => Promise<void> }>();
const inflightSync = new Map<string, Promise<void>>();

function sendSync(uri: string, method: string, params: unknown): Promise<void> {
  const reviewId = app.review?.id;
  if (!reviewId) return Promise.resolve();
  const previous = inflightSync.get(uri) ?? Promise.resolve();
  const request = previous
    .then(() => api.lsp(reviewId, { method, params }))
    .then(
      () => {},
      () => {}, // best effort: the hub falls back to disk content
    );
  inflightSync.set(uri, request);
  void request.then(() => {
    if (inflightSync.get(uri) === request) inflightSync.delete(uri);
  });
  return request;
}

/** Unsaved text above this many characters is not mirrored to the server (each sync posts the whole file). */
const UNSAVED_SYNC_LIMIT = 5 * 1024 * 1024;

/** Debounced mirror of unsaved edits to the language server (also used after a save that raced with typing). */
export function scheduleDidChange(entry: ModelEntry): void {
  if (entry.model.uri.scheme !== 'file' || entry.model.getLanguageId() === 'plaintext') return;
  const key = entry.model.uri.toString();
  const existing = pendingChanges.get(key);
  if (existing) clearTimeout(existing.timer);
  const send = () => {
    pendingChanges.delete(key);
    if (entry.model.isDisposed()) return Promise.resolve();
    if (entry.model.getValueLength() > UNSAVED_SYNC_LIMIT) {
      return sendSync(key, 'gutter/didClose', { uri: key }); // language servers keep seeing the disk version
    }
    return sendSync(key, 'gutter/didChange', { uri: key, text: entry.model.getValue() });
  };
  pendingChanges.set(key, { timer: setTimeout(send, 300), send });
}

/** Send a debounced change now and wait for sync requests about `uri` (before an LSP request on it). */
function flushSync(uri: string): Promise<void> {
  const pending = pendingChanges.get(uri);
  if (pending) {
    clearTimeout(pending.timer);
    return pending.send();
  }
  return inflightSync.get(uri) ?? Promise.resolve();
}

function cancelPending(uri: string): void {
  const pending = pendingChanges.get(uri);
  if (pending) clearTimeout(pending.timer);
  pendingChanges.delete(uri);
}

/** After a successful save: disk now has `text`. */
export function lspDidSave(uri: string, text: string): void {
  cancelPending(uri);
  if (text.length > UNSAVED_SYNC_LIMIT) void sendSync(uri, 'gutter/didClose', { uri });
  else void sendSync(uri, 'gutter/didSave', { uri, text });
}

/** After discarding unsaved edits: the hub should go back to disk content. */
export function lspDidClose(uri: string): void {
  cancelPending(uri);
  void sendSync(uri, 'gutter/didClose', { uri });
}

// ---------- locations ----------

const locationProvider = (method: string) => ({
  async provide(model: ITextModel, position: monaco.IPosition, token: CancellationToken | null, extra?: object) {
    const t = resolveTarget(model, position, true);
    if (!t) return null;
    const result = await call<unknown>(method, { ...positionParams(t), ...extra }, token, {
      explicit: true,
      languageId: model.getLanguageId(),
      answeredNull: [],
    });
    return toMonacoLocations(result, t, token);
  },
});

export type LocationQuery = 'definition' | 'typeDefinition' | 'references' | 'implementations';

const LOCATION_METHODS: Record<LocationQuery, string> = {
  definition: 'textDocument/definition',
  typeDefinition: 'textDocument/typeDefinition',
  references: 'textDocument/references',
  implementations: 'textDocument/implementation',
};

/** Locations for the symbol at `position` (the locations picker); null when the server gave no answer. */
export async function findLocations(query: LocationQuery, model: ITextModel, position: monaco.IPosition): Promise<monaco.languages.Location[] | null> {
  const extra = query === 'references' ? { context: { includeDeclaration: true } } : undefined;
  const found = await locationProvider(LOCATION_METHODS[query]).provide(model, position, null, extra);
  if (!found) return null;
  return found.map((l) => ({ uri: l.uri, range: (l as monaco.languages.LocationLink).targetSelectionRange ?? l.range }));
}

// ---------- registration ----------

let registered = false;

export function registerLspProviders(): void {
  if (registered) return;
  registered = true;
  const selector = '*';
  const langOf = (m: ITextModel) => m.getLanguageId();

  modelHooks.onUserEdit = (entry) => scheduleDidChange(entry);

  monaco.languages.registerHoverProvider(selector, {
    async provideHover(model, position, token) {
      const t = resolveTarget(model, position, false);
      if (!t) return null;
      const hover = await call<LspHover>('textDocument/hover', positionParams(t), token, { explicit: false, languageId: langOf(model) });
      if (!hover || !hover.contents) return null;
      const contents = hoverContents(hover.contents);
      if (contents.length === 0) return null;
      const range = hover.range ? t.back(toRange(hover.range)) : null;
      return range ? { contents, range } : { contents };
    },
  });

  const definition = locationProvider('textDocument/definition');
  monaco.languages.registerDefinitionProvider(selector, { provideDefinition: (m, p, tk) => definition.provide(m, p, tk) });
  const declaration = locationProvider('textDocument/declaration');
  monaco.languages.registerDeclarationProvider(selector, { provideDeclaration: (m, p, tk) => declaration.provide(m, p, tk) });
  const typeDefinition = locationProvider('textDocument/typeDefinition');
  monaco.languages.registerTypeDefinitionProvider(selector, { provideTypeDefinition: (m, p, tk) => typeDefinition.provide(m, p, tk) });
  const implementation = locationProvider('textDocument/implementation');
  monaco.languages.registerImplementationProvider(selector, { provideImplementation: (m, p, tk) => implementation.provide(m, p, tk) });
  const references = locationProvider('textDocument/references');
  monaco.languages.registerReferenceProvider(selector, {
    async provideReferences(model, position, context, token) {
      const locs = await references.provide(model, position, token, { context: { includeDeclaration: context.includeDeclaration } });
      return (locs as monaco.languages.Location[] | null) ?? null;
    },
  });

  monaco.languages.registerDocumentHighlightProvider(selector, {
    async provideDocumentHighlights(model, position, token) {
      const t = resolveTarget(model, position, false);
      if (!t) return null;
      const result = await call<{ range: LspRange; kind?: number }[]>('textDocument/documentHighlight', positionParams(t), token, {
        explicit: false,
        languageId: langOf(model),
      });
      if (!result) return null;
      return result
        .map((h): monaco.languages.DocumentHighlight | null => {
          const range = t.back(toRange(h.range));
          return range ? { range, kind: ((h.kind ?? 1) - 1) as monaco.languages.DocumentHighlightKind } : null;
        })
        .filter((h): h is monaco.languages.DocumentHighlight => h !== null);
    },
  });

  monaco.languages.registerDocumentSymbolProvider(selector, {
    displayName: 'LSP',
    provideDocumentSymbols: (model, token) => documentSymbols(model, token),
  });

  monaco.languages.registerDocumentSemanticTokensProvider(selector, {
    onDidChange: semanticChange.event,
    getLegend: () => SEMANTIC_LEGEND,
    async provideDocumentSemanticTokens(model, _lastResultId, token) {
      if (model.uri.scheme !== 'file') return null;
      const tokens = await semanticTokens(model, 'textDocument/semanticTokens/full', { textDocument: { uri: lspUri(model) } }, token);
      // Monaco treats null as "complete, no tokens" and then never asks the range provider; a rejection means
      // "not available right now" and lets the viewport (range) provider fill in.
      if (!tokens) throw tokensUnavailable();
      return tokens;
    },
    releaseDocumentSemanticTokens() {},
  });

  // Used for the viewport until the full request succeeds, and instead of it when the server refuses
  // full-document tokens (gopls does for files over 100KB, e.g. large generated files).
  monaco.languages.registerDocumentRangeSemanticTokensProvider(selector, {
    onDidChange: semanticChange.event,
    getLegend: () => SEMANTIC_LEGEND,
    provideDocumentRangeSemanticTokens: (model, range, token) =>
      semanticTokens(
        model,
        'textDocument/semanticTokens/range',
        { textDocument: { uri: lspUri(model) }, range: { start: toLspPosition(range.getStartPosition()), end: toLspPosition(range.getEndPosition()) } },
        token,
      ),
  });
}
