<script lang="ts">
  import { onMount } from 'svelte';
  import { zoneContext } from '../../lib/comments/context';
  import { modKey } from '../../lib/comments/ui.svelte';

  let {
    value = $bindable(''),
    placeholder = 'Leave a comment',
    submitLabel = 'Comment',
    autofocus = false,
    busy = false,
    compact = false,
    pristine = '',
    onsubmit,
    oncancel,
    oninput,
  }: {
    value?: string;
    placeholder?: string;
    submitLabel?: string;
    autofocus?: boolean;
    busy?: boolean;
    /** Single-line "Reply..." look until focused or non-empty. */
    compact?: boolean;
    /** Text that counts as "nothing typed" (the original body when editing). */
    pristine?: string;
    onsubmit: (body: string) => void;
    /** Cancel button; Esc also cancels when nothing was typed. */
    oncancel?: () => void;
    oninput?: (value: string) => void;
  } = $props();

  const ctx = zoneContext();
  let textarea: HTMLTextAreaElement;
  let focused = $state(false);
  const expanded = $derived(!compact || focused || value.length > 0);
  const canSubmit = $derived(value.trim().length > 0 && value.trim() !== pristine.trim() && !busy);

  function resize() {
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight + 2, 360)}px`;
  }

  $effect(() => {
    void value;
    void expanded;
    resize();
  });

  onMount(() => {
    if (autofocus) {
      textarea.focus({ preventScroll: true });
      textarea.setSelectionRange(value.length, value.length);
    }
  });

  function submit() {
    if (canSubmit) onsubmit(value.trim());
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.isComposing) return; // IME: Enter/Esc belong to the composition
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      // Handled here: the page's own Esc (vim off, all-files view: leave the code) must not also run.
      e.stopPropagation();
      // Esc never throws typed text away: it closes an untouched editor, otherwise just leaves it.
      if (oncancel && value.trim() === pristine.trim()) oncancel();
      else {
        textarea.blur();
        ctx.focusEditor();
      }
    }
  }

  export function focus() {
    textarea?.focus({ preventScroll: true });
  }
</script>

<div class="composer" class:expanded class:compact>
  <textarea
    bind:this={textarea}
    bind:value
    {placeholder}
    rows={1}
    readonly={busy}
    spellcheck="true"
    onfocus={() => (focused = true)}
    onblur={() => (focused = false)}
    oninput={() => oninput?.(value)}
    {onkeydown}
    aria-label={placeholder}
  ></textarea>
  {#if expanded}
    <div class="row">
      <span class="hint">{modKey}+Enter to {submitLabel.toLowerCase()} · Esc to leave · Markdown</span>
      <div class="buttons">
        {#if oncancel}
          <button type="button" class="btn sm ghost" disabled={busy} onclick={() => oncancel?.()}>Cancel</button>
        {/if}
        <button type="button" class="btn sm primary" disabled={!canSubmit} onclick={submit}>
          {busy ? 'Saving…' : submitLabel}
        </button>
      </div>
    </div>
  {/if}
</div>

<style>
  .composer {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  textarea {
    display: block;
    box-sizing: border-box;
    width: 100%;
    min-height: 56px;
    resize: none;
    margin: 0;
    padding: 6px 8px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-strong);
    background: var(--bg-sunken);
    color: var(--text);
    font: inherit;
    font-size: var(--fs-ui);
    line-height: 1.45;
    outline: none;
  }
  textarea::placeholder {
    color: var(--text-faint);
  }
  textarea:focus {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--focus-ring);
  }
  .compact:not(.expanded) textarea {
    min-height: 0;
    height: 28px !important;
    padding-top: 4px;
    padding-bottom: 4px;
    overflow: hidden;
    cursor: text;
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .hint {
    color: var(--text-faint);
    font-size: var(--fs-small);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .buttons {
    display: flex;
    gap: 6px;
    flex: none;
  }
</style>
