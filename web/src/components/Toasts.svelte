<script lang="ts">
  import { dismissToast, toasts } from '../lib/toasts.svelte';
  import Icon from './Icon.svelte';
</script>

<div class="toasts" role="status" aria-live="polite">
  {#each toasts as toast (toast.id)}
    <div class="toast" class:error={toast.kind === 'error'}>
      <div class="row">
        <Icon name={toast.kind === 'error' ? 'alert' : 'info'} size={14} />
        <span class="msg">{toast.message}{toast.count > 1 ? ` (${toast.count})` : ''}</span>
        <button class="icon-btn sm close" onclick={() => dismissToast(toast.id)} aria-label="Dismiss"><Icon name="x" size={12} /></button>
      </div>
      {#if toast.action}
        {@const action = toast.action}
        <button
          class="btn sm action"
          onclick={() => {
            dismissToast(toast.id);
            action.run();
          }}>{action.label}</button
        >
      {/if}
    </div>
  {/each}
</div>

<style>
  .toasts {
    position: fixed;
    right: 14px;
    bottom: 12px;
    z-index: var(--z-toast);
    display: flex;
    flex-direction: column;
    gap: 6px;
    align-items: flex-end;
    pointer-events: none;
  }
  .toast {
    pointer-events: auto;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    max-width: 440px;
    padding: 4px 4px 4px 10px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    background: var(--bg-elev);
    box-shadow: var(--shadow-pop);
    font-size: var(--fs-small);
    color: var(--text);
    animation: in 0.14s ease-out;
  }
  .row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    min-width: 0;
  }
  .row > :global(.icon) {
    margin-top: 4px;
    color: var(--accent);
  }
  .toast.error {
    border-color: color-mix(in srgb, var(--danger) 45%, var(--border-strong));
  }
  .toast.error .row > :global(.icon) {
    color: var(--danger);
  }
  .msg {
    min-width: 0;
    padding: 3px 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .close {
    color: var(--text-faint);
  }
  .action {
    height: auto;
    min-height: var(--control-h-sm);
    margin: 0 4px 4px 22px;
    white-space: normal;
    text-align: left;
  }
  @keyframes in {
    from {
      opacity: 0;
      transform: translateY(4px);
    }
  }
</style>
