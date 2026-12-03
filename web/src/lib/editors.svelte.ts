// Main-area editor controller: owns the (reused) Monaco diff editor and plain code editor, loads file
// contents into models, restores view state per file, wires comments + LSP base-side mapping, saves edits.
import { tick } from 'svelte';
import type { FileDiff, FileEntry, OpenedFile, ReviewView } from '../../../src/shared/types';
import { api, ApiRequestError } from './api';
import { attachComments, type AttachOptions, type CommentsAttachment } from './comments';
import { hasDiff } from './features';
import { findEntry } from './files';
import { activeSurface, cardFor, inStream, onCursorCardChange, type EditorSurface } from './flow.svelte';
import { linkBaseModel, lspDidClose, lspDidSave, scheduleDidChange } from './lsp';
import { oldLineToModifiedAnchor } from './linemap';
import { isMarkdownPath, type RenderedDocHandle } from './rendered';
import {
  allEntries,
  applyEditability,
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
import { isPlainRelPath } from './paths';
import { settings, updateSettings } from './settings.svelte';
import { collapseAllUnchanged, collapseUnchangedAt, revealUnchangedAt } from './unchanged';
import { app, notify, refreshReview, type Location } from './state.svelte';
import type { TextOffsets } from './textoffsets';
import { hunkRanges, hunkReveal, type Hunk } from './vim/hunks';
import { registerVimEditor, setVimMode } from './vim/mode.svelte';
import { moveCursorToShownLine, revealColumn, textLines } from './vim/view';
import { landingOnSide, type Side } from './vim/windows';
import { workspace, type MainView } from './workspace.svelte';

type ICodeEditor = monaco.editor.ICodeEditor;

const INLINE_BREAKPOINT = 1000;

interface Shown {
  key: string; // view-state key
  loc: Location;
  layout: 'diff' | 'single';
  side: 'old' | 'new'; // single layout: which side is shown
  /** Single layout: a markdown file shown rendered instead of in the code editor (which keeps its model). */
  rendered: boolean;
  file: FileDiff | null;
  opened: OpenedFile | null;
  head: ModelEntry | null;
  base: ModelEntry | null;
}

/** The model's text (what is rendered) and the disk version comment offsets refer to. */
export interface RenderedSource {
  source: string;
  contentHash: string | null;
  offsets: TextOffsets | null;
}

export interface Captured {
  loc: Location;
  viewState: unknown;
}

export interface HunkView {
  path: string;
  hunks: Hunk[];
  cursorLine: number;
}

/** History view state of a rendered view (Monaco's view states are opaque objects without this key). */
interface RenderedViewState {
  renderedScrollTop: number;
}

function isRenderedViewState(state: unknown): state is RenderedViewState {
  return typeof state === 'object' && state !== null && 'renderedScrollTop' in state;
}

export interface ShowOptions {
  viewState?: unknown; // restore exactly (history back/forward)
  reload?: boolean; // refetch content even if this file is already shown
  threadId?: string; // reveal this comment thread once shown (carried across redirects)
  switchView?: boolean; // show again even if this file is already shown (rendered <-> diff)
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
  const rel = absPath.startsWith(root) ? absPath.slice(root.length) : null;
  return rel !== null && isPlainRelPath(rel) ? rel : null;
}

/** FileDiff without file contents (contents live in the models; '' marks a present side). */
function stripContent(file: FileDiff): FileDiff {
  const strip = (side: FileDiff['old']) => ({ ...side, content: side.content === null ? null : '' });
  return { ...file, old: strip(file.old), new: strip(file.new) };
}

const FILE_CACHE_MAX = 1000;
const WAIT_FOR_DIFF_MS = 6000;
const HUNK_REVEAL_CONTEXT = 5;

/** Resolves true once the diff is computed, false after WAIT_FOR_DIFF_MS; then one frame so the layout catches up. */
async function diffComputed(diff: monaco.editor.IDiffEditor): Promise<boolean> {
  if (diff.getLineChanges() !== null) return true;
  const computed = await new Promise<boolean>((resolve) => {
    const finish = (result: boolean) => {
      clearTimeout(timer);
      listener.dispose();
      resolve(result);
    };
    const timer = setTimeout(() => finish(false), WAIT_FOR_DIFF_MS);
    const listener = diff.onDidUpdateDiff(() => {
      if (diff.getLineChanges() !== null) finish(true);
    });
  });
  if (computed) await new Promise((resolve) => requestAnimationFrame(resolve));
  return computed;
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
  private fileCache = new Map<string, { file: FileDiff; baseOid: string | null }>(); // metadata only
  private shown: Shown | null = null;
  private shownView: MainView | null = null; // workspace.view for `shown` (restored when a load is cancelled)
  private seq = 0;
  private loading: { token: number; loc: Location; done: Promise<void> } | null = null;
  private navigations = 0;
  private initialReveal = true; // the page's first file: vim lands it on its first hunk
  private saveChains = new Map<ModelEntry, Promise<void>>();
  private resizeObserver: ResizeObserver | null = null;
  private hostWidth = 0;
  private renderedDoc: RenderedDocHandle | null = null;
  private cursorMark: { decorations: monaco.editor.IEditorDecorationsCollection; dispose: (() => void)[] } | null = null;
  private renderedScroll = new Map<string, number>(); // view-state key -> scrollTop of the rendered view
  /** Text the rendered view shows: the head model's, kept in sync (disk reloads replace the model content). */
  renderedSource = $state.raw<RenderedSource | null>(null);

  mount(diffHost: HTMLElement, codeHost: HTMLElement): void {
    this.diffHost = diffHost;
    this.codeHost = codeHost;
    // With fixedOverflowWidgets, Monaco mounts its context views (eg. the code action list; its context menu is off)
    // in a shadow root inside the host element, outside .monaco-editor. The theme stylesheet does not reach into that
    // shadow root, so they rely on inheriting the --vscode-* color variables, which Monaco only defines on
    // .monaco-editor/.monaco-component.
    diffHost.classList.add('monaco-component');
    codeHost.classList.add('monaco-component');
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
    registerVimEditor(editor);
    applyEditability(editor);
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

  /** A stream card's editor: vim keys, cursor status and editability work on it like on our own editors. */
  adopt(editor: ICodeEditor): void {
    this.trackEditor(editor);
  }

  /** The stream card holding the cursor lends its editors while the stream is on screen. */
  private streamSurface(): EditorSurface | null {
    return inStream() ? activeSurface() : null;
  }

  private surfaceEditor(s: EditorSurface): ICodeEditor {
    if (s.code) return s.code;
    const d = s.diff!;
    return this.active === d.getOriginalEditor() && !s.inline ? this.active : d.getModifiedEditor();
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
    if (inStream()) {
      const s = activeSurface();
      return s ? this.surfaceEditor(s) : null;
    }
    if (!this.shown) return null;
    if (this.shown.layout === 'single') return this.shown.rendered ? null : this.code;
    const d = this.diff;
    if (!d) return null;
    if (this.active === d.getOriginalEditor() && !workspace.inline) return this.active;
    return d.getModifiedEditor();
  }

  focus(): void {
    if (inStream()) {
      this.activeEditor()?.focus();
      return;
    }
    if (this.shown?.rendered) this.renderedDoc?.focus();
    else this.activeEditor()?.focus();
  }

  /** Side of the main editor with keyboard focus ('new' for the single code editor). */
  currentPane(): Side | null {
    const focused = this.focusedEditor();
    return focused ? this.sideOf(focused) : null;
  }

  /** Side of activeEditor() (what body focus acts on); 'new' when no file is shown. */
  activeSide(): Side {
    const active = this.activeEditor();
    return active ? this.sideOf(active) : 'new';
  }

  /** The single code editor shows one side (a deleted file: the old one). */
  private sideOf(editor: ICodeEditor): Side {
    const s = this.streamSurface();
    if (s) return editor === s.code ? s.side : editor === s.diff?.getOriginalEditor() ? 'old' : 'new';
    if (editor === this.code) return this.shown?.layout === 'single' ? this.shown.side : 'new';
    return editor === this.diff?.getOriginalEditor() ? 'old' : 'new';
  }

  /** Sides that can take focus: both for a side-by-side diff, one for inline and single files, none without an editor. */
  availableSides(): Side[] {
    if (inStream()) {
      const s = activeSurface();
      if (!s) return [];
      return s.diff ? (s.inline ? ['new'] : ['old', 'new']) : [s.side];
    }
    const kind = workspace.view.kind;
    if (kind === 'diff' && this.shown?.layout === 'diff') return workspace.inline ? ['new'] : ['old', 'new'];
    if (kind === 'single' && this.shown?.layout === 'single') return [this.shown.side];
    return [];
  }

  private sideEditor(side: Side): ICodeEditor | null {
    if (!this.availableSides().includes(side)) return null;
    const s = this.streamSurface();
    if (s) return s.code ?? (side === 'old' ? s.diff!.getOriginalEditor() : s.diff!.getModifiedEditor());
    if (this.shown?.layout === 'single') return this.code;
    return side === 'old' ? this.diff!.getOriginalEditor() : this.diff!.getModifiedEditor();
  }

  /** Focuses a side; coming from the other side of the diff, the cursor goes to the corresponding line. */
  focusSide(side: Side): void {
    const target = this.sideEditor(side);
    const targetModel = target?.getModel();
    if (!target || !targetModel) return;
    const source = this.focusedEditor() ?? this.activeEditor();
    const sourceModel = source?.getModel();
    const sourcePos = source?.getPosition();
    const diff = inStream() ? (activeSurface()?.diff ?? null) : this.shown?.layout === 'diff' ? this.diff : null;
    if (source && source !== target && sourceModel && sourcePos && diff) {
      const landing = landingOnSide(
        side,
        { line: sourcePos.lineNumber, column: sourcePos.column },
        diff.getLineChanges() ?? [],
        textLines(sourceModel),
        textLines(targetModel),
      );
      const pos = { lineNumber: landing.line, column: landing.column };
      target.setPosition(pos, 'vim');
      // Both sides scroll together, so the mapped line is usually on screen already.
      target.revealLineInCenterIfOutsideViewport(pos.lineNumber, monaco.editor.ScrollType.Immediate);
      revealColumn(target, pos);
    }
    target.focus();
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
    if (s.rendered) {
      if (this.renderedDoc) this.renderedScroll.set(s.key, this.renderedDoc.scrollTop());
      return;
    }
    const state = s.layout === 'diff' ? this.diff?.saveViewState() : this.code?.saveViewState();
    if (state) this.viewStates.set(s.key, state);
  }

  /**
   * Current file + position. `expected`: the location history thinks is shown; returns null while another file
   * is loading or when the editor shows something else (so a history entry never gets another file's position).
   */
  capture(expected?: Location): Captured | null {
    if (inStream()) return null; // history entries are single-file locations
    const s = this.shown;
    if (!s || this.loading) return null;
    if (expected && this.keyOf(this.resolve(expected).loc) !== s.key) return null;
    if (s.rendered) {
      const doc = this.renderedDoc;
      if (!doc || s.loc.kind !== 'review-file') return null;
      const viewState: RenderedViewState = { renderedScrollTop: doc.scrollTop() };
      return { loc: { kind: 'review-file', path: s.loc.path, line: doc.topLine() }, viewState };
    }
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
    if (!s || !review || s.rendered) return;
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
    if (!cached || cached.baseOid !== (review.base?.oid ?? null) || cached.file.new.hash !== entry.newHash) return null;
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
    this.cacheFileDiff(file, review.base?.oid ?? null);
    return file;
  }

  /**
   * Redirects: a review path not in the diff opens from disk; an on-disk file that is in the diff opens as its diff.
   * Files reviews (no diff): every file under the root is a review file (opened from disk, see show).
   */
  private resolve(loc: Location, opts: ShowOptions = {}): { loc: Location; opts: ShowOptions } {
    const review = app.review;
    if (!review) return { loc, opts };
    // A hand-written `#f=../x` is not a review file: open it as the path it names (the server decides on reading it).
    if (loc.kind === 'review-file' && !isPlainRelPath(loc.path)) {
      return { loc: { kind: 'file', absPath: joinPath(review.headRoot, loc.path), line: loc.line, column: loc.column }, opts };
    }
    if (!hasDiff(review)) {
      const rel = loc.kind === 'file' ? relativeToHead(review, loc.absPath) : null;
      return rel ? { loc: { kind: 'review-file', path: rel, line: loc.line, column: loc.column }, opts } : { loc, opts };
    }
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
    if (!requestedOpts.reload) this.navigations++;
    const { loc, opts } = this.resolve(requested, requestedOpts);
    const key = this.keyOf(loc);
    workspace.currentPath = loc.kind === 'review-file' ? loc.path : null;

    const leaveRendered = !!this.shown?.rendered && loc.kind === 'review-file' && this.targetsOldSide(loc, opts);
    if (!opts.reload && !opts.switchView && !leaveRendered && this.shown?.key === key && workspace.view.kind !== 'error') {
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
    let loaded!: () => void;
    this.loading = { token, loc, done: new Promise<void>((resolve) => (loaded = resolve)) };
    this.saveViewState();
    // Background reloads keep the editor on screen (no loading overlay).
    const loadingTimer = opts.reload
      ? undefined
      : setTimeout(() => {
          if (token === this.seq) workspace.view = { kind: 'loading', loc };
        }, 150);
    try {
      if (loc.kind === 'file') await this.showFsFile(loc, loc.absPath, token, opts);
      else if (hasDiff(app.review)) await this.showReviewFile(loc, token, opts);
      else await this.showFsFile(loc, joinPath(app.review.headRoot, loc.path), token, opts);
    } catch (err) {
      if (token !== this.seq) return;
      const notFound = err instanceof ApiRequestError && (err.code === 'NOT_FOUND' || err.code === 'FILE_MISSING');
      const shownPath = loc.kind === 'file' ? loc.absPath : loc.path;
      workspace.view = { kind: 'error', loc, message: notFound ? `File not found: ${shownPath}` : (err as Error).message };
      this.initialReveal = false;
      this.detach();
      this.setShown(null);
      this.shownView = null;
      workspace.currentHeadUri = null;
    } finally {
      clearTimeout(loadingTimer);
      if (this.loading?.token === token) this.loading = null;
      loaded();
    }
  }

  /** Counts shows other than background reloads, so a caller can tell whether someone else navigated since. */
  navigationCount(): number {
    return this.navigations;
  }

  /** Every view of a different file starts in NORMAL (placeholders and errors included). */
  private setShown(next: Shown | null): void {
    if (this.shown?.key !== next?.key) setVimMode('normal');
    this.shown = next;
  }

  /** Install `shown` after the editor host is visible; keeps comment zones when only content was reloaded. */
  private commit(next: Shown, view: MainView, reload: boolean): void {
    const prev = this.shown;
    this.setShown(next);
    this.shownView = view;
    workspace.currentHeadUri = next.head?.model.uri.toString() ?? null;
    const sameModels = reload && prev && prev.key === next.key && prev.layout === next.layout && prev.head === next.head && prev.base === next.base && prev.side === next.side && prev.rendered === next.rendered;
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

    if (head && this.canRender(loc) && this.markdownView() === 'rendered' && !this.targetsOldSide(loc, opts)) {
      const view: MainView = { kind: 'rendered', loc, opened: null, notice };
      this.renderedSource = this.sourceOf(head);
      workspace.view = view;
      await tick();
      if (token !== this.seq) return;
      const code = this.ensureCode();
      this.disposePerFile();
      this.followRenderedSource(head);
      if (code.getModel() !== head.model) code.setModel(head.model);
      applyEditability(code);
      this.commit({ key, loc, layout: 'single', side: 'new', rendered: true, file, opened: null, head, base: null }, view, !!opts.reload);
      this.reveal(loc, opts, key);
      return;
    }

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
      applyEditability(diff.getModifiedEditor());
      this.perFile.push(linkBaseModel(base!.model, { modified: () => head!.model, lineChanges: () => diff.getLineChanges() }));
      this.commit({ key, loc, layout: 'diff', side: 'new', rendered: false, file, opened: null, head, base }, view, !!opts.reload);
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
    applyEditability(code);
    this.commit(
      { key, loc, layout: 'single', side, rendered: false, file, opened: null, head: side === 'new' ? head : null, base: side === 'old' ? base : null },
      view,
      !!opts.reload,
    );
    this.reveal(loc, opts, key);
  }

  /** A file from disk: `loc` is a plain file, or a files review's file (no diff) at `absPath`. */
  private async showFsFile(loc: Location, absPath: string, token: number, opts: ShowOptions): Promise<void> {
    const review = app.review!;
    const key = this.keyOf(loc);
    const existing = getEntry(headUri(absPath));
    let opened: OpenedFile;
    let entry: ModelEntry;
    const reused = !!existing && !opts.reload && !existing.model.isDisposed();
    if (existing && reused) {
      // Model prefetched for a preview (or visited before): reuse it, but fetch metadata for the breadcrumb.
      entry = existing;
      opened = {
        absPath,
        relPath: relativeToHead(review, absPath),
        inReview: false,
        content: '',
        hash: existing.diskHash ?? '',
        languageId: existing.model.getLanguageId(),
        editable: existing.editable,
        tooLarge: false,
      };
    } else {
      opened = await api.openFs(review.id, absPath);
      if (token !== this.seq) return;
      if (opened.tooLarge) {
        workspace.view = { kind: 'placeholder', loc, file: null, title: 'File too large to display', detail: absPath };
        this.clearShown(key, loc, null);
        this.shownView = workspace.view;
        return;
      }
      entry = ensureHeadModel(absPath, opened.content, opened.hash, languageFor(absPath, opened.languageId), opened.editable);
      opened = { ...opened, content: '' }; // don't keep a second copy of big files in state
    }
    const rendered = this.canRender(loc) && this.markdownView() === 'rendered';
    const view: MainView = rendered ? { kind: 'rendered', loc, opened, notice: null } : { kind: 'single', loc, file: null, opened, side: 'new', notice: null };
    if (rendered) this.renderedSource = this.sourceOf(entry);
    workspace.view = view;
    await tick();
    if (token !== this.seq) return;
    const code = this.ensureCode();
    this.disposePerFile();
    if (rendered) this.followRenderedSource(entry);
    // Rendered too: the hidden code editor keeps the model alive and switching to the source is instant.
    if (code.getModel() !== entry.model) code.setModel(entry.model);
    applyEditability(code);
    this.commit({ key, loc, layout: 'single', side: 'new', rendered, file: null, opened, head: entry, base: null }, view, !!opts.reload);
    this.reveal(loc, opts, key);
    // A reused model may predate a disk change we were not told about (e.g. a checkout): check it.
    if (reused) void this.revalidate(entry);
  }

  private clearShown(key: string, loc: Location, file: FileDiff | null): void {
    this.initialReveal = false; // the page's first file had no editor: later files are not "opening the review"
    this.detach();
    this.disposePerFile();
    this.setShown({ key, loc, layout: 'single', side: 'new', rendered: false, file, opened: null, head: null, base: null });
    workspace.currentHeadUri = null;
  }

  /**
   * Position the editor: an explicit view state (history) wins, then the location's line, then the view state
   * remembered for this file. On reload, the current view is kept (models were updated in place).
   */
  private reveal(loc: Location, opts: ShowOptions, key: string): void {
    const s = this.shown;
    if (!s) return;
    if (s.rendered) {
      this.revealRendered(loc, opts, key);
      return;
    }
    // A history entry left while the file was rendered: its line positions the editor instead.
    if (isRenderedViewState(opts.viewState)) opts = { ...opts, viewState: undefined };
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
    const threadId = (loc.kind === 'review-file' ? loc.threadId : undefined) ?? opts.threadId;
    const initial = this.initialReveal;
    this.initialReveal = false;
    if (s.layout === 'diff' && !opts.reload && !threadId) {
      // A target (a line, a history entry, the position remembered for this file) is revealed; else vim keeps the
      // cursor on a shown line.
      if (line || opts.viewState || remembered) void this.settleCursor(s, editor, 'reveal');
      else if (settings.vimKeys) void this.settleCursor(s, editor, initial ? 'first-hunk' : 'shown-line');
    }
    this.active = editor;
    this.updateStatus(editor);
    if (threadId) {
      const id = threadId;
      // Zones render asynchronously after attach; retry briefly.
      const tryReveal = (attempt: number) => {
        if (this.attachments.some((a) => a.revealThread(id))) return;
        if (attempt < 10) setTimeout(() => tryReveal(attempt + 1), 50);
      };
      tryReveal(0);
    } else if (!opts.reload && !inStream() && this.focusInMainArea() && !editor.hasTextFocus()) {
      // Also from the other host: switching between the diff and the single editor hides the focused one.
      editor.focus();
    }
  }

  /** Focus is on the body or in an editor host (not in a comment zone): showing a file may move it to the new editor. */
  private focusInMainArea(): boolean {
    const el = document.activeElement;
    if (!el || el === document.body) return true;
    if (el.closest('.view-zones, [data-rendered-rail]')) return false;
    if (inStream()) return !!el.closest('[data-flow-stream]');
    return !!(this.diffHost?.contains(el) || this.codeHost?.contains(el) || el.closest('[data-rendered-view]'));
  }

  // ---------- rendered markdown ----------

  /** Rendered view for this location (a diff review renders the file's new side). */
  private canRender(loc: Location): loc is Extract<Location, { kind: 'review-file' }> {
    return loc.kind === 'review-file' && isMarkdownPath(loc.path);
  }

  /** The rendered view shows only the new side: an old-side line or thread opens the diff instead. */
  private targetsOldSide(loc: Extract<Location, { kind: 'review-file' }>, opts: ShowOptions): boolean {
    const threadId = loc.threadId ?? opts.threadId;
    return loc.side === 'old' || (!!threadId && app.review?.threads.find((t) => t.id === threadId)?.side === 'old');
  }

  private markdownView(): 'rendered' | 'source' {
    return hasDiff(app.review) ? settings.markdownViewDiff : settings.markdownViewFiles;
  }

  private sourceOf(entry: ModelEntry): RenderedSource {
    return { source: entry.model.getValue(), contentHash: entry.diskHash, offsets: entry.diskOffsets };
  }

  /** The rendered view follows its model: disk reloads, saves (new hash) and edits made in the source view. */
  private syncRenderedSource(entry: ModelEntry): void {
    if (this.shown?.rendered && this.shown.head === entry) this.renderedSource = this.sourceOf(entry);
  }

  private followRenderedSource(entry: ModelEntry): void {
    this.perFile.push(entry.model.onDidChangeContent(() => this.syncRenderedSource(entry)));
  }

  private pendingRenderedReveal: { loc: Location; opts: ShowOptions; key: string } | null = null;

  /** RenderedDoc.svelte registers itself while mounted; a reveal requested before it mounted runs now. */
  attachRenderedDoc(doc: RenderedDocHandle): void {
    this.renderedDoc = doc;
    const pending = this.pendingRenderedReveal;
    this.pendingRenderedReveal = null;
    if (pending && this.shown?.rendered && this.shown.key === pending.key) this.revealRendered(pending.loc, pending.opts, pending.key);
  }

  detachRenderedDoc(doc: RenderedDocHandle): void {
    if (this.renderedDoc === doc) this.renderedDoc = null;
  }

  /** The rendered view on screen, if any (vim keys, `]t`). */
  renderedView(): RenderedDocHandle | null {
    return this.shown?.rendered && workspace.view.kind === 'rendered' ? this.renderedDoc : null;
  }

  /** Like reveal(): history scroll, then the location's line, then the scroll remembered for this file. */
  private revealRendered(loc: Location, opts: ShowOptions, key: string): void {
    this.initialReveal = false;
    workspace.languageId = this.shown?.head?.model.getLanguageId() ?? null;
    workspace.cursor = null;
    const doc = this.renderedDoc;
    if (!doc) {
      this.pendingRenderedReveal = { loc, opts, key };
      return;
    }
    const remembered = this.renderedScroll.get(key);
    if (isRenderedViewState(opts.viewState)) doc.setScrollTop(opts.viewState.renderedScrollTop);
    else if (opts.reload) {
      // keep the current scroll
    } else if (loc.line) doc.revealLine(loc.line);
    else doc.setScrollTop(remembered ?? 0);
    const threadId = (loc.kind === 'review-file' ? loc.threadId : undefined) ?? opts.threadId;
    if (threadId) doc.revealThread(threadId);
    else if (!opts.reload && !inStream() && this.focusInMainArea()) doc.focus();
  }

  /** A markdown file is shown that can switch between rendered and source. */
  canToggleMarkdownView(): boolean {
    const s = this.shown;
    const kind = workspace.view.kind;
    const viewOk = kind === 'single' || kind === 'rendered' || kind === 'diff';
    return !!s?.head && viewOk && this.canRender(s.loc) && (hasDiff(app.review) || !!s.opened);
  }

  /** `Rendered | Source` (header, Mod+Shift+V, palette): remembered per review kind; keeps the place in the file. */
  async toggleMarkdownView(): Promise<void> {
    const s = this.shown;
    if (!s || this.loading) return;
    if (!this.canToggleMarkdownView() || !this.canRender(s.loc)) {
      notify(this.canRender(s.loc) ? 'This file has no new version to render' : 'Not a markdown file');
      return;
    }
    const rendered = !s.rendered;
    if (hasDiff(app.review)) {
      updateSettings({ markdownViewDiff: rendered ? 'rendered' : 'source' });
      const source = s.layout === 'diff' ? this.diff?.getModifiedEditor() : this.code;
      const line = s.rendered ? this.renderedDoc?.topLine() : source?.getVisibleRanges()[0]?.startLineNumber;
      await this.show({ kind: 'review-file', path: s.loc.path, line }, { switchView: true });
      return;
    }
    if (!s.head || !s.opened) return;
    updateSettings({ markdownViewFiles: rendered ? 'rendered' : 'source' });
    const code = this.ensureCode();
    const line = s.rendered ? this.renderedDoc?.topLine() : code.getVisibleRanges()[0]?.startLineNumber;
    this.saveViewState();
    const loc: Location = { kind: 'review-file', path: s.loc.path, line };
    const view: MainView = rendered ? { kind: 'rendered', loc, opened: s.opened, notice: null } : { kind: 'single', loc, file: null, opened: s.opened, side: 'new', notice: null };
    s.rendered = rendered;
    s.loc = loc;
    this.disposePerFile();
    if (rendered) {
      this.renderedSource = this.sourceOf(s.head);
      this.followRenderedSource(s.head);
    }
    workspace.view = view;
    this.shownView = view;
    const token = this.seq;
    await tick();
    if (token !== this.seq || this.shown !== s) return;
    this.attachForShown();
    if (rendered) {
      this.revealRendered(loc, {}, s.key);
      this.renderedDoc?.focus();
      return;
    }
    code.layout();
    if (line) {
      code.setPosition({ lineNumber: line, column: 1 });
      code.setScrollTop(code.getTopForLineNumber(line), monaco.editor.ScrollType.Immediate);
    }
    this.active = code;
    this.updateStatus(code);
    code.focus();
  }

  /**
   * Once the diff is computed (unless the cursor moved meanwhile), where Monaco has not handled the cursor itself:
   * - `reveal`: a target the cursor was put on before the diff was computed, or by restoreViewState, may sit in a
   *   hidden unchanged region; Monaco expands one only on a cursor move, so expand it here (without Monaco's
   *   internals, vim falls back to `shown-line`).
   * - `first-hunk` (vim): the review's first file opens on its first hunk, like `]f`.
   * - `shown-line` (vim): a cursor left in a hidden region (line 1 of a file) goes to the nearest shown line, where
   *   Monaco draws it anyway.
   */
  private async settleCursor(s: Shown, editor: ICodeEditor, mode: 'reveal' | 'first-hunk' | 'shown-line'): Promise<void> {
    const before = editor.getPosition();
    const diff = this.diff;
    if (!diff || !before || !(await diffComputed(diff)) || this.shown !== s || !editor.getPosition()?.equals(before)) return;
    const side = !workspace.inline && editor === diff.getOriginalEditor() ? 'old' : 'new';
    if (mode === 'reveal' && revealUnchangedAt(diff, side, before.lineNumber)) {
      editor.revealPositionInCenterIfOutsideViewport(before, monaco.editor.ScrollType.Immediate);
      return;
    }
    if (mode === 'reveal' && !settings.vimKeys) return;
    const model = editor.getModel();
    if (mode === 'first-hunk' && model) {
      const first = hunkRanges(diff.getLineChanges() ?? [], side, model.getLineCount())[0];
      if (first && this.activeEditor() === editor) {
        this.revealHunk(first);
        return;
      }
    }
    editor.revealPositionInCenterIfOutsideViewport(before, monaco.editor.ScrollType.Immediate);
    moveCursorToShownLine(editor);
  }

  // ---------- external changes ----------

  /** After a review refetch: invalidate changed files and reload the shown one in place. */
  async onReviewChanged(view: ReviewView, previous: ReviewView | null): Promise<void> {
    const baseChanged = !!previous && previous.base?.oid !== view.base?.oid;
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
      if (shown && this.shown?.file) continue; // a review file shown from its diff: reloaded by the review refetch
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
    this.syncRenderedSource(entry);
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

  /** 'failed' covers everything already reported (read-only, conflict dialog, error toast). */
  async save(): Promise<{ result: 'saved' | 'clean' | 'failed'; path: string | null }> {
    const review = app.review;
    const uri = workspace.currentHeadUri;
    const entry = uri ? getEntry(uri) : undefined;
    if (!review || !entry) return { result: 'clean', path: null };
    const path = this.relPathOf(entry);
    if (!entry.editable) {
      notify('This file is read-only here');
      return { result: 'failed', path };
    }
    if (!isDirty(entry)) return { result: 'clean', path };
    if (!path) {
      notify('Only files under the working tree can be saved', 'error');
      return { result: 'failed', path };
    }
    // Serialized per file: a second save waits for the first and uses the hash it produced.
    let saved = false;
    await this.enqueueSave(entry, async () => {
      // Not dirty any more: an earlier save in the chain wrote these edits.
      saved = isDirty(entry) ? await this.writeFile(entry, path, entry.diskHash ?? '') : true;
    });
    return { result: saved ? 'saved' : 'failed', path };
  }

  private enqueueSave(entry: ModelEntry, run: () => Promise<void>): Promise<void> {
    const next = (this.saveChains.get(entry) ?? Promise.resolve()).then(run);
    this.saveChains.set(entry, next);
    void next.finally(() => {
      if (this.saveChains.get(entry) === next) this.saveChains.delete(entry);
    });
    return next;
  }

  /** Never rejects (errors become a conflict dialog or a toast), so save chains keep going. true = written. */
  private async writeFile(entry: ModelEntry, path: string, baseHash: string): Promise<boolean> {
    const review = app.review!;
    const version = entry.model.getAlternativeVersionId();
    const content = entry.model.getValue();
    workspace.saving = true;
    try {
      const { hash } = await api.saveFile(review.id, path, content, baseHash);
      markSaved(entry, hash, version);
      this.syncRenderedSource(entry);
      this.fileCache.delete(path);
      if (this.shown?.file && this.shown.head === entry) {
        this.shown.file = { ...this.shown.file, new: { content: '', hash, size: content.length } };
      }
      lspDidSave(entry.model.uri.toString(), content);
      if (isDirty(entry)) scheduleDidChange(entry); // typed while saving: the server must see those edits too
      for (const a of this.attachments) a.refresh();
      void refreshReview().catch(() => {});
      return true;
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        workspace.conflict = { uri: entry.model.uri.toString(), path };
      } else {
        notify(`Save failed: ${(err as Error).message}`, 'error');
      }
      return false;
    } finally {
      workspace.saving = false;
    }
  }

  private async fetchDisk(path: string, entry: ModelEntry): Promise<{ content: string | null; hash: string | null }> {
    const review = app.review!;
    if (findEntry(path, review)) {
      const file = await api.getFile(review.id, path);
      this.cacheFileDiff(file, review.base?.oid ?? null);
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
      this.syncRenderedSource(entry);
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

  /**
   * Hunks of the shown review file on the active side (`]c`); null when no review file is shown. Placeholders,
   * load errors and (without `waitForDiff`) a file still loading have none; a single-layout file is one hunk.
   * `waitForDiff` first waits for loads in flight, then for the diff.
   */
  async hunkView(opts: { waitForDiff?: boolean } = {}): Promise<HunkView | null> {
    const surface = this.streamSurface();
    if (surface) return this.surfaceHunkView(surface, !!opts.waitForDiff);
    if (inStream()) return null;
    while (opts.waitForDiff && this.loading) await this.loading.done;
    const path = workspace.currentPath;
    if (path === null) return null;
    const none: HunkView = { path, hunks: [], cursorLine: 0 };
    const s = this.shown;
    const kind = workspace.view.kind;
    if (this.loading || s?.key !== `r:${path}` || (kind !== 'diff' && kind !== 'single')) return none;
    const editor = this.activeEditor();
    const model = editor?.getModel();
    if (!editor || !model) return none;
    const cursorLine = editor.getPosition()?.lineNumber ?? 1;
    if (s.layout === 'single') return { path, hunks: [{ start: 1, end: model.getLineCount() }], cursorLine };
    const diff = this.diff!;
    if (opts.waitForDiff && !(await diffComputed(diff))) return none;
    if (this.shown !== s || this.activeEditor() !== editor) return none;
    const side = !workspace.inline && editor === diff.getOriginalEditor() ? 'old' : 'new';
    return { path, hunks: hunkRanges(diff.getLineChanges() ?? [], side, model.getLineCount()), cursorLine: editor.getPosition()?.lineNumber ?? cursorLine };
  }

  private async surfaceHunkView(s: EditorSurface, waitForDiff: boolean): Promise<HunkView | null> {
    const none: HunkView = { path: s.path, hunks: [], cursorLine: 0 };
    const editor = this.surfaceEditor(s);
    const model = editor.getModel();
    if (!model) return none;
    if (!s.diff) return { path: s.path, hunks: [{ start: 1, end: model.getLineCount() }], cursorLine: editor.getPosition()?.lineNumber ?? 1 };
    if (waitForDiff && !(await diffComputed(s.diff))) return none;
    if (this.streamSurface()?.diff !== s.diff) return none;
    const side = !s.inline && editor === s.diff.getOriginalEditor() ? 'old' : 'new';
    return { path: s.path, hunks: hunkRanges(s.diff.getLineChanges() ?? [], side, model.getLineCount()), cursorLine: editor.getPosition()?.lineNumber ?? 1 };
  }

  /**
   * `]c` landing: cursor on the hunk's first non-blank; centered when it fits with context, else near the top. With
   * `focus: false` the keyboard stays where it is and the cursor line is marked instead.
   */
  revealHunk(hunk: Hunk, opts: { focus?: boolean } = {}): void {
    const editor = this.activeEditor();
    const model = editor?.getModel();
    if (!editor || !model) return;
    const line = Math.min(hunk.start, model.getLineCount());
    editor.setPosition({ lineNumber: line, column: model.getLineFirstNonWhitespaceColumn(line) || 1 }, 'vim');
    const surface = this.streamSurface();
    if (surface) {
      surface.showLines(editor, hunk.start, hunk.end, 'center');
    } else {
      const visibleLines = Math.max(1, Math.floor(editor.getLayoutInfo().height / editor.getOption(monaco.editor.EditorOption.lineHeight)));
      const scroll = hunkReveal(hunk, visibleLines, HUNK_REVEAL_CONTEXT);
      if (scroll.kind === 'center') editor.revealLinesInCenter(hunk.start, hunk.end, monaco.editor.ScrollType.Immediate);
      else editor.setScrollTop(editor.getTopForLineNumber(scroll.line), monaco.editor.ScrollType.Immediate);
    }
    const focus = opts.focus !== false && (surface !== null || this.focusInMainArea());
    if (focus && !editor.hasTextFocus()) editor.focus();
    this.markCursorLine(editor);
  }

  /**
   * An editor without the keyboard shows no cursor (and stream cards no current line): the cursor line is marked.
   * One mark at a time; it goes when the cursor moves, an editor takes the keyboard, another card takes the cursor or
   * the editor goes away.
   */
  markCursorLine(editor: ICodeEditor): void {
    this.clearCursorMark();
    const line = editor.getPosition()?.lineNumber;
    if (!line || editor.hasTextFocus()) return;
    const decorations = editor.createDecorationsCollection([
      { range: new monaco.Range(line, 1, line, 1), options: { isWholeLine: true, className: 'gutter-cursor-line' } },
    ]);
    const clear = () => this.clearCursorMark();
    const onFocusIn = (e: FocusEvent) => {
      if (e.target instanceof Element && e.target.closest('.monaco-editor')) clear();
    };
    document.addEventListener('focusin', onFocusIn);
    const disposables = [editor.onDidChangeCursorPosition(clear), editor.onDidChangeModel(clear), editor.onDidDispose(clear)];
    this.cursorMark = {
      decorations,
      dispose: [...disposables.map((d) => () => d.dispose()), onCursorCardChange(clear), () => document.removeEventListener('focusin', onFocusIn)],
    };
  }

  private clearCursorMark(): void {
    const mark = this.cursorMark;
    if (!mark) return;
    this.cursorMark = null;
    mark.decorations.clear();
    for (const dispose of mark.dispose) dispose();
  }

  /** After hidden unchanged regions were shown or hidden: keep the cursor line on screen. */
  keepCursorInView(): void {
    const editor = this.activeEditor();
    if (!editor) return;
    const surface = this.streamSurface();
    const reveal = () => {
      const pos = editor.getPosition();
      if (!pos) return;
      if (surface) surface.showLines(editor, pos.lineNumber, pos.lineNumber, 'nearest');
      else editor.revealPositionInCenterIfOutsideViewport(pos, monaco.editor.ScrollType.Immediate);
    };
    reveal();
    // The diff editor re-lays out its hidden regions after the options change.
    requestAnimationFrame(() => {
      reveal();
      if (settings.vimKeys) moveCursorToShownLine(editor); // zM hid the cursor's line
    });
  }

  /** A view state is remembered for this review file (it was shown before in this page load). */
  hasRememberedView(path: string): boolean {
    return this.viewStates.has(`r:${path}`);
  }

  /** Comments wired into the active editor (inline diff: also the old-side threads mapped into it). */
  activeAttachment(): CommentsAttachment | null {
    const editor = this.activeEditor();
    return (this.streamSurface()?.attachments ?? this.attachments).find((a) => a.editor === editor) ?? null;
  }

  /** After a thread was revealed (comments drawer): the keyboard goes to its editor, on its line, or to the rendered view. */
  focusThread(path: string, threadId: string): void {
    const attachments = inStream() ? (cardFor(path)?.surface()?.attachments ?? []) : this.renderedView() ? [] : this.attachments;
    for (const a of attachments) {
      const stop = a.threadStops().find((s) => s.threadId === threadId);
      const model = a.editor.getModel();
      if (!stop || !model) continue;
      a.editor.setPosition({ lineNumber: stop.line, column: model.getLineFirstNonWhitespaceColumn(stop.line) || 1 }, 'vim');
      a.editor.focus();
      return;
    }
    this.focus();
  }

  /** Side-by-side diff: comments wired into the side that is not active. */
  otherSideAttachment(): CommentsAttachment | null {
    const s = this.streamSurface();
    const d = s ? s.diff : this.shown?.layout === 'diff' && !workspace.inline ? this.diff : null;
    if (!d || s?.inline) return null;
    const other = this.activeEditor() === d.getOriginalEditor() ? d.getModifiedEditor() : d.getOriginalEditor();
    return (s?.attachments ?? this.attachments).find((a) => a.editor === other) ?? null;
  }

  /** The diff editor on screen, if a diff is shown. */
  private shownDiff(): monaco.editor.IStandaloneDiffEditor | null {
    if (inStream()) return activeSurface()?.diff ?? null;
    return this.shown?.layout === 'diff' ? this.diff : null;
  }

  /** The active editor is a side of a diff editor. */
  activeInDiff(): boolean {
    return this.shownDiff() !== null;
  }

  /**
   * Hides unchanged lines that were expanded: the region around the cursor, or all of them when the cursor is on
   * a change. false when there is nothing to collapse (not a diff, or unchanged regions are not hidden).
   */
  collapseUnchanged(scope: 'cursor' | 'all'): boolean {
    const diff = this.shownDiff();
    const editor = this.activeEditor();
    if (!diff || !editor || !settings.hideUnchanged) return false;
    const line = editor.getPosition()?.lineNumber;
    if (scope === 'all' || !line || !collapseUnchangedAt(diff, this.sideOf(editor), line)) collapseAllUnchanged(diff);
    this.keepCursorInView();
    return true;
  }

  hasEditorFocus(): boolean {
    return this.focusedEditor() !== null;
  }

  /** The editor is on screen: hidden hosts (diff vs single layout) and inline's original editor keep their focus. */
  isShown(editor: ICodeEditor): boolean {
    return this.availableSides().some((side) => this.sideEditor(side) === editor);
  }

  /** The main editor whose text has keyboard focus. */
  focusedEditor(): ICodeEditor | null {
    const s = this.streamSurface();
    if (s) return [s.diff?.getOriginalEditor(), s.diff?.getModifiedEditor(), s.code].find((e) => e?.hasTextFocus()) ?? null;
    if (inStream()) return null;
    return [this.diff?.getOriginalEditor(), this.diff?.getModifiedEditor(), this.code].find((e) => e?.hasTextFocus()) ?? null;
  }

  /** True when keyboard focus is in one of our editors and it cannot be typed into (base side, PRs, deps). */
  focusedEditorIsReadOnly(): boolean {
    return !!this.focusedEditor()?.getOption(monaco.editor.EditorOption.readOnly);
  }

  /** Model behind the active editor (palette @-symbols, go to line). */
  activeModel(): monaco.editor.ITextModel | null {
    return this.activeEditor()?.getModel() ?? null;
  }

  /** A jump inside the file on screen (definition, reference): the cursor moves in place, the all-files view stays. */
  revealPosition(editor: ICodeEditor, position: monaco.IPosition): void {
    const surface = this.streamSurface();
    const surfaceEditors: (ICodeEditor | null | undefined)[] = [surface?.code, surface?.diff?.getOriginalEditor(), surface?.diff?.getModifiedEditor()];
    if (surface && surfaceEditors.includes(editor)) {
      // Before the cursor moves: the card would otherwise scroll it only just on screen, at an edge.
      surface.showLines(editor, position.lineNumber, position.lineNumber, 'centerIfOutside');
      editor.setPosition(position);
    } else {
      editor.setPosition(position);
      editor.revealPositionInCenterIfOutsideViewport(position, monaco.editor.ScrollType.Immediate);
    }
    editor.focus();
  }

  /** Palette `:N[:C]` in the file on screen; vim: first non-blank, never a hidden line (like `NG`). */
  revealLine(line: number, column: number | null = null): void {
    if (this.shown?.rendered) {
      this.renderedDoc?.revealLine(line);
      this.renderedDoc?.focus();
      return;
    }
    const editor = this.activeEditor();
    const model = editor?.getModel();
    if (!editor || !model) return;
    const firstColumn = settings.vimKeys ? model.getLineFirstNonWhitespaceColumn(Math.min(line, model.getLineCount())) || 1 : 1;
    const pos = { lineNumber: line, column: column ?? firstColumn };
    editor.setPosition(pos);
    const surface = this.streamSurface();
    if (surface) surface.showLines(editor, line, line, 'center');
    else editor.revealPositionInCenter(pos, monaco.editor.ScrollType.Immediate);
    if (settings.vimKeys) moveCursorToShownLine(editor);
    editor.focus();
  }
}

export const editors = new EditorController();

// Debug/automation handle (browser console, E2E agents): window.gutter.editors.activeEditor() etc.
(window as unknown as { gutter: unknown }).gutter = { editors, monaco, workspace, app };
