<script lang="ts">
  import { renderMarkdown } from '../lib/comments/markdown';
  import { hasDiff, openThreadCount } from '../lib/features';
  import { viewedProgress } from '../lib/files';
  import { targetLabel } from '../lib/format';
  import { formatKeys } from '../lib/shortcuts';
  import { app } from '../lib/state.svelte';

  const review = $derived(app.review!);
  const progress = $derived(viewedProgress(review));
  const stats = $derived.by(() => {
    let add = 0;
    let del = 0;
    let generated = 0;
    for (const f of review.files) {
      if (f.additions > 0) add += f.additions;
      if (f.deletions > 0) del += f.deletions;
      if (f.generated) generated++;
    }
    return { add, del, generated };
  });
  const threadCounts = $derived.by(() => {
    const open = openThreadCount(review);
    return { open, resolved: review.threads.length - open };
  });
  const body = $derived(review.pr?.body?.trim() ? renderMarkdown(review.pr.body) : null);
</script>

<div class="overview">
  {#if review.pr}
    <h2><a href={review.pr.url} target="_blank" rel="noreferrer noopener">{review.pr.title}</a> <span class="faint">#{review.pr.number}</span></h2>
    <div class="meta">
      <span class="state {review.pr.state.toLowerCase()}">{review.pr.state.toLowerCase()}</span>
      <span>{review.pr.author}</span>
      <span class="mono faint">{review.pr.baseRef} ← {review.pr.headRef}</span>
    </div>
  {:else}
    <h2>{review.title}</h2>
    <div class="meta">
      {#if hasDiff(review)}<span class="mono faint">{targetLabel(review.target)}</span>{:else}<span class="faint">Files as they are on disk, no diff</span>{/if}
    </div>
  {/if}

  {#if !hasDiff(review)}
    <dl class="facts">
      <dt>Root</dt>
      <dd class="mono path" title={review.headRoot}>{review.headRoot}{review.editable ? '' : ' (read-only)'}</dd>
      <dt>Git</dt>
      <dd>{review.features.git ? 'git repository' : 'not a git repository'}</dd>
      <dt>Comments</dt>
      <dd>{threadCounts.open} open · {threadCounts.resolved} resolved</dd>
    </dl>
    <p class="faint">Browse the folder in the Files tab, or open any file with {formatKeys('Mod+P')}.</p>
  {:else}
    <dl class="facts">
      <dt>Files</dt>
      <dd>{review.files.length}{stats.generated ? ` (${stats.generated} generated)` : ''} · <span class="add-count">+{stats.add}</span> <span class="del-count">−{stats.del}</span></dd>
      <dt>Viewed</dt>
      <dd>{progress.viewed} / {progress.total}</dd>
      {#if review.base}
        <dt>Base</dt>
        <dd class="mono">{review.base.label} {review.base.shortOid ?? ''}</dd>
      {/if}
      <dt>Head</dt>
      <dd class="mono">{review.head.label} {review.head.shortOid ?? ''}</dd>
      <dt>Checkout</dt>
      <dd class="mono path" title={review.headRoot}>{review.headRoot}{review.editable ? '' : ' (read-only)'}</dd>
    </dl>
  {/if}

  {#if review.warnings.length > 0}
    <div class="warnings">
      {#each review.warnings as w, i (i)}<div>{w}</div>{/each}
    </div>
  {/if}

  {#if review.pr}
    <div class="desc">
      {#if body}
        <div class="markdown">{@html body}</div>
      {:else}
        <p class="faint">No description.</p>
      {/if}
    </div>
  {/if}
</div>

<style>
  .overview {
    padding: 12px 14px 24px;
    font-size: var(--fs-small);
  }
  h2 {
    margin: 0 0 6px;
    font-size: var(--fs-lg);
    font-weight: 600;
    line-height: 1.35;
  }
  h2 a {
    color: var(--text);
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    color: var(--text-muted);
  }
  .state {
    padding: 0 6px;
    border-radius: var(--radius-pill);
    background: var(--bg-hover);
    text-transform: capitalize;
    font-size: var(--fs-xs);
  }
  .state.open {
    background: var(--success-soft);
    color: var(--success-text);
  }
  .state.merged {
    background: color-mix(in srgb, var(--renamed) 15%, transparent);
    color: var(--renamed);
  }
  .facts {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 4px 12px;
    margin: 14px 0;
  }
  dt {
    color: var(--text-faint);
  }
  dd {
    margin: 0;
    min-width: 0;
  }
  .path {
    overflow-wrap: anywhere;
    font-size: var(--fs-xs);
  }
  .warnings {
    margin: 10px 0;
    padding: 8px 10px;
    border-radius: var(--radius);
    background: var(--warn-soft);
    color: var(--warn-text);
  }
  .desc {
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
    font-size: var(--fs-ui);
  }
</style>
