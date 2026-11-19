<script lang="ts">
  // A markdown file rendered margin-style: the document and a right rail of comment cards in one scroller. Threads
  // with a place in the text are highlighted and their cards sit level with the highlight (layoutRail); threads
  // that lost their place are listed in a banner. Cards are gutter's own ThreadCard, as in Monaco's view zones.
  import { onDestroy, onMount, setContext, untrack } from 'svelte';
  import type { ResolvedThread } from '../../../src/shared/types';
  import { api } from '../lib/api';
  import { ZONE_CONTEXT, type ZoneContext } from '../lib/comments/context';
  import { commentsFilter } from '../lib/comments/filter.svelte';
  import { plural } from '../lib/comments/format';
  import { matchesStatusFilter } from '../lib/comments/panel';
  import { threadUi } from '../lib/comments/ui.svelte';
  import { editors } from '../lib/editors.svelte';
  import { replaceHashWithCurrent } from '../lib/navigation';
  import { layoutRail, railHeight, type RailItem } from '../lib/rail';
  import { renderMarkdown, type RewriteUrl } from '../lib/render/markdown';
  import {
    anchorUnmarked,
    ANCHOR_CLASS,
    buildSourceMap,
    clearHighlights,
    firstMark,
    highlightRanges,
    markTops,
    MARK_CLASS,
  } from '../lib/render/sourcemap';
  import { highlightsFor, lineToOffset, linkTarget, type RenderedDocHandle, type RenderedScroll } from '../lib/rendered';
  import { app, notify, openLocation } from '../lib/state.svelte';
  import { formatHash } from '../lib/urlstate';
  import ThreadCard from './comments/ThreadCard.svelte';
  import Icon from './Icon.svelte';
  import './rendered-doc.css';

  let {
    source,
    contentHash,
    path,
    threads,
    dirty,
  }: { source: string; contentHash: string; path: string; threads: ResolvedThread[]; dirty: boolean } = $props();

  /** Room left above an element scrolled to the top. */
  const TOP_MARGIN = 16;
  const LINE_STEP = 48;
  const CARD_HEIGHT_GUESS = 72;

  let scroller: HTMLDivElement;
  let body: HTMLDivElement;
  let railEl: HTMLElement;
  let activeId = $state<string | null>(null);
  let hoverId = $state<string | null>(null);
  let tops = $state.raw(new Map<string, number>());
  let heights = $state<Record<string, number>>({});
  let bannerOpen = $state(false);
  let railReady = $state(false);

  const zone: ZoneContext = { focusEditor: () => scroller?.focus({ preventScroll: true }) };
  setContext(ZONE_CONTEXT, zone);

  /** The Comments tab filter's open/resolved choice applies here too. */
  const shownThreads = $derived(threads.filter((t) => matchesStatusFilter(t, commentsFilter.value)));
  const highlights = $derived(highlightsFor(shownThreads, path));
  const fileThreads = $derived(shownThreads.filter((t) => t.path === path && t.side === 'new'));
  /** Threads with a highlight, in document order. */
  const railThreads = $derived.by(() => {
    const byId = new Map(fileThreads.map((t) => [t.id, t]));
    return highlights
      .toSorted((a, b) => a.start - b.start || a.end - b.end)
      .map((h) => byId.get(h.id))
      .filter((t): t is ResolvedThread => !!t);
  });
  const orphans = $derived(fileThreads.filter((t) => !railThreads.includes(t)));

  const railItems = $derived.by<RailItem[]>(() => {
    const items: RailItem[] = [];
    for (const t of railThreads) {
      const top = tops.get(t.id);
      if (top != null) items.push({ id: t.id, top, height: heights[t.id] ?? CARD_HEIGHT_GUESS });
    }
    return items;
  });
  const positions = $derived(layoutRail(railItems, activeId));
  const railMinHeight = $derived(railHeight(railItems, positions) + 24);

  // ---------- rendering ----------

  const rewriteUrl: RewriteUrl = (kind, href) => {
    const review = app.review;
    const target = review ? linkTarget(review.headRoot, path, href) : null;
    if (!review || target?.kind !== 'review-file') return null;
    // Only hrefs built from the resolved path: this output is not sanitized.
    if (kind === 'img') return { href: api.assetUrl(review.id, target.path) };
    return { href: formatHash({ kind: 'review-file', path: target.path }), attrs: { 'data-gutter-path': target.path } };
  };

  // Rendering a big document takes a while: only re-render when the text (or the document's place) changed.
  let memo = { source: '', path: '', root: '', html: '' };
  function htmlFor(src: string, docPath: string): string {
    const root = app.review?.headRoot ?? '';
    if (memo.html && src === memo.source && docPath === memo.path && root === memo.root) return memo.html;
    memo = { source: src, path: docPath, root, html: renderMarkdown(src, { rewriteUrl }) };
    return memo.html;
  }

  let renderedHtml = '';
  let renderedKey = '';

  /** Brings the DOM up to date with the props (also called by the handle, which may run before the effect). */
  function sync(): void {
    if (!body) return;
    const html = htmlFor(source, path);
    const key = JSON.stringify(highlights);
    if (html !== renderedHtml) {
      replaceContent(html);
      buildSourceMap(body, memo.source);
    } else if (key === renderedKey) {
      return;
    } else {
      clearHighlights(body);
    }
    renderedKey = key;
    highlightRanges(body, highlights);
    anchorUnmarked(body, highlights);
    decorateMarks();
    untrack(applyStates);
    measure();
  }

  $effect(sync);
  $effect(applyStates);

  /** Swaps in new HTML, keeping <details> open state and flashing blocks whose text changed. */
  function replaceContent(next: string): void {
    const first = renderedHtml === '';
    const openDetails = Array.from(body.querySelectorAll('details'), (d) => d.open);
    const oldBlocks = first ? null : new Set(Array.from(body.children, (c) => c.textContent));
    body.innerHTML = next;
    renderedHtml = next;
    body.querySelectorAll('details').forEach((d, i) => {
      if (openDetails[i]) d.open = true;
    });
    if (!oldBlocks) return;
    for (const child of Array.from(body.children)) {
      if (!oldBlocks.has(child.textContent)) child.classList.add('m-flash');
    }
  }

  /** Each thread's first mark is keyboard-focusable and tied to its card. */
  function decorateMarks(): void {
    const seen = new Set<string>();
    for (const mark of body.querySelectorAll<HTMLElement>(`mark.${MARK_CLASS}[data-thread]`)) {
      const id = mark.dataset.thread!;
      if (seen.has(id)) continue;
      seen.add(id);
      mark.tabIndex = 0;
      mark.setAttribute('aria-describedby', `rendered-card-${id}`);
      if (mark.classList.contains(ANCHOR_CLASS)) {
        mark.setAttribute('role', 'button');
        mark.setAttribute('aria-label', 'Comment on markup that is not displayed');
        mark.title = 'Comment on markup that is not displayed (e.g. a code fence, link definition or blank line)';
      }
    }
  }

  function applyStates(): void {
    const active = activeId;
    const hover = hoverId;
    if (!body) return;
    for (const mark of body.querySelectorAll<HTMLElement>(`mark.${MARK_CLASS}`)) {
      const id = mark.dataset.thread;
      mark.classList.toggle('m-active', id === active);
      mark.classList.toggle('m-hovered', id === hover && id !== active);
    }
  }

  let measureQueued = false;
  function measure(): void {
    if (measureQueued) return;
    measureQueued = true;
    requestAnimationFrame(() => {
      measureQueued = false;
      if (!body || !railEl) return;
      const offset = body.getBoundingClientRect().top - railEl.getBoundingClientRect().top;
      tops = new Map([...markTops(body)].map(([id, top]) => [id, top + offset]));
      // Cards appear in place on the first layout and only animate on later changes.
      if (!railReady && tops.size > 0) requestAnimationFrame(() => requestAnimationFrame(() => (railReady = true)));
    });
  }

  function trackHeight(node: HTMLElement, id: string) {
    const ro = new ResizeObserver(() => (heights[id] = node.offsetHeight));
    ro.observe(node);
    return {
      destroy: () => {
        ro.disconnect();
        delete heights[id];
      },
    };
  }

  // ---------- geometry ----------

  /** Top of `el` relative to the scroller's viewport. */
  function viewportTop(el: Element): number {
    return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  }

  function srcStart(el: Element): number {
    return Number((el as HTMLElement).dataset.srcStart);
  }

  /** The innermost displayed element rendering source `offset`, else the first one after it. */
  function elementAt(offset: number): HTMLElement | null {
    let containing: HTMLElement | null = null;
    for (const el of body.querySelectorAll<HTMLElement>('[data-src-start]')) {
      const start = srcStart(el);
      if (start > offset) return containing ?? el;
      if (offset < Number(el.dataset.srcEnd) && el.getClientRects().length > 0) containing = el;
    }
    return containing;
  }

  /** The innermost element crossing the top of the viewport (or the first one below it). */
  function elementAtTop(): HTMLElement | null {
    let found: HTMLElement | null = null;
    let scope: Element = body;
    for (;;) {
      const next = Array.from(scope.querySelectorAll<HTMLElement>('[data-src-start]')).find((el) => {
        const rect = el.getBoundingClientRect();
        return rect.height > 0 && viewportTop(el) + rect.height > TOP_MARGIN;
      });
      if (!next) return found;
      found = next;
      scope = next;
    }
  }

  function lineOf(offset: number): number {
    let line = 1;
    for (let i = memo.source.indexOf('\n'); i >= 0 && i < offset; i = memo.source.indexOf('\n', i + 1)) line++;
    return line;
  }

  function scrollBy(delta: number): void {
    scroller.scrollTop += delta;
  }

  /** Opens any closed <details> hiding the thread's highlight; returns its first mark. */
  function revealMark(id: string): HTMLElement | null {
    const mark = firstMark(body, id);
    if (!mark) return null;
    let opened = false;
    for (let d = mark.closest('details'); d && body.contains(d); d = d.parentElement?.closest('details') ?? null) {
      if (!d.open) {
        d.open = true;
        opened = true;
      }
    }
    if (opened) measure();
    return mark;
  }

  // ---------- threads ----------

  function activate(id: string | null): void {
    activeId = id;
  }

  function revealThread(id: string): boolean {
    sync();
    const thread = fileThreads.find((t) => t.id === id);
    if (!thread) return false;
    threadUi.setCollapsed(id, false);
    activate(id);
    if (orphans.includes(thread)) {
      bannerOpen = true;
      requestAnimationFrame(() => scroller?.querySelector(`#rendered-card-${CSS.escape(id)}`)?.scrollIntoView({ block: 'nearest' }));
    } else {
      const mark = revealMark(id);
      if (mark) scrollBy(viewportTop(mark) - scroller.clientHeight / 3);
    }
    threadUi.flash(id);
    return true;
  }

  function stepThread(direction: 1 | -1, count: number): void {
    sync();
    const ids = railThreads.map((t) => t.id);
    const current = activeId ? ids.indexOf(activeId) : -1;
    let target: number | null;
    if (current >= 0) {
      target = current + direction * count;
    } else {
      // From the viewport: the highlights below its top (going back: above it).
      const markTopsInView = ids.map((id) => {
        const mark = firstMark(body, id);
        return mark ? viewportTop(mark) : Infinity;
      });
      const ahead = ids.map((_, i) => i).filter((i) => (direction === 1 ? markTopsInView[i]! > TOP_MARGIN + 1 : markTopsInView[i]! < TOP_MARGIN - 1));
      const first = direction === 1 ? ahead[0] : ahead.at(-1);
      target = first === undefined ? null : first + direction * (count - 1);
    }
    const clamped = target === null ? null : Math.max(0, Math.min(ids.length - 1, target));
    if (clamped === null || clamped === current) {
      notify('No more comments in this file');
      return;
    }
    revealThread(ids[clamped]!);
    if (clamped !== target) notify(direction === 1 ? 'Last comment in this file' : 'First comment in this file');
  }

  // ---------- handle (editors.svelte.ts) ----------

  const handle: RenderedDocHandle = {
    revealLine(line) {
      sync();
      const el = elementAt(lineToOffset(memo.source, line));
      if (el) scrollBy(viewportTop(el) - TOP_MARGIN);
    },
    revealThread,
    topLine() {
      sync();
      const el = elementAtTop();
      return el ? lineOf(srcStart(el)) : 1;
    },
    scrollTop: () => scroller.scrollTop,
    setScrollTop(top) {
      sync();
      scroller.scrollTop = top;
    },
    scroll(command: RenderedScroll, count) {
      const n = count ?? 1;
      const page = scroller.clientHeight;
      switch (command) {
        case 'down':
        case 'up':
          scrollBy((command === 'down' ? 1 : -1) * LINE_STEP * n);
          return;
        case 'scrollLineDown':
        case 'scrollLineUp':
          scrollBy(((command === 'scrollLineDown' ? 1 : -1) * LINE_STEP * n) / 2);
          return;
        case 'halfPageDown':
        case 'halfPageUp':
          scrollBy(((command === 'halfPageDown' ? 1 : -1) * page * n) / 2);
          return;
        case 'pageDown':
        case 'pageUp':
          scrollBy((command === 'pageDown' ? 1 : -1) * Math.max(LINE_STEP, page - LINE_STEP) * n);
          return;
        case 'firstLine':
        case 'lastLine':
          // `{N}G` / `{N}gg`: source line N, like the editor.
          if (count) handle.revealLine(count);
          else scroller.scrollTop = command === 'firstLine' ? 0 : scroller.scrollHeight;
          return;
      }
    },
    stepThread,
    focus: () => scroller?.focus({ preventScroll: true }),
  };

  // ---------- events ----------

  function onDocClick(e: MouseEvent): void {
    const target = e.target as HTMLElement;
    const link = target.closest('a');
    if (link && body.contains(link)) {
      const docPath = link.getAttribute('data-gutter-path');
      const href = link.getAttribute('href') ?? '';
      if (docPath) {
        // Modified clicks keep the browser's behaviour (the in-app href opens the file in a new tab).
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        openLocation({ kind: 'review-file', path: docPath });
      } else if (href.startsWith('#')) {
        e.preventDefault();
        scrollToFragment(href.slice(1));
      }
      return;
    }
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const id = target.closest<HTMLElement>(`mark.${MARK_CLASS}`)?.dataset.thread;
    activate(id ?? null);
  }

  function scrollToFragment(fragment: string): void {
    let id: string;
    try {
      id = decodeURIComponent(fragment);
    } catch {
      return;
    }
    const el = body.querySelector(`[id="user-content-${CSS.escape(id)}"], [id="${CSS.escape(id)}"], [name="user-content-${CSS.escape(id)}"]`);
    if (el) scrollBy(viewportTop(el) - TOP_MARGIN);
  }

  function onDocKeydown(e: KeyboardEvent): void {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const id = (e.target as HTMLElement).closest<HTMLElement>(`mark.${MARK_CLASS}[data-thread]`)?.dataset.thread;
    if (!id) return;
    e.preventDefault();
    activate(id);
  }

  function onKeydown(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || e.defaultPrevented || !activeId) return;
    if ((e.target as HTMLElement).closest('textarea, input, [role=menu], [role=alertdialog]')) return;
    activate(null);
  }

  function onDocMouseover(e: MouseEvent): void {
    hoverId = (e.target as HTMLElement).closest<HTMLElement>(`mark.${MARK_CLASS}`)?.dataset.thread ?? null;
  }

  let hashTimer: ReturnType<typeof setTimeout> | undefined;
  function onScroll(): void {
    clearTimeout(hashTimer);
    hashTimer = setTimeout(replaceHashWithCurrent, 400);
  }

  onMount(() => {
    sync();
    const ro = new ResizeObserver(measure);
    ro.observe(body);
    ro.observe(scroller);
    body.addEventListener('load', measure, true); // images
    editors.attachRenderedDoc(handle);
    return () => {
      ro.disconnect();
      body.removeEventListener('load', measure, true);
    };
  });

  onDestroy(() => {
    clearTimeout(hashTimer);
    editors.detachRenderedDoc(handle);
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div class="rendered-view" role="document" aria-label="Rendered {path}" data-rendered-view tabindex="0" bind:this={scroller} onscroll={onScroll} onkeydown={onKeydown}>
  {#if dirty}
    <div class="notice"><Icon name="info" size={14} /><span>Unsaved edits are shown; comment highlights may be misplaced until you save.</span></div>
  {/if}
  <div class="page">
    <div class="doc-column">
      {#if orphans.length > 0}
        <section class="orphans gutter-comments" data-rendered-rail>
          <button type="button" class="orphans-head" onclick={() => (bannerOpen = !bannerOpen)} aria-expanded={bannerOpen}>
            <Icon name="alert" size={14} />
            <strong>{plural(orphans.length, 'comment')} lost {orphans.length === 1 ? 'its' : 'their'} place</strong>
            <span class="sub">The text they pointed to was removed or rewritten.</span>
            <span class="toggle">{bannerOpen ? 'Hide' : 'Show'}</span>
          </button>
          {#if bannerOpen}
            <div class="orphan-list">
              {#each orphans as thread (thread.id)}
                <div class="orphan-card" id="rendered-card-{thread.id}" class:is-active={activeId === thread.id} onfocusin={() => activate(thread.id)}>
                  <ThreadCard {thread} />
                </div>
              {/each}
            </div>
          {/if}
        </section>
      {/if}
      <!-- svelte-ignore a11y_no_static_element_interactions, a11y_mouse_events_have_key_events, a11y_click_events_have_key_events -->
      <div
        class="md doc-body"
        bind:this={body}
        onclick={onDocClick}
        onkeydown={onDocKeydown}
        onmouseover={onDocMouseover}
        onmouseleave={() => (hoverId = null)}
      ></div>
    </div>

    <aside class="rail gutter-comments" class:ready={railReady} style:min-height="{railMinHeight}px" bind:this={railEl} aria-label="Comments" data-rendered-rail>
      {#if railThreads.length === 0}
        <p class="rail-empty">No comments on this file.</p>
      {/if}
      {#each railThreads as thread (thread.id)}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          class="slot"
          id="rendered-card-{thread.id}"
          class:placed={positions.has(thread.id)}
          class:is-active={activeId === thread.id}
          style:transform="translateY({positions.get(thread.id) ?? 0}px)"
          use:trackHeight={thread.id}
          onfocusin={() => activate(thread.id)}
          onpointerdown={() => activate(thread.id)}
          onmouseenter={() => (hoverId = thread.id)}
          onmouseleave={() => (hoverId = hoverId === thread.id ? null : hoverId)}
        >
          <ThreadCard {thread} />
        </div>
      {/each}
    </aside>
  </div>
</div>

<style>
  .rendered-view {
    position: absolute;
    inset: 0;
    overflow: auto;
    background: var(--bg);
    outline: none;
  }
  .notice {
    position: sticky;
    top: 0;
    z-index: 3;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 12px;
    font-size: var(--fs-small);
    background: var(--accent-soft);
    border-bottom: 1px solid var(--border);
    backdrop-filter: blur(6px);
  }
  .notice :global(.icon) {
    color: var(--accent);
  }
  .page {
    display: grid;
    grid-template-columns: minmax(0, 760px) minmax(240px, 320px);
    gap: 40px;
    justify-content: center;
    align-items: start;
    padding: 28px 20px 120px 40px;
  }
  .doc-column {
    min-width: 0;
  }
  .doc-body {
    position: relative;
  }
  .orphans {
    margin-bottom: 24px;
    border: 1px solid color-mix(in srgb, var(--warn) 28%, var(--border));
    border-radius: var(--radius);
    background: var(--warn-soft);
    overflow: hidden;
  }
  .orphans-head {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 4px 10px;
    width: 100%;
    padding: 9px 12px;
    border: 0;
    background: none;
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .orphans-head :global(.icon) {
    align-self: center;
    color: var(--warn);
  }
  .orphans-head .sub {
    flex: 1;
    color: var(--text-muted);
    font-size: var(--fs-small);
  }
  .orphans-head .toggle {
    color: var(--text-muted);
    font-size: var(--fs-small);
  }
  .orphan-list {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 8px;
    padding: 0 10px 10px;
  }
  .rail {
    position: relative;
  }
  .rail-empty {
    margin: 0;
    padding-left: 12px;
    border-left: 2px solid var(--border);
    color: var(--text-faint);
    font-size: var(--fs-small);
  }
  .slot {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    will-change: transform;
  }
  .rail.ready .slot {
    transition: transform 200ms ease;
  }
  .slot:not(.placed) {
    visibility: hidden;
  }
  .slot.is-active {
    z-index: 2;
  }
  .slot.is-active :global(.gc-card),
  .orphan-card.is-active :global(.gc-card) {
    border-color: var(--accent);
    box-shadow: var(--shadow-pop);
  }
</style>
