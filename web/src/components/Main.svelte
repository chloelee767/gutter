<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { back, copyText, forward, nextFile, showStream } from '../lib/actions';
  import { streamAvailable } from '../lib/flow.svelte';
  import { editors } from '../lib/editors.svelte';
  import { hasDiff } from '../lib/features';
  import { findEntry, setViewed } from '../lib/files';
  import { statusLetter, statusWord } from '../lib/format';
  import { formatPathLabel, labelPath } from '../lib/paths';
  import { isMarkdownPath } from '../lib/rendered';
  import { settings } from '../lib/settings.svelte';
  import { formatKeys } from '../lib/shortcuts';
  import { app } from '../lib/state.svelte';
  import { workspace } from '../lib/workspace.svelte';
  import Icon from './Icon.svelte';
  import Overview from './Overview.svelte';
  import RenderedDoc from './RenderedDoc.svelte';

  let { onready }: { onready: () => void } = $props();

  let diffHost: HTMLDivElement;
  let codeHost: HTMLDivElement;

  const view = $derived(workspace.view);
  const diffReview = $derived(hasDiff(app.review));
  const fileStep = $derived(diffReview ? 'file' : 'file with comments');
  const entry = $derived(workspace.currentPath ? findEntry(workspace.currentPath, app.review) : null);
  const dirty = $derived(!!(workspace.currentHeadUri && workspace.dirty[workspace.currentHeadUri]));
  const diskChanged = $derived(!!(workspace.currentHeadUri && workspace.diskChanged[workspace.currentHeadUri]));
  const opened = $derived(view.kind === 'single' || view.kind === 'rendered' ? view.opened : null);
  const markdownToggle = $derived(
    view.kind === 'rendered' ||
      ((view.kind === 'diff' || (view.kind === 'single' && view.side === 'new')) && view.loc.kind === 'review-file' && isMarkdownPath(view.loc.path)),
  );
  const fsLabel = $derived(opened ? labelPath(opened.absPath, { headRoot: app.review?.headRoot, repoRoot: app.review?.repoRoot }) : null);
  const readOnly = $derived(
    view.kind === 'diff' ? !app.review?.editable : view.kind === 'single' ? (view.opened ? !view.opened.editable : view.side === 'old' || !app.review?.editable) : false,
  );

  const modeNote = $derived.by(() => {
    if (view.kind !== 'single' || !view.file) return null;
    if (view.side === 'old') return 'Deleted file -- showing the old version';
    if (view.file.old.content === null) return view.file.status === 'untracked' ? 'New untracked file' : 'Added file';
    return null;
  });

  onMount(() => {
    editors.mount(diffHost, codeHost);
    onready();
  });
  onDestroy(() => editors.unmount());

  $effect(() => {
    // Re-apply editor options whenever a setting changes.
    void [settings.diffMode, settings.ignoreWhitespace, settings.wordWrap, settings.hideUnchanged, settings.semanticHighlighting, settings.minimap, settings.fontSize];
    editors.applySettings();
  });

  function dirName(path: string): string {
    const i = path.lastIndexOf('/');
    return i >= 0 ? path.slice(0, i + 1) : '';
  }
  function baseName(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
  }
</script>

<section class="main">
  {#if view.kind !== 'empty'}
    <div class="header">
      {#if streamAvailable()}
        <button class="all-files" onclick={showStream} title={`Back to all files (${formatKeys('Alt+A')})`}><Icon name="back" size={14} />All files</button>
      {/if}
      <div class="nav">
        <button class="icon-btn" onclick={back} disabled={!workspace.canBack} title={`Back (${formatKeys('Ctrl+-')})`} aria-label="Back"><Icon name="back" /></button>
        <button class="icon-btn" onclick={forward} disabled={!workspace.canForward} title={`Forward (${formatKeys('Ctrl+Shift+-')})`} aria-label="Forward"><Icon name="forward" /></button>
      </div>

      {#if entry}
        <span class="status st-{statusLetter(entry.status)}" title={statusWord(entry.status)}>{statusLetter(entry.status)}</span>
        <button class="path" title="Copy path" onclick={() => copyText(entry.path, 'Copied path')}>
          {#if entry.oldPath && entry.oldPath !== entry.path}<span class="faint old">{entry.oldPath} →</span>{/if}
          <span class="dir">{dirName(entry.path)}</span><span class="base">{baseName(entry.path)}</span>
        </button>
        {#if dirty}<span class="dirty" title="Unsaved changes ({formatKeys('Mod+S')} to save)">●</span>{/if}
        {#if !entry.binary}
          <span class="counts mono"><span class="add-count">+{entry.additions}</span> <span class="del-count">−{entry.deletions}</span></span>
        {/if}
        {#if modeNote}<span class="chip">{modeNote}</span>{/if}
        {#if entry.generated}<span class="chip">generated</span>{/if}
      {:else if opened && fsLabel}
        <Icon name="file" size={14} class="faint" />
        <button class="path" title={`${opened.absPath} (click to copy)`} onclick={() => copyText(opened.absPath, 'Copied path')}>
          {#if fsLabel.prefix}<span class="prefix">{fsLabel.prefix}/</span>{/if}<span class="dir">{dirName(fsLabel.rest)}</span><span class="base">{baseName(fsLabel.rest)}</span>
        </button>
        {#if dirty}<span class="dirty" title="Unsaved changes">●</span>{/if}
        {#if !opened.relPath}<span class="chip">outside the review</span>{:else if diffReview}<span class="chip">not in diff</span>{/if}
      {:else if view.kind === 'loading' || view.kind === 'error'}
        <span class="path static">{view.loc.kind === 'review-file' ? view.loc.path : formatPathLabel(labelPath(view.loc.absPath, { headRoot: app.review?.headRoot }))}</span>
      {/if}
      {#if readOnly && (view.kind === 'diff' || view.kind === 'single')}<span class="chip faint-chip" title="Edits are disabled for this file">read-only</span>{/if}
      {#if markdownToggle}
        <div class="seg" role="group" aria-label="Markdown view" title={`Toggle rendered markdown (${formatKeys('Mod+Shift+V')})`}>
          <button class:active={view.kind === 'rendered'} aria-pressed={view.kind === 'rendered'} onclick={() => view.kind !== 'rendered' && editors.toggleMarkdownView()}>Rendered</button>
          <button class:active={view.kind !== 'rendered'} aria-pressed={view.kind !== 'rendered'} onclick={() => view.kind === 'rendered' && editors.toggleMarkdownView()}>Source</button>
        </div>
      {/if}

      <span class="spacer"></span>

      {#if workspace.saving}<span class="faint small">Saving…</span>{/if}
      {#if view.kind === 'diff' && settings.hideUnchanged}
        <button class="icon-btn" onclick={() => editors.collapseUnchanged('all')} title="Collapse the unchanged lines again (zM; zc at the cursor)" aria-label="Collapse unchanged lines"><Icon name="fold" /></button>
      {/if}
      {#if entry}
        <label class="viewed" title={`Mark as viewed (${formatKeys('Alt+V')} marks and goes to the next unviewed file)`}>
          <input type="checkbox" checked={entry.viewed} onchange={(e) => setViewed(entry, (e.currentTarget as HTMLInputElement).checked)} />
          Viewed
        </label>
      {/if}
      <div class="nav">
        <button class="icon-btn" onclick={() => nextFile(-1)} title={`Previous ${fileStep} (${formatKeys('Alt+K')})`} aria-label={`Previous ${fileStep}`}><Icon name="up" /></button>
        <button class="icon-btn" onclick={() => nextFile(1)} title={`Next ${fileStep} (${formatKeys('Alt+J')})`} aria-label={`Next ${fileStep}`}><Icon name="down" /></button>
      </div>
    </div>
  {/if}

  {#if diskChanged && workspace.currentHeadUri}
    {@const uri = workspace.currentHeadUri}
    <div class="banner warn">
      <Icon name="alert" size={14} />
      <span>This file changed on disk while you have unsaved edits.</span>
      <button class="btn" onclick={() => editors.reloadFromDisk(uri)}>Reload from disk</button>
      <button class="btn" onclick={() => editors.keepMine(uri)}>Keep my edits</button>
    </div>
  {/if}
  {#if (view.kind === 'diff' || view.kind === 'single' || view.kind === 'rendered') && view.notice}
    <div class="banner info"><Icon name="info" size={14} /><span>{view.notice}</span></div>
  {/if}

  <div class="editors">
    <div class="host" class:hidden={view.kind !== 'diff'} class:inline={workspace.inline} bind:this={diffHost}></div>
    <div class="host" class:hidden={view.kind !== 'single'} bind:this={codeHost}></div>

    {#if view.kind === 'rendered' && editors.renderedSource && view.loc.kind === 'review-file'}
      <!-- One instance per document: highlights, cards and open details belong to the file. -->
      {#key view.loc.path}
        <RenderedDoc
          source={editors.renderedSource.source}
          contentHash={editors.renderedSource.contentHash}
          offsets={editors.renderedSource.offsets}
          path={view.loc.path}
          threads={app.review?.threads ?? []}
          {dirty}
        />
      {/key}
    {:else if view.kind === 'placeholder'}
      <div class="overlay">
        <div class="placeholder">
          <Icon name="file" size={28} />
          <div class="title">{view.title}</div>
          <div class="muted">{view.detail}</div>
        </div>
      </div>
    {:else if view.kind === 'error'}
      <div class="overlay">
        <div class="placeholder">
          <Icon name="alert" size={28} />
          <div class="title">Could not open this file</div>
          <div class="muted msg">{view.message}</div>
          <button class="btn" onclick={() => editors.show(view.loc, { reload: true })}>Retry</button>
        </div>
      </div>
    {:else if view.kind === 'loading'}
      <div class="overlay soft"><div class="muted">Loading…</div></div>
    {:else if view.kind === 'empty' && !diffReview}
      <div class="overlay scroll"><Overview /></div>
    {:else if view.kind === 'empty'}
      <div class="overlay">
        <div class="placeholder">
          {#if app.review && app.review.files.length === 0}
            <div class="title">No changes</div>
            <div class="muted">There is nothing to review in this target. Use {formatKeys('Mod+P')} to browse files anyway.</div>
          {:else}
            <div class="muted">Select a file</div>
          {/if}
        </div>
      </div>
    {/if}
  </div>
</section>

<style>
  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
  }
  .header {
    flex: none;
    display: flex;
    align-items: center;
    gap: 7px;
    height: 34px;
    padding: 0 6px;
    border-bottom: 1px solid var(--border);
    background: var(--bg);
    min-width: 0;
    white-space: nowrap;
  }
  .nav {
    display: flex;
    gap: 0;
  }
  .all-files {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 24px;
    padding: 0 9px 0 5px;
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--accent-soft);
    color: var(--accent-text);
    font-size: var(--fs-small);
    font-weight: 600;
    cursor: pointer;
  }
  .all-files:hover {
    filter: brightness(0.95);
  }
  .status {
    font-family: var(--font-mono);
    font-weight: 700;
    font-size: var(--fs-xs);
  }
  .path {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    padding: 2px 4px;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    font-family: var(--font-mono);
    font-size: var(--fs-code);
    cursor: pointer;
    direction: ltr;
  }
  .path:hover:not(.static) {
    background: var(--bg-hover);
  }
  .path .dir,
  .path .prefix {
    color: var(--text-muted);
  }
  .path .prefix {
    color: var(--accent);
  }
  .path .base {
    font-weight: 600;
  }
  .old {
    margin-right: 4px;
  }
  .dirty {
    color: var(--warn);
    font-size: var(--fs-small);
  }
  .counts {
    font-size: var(--fs-xs);
  }
  .chip {
    padding: 0 6px;
    border-radius: var(--radius-pill);
    background: var(--bg-hover);
    color: var(--text-muted);
    font-size: var(--fs-xs);
    line-height: 17px;
  }
  .faint-chip {
    background: transparent;
    border: 1px solid var(--border);
    color: var(--text-faint);
  }
  .spacer {
    flex: 1;
  }
  .seg {
    display: inline-flex;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    overflow: hidden;
  }
  .seg button {
    height: 22px;
    padding: 0 8px;
    border: 0;
    background: transparent;
    color: var(--text-muted);
    font: inherit;
    font-size: var(--fs-small);
    cursor: pointer;
  }
  .seg button + button {
    border-left: 1px solid var(--border);
  }
  .seg button:hover:not(.active) {
    background: var(--bg-hover);
  }
  .seg button.active {
    background: var(--bg-active);
    color: var(--text);
    cursor: default;
  }
  .small {
    font-size: var(--fs-xs);
  }
  .viewed {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 0 8px;
    height: 24px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    font-size: var(--fs-small);
    cursor: pointer;
    user-select: none;
  }
  .viewed:hover {
    background: var(--bg-hover);
  }
  .viewed input {
    margin: 0;
    accent-color: var(--accent);
  }
  .banner {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 12px;
    font-size: var(--fs-small);
    border-bottom: 1px solid var(--border);
  }
  .banner.warn {
    background: var(--warn-soft);
  }
  .banner.warn :global(.icon) {
    color: var(--warn);
  }
  .banner.info {
    background: var(--accent-soft);
  }
  .banner.info :global(.icon) {
    color: var(--accent);
  }
  .editors {
    position: relative;
    flex: 1;
    min-height: 0;
  }
  .host {
    position: absolute;
    inset: 0;
  }
  /* Inline mode: the original editor is only a line-number strip; Monaco's deletion tint there does not line
     up with the deleted lines shown in the modified editor. */
  .host.inline :global(.editor.original .gutter-delete) {
    background: transparent;
  }
  .host.hidden {
    visibility: hidden;
    pointer-events: none;
  }
  .overlay {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    background: var(--bg);
  }
  .overlay.scroll {
    display: block;
    overflow: auto;
  }
  .overlay.soft {
    background: color-mix(in srgb, var(--bg) 70%, transparent);
  }
  .placeholder {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    max-width: 460px;
    text-align: center;
    color: var(--text-muted);
  }
  .placeholder .title {
    color: var(--text);
    font-weight: 600;
  }
  .msg {
    overflow-wrap: anywhere;
  }
</style>
