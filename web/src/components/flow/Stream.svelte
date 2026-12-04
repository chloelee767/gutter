<script lang="ts">
  import { onMount } from 'svelte';
  import { renderMarkdown } from '../../lib/comments/markdown';
  import { reviewTree } from '../../lib/files';
  import { editors } from '../../lib/editors.svelte';
  import { CARD_HEADER_H, cardFor, dropCursorCardIfOffScreen, flow, inStream, setStreamScroller, settleStreamCursor, streamFile } from '../../lib/flow.svelte';
  import { vim } from '../../lib/vim/mode.svelte';
  import { settings } from '../../lib/settings.svelte';
  import { app } from '../../lib/state.svelte';
  import { workspace } from '../../lib/workspace.svelte';
  import FileCard from './FileCard.svelte';

  const INLINE_BREAKPOINT = 1000;

  let el: HTMLDivElement | undefined = $state();
  let scrollerH = $state(600);
  let scrollerW = $state(1200);

  const review = $derived(app.review!);
  const order = $derived(reviewTree(review).order);
  // Dragging a panel's edge across the breakpoint would switch every diff back and forth: decide on the drop.
  let layoutW = $state(1200);
  $effect(() => {
    if (!flow.resizing) layoutW = scrollerW;
  });
  const inline = $derived(settings.diffMode === 'inline' || layoutW < INLINE_BREAKPOINT);
  const body = $derived(review.pr?.body?.trim() ? renderMarkdown(review.pr.body) : null);

  let spyFrame = 0;

  /** The file under the top edge of the stream is the current one (file list highlight, `v`, `x`, `o`). */
  function spy(): void {
    spyFrame = 0;
    if (!el || !inStream()) return;
    const line = el.scrollTop + CARD_HEADER_H + 16;
    let current: string | null = order[0]?.path ?? null;
    for (const entry of order) {
      const card = cardFor(entry.path);
      if (!card || card.top() > line) break;
      current = entry.path;
    }
    flow.current = current;
    // The cursor stays in the window, like vim's: scrolled past, it moves to the code on screen. Not while typing
    // or selecting, and not while the keyboard is elsewhere (a comment box, the file list).
    if (settings.vimKeys && vim.mode === 'normal' && editors.hasEditorFocus()) settleStreamCursor()?.focus();
    else dropCursorCardIfOffScreen();
    workspace.currentPath = streamFile();
  }

  function onScroll(): void {
    if (!spyFrame) spyFrame = requestAnimationFrame(spy);
  }

  $effect(() => {
    void [flow.mode, order];
    onScroll();
  });

  onMount(() => {
    const node = el!;
    setStreamScroller(node);
    const ro = new ResizeObserver(() => {
      scrollerH = node.clientHeight;
      scrollerW = node.clientWidth;
    });
    ro.observe(node);
    return () => {
      ro.disconnect();
      setStreamScroller(null);
      cancelAnimationFrame(spyFrame);
    };
  });
</script>

<div class="stream" bind:this={el} onscroll={onScroll} data-flow-stream>
  <div class="column">
    <section class="intro">
      {#if review.pr}
        <h1><a href={review.pr.url} target="_blank" rel="noreferrer noopener">{review.pr.title}</a> <span class="num">#{review.pr.number}</span></h1>
      {:else}
        <h1>{review.title}</h1>
      {/if}
      {#if review.pr}
        <div class="meta">
          <span>{review.pr.author}</span>
          <span class="mono">{review.pr.baseRef} → {review.pr.headRef}</span>
        </div>
      {/if}
      {#each review.warnings as warning, i (i)}
        <div class="banner warn warning">{warning}</div>
      {/each}
      {#if body}
        <details class="desc">
          <summary>Description</summary>
          <div class="markdown">{@html body}</div>
        </details>
      {/if}
    </section>

    {#if el}
      {#each order as entry (entry.path)}
        <FileCard {entry} scroller={el} {scrollerH} {inline} />
      {/each}
    {/if}

    {#if order.length === 0}
      <div class="empty-state">No changes in this review.</div>
    {:else}
      <!-- Tall enough that the last card, however short, can scroll to the top and become the current file. -->
      <div class="end" style:min-height="{scrollerH - CARD_HEADER_H - 16}px">End of changes</div>
    {/if}
  </div>
</div>

<style>
  .stream {
    position: absolute;
    inset: 0;
    overflow-y: auto;
    overflow-x: hidden;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
  }
  .column {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 0 8px;
    min-width: 0;
  }
  .intro {
    padding: 8px 4px 4px;
  }
  h1 {
    margin: 0;
    font-size: var(--fs-xl);
    font-weight: 650;
    letter-spacing: -0.015em;
    line-height: 1.25;
  }
  h1 a {
    color: inherit;
  }
  .num {
    color: var(--text-faint);
    font-weight: 400;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 6px 16px;
    margin-top: 6px;
    color: var(--text-muted);
    font-size: var(--fs-small);
  }
  .warning {
    margin-top: 8px;
    border: 0;
    border-radius: var(--radius);
  }
  .desc {
    margin-top: 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg);
  }
  .desc summary {
    padding: 9px 14px;
    color: var(--text-muted);
    font-size: var(--fs-small);
    font-weight: 600;
    cursor: pointer;
    user-select: none;
  }
  .desc .markdown {
    padding: 2px 16px 14px;
    max-width: 860px;
  }
  .end {
    padding: 28px 0;
    text-align: center;
    color: var(--text-faint);
    font-size: var(--fs-small);
  }
</style>
