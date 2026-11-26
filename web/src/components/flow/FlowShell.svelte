<script lang="ts">
  // The flow layout: a quiet header, the file list on the canvas, and one stage that shows either every file in a
  // single scroll (the stream) or one file with the full editor (focus). Comments open as a drawer on the right.
  import { onMount } from 'svelte';
  import { openPalette, showStream, toggleFlowMode, toggleSidebar } from '../../lib/actions';
  import { hasDiff, openThreadCount, viewedEnabled } from '../../lib/features';
  import { viewedProgress } from '../../lib/files';
  import { flow, scrollToFile, streamAvailable } from '../../lib/flow.svelte';
  import { saveSettings, settings } from '../../lib/settings.svelte';
  import { formatKeys } from '../../lib/shortcuts';
  import { app } from '../../lib/state.svelte';
  import { parseHash } from '../../lib/urlstate';
  import { vim, type VimMode } from '../../lib/vim/mode.svelte';
  import { workspace } from '../../lib/workspace.svelte';
  import CommentsPanel from '../comments/CommentsPanel.svelte';
  import FileTree from '../FileTree.svelte';
  import FolderTree from '../FolderTree.svelte';
  import Icon from '../Icon.svelte';
  import LspPill from '../LspPill.svelte';
  import Main from '../Main.svelte';
  import SettingsMenu from '../SettingsMenu.svelte';
  import Stream from './Stream.svelte';

  let { onready }: { onready: () => void } = $props();

  const MODE_LABELS: Record<VimMode, string> = { normal: 'NORMAL', insert: 'INSERT', visual: 'VISUAL', 'visual-line': 'V-LINE' };

  const review = $derived(app.review!);
  const stream = $derived(streamAvailable());
  const mode = $derived(stream ? flow.mode : 'focus');
  const progress = $derived(viewedProgress(review));
  const openThreads = $derived(openThreadCount(review));
  const dirtyCount = $derived(Object.keys(workspace.dirty).length);
  const editorView = $derived(workspace.view.kind === 'diff' || workspace.view.kind === 'single');

  let dragging = $state(false);

  function startResize(e: PointerEvent) {
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = settings.sidebarWidth;
    dragging = true;
    const move = (ev: PointerEvent) => {
      settings.sidebarWidth = Math.max(180, Math.min(window.innerWidth * 0.5, startW + ev.clientX - startX));
    };
    const up = () => {
      dragging = false;
      saveSettings();
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }

  // A link to a line opens that file on its own; a link to a file scrolls the stream to it.
  const hashed = parseHash(window.location.hash);
  if (hashed && hashed.kind !== 'dir' && (hashed.kind === 'file' || hashed.line || hashed.threadId)) flow.mode = 'focus';
  else flow.mode = 'stream';

  onMount(() => {
    document.documentElement.classList.add('flow');
    if (hashed?.kind === 'review-file' && flow.mode === 'stream') {
      const path = hashed.path;
      requestAnimationFrame(() => scrollToFile(path));
    }
    return () => document.documentElement.classList.remove('flow');
  });
</script>

<div class="flow-shell">
  <header class="bar">
    <button class="icon-btn" class:on={!settings.sidebarCollapsed} onclick={toggleSidebar} title={`Toggle file list (${formatKeys('Mod+B')})`} aria-label="Toggle file list">
      <Icon name="sidebar" />
    </button>
    <a class="logo" href="/" title="All reviews">gutter</a>
    <span class="repo" title={review.repoRoot}>{review.repoName}</span>
    <span class="revs mono">
      {#if !hasDiff(review)}
        files
      {:else}
        {#if review.base}{review.base.label} <span class="arrow">→</span>{/if}
        {review.head.label}
      {/if}
    </span>
    {#if review.pr}
      <a class="pr" href={review.pr.url} target="_blank" rel="noreferrer noopener" title="Open on GitHub">#{review.pr.number}<Icon name="external" size={11} /></a>
    {/if}
    {#if !workspace.connected}<span class="pill danger" title="Lost connection to the gutter server; retrying">offline</span>{/if}

    <span class="grow"></span>

    {#if mode === 'focus' && settings.vimKeys && editorView}
      <span class="vim {vim.mode}">{MODE_LABELS[vim.mode]}</span>
    {/if}
    {#if vim.pending}<span class="mono faint">{vim.pending}</span>{/if}
    {#if mode === 'focus' && editorView && workspace.cursor}
      <span class="faint cursor mono">{workspace.cursor.line}:{workspace.cursor.column}</span>
    {/if}
    {#if dirtyCount > 0}<span class="pill warn">{dirtyCount} unsaved</span>{/if}

    {#if stream}
      <div class="seg" role="group" aria-label="View" title={`Switch view (${formatKeys('Alt+A')})`}>
        <button class:active={mode === 'stream'} aria-pressed={mode === 'stream'} onclick={showStream}>All files</button>
        <button class:active={mode === 'focus'} aria-pressed={mode === 'focus'} onclick={() => mode === 'stream' && toggleFlowMode()}>One file</button>
      </div>
    {/if}
    {#if viewedEnabled(review) && progress.total > 0}
      <span class="progress" title="Viewed files (generated files not counted)">
        <span class="track"><span class="fill" style:width="{(progress.viewed / progress.total) * 100}%"></span></span>
        {progress.viewed}/{progress.total}
      </span>
    {/if}
    <button class="chip-btn" class:on={flow.commentsOpen} onclick={() => (flow.commentsOpen = !flow.commentsOpen)} title="Comments" aria-pressed={flow.commentsOpen}>
      <Icon name="comment" size={14} />{openThreads}
    </button>
    <button class="chip-btn search" onclick={() => openPalette()} title="Go to file, symbol, command">
      <Icon name="search" size={13} /><kbd>{formatKeys('Mod+P')}</kbd>
    </button>
    <LspPill compact />
    <SettingsMenu />
  </header>

  <div class="body">
    {#if !settings.sidebarCollapsed}
      <aside class="rail" style:width="{settings.sidebarWidth}px">
        {#if hasDiff(review)}<FileTree />{:else}<FolderTree />{/if}
        <div class="resizer" class:dragging role="separator" aria-orientation="vertical" onpointerdown={startResize}></div>
      </aside>
    {/if}

    <main class="stage">
      {#if stream}
        <div class="layer" class:off={mode !== 'stream'} inert={mode !== 'stream'}><Stream /></div>
      {/if}
      <div class="layer focus" class:off={mode !== 'focus'} inert={mode !== 'focus'}>
        <div class="focus-card"><Main {onready} /></div>
      </div>
    </main>

    {#if flow.commentsOpen}
      <aside class="drawer">
        <div class="drawer-head">
          <span>Comments</span>
          <button class="icon-btn" onclick={() => (flow.commentsOpen = false)} aria-label="Close comments"><Icon name="x" size={14} /></button>
        </div>
        <div class="drawer-body"><CommentsPanel /></div>
      </aside>
    {/if}
  </div>
</div>

<style>
  .flow-shell {
    height: 100%;
    display: flex;
    flex-direction: column;
    background: var(--canvas);
  }
  .bar {
    flex: none;
    display: flex;
    align-items: center;
    gap: 10px;
    height: 46px;
    padding: 0 14px 0 10px;
    white-space: nowrap;
    min-width: 0;
  }
  .logo {
    font-weight: 700;
    letter-spacing: -0.02em;
    color: var(--accent);
  }
  .logo:hover {
    text-decoration: none;
  }
  .repo {
    font-weight: 650;
    min-width: 40px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .revs {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--text-muted);
    font-size: 11.5px;
  }
  .arrow {
    color: var(--text-faint);
  }
  .pr {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    color: var(--text-muted);
    font-size: var(--fs-small);
  }
  .grow {
    flex: 1;
  }
  .pill {
    padding: 0 8px;
    border-radius: 9px;
    font-size: 11px;
    line-height: 18px;
  }
  .pill.danger {
    background: var(--danger-soft);
    color: var(--danger);
  }
  .pill.warn {
    background: var(--warn-soft);
    color: var(--warn-text);
  }
  .vim {
    padding: 0 7px;
    border-radius: var(--radius-sm);
    background: var(--bg-hover);
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    line-height: 18px;
    letter-spacing: 0.04em;
  }
  .vim.insert {
    background: var(--success-soft);
    color: var(--success-text);
  }
  .vim.visual,
  .vim.visual-line {
    background: var(--warn-soft);
    color: var(--warn-text);
  }
  .cursor {
    font-size: 11px;
  }
  .seg {
    display: inline-flex;
    padding: 2px;
    border-radius: 9px;
    background: var(--bg-hover);
  }
  .seg button {
    height: 24px;
    padding: 0 11px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--text-muted);
    font-size: var(--fs-small);
    cursor: pointer;
  }
  .seg button.active {
    background: var(--bg);
    color: var(--text);
    font-weight: 600;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
  }
  .progress {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    color: var(--text-muted);
    font-size: var(--fs-small);
    font-variant-numeric: tabular-nums;
  }
  .track {
    width: 54px;
    height: 5px;
    border-radius: 3px;
    background: var(--bg-hover);
    overflow: hidden;
  }
  .fill {
    display: block;
    height: 100%;
    border-radius: 3px;
    background: var(--success);
    transition: width 0.2s;
  }
  .chip-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 9px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--text-muted);
    font-size: var(--fs-small);
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }
  .chip-btn:hover {
    background: var(--bg-hover);
    color: var(--text);
  }
  .chip-btn.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .body {
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .rail {
    position: relative;
    flex: none;
    display: flex;
    flex-direction: column;
    min-width: 180px;
    padding: 0 0 8px 4px;
  }
  .resizer {
    position: absolute;
    top: 0;
    right: -3px;
    bottom: 0;
    width: 7px;
    cursor: col-resize;
    z-index: 5;
  }
  .resizer:hover,
  .resizer.dragging {
    background: linear-gradient(to right, transparent 2px, var(--accent) 2px, var(--accent) 4px, transparent 4px);
  }
  .stage {
    position: relative;
    flex: 1;
    min-width: 0;
  }
  .layer {
    position: absolute;
    inset: 0;
  }
  /* Kept laid out (scroll position, editor sizes); opacity because Monaco sets visibility on some of its layers. */
  .layer.off {
    visibility: hidden;
    opacity: 0;
    pointer-events: none;
  }
  .layer.focus {
    padding: 4px 14px 14px 6px;
  }
  .focus-card {
    height: 100%;
    display: flex;
    border: 1px solid var(--card-border);
    border-radius: var(--card-radius);
    background: var(--bg);
    box-shadow: var(--card-shadow);
    overflow: hidden;
  }
  .drawer {
    flex: none;
    display: flex;
    flex-direction: column;
    width: 360px;
    margin: 4px 14px 14px 0;
    border: 1px solid var(--card-border);
    border-radius: var(--card-radius);
    background: var(--bg);
    box-shadow: var(--card-shadow);
    overflow: hidden;
  }
  .drawer-head {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 40px;
    padding: 0 8px 0 14px;
    border-bottom: 1px solid var(--border-soft);
    font-weight: 650;
  }
  .drawer-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  }
  @media (max-width: 1100px) {
    .revs,
    .search kbd {
      display: none;
    }
  }
</style>
