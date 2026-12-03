<script lang="ts">
  import { onMount } from 'svelte';
  import { editors } from '../lib/editors.svelte';
  import { trackOverlayFocus } from '../lib/overlay';
  import { workspace } from '../lib/workspace.svelte';

  const conflict = $derived(workspace.conflict!);
  const origin = trackOverlayFocus(() => editors.focus());
  let dialog = $state<HTMLElement>();
  let cancelButton = $state<HTMLButtonElement>();

  onMount(() => cancelButton?.focus());

  function cancel() {
    workspace.conflict = null;
    origin.restore();
  }

  /** Close first: the action may raise a new conflict (e.g. the file changed again). */
  function choose(action: (uri: string) => Promise<void>) {
    const uri = conflict.uri;
    cancel();
    void action(uri);
  }

  /** aria-modal: Tab cycles through the dialog's buttons, never the editor behind it. */
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    } else if (e.key === 'Tab' && dialog) {
      const buttons = [...dialog.querySelectorAll<HTMLButtonElement>('button')];
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.shiftKey ? (at <= 0 ? buttons.length - 1 : at - 1) : (at + 1) % buttons.length;
      e.preventDefault();
      e.stopPropagation();
      buttons[next]?.focus();
    }
  }
</script>

<svelte:window onkeydowncapture={onKey} />

<div class="overlay-backdrop conflict" role="presentation">
  <div class="overlay-panel dialog" bind:this={dialog} role="alertdialog" aria-modal="true" aria-labelledby="conflict-title">
    <div class="overlay-head">
      <h2 class="overlay-title" id="conflict-title">File changed on disk</h2>
    </div>
    <p><code>{conflict.path}</code> was modified on disk after you started editing it. Saving now would overwrite those changes.</p>
    <div class="actions">
      <button class="btn" bind:this={cancelButton} onclick={cancel}>Cancel</button>
      <span class="spacer"></span>
      <button class="btn danger" onclick={() => choose((uri) => editors.reloadFromDisk(uri))}>Discard mine, reload from disk</button>
      <button class="btn primary" onclick={() => choose((uri) => editors.overwrite(uri))}>Overwrite disk</button>
    </div>
  </div>
</div>

<style>
  .conflict {
    z-index: var(--z-dialog);
  }
  .dialog {
    width: 520px;
  }
  p {
    margin: 0;
    padding: var(--sp-5) var(--sp-5) var(--sp-6);
    color: var(--text-muted);
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    gap: 8px;
    padding: 0 var(--sp-5) var(--sp-5);
  }
  .spacer {
    flex: 1;
  }
</style>
