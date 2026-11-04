// Main-area editor controller: owns the (reused) Monaco diff editor and plain code editor, loads file
// contents into models, restores view state per file, wires comments + LSP base-side mapping, saves edits.
import { tick } from 'svelte';
import type { FileDiff, FileEntry, OpenedFile, ReviewView } from '../../../src/shared/types';
import { api, ApiRequestError } from './api';
import { attachComments, type AttachOptions, type CommentsAttachment } from './comments';
import { findEntry } from './files';
import { linkBaseModel, lspDidClose, lspDidSave } from './lsp';
import { oldLineToModifiedAnchor } from './linemap';
import {
  dropIfIdle,
  ensureBaseModel,
  ensureHeadModel,
  getEntry,
  headUri,
  isDirty,
  languageFor,
  markSaved,
  replaceContent,
  type ModelEntry,
} from './models';
import { baseEditorOptions, diffEditorOptions, DIFF_SIZE_LIMIT, liveEditorOptions, monaco } from './monaco';
import { settings } from './settings.svelte';
import { app, notify, refreshReview, type Location } from './state.svelte';
import { workspace } from './workspace.svelte';

type ICodeEditor = monaco.editor.ICodeEditor;

const INLINE_BREAKPOINT = 1000;

interface Shown {
  key: string; // view-state key
  loc: Location;
  layout: 'diff' | 'single';
  side: 'old' | 'new'; // single layout: which side is shown
  file: FileDiff | null;
  opened: OpenedFile | null;
  head: ModelEntry | null;
  base: ModelEntry | null;
}

export interface Captured {
  loc: Location;
  viewState: unknown;
}

export interface ShowOptions {
  viewState?: unknown; // restore exactly (history back/forward)
  reload?: boolean; // refetch content even if this file is already shown
  threadId?: string; // reveal this comment thread once shown (carried across redirects)
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function joinPath(root: string, rel: string): string {
  return root.endsWith('/') ? root + rel : `${root}/${rel}`;
}

function relativeToHead(review: ReviewView | null, absPath: string): string | null {
  if (!review) return null;
  const root = review.headRoot.endsWith('/') ? review.headRoot : review.headRoot + '/';
  return absPath.startsWith(root) ? absPath.slice(root.length) : null;
}

let warnedComments = false;

class EditorController {
  private diffHost: HTMLElement | null = null;
  private codeHost: HTMLElement | null = null;
  private diff: monaco.editor.IStandaloneDiffEditor | null = null;
  private code: monaco.editor.IStandaloneCodeEditor | null = null;
  private active: ICodeEditor | null = null;
  private attachments: CommentsAttachment[] = [];
  private perFile: monaco.IDisposable[] = [];
  private viewStates = new Map<string, unknown>();
  private fileCache = new Map<string, { file: FileDiff; baseOid: string | null }>();
  private shown: Shown | null = null;
  private seq = 0;
  private resizeObserver: ResizeObserver | null = null;
  private hostWidth = 0;

  mount(diffHost: HTMLElement, codeHost: HTMLElement): void {
    this.diffHost = diffHost;
    this.codeHost = codeHost;
    this.resizeObserver = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (width > 0) {
        this.hostWidth = width;
        this.applyLayout();
      }
    });
    this.resizeObserver.observe(diffHost.parentElement ?? diffHost);
  }

  unmount(): void {
    this.resizeObserver?.disconnect();
    this.detach();
    this.diff?.dispose();
    this.code?.dispose();
    this.diff = null;
    this.code = null;
    this.shown = null;
  }

  // ---------- editors ----------

  private trackEditor(editor: ICodeEditor): void {
    editor.onDidFocusEditorText(() => {
      this.active = editor;
      this.updateStatus(editor);
    });
    editor.onDidChangeCursorPosition((e) => {
      if (editor === this.active || editor.hasTextFocus()) {
        workspace.cursor = { line: e.position.lineNumber, column: e.position.column };
      }
    });
    editor.onDidChangeModel(() => {
      if (editor === this.active) this.updateStatus(editor);
    });
  }

  private updateStatus(editor: ICodeEditor): void {
    const model = editor.getModel();
    const pos = editor.getPosition();
    workspace.languageId = model?.getLanguageId() ?? null;
    workspace.cursor = pos ? { line: pos.lineNumber, column: pos.column } : null;
  }

  private ensureDiff(): monaco.editor.IStandaloneDiffEditor {
    if (this.diff) return this.diff;
    const inline = this.isInline();
    this.diff = monaco.editor.createDiffEditor(this.diffHost!, diffEditorOptions(!inline));
    workspace.inline = inline;
    app.diffMode = inline ? 'inline' : 'side-by-side';
    this.trackEditor(this.diff.getOriginalEditor());
    this.trackEditor(this.diff.getModifiedEditor());
    this.diff.onDidUpdateDiff(() => {
      if (workspace.inline) for (const a of this.attachments) a.refresh();
    });
    return this.diff;
  }

  private ensureCode(): monaco.editor.IStandaloneCodeEditor {
    if (this.code) return this.code;
    this.code = monaco.editor.create(this.codeHost!, { ...baseEditorOptions(), model: null });
    this.trackEditor(this.code);
    return this.code;
  }

  /** The editor the user works in (for cursor capture, save, palette @-symbols). */
  activeEditor(): ICodeEditor | null {
    if (!this.shown) return null;
    if (this.shown.layout === 'single') return this.code;
    const d = this.diff;
    if (!d) return null;
    if (this.active === d.getOriginalEditor() && !workspace.inline) return this.active;
    return d.getModifiedEditor();
  }

  focus(): void {
    this.activeEditor()?.focus();
  }

  private isInline(): boolean {
    return settings.diffMode === 'inline' || (this.hostWidth > 0 && this.hostWidth < INLINE_BREAKPOINT);
  }

  /** Apply the effective side-by-side/inline layout; re-attach comments when it changes. */
  applyLayout(): void {
    const inline = this.isInline();
    app.diffMode = inline ? 'inline' : 'side-by-side';
    if (!this.diff || inline === workspace.inline) {
      workspace.inline = inline;
      return;
    }
    workspace.inline = inline;
    this.diff.updateOptions({ renderSideBySide: !inline });
    if (this.shown?.layout === 'diff') this.attachForShown();
  }

  applySettings(): void {
    const live = liveEditorOptions();
    this.code?.updateOptions(live);
    if (this.diff) {
      this.diff.updateOptions({
        ...live,
        ignoreTrimWhitespace: settings.ignoreWhitespace,
        hideUnchangedRegions: { enabled: settings.hideUnchanged },
      });
    }
    this.applyLayout();
  }

  // ---------- capture / view state ----------

  private saveViewState(): void {
    const s = this.shown;
    if (!s) return;
    const state = s.layout === 'diff' ? this.diff?.saveViewState() : this.code?.saveViewState();
    if (state) this.viewStates.set(s.key, state);
  }

  capture(): Captured | null {
    const s = this.shown;
    if (!s) return null;
    const editor = this.activeEditor();
    const pos = editor?.getPosition();
    const viewState = s.layout === 'diff' ? this.diff?.saveViewState() : this.code?.saveViewState();
    let loc: Location;
    if (s.loc.kind === 'review-file') {
      const onOld = s.layout === 'diff' ? editor === this.diff?.getOriginalEditor() : s.side === 'old';
      loc = { kind: 'review-file', path: s.loc.path, ...(onOld ? { side: 'old' as const } : {}) };
    } else {
      loc = { kind: 'file', absPath: s.loc.absPath };
    }
    if (pos) {
      loc.line = pos.lineNumber;
      loc.column = pos.column;
    }
    return { loc, viewState };
  }

  // ---------- showing files ----------

  private detach(): void {
    for (const a of this.attachments) {
      try {
        a.dispose();
      } catch (err) {
        console.error(err);
      }
    }
    this.attachments = [];
  }

  private disposePerFile(): void {
    for (const d of this.perFile) d.dispose();
    this.perFile = [];
  }

  private attach(editor: ICodeEditor, opts: AttachOptions): void {
    try {
      this.attachments.push(attachComments(editor, opts));
    } catch (err) {
      if (!warnedComments) console.warn('comments unavailable:', err);
      warnedComments = true;
    }
  }

  private attachForShown(): void {
    this.detach();
    const s = this.shown;
    const review = app.review;
    if (!s || !review) return;
    const head = s.head;
    const headOpts = (path: string): AttachOptions => ({
      path,
      side: 'new',
      contentHash: () => head?.diskHash ?? null,
      isDirty: () => (head ? isDirty(head) : false),
    });
    if (s.layout === 'diff' && s.file && this.diff) {
      const file = s.file;
      const oldPath = file.oldPath ?? file.path;
      if (workspace.inline) {
        const diff = this.diff;
        this.attach(diff.getModifiedEditor(), {
          ...headOpts(file.path),
          mapOldLineToModified: (line) => oldLineToModifiedAnchor(line, diff.getLineChanges() ?? []),
        });
      } else {
        this.attach(this.diff.getOriginalEditor(), {
          path: oldPath,
          side: 'old',
          contentHash: () => s.base?.diskHash ?? file.old.hash,
          isDirty: () => false,
        });
        this.attach(this.diff.getModifiedEditor(), headOpts(file.path));
      }
    } else if (s.layout === 'single' && this.code) {
      if (s.file && s.side === 'old') {
        this.attach(this.code, { path: s.file.oldPath ?? s.file.path, side: 'old', contentHash: () => s.file?.old.hash ?? null, isDirty: () => false });
      } else if (s.file) {
        this.attach(this.code, headOpts(s.file.path));
      } else if (s.opened?.relPath) {
        this.attach(this.code, headOpts(s.opened.relPath));
      }
    }
  }

  private async loadFileDiff(entry: FileEntry, force: boolean): Promise<FileDiff> {
    const review = app.review!;
    const cached = this.fileCache.get(entry.path);
    if (!force && cached && cached.baseOid === review.base.oid && cached.file.new.hash === entry.newHash) return cached.file;
    const file = await api.getFile(review.id, entry.path);
    this.fileCache.set(entry.path, { file, baseOid: review.base.oid });
    return file;
  }

  /** Show a location; resolves when the editor displays it (or a newer show superseded it). */
  async show(loc: Location, opts: ShowOptions = {}): Promise<void> {
    const review = app.review;
    if (!review) return;
    if (loc.kind === 'review-file' && !findEntry(loc.path, review)) {
      // Not part of the diff (e.g. a comment on a file that left the diff): show it from disk.
      return this.show(
        { kind: 'file', absPath: joinPath(review.headRoot, loc.path), line: loc.line, column: loc.column },
        { ...opts, threadId: loc.threadId ?? opts.threadId },
      );
    }
    if (loc.kind === 'file') {
      const rel = relativeToHead(review, loc.absPath);
      const entry = rel ? findEntry(rel, review) : null;
      if (entry && entry.status !== 'deleted' && entry.path === rel) {
        return this.show({ kind: 'review-file', path: rel!, line: loc.line, column: loc.column }, opts);
      }
    }

    const key = loc.kind === 'review-file' ? `r:${loc.path}` : `a:${loc.absPath}`;
    if (!opts.reload && this.shown?.key === key && workspace.view.kind !== 'error') {
      this.shown.loc = loc;
      const threadId = loc.kind === 'review-file' ? loc.threadId : opts.threadId;
      if (loc.line || opts.viewState || threadId) this.reveal(loc, opts, key);
      return;
    }

    const token = ++this.seq;
    this.saveViewState();
    const loadingTimer = setTimeout(() => {
      if (token === this.seq) workspace.view = { kind: 'loading', loc };
    }, 150);
    try {
      if (loc.kind === 'review-file') await this.showReviewFile(loc, token, opts);
      else await this.showFsFile(loc, token, opts);
    } catch (err) {
      if (token !== this.seq) return;
      const notFound = err instanceof ApiRequestError && (err.code === 'NOT_FOUND' || err.code === 'FILE_MISSING');
      workspace.view = { kind: 'error', loc, message: notFound ? `File not found: ${err.message}` : (err as Error).message };
      this.shown = null;
      workspace.currentHeadUri = null;
    } finally {
      clearTimeout(loadingTimer);
    }
  }

  private async showReviewFile(loc: Extract<Location, { kind: 'review-file' }>, token: number, opts: ShowOptions): Promise<void> {
    const review = app.review!;
    const entry = findEntry(loc.path, review)!;
    const file = await this.loadFileDiff(entry, !!opts.reload);
    if (token !== this.seq) return;
    const key = `r:${loc.path}`;
    const language = languageFor(file.path, file.languageId);
    workspace.currentPath = entry.path;

    if (file.binary || file.tooLarge) {
      const size = Math.max(file.old.size, file.new.size);
      workspace.view = {
        kind: 'placeholder',
        loc,
        file,
        title: file.binary ? 'Binary file' : 'File too large to display',
        detail: file.binary ? 'Binary files are not shown.' : `${formatSize(size)} -- over the display limit.`,
      };
      this.clearShown(key, loc, file);
      return;
    }

    const hasOld = file.old.content !== null;
    const hasNew = file.new.content !== null;
    const head = hasNew ? ensureHeadModel(file.absPath, file.new.content!, file.new.hash, language, review.editable) : null;
    const base = hasOld ? ensureBaseModel(review.id, file.oldPath ?? file.path, file.old.content!, file.old.hash, language) : null;
    const tooBigToDiff = file.old.size > DIFF_SIZE_LIMIT || file.new.size > DIFF_SIZE_LIMIT;

    if (hasOld && hasNew && !tooBigToDiff) {
      workspace.view = { kind: 'diff', loc, file, notice: null };
      this.shown = { key, loc, layout: 'diff', side: 'new', file, opened: null, head, base };
      workspace.currentHeadUri = head!.model.uri.toString();
      await tick();
      if (token !== this.seq) return;
      const diff = this.ensureDiff();
      this.disposePerFile();
      const current = diff.getModel();
      if (current?.original !== base!.model || current?.modified !== head!.model) {
        diff.setModel({ original: base!.model, modified: head!.model });
      }
      diff.getModifiedEditor().updateOptions({ readOnly: !head!.editable });
      this.perFile.push(linkBaseModel(base!.model, { modified: () => head!.model, lineChanges: () => diff.getLineChanges() }));
      this.attachForShown();
      this.reveal(loc, opts, key);
      return;
    }

    let side: 'old' | 'new' = hasNew ? 'new' : 'old';
    if (loc.side === 'old' && hasOld && !hasNew) side = 'old';
    const notice = !hasOld
      ? null
      : !hasNew
        ? null
        : `Diff skipped: file larger than ${formatSize(DIFF_SIZE_LIMIT)}. Showing the new version only.`;
    const entryShown = side === 'new' ? head! : base!;
    workspace.view = { kind: 'single', loc, file, opened: null, side, notice };
    this.shown = { key, loc, layout: 'single', side, file, opened: null, head: side === 'new' ? head : null, base: side === 'old' ? base : null };
    workspace.currentHeadUri = side === 'new' ? head!.model.uri.toString() : null;
    await tick();
    if (token !== this.seq) return;
    const code = this.ensureCode();
    this.disposePerFile();
    if (code.getModel() !== entryShown.model) code.setModel(entryShown.model);
    code.updateOptions({ readOnly: !entryShown.editable });
    this.attachForShown();
    this.reveal(loc, opts, key);
  }

  private async showFsFile(loc: Extract<Location, { kind: 'file' }>, token: number, opts: ShowOptions): Promise<void> {
    const review = app.review!;
    const existing = getEntry(headUri(loc.absPath));
    let opened: OpenedFile;
    let entry: ModelEntry;
    if (existing && !opts.reload && !existing.model.isDisposed()) {
      // Model prefetched for a peek widget (or visited before): reuse it, but fetch metadata for the breadcrumb.
      entry = existing;
      opened = {
        absPath: loc.absPath,
        relPath: relativeToHead(review, loc.absPath),
        inReview: false,
        content: '',
        hash: existing.diskHash ?? '',
        languageId: existing.model.getLanguageId(),
        editable: existing.editable,
        tooLarge: false,
      };
    } else {
      opened = await api.openFs(review.id, loc.absPath);
      if (token !== this.seq) return;
      if (opened.tooLarge) {
        workspace.view = { kind: 'placeholder', loc, file: null, title: 'File too large to display', detail: loc.absPath };
        this.clearShown(`a:${loc.absPath}`, loc, null);
        return;
      }
      entry = ensureHeadModel(loc.absPath, opened.content, opened.hash, languageFor(loc.absPath, opened.languageId), opened.editable);
      opened = { ...opened, content: '' }; // don't keep a second copy of big files in state
    }
    const key = `a:${loc.absPath}`;
    workspace.currentPath = null;
    workspace.view = { kind: 'single', loc, file: null, opened, side: 'new', notice: null };
    this.shown = { key, loc, layout: 'single', side: 'new', file: null, opened, head: entry, base: null };
    workspace.currentHeadUri = entry.model.uri.toString();
    await tick();
    if (token !== this.seq) return;
    const code = this.ensureCode();
    this.disposePerFile();
    if (code.getModel() !== entry.model) code.setModel(entry.model);
    code.updateOptions({ readOnly: !entry.editable });
    this.attachForShown();
    this.reveal(loc, opts, key);
  }

  private clearShown(key: string, loc: Location, file: FileDiff | null): void {
    this.detach();
    this.disposePerFile();
    this.shown = { key, loc, layout: 'single', side: 'new', file, opened: null, head: null, base: null };
    workspace.currentHeadUri = null;
  }

  /**
   * Position the editor: an explicit view state (history) wins, then the location's line, then the view state
   * remembered for this file. On reload, the current view is kept (models were updated in place).
   */
  private reveal(loc: Location, opts: ShowOptions, key: string): void {
    const s = this.shown;
    if (!s) return;
    const editor =
      s.layout === 'diff' && this.diff
        ? loc.kind === 'review-file' && loc.side === 'old' && !workspace.inline
          ? this.diff.getOriginalEditor()
          : this.diff.getModifiedEditor()
        : this.code;
    if (!editor) return;
    (s.layout === 'diff' ? this.diff : this.code)?.layout();
    const restore = (state: unknown) => {
      if (s.layout === 'diff') this.diff?.restoreViewState(state as monaco.editor.IDiffEditorViewState);
      else this.code?.restoreViewState(state as monaco.editor.ICodeEditorViewState);
    };
    const remembered = this.viewStates.get(key);
    if (opts.viewState) {
      restore(opts.viewState);
    } else if (opts.reload) {
      // keep the current view
    } else if (loc.line) {
      const model = editor.getModel();
      const line = Math.min(loc.line, model?.getLineCount() ?? loc.line);
      const pos = { lineNumber: line, column: loc.column ?? 1 };
      editor.setPosition(pos);
      editor.revealPositionInCenterIfOutsideViewport(pos, monaco.editor.ScrollType.Immediate);
    } else if (remembered) {
      restore(remembered);
    } else if (s.layout === 'single') {
      editor.setScrollTop(0);
    }
    this.active = editor;
    this.updateStatus(editor);
    const threadId = (loc.kind === 'review-file' ? loc.threadId : undefined) ?? opts.threadId;
    if (threadId) {
      const id = threadId;
      // Zones render asynchronously after attach; retry briefly.
      const tryReveal = (attempt: number) => {
        if (this.attachments.some((a) => a.revealThread(id))) return;
        if (attempt < 10) setTimeout(() => tryReveal(attempt + 1), 50);
      };
      tryReveal(0);
    } else if (!document.activeElement || document.activeElement === document.body || editor.getContainerDomNode().contains(document.activeElement)) {
      editor.focus();
    }
  }

  // ---------- external changes ----------

  /** After a review refetch: invalidate changed files and reload the shown one in place. */
  async onReviewChanged(view: ReviewView, previous: ReviewView | null): Promise<void> {
    const baseChanged = !!previous && previous.base.oid !== view.base.oid;
    for (const [path, cached] of this.fileCache) {
      const entry = view.files.find((f) => f.path === path);
      if (!entry || baseChanged || cached.file.new.hash !== entry.newHash) this.fileCache.delete(path);
    }
    const s = this.shown;
    if (!s || s.loc.kind !== 'review-file' || !s.file) return;
    const entry = findEntry(s.loc.path, view);
    if (!entry) {
      // Left the diff (committed, reverted): the shown diff is against a stale base, so show the file as it
      // is now, at the same line. Unsaved edits keep the current view.
      if (s.head && isDirty(s.head)) return;
      const line = this.activeEditor()?.getPosition()?.lineNumber;
      await this.show({ ...s.loc, side: undefined, line });
      return;
    }
    if (baseChanged || entry.newHash !== s.file.new.hash || entry.status !== s.file.status) {
      await this.show(s.loc, { reload: true });
    }
  }

  /** Disk changes reported by SSE for files outside the diff (paths relative to the head root). */
  async onFilesChanged(paths: string[]): Promise<void> {
    const review = app.review;
    if (!review) return;
    for (const rel of paths) {
      const uri = headUri(joinPath(review.headRoot, rel));
      const entry = getEntry(uri);
      if (!entry) continue;
      const isShownFs = this.shown?.loc.kind === 'file' && this.shown.head === entry;
      if (isShownFs) {
        if (isDirty(entry)) {
          workspace.diskChanged[uri.toString()] = true;
          continue;
        }
        try {
          const opened = await api.openFs(review.id, entry.absPath!);
          if (opened.hash !== entry.diskHash) {
            replaceContent(entry, opened.content, opened.hash);
            for (const a of this.attachments) a.refresh();
          }
        } catch {
          // deleted or unreadable: keep the last content
        }
      } else if (!findEntry(rel, review)) {
        dropIfIdle(uri);
      }
    }
  }

  // ---------- saving ----------

  private relPathOf(entry: ModelEntry): string | null {
    const s = this.shown;
    if (s?.head === entry) {
      if (s.file) return s.file.path;
      if (s.opened?.relPath) return s.opened.relPath;
    }
    return entry.absPath ? relativeToHead(app.review, entry.absPath) : null;
  }

  async save(): Promise<void> {
    const review = app.review;
    const uri = workspace.currentHeadUri;
    const entry = uri ? getEntry(uri) : undefined;
    if (!review || !entry) return;
    if (!entry.editable) {
      notify('This file is read-only here');
      return;
    }
    if (!isDirty(entry)) return;
    const path = this.relPathOf(entry);
    if (!path) {
      notify('Only files under the working tree can be saved', 'error');
      return;
    }
    await this.writeFile(entry, path, entry.diskHash ?? '');
  }

  private async writeFile(entry: ModelEntry, path: string, baseHash: string): Promise<void> {
    const review = app.review!;
    const version = entry.model.getAlternativeVersionId();
    const content = entry.model.getValue();
    workspace.saving = true;
    try {
      const { hash } = await api.saveFile(review.id, path, content, baseHash);
      markSaved(entry, hash, version);
      this.fileCache.delete(path);
      if (this.shown?.file && this.shown.head === entry) {
        this.shown.file = { ...this.shown.file, new: { content: null, hash, size: content.length } };
      }
      lspDidSave(entry.model.uri.toString(), content);
      for (const a of this.attachments) a.refresh();
      void refreshReview().catch(() => {});
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        workspace.conflict = { uri: entry.model.uri.toString(), path };
      } else {
        notify(`Save failed: ${(err as Error).message}`, 'error');
      }
    } finally {
      workspace.saving = false;
    }
  }

  private async fetchDisk(path: string, entry: ModelEntry): Promise<{ content: string | null; hash: string | null }> {
    const review = app.review!;
    if (findEntry(path, review)) {
      const file = await api.getFile(review.id, path);
      this.fileCache.set(path, { file, baseOid: review.base.oid });
      return { content: file.new.content, hash: file.new.hash };
    }
    const opened = await api.openFs(review.id, entry.absPath!);
    return { content: opened.content, hash: opened.hash };
  }

  /** Conflict / changed-on-disk: discard unsaved edits and load the disk version. */
  async reloadFromDisk(uri: string): Promise<void> {
    const entry = getEntry(uri);
    if (!entry) return;
    const path = this.relPathOf(entry);
    try {
      const disk = path ? await this.fetchDisk(path, entry) : null;
      if (!disk || disk.content === null) {
        notify('The file no longer exists on disk', 'error');
        return;
      }
      replaceContent(entry, disk.content, disk.hash);
      lspDidClose(uri);
      for (const a of this.attachments) a.refresh();
      void refreshReview().catch(() => {});
    } catch (err) {
      notify(`Reload failed: ${(err as Error).message}`, 'error');
    }
  }

  /** Conflict: write our content over whatever is on disk now. */
  async overwrite(uri: string): Promise<void> {
    const entry = getEntry(uri);
    if (!entry) return;
    const path = this.relPathOf(entry);
    if (!path) return;
    try {
      const disk = await this.fetchDisk(path, entry);
      await this.writeFile(entry, path, disk.hash ?? '');
    } catch (err) {
      notify(`Save failed: ${(err as Error).message}`, 'error');
    }
  }

  /** Keep the user's edits after a disk change (the next save will report a conflict). */
  keepMine(uri: string): void {
    delete workspace.diskChanged[uri];
  }

  // ---------- diff navigation ----------

  goToChange(direction: 'next' | 'previous'): boolean {
    if (this.shown?.layout !== 'diff' || !this.diff) return false;
    this.diff.goToDiff(direction);
    return true;
  }

  hasEditorFocus(): boolean {
    return !!(this.diff?.getOriginalEditor().hasTextFocus() || this.diff?.getModifiedEditor().hasTextFocus() || this.code?.hasTextFocus());
  }

  /** True when keyboard focus is in one of our editors and it cannot be typed into (base side, PRs, deps). */
  focusedEditorIsReadOnly(): boolean {
    const focused = [this.diff?.getOriginalEditor(), this.diff?.getModifiedEditor(), this.code].find((e) => e?.hasTextFocus());
    return !!focused?.getOption(monaco.editor.EditorOption.readOnly);
  }

  /** Model behind the active editor (palette @-symbols, go to line). */
  activeModel(): monaco.editor.ITextModel | null {
    return this.activeEditor()?.getModel() ?? null;
  }

  revealLine(line: number): void {
    const editor = this.activeEditor();
    if (!editor) return;
    const pos = { lineNumber: line, column: 1 };
    editor.setPosition(pos);
    editor.revealPositionInCenter(pos, monaco.editor.ScrollType.Immediate);
    editor.focus();
  }
}

export const editors = new EditorController();

// Debug/automation handle (browser console, E2E agents): window.gutter.editors.activeEditor() etc.
(window as unknown as { gutter: unknown }).gutter = { editors, monaco, workspace, app };
