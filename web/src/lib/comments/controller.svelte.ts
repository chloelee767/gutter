// Comments in one Monaco code editor: thread view zones, line highlights, glyphs, the "+" gutter
// affordance (click / drag / shift-click), the new-comment composer and the "Add comment" action.

// Same entry as web/src/lib/monaco.ts: the root 'monaco-editor' entry would also pull in the built-in language services.
import * as monaco from 'monaco-editor/editor';
import { flushSync, mount, unmount, untrack } from 'svelte';
import type { ResolvedThread } from '../../../../src/shared/types';
import NewThreadComposer from '../../components/comments/NewThreadComposer.svelte';
import ThreadGroup from '../../components/comments/ThreadGroup.svelte';
import { getEntry } from '../models';
import { permalinkAt, UNSAVED_PERMALINK_MESSAGE, type PermalinkMode } from '../permalink';
import { settings } from '../settings.svelte';
import { app, notify } from '../state.svelte';
import './comments.css';
import { DIRTY_MESSAGE } from './actions';
import { ZONE_CONTEXT, type ZoneContext } from './context';
import { drafts } from './drafts';
import type { AttachOptions, CommentsAttachment } from './index';
import { placeThreads, resolutionKey, threadStops, type GlyphInfo, type PlacedThread, type Placement, type ThreadStop } from './placement';
import { GutterRangeTracker, selectionToLines, type LineRange } from './range';
import { threadUi } from './ui.svelte';

type Editor = monaco.editor.ICodeEditor;

const MAX_CARD_WIDTH = 920;
// Low ordinals put cards right under their line, before the diff editor's alignment spacers; old-side threads in an
// inline diff go after the deleted-lines block (default ordinal 10000) that their line belongs to.
const ORDINAL = { threads: 1, composer: 2, mappedOld: 10_001 };
const GUTTER_TARGETS = new Set<monaco.editor.MouseTargetType>([
  monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN,
  monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS,
  monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS,
]);
const LINE_TARGETS = new Set<monaco.editor.MouseTargetType>([
  ...GUTTER_TARGETS,
  monaco.editor.MouseTargetType.CONTENT_TEXT,
  monaco.editor.MouseTargetType.CONTENT_EMPTY,
]);

interface ComposerState {
  startLine: number;
  endLine: number;
  contentHash: string | null;
  staleDraft: boolean;
  autofocus: boolean;
}

interface Zone {
  key: string;
  kind: 'threads' | 'composer';
  afterLine: number;
  ordinal: number;
  id: string | null; // Monaco zone id once added
  /** The object handed to Monaco: layoutZone() re-reads its heightInPx. */
  spec: monaco.editor.IViewZone | null;
  dom: HTMLElement;
  inner: HTMLElement;
  height: number;
  component: Record<string, unknown>;
  threadModel?: { threads: PlacedThread[] };
  focusOnAdd?: boolean;
}

interface DesiredZone {
  afterLine: number;
  ordinal: number;
  threads?: PlacedThread[];
  composer?: ComposerState;
}

const composerKey = (r: LineRange) => `c${r.startLine}-${r.endLine}`;

export class CommentsController implements CommentsAttachment {
  private readonly disposables: monaco.IDisposable[] = [];
  private readonly zones = new Map<string, Zone>();
  private readonly zoneByInner = new WeakMap<Element, Zone>();
  private readonly composers = new Map<string, ComposerState>();
  private readonly trackers: monaco.editor.IEditorDecorationsCollection;
  private readonly glyphs: monaco.editor.IEditorDecorationsCollection;
  private readonly hover: monaco.editor.IEditorDecorationsCollection;
  private readonly pending: monaco.editor.IEditorDecorationsCollection;
  private readonly composerLines: monaco.editor.IEditorDecorationsCollection;
  private readonly charHighlights: monaco.editor.IEditorDecorationsCollection;
  private trackerThreadIds: string[] = [];
  private readonly lastResolution = new Map<string, string>();
  private charThreadIds: string[] = [];
  private lastCharResolution = new Map<string, string>();
  private readonly tracker = new GutterRangeTracker();
  private readonly measureHost: HTMLElement;
  private readonly resizeObserver: ResizeObserver;
  private readonly zoneContext: ZoneContext;
  private readonly destroyEffects: () => void;
  private placement = $state.raw<Placement | null>(null);
  private forceNext = true;
  private desiredZones: Map<string, DesiredZone> | null = null;
  private syncScheduled = false;
  private readonly afterSync: (() => void)[] = [];
  private hoverLine: number | null = null;
  /** Zone that last had keyboard focus: a card can re-render (resolve collapses it) before focus returns. */
  private lastFocusedZone: HTMLElement | null = null;
  private disposed = false;

  constructor(
    readonly editor: Editor,
    private readonly opts: AttachOptions,
  ) {
    this.trackers = editor.createDecorationsCollection();
    this.glyphs = editor.createDecorationsCollection();
    this.hover = editor.createDecorationsCollection();
    this.pending = editor.createDecorationsCollection();
    this.composerLines = editor.createDecorationsCollection();
    this.charHighlights = editor.createDecorationsCollection();
    this.zoneContext = { focusEditor: () => this.focusEditorFromZone() };

    if (!editor.getOption(monaco.editor.EditorOption.glyphMargin)) editor.updateOptions({ glyphMargin: true });

    this.measureHost = document.createElement('div');
    this.measureHost.className = 'gutter-c-measure';
    editor.getContainerDomNode().appendChild(this.measureHost);

    this.resizeObserver = new ResizeObserver((entries) => this.onResize(entries));

    this.restoreDrafts();

    this.destroyEffects = $effect.root(() => {
      $effect(() => {
        const placement = this.computePlacement();
        untrack(() => this.apply(placement));
      });
      $effect(() => {
        const placement = this.placement;
        if (!placement) return;
        const collapsed = new Map(placement.groups.flatMap((g) => g.threads.map((p) => [p.thread.id, threadUi.isCollapsed(p.thread)] as const)));
        untrack(() => this.renderGlyphs(placement.glyphs, collapsed));
      });
    });

    this.disposables.push(
      editor.onMouseMove((e) => this.onMouseMove(e)),
      editor.onMouseLeave(() => this.setHoverLine(null)),
      editor.onMouseDown((e) => this.onMouseDown(e)),
      editor.onDidScrollChange((e) => {
        if (e.scrollLeftChanged) this.updateHorizontal();
      }),
      editor.onDidLayoutChange(() => this.updateWidths()),
      editor.onDidChangeModel(() => this.refresh()),
      editor.onDidChangeModelContent((e) => {
        if (e.isFlush) this.refresh();
      }),
      this.addCommentAction(),
      ...this.permalinkActions(),
      undoNativeScroll(editor.getDomNode()),
    );
  }

  /** "Add Comment" in the context menu + Mod+Alt+C, using the selected lines. */
  private addCommentAction(): monaco.IDisposable {
    const run = () => this.startCommentAtSelection();
    // Inner editors of a standalone diff editor are standalone editors too; addAction is just not on ICodeEditor's type.
    const standalone = this.editor as Partial<monaco.editor.IStandaloneCodeEditor>;
    if (typeof standalone.addAction === 'function') {
      return standalone.addAction({
        id: 'gutter.comments.add',
        label: 'Add Comment',
        // Cmd+Opt+C is taken by the browser on macOS (DevTools "inspect"); Ctrl+Opt+C is the Mac alternative.
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyC, monaco.KeyMod.WinCtrl | monaco.KeyMod.Alt | monaco.KeyCode.KeyC],
        contextMenuGroupId: '1_modification',
        contextMenuOrder: 0,
        run,
      });
    }
    return this.editor.onKeyDown((e) => {
      if (e.keyCode === monaco.KeyCode.KeyC && e.altKey && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        run();
      }
    });
  }

  /** "Open / Copy GitHub permalink" in the context menu and the palette (which runs these by id), for the selected lines. */
  private permalinkActions(): monaco.IDisposable[] {
    const standalone = this.editor as Partial<monaco.editor.IStandaloneCodeEditor>;
    if (typeof standalone.addAction !== 'function') return [];
    const make = (mode: PermalinkMode, label: string, order: number) =>
      standalone.addAction!({
        id: `gutter.permalink.${mode}`,
        label,
        contextMenuGroupId: '1_modification',
        contextMenuOrder: order,
        run: () => {
          const sel = this.editor.getSelection();
          if (!sel) return;
          // The server only sees the file on disk.
          if (this.opts.side === 'new' && this.opts.isDirty()) {
            notify(UNSAVED_PERMALINK_MESSAGE, 'error');
            return;
          }
          void permalinkAt({ path: this.opts.path, side: this.opts.side, ...selectionToLines(sel) }, mode);
        },
      });
    return [make('open', 'Open GitHub Permalink', 1), make('copy', 'Copy GitHub Permalink', 2)];
  }

  /** Leaving a zone with the keyboard (Esc, resolve, delete). */
  private focusEditorFromZone(): void {
    const zone = [...this.zones.values()].find((z) => z.inner.contains(document.activeElement) || z.inner === this.lastFocusedZone);
    this.returnToEditor(zone?.afterLine ?? null);
  }

  /**
   * Back in the editor from a comment box at `zoneLine`. With vim keys the cursor goes to the zone's line, so the
   * next motion starts next to the comment; without, only when the cursor is off screen (typing elsewhere is kept).
   */
  private returnToEditor(zoneLine: number | null): void {
    const model = this.editor.getModel();
    const pos = this.editor.getPosition();
    if (zoneLine !== null && model) {
      const line = Math.min(Math.max(1, zoneLine), model.getLineCount());
      if (settings.vimKeys) {
        if (pos?.lineNumber !== line) this.editor.setPosition({ lineNumber: line, column: model.getLineFirstNonWhitespaceColumn(line) || 1 });
      } else if (!pos || !this.editor.getVisibleRanges().some((r) => r.startLineNumber <= pos.lineNumber && pos.lineNumber <= r.endLineNumber)) {
        this.editor.setPosition({ lineNumber: line, column: 1 });
      }
    }
    this.editor.focus();
  }

  // ---------- contract ----------

  refresh(opts?: { force?: boolean }): void {
    if (this.disposed) return;
    this.forceNext = opts?.force ?? true;
    this.apply(untrack(() => this.computePlacement()));
  }

  startComment(startLine: number, endLine: number): void {
    if (this.disposed || !this.editor.getModel()) return;
    if (this.opts.isDirty()) {
      notify(DIRTY_MESSAGE, 'error');
      return;
    }
    if (!app.review) return;
    const lineCount = this.editor.getModel()!.getLineCount();
    const range = { startLine: clampLine(Math.min(startLine, endLine), lineCount), endLine: clampLine(Math.max(startLine, endLine), lineCount) };
    const key = composerKey(range);
    if (this.composers.has(key)) {
      this.zones.get(key)?.inner.querySelector('textarea')?.focus({ preventScroll: true });
      return;
    }
    this.composers.set(key, { ...range, contentHash: this.opts.contentHash(), staleDraft: false, autofocus: true });
    this.apply(untrack(() => this.computePlacement()));
    this.afterZoneSync(() => requestAnimationFrame(() => {
      this.scrollZoneIntoView(key, false);
      const zone = this.zones.get(key);
      if (zone && !zone.inner.contains(document.activeElement)) {
        this.editor.render();
        zone.inner.querySelector('textarea')?.focus({ preventScroll: true });
      }
    }));
  }

  startCommentAtSelection(): void {
    const sel = this.editor.getSelection();
    if (!sel) return;
    const r = selectionToLines(sel);
    this.startComment(r.startLine, r.endLine);
  }

  threadStops(): ThreadStop[] {
    if (this.disposed) return [];
    const placement = this.placement ?? untrack(() => this.computePlacement());
    return threadStops(placement?.groups ?? []);
  }

  revealThread(threadId: string): boolean {
    if (this.disposed) return false;
    const placement = untrack(() => this.computePlacement());
    this.apply(placement);
    const group = placement?.groups.find((g) => g.threads.some((p) => p.thread.id === threadId));
    if (!group) return false;
    threadUi.setCollapsed(threadId, false);
    // Moving the cursor there also unfolds a hidden unchanged region in a diff editor.
    if (!group.mappedFromOld) this.editor.setPosition({ lineNumber: group.afterLine, column: 1 });
    const key = `t${group.key}`;
    this.afterZoneSync(() =>
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          this.scrollZoneIntoView(key, true);
          threadUi.flash(threadId);
        }),
      ),
    );
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.destroyEffects();
    for (const d of this.disposables) d.dispose();
    this.resizeObserver.disconnect();
    this.editor.changeViewZones((acc) => {
      for (const z of this.zones.values()) if (z.id) acc.removeZone(z.id);
    });
    for (const z of this.zones.values()) unmount(z.component);
    this.zones.clear();
    this.trackers.clear();
    this.glyphs.clear();
    this.hover.clear();
    this.pending.clear();
    this.composerLines.clear();
    this.charHighlights.clear();
    this.measureHost.remove();
  }

  // ---------- placement ----------

  private oldPath(): string | undefined {
    const file = app.review?.files.find((f) => f.path === this.opts.path);
    return file?.oldPath ?? file?.path;
  }

  /** Reactive: reads app.review.threads (the effect re-runs when they change). */
  private computePlacement(): Placement | null {
    const threads = app.review?.threads ?? [];
    const placementInput = threads.map((t) => t); // track the array and its elements
    for (const t of placementInput) void resolutionKey(t);
    const model = this.editor.getModel();
    if (!model) return null;
    return untrack(() =>
      placeThreads(placementInput, {
        path: this.opts.path,
        side: this.opts.side,
        lineCount: model.getLineCount(),
        mapOldLineToModified: this.opts.mapOldLineToModified,
        oldPath: this.opts.mapOldLineToModified ? this.oldPath() : undefined,
        tracked: this.forceNext ? undefined : this.trackedLines(threads),
      }),
    );
  }

  /** Lines of threads as tracked by decorations through unsaved edits, while their server resolution is unchanged. */
  private trackedLines(threads: readonly ResolvedThread[]): Map<string, LineRange> {
    const out = new Map<string, LineRange>();
    const model = this.editor.getModel();
    if (!model) return out;
    const ranges = this.trackers.getRanges();
    const byId = new Map(threads.map((t) => [t.id, t]));
    this.trackerThreadIds.forEach((id, i) => {
      const t = byId.get(id);
      const r = ranges[i];
      if (t && r && this.lastResolution.get(id) === resolutionKey(t)) out.set(id, { startLine: r.startLineNumber, endLine: r.endLineNumber });
    });
    return out;
  }

  private apply(placement: Placement | null): void {
    if (this.disposed) return;
    const force = this.forceNext;
    this.forceNext = false;
    this.placement = placement;
    const model = this.editor.getModel();
    if (!placement || !model) {
      this.scheduleZoneSync(new Map());
      this.trackers.clear();
      this.trackerThreadIds = [];
      this.charHighlights.clear();
      this.charThreadIds = [];
      return;
    }

    const tracked: monaco.editor.IModelDeltaDecoration[] = [];
    this.trackerThreadIds = [];
    this.lastResolution.clear();
    for (const g of placement.groups) {
      for (const p of g.threads) {
        if (p.mappedFromOld) continue;
        const current = p.startLine != null && p.endLine != null;
        const open = p.thread.status === 'open';
        const start = p.startLine ?? p.afterLine;
        const end = p.endLine ?? p.afterLine;
        tracked.push({
          range: new monaco.Range(start, 1, end, model.getLineMaxColumn(end)),
          options: {
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
            isWholeLine: true,
            className: current ? (open ? 'gutter-c-line' : 'gutter-c-line resolved') : null,
            overviewRuler: open ? { color: 'rgba(80, 140, 230, 0.75)', position: monaco.editor.OverviewRulerLane.Left } : null,
          },
        });
        this.trackerThreadIds.push(p.thread.id);
        this.lastResolution.set(p.thread.id, resolutionKey(p.thread));
      }
    }
    this.trackers.set(tracked);
    this.renderCharHighlights(placement, model, force);
    this.composerLines.set(
      [...this.composers.values()].map((c) => ({
        range: new monaco.Range(clampLine(c.startLine, model.getLineCount()), 1, clampLine(c.endLine, model.getLineCount()), 1),
        options: { isWholeLine: true, className: 'gutter-c-pending' },
      })),
    );

    const desired = new Map<string, DesiredZone>();
    for (const g of placement.groups) {
      desired.set(`t${g.key}`, { afterLine: g.afterLine, ordinal: g.mappedFromOld ? ORDINAL.mappedOld : ORDINAL.threads, threads: g.threads });
    }
    for (const [key, c] of this.composers) {
      desired.set(key, { afterLine: clampLine(c.endLine, model.getLineCount()), ordinal: ORDINAL.composer, composer: c });
    }
    this.scheduleZoneSync(desired);
  }

  /**
   * Inline highlight over the exact range of each 'chars' thread. Like the line trackers, a highlight whose server
   * resolution is unchanged keeps the range Monaco tracked through unsaved edits.
   */
  private renderCharHighlights(placement: Placement, model: monaco.editor.ITextModel, force: boolean): void {
    const tracked = new Map<string, monaco.Range>();
    if (!force) {
      const ranges = this.charHighlights.getRanges();
      this.charThreadIds.forEach((id, i) => ranges[i] && tracked.set(id, ranges[i]));
    }
    const decorations: monaco.editor.IModelDeltaDecoration[] = [];
    const ids: string[] = [];
    const keys = new Map<string, string>();
    // Resolutions are offsets into the disk text, which the model may hold with its BOM dropped or EOLs changed.
    const offsets = getEntry(model.uri)?.diskOffsets ?? null;
    for (const p of placement.groups.flatMap((g) => g.threads)) {
      const { thread } = p;
      const { start, end } = thread.resolution;
      if (thread.granularity !== 'chars' || p.mappedFromOld || start == null || end == null || !offsets) continue;
      const key = resolutionKey(thread);
      const range =
        (this.lastCharResolution.get(thread.id) === key ? tracked.get(thread.id) : undefined) ??
        monaco.Range.fromPositions(model.getPositionAt(offsets.toModel(start)), model.getPositionAt(offsets.toModel(end)));
      decorations.push({
        range,
        options: {
          inlineClassName: thread.status === 'open' ? 'gutter-c-chars' : 'gutter-c-chars resolved',
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
      });
      ids.push(thread.id);
      keys.set(thread.id, key);
    }
    this.charHighlights.set(decorations);
    this.charThreadIds = ids;
    this.lastCharResolution = keys;
  }

  /**
   * Zone (and Svelte component) changes run in a microtask: apply() is often called from inside an effect, and
   * components mounted there would become children of that effect and be destroyed when it re-runs.
   */
  private scheduleZoneSync(desired: Map<string, DesiredZone>, after?: () => void): void {
    this.desiredZones = desired;
    if (after) this.afterSync.push(after);
    if (this.syncScheduled) return;
    this.syncScheduled = true;
    queueMicrotask(() => {
      this.syncScheduled = false;
      if (this.disposed) return;
      const d = this.desiredZones;
      this.desiredZones = null;
      if (d) this.syncZones(d);
      for (const cb of this.afterSync.splice(0)) cb();
    });
  }

  /** Runs after the pending zone sync (or right away in a microtask if none is pending). */
  private afterZoneSync(cb: () => void): void {
    if (this.syncScheduled) this.afterSync.push(cb);
    else queueMicrotask(() => !this.disposed && cb());
  }

  private renderGlyphs(glyphs: GlyphInfo[], collapsed: Map<string, boolean>): void {
    if (this.disposed) return;
    this.glyphs.set(
      glyphs.map((g) => {
        const allCollapsed = g.threadIds.every((id) => collapsed.get(id));
        const classes = ['gutter-c-glyph', g.count > 9 ? 'nmany' : `n${g.count}`];
        if (g.resolved) classes.push('resolved');
        if (allCollapsed) classes.push('collapsed');
        return {
          range: new monaco.Range(g.line, 1, g.line, 1),
          options: {
            glyphMarginClassName: classes.join(' '),
            glyphMargin: { position: monaco.editor.GlyphMarginLane.Left },
            glyphMarginHoverMessage: { value: `${g.count === 1 ? '1 comment thread' : `${g.count} comment threads`} -- click to ${allCollapsed ? 'expand' : 'collapse'}` },
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          },
        };
      }),
    );
    if (this.hoverLine != null) this.renderHover();
  }

  // ---------- view zones ----------

  private syncZones(desired: Map<string, DesiredZone>): void {
    const created: Zone[] = [];
    const toRemove: Zone[] = [];
    const toMove: Zone[] = [];

    for (const [key, zone] of this.zones) {
      const want = desired.get(key);
      if (!want) toRemove.push(zone);
      else if (want.afterLine !== zone.afterLine) {
        zone.afterLine = want.afterLine;
        toMove.push(zone);
      }
      if (want?.threads && zone.threadModel) zone.threadModel.threads = want.threads;
    }
    for (const [key, want] of desired) {
      if (this.zones.has(key)) continue;
      const zone = want.threads ? this.createThreadZone(key, want.afterLine, want.ordinal, want.threads) : this.createComposerZone(key, want.afterLine, want.composer!);
      this.zones.set(key, zone);
      this.zoneByInner.set(zone.inner, zone);
      created.push(zone);
    }
    if (!created.length && !toRemove.length && !toMove.length) return;

    // Measure new zones in one layout pass before adding them, so they open at their real height.
    if (created.length) {
      flushSync();
      for (const z of created) z.height = Math.max(1, Math.ceil(z.inner.getBoundingClientRect().height));
    }

    this.editor.changeViewZones((acc) => {
      for (const z of toRemove) {
        if (z.id) acc.removeZone(z.id);
        this.resizeObserver.unobserve(z.inner);
        this.zones.delete(z.key);
      }
      for (const z of [...toMove, ...created]) {
        if (z.id) acc.removeZone(z.id);
        z.spec = this.zoneSpec(z);
        z.id = acc.addZone(z.spec);
      }
    });
    for (const z of toRemove) unmount(z.component);
    for (const z of created) this.resizeObserver.observe(z.inner);
    this.updateHorizontal();
    const focus = created.filter((z) => z.focusOnAdd);
    if (focus.length) this.editor.render(); // zones are display:none until rendered
    for (const z of focus) {
      z.focusOnAdd = false;
      z.inner.querySelector('textarea')?.focus({ preventScroll: true });
    }
  }

  private zoneSpec(z: Zone): monaco.editor.IViewZone {
    return {
      afterLineNumber: z.afterLine,
      ordinal: z.ordinal,
      heightInPx: z.height,
      domNode: z.dom,
      suppressMouseDown: false,
      showInHiddenAreas: true,
    };
  }

  private newZoneDom(): { dom: HTMLElement; inner: HTMLElement } {
    const dom = document.createElement('div');
    // Above .view-lines (a later sibling of the zones layer), or it would swallow clicks meant for the card.
    dom.style.zIndex = '10';
    const inner = document.createElement('div');
    inner.className = 'gutter-comments gutter-c-zone';
    inner.style.width = `${this.cardWidth()}px`;
    dom.appendChild(inner);
    isolateEvents(dom);
    inner.addEventListener('focusin', () => (this.lastFocusedZone = inner));
    this.measureHost.appendChild(dom);
    return { dom, inner };
  }

  private createThreadZone(key: string, afterLine: number, ordinal: number, threads: PlacedThread[]): Zone {
    const { dom, inner } = this.newZoneDom();
    if (ordinal === ORDINAL.mappedOld) inner.classList.add('mapped-old');
    const threadModel = $state({ threads });
    const component = mount(ThreadGroup, { target: inner, props: { model: threadModel }, context: new Map([[ZONE_CONTEXT, this.zoneContext]]) });
    return { key, kind: 'threads', afterLine, ordinal, id: null, spec: null, dom, inner, height: 0, component, threadModel };
  }

  private createComposerZone(key: string, afterLine: number, c: ComposerState): Zone {
    const { dom, inner } = this.newZoneDom();
    const close = () => {
      this.composers.delete(key);
      this.apply(untrack(() => this.computePlacement()));
    };
    const component = mount(NewThreadComposer, {
      target: inner,
      props: {
        model: {
          path: this.opts.path,
          side: this.opts.side,
          startLine: c.startLine,
          endLine: c.endLine,
          contentHash: c.contentHash,
          staleDraft: c.staleDraft,
          // focused by syncZones once in the editor (focus() is a no-op while it is being measured off-screen)
          autofocus: false,
          showSide: !!this.opts.mapOldLineToModified,
          isDirty: () => this.opts.isDirty(),
          onclose: () => {
            close();
            if (settings.vimKeys) this.returnToEditor(afterLine);
            else this.editor.focus();
          },
          oncreated: () => {
            close();
            if (settings.vimKeys) this.returnToEditor(afterLine);
            else this.editor.focus();
          },
        },
      },
      context: new Map([[ZONE_CONTEXT, this.zoneContext]]),
    });
    const focusOnAdd = c.autofocus;
    c.autofocus = false;
    return { key, kind: 'composer', afterLine, ordinal: ORDINAL.composer, id: null, spec: null, dom, inner, height: 0, component, focusOnAdd };
  }

  private onResize(entries: ResizeObserverEntry[]): void {
    if (this.disposed) return;
    const changed: Zone[] = [];
    for (const entry of entries) {
      const zone = this.zoneByInner.get(entry.target);
      if (!zone?.id || !zone.spec) continue;
      const h = Math.ceil(entry.borderBoxSize?.[0]?.blockSize ?? (entry.target as HTMLElement).offsetHeight);
      // 0 = Monaco hid the zone (scrolled out of view): keep the last real height.
      if (h === 0 || Math.abs(h - zone.height) < 1) continue;
      zone.height = h;
      zone.spec!.heightInPx = h;
      changed.push(zone);
    }
    if (!changed.length) return;
    this.editor.changeViewZones((acc) => {
      for (const z of changed) acc.layoutZone(z.id!);
    });
    // Re-render now (we are between layout and paint) so the editor never shows a clipped card.
    this.editor.render();
  }

  private cardWidth(): number {
    const info = this.editor.getLayoutInfo();
    return Math.max(240, Math.min(MAX_CARD_WIDTH, info.contentWidth - info.verticalScrollbarWidth - 4));
  }

  private updateWidths(): void {
    const w = `${this.cardWidth()}px`;
    for (const z of this.zones.values()) z.inner.style.width = w;
    this.measureHost.style.width = w;
  }

  /** Zones live in the horizontally scrolling content; counter-translate so cards stay put. */
  private updateHorizontal(): void {
    const x = this.editor.getScrollLeft();
    const t = x ? `translateX(${x}px)` : '';
    for (const z of this.zones.values()) if (z.inner.style.transform !== t) z.inner.style.transform = t;
  }

  private scrollZoneIntoView(key: string, center: boolean): void {
    const zone = this.zones.get(key);
    if (!zone || this.disposed) return;
    const top = this.editor.getBottomForLineNumber(zone.afterLine);
    const viewport = this.editor.getLayoutInfo().height;
    const scrollTop = this.editor.getScrollTop();
    const lineHeight = this.editor.getOption(monaco.editor.EditorOption.lineHeight);
    const visible = top >= scrollTop && top + zone.height <= scrollTop + viewport;
    if (!center && visible) return;
    let target: number;
    if (zone.height > viewport * 0.8) target = top - 3 * lineHeight;
    else if (center) target = top + zone.height / 2 - viewport / 2;
    else target = top + zone.height + lineHeight - viewport; // just enough to show it
    this.editor.setScrollTop(Math.max(0, center ? target : Math.max(target, scrollTop)), monaco.editor.ScrollType.Smooth);
  }

  // ---------- drafts ----------

  private restoreDrafts(): void {
    const review = app.review;
    const model = this.editor.getModel();
    if (!review || !model) return;
    drafts.prune();
    const hash = this.opts.contentHash();
    for (const d of drafts.listNewThreads(review.id, this.opts.path, this.opts.side)) {
      if (d.endLine > model.getLineCount()) continue;
      this.composers.set(composerKey(d), {
        startLine: d.startLine,
        endLine: d.endLine,
        contentHash: hash,
        staleDraft: d.contentHash != null && hash != null && d.contentHash !== hash,
        autofocus: false,
      });
    }
  }

  // ---------- mouse ----------

  private glyphAt(line: number): GlyphInfo | undefined {
    return this.placement?.glyphs.find((g) => g.line === line);
  }

  private onMouseMove(e: monaco.editor.IEditorMouseEvent): void {
    const line = LINE_TARGETS.has(e.target.type) ? (e.target.position?.lineNumber ?? null) : null;
    if (this.tracker.active) {
      if (line != null) this.showPending(this.tracker.move(line));
      return;
    }
    this.setHoverLine(line);
  }

  private setHoverLine(line: number | null): void {
    if (this.tracker.active) return;
    if (line === this.hoverLine && line != null) return;
    this.hoverLine = line;
    this.renderHover();
  }

  private renderHover(): void {
    const line = this.hoverLine;
    if (line == null || this.glyphAt(line) || !app.review) {
      this.hover.clear();
      return;
    }
    const dirty = this.opts.isDirty();
    this.hover.set([
      {
        range: new monaco.Range(line, 1, line, 1),
        options: {
          glyphMarginClassName: dirty ? 'gutter-c-add disabled' : 'gutter-c-add',
          glyphMargin: { position: monaco.editor.GlyphMarginLane.Left },
          glyphMarginHoverMessage: dirty ? { value: DIRTY_MESSAGE } : null,
        },
      },
    ]);
  }

  private onMouseDown(e: monaco.editor.IEditorMouseEvent): void {
    if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !e.target.position || !e.event.leftButton) return;
    const line = e.target.position.lineNumber;
    const glyph = this.glyphAt(line);
    if (glyph) {
      e.event.preventDefault();
      this.toggleThreadsAt(glyph);
      return;
    }
    e.event.preventDefault();
    if (this.opts.isDirty()) {
      notify(DIRTY_MESSAGE, 'error');
      return;
    }
    this.hover.clear();
    this.showPending(this.tracker.begin(line, e.event.shiftKey));
    const onUp = () => {
      window.removeEventListener('mouseup', onUp, true);
      const range = this.tracker.end();
      this.pending.clear();
      this.setHoverLine(null);
      if (range && !this.disposed) this.startComment(range.startLine, range.endLine);
    };
    window.addEventListener('mouseup', onUp, true);
  }

  private toggleThreadsAt(glyph: GlyphInfo): void {
    const placed = this.placement?.groups.flatMap((g) => g.threads).filter((p) => glyph.threadIds.includes(p.thread.id)) ?? [];
    const anyExpanded = placed.some((p) => !threadUi.isCollapsed(p.thread));
    for (const p of placed) threadUi.setCollapsed(p.thread.id, anyExpanded);
  }

  private showPending(range: LineRange | null): void {
    if (!range) {
      this.pending.clear();
      return;
    }
    this.pending.set([
      {
        range: new monaco.Range(range.startLine, 1, range.endLine, 1),
        options: { isWholeLine: true, className: 'gutter-c-pending', marginClassName: 'gutter-c-pending-margin' },
      },
    ]);
  }
}

/**
 * Monaco scrolls virtually and keeps its containers at native scroll 0. Focusing or selecting inside a comment
 * zone near an edge makes the browser natively scroll those overflow:hidden containers, which shifts the code
 * and the zones out of sync with Monaco's own scroll state; undo that immediately.
 */
function undoNativeScroll(root: HTMLElement | null): monaco.IDisposable {
  if (!root) return { dispose() {} };
  const onScroll = (e: Event) => {
    const el = e.target;
    if (!(el instanceof HTMLElement) || !el.matches('.overflow-guard, .monaco-scrollable-element, .lines-content')) return;
    if (el.scrollLeft !== 0) el.scrollLeft = 0;
    if (el.scrollTop !== 0) el.scrollTop = 0;
  };
  root.addEventListener('scroll', onScroll, true);
  return { dispose: () => root.removeEventListener('scroll', onScroll, true) };
}

function clampLine(line: number, lineCount: number): number {
  return Math.max(1, Math.min(line, Math.max(1, lineCount)));
}

/**
 * Keep keyboard and mouse events inside comment zones away from Monaco: otherwise typing in a textarea
 * would run editor keybindings and clicks would start editor selections.
 */
function isolateEvents(dom: HTMLElement): void {
  const stop = (e: Event) => e.stopPropagation();
  for (const type of ['keydown', 'keyup', 'keypress', 'mousedown', 'pointerdown', 'contextmenu', 'dblclick', 'copy', 'cut', 'paste']) {
    dom.addEventListener(type, stop);
  }
  // Let wheel events scroll an inner scrollable element (code block, textarea) when it can; else scroll the editor.
  dom.addEventListener(
    'wheel',
    (e) => {
      for (let el = e.target as HTMLElement | null; el && el !== dom; el = el.parentElement) {
        const canY = el.scrollHeight > el.clientHeight && ((e.deltaY > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) || (e.deltaY < 0 && el.scrollTop > 0));
        const canX = el.scrollWidth > el.clientWidth && ((e.deltaX > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) || (e.deltaX < 0 && el.scrollLeft > 0));
        if (canY || canX) {
          e.stopPropagation();
          return;
        }
      }
    },
    { passive: true },
  );
}
