<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import type { FileEntry } from '../../../src/shared/types';
  import { saveWithFeedback } from '../lib/actions';
  import { PALETTE_PREFIX } from '../lib/actiontable';
  import { commands, labelOf, runAction, type PaletteCommand } from '../lib/commands';
  import { inStream } from '../lib/flow.svelte';
  import { landingTakesKeyboard } from '../lib/vim/landing';
  import { editors } from '../lib/editors.svelte';
  import { hasDiff } from '../lib/features';
  import { ensureAllFiles } from '../lib/files';
  import { statusLetter } from '../lib/format';
  import { fuzzyFilter, highlightSegments, rankSymbols } from '../lib/fuzzy';
  import { documentSymbols, workspaceSymbols, type WorkspaceSymbol } from '../lib/lsp';
  import { getEntry } from '../lib/models';
  import { monaco } from '../lib/monaco';
  import { goToLocation } from '../lib/locations.svelte';
  import { jump, navigate, navigateToUri } from '../lib/navigation';
  import { closeOnBackdrop } from '../lib/overlay';
  import { trackOverlayFocusOrCode } from '../lib/overlayfocus';
  import { formatPathLabel, labelPath } from '../lib/paths';
  import { paletteFileCandidates } from '../lib/tree';
  import { settings } from '../lib/settings.svelte';
  import { app, openLocation } from '../lib/state.svelte';
  import { pushToast } from '../lib/toasts.svelte';
  import { parseLineQuery } from '../lib/vim/ex';
  import { allFiles, workspace } from '../lib/workspace.svelte';

  type Item =
    | { kind: 'file'; path: string; entry: FileEntry | null; positions: number[] }
    | { kind: 'command'; cmd: PaletteCommand; positions: number[] }
    | { kind: 'line'; line: number; column: number | null }
    | { kind: 'save' }
    | { kind: 'quit' }
    | { kind: 'symbol'; name: string; detail: string; symbolKind: monaco.languages.SymbolKind; range: monaco.IRange; container: string; positions: number[] }
    | { kind: 'wsymbol'; sym: WorkspaceSymbol; positions: number[] }
    | { kind: 'message'; text: string };

  const MAX_ITEMS = 100;

  /** Opened from the page: the keyboard goes into the code only where a landing from the page would take it. */
  const pageTakesKeyboard = () => landingTakesKeyboard({ stream: inStream(), vimKeys: settings.vimKeys, origin: 'page' });
  // Before the input takes focus: where Esc and a backdrop click send focus back to.
  const origin = trackOverlayFocusOrCode();

  let query = $state(workspace.paletteInitial);
  let selected = $state(0);
  let inputEl: HTMLInputElement | undefined = $state();
  let listEl: HTMLDivElement | undefined = $state();

  let docSymbols = $state<{ name: string; detail: string; symbolKind: monaco.languages.SymbolKind; range: monaco.IRange; container: string }[] | null>(null);
  let docSymbolsState = $state<'idle' | 'loading' | 'done' | 'none'>('idle');
  let wsResults = $state<WorkspaceSymbol[] | null>(null);
  let wsLoading = $state(false);
  let wsTimer: ReturnType<typeof setTimeout> | null = null;
  let wsAbort: AbortController | null = null;

  const mode = $derived(query.startsWith('>') ? 'command' : query.startsWith(':') ? 'line' : query.startsWith('@') ? 'symbol' : query.startsWith('#') ? 'wsymbol' : 'file');
  const term = $derived(mode === 'file' ? query.trim() : query.slice(1).trim());

  function symbolModel(): monaco.editor.ITextModel | null {
    const model = editors.activeModel();
    if (model && model.uri.scheme === 'file') return model;
    const head = workspace.currentHeadUri ? getEntry(workspace.currentHeadUri) : undefined;
    return head?.model ?? null;
  }

  function flatten(list: monaco.languages.DocumentSymbol[], container = '', out: NonNullable<typeof docSymbols> = []) {
    for (const s of list) {
      out.push({ name: s.name, detail: s.detail, symbolKind: s.kind, range: s.selectionRange, container });
      if (s.children) flatten(s.children, container ? `${container}.${s.name}` : s.name, out);
    }
    return out;
  }

  async function loadDocSymbols() {
    if (docSymbolsState !== 'idle') return;
    const model = symbolModel();
    if (!model) {
      docSymbolsState = 'none';
      return;
    }
    docSymbolsState = 'loading';
    const result = await documentSymbols(model);
    docSymbols = result ? flatten(result) : [];
    docSymbolsState = result ? 'done' : 'none';
  }

  $effect(() => {
    if (mode === 'symbol') void loadDocSymbols();
  });

  $effect(() => {
    if (mode !== 'wsymbol') return;
    const q = term;
    if (wsTimer) clearTimeout(wsTimer);
    wsAbort?.abort();
    if (!q) {
      wsResults = null;
      wsLoading = false;
      return;
    }
    wsLoading = true;
    wsTimer = setTimeout(async () => {
      const controller = new AbortController();
      wsAbort = controller;
      try {
        const results = await workspaceSymbols(q, symbolModel()?.getLanguageId() ?? workspace.languageId, controller.signal);
        if (!controller.signal.aborted) wsResults = results ?? [];
      } catch {
        if (!controller.signal.aborted) wsResults = [];
      } finally {
        if (!controller.signal.aborted) wsLoading = false;
      }
    }, 200);
  });

  // Built once per file list, not per keystroke.
  const fileCandidates = $derived(paletteFileCandidates(app.review?.files ?? [], allFiles.paths ?? []));

  const items: Item[] = $derived.by(() => {
    const review = app.review;
    if (!review) return [];
    if (mode === 'command') {
      return fuzzyFilter(commands(), term, (c) => c.search, MAX_ITEMS).map((r) => ({ kind: 'command' as const, cmd: r.item, positions: r.match.positions }));
    }
    if (mode === 'line') {
      const query = parseLineQuery(term);
      if (!query) return [{ kind: 'message' as const, text: 'Type a line number, e.g. :120 or :120:8, or w to save' }];
      return [query];
    }
    if (mode === 'symbol') {
      if (docSymbolsState === 'loading' || docSymbolsState === 'idle') return [{ kind: 'message' as const, text: 'Loading symbols…' }];
      if (docSymbolsState === 'none') return [{ kind: 'message' as const, text: 'No symbols (language server unavailable for this file?)' }];
      const ranked = rankSymbols(docSymbols ?? [], term, (s) => s.name, MAX_ITEMS);
      if (ranked.length === 0) return [{ kind: 'message' as const, text: 'No matching symbols' }];
      return ranked.map((r) => ({ kind: 'symbol' as const, ...r.item, positions: r.match.positions }));
    }
    if (mode === 'wsymbol') {
      if (!term) return [{ kind: 'message' as const, text: 'Type to search workspace symbols' }];
      if (wsResults === null) return [{ kind: 'message' as const, text: 'Searching…' }];
      const ranked = rankSymbols(wsResults, term, (s) => s.name, MAX_ITEMS);
      if (ranked.length === 0) return [{ kind: 'message' as const, text: wsLoading ? 'Searching…' : 'No matching symbols' }];
      return ranked.map((r) => ({ kind: 'wsymbol' as const, sym: r.item, positions: r.match.positions }));
    }
    const ranked = fuzzyFilter(fileCandidates, term, (c) => c.path, MAX_ITEMS);
    // Review files first when the query is empty or scores tie closely.
    return ranked.map((r) => ({ kind: 'file' as const, path: r.item.path, entry: r.item.entry, positions: r.match.positions }));
  });

  $effect(() => {
    void items;
    selected = 0;
  });

  function close() {
    workspace.paletteOpen = false;
    wsAbort?.abort();
  }

  /** Closed without running anything. */
  function dismiss() {
    close();
    origin.restore();
  }

  function choose(item: Item | undefined) {
    if (!item || item.kind === 'message') return;
    if (item.kind === 'command' && item.cmd.availability.state === 'disabled') {
      pushToast(item.cmd.availability.reason);
      return;
    }
    // Go to line / symbol: switch this palette's mode (closing and reopening in one tick would not remount it).
    const prefix = item.kind === 'command' ? PALETTE_PREFIX[item.cmd.def.id] : undefined;
    if (prefix) {
      query = prefix;
      inputEl?.focus();
      return;
    }
    close();
    const review = app.review!;
    switch (item.kind) {
      case 'file':
        if (item.entry || !hasDiff(review)) openLocation({ kind: 'review-file', path: item.path });
        else navigate({ kind: 'file', absPath: `${review.headRoot.replace(/\/$/, '')}/${item.path}` });
        break;
      case 'command':
        // The keyboard goes back first, so the command acts from where the palette was opened (a file step decides
        // there whether its landing takes the keyboard) and leaves focus where it puts it.
        if (origin.element) origin.restore();
        else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        runAction(item.cmd.def.id);
        return;
      case 'line':
        void jump(() => editors.revealLine(item.line, item.column));
        break;
      case 'save':
        void saveWithFeedback();
        break;
      case 'quit':
        pushToast('Nothing to quit -- close the tab');
        break;
      case 'symbol': {
        const model = symbolModel();
        if (model) goTo(model.uri, item.range);
        break;
      }
      case 'wsymbol':
        goTo(item.sym.uri, item.sym.range);
        break;
    }
    returnFocusIfLost(item.kind === 'save' || item.kind === 'quit');
  }

  /** Like a definition: in the file being read the cursor moves in place (the all-files view stays), else it opens. */
  function goTo(uri: monaco.Uri, range: monaco.IRange | null) {
    const origin = editors.activeEditor();
    if (origin && range) goToLocation(origin, uri, range);
    else navigateToUri(uri, range ? { lineNumber: range.startLineNumber, column: range.startColumn } : undefined);
  }

  /**
   * The palette input is gone. A jump that left focus nowhere gives it to the editor; `:w` and `:q` give it back to
   * where the palette was opened from, like Esc.
   */
  function returnFocusIfLost(stayed: boolean) {
    setTimeout(() => {
      const el = document.activeElement;
      if (el && el !== document.body) return;
      if (stayed) origin.restore();
      else if (origin.element || pageTakesKeyboard()) editors.focus();
    }, 0);
  }

  async function scrollSelected() {
    await tick();
    listEl?.querySelector('.item.selected')?.scrollIntoView({ block: 'nearest' });
  }

  function onKey(e: KeyboardEvent) {
    const selectable = items.filter((i) => i.kind !== 'message').length;
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
      e.preventDefault();
      if (selectable) selected = (selected + 1) % selectable;
      void scrollSelected();
    } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
      e.preventDefault();
      if (selectable) selected = (selected - 1 + selectable) % selectable;
      void scrollSelected();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(items.filter((i) => i.kind !== 'message')[selected]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      dismiss();
    }
  }

  function symbolIcon(kind: monaco.languages.SymbolKind): string {
    const name = monaco.languages.SymbolKind[kind] ?? 'Variable';
    return `codicon codicon-symbol-${name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()}`;
  }

  function dirOf(path: string) {
    const i = path.lastIndexOf('/');
    return i >= 0 ? path.slice(0, i) : '';
  }
  function baseOf(path: string) {
    return path.slice(path.lastIndexOf('/') + 1);
  }

  const placeholder = $derived(
    mode === 'command' ? 'Run a command' : mode === 'line' ? 'Go to line' : mode === 'symbol' ? 'Go to symbol in file' : mode === 'wsymbol' ? 'Search workspace symbols' : 'Go to file  ( > commands   @ symbols   # workspace symbols   : line )',
  );

  onDestroy(() => {
    if (wsTimer) clearTimeout(wsTimer);
    wsAbort?.abort();
  });

  onMount(() => {
    inputEl?.focus();
    inputEl?.setSelectionRange(query.length, query.length);
    void ensureAllFiles();
  });
</script>

<div class="overlay-backdrop" role="presentation" use:closeOnBackdrop={dismiss}>
  <div class="overlay-panel palette" role="dialog" aria-label="Command palette" tabindex="-1">
    <input
      class="query"
      bind:this={inputEl}
      bind:value={query}
      onkeydown={onKey}
      {placeholder}
      spellcheck="false"
      autocomplete="off"
      aria-label="Palette query"
    />
    <div class="list" bind:this={listEl} role="listbox">
      {#each items.filter((i) => i.kind === 'message') as item, i (i)}
        {#if item.kind === 'message'}<div class="empty-state message">{item.text}</div>{/if}
      {/each}
      {#each items.filter((i) => i.kind !== 'message') as item, i (i)}
        <div
          class="item"
          class:selected={i === selected}
          class:disabled={item.kind === 'command' && item.cmd.availability.state === 'disabled'}
          aria-disabled={item.kind === 'command' && item.cmd.availability.state === 'disabled'}
          role="option"
          aria-selected={i === selected}
          tabindex="-1"
          onpointermove={() => (selected = i)}
          onclick={() => choose(item)}
          onkeydown={() => {}}
        >
          {#if item.kind === 'file'}
            {@const base = baseOf(item.path)}
            {@const dir = dirOf(item.path)}
            <span class="lead">
              {#if item.entry}<span class="st st-{statusLetter(item.entry.status)}">{statusLetter(item.entry.status)}</span>{:else}<span class="st faint">·</span>{/if}
            </span>
            <span class="primary">{#each highlightSegments(base, item.positions, item.path.length - base.length) as s, si (si)}{#if s.hit}<mark>{s.text}</mark>{:else}{s.text}{/if}{/each}</span>
            <span class="secondary">{#each highlightSegments(dir, item.positions) as s, si (si)}{#if s.hit}<mark>{s.text}</mark>{:else}{s.text}{/if}{/each}</span>
            {#if item.entry?.viewed}<span class="badge outline">viewed</span>{/if}
          {:else if item.kind === 'command'}
            <span class="primary">{#each highlightSegments(item.cmd.label, item.positions, item.cmd.search.length - item.cmd.label.length) as s, si (si)}{#if s.hit}<mark>{s.text}</mark>{:else}{s.text}{/if}{/each}</span>
            {#if item.cmd.on !== null}<span class="badge" class:accent={item.cmd.on} class:outline={!item.cmd.on}>{item.cmd.on ? 'on' : 'off'}</span>{/if}
            <span class="spacer"></span>
            {#if item.cmd.availability.state === 'disabled'}
              <span class="reason">{item.cmd.availability.reason}</span>
            {:else}
              {#if item.cmd.keys}<kbd>{item.cmd.keys}</kbd>{/if}
            {/if}
          {:else if item.kind === 'line'}
            <span class="primary">Go to line {item.line}{item.column ? `, column ${item.column}` : ''}</span>
          {:else if item.kind === 'save'}
            <span class="primary">{labelOf('save')} (:w)</span>
          {:else if item.kind === 'quit'}
            <span class="primary">Quit</span>
          {:else if item.kind === 'symbol'}
            <span class="lead"><span class={symbolIcon(item.symbolKind)}></span></span>
            <span class="primary">{#each highlightSegments(item.name, item.positions) as s, si (si)}{#if s.hit}<mark>{s.text}</mark>{:else}{s.text}{/if}{/each}</span>
            <span class="secondary">{item.container}{item.detail ? ` ${item.detail}` : ''}</span>
            <span class="spacer"></span>
            <span class="faint line-no">{item.range.startLineNumber}</span>
          {:else if item.kind === 'wsymbol'}
            <span class="lead"><span class={symbolIcon(item.sym.kind)}></span></span>
            <span class="primary">{#each highlightSegments(item.sym.name, item.positions) as s, si (si)}{#if s.hit}<mark>{s.text}</mark>{:else}{s.text}{/if}{/each}</span>
            <span class="secondary">{item.sym.containerName}</span>
            <span class="spacer"></span>
            <span class="faint path">{formatPathLabel(labelPath(item.sym.uri.fsPath, { headRoot: app.review?.headRoot, repoRoot: app.review?.repoRoot }))}</span>
          {/if}
        </div>
      {/each}
    </div>
    <div class="overlay-footer">
      <span><kbd class="sm">↑↓</kbd> move</span><span><kbd class="sm">↩</kbd> open</span><span><kbd class="sm">esc</kbd> close</span>
      {#if mode === 'file' && !allFiles.paths}<span class="spacer"></span><span>Loading files…</span>{/if}
    </div>
  </div>
</div>

<style>
  .palette {
    width: 680px;
  }
  .query {
    flex: none;
    height: 36px;
    padding: 0 12px;
    border: 0;
    border-bottom: 1px solid var(--border);
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: var(--fs-ui);
    outline: none;
  }
  .query::placeholder {
    color: var(--text-faint);
  }
  .list {
    max-height: min(440px, 60vh);
    min-height: 0;
    overflow-y: auto;
    padding: 4px;
  }
  .item {
    display: flex;
    align-items: center;
    gap: 8px;
    height: var(--row-h-lg);
    padding: 0 8px;
    border-radius: var(--radius-sm);
    cursor: pointer;
    white-space: nowrap;
    font-size: var(--fs-ui);
    min-width: 0;
  }
  .item.selected {
    background: var(--bg-active);
  }
  .item.disabled .primary {
    color: var(--text-faint);
  }
  .reason {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--text-faint);
    font-size: var(--fs-small);
  }
  .lead {
    width: 16px;
    flex: none;
    display: inline-flex;
    justify-content: center;
    color: var(--text-muted);
  }
  .st {
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    font-weight: 700;
  }
  .primary {
    flex: none;
    max-width: 60%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .secondary {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--text-faint);
    font-size: var(--fs-small);
  }
  .spacer {
    flex: 1;
  }
  .path {
    max-width: 45%;
    overflow: hidden;
    text-overflow: ellipsis;
    direction: rtl;
    text-align: left;
    font-size: var(--fs-small);
  }
  .line-no {
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
  }
  mark {
    background: none;
    color: var(--accent);
    font-weight: 600;
  }
  .message {
    align-items: flex-start;
    text-align: left;
  }
</style>
