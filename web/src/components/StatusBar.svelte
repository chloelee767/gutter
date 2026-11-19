<script lang="ts">
  import { plural } from '../lib/comments/format';
  import { viewedEnabled } from '../lib/features';
  import { viewedProgress } from '../lib/files';
  import { statusForLanguage } from '../lib/lsp';
  import { monaco } from '../lib/monaco';
  import { settings } from '../lib/settings.svelte';
  import { app } from '../lib/state.svelte';
  import { vim, type VimMode } from '../lib/vim/mode.svelte';
  import { workspace } from '../lib/workspace.svelte';

  const MODE_LABELS: Record<VimMode, string> = { normal: 'NORMAL', insert: 'INSERT', visual: 'VISUAL', 'visual-line': 'V-LINE' };

  const progress = $derived(viewedProgress(app.review));
  const openThreads = $derived(app.review?.threads.filter((t) => t.status === 'open').length ?? 0);
  const lsp = $derived(statusForLanguage(workspace.languageId));
  const languageName = $derived.by(() => {
    const id = workspace.languageId;
    if (!id) return null;
    const lang = monaco.languages.getLanguages().find((l) => l.id === id);
    return lang?.aliases?.[0] ?? id;
  });
  const dirtyCount = $derived(Object.keys(workspace.dirty).length);
  const fileView = $derived(['diff', 'single', 'placeholder', 'error'].includes(workspace.view.kind));
</script>

<footer class="statusbar">
  {#if settings.vimKeys && fileView}
    <span class="vim-mode {vim.mode}">{MODE_LABELS[vim.mode]}</span>
    {#if vim.pending}<span class="showcmd">{vim.pending}</span>{/if}
  {/if}
  {#if workspace.cursor && (workspace.view.kind === 'diff' || workspace.view.kind === 'single')}
    <span>Ln {workspace.cursor.line}, Col {workspace.cursor.column}</span>
  {/if}
  {#if languageName && (workspace.view.kind === 'diff' || workspace.view.kind === 'single')}
    <span>{languageName}</span>
  {/if}
  {#if lsp}
    <span class="lsp {lsp.state}" title={lsp.message ?? ''}>
      <span class="dot"></span>{lsp.serverName}: {lsp.state}{lsp.message && lsp.state !== 'ready' ? ` (${lsp.message})` : ''}
    </span>
  {/if}
  {#if dirtyCount > 0}
    <span class="dirty">● {dirtyCount} unsaved</span>
  {/if}
  <span class="spacer"></span>
  {#if !workspace.connected}<span class="offline">reconnecting…</span>{/if}
  {#if viewedEnabled(app.review)}
    <span title="Viewed files (generated files not counted)">{progress.viewed}/{progress.total} viewed</span>
  {:else}
    <span>{plural(openThreads, 'open comment')}</span>
  {/if}
  <button class="help" onclick={() => (workspace.helpOpen = true)}><kbd>?</kbd> shortcuts</button>
</footer>

<style>
  .statusbar {
    flex: none;
    display: flex;
    align-items: center;
    gap: 14px;
    height: var(--statusbar-h);
    padding: 0 10px;
    border-top: 1px solid var(--border);
    background: var(--bg-elev);
    color: var(--text-muted);
    font-size: 11px;
    white-space: nowrap;
    overflow: hidden;
  }
  .spacer {
    flex: 1;
  }
  .vim-mode {
    padding: 1px 6px;
    border: 1px solid color-mix(in srgb, currentColor 35%, transparent);
    border-radius: var(--radius-sm);
    background: var(--bg-hover);
    color: var(--text);
    font-family: var(--font-mono);
    font-size: var(--fs-small);
    font-weight: 700;
    line-height: 14px;
    letter-spacing: 0.04em;
  }
  .vim-mode.insert {
    background: var(--success-soft);
    color: var(--success-text);
  }
  .vim-mode.visual,
  .vim-mode.visual-line {
    background: var(--warn-soft);
    color: var(--warn-text);
  }
  .showcmd {
    min-width: 2ch;
    color: var(--text);
    font-family: var(--font-mono);
    font-size: var(--fs-small);
    font-weight: 600;
  }
  .lsp {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 50vw;
  }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--text-faint);
    flex: none;
  }
  .lsp.ready .dot {
    background: var(--success);
  }
  .lsp.indexing .dot,
  .lsp.starting .dot {
    background: var(--warn);
  }
  .lsp.error .dot,
  .lsp.unavailable .dot {
    background: var(--danger);
  }
  .dirty {
    color: var(--warn);
  }
  .offline {
    color: var(--danger);
  }
  .help {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font-size: 11px;
    cursor: pointer;
  }
  .help kbd {
    line-height: 13px;
    min-width: 14px;
    padding: 0 3px;
  }
</style>
