<script lang="ts">
  // References / implementations as a list with a live preview: arrows or j/k move, Enter goes there, Esc closes.
  import { onDestroy, onMount, tick } from 'svelte';
  import { closeLocations, locations, type LocationItem } from '../lib/locations.svelte';
  import { ensureModels } from '../lib/lsp';
  import { forceReadOnly } from '../lib/models';
  import { baseEditorOptions, monaco } from '../lib/monaco';
  import { navigateToUri } from '../lib/navigation';

  let panel: HTMLDivElement;
  let listEl: HTMLDivElement;
  let previewEl: HTMLDivElement;
  let preview: monaco.editor.IStandaloneCodeEditor | null = null;
  let decorations: monaco.editor.IEditorDecorationsCollection | null = null;
  let missing = $state(false);

  const items = $derived(locations.items);
  const selected = $derived<LocationItem | null>(items[locations.index] ?? null);
  const fileCount = $derived(items.filter((item) => item.firstOfFile).length);

  function segments(item: LocationItem): { before: string; match: string; after: string } | null {
    if (item.lineText === null) return null;
    const text = item.lineText;
    const indent = text.length - text.trimStart().length;
    const start = Math.max(indent, item.range.startColumn - 1);
    const end = item.range.endLineNumber === item.range.startLineNumber ? Math.max(start, item.range.endColumn - 1) : text.length;
    return { before: text.slice(indent, start), match: text.slice(start, end), after: text.slice(end, start + 240) };
  }

  function move(delta: number): void {
    if (items.length === 0) return;
    locations.index = Math.max(0, Math.min(items.length - 1, locations.index + delta));
  }

  function moveFile(direction: 1 | -1): void {
    for (let i = locations.index + direction; i >= 0 && i < items.length; i += direction) {
      if (items[i].firstOfFile) {
        locations.index = i;
        return;
      }
    }
  }

  function accept(item: LocationItem | null = selected): void {
    if (!item) return;
    closeLocations({ refocus: false });
    navigateToUri(item.uri, { lineNumber: item.range.startLineNumber, column: item.range.startColumn });
  }

  function onKeydown(e: KeyboardEvent): void {
    if (e.metaKey || e.altKey) return;
    const page = Math.max(1, Math.floor((listEl?.clientHeight ?? 300) / 26) - 2);
    const key = e.ctrlKey ? `C-${e.key}` : e.key;
    const actions: Record<string, () => void> = {
      ArrowDown: () => move(1),
      j: () => move(1),
      'C-n': () => move(1),
      ArrowUp: () => move(-1),
      k: () => move(-1),
      'C-p': () => move(-1),
      PageDown: () => move(page),
      'C-d': () => move(page),
      PageUp: () => move(-page),
      'C-u': () => move(-page),
      Home: () => (locations.index = 0),
      g: () => (locations.index = 0),
      End: () => (locations.index = items.length - 1),
      G: () => (locations.index = items.length - 1),
      Tab: () => moveFile(e.shiftKey ? -1 : 1),
      Enter: () => accept(),
      o: () => accept(),
      Escape: () => closeLocations(),
      q: () => closeLocations(),
    };
    const action = actions[key];
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    action();
  }

  async function showPreview(item: LocationItem | null): Promise<void> {
    if (!preview) return;
    if (!item) {
      preview.setModel(null);
      return;
    }
    let model = monaco.editor.getModel(item.uri);
    if (!model) {
      await ensureModels([item.uri]);
      if (item !== selected) return;
      model = monaco.editor.getModel(item.uri);
    }
    missing = !model;
    if (!model) {
      preview.setModel(null);
      return;
    }
    if (preview.getModel() !== model) preview.setModel(model);
    const line = Math.min(item.range.startLineNumber, model.getLineCount());
    decorations?.clear();
    decorations = preview.createDecorationsCollection([
      { range: new monaco.Range(line, 1, line, 1), options: { isWholeLine: true, className: 'gutter-loc-line' } },
      { range: monaco.Range.lift(item.range), options: { inlineClassName: 'gutter-loc-match' } },
    ]);
    preview.revealLineInCenter(line, monaco.editor.ScrollType.Immediate);
  }

  $effect(() => {
    void showPreview(selected);
  });

  $effect(() => {
    void locations.index;
    void tick().then(() => listEl?.querySelector('.item.selected')?.scrollIntoView({ block: 'nearest' }));
  });

  onMount(() => {
    preview = monaco.editor.create(previewEl, {
      ...baseEditorOptions(),
      model: null,
      readOnly: true,
      glyphMargin: false,
      folding: false,
      contextmenu: false,
      minimap: { enabled: false },
      renderLineHighlight: 'none',
      lineDecorationsWidth: 10,
      stickyScroll: { enabled: true, maxLineCount: 3 },
    });
    forceReadOnly(preview, 'Preview -- press Enter to open this location');
    panel.focus();
    void showPreview(selected);
  });

  onDestroy(() => {
    decorations?.clear();
    preview?.setModel(null);
    preview?.dispose();
  });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="backdrop" onclick={(e) => e.target === e.currentTarget && closeLocations()}>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="panel" role="dialog" aria-label={locations.title} tabindex="0" bind:this={panel} onkeydown={onKeydown}>
    <header>
      <span class="title">{locations.title}</span>
      {#if locations.symbol}<code class="symbol">{locations.symbol}</code>{/if}
      {#if !locations.loading && fileCount > 1}<span class="faint">in {fileCount} files</span>{/if}
      <span class="grow"></span>
      <span class="keys"><kbd>↑</kbd><kbd>↓</kbd> move <kbd>Tab</kbd> next file <kbd>↵</kbd> open <kbd>esc</kbd> close</span>
    </header>
    <div class="split">
      <div class="list" bind:this={listEl} role="listbox" aria-label="Locations">
        {#if locations.loading}
          <div class="loading muted">Asking the language server…</div>
        {/if}
        {#each items as item, i (i)}
          {#if item.firstOfFile}
            <div class="file">
              <span class="dir">{item.dir}</span><span class="name">{item.name}</span>
              {#if item.inReview}<span class="in-review" title="This file is part of the review">in review</span>{/if}
            </div>
          {/if}
          {@const seg = segments(item)}
          <div
            class="item"
            class:selected={i === locations.index}
            role="option"
            tabindex="-1"
            aria-selected={i === locations.index}
            onclick={() => (locations.index = i)}
            ondblclick={() => accept(item)}
          >
            <span class="ln">{item.range.startLineNumber}</span>
            {#if seg}
              <span class="code">{seg.before}<mark>{seg.match}</mark>{seg.after}</span>
            {:else}
              <span class="code faint">line {item.range.startLineNumber}, column {item.range.startColumn}</span>
            {/if}
          </div>
        {/each}
      </div>
      <div class="preview">
        <div class="editor" bind:this={previewEl}></div>
        {#if missing}<div class="no-preview muted">No preview for this file -- press Enter to open it.</div>{/if}
      </div>
    </div>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-overlay);
    display: grid;
    place-items: start center;
    padding-top: 9vh;
    background: var(--backdrop);
  }
  .panel {
    display: flex;
    flex-direction: column;
    width: min(1180px, calc(100vw - 48px));
    height: min(680px, 78vh);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    background: var(--bg);
    box-shadow: var(--shadow-pop);
    overflow: hidden;
    outline: none;
  }
  header {
    flex: none;
    display: flex;
    align-items: center;
    gap: 10px;
    height: 44px;
    padding: 0 14px;
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
  }
  .title {
    font-weight: 650;
  }
  .symbol {
    padding: 1px 7px;
    border-radius: var(--radius-sm);
    background: var(--accent-soft);
    color: var(--accent-text);
    font-weight: 600;
  }
  .grow {
    flex: 1;
  }
  .keys {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--text-faint);
    font-size: var(--fs-xs);
  }
  .keys kbd:not(:first-child) {
    margin-left: 6px;
  }
  .keys kbd + kbd {
    margin-left: 0;
  }
  .split {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(300px, 42%) 1fr;
  }
  .list {
    overflow-y: auto;
    padding: 6px;
    border-right: 1px solid var(--border);
    background: var(--bg-elev);
  }
  .loading {
    padding: 14px 10px;
  }
  .file {
    display: flex;
    align-items: baseline;
    gap: 0;
    padding: 9px 8px 3px;
    font-size: var(--fs-small);
    white-space: nowrap;
    overflow: hidden;
  }
  .file .dir {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--text-faint);
  }
  .file .name {
    flex: none;
    font-weight: 650;
  }
  .in-review {
    flex: none;
    margin-left: 8px;
    padding: 0 6px;
    border-radius: var(--radius-pill);
    background: var(--accent-soft);
    color: var(--accent-text);
    font-size: var(--fs-xs);
    line-height: 16px;
  }
  .item {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 26px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    cursor: pointer;
    white-space: nowrap;
    overflow: hidden;
  }
  .item:hover {
    background: var(--bg-hover);
  }
  .item.selected {
    background: var(--accent);
    color: var(--accent-fg);
  }
  .ln {
    flex: none;
    min-width: 34px;
    text-align: right;
    color: var(--text-faint);
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
  }
  .item.selected .ln {
    color: inherit;
    opacity: 0.75;
  }
  .code {
    overflow: hidden;
    text-overflow: ellipsis;
    font-family: var(--font-mono);
    font-size: var(--fs-code);
    white-space: pre;
  }
  mark {
    border-radius: var(--radius-xs);
    background: color-mix(in srgb, var(--warn) 30%, transparent);
    color: inherit;
  }
  .item.selected mark {
    background: color-mix(in srgb, var(--accent-fg) 30%, transparent);
  }
  .preview {
    position: relative;
    min-width: 0;
  }
  .editor {
    position: absolute;
    inset: 0;
  }
  .no-preview {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    background: var(--bg);
  }
</style>
