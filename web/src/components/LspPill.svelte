<script lang="ts">
  import type { LspStatus } from '../../../src/shared/types';
  import { lspLanguageLabel } from '../lib/format';
  import { fetchLspStatus, serverLanguageFor } from '../lib/lsp';
  import { languageFor } from '../lib/models';
  import { popover } from '../lib/overlay';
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

  const BADGE: Record<LspStatus['state'], string> = {
    starting: 'warn',
    indexing: 'warn',
    ready: 'success',
    error: 'danger',
    unavailable: 'danger',
    stopped: '',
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
    class="btn ghost sm pill"
    class:compact
    class:offline={!workspace.connected}
    onclick={toggle}
    aria-expanded={open}
    title={workspace.connected ? 'Language servers' : 'Disconnected from the gutter server: language server state unknown'}
  >
    {#if statuses.length === 0}
      <span class="dot idle"></span><span class="faint">LSP</span>
    {:else}
      {#each statuses as s (s.languageId + s.root)}
        <span class="item">
          <span class="dot {s.state}"></span>
          <span class="name" title={s.serverName}>{lspLanguageLabel(s.languageId)}</span>
          {#if s.state !== 'ready' && !compact}<span class="state">{STATE_LABEL[s.state]}</span>{/if}
        </span>
      {/each}
    {/if}
  </button>
  {#if open}
    <div class="popover menu" role="dialog" aria-label="Language servers" tabindex="-1" use:popover={() => (open = false)}>
      {#if !workspace.connected}
        <div class="empty-state">Disconnected from the gutter server; the states below may be out of date.</div>
      {/if}
      {#if statuses.length === 0}
        <div class="empty-state">No language server started yet. One starts on the first hover or jump in a supported file.</div>
      {/if}
      {#each statuses as s (s.languageId + s.root)}
        <div class="server">
          <div class="line">
            <span class="dot {s.state}"></span>
            <strong class="server-name" title={s.serverName}>{s.serverName}</strong>
            <span class="faint">{lspLanguageLabel(s.languageId)}</span>
            <span class="badge state-badge {BADGE[s.state]}">{STATE_LABEL[s.state]}</span>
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
    gap: 8px;
    color: var(--text);
  }
  .pill.compact {
    padding: 0 6px;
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
    width: min(340px, calc(100vw - 16px));
    /* The top bar keeps its items on one line; the popover's text wraps. */
    white-space: normal;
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
  .server-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .state-badge {
    margin-left: auto;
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
    overflow-wrap: anywhere;
  }
  .small {
    font-size: var(--fs-xs);
    margin-top: 3px;
  }
  /* Very narrow windows: the dots alone (the popover names the servers). */
  @media (max-width: 699px) {
    .pill.compact .name {
      display: none;
    }
  }
  @keyframes pulse {
    50% {
      opacity: 0.4;
    }
  }
</style>
