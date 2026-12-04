<script lang="ts">
  // The one viewed toggle (file list, file cards, one-file header). `compact` is the mark alone, for dense rows.
  import Icon from './Icon.svelte';

  let { checked, compact = false, title, onchange }: { checked: boolean; compact?: boolean; title: string; onchange: (checked: boolean) => void } = $props();

  function onclick(e: MouseEvent) {
    // Rows and card headers act on clicks themselves (open, collapse): the toggle only toggles.
    e.stopPropagation();
    onchange(!checked);
  }
</script>

<button class="viewed-toggle" class:compact class:on={checked} role="checkbox" aria-checked={checked} aria-label="Viewed" {title} {onclick}>
  <span class="mark">{#if checked}<Icon name="check" size={12} />{/if}</span>
  {#if !compact}<span class="label">Viewed</span>{/if}
</button>

<style>
  .viewed-toggle {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: var(--control-h-sm);
    padding: 0 8px 0 5px;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--text-muted);
    font: inherit;
    font-size: var(--fs-small);
    cursor: pointer;
    user-select: none;
  }
  .viewed-toggle:hover {
    border-color: var(--border-strong);
    color: var(--text);
  }
  .viewed-toggle.on {
    border-color: transparent;
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .viewed-toggle.compact {
    width: var(--control-h-sm);
    padding: 0;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
  }
  .mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-xs);
    background: var(--bg);
    color: var(--accent-fg);
  }
  .viewed-toggle:hover .mark {
    border-color: var(--accent);
  }
  .on .mark {
    border-color: var(--accent);
    background: var(--accent);
  }
</style>
