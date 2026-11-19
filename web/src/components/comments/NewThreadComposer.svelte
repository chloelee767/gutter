<script lang="ts">
  import type { ResolvedThread } from '../../../../src/shared/types';
  import * as actions from '../../lib/comments/actions';
  import { draftKeys, drafts, type CharRangeDraftRef, type LineDraftRef } from '../../lib/comments/drafts';
  import { lineLabel } from '../../lib/comments/format';
  import { app, notify } from '../../lib/state.svelte';
  import Composer from './Composer.svelte';

  let {
    model,
  }: {
    /** path, side and lines (Monaco) or a char range (`range`, e.g. a selection in a rendered view). */
    model: (LineDraftRef | CharRangeDraftRef) & {
      /** Hash of the content when the composer opened (sent with the comment). */
      contentHash: string | null;
      /** The restored draft was written against a different version of the file. */
      staleDraft: boolean;
      /** Focus on open (not for drafts restored when a file opens). */
      autofocus: boolean;
      /** Side shown in the label (inline diffs show both sides in one editor). */
      showSide: boolean;
      isDirty: () => boolean;
      onclose: () => void;
      oncreated: (thread: ResolvedThread) => void;
    };
  } = $props();

  const key = $derived(draftKeys.newThread(app.review?.id ?? '', model));
  const savedDraft = () => drafts.body(key);
  let text = $state(savedDraft());
  let busy = $state(false);

  async function submit(body: string) {
    if (model.isDirty()) {
      // Positions in an unsaved buffer don't match the file the server anchors to.
      notify('Save the file before commenting', 'error');
      return;
    }
    busy = true;
    try {
      const thread = await actions.createThread({
        path: model.path,
        side: model.side,
        ...('range' in model ? { start: model.range.start, end: model.range.end } : { startLine: model.startLine, endLine: model.endLine }),
        contentHash: model.contentHash,
        body,
      });
      if (thread) {
        drafts.remove(key);
        model.oncreated(thread);
      }
    } finally {
      busy = false;
    }
  }

  function cancel() {
    drafts.remove(key);
    model.onclose();
  }
</script>

<div class="gc-card gc-new">
  <div class="head">
    <span class="title">New comment</span>
    <span class="where">{model.showSide ? `${model.side} ` : ''}{'range' in model ? 'selection' : lineLabel(model.startLine, model.endLine)}</span>
    {#if model.staleDraft}
      <span class="gc-badge warn" title="This draft was written against another version of the file; check the {'range' in model ? 'selection' : 'lines'}">restored draft -- file changed</span>
    {/if}
  </div>
  <Composer
    bind:value={text}
    autofocus={model.autofocus}
    submitLabel="Comment"
    {busy}
    oninput={(v) => drafts.set(key, v, { contentHash: model.contentHash })}
    onsubmit={submit}
    oncancel={cancel}
  />
</div>

<style>
  .gc-new {
    box-sizing: border-box;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--bg-elev);
    padding: 6px 10px 8px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 22px;
    margin-bottom: 4px;
    font-size: var(--fs-small);
  }
  .title {
    font-weight: 600;
    color: var(--text);
  }
  .where {
    color: var(--text-faint);
    font-family: var(--font-mono);
  }
</style>
