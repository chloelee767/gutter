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

<div class="overlay-backdrop conflict" role="presentation">
  <div class="overlay-panel dialog" role="alertdialog" aria-modal="true" aria-labelledby="conflict-title">
    <div class="overlay-head">
      <h2 class="overlay-title" id="conflict-title">File changed on disk</h2>
    </div>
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
