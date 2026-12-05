<script lang="ts">
  import { untrack } from 'svelte';
  import type { ReviewSummary, TrashedReviewSummary } from '../../../src/shared/types';
  import { afterAddUrl, pendingLabel } from '../lib/addinput';
  import { api } from '../lib/api';
  import { failureText, runBulk } from '../lib/bulk';
  import { relativeTime } from '../lib/comments/format';
  import { revsLabel } from '../lib/format';
  import { emptySelection, pruneTo, selectAll, toggle } from '../lib/selection';
  import { pushToast } from '../lib/toasts.svelte';
  import AddReview, { type AddRequest } from './AddReview.svelte';
  import Icon from './Icon.svelte';
  import Revs from './Revs.svelte';
  import TopBar from './TopBar.svelte';
  import TrashSection from './TrashSection.svelte';

  interface PendingAdd {
    key: number;
    label: string;
    request: AddRequest;
    error: string | null;
  }

  let reviews = $state<ReviewSummary[] | null>(null);
  let error = $state<string | null>(null);
  let trash = $state<TrashedReviewSummary[]>([]);
  let trashError = $state<string | null>(null);
  let filter = $state('');
  let selection = $state(emptySelection);
  let pending = $state<PendingAdd[]>([]);
  let deleting = $state(false);
  let nextKey = 1;

  const shown = $derived(
    (reviews ?? []).filter((r) => {
      const q = filter.trim().toLowerCase();
      if (!q) return true;
      return `${r.repoName} ${r.title} ${revsLabel(r)} ${r.repoRoot}`.toLowerCase().includes(q);
    }),
  );
  const shownIds = $derived(shown.map((r) => r.id));
  const allShownSelected = $derived(shownIds.length > 0 && shownIds.every((id) => selection.ids.has(id)));

  // Hidden or deleted rows must not stay selected, or a bulk delete would act on rows the user cannot see.
  $effect(() => {
    const current = untrack(() => selection);
    const next = pruneTo(current, shownIds);
    if (next.ids.size !== current.ids.size || next.anchor !== current.anchor) selection = next;
  });

  async function reload() {
    // Independent: a trash failure must not hide the review list.
    const [list, trashed] = await Promise.allSettled([api.listReviews(), api.listTrash()]);
    if (list.status === 'fulfilled') {
      reviews = list.value;
      error = null;
    } else {
      error = (list.reason as Error).message;
    }
    if (trashed.status === 'fulfilled') {
      trash = trashed.value;
      trashError = null;
    } else {
      trashError = (trashed.reason as Error).message;
    }
  }

  function titleOf(): Map<string, string> {
    return new Map([...trash, ...(reviews ?? [])].map((r) => [r.id, r.title]));
  }

  $effect(() => {
    document.title = 'gutter';
    void reload();
  });

  // Back/forward can restore the page from the bfcache as it was before the navigation.
  function onpageshow(e: PageTransitionEvent) {
    if (e.persisted) void reload();
  }

  function startAdd(request: AddRequest) {
    const key = nextKey++;
    pending.unshift({ key, label: pendingLabel(request.inspection, request.choice?.mode), request, error: null });
    void runAdd(key, request);
  }

  async function runAdd(key: number, request: AddRequest) {
    const row = () => pending.find((p) => p.key === key);
    const label = pendingLabel(request.inspection, request.choice?.mode);
    const retried = row();
    if (retried) retried.error = null;
    try {
      const result = await api.openInput(request.input, request.choice);
      // A dismissed row means the user stopped waiting: add it to the list but do not pull them away.
      const dismissed = row() === undefined;
      const url = afterAddUrl(result, request.inspection);
      if (!result.restored && !dismissed) {
        // Going back must not show a spinner for an add that already finished.
        dismissAdd(key);
        window.location.assign(url);
        return;
      }
      dismissAdd(key);
      await reload();
      if (result.restored) pushToast(`Restored ${label} from trash`, 'info', { label: 'Open', run: () => window.location.assign(url) });
    } catch (err) {
      const failed = row();
      if (failed) failed.error = (err as Error).message;
    }
  }

  function dismissAdd(key: number) {
    pending = pending.filter((p) => p.key !== key);
  }

  function select(e: MouseEvent & { currentTarget: HTMLInputElement }, id: string) {
    selection = toggle(selection, id, shownIds, e.shiftKey);
    // The browser already flipped the box; a range only adds, so a box that stays selected must be put back.
    e.currentTarget.checked = selection.ids.has(id);
  }

  function toggleAll() {
    selection = allShownSelected ? emptySelection : selectAll(shownIds);
  }

  async function deleteReviews(ids: string[]) {
    if (deleting || ids.length === 0) return;
    deleting = true;
    const titles = titleOf();
    const result = await runBulk(ids, api.deleteReview);
    await reload();
    deleting = false;
    if (result.done.length > 0) {
      const n = result.done.length;
      pushToast(`Moved ${n} ${n === 1 ? 'review' : 'reviews'} to trash`, 'info', { label: 'Undo', run: () => undoDelete(result.done) });
    }
    reportFailures(result.failed, titles);
  }

  async function undoDelete(ids: string[]) {
    const result = await runBulk(ids, api.restoreReview);
    await reload();
    reportFailures(result.failed, titleOf());
  }

  function reportFailures(failed: { id: string; message: string }[], titles: Map<string, string>) {
    if (failed.length > 0) pushToast(failureText(failed, titles), 'error');
  }
</script>

<svelte:window {onpageshow} />

<div class="page">
  <TopBar />
  <main>
    <AddReview onsubmit={startAdd} />
    <div class="head">
      <h1>Reviews</h1>
      {#if shownIds.length > 0}
        <label class="select-all"><input type="checkbox" checked={allShownSelected} onchange={toggleAll} />Select all</label>
      {/if}
      {#if reviews && reviews.length > 5}
        <input class="input filter" placeholder="Filter…" bind:value={filter} />
      {/if}
    </div>
    {#if selection.ids.size > 0}
      <div class="bar" role="toolbar" aria-label="Selection">
        <span>{selection.ids.size} selected:</span>
        <button class="btn sm danger" disabled={deleting} onclick={() => deleteReviews([...selection.ids])}>Delete</button>
        <button class="btn sm" onclick={() => (selection = emptySelection)}>Clear</button>
      </div>
    {/if}
    {#if error}
      <div class="empty-state empty">
        <p>Could not reach the gutter server: {error}</p>
        <button class="btn sm" onclick={reload}>Retry</button>
      </div>
    {:else if reviews === null}
      <div class="empty-state">Loading…</div>
    {:else if reviews.length === 0 && pending.length === 0}
      <div class="empty-state empty">
        <p class="title">No reviews yet.</p>
        <p>Add one above, or run <code>gutter</code> in a git repository (or <code>gutter main</code>, <code>gutter pr 123</code>), or <code>gutter &lt;folder&gt;</code> to review plain files.</p>
      </div>
    {:else}
      <ul class="list">
        {#each pending as p (p.key)}
          <li class="item pending" class:failed={p.error !== null}>
            {#if p.error === null}
              <Icon name="refresh" size={16} class="spin" />
              <span class="main">
                <span class="title">Adding {p.label}…</span>
                {#if p.request.inspection.kind === 'pr'}<span class="sub">a first clone can take minutes</span>{/if}
              </span>
              <button class="btn sm ghost" onclick={() => dismissAdd(p.key)}>Dismiss</button>
            {:else}
              <Icon name="alert" size={16} />
              <span class="main">
                <span class="title">Could not add {p.label}</span>
                <span class="sub err">{p.error}</span>
              </span>
              <button class="btn sm" onclick={() => runAdd(p.key, p.request)}>Retry</button>
              <button class="btn sm ghost" onclick={() => dismissAdd(p.key)}>Dismiss</button>
            {/if}
          </li>
        {/each}
        {#each shown as r (r.id)}
          <li class="item" class:selected={selection.ids.has(r.id)}>
            <input
              type="checkbox"
              class="pick"
              aria-label={`Select ${r.title}`}
              checked={selection.ids.has(r.id)}
              onclick={(e) => select(e, r.id)}
            />
            <a class="row" href={`/r/${encodeURIComponent(r.id)}`}>
              <Icon name={r.target.kind === 'pr' ? 'pull-request' : r.target.kind === 'files' ? 'folder' : 'branch'} size={16} />
              <span class="main">
                <span class="title">{r.title}</span>
                <span class="sub"><span class="repo">{r.repoName}</span> · {#if r.target.kind === 'files'}<span class="badge">files</span>{:else}<Revs review={r} />{/if}</span>
              </span>
              <span class="meta">
                {#if r.openThreads > 0}<span class="threads"><Icon name="comment" size={14} />{r.openThreads}</span>{/if}
                <span class="faint" title={r.updatedAt}>{relativeTime(r.updatedAt)}</span>
              </span>
            </a>
            <button class="icon-btn trash" aria-label={`Move ${r.title} to trash`} title="Move to trash" disabled={deleting} onclick={() => deleteReviews([r.id])}>
              <Icon name="trash" size={14} />
            </button>
          </li>
        {/each}
      </ul>
      {#if reviews.length > 0 && shown.length === 0}
        <p class="none faint">No reviews match the filter.</p>
      {/if}
    {/if}
    <TrashSection items={trash} onchange={() => void reload()} />
    {#if trashError}
      <p class="none faint">
        Could not load the trash: {trashError}
        <button class="btn sm ghost" onclick={reload}>Retry</button>
      </p>
    {/if}
  </main>
</div>

<style>
  .page {
    height: 100%;
    overflow: auto;
    background: var(--bg);
  }
  main {
    max-width: 860px;
    margin: 0 auto;
    padding: 16px 20px 60px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 12px;
  }
  .select-all {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--text-muted);
    font-size: var(--fs-small);
    cursor: pointer;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
    padding: 6px 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--accent-soft);
    font-size: var(--fs-small);
  }
  .none {
    text-align: center;
  }
  h1 {
    margin: 0;
    font-size: var(--fs-xl);
    font-weight: 600;
  }
  .filter {
    max-width: 260px;
    margin-left: auto;
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    overflow: hidden;
  }
  .item + .item {
    border-top: 1px solid var(--border);
  }
  .item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding-left: 12px;
  }
  .item:not(.pending) {
    user-select: none; /* shift-click selects a range, not text */
  }
  .item:hover {
    background: var(--bg-hover);
  }
  .item.selected {
    background: var(--accent-soft);
  }
  .row {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 0;
    color: var(--text);
  }
  .row:hover {
    text-decoration: none;
  }
  .row > :global(.icon),
  .pending > :global(.icon) {
    color: var(--text-muted);
  }
  .trash {
    margin-right: 8px;
    opacity: 0;
  }
  .item:hover .trash,
  .item:focus-within .trash {
    opacity: 1;
  }
  @media (hover: none) {
    .trash {
      opacity: 1;
    }
  }
  .pending {
    padding: 8px 12px;
  }
  .pending :global(.spin) {
    animation: spin 1s linear infinite;
  }
  .pending.failed > :global(.icon),
  .sub.err {
    color: var(--danger-text);
  }
  .sub.err {
    white-space: normal;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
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
    margin: 0;
  }
</style>
