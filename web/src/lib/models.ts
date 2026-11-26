// Monaco model registry: one model per file side, reused across visits.
//   head side / any on-disk file: file://<abs path>   (exactly what language servers return)
//   base side:                    gutter-base://<reviewId>/<repo-relative path>
// Tracks the disk hash each head model was loaded from and whether it has unsaved edits.
import { baseEditorOptions, monaco } from './monaco';
import { settings } from './settings.svelte';
import { SAME_TEXT, textOffsets, type TextOffsets } from './textoffsets';
import { blocksTyping, isVimEditor, onVimModeChange, vim } from './vim/mode.svelte';
import { workspace } from './workspace.svelte';

export const BASE_SCHEME = 'gutter-base';

export interface ModelEntry {
  model: monaco.editor.ITextModel;
  role: 'head' | 'base';
  absPath: string | null; // head only
  diskHash: string | null; // hash of the content last loaded from / saved to disk
  savedVersion: number; // model.getAlternativeVersionId() at last load/save
  /** Between the disk content and the model at `savedVersion`; null if they could not be matched. */
  diskOffsets: TextOffsets | null;
  editable: boolean;
  lastUsed: number;
}

const entries = new Map<string, ModelEntry>();
const MAX_IDLE_MODELS = 150;

/** Hook for lsp.ts: called (cheaply, synchronously) on every user edit of a head model. */
export const modelHooks = {
  onUserEdit: (_entry: ModelEntry) => {},
};

let suppressHooks = 0;

export function headUri(absPath: string): monaco.Uri {
  return monaco.Uri.file(absPath);
}

export function baseUri(reviewId: string, path: string): monaco.Uri {
  return monaco.Uri.from({ scheme: BASE_SCHEME, authority: reviewId, path: '/' + path });
}

export function getEntry(uri: monaco.Uri | string): ModelEntry | undefined {
  return entries.get(typeof uri === 'string' ? uri : uri.toString());
}

export function isDirty(entry: ModelEntry): boolean {
  return !entry.model.isDisposed() && entry.model.getAlternativeVersionId() !== entry.savedVersion;
}

function syncDirtyFlag(entry: ModelEntry): void {
  const key = entry.model.uri.toString();
  const dirty = isDirty(entry);
  if (dirty && !workspace.dirty[key]) workspace.dirty[key] = true;
  else if (!dirty && workspace.dirty[key]) {
    delete workspace.dirty[key];
    delete workspace.diskChanged[key];
  }
}

let extensionMap: Map<string, string> | null = null;

function languageFromPath(path: string): string {
  if (!extensionMap) {
    extensionMap = new Map();
    for (const lang of monaco.languages.getLanguages()) {
      for (const ext of lang.extensions ?? []) extensionMap.set(ext.toLowerCase(), lang.id);
      for (const name of lang.filenames ?? []) extensionMap.set(name.toLowerCase(), lang.id);
    }
  }
  const base = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (extensionMap.has(base)) return extensionMap.get(base)!;
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? (extensionMap.get(base.slice(dot)) ?? 'plaintext') : 'plaintext';
}

/** Monaco language for a file: the server's guess when Monaco knows it, else by extension. */
export function languageFor(path: string, serverLanguage?: string | null): string {
  if (serverLanguage && serverLanguage !== 'plaintext' && monaco.languages.getLanguages().some((l) => l.id === serverLanguage)) {
    return serverLanguage;
  }
  return languageFromPath(path);
}

function create(uri: monaco.Uri, content: string, languageId: string, role: ModelEntry['role'], absPath: string | null, diskHash: string | null, editable: boolean): ModelEntry {
  const model = monaco.editor.createModel(content, languageId, uri);
  const entry: ModelEntry = {
    model,
    role,
    absPath,
    diskHash,
    savedVersion: model.getAlternativeVersionId(),
    diskOffsets: textOffsets(content, model.getValue()),
    editable,
    lastUsed: Date.now(),
  };
  entries.set(uri.toString(), entry);
  model.onDidChangeContent(() => {
    syncDirtyFlag(entry);
    if (suppressHooks === 0 && entry.role === 'head') modelHooks.onUserEdit(entry);
  });
  model.onWillDispose(() => {
    entries.delete(uri.toString());
    delete workspace.dirty[uri.toString()];
  });
  collectIdleModels();
  return entry;
}

/** Replace a model's text (disk reload), keeping each editor's scroll/cursor where possible. */
export function replaceContent(entry: ModelEntry, content: string, diskHash: string | null): void {
  const model = entry.model;
  entry.diskHash = diskHash;
  if (model.getValue() !== content) {
    const showing = monaco.editor.getEditors().filter((e) => e.getModel() === model);
    const states = showing.map((e) => e.saveViewState());
    suppressHooks++;
    try {
      model.setValue(content);
    } finally {
      suppressHooks--;
    }
    showing.forEach((e, i) => {
      const s = states[i];
      if (s) e.restoreViewState(s);
    });
  }
  entry.savedVersion = model.getAlternativeVersionId();
  entry.diskOffsets = textOffsets(content, model.getValue());
  syncDirtyFlag(entry);
  delete workspace.diskChanged[model.uri.toString()];
}

/** `version`: the alternative version id whose content was saved (edits made during the save stay dirty). */
export function markSaved(entry: ModelEntry, diskHash: string, version = entry.model.getAlternativeVersionId()): void {
  entry.diskHash = diskHash;
  entry.savedVersion = version;
  entry.diskOffsets = SAME_TEXT;
  syncDirtyFlag(entry);
  delete workspace.diskChanged[entry.model.uri.toString()];
}

/**
 * Head model for an on-disk file. An existing clean model whose disk hash changed is reloaded in place;
 * a dirty one is left alone and flagged as changed on disk.
 */
export function ensureHeadModel(absPath: string, content: string, diskHash: string | null, languageId: string, editable: boolean): ModelEntry {
  const uri = headUri(absPath);
  const existing = getEntry(uri);
  if (existing && !existing.model.isDisposed()) {
    existing.lastUsed = Date.now();
    existing.editable = editable;
    if (diskHash !== null && existing.diskHash !== diskHash) {
      if (isDirty(existing)) workspace.diskChanged[uri.toString()] = true;
      else replaceContent(existing, content, diskHash);
    }
    if (existing.model.getLanguageId() !== languageId && languageId !== 'plaintext') {
      monaco.editor.setModelLanguage(existing.model, languageId);
    }
    return existing;
  }
  return create(uri, content, languageId, 'head', absPath, diskHash, editable);
}

export function ensureBaseModel(reviewId: string, path: string, content: string, hash: string | null, languageId: string): ModelEntry {
  const uri = baseUri(reviewId, path);
  const existing = getEntry(uri);
  if (existing && !existing.model.isDisposed()) {
    existing.lastUsed = Date.now();
    if (existing.diskHash !== hash) replaceContent(existing, content, hash);
    return existing;
  }
  return create(uri, content, languageId, 'base', null, hash, false);
}

/** Empty model used as the missing side (kept per language so tokenization matches). */
export function emptyModel(languageId: string): monaco.editor.ITextModel {
  const uri = monaco.Uri.from({ scheme: 'gutter-empty', path: '/' + languageId });
  return monaco.editor.getModel(uri) ?? monaco.editor.createModel('', languageId, uri);
}

function modelsInEditors(): Set<monaco.editor.ITextModel> {
  const used = new Set<monaco.editor.ITextModel>();
  for (const e of monaco.editor.getEditors()) {
    const m = e.getModel();
    if (m) used.add(m);
  }
  return used;
}

/** Dispose least recently used models that are not shown and have no unsaved edits. */
export function collectIdleModels(): void {
  if (entries.size <= MAX_IDLE_MODELS) return;
  const used = modelsInEditors();
  const idle = [...entries.values()].filter((e) => !used.has(e.model) && !isDirty(e)).sort((a, b) => a.lastUsed - b.lastUsed);
  const excess = entries.size - MAX_IDLE_MODELS;
  for (const e of idle.slice(0, excess)) e.model.dispose();
}

/** Drop a clean, unshown model so the next use refetches it (disk changed). Returns false if kept. */
export function dropIfIdle(uri: monaco.Uri): boolean {
  const entry = getEntry(uri);
  if (!entry) return true;
  if (isDirty(entry) || modelsInEditors().has(entry.model)) return false;
  entry.model.dispose();
  return true;
}

const alwaysReadOnly = new WeakMap<monaco.editor.ICodeEditor, string>();

/** Editors that never take edits whatever their model allows (all-files view, reference previews). */
export function forceReadOnly(editor: monaco.editor.ICodeEditor, message: string): void {
  alwaysReadOnly.set(editor, message);
  applyEditability(editor);
}

const NORMAL_MODE_MESSAGE = 'NORMAL mode -- press i to edit';
const PEEK_READ_ONLY_MESSAGE = 'Read-only preview while vim keys are on -- open the file to edit';

// Every editor showing one of our models follows the model's editability -- including Monaco's peek
// previews, which would otherwise let you type into GOROOT or a read-only PR checkout.
export function applyEditability(editor: monaco.editor.ICodeEditor): void {
  const forced = alwaysReadOnly.get(editor);
  if (forced !== undefined) {
    editor.updateOptions({ readOnly: true, readOnlyMessage: { value: forced }, cursorStyle: 'line' });
    return;
  }
  const model = editor.getModel();
  if (!model) return;
  const entry = getEntry(model.uri);
  if (!entry && model.uri.scheme !== 'gutter-empty') return;
  const editable = entry?.editable ?? false;
  const blocked = blocksTyping(editor);
  const vimEditor = isVimEditor(editor);
  editor.updateOptions({
    readOnly: !editable || blocked,
    readOnlyMessage: editable && blocked ? { value: vimEditor ? NORMAL_MODE_MESSAGE : PEEK_READ_ONLY_MESSAGE } : baseEditorOptions().readOnlyMessage,
    cursorStyle: settings.vimKeys && vimEditor && vim.mode !== 'insert' ? 'block' : 'line',
  });
}

monaco.editor.onDidCreateEditor((editor) => {
  editor.onDidChangeModel(() => applyEditability(editor));
  applyEditability(editor);
});

onVimModeChange(() => monaco.editor.getEditors().forEach(applyEditability));

export function allEntries(): ModelEntry[] {
  return [...entries.values()];
}

export function hasDirtyModels(): boolean {
  return Object.keys(workspace.dirty).length > 0;
}
