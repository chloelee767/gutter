<script lang="ts">
  import { onMount } from 'svelte';
  import { renderMarkdown } from '../../lib/comments/markdown';
  import { reviewTree } from '../../lib/files';
  import { editors } from '../../lib/editors.svelte';
  import { cardFor, dropCursorCardIfOffScreen, flow, inStream, setStreamScroller, settleStreamCursor, streamFile } from '../../lib/flow.svelte';
  import { vim } from '../../lib/vim/mode.svelte';
  import { targetLabel } from '../../lib/format';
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
  const inline = $derived(settings.diffMode === 'inline' || scrollerW < INLINE_BREAKPOINT);
  const body = $derived(review.pr?.body?.trim() ? renderMarkdown(review.pr.body) : null);
  const totals = $derived.by(() => {
    let add = 0;
    let del = 0;
    for (const f of review.files) {
      add += Math.max(0, f.additions);
      del += Math.max(0, f.deletions);
    }
    return { add, del };
  });

  let spyFrame = 0;

  /** The file under the top edge of the stream is the current one (file list highlight, `v`, `x`, `o`). */
  function spy(): void {
    spyFrame = 0;
    if (!el || !inStream()) return;
    const line = el.scrollTop + 56;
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
      <div class="meta">
        {#if review.pr}
          <span>{review.pr.author}</span>
          <span class="mono">{review.pr.baseRef} ← {review.pr.headRef}</span>
        {:else}
          <span class="mono">{targetLabel(review.target)}</span>
        {/if}
        <span>{order.length} {order.length === 1 ? 'file' : 'files'}</span>
        <span class="mono"><span class="add-count">+{totals.add}</span> <span class="del-count">−{totals.del}</span></span>
      </div>
      {#each review.warnings as warning, i (i)}
        <div class="warning">{warning}</div>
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
      <div class="empty">No changes in this review.</div>
    {:else}
      <div class="end">End of changes</div>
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
    gap: 14px;
    padding: 4px 18px 40vh 6px;
    min-width: 0;
  }
  .intro {
    padding: 14px 6px 6px;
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
    gap: 6px 16px;
    margin-top: 6px;
    color: var(--text-muted);
    font-size: var(--fs-small);
  }
  .warning {
    margin-top: 8px;
    padding: 6px 10px;
    border-radius: var(--radius);
    background: var(--warn-soft);
    color: var(--warn-text);
    font-size: var(--fs-small);
  }
  .desc {
    margin-top: 12px;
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
  .end,
  .empty {
    padding: 28px 0;
    text-align: center;
    color: var(--text-faint);
    font-size: var(--fs-small);
  }
</style>
