<script lang="ts">
  // Files review sidebar tree: folders load on expand (`/tree`), open-comment counts roll up onto folders.
  import { untrack } from 'svelte';
  import type { TreeListing } from '../../../src/shared/types';
  import { openFile } from '../lib/actions';
  import { api, ApiRequestError } from '../lib/api';
  import { ensureAllFiles } from '../lib/files';
  import { expandedKey, loadedAncestors, pruneListings, rollUpCounts, visibleFolderRows, type FolderRow } from '../lib/foldertree';
  import { fuzzyFilter, highlightSegments } from '../lib/fuzzy';
  import { loadLocal, saveLocal, settings } from '../lib/settings.svelte';
  import { app } from '../lib/state.svelte';
  import { allFiles, workspace } from '../lib/workspace.svelte';
  import Icon from './Icon.svelte';

  const ROW_H = 24;
  const OVERSCAN = 12;

  const review = $derived(app.review!);
  const storageKey = $derived(expandedKey(review.id));

  let listings = $state.raw(new Map<string, TreeListing>());
  let expanded = $state.raw(new Set<string>());
  /** Folders whose last load failed -> message; expanding, clicking the error row or a disk change retries. */
  let failed = $state.raw(new Map<string, string>());
  let filter = $state('');
  let selectedKey = $state<string | null>(null);
  let pendingScroll = $state<string | null>(null);
  let scrollTop = $state(0);
  let viewportH = $state(400);
  let listEl: HTMLDivElement | undefined = $state();
  let filterEl: HTMLInputElement | undefined = $state();

  /** Request in flight per folder: only the latest one's response is applied. */
  const inFlight = new Map<string, number>();
  let requestCount = 0;

  $effect.pre(() => {
    expanded = new Set(loadLocal<string[]>(storageKey, []));
    listings = new Map();
    failed = new Map();
    inFlight.clear();
  });

  function setExpanded(next: Set<string>) {
    expanded = next;
    saveLocal(storageKey, [...next]);
  }

  function clearFailed(dir: string) {
    if (!failed.has(dir)) return;
    const next = new Map(failed);
    next.delete(dir);
    failed = next;
  }

  async function load(dir: string) {
    const seq = ++requestCount;
    inFlight.set(dir, seq);
    const reviewId = review.id;
    try {
      const listing = await api.tree(reviewId, dir);
      if (inFlight.get(dir) !== seq || reviewId !== review.id) return;
      inFlight.delete(dir);
      clearFailed(dir);
      listings = pruneListings(listings, listing);
    } catch (err) {
      if (inFlight.get(dir) !== seq || reviewId !== review.id) return;
      inFlight.delete(dir);
      const next = new Map(listings);
      next.delete(dir);
      listings = next;
      failed = new Map(failed).set(dir, (err as Error).message);
      if (dir !== '' && err instanceof ApiRequestError && err.status === 404 && expanded.has(dir)) {
        const nextExpanded = new Set(expanded);
        nextExpanded.delete(dir);
        setExpanded(nextExpanded);
      }
    }
  }

  function isShown(dir: string): boolean {
    for (let slash = dir.lastIndexOf('/'); slash > 0; slash = dir.lastIndexOf('/', slash - 1)) {
      if (!expanded.has(dir.slice(0, slash))) return false;
    }
    return true;
  }

  // Lazy loading: the root, and each expanded folder once its parents are expanded too.
  $effect(() => {
    for (const dir of ['', ...expanded]) {
      if (!listings.has(dir) && !inFlight.has(dir) && !failed.has(dir) && isShown(dir)) void load(dir);
    }
  });

  // Files changed on disk: refetch the loaded listings they can alter.
  $effect(() => {
    const change = workspace.diskChange;
    if (!change) return;
    untrack(() => {
      const loaded = [...listings.keys()];
      for (const dir of change.paths ? loadedAncestors(change.paths, loaded) : loaded) void load(dir);
      failed = new Map(); // the lazy-load effect retries the ones still shown
    });
  });

  const counts = $derived(rollUpCounts(review.threads));

  const matches = $derived.by(() => {
    if (!filter.trim()) return null;
    const ranked = fuzzyFilter(allFiles.paths ?? [], filter, (p) => p);
    return new Map(ranked.map((r) => [r.item, r.match.positions]));
  });

  const rows: FolderRow[] = $derived(
    matches
      ? [...matches.keys()].map((path) => ({ path, name: path.slice(path.lastIndexOf('/') + 1), kind: 'file' as const, depth: 0 }))
      : visibleFolderRows(listings, expanded, failed),
  );

  const start = $derived(Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN));
  const end = $derived(Math.min(rows.length, Math.ceil((scrollTop + viewportH) / ROW_H) + OVERSCAN));
  const visible = $derived(rows.slice(start, end).map((row, i) => ({ row, index: start + i })));

  /** A file or folder row (not a truncated or could-not-load notice). */
  function isEntry(row: FolderRow): boolean {
    return !row.truncated && row.error === undefined;
  }

  function rowKey(row: FolderRow): string {
    if (row.truncated) return `${row.path}\0truncated`;
    if (row.error !== undefined) return `${row.path}\0error`;
    return row.path;
  }

  function toggle(row: FolderRow) {
    const next = new Set(expanded);
    if (next.has(row.path)) next.delete(row.path);
    else {
      next.add(row.path);
      clearFailed(row.path);
    }
    setExpanded(next);
  }

  function activate(row: FolderRow, opts: { focusEditor?: boolean } = {}) {
    if (row.truncated) return;
    selectedKey = rowKey(row);
    if (row.error !== undefined) return clearFailed(row.path);
    if (row.kind === 'file') openFile(row.path, opts);
    else toggle(row);
  }

  function scrollToIndex(index: number) {
    if (!listEl) return;
    const top = index * ROW_H;
    if (top < listEl.scrollTop) listEl.scrollTop = top;
    else if (top + ROW_H > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = top + ROW_H - listEl.clientHeight;
  }

  /** Expands the folders holding `path` (and `path` itself when `self`), then scrolls to it once its folder has loaded. */
  function reveal(path: string, opts: { self?: boolean; select?: boolean } = {}) {
    const next = new Set(expanded);
    for (let slash = path.indexOf('/'); slash > 0; slash = path.indexOf('/', slash + 1)) next.add(path.slice(0, slash));
    if (opts.self && path !== '') next.add(path);
    if (next.size !== expanded.size) setExpanded(next);
    if (opts.select) selectedKey = path;
    pendingScroll = path;
  }

  $effect(() => {
    const path = pendingScroll;
    if (path === null || matches) return;
    const slash = path.lastIndexOf('/');
    if (!listings.has(slash < 0 ? '' : path.slice(0, slash))) return;
    pendingScroll = null;
    const i = rows.findIndex((r) => isEntry(r) && r.path === path);
    if (i >= 0) queueMicrotask(() => scrollToIndex(i));
  });

  // Reveal the current file: expand its folders and scroll to it.
  let lastRevealed: string | null = null;
  $effect(() => {
    const path = workspace.currentPath;
    if (!path || path === lastRevealed) return;
    lastRevealed = path;
    selectedKey = null;
    reveal(path);
  });

  // `#d=<dir>` from the CLI: expand that folder.
  $effect(() => {
    const dir = workspace.treeRevealDir;
    if (dir === null) return;
    workspace.treeRevealDir = null;
    filter = '';
    reveal(dir, { self: true, select: true });
  });

  // One-shot (Ctrl-w h): remounting the tree later, e.g. reopening the sidebar, must not take focus.
  $effect(() => {
    if (!workspace.treeFocusPending || !listEl) return;
    workspace.treeFocusPending = false;
    const path = workspace.currentPath;
    if (path) reveal(path, { select: true });
    listEl.focus();
  });

  function selectedIndex(): number {
    if (selectedKey) {
      const i = rows.findIndex((r) => rowKey(r) === selectedKey);
      if (i >= 0) return i;
    }
    const cur = workspace.currentPath;
    return cur ? rows.findIndex((r) => isEntry(r) && r.path === cur) : -1;
  }

  function onListKey(e: KeyboardEvent) {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    let i = selectedIndex();
    const row: FolderRow | undefined = rows[i];
    const collapsedDir = row?.kind === 'dir' && !expanded.has(row.path);
    const expandedDir = row?.kind === 'dir' && expanded.has(row.path);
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
        if (collapsedDir) toggle(row);
        else i = Math.min(rows.length - 1, i + 1);
        break;
      case 'ArrowLeft':
      case 'h':
        if (expandedDir) toggle(row);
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
      default:
        return;
    }
    e.preventDefault();
    if (rows[i]) {
      selectedKey = rowKey(rows[i]);
      scrollToIndex(i);
    }
  }

  function onFilterKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const first = rows.find((r) => r.kind === 'file' && isEntry(r));
      if (first) selectedKey = rowKey(first);
      listEl?.focus();
    } else if (e.key === 'Enter') {
      const first = rows.find((r) => r.kind === 'file' && isEntry(r));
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

  function nameSegments(row: FolderRow) {
    const positions = matches?.get(row.path);
    if (!positions) return [{ text: row.name, hit: false }];
    return highlightSegments(row.name, positions, row.path.length - row.name.length);
  }

  const emptyMessage = $derived.by(() => {
    if (filter.trim()) return allFiles.paths ? 'No matching files' : 'Loading files…';
    const rootError = failed.get('');
    if (rootError !== undefined) return `Could not load: ${rootError}`;
    return listings.has('') ? 'Empty folder' : 'Loading…';
  });
</script>

<div class="tree-pane">
  <div class="filter">
    <input
      class="input"
      placeholder="Filter files…"
      bind:value={filter}
      bind:this={filterEl}
      oninput={() => void ensureAllFiles()}
      onkeydown={onFilterKey}
      data-vim-pane="tree-filter"
      spellcheck="false"
      autocomplete="off"
    />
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
      <div class="empty muted">{emptyMessage}</div>
    {/if}
    <div class="spacer-box" style:height="{rows.length * ROW_H}px">
      {#each visible as { row, index } (rowKey(row))}
        {@const isCurrent = isEntry(row) && row.kind === 'file' && row.path === workspace.currentPath}
        {@const isOpen = row.kind === 'dir' && expanded.has(row.path)}
        {@const count = isEntry(row) ? (counts.get(row.path) ?? 0) : 0}
        <div
          class="row"
          class:current={isCurrent}
          class:selected={rowKey(row) === selectedKey}
          style:transform="translateY({index * ROW_H}px)"
          style:padding-left="{6 + row.depth * 12}px"
          role="treeitem"
          aria-selected={isCurrent}
          aria-expanded={row.kind === 'dir' ? isOpen : undefined}
          tabindex="-1"
          onclick={() => activate(row)}
          onkeydown={() => {}}
        >
          {#if row.truncated}
            <span class="chev"></span>
            <span class="name faint" title="Folders list at most 5,000 entries">Not all entries shown</span>
          {:else if row.error !== undefined}
            <span class="chev"></span>
            <span class="name error" title="{row.error} (click to retry)">Could not load: {row.error}</span>
          {:else if row.kind === 'dir'}
            <span class="chev"><Icon name={isOpen ? 'chevron-down' : 'chevron-right'} size={12} /></span>
            <span class="name dirname" title={row.path}>{row.name}</span>
          {:else}
            <span class="chev"></span>
            <span class="name" title={row.path}>
              {#each nameSegments(row) as seg, si (si)}{#if seg.hit}<mark>{seg.text}</mark>{:else}{seg.text}{/if}{/each}
              {#if matches && row.path !== row.name}<span class="dir faint">{row.path.slice(0, row.path.length - row.name.length - 1)}</span>{/if}
            </span>
          {/if}
          {#if count > 0}<span class="threads" title="Open comment threads"><Icon name="comment" size={12} />{count}</span>{/if}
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
    padding: 8px 8px 6px;
    border-bottom: 1px solid var(--border);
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
  .error {
    color: var(--danger);
  }
    .dirname {
    color: var(--text-muted);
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
  .threads {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    color: var(--accent);
    font-size: var(--fs-xs);
  }
  .empty {
    padding: 14px;
    font-size: var(--fs-small);
  }
</style>
