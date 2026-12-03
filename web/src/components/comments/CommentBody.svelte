<script lang="ts">
  import { renderMarkdown } from '../../lib/comments/markdown';

  let { body, clamp = false }: { body: string; clamp?: boolean } = $props();
  const html = $derived(renderMarkdown(body));
</script>

<div class="gc-md" class:clamp>{@html html}</div>

<style>
  .gc-md {
    font-size: var(--fs-ui);
    line-height: 1.5;
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .clamp {
    display: -webkit-box;
    -webkit-line-clamp: 1;
    line-clamp: 1;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .gc-md :global(p),
  .gc-md :global(ul),
  .gc-md :global(ol),
  .gc-md :global(pre),
  .gc-md :global(blockquote),
  .gc-md :global(table) {
    margin: 0 0 0.45em;
  }
  .gc-md :global(> :last-child) {
    margin-bottom: 0;
  }
  .gc-md :global(ul),
  .gc-md :global(ol) {
    padding-left: 1.4em;
  }
  .gc-md :global(code) {
    font-family: var(--font-mono);
    font-size: 0.92em;
    padding: 0.05em 0.3em;
    border-radius: var(--radius-xs);
    background: var(--code-inline-bg);
  }
  .gc-md :global(pre) {
    padding: 6px 8px;
    border-radius: var(--radius-sm);
    background: var(--code-bg);
    border: 1px solid var(--border);
    overflow-x: auto;
    font-size: var(--fs-code);
    line-height: 1.45;
  }
  .gc-md :global(pre code) {
    padding: 0;
    background: none;
    font-size: inherit;
  }
  .gc-md :global(a) {
    color: var(--accent);
    text-decoration: none;
  }
  .gc-md :global(a:hover) {
    text-decoration: underline;
  }
  .gc-md :global(blockquote) {
    padding-left: 0.7em;
    border-left: 2px solid var(--border-strong);
    color: var(--text-muted);
  }
  .gc-md :global(h1),
  .gc-md :global(h2),
  .gc-md :global(h3),
  .gc-md :global(h4) {
    font-size: 1em;
    margin: 0.3em 0;
  }
  .gc-md :global(img) {
    max-width: 100%;
  }
  .gc-md :global(table) {
    border-collapse: collapse;
  }
  .gc-md :global(th),
  .gc-md :global(td) {
    border: 1px solid var(--border);
    padding: 2px 6px;
  }
</style>
