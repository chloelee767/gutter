<script lang="ts">
  // One file of the stream. The code sits in a Monaco editor that is only as tall as the visible part of the file:
  // the card reserves the file's full height, the editor sticks under the card's header, and the stream's scroll
  // position drives the editor's own. Monaco therefore renders one screen of lines however long the file is.
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import type { FileDiff, FileEntry, Side } from '../../../../src/shared/types';
  import { copyText } from '../../lib/actions';
  import { api } from '../../lib/api';
  import { attachComments, type AttachOptions, type CommentsAttachment } from '../../lib/comments';
  import { setViewed } from '../../lib/files';
  import { editors } from '../../lib/editors.svelte';
  import { CARD_HEADER_H, registerCard, setCursorCard, type EditorSurface } from '../../lib/flow.svelte';
  import { statusWord } from '../../lib/format';
  import { oldLineToModifiedAnchor } from '../../lib/linemap';
  import { linkBaseModel } from '../../lib/lsp';
  import { ensureBaseModel, ensureHeadModel, isDirty, languageFor, type ModelEntry } from '../../lib/models';
  import { baseEditorOptions, diffEditorOptions, DIFF_SIZE_LIMIT, monaco } from '../../lib/monaco';
  import { navigate } from '../../lib/navigation';
  import { settings } from '../../lib/settings.svelte';
  import { app, notify } from '../../lib/state.svelte';
  import { collapseAllUnchanged, collapseUnchangedAt } from '../../lib/unchanged';
  import { workspace } from '../../lib/workspace.svelte';
  import Icon from '../Icon.svelte';

  type ICodeEditor = monaco.editor.ICodeEditor;

  let { entry, scroller, scrollerH, inline }: { entry: FileEntry; scroller: HTMLElement; scrollerH: number; inline: boolean } = $props();

  const MIN_BODY_H = 48;
  const LOAD_MARGIN = '1400px 0px';

  let cardEl: HTMLElement;
  let spacerEl: HTMLDivElement | undefined = $state();
  let hostEl: HTMLDivElement | undefined = $state();

  let near = $state(false);
  let wanted = $state(false); // a reveal asked for this card before it scrolled near
  let userCollapsed = $state<boolean | null>(null);
  let phase = $state<'idle' | 'loading' | 'ready' | 'placeholder' | 'error'>('idle');
  let note = $state('');
  let layoutKind = $state<'diff' | 'single' | null>(null);
  let singleSide = $state<Side>('new');
  let headUri = $state<string | null>(null);
  let measuredH = $state<number | null>(null);
  let width = $state(0);

  const review = $derived(app.review!);
  const collapsed = $derived(userCollapsed ?? (entry.viewed || entry.generated));
  const lineHeight = $derived(Math.round(settings.fontSize * 1.55));
  const estimatedH = $derived(Math.max(120, Math.min(900, (Math.max(0, entry.additions) + Math.max(0, entry.deletions) + 8) * lineHeight)));
  const contentH = $derived(phase === 'placeholder' || phase === 'error' ? 96 : Math.max(MIN_BODY_H, measuredH ?? estimatedH));
  const viewH = $derived(Math.max(MIN_BODY_H, Math.min(contentH, scrollerH - CARD_HEADER_H)));
  const slash = $derived(entry.path.lastIndexOf('/'));
  const renamed = $derived(!!entry.oldPath && entry.oldPath !== entry.path);
  const dirtyHead = $derived(!!headUri && !!workspace.dirty[headUri]);
  const diskChanged = $derived(!!headUri && !!workspace.diskChanged[headUri]);

  // ---------- editor ----------

  let diff: monaco.editor.IStandaloneDiffEditor | null = null;
  let code: monaco.editor.IStandaloneCodeEditor | null = null;
  let main: ICodeEditor | null = null; // the editor whose scroll is driven (modified side of a diff)
  let original: ICodeEditor | null = null;
  let head: ModelEntry | null = null;
  let base: ModelEntry | null = null;
  let attachments: CommentsAttachment[] = [];
  let disposables: monaco.IDisposable[] = [];
  let shownFile: FileDiff | null = null;
  let builtInline = false;
  let seq = 0;
  let expectedScroll = 0;
  let applyingScroll = false;
  let readyWaiters: (() => void)[] = [];

  const cardOptions = (): monaco.editor.IEditorOptions => ({
    automaticLayout: false,
    minimap: { enabled: false },
    stickyScroll: { enabled: false },
    scrollBeyondLastLine: false,
    overviewRulerLanes: 0,
    hideCursorInOverviewRuler: true,
    renderLineHighlight: 'none',
    padding: { top: 6, bottom: 8 },
    // The stream scrolls; the wheel must reach it (horizontal moves are forwarded by onWheel).
    scrollbar: { vertical: 'hidden', verticalScrollbarSize: 0, horizontalScrollbarSize: 10, handleMouseWheel: false, alwaysConsumeMouseWheel: false, useShadows: false },
  });

  function resolveReady(): void {
    for (const done of readyWaiters.splice(0)) done();
  }

  function whenSettled(): Promise<void> {
    if (phase === 'ready' || phase === 'placeholder' || phase === 'error') return Promise.resolve();
    return new Promise((resolve) => readyWaiters.push(resolve));
  }

  function teardown(): void {
    seq++;
    for (const a of attachments) {
      try {
        a.dispose();
      } catch (err) {
        console.error(err);
      }
    }
    attachments = [];
    for (const d of disposables) d.dispose();
    disposables = [];
    diff?.dispose();
    code?.dispose();
    diff = code = main = original = null;
    head = base = shownFile = null;
    headUri = null;
    layoutKind = null;
    resolveReady();
  }

  function unmountEditor(): void {
    teardown();
    phase = 'idle';
  }

  async function mountEditor(): Promise<void> {
    const token = ++seq;
    phase = 'loading';
    let file: FileDiff;
    try {
      file = await api.getFile(review.id, entry.path);
    } catch (err) {
      if (token !== seq) return;
      phase = 'error';
      note = (err as Error).message;
      resolveReady();
      return;
    }
    if (token !== seq) return;
    if (file.binary || file.tooLarge) {
      phase = 'placeholder';
      note = file.binary ? 'Binary file -- not shown.' : 'Too large to show here.';
      resolveReady();
      return;
    }
    await tick();
    if (token !== seq || !hostEl) return;
    build(file);
  }

  function attach(editor: ICodeEditor, opts: AttachOptions): void {
    try {
      attachments.push(attachComments(editor, opts));
    } catch (err) {
      console.warn('comments unavailable:', err);
    }
  }

  function loadModels(file: FileDiff): { head: ModelEntry | null; base: ModelEntry | null } {
    const language = languageFor(file.path, file.languageId);
    return {
      head: file.new.content !== null ? ensureHeadModel(file.absPath, file.new.content, file.new.hash, language, review.editable) : null,
      base: file.old.content !== null ? ensureBaseModel(review.id, file.oldPath ?? file.path, file.old.content, file.old.hash, language) : null,
    };
  }

  function kindOf(file: FileDiff): 'diff' | 'single' {
    const tooBig = file.old.size > DIFF_SIZE_LIMIT || file.new.size > DIFF_SIZE_LIMIT;
    return file.old.content !== null && file.new.content !== null && !tooBig ? 'diff' : 'single';
  }

  function build(file: FileDiff): void {
    const host = hostEl!;
    host.classList.add('monaco-component'); // context menu colors, see EditorController.mount
    const models = loadModels(file);
    head = models.head;
    base = models.base;
    shownFile = file;
    headUri = head?.model.uri.toString() ?? null;
    builtInline = inline;
    const headOpts = (): AttachOptions => ({
      path: file.path,
      side: 'new',
      contentHash: () => head?.diskHash ?? null,
      isDirty: () => (head ? isDirty(head) : false),
    });
    const oldOpts = (): AttachOptions => ({
      path: file.oldPath ?? file.path,
      side: 'old',
      contentHash: () => base?.diskHash ?? file.old.hash,
      isDirty: () => false,
    });

    if (kindOf(file) === 'diff' && head && base) {
      const editor = monaco.editor.createDiffEditor(host, { ...diffEditorOptions(!inline), ...cardOptions(), renderOverviewRuler: false });
      diff = editor;
      main = editor.getModifiedEditor();
      original = editor.getOriginalEditor();
      editor.setModel({ original: base.model, modified: head.model });
      editors.adopt(main);
      editors.adopt(original);
      disposables.push(collapseHereAction(main, 'new'), collapseHereAction(original, 'old'));
      const headModel = head.model;
      const baseModel = base.model;
      const link = () => linkBaseModel(baseModel, { modified: () => headModel, lineChanges: () => editor.getLineChanges() });
      let linked = link();
      disposables.push(
        { dispose: () => linked.dispose() },
        // The single-file view links the same base model while it shows this file: take the link back.
        original.onDidFocusEditorText(() => {
          linked.dispose();
          linked = link();
        }),
      );
      if (inline) {
        attach(main, { ...headOpts(), mapOldLineToModified: (line) => oldLineToModifiedAnchor(line, editor.getLineChanges() ?? []) });
      } else {
        attach(original, oldOpts());
        attach(main, headOpts());
      }
      let computed = editor.getLineChanges() !== null;
      disposables.push(
        editor.onDidUpdateDiff(() => {
          if (inline) for (const a of attachments) a.refresh({ force: false });
          if (!computed && editor.getLineChanges() !== null) {
            computed = true;
            becomeReady();
          }
        }),
      );
      layoutKind = 'diff';
      wire();
      if (computed) becomeReady();
      else setTimeout(() => !computed && diff === editor && becomeReady(), 4000); // huge diffs: show what there is
      return;
    }

    const side: Side = head ? 'new' : 'old';
    const shown = head ?? base;
    if (!shown) {
      phase = 'placeholder';
      note = 'Nothing to show for this file.';
      resolveReady();
      return;
    }
    const editor = monaco.editor.create(host, { ...baseEditorOptions(), ...cardOptions(), model: shown.model });
    code = editor;
    main = editor;
    editors.adopt(editor);
    attach(editor, side === 'new' ? headOpts() : oldOpts());
    singleSide = side;
    layoutKind = 'single';
    wire();
    becomeReady();
  }

  /** Context menu: hide the unchanged lines around the cursor again after they were expanded. */
  function collapseHereAction(editor: ICodeEditor, side: Side): monaco.IDisposable {
    return (editor as monaco.editor.IStandaloneCodeEditor).addAction({
      id: 'gutter.unchanged.collapse',
      label: 'Collapse Unchanged Lines Here',
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 9,
      run: () => {
        const line = editor.getPosition()?.lineNumber;
        if (!diff || !line || !collapseUnchangedAt(diff, side, line)) notify('The cursor is not in unchanged lines');
      },
    });
  }

  function collapseUnchanged(): void {
    if (diff) collapseAllUnchanged(diff);
  }

  function becomeReady(): void {
    measure();
    phase = 'ready';
    relayout();
    resolveReady();
  }

  function wire(): void {
    const editor = main!;
    disposables.push(
      editor.onDidContentSizeChange(measure),
      editor.onDidScrollChange((e) => {
        if (!e.scrollTopChanged || applyingScroll || Math.abs(e.scrollTop - expectedScroll) < 1) return;
        // Monaco scrolled by itself. With focus in the card it is revealing something (cursor keys, find, peek):
        // the stream follows. Otherwise it is only re-clamping after a layout change: put it back.
        if (hostEl?.contains(document.activeElement)) scroller.scrollTop = spacerTop() - CARD_HEADER_H + e.scrollTop;
        else syncScroll();
      }),
    );
    for (const ed of [editor, original]) {
      if (!ed) continue;
      disposables.push(
        ed.onDidFocusEditorText(() => setCursorCard(entry.path)),
        ed.onDidChangeCursorPosition((e) => {
          // The cursor moved by keys or a command while it holds the keyboard: it stays on screen.
          if (ed.hasTextFocus() && e.reason !== monaco.editor.CursorChangeReason.ContentFlush) showLines(ed, e.position.lineNumber, e.position.lineNumber, 'nearest');
        }),
      );
    }
    relayout();
  }

  function measure(): void {
    if (!main) return;
    // Until the diff is computed the editor holds the whole file: keep the estimate instead of flashing its height.
    if (layoutKind === 'diff' && diff?.getLineChanges() === null) return;
    measuredH = main.getContentHeight();
  }

  function relayout(): void {
    if (!main || width <= 0) return;
    const dimension = { width, height: viewH };
    if (diff) diff.layout(dimension);
    else code?.layout(dimension);
    syncScroll();
  }

  /** Top of the code area in the stream's content coordinates. */
  function spacerTop(): number {
    if (!spacerEl) return 0;
    return spacerEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  }

  function syncScroll(): void {
    if (!main || !spacerEl) return;
    const top = spacerEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    const offset = Math.min(Math.max(0, contentH - viewH), Math.max(0, CARD_HEADER_H - top));
    expectedScroll = offset;
    if (Math.abs(main.getScrollTop() - offset) < 0.5) return;
    applyingScroll = true;
    try {
      main.setScrollTop(offset, monaco.editor.ScrollType.Immediate);
    } finally {
      applyingScroll = false;
    }
  }

  function showLines(editor: ICodeEditor, startLine: number, endLine: number, align: 'nearest' | 'center' | 'top' | 'bottom'): void {
    const top = spacerTop() + editor.getTopForLineNumber(startLine);
    const bottom = spacerTop() + editor.getTopForLineNumber(endLine) + lineHeight;
    const visibleTop = scroller.scrollTop + CARD_HEADER_H + 8;
    const visibleBottom = scroller.scrollTop + scroller.clientHeight - 8;
    const room = visibleBottom - visibleTop;
    if (align === 'top') scroller.scrollTop += top - visibleTop;
    else if (align === 'bottom') scroller.scrollTop += bottom - visibleBottom;
    else if (align === 'center') {
      // A range taller than the window starts near the top instead.
      scroller.scrollTop += bottom - top > room ? top - visibleTop - lineHeight * 2 : (top + bottom) / 2 - (visibleTop + visibleBottom) / 2;
    } else if (top < visibleTop) scroller.scrollTop -= visibleTop - top;
    else if (bottom > visibleBottom) scroller.scrollTop += bottom - visibleBottom;
  }

  function surface(): EditorSurface | null {
    if (phase !== 'ready' || !main) return null;
    return { path: entry.path, diff, code, side: singleSide, inline: builtInline, headUri, attachments, showLines };
  }

  function cursorEditor(): ICodeEditor | null {
    return original?.hasTextFocus() ? original : main;
  }

  function lineTopOnScreen(editor: ICodeEditor, line: number): number {
    return spacerTop() - scroller.scrollTop + scroller.getBoundingClientRect().top + editor.getTopForLineNumber(line);
  }

  function cursorOnScreen(): boolean {
    const editor = cursorEditor();
    const line = editor?.getPosition()?.lineNumber;
    if (!editor || !line || phase !== 'ready') return false;
    const rect = scroller.getBoundingClientRect();
    const y = lineTopOnScreen(editor, line);
    return y >= rect.top + CARD_HEADER_H - 1 && y + lineHeight <= rect.bottom + 1;
  }

  function placeCursorAt(clientY: number): ICodeEditor | null {
    const editor = cursorEditor();
    const host = hostEl?.getBoundingClientRect();
    const model = editor?.getModel();
    if (!editor || !host || !model || phase !== 'ready') return null;
    // From the editor's geometry, not its DOM: after a scroll Monaco has not drawn the new lines yet.
    syncScroll();
    const view = scroller.getBoundingClientRect();
    const top = Math.max(host.top, view.top + CARD_HEADER_H) + 8;
    const bottom = Math.min(host.bottom, view.bottom) - lineHeight - 4;
    const y = Math.min(Math.max(top, bottom), Math.max(top, clientY));
    setCursorLine(editor, model, lineAtOffset(editor, model, y - host.top + editor.getScrollTop()));
    return editor;
  }

  /**
   * The line drawn at this height of the editor's content. Hidden lines take no height: a hidden block shares its
   * top with the shown line after it (the search lands there), or at the end of the file with nothing, so there
   * the line before the block is the one on screen.
   */
  function lineAtOffset(editor: ICodeEditor, model: monaco.editor.ITextModel, offset: number): number {
    const last = model.getLineCount();
    const at = Math.max(offset, editor.getTopForLineNumber(1));
    const lastWithTopUpTo = (limit: number) => {
      let low = 1;
      let high = last;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (editor.getTopForLineNumber(mid) <= limit) low = mid;
        else high = mid - 1;
      }
      return low;
    };
    const line = lastWithTopUpTo(at);
    if (line < last) return line;
    const beforeTail = lastWithTopUpTo(editor.getTopForLineNumber(last) - 1);
    return editor.getTopForLineNumber(last) > editor.getTopForLineNumber(beforeTail) && beforeTail < last - 1 ? beforeTail : line;
  }

  function setCursorLine(editor: ICodeEditor, model: monaco.editor.ITextModel, line: number): void {
    editor.setPosition({ lineNumber: line, column: model.getLineFirstNonWhitespaceColumn(line) || 1 }, 'vim');
  }

  /** The cursor enters from the card above (`first`) or below (`last`): on the first / last line that is shown. */
  function placeCursorAtEdge(edge: 'first' | 'last'): void {
    const editor = cursorEditor();
    const model = editor?.getModel();
    if (!editor || !model) return;
    const line = lineAtOffset(editor, model, edge === 'first' ? 8 : editor.getContentHeight() - lineHeight - 4);
    setCursorLine(editor, model, line);
    showLines(editor, line, line, 'nearest');
  }

  async function activate(): Promise<boolean> {
    if (!(await shown()) || !main) return false;
    cursorEditor()?.focus();
    return true;
  }

  function onWheel(e: WheelEvent): void {
    if (!main) return;
    const dx = e.shiftKey && e.deltaX === 0 ? e.deltaY : e.deltaX;
    if (Math.abs(dx) <= Math.abs(e.shiftKey ? 0 : e.deltaY)) return;
    const target = original && original.getContainerDomNode().contains(e.target as Node) ? original : main;
    if (target.getScrollWidth() <= target.getLayoutInfo().width) return;
    e.preventDefault();
    target.setScrollLeft(target.getScrollLeft() + dx);
  }

  /** Disk or base changed: update the models in place; a different layout (e.g. the file was deleted) is rebuilt. */
  async function reload(): Promise<void> {
    if (!shownFile || !main) return;
    const token = seq;
    let file: FileDiff;
    try {
      file = await api.getFile(review.id, entry.path);
    } catch {
      return;
    }
    if (token !== seq) return;
    const sameShape =
      !file.binary && !file.tooLarge && kindOf(file) === layoutKind && (file.old.content !== null) === (shownFile.old.content !== null) && (file.new.content !== null) === (shownFile.new.content !== null);
    if (!sameShape) {
      teardown();
      void mountEditor();
      return;
    }
    shownFile = file;
    loadModels(file);
    for (const a of attachments) a.refresh();
  }

  // ---------- reveal ----------

  async function shown(): Promise<boolean> {
    userCollapsed = false;
    wanted = true;
    await tick();
    await whenSettled();
    if (phase === 'idle' || phase === 'loading') await whenSettled();
    return phase === 'ready' && !!main;
  }

  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

  async function revealLine(line: number, side: Side): Promise<void> {
    if (!(await shown()) || !main) {
      scroller.scrollTop = cardTop() - 8;
      return;
    }
    const editor = side === 'old' && original && !builtInline ? original : main;
    const model = editor.getModel();
    const target =
      side === 'old' && builtInline && diff ? oldLineToModifiedAnchor(line, diff.getLineChanges() ?? []) : Math.min(line, model?.getLineCount() ?? line);
    // Moving the cursor there also unfolds a hidden unchanged region.
    editor.setPosition({ lineNumber: Math.max(1, target), column: 1 });
    await frame();
    await frame();
    scroller.scrollTop = spacerTop() + editor.getTopForLineNumber(Math.max(1, target)) - Math.round(scroller.clientHeight * 0.3);
  }

  async function revealThread(threadId: string): Promise<void> {
    const thread = review.threads.find((t) => t.id === threadId);
    const line = thread?.resolution.endLine ?? thread?.resolution.nearLine ?? null;
    if (line) await revealLine(line, thread?.side ?? 'new');
    else if (!(await shown())) scroller.scrollTop = cardTop() - 8;
    for (let attempt = 0; attempt < 10; attempt++) {
      if (attachments.some((a) => a.revealThread(threadId))) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  function cardTop(): number {
    return cardEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  }

  function cardBottom(): number {
    return cardTop() + cardEl.offsetHeight;
  }

  /** Collapsing a card whose top is scrolled away would leave the reader far down the stream: stay at its header. */
  function setCollapsed(next: boolean): void {
    const top = cardTop();
    userCollapsed = next;
    if (next) setCursorCard(entry.path);
    if (next && top < scroller.scrollTop) void tick().then(() => (scroller.scrollTop = top - 8));
  }

  function toggleCollapsed(): void {
    setCollapsed(!collapsed);
  }

  async function toggleViewed(viewed: boolean): Promise<void> {
    const top = cardTop();
    userCollapsed = null;
    await setViewed(entry, viewed);
    if (viewed && top < scroller.scrollTop) scroller.scrollTop = top - 8;
  }

  function openAlone(): void {
    const line = main?.hasTextFocus() ? main.getPosition()?.lineNumber : undefined;
    void navigate({ kind: 'review-file', path: entry.path, line });
  }

  // ---------- lifecycle ----------

  $effect(() => {
    const want = (near || wanted) && !collapsed;
    untrack(() => {
      if (want && phase === 'idle') void mountEditor();
      // A collapsed card has no host element any more; an expanded one that scrolled away keeps a focused editor.
      else if (!want && phase !== 'idle' && (collapsed || !hostEl?.contains(document.activeElement))) unmountEditor();
    });
  });

  let firstRun = true;
  $effect(() => {
    void [entry.newHash, entry.status, review.base?.oid];
    if (firstRun) {
      firstRun = false;
      return;
    }
    untrack(() => void reload());
  });

  $effect(() => {
    void [viewH, width, contentH];
    untrack(relayout);
  });

  $effect(() => {
    if (inline === untrack(() => builtInline) || untrack(() => layoutKind) !== 'diff') return;
    untrack(() => {
      teardown();
      void mountEditor();
    });
  });

  $effect(() => {
    // Font size, wrapping and the diff options follow the settings.
    const base = baseEditorOptions();
    const live = { fontSize: base.fontSize, lineHeight: base.lineHeight, wordWrap: base.wordWrap, 'semanticHighlighting.enabled': base['semanticHighlighting.enabled'] };
    const hideUnchanged = settings.hideUnchanged;
    const ignoreWhitespace = settings.ignoreWhitespace;
    untrack(() => {
      code?.updateOptions(live);
      diff?.updateOptions({ ...live, ignoreTrimWhitespace: ignoreWhitespace, hideUnchangedRegions: { enabled: hideUnchanged } });
    });
  });

  onMount(() => {
    const unregister = registerCard(entry.path, {
      top: cardTop,
      bottom: cardBottom,
      collapsed: () => collapsed,
      surface,
      activate,
      cursorOnScreen,
      placeCursorAt,
      placeCursorAtEdge,
      toggleCollapsed,
      revealLine,
      revealThread,
    });
    const io = new IntersectionObserver(
      (entries) => {
        near = entries[entries.length - 1].isIntersecting;
        if (!near) wanted = false;
      },
      { root: scroller, rootMargin: LOAD_MARGIN },
    );
    io.observe(cardEl);
    const ro = new ResizeObserver(() => (width = cardEl.clientWidth));
    ro.observe(cardEl);
    const onScroll = () => syncScroll();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      unregister();
      io.disconnect();
      ro.disconnect();
      scroller.removeEventListener('scroll', onScroll);
    };
  });

  onDestroy(teardown);
</script>

<article class="card" class:collapsed class:viewed={entry.viewed} bind:this={cardEl} data-path={entry.path}>
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <header class="head" style:height="{CARD_HEADER_H}px" onclick={(e) => !(e.target as Element).closest('button, label, a') && toggleCollapsed()}>
    <button class="chev" onclick={toggleCollapsed} aria-label={collapsed ? 'Expand file' : 'Collapse file'} aria-expanded={!collapsed}>
      <Icon name={collapsed ? 'chevron-right' : 'chevron-down'} size={14} />
    </button>
    <span class="status s-{entry.status}" title={statusWord(entry.status)}></span>
    <button class="path" onclick={openAlone} title="Open this file on its own (o)">
      {#if renamed}<span class="old">{entry.oldPath} →</span>{/if}
      <span class="dir">{entry.path.slice(0, slash + 1)}</span><span class="name">{entry.path.slice(slash + 1)}</span>
    </button>
    <button class="ghost copy" onclick={() => copyText(entry.path, 'Copied path')} title="Copy path" aria-label="Copy path"><Icon name="copy" size={13} /></button>
    {#if !entry.binary}
      <span class="counts">
        {#if entry.additions > 0}<span class="add-count">+{entry.additions}</span>{/if}
        {#if entry.deletions > 0}<span class="del-count">−{entry.deletions}</span>{/if}
      </span>
    {/if}
    {#if entry.status === 'added' || entry.status === 'untracked'}<span class="tag">new</span>{:else if entry.status === 'deleted'}<span class="tag">deleted</span>{/if}
    {#if entry.generated}<span class="tag">generated</span>{/if}
    {#if dirtyHead}<span class="tag warn" title="Unsaved edits">unsaved</span>{/if}
    {#if diskChanged && headUri}
      {@const uri = headUri}
      <span class="tag warn">changed on disk</span>
      <button class="btn mini" onclick={() => editors.reloadFromDisk(uri)}>Reload</button>
    {/if}
    <span class="grow"></span>
    {#if layoutKind === 'diff' && settings.hideUnchanged && !collapsed}
      <button class="ghost fold" onclick={collapseUnchanged} title="Collapse the unchanged lines again (zc)" aria-label="Collapse unchanged lines"><Icon name="fold" size={14} /></button>
    {/if}
    {#if entry.threadCount > 0}
      <span class="threads" title="Open comment threads"><Icon name="comment" size={13} />{entry.threadCount}</span>
    {/if}
    <label class="viewed-toggle" title="Mark as viewed (v)">
      <input type="checkbox" checked={entry.viewed} onchange={(e) => void toggleViewed(e.currentTarget.checked)} />
      Viewed
    </label>
  </header>

  {#if !collapsed}
    <div class="spacer" bind:this={spacerEl} style:height="{contentH}px">
      {#if phase === 'placeholder' || phase === 'error'}
        <div class="notice">
          <span>{phase === 'error' ? `Could not load this file: ${note}` : note}</span>
          {#if phase === 'error'}<button class="btn" onclick={() => (unmountEditor(), void mountEditor())}>Retry</button>{/if}
        </div>
      {:else}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="viewport" style:top="{CARD_HEADER_H}px" style:height="{viewH}px" onwheel={onWheel}>
          <div class="host" class:inline class:pending={phase !== 'ready'} bind:this={hostEl}></div>
          {#if phase !== 'ready'}<div class="veil"><span class="bar"></span><span class="bar short"></span><span class="bar"></span></div>{/if}
        </div>
      {/if}
    </div>
  {/if}
</article>

<style>
  .card {
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg);
    overflow: clip; /* clips the corners without becoming a scroll container (the header stays sticky) */
    box-shadow: var(--card-shadow);
  }
  .head {
    position: sticky;
    top: 0;
    z-index: var(--z-sticky);
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 12px 0 6px;
    background: var(--bg);
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
    cursor: default;
    min-width: 0;
  }
  .card.collapsed .head {
    border-bottom-color: transparent;
  }
  .card.viewed .head {
    background: var(--bg-elev);
  }
  .card.viewed .path {
    color: var(--text-muted);
  }
  .chev,
  .ghost {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-faint);
    cursor: pointer;
    flex: none;
  }
  .chev:hover,
  .ghost:hover {
    background: var(--bg-hover);
    color: var(--text);
  }
  .copy,
  .fold {
    opacity: 0;
  }
  .copy {
    margin-left: -6px;
  }
  .head:hover .copy,
  .head:hover .fold,
  .copy:focus-visible,
  .fold:focus-visible {
    opacity: 1;
  }
  .mini {
    height: 20px;
    padding: 0 7px;
    font-size: var(--fs-xs);
  }
  .status {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--warn);
  }
  .status.s-added,
  .status.s-untracked {
    background: var(--added);
  }
  .status.s-deleted {
    background: var(--deleted);
  }
  .status.s-renamed,
  .status.s-copied {
    background: var(--renamed);
  }
  .path {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    padding: 2px 4px;
    margin-left: -2px;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    font-family: var(--font-mono);
    font-size: var(--fs-code);
    cursor: pointer;
    text-align: left;
  }
  .path:hover .name {
    text-decoration: underline;
  }
  .dir,
  .old {
    color: var(--text-muted);
  }
  .old {
    margin-right: 6px;
  }
  .name {
    font-weight: 650;
  }
  .counts {
    display: inline-flex;
    gap: 6px;
    font-family: var(--font-mono);
    font-size: var(--fs-small);
  }
  .tag {
    padding: 0 7px;
    border-radius: var(--radius-pill);
    background: var(--bg-hover);
    color: var(--text-muted);
    font-size: var(--fs-xs);
    line-height: 18px;
  }
  .tag.warn {
    background: var(--warn-soft);
    color: var(--warn-text);
  }
  .grow {
    flex: 1;
  }
  .threads {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--accent);
    font-size: var(--fs-small);
    font-weight: 600;
  }
  .viewed-toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 10px 0 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    color: var(--text-muted);
    font-size: var(--fs-small);
    cursor: pointer;
    user-select: none;
  }
  .viewed-toggle:hover {
    border-color: var(--border-strong);
    color: var(--text);
  }
  .card.viewed .viewed-toggle {
    border-color: transparent;
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .viewed-toggle input {
    margin: 0;
    accent-color: var(--accent);
  }
  .spacer {
    position: relative;
  }
  .viewport {
    position: sticky;
    overflow: hidden;
  }
  .host {
    position: absolute;
    inset: 0;
  }
  .host.pending {
    visibility: hidden;
  }
  .host.inline :global(.editor.original .gutter-delete) {
    background: transparent;
  }
  .veil {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 16px 20px;
  }
  .bar {
    height: 9px;
    width: 46%;
    border-radius: var(--radius-sm);
    background: var(--bg-hover);
  }
  .bar.short {
    width: 28%;
  }
  .notice {
    display: flex;
    align-items: center;
    gap: 12px;
    height: 100%;
    padding: 0 20px;
    color: var(--text-muted);
  }
</style>
