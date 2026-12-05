<script lang="ts" module>
  import type { InputInspection, OpenChoice } from '../../../src/shared/types';

  export interface AddRequest {
    input: string;
    inspection: InputInspection;
    choice: OpenChoice | undefined;
  }
</script>

<script lang="ts">
  import { api } from '../lib/api';
  import { buildChoice, canSubmit, defaultPathChoice, type PathChoice } from '../lib/addinput';
  import Icon from './Icon.svelte';

  const INSPECT_DEBOUNCE_MS = 300;

  let { onsubmit }: { onsubmit: (request: AddRequest) => void } = $props();

  let value = $state('');
  let inspection = $state<InputInspection | null>(null);
  let inspectError = $state<string | null>(null);
  let picked = $state<PathChoice>('local');
  let spec = $state('');

  // The input a result belongs to is implied: every change clears it and cancels the stale request.
  $effect(() => {
    const input = value.trim();
    inspection = null;
    inspectError = null;
    if (!input) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const result = await api.inspect(input, { signal: controller.signal });
        if (controller.signal.aborted) return;
        inspection = result;
        if (result.kind === 'path') picked = defaultPathChoice(result);
      } catch (err) {
        if (!controller.signal.aborted) inspectError = (err as Error).message;
      }
    }, INSPECT_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  });

  const ready = $derived(inspection !== null && canSubmit(inspection, picked, spec));

  function submit() {
    if (!inspection || !ready) return;
    onsubmit({ input: value.trim(), inspection, choice: buildChoice(inspection, picked, spec) });
    value = '';
    spec = '';
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape') {
      value = '';
      spec = '';
    }
  }
</script>

<section class="add">
  <div class="line">
    <input
      class="input"
      placeholder="Add a review: paste a GitHub PR URL or an absolute path…"
      aria-label="Add a review"
      spellcheck="false"
      autocomplete="off"
      bind:value
      {onkeydown}
    />
    <button class="btn primary" disabled={!ready} onclick={submit}>Add</button>
  </div>
  {#if inspectError}
    <p class="result error" role="alert"><Icon name="alert" size={14} />{inspectError}</p>
  {:else if inspection?.kind === 'pr'}
    <p class="result"><Icon name="pull-request" size={14} />Pull request {inspection.owner}/{inspection.repo} #{inspection.number}</p>
  {:else if inspection?.kind === 'path' && !inspection.git}
    <p class="result"><Icon name="folder" size={14} />Files review of <code>{inspection.filesRoot.root}</code></p>
  {:else if inspection?.kind === 'path' && inspection.git}
    <div class="choices" role="radiogroup" aria-label="What to review">
      <span class="result"><Icon name="branch" size={14} />Git repo <code>{inspection.git.repoRoot}</code></span>
      <label><input type="radio" name="choice" value="local" bind:group={picked} />Local changes</label>
      <label><input type="radio" name="choice" value="files" bind:group={picked} />Files review of <code>{inspection.filesRoot.root}</code></label>
      <label class="branch">
        <input type="radio" name="choice" value="branch" bind:group={picked} />Branch or range
        <input
          class="input spec"
          placeholder="main"
          aria-label="Branch or range"
          spellcheck="false"
          bind:value={spec}
          onfocus={() => (picked = 'branch')}
          {onkeydown}
        />
      </label>
    </div>
  {/if}
</section>

<style>
  .add {
    margin-bottom: 20px;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg-elev);
  }
  .line {
    display: flex;
    gap: 8px;
  }
  .result {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 8px 0 0;
    color: var(--text-muted);
    font-size: var(--fs-small);
  }
  .result.error {
    color: var(--danger-text);
  }
  .result :global(.icon) {
    flex: none;
  }
  .choices {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
    margin-top: 8px;
    font-size: var(--fs-small);
  }
  .choices .result {
    margin: 0 0 2px;
  }
  label {
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
  }
  .spec {
    width: 200px;
  }
  code {
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
