<script lang="ts">
  import { saveSettings, settings, type SidebarTab } from '../lib/settings.svelte';
  import { app } from '../lib/state.svelte';
  import { hasDiff } from '../lib/features';
  import CommentsPanel from './comments/CommentsPanel.svelte';
  import FileTree from './FileTree.svelte';
  import FolderTree from './FolderTree.svelte';
  import Overview from './Overview.svelte';

  const openThreads = $derived(app.review?.threads.filter((t) => t.status === 'open').length ?? 0);
  const tabs: { id: SidebarTab; label: string }[] = [
    { id: 'files', label: 'Files' },
    { id: 'comments', label: 'Comments' },
    { id: 'overview', label: 'Overview' },
  ];

  let dragging = $state(false);

  function startResize(e: PointerEvent) {
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId); // keep the drag when the pointer crosses the editor or leaves the window
    const startX = e.clientX;
    const startW = settings.sidebarWidth;
    dragging = true;
    const move = (ev: PointerEvent) => {
      settings.sidebarWidth = Math.max(180, Math.min(window.innerWidth * 0.6, startW + ev.clientX - startX));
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

  function selectTab(id: SidebarTab) {
    settings.sidebarTab = id;
    saveSettings();
  }
</script>

<aside class="sidebar" style:width="{settings.sidebarWidth}px">
  <div class="tabs" role="tablist">
    {#each tabs as tab (tab.id)}
      <button class="tab" class:active={settings.sidebarTab === tab.id} role="tab" aria-selected={settings.sidebarTab === tab.id} onclick={() => selectTab(tab.id)}>
        {tab.label}
        {#if tab.id === 'files' && hasDiff(app.review)}<span class="badge">{app.review?.files.length ?? 0}</span>{/if}
        {#if tab.id === 'comments' && openThreads > 0}<span class="badge accent">{openThreads}</span>{/if}
      </button>
    {/each}
  </div>
  <div class="content">
    {#if settings.sidebarTab === 'files'}
      {#if hasDiff(app.review)}<FileTree />{:else}<FolderTree />{/if}
    {:else if settings.sidebarTab === 'comments'}
      <div class="scroll"><CommentsPanel /></div>
    {:else}
      <div class="scroll"><Overview /></div>
    {/if}
  </div>
  <div class="resizer" class:dragging role="separator" aria-orientation="vertical" onpointerdown={startResize} ondblclick={() => ((settings.sidebarWidth = 300), saveSettings())}></div>
</aside>

<style>
  .sidebar {
    position: relative;
    flex: none;
    display: flex;
    flex-direction: column;
    min-width: 180px;
    border-right: 1px solid var(--border);
    background: var(--bg-elev);
  }
  .tabs {
    flex: none;
    display: flex;
    gap: 2px;
    padding: 0 6px;
    height: 34px;
    align-items: flex-end;
    border-bottom: 1px solid var(--border);
  }
  .tab {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 30px;
    padding: 0 9px;
    border: 0;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--text-muted);
    font-size: var(--fs-small);
    font-weight: 500;
    cursor: pointer;
  }
  .tab:hover {
    color: var(--text);
  }
  .tab.active {
    color: var(--text);
    border-bottom-color: var(--accent);
  }
  .badge {
    padding: 0 5px;
    border-radius: 8px;
    background: var(--bg-hover);
    color: var(--text-muted);
    font-size: 10.5px;
    line-height: 15px;
  }
  .badge.accent {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .content {
    flex: 1;
    min-height: 0;
  }
  .scroll {
    height: 100%;
    overflow: auto;
  }
  .resizer {
    position: absolute;
    top: 0;
    right: -3px;
    width: 6px;
    height: 100%;
    cursor: col-resize;
    z-index: 5;
  }
  .resizer:hover,
  .resizer.dragging {
    background: var(--accent-soft);
  }
</style>
