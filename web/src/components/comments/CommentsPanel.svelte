<script lang="ts">
  import type { ResolvedThread } from '../../../../src/shared/types';
  import '../../lib/comments/comments.css';
  import { firstLine, plural, relativeTime, threadLocationLabel } from '../../lib/comments/format';
  import { FILTERS, filterCounts, groupThreads, type ThreadFilter } from '../../lib/comments/panel';
  import { commentsFilter, setCommentsFilter } from '../../lib/comments/filter.svelte';
  import { addCommentKeys, clock } from '../../lib/comments/ui.svelte';
  import { editors } from '../../lib/editors.svelte';
  import OldSideBadge from './OldSideBadge.svelte';
  import { hasDiff } from '../../lib/features';
  import { settings } from '../../lib/settings.svelte';
  import { app, openLocation } from '../../lib/state.svelte';

  const filter = $derived(commentsFilter.value);

  const threads = $derived(app.review?.threads ?? []);
  const counts = $derived(filterCounts(threads));
  const groups = $derived(groupThreads(threads, app.review?.files ?? [], filter, { diff: hasDiff(app.review) }));
  const firstNotInDiff = $derived(groups.findIndex((g) => !g.inDiff));

  let list = $state<HTMLElement>();
  let focusedId = $state<string | null>(null);
  const flat = $derived(groups.flatMap((g) => g.threads.map((t) => ({ t, path: g.path }))));
  const tabStopId = $derived(flat.some((r) => r.t.id === focusedId) ? focusedId : (flat[0]?.t.id ?? null));

  async function open(t: ResolvedThread, path: string) {
    focusedId = t.id;
    const origin = document.activeElement;
    await openLocation({
      kind: 'review-file',
      path,
      side: t.side,
      line: t.resolution.startLine ?? t.resolution.nearLine ?? undefined,
      threadId: t.id,
    });
    // Moved on meanwhile (another row, the editor): leave focus where the user put it.
    if (document.activeElement === origin) editors.focusThread(path, t.id);
  }

  function focusRow(id: string | undefined) {
    if (!id) return;
    focusedId = id;
    list?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`)?.focus();
  }

  function onListKeydown(e: KeyboardEvent) {
    const i = flat.findIndex((r) => r.t.id === (document.activeElement as HTMLElement | null)?.dataset.row);
    let next: number | null = null;
    if (e.key === 'ArrowDown' || e.key === 'j') next = Math.min(flat.length - 1, i + 1);
    else if (e.key === 'ArrowUp' || e.key === 'k') next = Math.max(0, i - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = flat.length - 1;
    if (next == null || !flat.length) return;
    e.preventDefault();
    focusRow(flat[next]?.t.id);
  }

  function onFilterKeydown(e: KeyboardEvent) {
    const i = FILTERS.findIndex((f) => f.id === filter);
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = (i + 1) % FILTERS.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + FILTERS.length) % FILTERS.length;
    else if (e.key === 'ArrowDown' && flat.length) {
      e.preventDefault();
      focusRow(tabStopId ?? undefined);
      return;
    }
    if (next == null) return;
    e.preventDefault();
    setCommentsFilter(FILTERS[next]!.id);
    (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-filter="${filter}"]`)?.focus();
  }

  const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1);
  const dirname = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
</script>

<div class="gutter-comments panel">
  <div class="filters">
    <div class="seg" role="tablist" aria-label="Filter threads" tabindex="-1" onkeydown={onFilterKeydown}>
      {#each FILTERS as f (f.id)}
        <button
          type="button"
          role="tab"
          data-filter={f.id}
          aria-selected={filter === f.id}
          tabindex={filter === f.id ? 0 : -1}
          class:active={filter === f.id}
          onclick={() => setCommentsFilter(f.id)}
        >
          {f.label}<span class="n">{counts[f.id]}</span>
        </button>
      {/each}
    </div>
  </div>

  {#if threads.length === 0}
    <div class="empty-state">
      <p class="title">No comments yet</p>
      <p>Hover a line number and click <span class="plus">+</span> (drag to cover several lines), or select lines and press <kbd>{addCommentKeys}</kbd>{#if settings.vimKeys} (vim: <kbd>gcc</kbd>, or <kbd>gc</kbd> in VISUAL){/if}.</p>
    </div>
  {:else if groups.length === 0}
    <div class="empty-state">
      <p>No {filter === 'all' ? '' : filter} threads.</p>
      {#if filter !== 'all'}<button type="button" class="gc-link" onclick={() => setCommentsFilter('all')}>Show all {counts.all}</button>{/if}
    </div>
  {:else}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="list" bind:this={list} onkeydown={onListKeydown}>
      {#each groups as g, gi (`${g.inDiff}:${g.path}`)}
        {#if gi === firstNotInDiff}
          <div class="section" title="Files with comments that are not part of the current diff">Not in diff</div>
        {/if}
        <div class="file" title={g.path}>
          <span class="base">{basename(g.path)}</span>
          {#if dirname(g.path)}<span class="dir">{dirname(g.path)}</span>{/if}
          <span class="fcount">{g.threads.length}</span>
        </div>
        {#each g.threads as t (t.id)}
          {@const root = t.comments[0]}
          {@const replies = t.comments.length - 1}
          <button
            type="button"
            class="row"
            class:resolved={t.status === 'resolved'}
            data-row={t.id}
            tabindex={t.id === tabStopId ? 0 : -1}
            onfocus={() => (focusedId = t.id)}
            onclick={() => open(t, g.path)}
          >
            <span class="text">{root ? firstLine(root.body) || '(empty)' : '(no comments)'}</span>
            <span class="meta">
              {#if threadLocationLabel(t, { rendered: false })}<span class="where">{threadLocationLabel(t, { rendered: false })}</span>{/if}
              {#if t.side === 'old'}<OldSideBadge />{/if}
              {#if t.resolution.state === 'orphaned'}
                <span class="badge warn">outdated</span>
              {:else if t.resolution.state === 'changed'}
                <span class="badge warn" title="Code changed since comment">changed</span>
              {/if}
              {#if t.status === 'resolved'}<span class="badge success">resolved</span>{/if}
              <span class="spacer"></span>
              {#if root}<span class="author">{root.author}</span>{/if}
              {#if replies > 0}<span class="replies" title={plural(replies, 'reply', 'replies')}>↩ {replies}</span>{/if}
              {#if root}<time datetime={root.createdAt}>{relativeTime(t.comments[t.comments.length - 1]!.createdAt, clock.now)}</time>{/if}
            </span>
          </button>
        {/each}
      {/each}
    </div>
  {/if}
</div>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    min-height: 0;
    height: 100%;
  }
  .filters {
    flex: none;
    padding: 6px 8px;
    border-bottom: 1px solid var(--border);
  }
  .filters .seg {
    max-width: 100%;
    outline: none;
  }
  /* Four tabs fit the narrowest drawer (PANEL_MIN_WIDTH); a wider font shrinks them rather than spilling out. */
  .filters .seg button {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    padding: 0 6px;
  }
  .row:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  .n {
    color: var(--text-faint);
    font-weight: 400;
    font-variant-numeric: tabular-nums;
  }
  .list {
    overflow-y: auto;
    min-height: 0;
    flex: 1;
    padding-bottom: 8px;
  }
  .section {
    margin-top: 8px;
    padding: 6px 10px 2px;
    border-top: 1px solid var(--border);
    font-size: var(--fs-xs);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-faint);
  }
  .file {
    display: flex;
    align-items: baseline;
    gap: 6px;
    padding: 8px 10px 2px;
    font-size: var(--fs-small);
    min-width: 0;
  }
  .base {
    font-weight: 600;
    color: var(--text);
    white-space: nowrap;
  }
  .dir {
    color: var(--text-faint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    direction: rtl;
    text-align: left;
    min-width: 0;
    flex: 1;
  }
  .fcount {
    margin-left: auto;
    color: var(--text-faint);
    font-variant-numeric: tabular-nums;
  }
  .row {
    display: flex;
    flex-direction: column;
    gap: 1px;
    width: 100%;
    padding: 4px 10px 5px 18px;
    border: none;
    background: none;
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .row:hover {
    background: var(--bg-hover);
  }
  .row:focus {
    background: var(--bg-active);
  }
  .row.resolved .text {
    color: var(--text-muted);
  }
  .text {
    font-size: var(--fs-ui);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-xs);
    color: var(--text-faint);
    min-width: 0;
  }
  .where {
    font-family: var(--font-mono);
  }
  .spacer {
    flex: 1;
  }
  .author {
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .replies,
  time {
    white-space: nowrap;
  }
  .empty-state {
    padding: var(--sp-6) var(--sp-5);
    line-height: 1.5;
  }
  .empty-state p {
    margin: 0;
  }
  .plus {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    border-radius: var(--radius-xs);
    background: var(--accent);
    color: var(--accent-fg);
    font-weight: 600;
    line-height: 1;
  }
</style>
