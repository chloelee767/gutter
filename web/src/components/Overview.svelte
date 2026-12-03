<script lang="ts">
  // A files review before a file is open (no root README): what is being reviewed, and how to start.
  import { openThreadCount } from '../lib/features';
  import { settings } from '../lib/settings.svelte';
  import { formatKeys } from '../lib/keys';
  import { app } from '../lib/state.svelte';

  const review = $derived(app.review!);
  const open = $derived(openThreadCount(review));
</script>

<div class="overview">
  <h2>{review.title}</h2>
  <div class="faint">Files as they are on disk, no diff</div>
  <dl class="facts">
    <dt>Root</dt>
    <dd class="mono path" title={review.headRoot}>{review.headRoot}{review.editable ? '' : ' (read-only)'}</dd>
    <dt>Git</dt>
    <dd>{review.features.git ? 'git repository' : 'not a git repository'}</dd>
    <dt>Comments</dt>
    <dd>{open} open · {review.threads.length - open} resolved</dd>
  </dl>
  {#if review.warnings.length > 0}
    <div class="banner warn warnings">
      {#each review.warnings as w, i (i)}<div>{w}</div>{/each}
    </div>
  {/if}
  <p class="muted">
    {#if settings.sidebarCollapsed}Show the file list (<kbd>{formatKeys('Mod+B')}</kbd>) and pick a file{:else}Pick a file in the file list{/if}
    or press <kbd>{formatKeys('Mod+P')}</kbd>.
  </p>
</div>

<style>
  .overview {
    padding: 12px 14px 24px;
    font-size: var(--fs-small);
  }
  h2 {
    margin: 0 0 4px;
    font-size: var(--fs-lg);
    font-weight: 600;
    line-height: 1.35;
  }
  .facts {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 4px 12px;
    margin: 12px 0;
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
    display: block;
    margin: 10px 0;
    border: 0;
    border-radius: var(--radius);
  }
  p {
    margin: 0;
  }
</style>
