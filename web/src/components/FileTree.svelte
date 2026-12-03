<script lang="ts">
  import type { FileEntry } from '../../../src/shared/types';
  import { openFile } from '../lib/actions';
  import { setViewed, reviewTree, viewedProgress } from '../lib/files';
  import { statusLetter, statusWord } from '../lib/format';
  import { fuzzyFilter, highlightSegments } from '../lib/fuzzy';
  import { loadLocal, saveLocal, settings } from '../lib/settings.svelte';
  import { app } from '../lib/state.svelte';
  import { ancestorKeys, buildFileTree, GENERATED_GROUP_KEY, visibleRows, type Row } from '../lib/tree';
  import { workspace } from '../lib/workspace.svelte';
  import Icon from './Icon.svelte';

  const ROW_H = 24;
  const OVERSCAN = 12;

  const review = $derived(app.review!);
  const storageKey = $derived(`gutter.tree.${review.id}`);

  let collapsed = $state<Record<string, true>>({});
  let generatedOpen = $state(false);
  let filter = $state('');
  let selectedKey = $state<string | null>(null);
  let scrollTop = $state(0);
  let viewportH = $state(400);
  let listEl: HTMLDivElement | undefined = $state();
  let filterEl: HTMLInputElement | undefined = $state();

  $effect.pre(() => {
    const saved = loadLocal<{ collapsed?: string[]; generatedOpen?: boolean }>(storageKey, {});
    collapsed = Object.fromEntries((saved.collapsed ?? []).map((k) => [k, true as const]));
    generatedOpen = saved.generatedOpen ?? false;
  });

  function persist() {
    saveLocal(storageKey, { collapsed: Object.keys(collapsed), generatedOpen });
  }

  const matches = $derived.by(() => {
    if (!filter.trim()) return null;
    const ranked = fuzzyFilter(review.files, filter, (f) => f.path);
    return new Map(ranked.map((r) => [r.item.path, r.match.positions]));
  });

  const tree = $derived(matches ? buildFileTree(review.files.filter((f) => matches!.has(f.path))) : reviewTree(review));

  const rows: Row[] = $derived(
    visibleRows(tree, (key) => {
      if (key === GENERATED_GROUP_KEY) return matches ? false : !generatedOpen;
      return matches ? false : !!collapsed[key];
    }),
  );

  const totals = $derived.by(() => {
    let add = 0;
    let del = 0;
    for (const f of review.files) {
      if (f.additions > 0) add += f.additions;
      if (f.deletions > 0) del += f.deletions;
    }
    return { add, del, ...viewedProgress(review) };
  });

  const start = $derived(Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN));
  const end = $derived(Math.min(rows.length, Math.ceil((scrollTop + viewportH) / ROW_H) + OVERSCAN));
  const visible = $derived(rows.slice(start, end).map((row, i) => ({ row, index: start + i })));

  function toggle(row: Row) {
    if (row.kind === 'group') {
      generatedOpen = !generatedOpen;
    } else if (row.kind === 'dir') {
      if (collapsed[row.key]) delete collapsed[row.key];
      else collapsed[row.key] = true;
    }
    persist();
  }

  function activate(row: Row, opts: { focusEditor?: boolean } = {}) {
    selectedKey = row.key;
    if (row.kind === 'file') openFile(row.node.path, opts);
    else toggle(row);
  }

  function scrollToIndex(index: number) {
    if (!listEl) return;
    const top = index * ROW_H;
    if (top < listEl.scrollTop) listEl.scrollTop = top;
    else if (top + ROW_H > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = top + ROW_H - listEl.clientHeight;
  }

  /** Expands the folders holding `path` (a filter already shows every match). */
  function expandTo(path: string) {
    if (matches) return;
    let changed = false;
    for (const key of ancestorKeys(tree, path)) {
      if (key === GENERATED_GROUP_KEY) {
        if (!generatedOpen) {
          generatedOpen = true;
          changed = true;
        }
      } else if (collapsed[key]) {
        delete collapsed[key];
        changed = true;
      }
    }
    if (changed) persist();
  }

  /** Scrolls to the file's row once the rows reflect expandTo. */
  function scrollToFile(path: string, opts: { select?: boolean } = {}) {
    queueMicrotask(() => {
      const i = rows.findIndex((r) => r.kind === 'file' && r.node.path === path);
      if (i < 0) return;
      if (opts.select) selectedKey = rows[i].key;
      scrollToIndex(i);
    });
  }

  // Reveal the current file: expand its ancestors and scroll to it.
  let lastRevealed: string | null = null;
  $effect(() => {
    const path = workspace.currentPath;
    if (!path || path === lastRevealed) return;
    lastRevealed = path;
    expandTo(path);
    selectedKey = null;
    scrollToFile(path);
  });

  // One-shot (Ctrl-w h): remounting the tree later, e.g. reopening the sidebar, must not take focus.
  $effect(() => {
    if (!workspace.treeFocusPending || !listEl) return;
    workspace.treeFocusPending = false;
    const path = workspace.currentPath;
    if (path) {
      expandTo(path);
      scrollToFile(path, { select: true });
    }
    listEl.focus();
  });

  function selectedIndex(): number {
    if (selectedKey) {
      const i = rows.findIndex((r) => r.key === selectedKey);
      if (i >= 0) return i;
    }
    const cur = workspace.currentPath;
    return cur ? rows.findIndex((r) => r.kind === 'file' && r.node.path === cur) : -1;
  }

  function onListKey(e: KeyboardEvent) {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    let i = selectedIndex();
    const row = rows[i];
    switch (e.key) {
      case 'ArrowDown':
      case 'j':
        i = Math.min(rows.length - 1, i + 1);
        break;
      case 'ArrowUp':
      case 'k':
        if (i <= 0 && e.key === 'ArrowUp') {
          filterEl?.focus();
          e.preventDefault();
          return;
        }
        i = Math.max(0, i - 1);
        break;
      case 'Home':
        i = 0;
        break;
      case 'End':
        i = rows.length - 1;
        break;
      case 'ArrowRight':
      case 'l':
        if (row && row.kind !== 'file' && row.collapsed) toggle(row);
        else i = Math.min(rows.length - 1, i + 1);
        break;
      case 'ArrowLeft':
      case 'h':
        if (row && row.kind !== 'file' && !row.collapsed) toggle(row);
        else if (row) {
          for (let p = i - 1; p >= 0; p--) {
            if (rows[p].depth < row.depth) {
              i = p;
              break;
            }
          }
        }
        break;
      case 'Enter':
      case ' ':
        if (row) activate(row, { focusEditor: settings.vimKeys && e.key === 'Enter' });
        e.preventDefault();
        return;
      case '/':
        if (!settings.vimKeys) return;
        filterEl?.focus();
        e.preventDefault();
        return;
      case 'v':
        if (row?.kind === 'file') void setViewed(row.node.entry, !row.node.entry.viewed);
        e.preventDefault();
        return;
      default:
        return;
    }
    e.preventDefault();
    if (rows[i]) {
      selectedKey = rows[i].key;
      scrollToIndex(i);
    }
  }

  function onFilterKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const first = rows.findIndex((r) => r.kind === 'file');
      if (first >= 0) selectedKey = rows[first].key;
      listEl?.focus();
    } else if (e.key === 'Enter') {
      const first = rows.find((r) => r.kind === 'file');
      if (first) activate(first);
    } else if (e.key === 'Escape') {
      if (filter) {
        filter = '';
        e.stopPropagation();
      } else {
        listEl?.focus();
      }
    }
  }

  function nameSegments(entry: FileEntry, name: string) {
    const positions = matches?.get(entry.path);
    if (!positions) return [{ text: name, hit: false }];
    return highlightSegments(name, positions, entry.path.length - name.length);
  }

  function counts(entry: FileEntry): string {
    if (entry.binary) return 'bin';
    return '';
  }
</script>

<div class="tree-pane">
  <div class="filter">
    <input
      class="input"
      placeholder="Filter files…"
      bind:value={filter}
      bind:this={filterEl}
      onkeydown={onFilterKey}
      data-vim-pane="tree-filter"
      spellcheck="false"
      autocomplete="off"
    />
  </div>
  <div class="summary">
    <span>{review.files.length} {review.files.length === 1 ? 'file' : 'files'}</span>
    <span class="add-count">+{totals.add}</span>
    <span class="del-count">−{totals.del}</span>
    <span class="spacer"></span>
    <span class="muted" title="Viewed files (generated files not counted)">{totals.viewed}/{totals.total} viewed</span>
  </div>
  <div
    class="list"
    role="tree"
    tabindex="0"
    data-vim-pane="tree"
    bind:this={listEl}
    bind:clientHeight={viewportH}
    onscroll={(e) => (scrollTop = (e.currentTarget as HTMLElement).scrollTop)}
    onkeydown={onListKey}
  >
    {#if rows.length === 0}
      <div class="empty muted">{filter ? 'No matching files' : 'No changes'}</div>
    {/if}
    <div class="spacer-box" style:height="{rows.length * ROW_H}px">
      {#each visible as { row, index } (row.key)}
        {@const isCurrent = row.kind === 'file' && row.node.path === workspace.currentPath}
        <div
          class="row {row.kind}"
          class:current={isCurrent}
          class:selected={row.key === selectedKey}
          class:generated={row.kind === 'file' && row.node.entry.generated}
          style:transform="translateY({index * ROW_H}px)"
          style:padding-left="{6 + row.depth * 12}px"
          role="treeitem"
          aria-selected={isCurrent}
          aria-expanded={row.kind === 'file' ? undefined : !row.collapsed}
          tabindex="-1"
          onclick={() => activate(row)}
          onkeydown={() => {}}
        >
          {#if row.kind === 'file'}
            {@const e = row.node.entry}
            <span class="status st-{statusLetter(e.status)}" title={statusWord(e.status)}>{statusLetter(e.status)}</span>
            <span class="name" title={e.oldPath ? `${e.oldPath} → ${e.path}` : e.path}>
              {#each nameSegments(e, row.node.name) as seg, si (si)}{#if seg.hit}<mark>{seg.text}</mark>{:else}{seg.text}{/if}{/each}
              {#if matches}<span class="dir faint">{row.node.path.slice(0, row.node.path.length - row.node.name.length - 1)}</span>{/if}
            </span>
            {#if e.threadCount > 0}<span class="threads" title="Open comment threads"><Icon name="comment" size={12} />{e.threadCount}</span>{/if}
            <span class="counts">
              {#if e.binary}<span class="faint">{counts(e)}</span>{:else}
                {#if e.additions > 0}<span class="add-count">+{e.additions}</span>{/if}
                {#if e.deletions > 0}<span class="del-count">−{e.deletions}</span>{/if}
              {/if}
            </span>
            <button
              class="viewed"
              class:on={e.viewed}
              title={e.viewed ? 'Viewed (click to unmark)' : 'Mark as viewed'}
              aria-label={e.viewed ? 'Unmark viewed' : 'Mark viewed'}
              onclick={(ev) => {
                ev.stopPropagation();
                void setViewed(e, !e.viewed);
              }}
            >
              {#if e.viewed}<Icon name="check" size={12} />{/if}
            </button>
          {:else if row.kind === 'dir'}
            <span class="chev"><Icon name={row.collapsed ? 'chevron-right' : 'chevron-down'} size={12} /></span>
            <span class="name dirname" title={row.node.path}>{row.node.name}</span>
            {#if row.collapsed}<span class="faint count">{row.node.fileCount}</span>{/if}
          {:else}
            <span class="chev"><Icon name={row.collapsed ? 'chevron-right' : 'chevron-down'} size={12} /></span>
            <span class="name group-label">{row.label}</span>
            <span class="faint count">{row.count}</span>
          {/if}
        </div>
      {/each}
    </div>
  </div>
</div>

<style>
  .tree-pane {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .filter {
    padding: 8px 8px 4px;
  }
  .summary {
    display: flex;
    gap: 6px;
    padding: 2px 10px 6px;
    font-size: var(--fs-xs);
    color: var(--text-muted);
    border-bottom: 1px solid var(--border);
  }
  .spacer {
    flex: 1;
  }
  .list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    position: relative;
    outline: none;
  }
  .spacer-box {
    position: relative;
  }
  .row {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 24px;
    display: flex;
    align-items: center;
    gap: 5px;
    padding-right: 6px;
    cursor: pointer;
    font-size: var(--fs-small);
    user-select: none;
  }
  .row:hover {
    background: var(--bg-hover);
  }
  .row.current {
    background: var(--bg-active);
  }
  .list:focus-visible .row.selected,
  .list:focus .row.selected {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  .row.generated {
    opacity: 0.62;
  }
  .status {
    width: 12px;
    flex: none;
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    font-weight: 600;
    text-align: center;
  }
  .chev {
    width: 12px;
    flex: none;
    color: var(--text-faint);
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dirname {
    color: var(--text-muted);
  }
  .group-label {
    font-weight: 600;
    color: var(--text-muted);
    text-transform: uppercase;
    font-size: var(--fs-xs);
    letter-spacing: 0.04em;
  }
  .dir {
    margin-left: 6px;
    font-size: var(--fs-xs);
  }
  mark {
    background: none;
    color: var(--accent);
    font-weight: 600;
  }
  .count {
    font-size: var(--fs-xs);
  }
  .threads {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    color: var(--accent);
    font-size: var(--fs-xs);
  }
  .counts {
    display: inline-flex;
    gap: 4px;
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
  }
  .viewed {
    flex: none;
    width: 15px;
    height: 15px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-xs);
    background: var(--bg);
    cursor: pointer;
    color: var(--accent-fg);
  }
  .viewed:hover {
    border-color: var(--accent);
  }
  .viewed.on {
    background: var(--accent);
    border-color: var(--accent);
  }
  .empty {
    padding: 14px;
    font-size: var(--fs-small);
  }
</style>
