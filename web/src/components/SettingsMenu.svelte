<script lang="ts">
  import { changeFontSize, refresh, toggleDiffMode, toggleSetting, toggleVimKeys } from '../lib/actions';
  import { labelOf } from '../lib/commands';
  import { hasDiff } from '../lib/features';
  import { popover } from '../lib/overlay';
  import { settings } from '../lib/settings.svelte';
  import { app } from '../lib/state.svelte';
  import { workspace } from '../lib/workspace.svelte';
  import Icon from './Icon.svelte';

  let open = $state(false);
  let gear = $state<HTMLButtonElement>();

  /** Rows that leave the menu: focus goes back to the gear, not to body with the removed row. */
  function leave(then: () => void) {
    open = false;
    gear?.focus();
    then();
  }

  const diffToggles = [
    { key: 'hideUnchanged', label: labelOf('unchanged') },
    { key: 'ignoreWhitespace', label: labelOf('whitespace') },
  ] as const;
  const editorToggles = [
    { key: 'wordWrap', label: labelOf('wrap') },
    { key: 'semanticHighlighting', label: labelOf('semantic') },
    { key: 'minimap', label: labelOf('minimap') },
  ] as const;
  const diff = $derived(hasDiff(app.review));
  const toggles = $derived(diff ? [...diffToggles, ...editorToggles] : editorToggles);
</script>

<div class="wrap">
  <button class="icon-btn" class:on={open} bind:this={gear} aria-haspopup="menu" aria-expanded={open} onclick={() => (open = !open)} title="View settings" aria-label="View settings">
    <Icon name="settings" />
  </button>
  {#if open}
    <div class="popover menu" role="menu" tabindex="-1" use:popover={() => (open = false)}>
      {#if diff}
        <button class="menu-row" role="menuitemcheckbox" aria-checked={!workspace.inline} onclick={toggleDiffMode}>
          <span class="check">{#if settings.diffMode === 'side-by-side'}<Icon name="check" size={14} />{/if}</span>
          {labelOf('diff-mode')}
          {#if settings.diffMode === 'side-by-side' && workspace.inline}<span class="faint note">narrow window</span>{/if}
        </button>
      {/if}
      {#each toggles as t (t.key)}
        <button class="menu-row" role="menuitemcheckbox" aria-checked={settings[t.key]} onclick={() => toggleSetting(t.key)}>
          <span class="check">{#if settings[t.key]}<Icon name="check" size={14} />{/if}</span>
          {t.label}
        </button>
      {/each}
      <button class="menu-row" role="menuitemcheckbox" aria-checked={settings.vimKeys} onclick={toggleVimKeys}>
        <span class="check">{#if settings.vimKeys}<Icon name="check" size={14} />{/if}</span>
        {labelOf('vim')}
      </button>
      <div class="menu-sep"></div>
      <div class="menu-row static">
        <span class="check"></span>
        Font size
        <span class="spacer"></span>
        <button class="icon-btn sm step" onclick={() => changeFontSize(-1)} title={labelOf('font-down')} aria-label={labelOf('font-down')}>−</button>
        <span class="mono size">{settings.fontSize}</span>
        <button class="icon-btn sm step" onclick={() => changeFontSize(1)} title={labelOf('font-up')} aria-label={labelOf('font-up')}>+</button>
      </div>
      <div class="menu-sep"></div>
      <button class="menu-row" role="menuitem" onclick={() => leave(() => void refresh())}>
        <span class="check"><Icon name="refresh" size={14} /></span>
        {labelOf('refresh')}
      </button>
      <button class="menu-row" role="menuitem" onclick={() => leave(() => (workspace.helpOpen = true))}>
        <span class="check"><Icon name="keyboard" size={14} /></span>
        {labelOf('help')}
        <span class="spacer"></span><kbd class="sm">?</kbd>
      </button>
    </div>
  {/if}
</div>

<style>
  .wrap {
    position: relative;
  }
  .menu {
    right: 0;
    top: calc(100% + 6px);
    width: 270px;
  }
  .menu-row {
    padding-left: 4px;
  }
  .static {
    cursor: default;
  }
  .menu-row.static:hover {
    background: transparent;
  }
  .check {
    width: 18px;
    display: inline-flex;
    justify-content: center;
    color: var(--accent);
  }
  .note {
    margin-left: auto;
    font-size: var(--fs-xs);
  }
  .spacer {
    flex: 1;
  }
  .step {
    font-size: var(--fs-lg);
  }
  .size {
    width: 22px;
    text-align: center;
  }
</style>
