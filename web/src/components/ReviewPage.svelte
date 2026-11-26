<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { api, ApiRequestError } from '../lib/api';
  import { editors } from '../lib/editors.svelte';
  import { connectEvents } from '../lib/events';
  import { fetchLspStatus, registerLspProviders, updateLspStatus } from '../lib/lsp';
  import { hasDirtyModels } from '../lib/models';
  import { initNavigation, replaceHashWithCurrent } from '../lib/navigation';
  import { locations } from '../lib/locations.svelte';
  import { settings, updateSettings } from '../lib/settings.svelte';
  import { installShortcuts } from '../lib/shortcuts';
  import { app, applyReview, onReviewChanged, refreshReview, setReviewId } from '../lib/state.svelte';
  import { workspace } from '../lib/workspace.svelte';
  import ConflictDialog from './ConflictDialog.svelte';
  import FlowShell from './flow/FlowShell.svelte';
  import LocationsPicker from './LocationsPicker.svelte';
  import HelpOverlay from './HelpOverlay.svelte';
  import Main from './Main.svelte';
  import NotFound from './NotFound.svelte';
  import Palette from './Palette.svelte';
  import Sidebar from './Sidebar.svelte';
  import StatusBar from './StatusBar.svelte';
  import TopBar from './TopBar.svelte';

  let { id }: { id: string } = $props();

  // `?ui=classic` / `?ui=flow` picks the layout (and remembers it).
  const requestedUi = new URLSearchParams(window.location.search).get('ui');
  if ((requestedUi === 'classic' || requestedUi === 'flow') && requestedUi !== settings.ui) updateSettings({ ui: requestedUi });

  let loadError = $state<{ notFound: boolean; message: string } | null>(null);
  const cleanups: (() => void)[] = [];

  let refetchTimer: ReturnType<typeof setTimeout> | null = null;
  const changedPaths = new Set<string>();
  let unknownChanges = false;

  /** `paths`: files changed on disk; null = unknown which (HEAD moved, missed events): recheck every open file. */
  function scheduleRefetch(paths: string[] | null = []) {
    if (paths === null) unknownChanges = true;
    else for (const p of paths) changedPaths.add(p);
    if (refetchTimer) clearTimeout(refetchTimer);
    refetchTimer = setTimeout(() => {
      refetchTimer = null;
      const paths = unknownChanges ? null : [...changedPaths];
      changedPaths.clear();
      unknownChanges = false;
      void refreshReview().catch(() => {});
      if (paths === null || paths.length > 0) {
        void editors.onFilesChanged(paths);
        workspace.diskChange = { paths };
      }
    }, 300);
  }

  async function load() {
    setReviewId(id);
    try {
      const view = await api.getReview(id);
      applyReview(view);
      document.title = `${view.repoName} · ${view.title} -- gutter`;
    } catch (err) {
      const notFound = err instanceof ApiRequestError && err.status === 404;
      loadError = { notFound, message: (err as Error).message };
      return;
    }
    api
      .me()
      .then((me) => (app.me = me.name))
      .catch(() => {});
    registerLspProviders();
    void fetchLspStatus();
    cleanups.push(
      connectEvents(id, {
        onEvent(event) {
          if (event.type === 'files') scheduleRefetch(event.paths.length > 0 ? event.paths : null);
          else if (event.type === 'threads') scheduleRefetch();
          else if (event.type === 'lsp') updateLspStatus(event.status);
        },
        onReconnect() {
          scheduleRefetch(null);
          void fetchLspStatus();
        },
        onConnectionChange(connected) {
          workspace.connected = connected;
        },
      }),
    );
    cleanups.push(onReviewChanged((view, previous) => void editors.onReviewChanged(view, previous)));
  }

  function onEditorsReady() {
    cleanups.push(initNavigation());
  }

  function beforeUnload(e: BeforeUnloadEvent) {
    if (hasDirtyModels()) {
      e.preventDefault();
      e.returnValue = '';
    }
  }

  let hashTimer: ReturnType<typeof setTimeout> | null = null;
  $effect(() => {
    void workspace.cursor;
    if (hashTimer) clearTimeout(hashTimer);
    hashTimer = setTimeout(replaceHashWithCurrent, 400);
  });

  onMount(() => {
    void load();
    cleanups.push(installShortcuts({ onSave: () => void editors.save() }));
    window.addEventListener('beforeunload', beforeUnload);
    cleanups.push(() => window.removeEventListener('beforeunload', beforeUnload));
  });

  onDestroy(() => {
    for (const fn of cleanups.splice(0)) fn();
    if (refetchTimer) clearTimeout(refetchTimer);
  });
</script>

{#if loadError}
  {#if loadError.notFound}
    <NotFound title="Review not found" detail={`No review with id "${id}". It may have been removed, or the server was started with a different GUTTER_HOME.`} />
  {:else}
    <NotFound title="Could not load the review" detail={loadError.message} />
  {/if}
{:else if !app.review}
  <div class="loading">
    <span class="logo">gutter</span>
    <span class="muted">Loading review…</span>
  </div>
{:else if settings.ui === 'flow'}
  <FlowShell onready={onEditorsReady} />
{:else}
  <div class="shell">
    <TopBar />
    <div class="body">
      {#if !settings.sidebarCollapsed}
        <Sidebar />
      {/if}
      <Main onready={onEditorsReady} />
    </div>
    <StatusBar />
  </div>
{/if}
{#if app.review && !loadError}
  {#if workspace.paletteOpen}
    <Palette />
  {/if}
  {#if workspace.helpOpen}
    <HelpOverlay />
  {/if}
  {#if workspace.conflict}
    <ConflictDialog />
  {/if}
  {#if locations.open}
    <LocationsPicker />
  {/if}
{/if}

<style>
  .shell {
    height: 100%;
    display: flex;
    flex-direction: column;
  }
  .body {
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .loading {
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
  }
  .logo {
    font-weight: 650;
    color: var(--accent);
  }
</style>
