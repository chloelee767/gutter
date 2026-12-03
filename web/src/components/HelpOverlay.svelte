<script lang="ts">
  import { editors } from '../lib/editors.svelte';
  import { closeOnBackdrop, trackOverlayFocus } from '../lib/overlay';
  import { formatKeys } from '../lib/keys';
  import { shortcutGroups } from '../lib/shortcuthelp';
  import { settings } from '../lib/settings.svelte';
  import { app } from '../lib/state.svelte';
  import { workspace } from '../lib/workspace.svelte';

  const groups = $derived(shortcutGroups(app.review, settings.vimKeys));

  // Take focus so keys do not reach the editor behind the overlay; give it back on close.
  const origin = trackOverlayFocus(() => editors.focus());
  let dialog = $state<HTMLElement>();
  $effect(() => {
    dialog?.focus();
  });

  function close() {
    workspace.helpOpen = false;
    origin.restore();
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape' || e.key === '?') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }
</script>

<svelte:window onkeydowncapture={onKey} />

<div class="overlay-backdrop" role="presentation" use:closeOnBackdrop={close}>
  <div class="overlay-panel dialog" bind:this={dialog} role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" tabindex="-1">
    <div class="overlay-head">
      <h2 class="overlay-title">Keyboard shortcuts</h2>
    </div>
    <div class="body">
      {#each groups as group (group.title)}
        {@const stream = group.items.some((item) => item.streamKeys?.length)}
        <!-- One flow of columns; a long group (vim motions) may continue in the next column, a row never splits. -->
        <section class:long={group.wide}>
          <div class="row head">
            <h3>{group.title}</h3>
            {#if stream}<span class="stream-col faint">all files view</span>{/if}
          </div>
          {#each group.items as item (item.label + item.keys.join())}
            <div class="row">
              <span class="label">{item.label}</span>
              <span class="keys">
                {#each item.keys as k (k)}<kbd>{formatKeys(k)}</kbd>{/each}
              </span>
              {#if stream}
                <span class="keys stream-col">
                  {#each item.streamKeys ?? [] as k (k)}<kbd>{formatKeys(k)}</kbd>{/each}
                </span>
              {/if}
            </div>
          {/each}
        </section>
      {/each}
    </div>
    <div class="overlay-footer">
      <span><kbd class="sm">?</kbd><kbd class="sm">esc</kbd> close</span>
      <span class="spacer"></span>
      <span>Vim keys {settings.vimKeys ? 'on' : 'off'} (View settings)</span>
    </div>
  </div>
</div>

<style>
  .dialog {
    width: 1080px;
  }
  .body {
    min-height: 0;
    overflow: auto;
    padding: var(--sp-5) var(--sp-6) var(--sp-2);
    columns: 3 300px;
    column-gap: 28px;
  }
  section {
    break-inside: avoid;
    margin-bottom: var(--sp-6);
    font-size: var(--fs-small);
  }
  section.long {
    break-inside: auto;
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    min-height: 24px;
    padding: 1px 0;
    break-inside: avoid;
  }
  .row.head {
    min-height: 0;
    margin-bottom: var(--sp-2);
    break-after: avoid;
  }
  h3 {
    flex: 1;
    margin: 0;
    font-size: var(--fs-xs);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-faint);
  }
  .label {
    flex: 1;
    min-width: 0;
  }
  /* A key list wraps between keys, never inside one. */
  .keys {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 3px;
    max-width: 55%;
  }
  .keys kbd {
    white-space: nowrap;
  }
  .stream-col {
    flex: none;
    width: 76px;
    font-size: var(--fs-xs);
    text-align: right;
  }
  .spacer {
    flex: 1;
  }
</style>
