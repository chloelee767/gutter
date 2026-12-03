<script lang="ts">
  import { editors } from '../lib/editors.svelte';
  import { workspace } from '../lib/workspace.svelte';

  const conflict = $derived(workspace.conflict!);

  /** Close first: the action may raise a new conflict (e.g. the file changed again). */
  function choose(action: (uri: string) => Promise<void>) {
    const uri = conflict.uri;
    workspace.conflict = null;
    void action(uri);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      workspace.conflict = null;
    }
  }
</script>

<svelte:window onkeydown={onKey} />

<div class="backdrop" role="presentation">
  <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="conflict-title">
    <h2 id="conflict-title">File changed on disk</h2>
    <p><code>{conflict.path}</code> was modified on disk after you started editing it. Saving now would overwrite those changes.</p>
    <div class="actions">
      <button class="btn" onclick={() => (workspace.conflict = null)}>Cancel</button>
      <span class="spacer"></span>
      <button class="btn danger" onclick={() => choose((uri) => editors.reloadFromDisk(uri))}>Discard mine, reload from disk</button>
      <button class="btn primary" onclick={() => choose((uri) => editors.overwrite(uri))}>Overwrite disk</button>
    </div>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-dialog);
    display: grid;
    place-items: center;
    background: var(--backdrop);
  }
  .dialog {
    width: min(520px, calc(100vw - 40px));
    padding: 18px 20px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    background: var(--bg-elev);
    box-shadow: var(--shadow-pop);
  }
  h2 {
    margin: 0 0 8px;
    font-size: var(--fs-lg);
    font-weight: 600;
  }
  p {
    margin: 0 0 16px;
    color: var(--text-muted);
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    gap: 8px;
  }
  .spacer {
    flex: 1;
  }
</style>
