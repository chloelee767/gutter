<script lang="ts">
  // The flow layout: a quiet header, the file list on the canvas, and one stage that shows either every file in a
  // single scroll (the stream) or one file with the full editor (focus). Comments open as a drawer on the right.
  import { onMount } from 'svelte';
  import { closeComments, openPalette, showStream, toggleComments, toggleFlowMode, toggleSidebar } from '../../lib/actions';
  import { hasDiff, openThreadCount, viewedEnabled } from '../../lib/features';
  import { viewedProgress } from '../../lib/files';
  import { flow, NARROW_WINDOW, scrollToFile, showSidebar, sidebarShown, streamAvailable, takeRailOverlayNavigated } from '../../lib/flow.svelte';
  import { trackOverlayFocus } from '../../lib/overlay';
  import { PANEL_MIN_WIDTH, panelMaxWidth, resizePanel, settings, STAGE_MIN_WIDTH } from '../../lib/settings.svelte';
  import { formatKeys } from '../../lib/keys';
  import { actionTitle, labelOf } from '../../lib/commands';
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
  import Resizer from '../Resizer.svelte';
  import Revs from '../Revs.svelte';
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
  // The stream shows the position of the card holding the cursor; one file shows its editor's.
  const cursorShown = $derived(mode === 'stream' ? flow.cursorCard !== null : editorView);

  let windowWidth = $state(window.innerWidth);
  const railWidth = $derived(!flow.narrow && !settings.sidebarCollapsed ? Math.min(settings.sidebarWidth, windowWidth * 0.5) : 0);
  const DRAWER_MARGIN = 8;
  const drawerMax = $derived(panelMaxWidth(windowWidth, railWidth + DRAWER_MARGIN));
  const drawerWidth = $derived(Math.max(PANEL_MIN_WIDTH.drawerWidth, Math.min(settings.drawerWidth, drawerMax)));
  // Where the drawer would leave the stage too narrow, it opens over the stage instead.
  const drawerOverlay = $derived(flow.narrow || windowWidth - railWidth - drawerWidth - DRAWER_MARGIN < STAGE_MIN_WIDTH);

  /**
   * The file list over the stage (narrow window), like a popover: it takes the keyboard; Esc, Mod+B or a click
   * outside closes it and gives the keyboard back; focus moving out closes it in place. Opening a file closes it
   * too, and the file takes the keyboard (openFile).
   */
  function railOverlay(node: HTMLElement) {
    const focus = trackOverlayFocus();
    node.querySelector<HTMLElement>('[role="tree"]')?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      showSidebar(false);
    };
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element;
      if (!node.contains(target) && !target.closest?.('[data-sidebar-toggle]')) showSidebar(false);
    };
    const onFocusOut = (e: FocusEvent) => {
      const to = e.relatedTarget as Node | null;
      if (to && !node.contains(to)) showSidebar(false);
    };
    node.addEventListener('keydown', onKey);
    node.addEventListener('focusout', onFocusOut);
    window.addEventListener('pointerdown', onDown, true);
    return {
      destroy() {
        node.removeEventListener('keydown', onKey);
        node.removeEventListener('focusout', onFocusOut);
        window.removeEventListener('pointerdown', onDown, true);
        if (takeRailOverlayNavigated()) return;
        const active = document.activeElement;
        if (!active || active === document.body || node.contains(active)) focus.restore();
      },
    };
  }

  function startResize() {
    flow.resizing = true;
  }

  function endResize() {
    flow.resizing = false;
  }

  // A link to a line opens that file on its own; a link to a file scrolls the stream to it.
  const hashed = parseHash(window.location.hash);
  if (hashed && hashed.kind !== 'dir' && (hashed.kind === 'file' || hashed.line || hashed.threadId)) flow.mode = 'focus';
  else flow.mode = 'stream';

  /** The drawer takes the keyboard on open: its tab-stop row, else the selected filter. Esc closes it. */
  function drawerKeys(node: HTMLElement) {
    const first = node.querySelector<HTMLElement>('[data-row][tabindex="0"]') ?? node.querySelector<HTMLElement>('[role="tab"][tabindex="0"]');
    first?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      closeComments();
    };
    node.addEventListener('keydown', onKey);
    return { destroy: () => node.removeEventListener('keydown', onKey) };
  }

  onMount(() => {
    if (hashed?.kind === 'review-file' && flow.mode === 'stream') {
      const path = hashed.path;
      requestAnimationFrame(() => scrollToFile(path));
    }
    const narrow = window.matchMedia(`(max-width: ${NARROW_WINDOW - 1}px)`);
    const update = () => {
      flow.narrow = narrow.matches;
      flow.railOverlay = false;
    };
    update();
    narrow.addEventListener('change', update);
    return () => narrow.removeEventListener('change', update);
  });
</script>

<svelte:window bind:innerWidth={windowWidth} />

<div class="flow-shell">
  <header class="bar">
    <button class="icon-btn" class:on={sidebarShown()} data-sidebar-toggle onclick={toggleSidebar} title={actionTitle('sidebar')} aria-label={labelOf('sidebar')}>
      <Icon name="sidebar" />
    </button>
    <a class="logo" href="/" title="All reviews">gutter</a>
    <span class="repo" title={review.repoRoot}>{review.repoName}</span>
    <span class="revs"><Revs {review} /></span>
    {#if review.pr}
      <a class="pr" href={review.pr.url} target="_blank" rel="noreferrer noopener" title={labelOf('github')}>#{review.pr.number}<Icon name="external" size={12} /></a>
    {/if}
    {#if !workspace.connected}<span class="badge danger" title="Lost connection to the gutter server; retrying">offline</span>{/if}

    <span class="grow"></span>

    {#if settings.vimKeys && (mode === 'stream' || editorView)}
      <span class="vim {vim.mode}">{MODE_LABELS[vim.mode]}</span>
    {/if}
    {#if vim.pending}<span class="mono faint">{vim.pending}</span>{/if}
    {#if cursorShown && workspace.cursor}
      <span class="faint cursor mono">{workspace.cursor.line}:{workspace.cursor.column}</span>
    {/if}
    {#if dirtyCount > 0}<span class="badge warn" title={`Unsaved changes (${formatKeys('Mod+S')} to save)`}>{dirtyCount} unsaved</span>{/if}

    {#if stream}
      <div class="seg" role="group" aria-label="View" title={actionTitle('flow-mode')}>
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
    <button class="btn ghost chip-btn" class:on={flow.commentsOpen} onclick={toggleComments} title={actionTitle('comments-drawer')} aria-pressed={flow.commentsOpen}>
      <Icon name="comment" size={14} />{openThreads}
    </button>
    <button class="btn ghost chip-btn search" onclick={() => openPalette()} title={actionTitle('palette')}>
      <Icon name="search" size={14} /><kbd class="sm">{formatKeys('Mod+P')}</kbd>
    </button>
    <LspPill compact />
    <SettingsMenu />
  </header>

  <div class="body">
    {#if flow.narrow && flow.railOverlay}
      <aside class="rail overlay" style:width="{settings.sidebarWidth}px" use:railOverlay>
        {#if hasDiff(review)}<FileTree />{:else}<FolderTree />{/if}
      </aside>
    {:else if !flow.narrow && !settings.sidebarCollapsed}
      <aside class="rail" style:width="{railWidth}px">
        {#if hasDiff(review)}<FileTree />{:else}<FolderTree />{/if}
        <Resizer
          edge="right"
          width={railWidth}
          label="Resize the file list"
          onstart={startResize}
          onend={endResize}
          onresize={(w) => resizePanel('sidebarWidth', w, panelMaxWidth(windowWidth, flow.commentsOpen && !drawerOverlay ? drawerWidth + DRAWER_MARGIN : 0))}
        />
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
      <aside class="drawer" class:overlay={drawerOverlay} style:width="{drawerWidth}px" data-own-keys data-comments-drawer use:drawerKeys>
        {#if !drawerOverlay}
          <Resizer edge="left" width={drawerWidth} label="Resize the comments drawer" onstart={startResize} onend={endResize} onresize={(w) => resizePanel('drawerWidth', w, drawerMax)} />
        {/if}
        <div class="drawer-head">
          <span>Comments</span>
          <button class="icon-btn" onclick={closeComments} title="Close (Esc)" aria-label="Close comments"><Icon name="x" size={14} /></button>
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
    gap: 8px;
    height: var(--topbar-h);
    padding: 0 8px;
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
    min-width: 6ch;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .revs {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--text-muted);
    font-size: var(--fs-small);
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
  .vim {
    padding: 0 7px;
    border-radius: var(--radius-sm);
    background: var(--bg-hover);
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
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
    font-size: var(--fs-xs);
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
    border-radius: var(--radius-xs);
    background: var(--bg-hover);
    overflow: hidden;
  }
  .fill {
    display: block;
    height: 100%;
    border-radius: var(--radius-xs);
    background: var(--success);
    transition: width 0.2s;
  }
  .chip-btn {
    padding: 0 8px;
    font-variant-numeric: tabular-nums;
  }
  .chip-btn.on {
    --btn-bg: var(--accent-soft);
    color: var(--accent-text);
  }
  .body {
    position: relative;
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
    max-width: 50vw;
    padding: 0 0 8px 4px;
  }
  .rail.overlay {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    z-index: var(--z-popover);
    max-width: calc(100vw - 48px);
    padding-right: 4px;
    border-right: 1px solid var(--border);
    background: var(--canvas);
    box-shadow: var(--shadow-pop);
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
    padding: 0 8px 8px;
  }
  .focus-card {
    height: 100%;
    display: flex;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg);
    box-shadow: var(--card-shadow);
    overflow: hidden;
  }
  .drawer {
    position: relative;
    flex: none;
    display: flex;
    flex-direction: column;
    margin: 0 8px 8px 0;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg);
    box-shadow: var(--card-shadow);
  }
  .drawer.overlay {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    z-index: var(--z-popover);
    min-width: 0;
    max-width: calc(100vw - 24px);
    box-shadow: var(--shadow-pop);
  }
  .drawer-head {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 36px;
    padding: 0 8px 0 14px;
    border-bottom: 1px solid var(--border);
    font-weight: 650;
  }
  .drawer-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    border-radius: 0 0 var(--radius-lg) var(--radius-lg);
  }
  @media (max-width: 899px) {
    .revs,
    .track,
    .search kbd {
      display: none;
    }
  }
  @media (max-width: 699px) {
    .cursor {
      display: none;
    }
  }
</style>
