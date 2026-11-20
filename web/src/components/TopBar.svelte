<script lang="ts">
  import { copyText, refresh, toggleDiffMode, toggleSidebar, openPalette } from '../lib/actions';
  import { hasDiff } from '../lib/features';
  import { settings } from '../lib/settings.svelte';
  import { formatKeys } from '../lib/shortcuts';
  import { app } from '../lib/state.svelte';
  import { workspace } from '../lib/workspace.svelte';
  import Icon from './Icon.svelte';
  import LspPill from './LspPill.svelte';
  import SettingsMenu from './SettingsMenu.svelte';

  let refreshing = $state(false);
  const review = $derived(app.review!);

  async function doRefresh() {
    refreshing = true;
    try {
      await refresh();
    } finally {
      refreshing = false;
    }
  }
</script>

<header class="topbar">
  <button class="icon-btn" class:on={!settings.sidebarCollapsed} onclick={toggleSidebar} title={`Toggle sidebar (${formatKeys('Mod+B')})`} aria-label="Toggle sidebar">
    <Icon name="sidebar" />
  </button>
  <a class="logo" href="/" title="All reviews">gutter</a>
  <span class="sep">/</span>
  <span class="repo" title={review.repoRoot}>{review.repoName}</span>

  <span class="revs">
    {#if !hasDiff(review)}
      <span class="rev" title={review.headRoot}><span class="label">Files</span></span>
    {:else}
      {#if review.base}
        {@const base = review.base}
        <button class="rev" title={`${base.label}${base.oid ? ` -- ${base.oid} (click to copy)` : ''}`} onclick={() => base.oid && copyText(base.oid, 'Copied')}>
          <span class="label">{base.label}</span>
          {#if base.shortOid}<span class="oid mono">{base.shortOid}</span>{/if}
        </button>
        <span class="arrow">▸</span>
      {/if}
      <button class="rev" title={`${review.head.label}${review.head.oid ? ` -- ${review.head.oid} (click to copy)` : ''}`} onclick={() => review.head.oid && copyText(review.head.oid, 'Copied')}>
        <span class="label">{review.head.label}</span>
        {#if review.head.shortOid}<span class="oid mono">{review.head.shortOid}</span>{/if}
      </button>
    {/if}
  </span>

  {#if review.pr}
    <a class="pr" href={review.pr.url} target="_blank" rel="noreferrer noopener" title={`${review.pr.title} -- open on GitHub`}>
      <span class="num">#{review.pr.number}</span>
      <span class="title">{review.pr.title}</span>
      <Icon name="external" size={12} />
    </a>
  {/if}

  {#if review.warnings.length > 0}
    <span class="warn" title={review.warnings.join('\n')}><Icon name="alert" size={14} />{review.warnings.length}</span>
  {/if}
  {#if !workspace.connected}
    <span class="offline" title="Lost connection to the gutter server; retrying">offline</span>
  {/if}

  <span class="spacer"></span>

  <button class="search" onclick={() => openPalette()} title="Go to file, symbol, command">
    <Icon name="search" size={13} />
    <span>Go to file…</span>
    <kbd>{formatKeys('Mod+P')}</kbd>
  </button>
  <LspPill />
  {#if hasDiff(review)}
    <button class="icon-btn" onclick={toggleDiffMode} title={workspace.inline ? 'Switch to side-by-side' : 'Switch to inline'} aria-label="Toggle diff layout">
      <Icon name={workspace.inline ? 'rows' : 'columns'} />
    </button>
  {/if}
  <button class="icon-btn" onclick={doRefresh} disabled={refreshing} title={review.target.kind === 'pr' ? 'Refresh (fetch the PR again)' : 'Refresh'} aria-label="Refresh">
    <span class:spin={refreshing}><Icon name="refresh" /></span>
  </button>
  <SettingsMenu />
  <button class="icon-btn" onclick={() => (workspace.helpOpen = true)} title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts">
    <Icon name="keyboard" />
  </button>
</header>

<style>
  .topbar {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    height: var(--topbar-h);
    padding: 0 8px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elev);
    min-width: 0;
    white-space: nowrap;
  }
  .logo {
    font-weight: 650;
    letter-spacing: -0.02em;
    color: var(--accent);
  }
  .logo:hover {
    text-decoration: none;
  }
  .sep {
    color: var(--text-faint);
  }
  .repo {
    flex-shrink: 4; /* truncate the repo name before the base/head chips */
    min-width: 40px;
    overflow: hidden;
    text-overflow: ellipsis;
    font-weight: 600;
  }
  .revs {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    overflow: hidden;
  }
  .rev {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 22px;
    padding: 0 7px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg);
    cursor: pointer;
    font-size: var(--fs-small);
    max-width: 220px;
    min-width: 0;
  }
  .rev:hover {
    border-color: var(--border-strong);
  }
  .rev .label {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .oid {
    flex: none;
    color: var(--text-faint);
    font-size: 11px;
  }
  .arrow {
    flex: none;
    color: var(--text-faint);
    font-size: 10px;
  }
  .pr {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    overflow: hidden;
    color: var(--text);
  }
  .pr .num {
    color: var(--text-muted);
  }
  .pr .title {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pr :global(.icon) {
    color: var(--text-faint);
  }
  .warn {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    color: var(--warn);
    font-size: var(--fs-small);
    cursor: help;
  }
  .offline {
    padding: 0 6px;
    border-radius: 8px;
    background: var(--danger-soft);
    color: var(--danger);
    font-size: 11px;
  }
  .spacer {
    flex: 1;
  }
  .search {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 4px 0 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg);
    color: var(--text-faint);
    font-size: var(--fs-small);
    cursor: pointer;
    min-width: 170px;
  }
  .search span {
    flex: 1;
    text-align: left;
  }
  .search:hover {
    border-color: var(--border-strong);
  }
  .spin {
    display: inline-flex;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (max-width: 900px) {
    .search span {
      display: none;
    }
    .search {
      min-width: 0;
    }
  }
</style>
