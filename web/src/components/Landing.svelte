<script lang="ts">
  import type { ReviewSummary } from '../../../src/shared/types';
  import { api } from '../lib/api';
  import { relativeTime } from '../lib/comments/format';
  import { targetLabel } from '../lib/format';
  import Icon from './Icon.svelte';

  let reviews = $state<ReviewSummary[] | null>(null);
  let error = $state<string | null>(null);
  let filter = $state('');

  const shown = $derived(
    (reviews ?? []).filter((r) => {
      const q = filter.trim().toLowerCase();
      if (!q) return true;
      return `${r.repoName} ${r.title} ${targetLabel(r.target)} ${r.repoRoot}`.toLowerCase().includes(q);
    }),
  );

  async function load() {
    try {
      reviews = await api.listReviews();
      error = null;
    } catch (err) {
      error = (err as Error).message;
    }
  }

  $effect(() => {
    document.title = 'gutter';
    void load();
  });
</script>

<div class="page">
  <header>
    <span class="logo">gutter</span>
    <span class="muted">local reviews</span>
  </header>
  <main>
    <div class="head">
      <h1>Reviews</h1>
      {#if reviews && reviews.length > 5}
        <input class="input filter" placeholder="Filter…" bind:value={filter} />
      {/if}
    </div>
    {#if error}
      <div class="empty">
        <p>Could not reach the gutter server: {error}</p>
        <button class="btn" onclick={load}>Retry</button>
      </div>
    {:else if reviews === null}
      <div class="empty muted">Loading…</div>
    {:else if reviews.length === 0}
      <div class="empty">
        <p>No reviews yet.</p>
        <p class="muted">Run <code>gutter</code> in a git repository (or <code>gutter main</code>, <code>gutter pr 123</code>), or <code>gutter &lt;folder&gt;</code> to review plain files.</p>
      </div>
    {:else}
      <ul class="list">
        {#each shown as r (r.id)}
          <li>
            <a class="row" href={`/r/${encodeURIComponent(r.id)}`}>
              <Icon name={r.target.kind === 'pr' ? 'pull-request' : r.target.kind === 'files' ? 'folder' : 'branch'} size={15} />
              <span class="main">
                <span class="title">{r.title}</span>
                <span class="sub"><span class="repo">{r.repoName}</span> · <span class="mono" class:tag={r.target.kind === 'files'}>{targetLabel(r.target)}</span></span>
              </span>
              <span class="meta">
                {#if r.openThreads > 0}<span class="threads"><Icon name="comment" size={13} />{r.openThreads}</span>{/if}
                <span class="faint" title={r.updatedAt}>{relativeTime(r.updatedAt)}</span>
              </span>
            </a>
          </li>
        {/each}
      </ul>
    {/if}
  </main>
</div>

<style>
  .tag {
    padding: 0 6px;
    border-radius: var(--radius-pill);
    background: var(--bg-hover);
    font-size: var(--fs-xs);
  }
  .page {
    height: 100%;
    overflow: auto;
    background: var(--bg);
  }
  header {
    display: flex;
    align-items: baseline;
    gap: 10px;
    height: var(--topbar-h);
    padding: 0 18px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elev);
    line-height: var(--topbar-h);
  }
  .logo {
    font-weight: 650;
    letter-spacing: -0.02em;
    color: var(--accent);
  }
  main {
    max-width: 860px;
    margin: 0 auto;
    padding: 28px 20px 60px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 12px;
  }
  h1 {
    margin: 0;
    font-size: var(--fs-xl);
    font-weight: 600;
  }
  .filter {
    max-width: 260px;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    overflow: hidden;
  }
  li + li {
    border-top: 1px solid var(--border);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 14px;
    color: var(--text);
  }
  .row:hover {
    background: var(--bg-hover);
    text-decoration: none;
  }
  .row > :global(.icon) {
    color: var(--text-muted);
  }
  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .title {
    font-weight: 550;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sub {
    color: var(--text-muted);
    font-size: var(--fs-small);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .repo {
    font-weight: 500;
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: var(--fs-small);
  }
  .threads {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--text-muted);
  }
  .empty {
    padding: 36px;
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius-lg);
    text-align: center;
  }
  .empty p {
    margin: 4px 0 12px;
  }
</style>
