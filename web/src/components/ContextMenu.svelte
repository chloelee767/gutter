<script lang="ts">
  // The editor context menu (contextmenu.svelte.ts): fixed at body level so cards and editors never clip it.
  import { tick } from 'svelte';
  import { stepIndex } from '../lib/contextmenu';
  import { closeContextMenu, contextMenu, runMenuItem } from '../lib/contextmenu.svelte';

  const MARGIN = 4;

  let menu = $state<HTMLDivElement | null>(null);
  let active = $state(-1);
  let pos = $state({ left: 0, top: 0 });

  const entries = $derived(contextMenu.model.entries);

  $effect(() => {
    if (!contextMenu.open) return;
    const { x, y } = contextMenu;
    active = -1;
    pos = { left: x, top: y };
    void tick().then(() => {
      if (!menu) return;
      // Like a native menu: flip to the other side of the pointer when there is no room, then clamp.
      const { width, height } = menu.getBoundingClientRect();
      const left = x + width + MARGIN > innerWidth ? x - width : x;
      const top = y + height + MARGIN > innerHeight ? y - height : y;
      pos = {
        left: Math.max(MARGIN, Math.min(left, innerWidth - width - MARGIN)),
        top: Math.max(MARGIN, Math.min(top, innerHeight - height - MARGIN)),
      };
      menu.focus();
    });
    const close = () => closeContextMenu();
    const closeWithoutFocus = () => closeContextMenu({ refocus: false });
    const onDown = (e: PointerEvent) => {
      if (!menu?.contains(e.target as Node)) closeWithoutFocus();
    };
    window.addEventListener('pointerdown', onDown, true);
    const onWheel = (e: WheelEvent) => {
      if (!menu?.contains(e.target as Node)) close();
    };
    // Wheel rather than scroll events: Monaco scrolls without DOM scroll events, and the click itself may scroll the
    // stream to reveal the cursor. The keys are the menu's and a scrollbar drag is a pointerdown outside.
    window.addEventListener('wheel', onWheel, { capture: true, passive: true });
    window.addEventListener('resize', close);
    window.addEventListener('blur', closeWithoutFocus);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('wheel', onWheel, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', closeWithoutFocus);
    };
  });

  $effect(() => {
    if (active >= 0) menu?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.focus();
  });

  function run(index: number): void {
    const entry = entries[index];
    if (entry && entry !== 'separator' && entry.availability.state === 'enabled') runMenuItem(entry.id);
  }

  function onKeydown(e: KeyboardEvent): void {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const keys: Record<string, () => void> = {
      ArrowDown: () => (active = stepIndex(entries, active, 1)),
      j: () => (active = stepIndex(entries, active, 1)),
      ArrowUp: () => (active = stepIndex(entries, active, -1)),
      k: () => (active = stepIndex(entries, active, -1)),
      Home: () => (active = stepIndex(entries, -1, 1)),
      End: () => (active = stepIndex(entries, -1, -1)),
      Enter: () => run(active),
      ' ': () => run(active),
      Escape: () => closeContextMenu(),
      Tab: () => closeContextMenu(),
    };
    const handler = keys[e.key];
    if (!handler) return;
    e.preventDefault();
    e.stopPropagation();
    handler();
  }
</script>

{#if contextMenu.open}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    bind:this={menu}
    class="popover ctx-menu"
    data-own-keys
    role="menu"
    tabindex="-1"
    style:left="{pos.left}px"
    style:top="{pos.top}px"
    onkeydown={onKeydown}
    oncontextmenu={(e) => e.preventDefault()}
  >
    {#each entries as entry, i (i)}
      {#if entry === 'separator'}
        <div class="menu-sep" role="separator"></div>
      {:else}
        {@const disabled = entry.availability.state === 'disabled'}
        <button
          type="button"
          class="menu-row"
          class:active={active === i}
          role="menuitem"
          data-index={i}
          tabindex="-1"
          {disabled}
          aria-disabled={disabled}
          title={entry.availability.state === 'disabled' ? entry.availability.reason : undefined}
          onpointermove={() => !disabled && active !== i && (active = i)}
          onclick={() => run(i)}
        >
          <span class="label">{entry.label}</span>
          {#if entry.keys}<span class="keys">{entry.keys}</span>{/if}
        </button>
      {/if}
    {/each}
    {#if contextMenu.model.reason}
      <div class="menu-sep" role="separator"></div>
      <div class="reason">{contextMenu.model.reason}</div>
    {/if}
  </div>
{/if}

<style>
  .ctx-menu {
    position: fixed;
    max-width: min(420px, calc(100vw - 8px));
    outline: none;
  }
  .menu-row.active {
    background: var(--bg-hover);
  }
  .label {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .keys {
    margin-left: 24px;
    color: var(--text-muted);
    font-size: var(--fs-xs);
  }
  .reason {
    max-width: 300px;
    padding: 3px 8px 2px;
    color: var(--text-muted);
    font-size: var(--fs-xs);
    white-space: normal;
  }
</style>
