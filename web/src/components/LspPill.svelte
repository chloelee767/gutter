<script lang="ts">
  import type { LspStatus } from '../../../src/shared/types';
  import { fetchLspStatus, serverLanguageFor } from '../lib/lsp';
  import { languageFor } from '../lib/models';
  import { clickOutside } from '../lib/outside';
  import { app } from '../lib/state.svelte';
  import { workspace } from '../lib/workspace.svelte';

  let { compact = false }: { compact?: boolean } = $props();
  let open = $state(false);

  const STATE_LABEL: Record<LspStatus['state'], string> = {
    starting: 'starting',
    indexing: 'indexing',
    ready: 'ready',
    error: 'error',
    unavailable: 'unavailable',
    stopped: 'stopped',
  };

  const ACTIVE: ReadonlySet<LspStatus['state']> = new Set(['ready', 'indexing', 'starting']);

  // Languages this review touches (plus the file on screen): a server that failed for a language nobody looks at
  // any more (e.g. its only file was deleted) is not worth a red pill.
  const relevantLanguages = $derived.by(() => {
    const out = new Set<string>();
    for (const f of app.review?.files ?? []) {
      if (f.status === 'deleted') continue;
      const lang = serverLanguageFor(languageFor(f.path));
      if (lang) out.add(lang);
    }
    const current = serverLanguageFor(workspace.languageId);
    if (current) out.add(current);
    return out;
  });
  const statuses = $derived(workspace.lsp.filter((s) => ACTIVE.has(s.state) || relevantLanguages.has(s.languageId)));

  function toggle() {
    open = !open;
    if (open) void fetchLspStatus();
  }
</script>

<div class="wrap">
  <button
    class="pill"
    class:compact
    class:offline={!workspace.connected}
    onclick={toggle}
    title={workspace.connected ? 'Language servers' : 'Disconnected from the gutter server: language server state unknown'}
  >
    {#if statuses.length === 0}
      <span class="dot idle"></span><span class="faint">LSP</span>
    {:else}
      {#each statuses as s (s.languageId + s.root)}
        <span class="item">
          <span class="dot {s.state}"></span>
          <span class="name">{s.serverName}</span>
          {#if s.state !== 'ready' && !compact}<span class="state">{STATE_LABEL[s.state]}</span>{/if}
        </span>
      {/each}
    {/if}
  </button>
  {#if open}
    <div class="popover menu" use:clickOutside={() => (open = false)}>
      {#if !workspace.connected}
        <div class="empty">Disconnected from the gutter server; the states below may be out of date.</div>
      {/if}
      {#if statuses.length === 0}
        <div class="empty">No language server started yet. One starts on the first hover or jump in a supported file.</div>
      {/if}
      {#each statuses as s (s.languageId + s.root)}
        <div class="server">
          <div class="line">
            <span class="dot {s.state}"></span>
            <strong>{s.serverName}</strong>
            <span class="faint">{s.languageId}</span>
            <span class="state-badge {s.state}">{STATE_LABEL[s.state]}</span>
          </div>
          {#if s.message}<div class="message">{s.message}</div>{/if}
          <div class="root mono faint" title={s.root}>{s.root}</div>
          {#if s.state === 'ready' && !s.semanticTokensLegend}<div class="faint small">No semantic highlighting from this server.</div>{/if}
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .wrap {
    position: relative;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    height: 24px;
    padding: 0 9px;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: transparent;
    cursor: pointer;
    font-size: var(--fs-small);
  }
  .pill:hover {
    background: var(--bg-hover);
  }
  .pill.compact {
    height: 18px;
    border: 0;
    padding: 0 6px;
    border-radius: var(--radius-xs);
    font-size: var(--fs-xs);
  }
  .pill.offline .dot {
    background: var(--text-faint);
    animation: none;
  }
  .pill.offline .item {
    opacity: 0.6;
  }
  .item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .state {
    color: var(--text-muted);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--text-faint);
    flex: none;
  }
  .dot.ready {
    background: var(--success);
  }
  .dot.indexing,
  .dot.starting {
    background: var(--warn);
    animation: pulse 1.2s ease-in-out infinite;
  }
  .dot.error,
  .dot.unavailable {
    background: var(--danger);
  }
  .menu {
    right: 0;
    top: calc(100% + 6px);
    width: 340px;
    padding: 4px;
  }
  .server {
    padding: 8px;
    border-radius: var(--radius-sm);
  }
  .server + .server {
    border-top: 1px solid var(--border);
  }
  .line {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  .state-badge {
    margin-left: auto;
    font-size: var(--fs-xs);
    padding: 0 6px;
    border-radius: var(--radius-pill);
    background: var(--bg-hover);
    color: var(--text-muted);
  }
  .state-badge.ready {
    background: var(--success-soft);
    color: var(--success-text);
  }
  .state-badge.error,
  .state-badge.unavailable {
    background: var(--danger-soft);
    color: var(--danger-text);
  }
  .state-badge.indexing,
  .state-badge.starting {
    background: var(--warn-soft);
    color: var(--warn-text);
  }
  .message {
    margin-top: 5px;
    font-size: var(--fs-small);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .root {
    margin-top: 4px;
    font-size: var(--fs-xs);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .small {
    font-size: var(--fs-xs);
    margin-top: 3px;
  }
  .empty {
    padding: 8px;
    font-size: var(--fs-small);
    color: var(--text-muted);
  }
  @keyframes pulse {
    50% {
      opacity: 0.4;
    }
  }
</style>
