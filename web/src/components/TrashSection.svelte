<script lang="ts">
  import { untrack } from 'svelte';
  import type { TrashedReviewSummary } from '../../../src/shared/types';
  import { api } from '../lib/api';
  import { failureText, runBulk } from '../lib/bulk';
  import { relativeTime } from '../lib/comments/format';
  import { purgeIn } from '../lib/format';
  import { emptySelection, pruneTo, selectAll, toggle } from '../lib/selection';
  import { pushToast } from '../lib/toasts.svelte';
  import Icon from './Icon.svelte';

  let { items, onchange }: { items: TrashedReviewSummary[]; onchange: () => void } = $props();

  let open = $state(false);
  let selection = $state(emptySelection);
  /** Ids waiting for the "Delete for good?" confirmation. */
  let confirming = $state<string[] | null>(null);
  let busy = $state(false);

  const ids = $derived(items.map((r) => r.id));
  const allSelected = $derived(ids.length > 0 && ids.every((id) => selection.ids.has(id)));

  // Purged or restored rows must not stay selected.
  $effect(() => {
    const current = untrack(() => selection);
    const next = pruneTo(current, ids);
    if (next.ids.size !== current.ids.size || next.anchor !== current.anchor) selection = next;
  });

  async function act(action: 'restore' | 'purge', target: string[]) {
    if (busy || target.length === 0) return;
    busy = true;
    confirming = null;
    const titles = new Map(items.map((r) => [r.id, r.title]));
    try {
      const result = await runBulk(target, action === 'restore' ? api.restoreReview : api.purgeReview);
      if (result.failed.length > 0) pushToast(failureText(result.failed, titles), 'error');
    } finally {
      busy = false;
      onchange();
    }
  }

  function select(e: MouseEvent & { currentTarget: HTMLInputElement }, id: string) {
    selection = toggle(selection, id, ids, e.shiftKey);
    // The browser already flipped the box; a range only adds, so a box that stays selected must be put back.
    e.currentTarget.checked = selection.ids.has(id);
  }

  function dismissConfirm() {
    confirming = null;
  }
</script>

{#if items.length > 0}
  <section class="trash" aria-label="Trash">
    <div class="head">
      <button class="toggle" aria-expanded={open} onclick={() => (open = !open)}>
        <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
        <Icon name="trash" size={14} />
        Trash ({items.length})
      </button>
      <button class="btn sm danger" disabled={busy} onclick={() => (confirming = [...ids])}>Empty trash</button>
    </div>

    {#if confirming}
      <div
        class="confirm"
        role="alertdialog"
        aria-label="Confirm delete for good"
        tabindex="-1"
        onkeydown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            dismissConfirm();
          }
        }}
      >
        <span>
          {#if confirming.length === 1}
            Delete 1 review for good? This removes its comments.
          {:else}
            Delete {confirming.length} reviews for good? This removes their comments.
          {/if}
        </span>
        <span class="spacer"></span>
        <button type="button" class="btn sm ghost" onclick={dismissConfirm}>Cancel</button>
        <!-- svelte-ignore a11y_autofocus -->
        <button type="button" class="btn sm danger-solid" autofocus disabled={busy} onclick={() => confirming && act('purge', confirming)}>Confirm</button>
      </div>
    {/if}

    {#if open}
      <div class="select-row">
        <label class="select-all"><input type="checkbox" checked={allSelected} onchange={() => (selection = allSelected ? emptySelection : selectAll(ids))} />Select all</label>
      </div>
      {#if selection.ids.size > 0}
        <div class="bar" role="toolbar" aria-label="Trash selection">
          <span>{selection.ids.size} selected:</span>
          <button class="btn sm" disabled={busy} onclick={() => act('restore', [...selection.ids])}>Restore</button>
          <button class="btn sm danger" disabled={busy} onclick={() => (confirming = [...selection.ids])}>Delete forever</button>
          <button class="btn sm" onclick={() => (selection = emptySelection)}>Clear</button>
        </div>
      {/if}
      <ul class="list">
        {#each items as r (r.id)}
          <li class="item" class:selected={selection.ids.has(r.id)}>
            <input
              type="checkbox"
              class="pick"
              aria-label={`Select ${r.title}`}
              checked={selection.ids.has(r.id)}
              onclick={(e) => select(e, r.id)}
            />
            <span class="main">
              <span class="title">{r.title}</span>
              <span class="sub"><span class="repo">{r.repoName}</span> · deleted {relativeTime(r.deletedAt)} · {purgeIn(r.purgeAt, Date.now())}</span>
            </span>
            <button class="btn sm" disabled={busy} onclick={() => act('restore', [r.id])}>Restore</button>
            <button class="btn sm danger" disabled={busy} onclick={() => (confirming = [r.id])}>Delete forever</button>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/if}

<style>
  .trash {
    margin-top: 24px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 8px;
  }
  .toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 4px;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--text-muted);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }
  .toggle:hover {
    color: var(--text);
  }
  .confirm {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin: 0 0 8px;
    padding: 5px 8px;
    border-radius: var(--radius-sm);
    background: var(--danger-soft);
    font-size: var(--fs-small);
    color: var(--text);
  }
  .spacer {
    flex: 1;
  }
  .select-row {
    margin-bottom: 8px;
  }
  .select-all {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--text-muted);
    font-size: var(--fs-small);
    cursor: pointer;
  }
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
    padding: 6px 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--accent-soft);
    font-size: var(--fs-small);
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
    padding: 8px 12px;
    user-select: none; /* shift-click selects a range, not text */
  }
  .item.selected {
    background: var(--accent-soft);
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
  .item .btn {
    flex: none;
  }
</style>
