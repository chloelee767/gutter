<script lang="ts">
  import { formatKeys, shortcutGroups, type ShortcutGroup } from '../lib/shortcuts';
  import { settings } from '../lib/settings.svelte';
  import { app } from '../lib/state.svelte';
  import { workspace } from '../lib/workspace.svelte';

  const groups = $derived(shortcutGroups(app.review));

  // Take focus so keys do not reach the editor behind the overlay; give it back on close.
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let dialog = $state<HTMLElement>();
  $effect(() => {
    dialog?.focus();
  });

  function close() {
    workspace.helpOpen = false;
    previousFocus?.focus({ preventScroll: true });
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

<div class="backdrop" role="presentation" onclick={close}>
  <div class="dialog" bind:this={dialog} role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" tabindex="-1" onclick={(e) => e.stopPropagation()} onkeydown={() => {}}>
    <div class="head">
      <h2>Keyboard shortcuts</h2>
      <span class="faint">Esc to close</span>
    </div>
    {#snippet items(group: ShortcutGroup)}
      {#each group.items as item (item.label + item.keys.join())}
        <div class="item">
          <span class="label">{item.label}</span>
          <span class="keys">
            {#each item.keys as k, i (k)}{#if i > 0}<span class="sep faint">,</span>{/if}<kbd>{formatKeys(k)}</kbd>{/each}
          </span>
        </div>
      {/each}
    {/snippet}
    <div class="groups">
      {#each groups.filter((g) => !g.vim) as group (group.title)}
        <section>
          <h3>{group.title}</h3>
          {@render items(group)}
        </section>
      {/each}
    </div>
    {#each groups.filter((g) => g.vim) as group (group.title)}
      <!-- The vim group is long: its own row, in columns, so it fits without scrolling. -->
      <section class="vim">
        <h3>{settings.vimKeys ? group.title : `${group.title} (off -- turn on in View settings)`}</h3>
        <div class="vim-items">{@render items(group)}</div>
      </section>
    {/each}
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-overlay);
    display: grid;
    place-items: center;
    background: var(--backdrop);
  }
  .dialog {
    width: min(1080px, calc(100vw - 40px));
    max-height: calc(100vh - 80px);
    overflow: auto;
    padding: 18px 22px 22px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    background: var(--bg-elev);
    box-shadow: var(--shadow-pop);
    outline: none;
  }
  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin-bottom: 10px;
  }
  h2 {
    margin: 0;
    font-size: var(--fs-lg);
    font-weight: 600;
  }
  .groups,
  .vim-items {
    columns: 3 300px;
    column-gap: 28px;
  }
  .vim-items .item {
    break-inside: avoid;
  }
  section {
    break-inside: avoid;
    margin-bottom: 14px;
  }
  h3 {
    margin: 0 0 6px;
    font-size: var(--fs-xs);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-faint);
  }
  .item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 3px 0;
    font-size: var(--fs-small);
  }
  .keys {
    display: inline-flex;
    gap: 4px;
    align-items: center;
    flex: none;
  }
  .sep {
    margin-left: -3px;
  }
</style>
