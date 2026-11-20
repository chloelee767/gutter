<script lang="ts">
  import { dismissToast, toasts } from '../lib/toasts.svelte';
  import Icon from './Icon.svelte';
</script>

<div class="toasts" role="status" aria-live="polite">
  {#each toasts as toast (toast.id)}
    <div class="toast" class:error={toast.kind === 'error'}>
      <Icon name={toast.kind === 'error' ? 'alert' : 'info'} size={14} />
      <span class="msg">{toast.message}{toast.count > 1 ? ` (${toast.count})` : ''}</span>
      {#if toast.action}
        {@const action = toast.action}
        <button
          class="btn"
          onclick={() => {
            dismissToast(toast.id);
            action.run();
          }}>{action.label}</button
        >
      {/if}
      <button class="icon-btn close" onclick={() => dismissToast(toast.id)} aria-label="Dismiss"><Icon name="x" size={12} /></button>
    </div>
  {/each}
</div>

<style>
  .toasts {
    position: fixed;
    right: 14px;
    bottom: calc(var(--statusbar-h) + 12px);
    z-index: 200;
    display: flex;
    flex-direction: column;
    gap: 6px;
    align-items: flex-end;
    pointer-events: none;
  }
  .toast {
    pointer-events: auto;
    display: flex;
    align-items: flex-start;
    flex-wrap: wrap;
    gap: 8px;
    max-width: 440px;
    padding: 7px 6px 7px 10px;
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    background: var(--bg-elev);
    box-shadow: var(--shadow-pop);
    font-size: var(--fs-small);
    color: var(--text);
    animation: in 0.14s ease-out;
  }
  .toast :global(.icon) {
    margin-top: 1px;
    color: var(--accent);
  }
  .toast.error {
    border-color: color-mix(in srgb, var(--danger) 45%, var(--border-strong));
  }
  .toast.error :global(.icon) {
    color: var(--danger);
  }
  .msg {
    flex: 1 1 200px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .toast .btn {
    order: 3;
    flex-basis: 100%;
    height: auto;
    padding: 2px 8px;
    white-space: normal;
    text-align: left;
  }
  .close {
    width: 18px;
    height: 18px;
  }
  .toast .close :global(.icon) {
    color: var(--text-faint);
    margin: 0;
  }
  @keyframes in {
    from {
      opacity: 0;
      transform: translateY(4px);
    }
  }
</style>
