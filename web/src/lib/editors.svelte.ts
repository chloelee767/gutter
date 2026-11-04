// Main-area editor controller: owns the (reused) Monaco diff editor and plain code editor, loads file
// contents into models, restores view state per file, wires comments + LSP base-side mapping, saves edits.
import { tick } from 'svelte';
import type { FileDiff, FileEntry, OpenedFile, ReviewView } from '../../../src/shared/types';
import { api, ApiRequestError } from './api';
import { attachComments, type AttachOptions, type CommentsAttachment } from './comments';
import { findEntry } from './files';
import { linkBaseModel, lspDidClose, lspDidSave, scheduleDidChange } from './lsp';
import { oldLineToModifiedAnchor } from './linemap';
import {
  allEntries,
  baseUri,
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
import { workspace, type MainView } from './workspace.svelte';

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

/** FileDiff without file contents (contents live in the models; '' marks a present side). */
function stripContent(file: FileDiff): FileDiff {
  const strip = (side: FileDiff['old']) => ({ ...side, content: side.content === null ? null : '' });
  return { ...file, old: strip(file.old), new: strip(file.new) };
}

const FILE_CACHE_MAX = 1000;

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
  private fileCache = new Map<string, { file: FileDiff; baseOid: string | null }>(); // metadata only
  private shown: Shown | null = null;
  private shownView: MainView | null = null; // workspace.view for `shown` (restored when a load is cancelled)
  private seq = 0;
  private loading: { token: number; loc: Location } | null = null;
  private saveChains = new Map<ModelEntry, Promise<void>>();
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
      // Only the old->new mapping changed: keep threads where unsaved edits moved them.
      if (workspace.inline) for (const a of this.attachments) a.refresh({ force: false });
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

  /**
   * Current file + position. `expected`: the location history thinks is shown; returns null while another file
   * is loading or when the editor shows something else (so a history entry never gets another file's position).
   */
  capture(expected?: Location): Captured | null {
    const s = this.shown;
    if (!s || this.loading) return null;
    if (expected && this.keyOf(this.resolve(expected).loc) !== s.key) return null;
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

  /** Cached metadata is only usable while the models still hold exactly that content. */
  private cachedFileDiff(entry: FileEntry): FileDiff | null {
    const review = app.review!;
    const cached = this.fileCache.get(entry.path);
    if (!cached || cached.baseOid !== review.base.oid || cached.file.new.hash !== entry.newHash) return null;
    const file = cached.file;
    if (file.new.content !== null && getEntry(headUri(file.absPath))?.diskHash !== file.new.hash) return null;
    if (file.old.content !== null && getEntry(baseUri(review.id, file.oldPath ?? file.path))?.diskHash !== file.old.hash) return null;
    return file;
  }

  private cacheFileDiff(file: FileDiff, baseOid: string | null): void {
    this.fileCache.delete(file.path);
    this.fileCache.set(file.path, { file: stripContent(file), baseOid });
    if (this.fileCache.size > FILE_CACHE_MAX) this.fileCache.delete(this.fileCache.keys().next().value!);
  }

  private async loadFileDiff(entry: FileEntry, force: boolean): Promise<FileDiff> {
    const review = app.review!;
    const cached = force ? null : this.cachedFileDiff(entry);
    if (cached) return cached;
    const file = await api.getFile(review.id, entry.path);
    this.cacheFileDiff(file, review.base.oid);
    return file;
  }

  /** Redirects: a review path not in the diff opens from disk; an on-disk file that is in the diff opens as its diff. */
  private resolve(loc: Location, opts: ShowOptions = {}): { loc: Location; opts: ShowOptions } {
    const review = app.review;
    if (!review) return { loc, opts };
    if (loc.kind === 'review-file' && !findEntry(loc.path, review)) {
      return {
        loc: { kind: 'file', absPath: joinPath(review.headRoot, loc.path), line: loc.line, column: loc.column },
        opts: { ...opts, threadId: loc.threadId ?? opts.threadId },
      };
    }
    if (loc.kind === 'file') {
      const rel = relativeToHead(review, loc.absPath);
      const entry = rel ? findEntry(rel, review) : null;
      if (entry && entry.status !== 'deleted' && entry.path === rel) {
        return { loc: { kind: 'review-file', path: rel!, line: loc.line, column: loc.column }, opts };
      }
    }
    return { loc, opts };
  }

  private keyOf(loc: Location): string {
    return loc.kind === 'review-file' ? `r:${loc.path}` : `a:${loc.absPath}`;
  }

  /** Show a location; resolves when the editor displays it (or a newer show superseded it). */
  async show(requested: Location, requestedOpts: ShowOptions = {}): Promise<void> {
    if (!app.review) return;
    const { loc, opts } = this.resolve(requested, requestedOpts);
    const key = this.keyOf(loc);
    workspace.currentPath = loc.kind === 'review-file' ? loc.path : null;

    if (!opts.reload && this.shown?.key === key && workspace.view.kind !== 'error') {
      // Back to the file on screen: cancel any load started meanwhile (it would win otherwise).
      const interrupted = this.loading !== null || workspace.view.kind === 'loading';
      this.seq++;
      this.loading = null;
      // The cancelled load may already have switched the view (loading, or the other file's header).
      if (interrupted && this.shownView) workspace.view = this.shownView;
      workspace.currentHeadUri = this.shown.head?.model.uri.toString() ?? null;
      this.shown.loc = loc;
      const threadId = loc.kind === 'review-file' ? loc.threadId : opts.threadId;
      if (loc.line || opts.viewState || threadId) this.reveal(loc, opts, key);
      return;
    }

    const token = ++this.seq;
    this.loading = { token, loc };
    this.saveViewState();
    // Background reloads keep the editor on screen (no loading overlay).
    const loadingTimer = opts.reload
      ? undefined
      : setTimeout(() => {
          if (token === this.seq) workspace.view = { kind: 'loading', loc };
        }, 150);
    try {
      if (loc.kind === 'review-file') await this.showReviewFile(loc, token, opts);
      else await this.showFsFile(loc, token, opts);
    } catch (err) {
      if (token !== this.seq) return;
      const notFound = err instanceof ApiRequestError && (err.code === 'NOT_FOUND' || err.code === 'FILE_MISSING');
      workspace.view = { kind: 'error', loc, message: notFound ? `File not found: ${err.message}` : (err as Error).message };
      this.detach();
      this.shown = null;
      this.shownView = null;
      workspace.currentHeadUri = null;
    } finally {
      clearTimeout(loadingTimer);
      if (this.loading?.token === token) this.loading = null;
    }
  }

  /** Install `shown` after the editor host is visible; keeps comment zones when only content was reloaded. */
  private commit(next: Shown, view: MainView, reload: boolean): void {
    const prev = this.shown;
    this.shown = next;
    this.shownView = view;
    workspace.currentHeadUri = next.head?.model.uri.toString() ?? null;
    const sameModels = reload && prev && prev.key === next.key && prev.layout === next.layout && prev.head === next.head && prev.base === next.base && prev.side === next.side;
    if (sameModels) {
      // Background reload (disk change): keep zones, open composers and focus.
      prev.file = next.file;
      prev.opened = next.opened;
      prev.loc = next.loc;
      this.shown = prev;
      for (const a of this.attachments) a.refresh();
    } else {
      this.attachForShown();
    }
  }

  private async showReviewFile(loc: Extract<Location, { kind: 'review-file' }>, token: number, opts: ShowOptions): Promise<void> {
    const review = app.review!;
    const entry = findEntry(loc.path, review)!;
    const fetched = await this.loadFileDiff(entry, !!opts.reload);
    if (token !== this.seq) return;
    const key = `r:${loc.path}`;
    const language = languageFor(fetched.path, fetched.languageId);
    const file = stripContent(fetched);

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
      this.shownView = workspace.view;
      return;
    }

    const hasOld = file.old.content !== null;
    let hasNew = file.new.content !== null;
    let notice: string | null = null;
    let head = hasNew ? ensureHeadModel(fetched.absPath, fetched.new.content!, fetched.new.hash, language, review.editable) : null;
    const base = hasOld ? ensureBaseModel(review.id, file.oldPath ?? file.path, fetched.old.content!, fetched.old.hash, language) : null;
    const orphan = !hasNew ? getEntry(headUri(file.absPath)) : undefined;
    if (orphan && isDirty(orphan)) {
      // Deleted on disk while edited here: keep the edits reachable (saving recreates the file).
      head = orphan;
      hasNew = true;
      workspace.diskChanged[orphan.model.uri.toString()] = true;
      notice = 'This file was deleted on disk. Your unsaved edits are kept; saving recreates the file.';
    }
    const tooBigToDiff = file.old.size > DIFF_SIZE_LIMIT || file.new.size > DIFF_SIZE_LIMIT;

    if (hasOld && hasNew && !tooBigToDiff && !orphan) {
      const view: MainView = { kind: 'diff', loc, file, notice: null };
      workspace.view = view;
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
      this.commit({ key, loc, layout: 'diff', side: 'new', file, opened: null, head, base }, view, !!opts.reload);
      this.reveal(loc, opts, key);
      return;
    }

    const side: 'old' | 'new' = hasNew ? 'new' : 'old';
    if (!notice && hasOld && hasNew) notice = `Diff skipped: file larger than ${formatSize(DIFF_SIZE_LIMIT)}. Showing the new version only.`;
    const entryShown = side === 'new' ? head! : base!;
    const view: MainView = { kind: 'single', loc, file, opened: null, side, notice };
    workspace.view = view;
    await tick();
    if (token !== this.seq) return;
    const code = this.ensureCode();
    this.disposePerFile();
    if (code.getModel() !== entryShown.model) code.setModel(entryShown.model);
    code.updateOptions({ readOnly: !entryShown.editable });
    this.commit({ key, loc, layout: 'single', side, file, opened: null, head: side === 'new' ? head : null, base: side === 'old' ? base : null }, view, !!opts.reload);
    this.reveal(loc, opts, key);
  }

  private async showFsFile(loc: Extract<Location, { kind: 'file' }>, token: number, opts: ShowOptions): Promise<void> {
    const review = app.review!;
    const existing = getEntry(headUri(loc.absPath));
    let opened: OpenedFile;
    let entry: ModelEntry;
    const reused = !!existing && !opts.reload && !existing.model.isDisposed();
    if (existing && reused) {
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
        this.shownView = workspace.view;
        return;
      }
      entry = ensureHeadModel(loc.absPath, opened.content, opened.hash, languageFor(loc.absPath, opened.languageId), opened.editable);
      opened = { ...opened, content: '' }; // don't keep a second copy of big files in state
    }
    const key = `a:${loc.absPath}`;
    const view: MainView = { kind: 'single', loc, file: null, opened, side: 'new', notice: null };
    workspace.view = view;
    await tick();
    if (token !== this.seq) return;
    const code = this.ensureCode();
    this.disposePerFile();
    if (code.getModel() !== entry.model) code.setModel(entry.model);
    code.updateOptions({ readOnly: !entry.editable });
    this.commit({ key, loc, layout: 'single', side: 'new', file: null, opened, head: entry, base: null }, view, !!opts.reload);
    this.reveal(loc, opts, key);
    // A reused model may predate a disk change we were not told about (e.g. a checkout): check it.
    if (reused) void this.revalidate(entry);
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
    let line = loc.line;
    if (line && s.layout === 'diff' && this.diff && workspace.inline && loc.kind === 'review-file' && loc.side === 'old') {
      // Inline mode shows old lines inside the modified editor: go to where that old line is displayed.
      const changes = this.diff.getLineChanges();
      if (!changes) {
        const once = this.diff.onDidUpdateDiff(() => {
          once.dispose();
          if (this.shown === s) this.reveal(loc, opts, key);
        });
        return;
      }
      line = oldLineToModifiedAnchor(line, changes);
    }
    if (opts.viewState) {
      restore(opts.viewState);
    } else if (opts.reload) {
      // keep the current view
    } else if (line) {
      const model = editor.getModel();
      const pos = { lineNumber: Math.min(line, model?.getLineCount() ?? line), column: loc.column ?? 1 };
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
    } else if (!opts.reload && (!document.activeElement || document.activeElement === document.body || editor.getContainerDomNode().contains(document.activeElement))) {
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
    // A load in flight fetches fresh data anyway; reloading the old file here would cancel it.
    if (!s || this.loading || s.loc.kind !== 'review-file' || !s.file) return;
    // Our own save may still be in flight: its result decides whether the disk version is "ours".
    if (s.head) await this.saveChains.get(s.head);
    if (this.loading || this.shown !== s) return;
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

  /**
   * Disk changes reported by SSE (paths relative to the head root); null = unknown which (HEAD moved, events
   * missed while disconnected): every on-disk model is checked. The file shown as a diff is left to the review
   * refetch; diff membership is not used otherwise, since it may be about to change (checkout, commit).
   */
  async onFilesChanged(paths: string[] | null): Promise<void> {
    const review = app.review;
    if (!review) return;
    const entries =
      paths === null
        ? allEntries().filter((e) => e.role === 'head' && e.absPath)
        : paths.map((rel) => getEntry(headUri(joinPath(review.headRoot, rel)))).filter((e): e is ModelEntry => !!e);
    for (const entry of entries) {
      const shown = this.shown?.head === entry;
      if (shown && this.shown?.loc.kind === 'review-file') continue;
      if (shown || isDirty(entry)) void this.revalidate(entry);
      else dropIfIdle(entry.model.uri);
    }
  }

  /** Compare an on-disk model with the disk; reload it if clean, flag "changed on disk" if it has edits. */
  private async revalidate(entry: ModelEntry): Promise<void> {
    const review = app.review;
    if (!review || !entry.absPath) return;
    await this.saveChains.get(entry); // an SSE event caused by our own save is not a foreign change
    let disk: OpenedFile;
    try {
      disk = await api.openFs(review.id, entry.absPath);
    } catch {
      return; // deleted or unreadable: keep the last content
    }
    if (entry.model.isDisposed() || disk.hash === entry.diskHash || this.saveChains.has(entry)) return;
    const uri = entry.model.uri.toString();
    if (isDirty(entry)) {
      workspace.diskChanged[uri] = true; // checked after the fetch: typing meanwhile must not be overwritten
      return;
    }
    replaceContent(entry, disk.content, disk.hash);
    if (this.shown?.head === entry) for (const a of this.attachments) a.refresh();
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
    // Serialized per file: a second save waits for the first and uses the hash it produced.
    await this.enqueueSave(entry, () => (isDirty(entry) ? this.writeFile(entry, path, entry.diskHash ?? '') : Promise.resolve()));
  }

  private enqueueSave(entry: ModelEntry, run: () => Promise<void>): Promise<void> {
    const next = (this.saveChains.get(entry) ?? Promise.resolve()).then(run);
    this.saveChains.set(entry, next);
    void next.finally(() => {
      if (this.saveChains.get(entry) === next) this.saveChains.delete(entry);
    });
    return next;
  }

  /** Never rejects (errors become a conflict dialog or a toast), so save chains keep going. */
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
        this.shown.file = { ...this.shown.file, new: { content: '', hash, size: content.length } };
      }
      lspDidSave(entry.model.uri.toString(), content);
      if (isDirty(entry)) scheduleDidChange(entry); // typed while saving: the server must see those edits too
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
      this.cacheFileDiff(file, review.base.oid);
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
    await this.enqueueSave(entry, async () => {
      try {
        const disk = await this.fetchDisk(path, entry);
        await this.writeFile(entry, path, disk.hash ?? '');
      } catch (err) {
        notify(`Save failed: ${(err as Error).message}`, 'error');
      }
    });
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
