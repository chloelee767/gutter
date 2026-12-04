<script lang="ts">
  import { tick } from 'svelte';
  import type { Comment, ResolvedThread } from '../../../../src/shared/types';
  import * as actions from '../../lib/comments/actions';
  import { zoneContext } from '../../lib/comments/context';
  import { draftKeys, drafts } from '../../lib/comments/drafts';
  import { absoluteTime, firstLine, plural, relativeTime, threadLocationLabel } from '../../lib/comments/format';
  import { clock, threadUi } from '../../lib/comments/ui.svelte';
  import { popover } from '../../lib/overlay';
  import { app } from '../../lib/state.svelte';
  import Icon from '../Icon.svelte';
  import CommentBody from './CommentBody.svelte';
  import Composer from './Composer.svelte';
  import OldSideBadge from './OldSideBadge.svelte';

  let { thread, rendered = false }: { thread: ResolvedThread; rendered?: boolean } = $props();

  const ctx = zoneContext();
  const reviewId = $derived(app.review?.id ?? '');
  const root = $derived(thread.comments[0]);
  const replies = $derived(thread.comments.slice(1));
  const resolved = $derived(thread.status === 'resolved');
  const anchorState = $derived(thread.resolution.state);
  const collapsed = $derived(threadUi.isCollapsed(thread));
  const flashing = $derived(threadUi.isFlashing(thread.id));

  let busy = $state(false);
  let showOriginal = $state(false);
  let menuFor = $state<string | null>(null);
  let confirmDelete = $state<string | null>(null);
  /** comment id -> its "Comment actions" button, where a dismissed delete confirm gives focus back. */
  const actionButtons: Record<string, HTMLButtonElement> = {};

  const replyKey = $derived(draftKeys.reply(reviewId, thread.id));
  let replyText = $state('');
  let replyLoadedFor = '';
  $effect.pre(() => {
    if (replyLoadedFor !== replyKey) {
      replyLoadedFor = replyKey;
      replyText = drafts.body(replyKey);
    }
  });

  /** comment id -> text being edited; restored from drafts so an unfinished edit survives a reload. */
  let edits = $state<Record<string, string>>({});
  let editsLoadedFor = '';
  $effect.pre(() => {
    const key = `${reviewId}:${thread.comments.map((c) => c.id).join(',')}`;
    if (editsLoadedFor === key) return;
    editsLoadedFor = key;
    for (const c of thread.comments) {
      const d = drafts.get(draftKeys.edit(reviewId, c.id));
      if (d && edits[c.id] === undefined) edits[c.id] = d.body;
    }
  });

  async function run(fn: () => Promise<boolean>): Promise<boolean> {
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
    }
  }

  /** Like the new-thread composer's Cancel: the text goes, and the box is back to "Reply…". */
  function cancelReply() {
    drafts.remove(replyKey);
    replyText = '';
    ctx.focusEditor();
  }

  async function submitReply(body: string) {
    if (await run(() => actions.reply(thread, body))) {
      drafts.remove(replyKey);
      replyText = '';
    }
  }

  function startEdit(c: Comment) {
    menuFor = null;
    edits[c.id] ??= c.body;
    if (collapsed) threadUi.setCollapsed(thread.id, false);
  }

  function updateEdit(c: Comment, v: string) {
    if (v.trim() === c.body.trim()) drafts.remove(draftKeys.edit(reviewId, c.id));
    else drafts.set(draftKeys.edit(reviewId, c.id), v);
  }

  function discardEdit(c: Comment) {
    delete edits[c.id];
    drafts.remove(draftKeys.edit(reviewId, c.id));
  }

  /** Like the other composers: a closed edit box gives the keyboard back to the code. */
  function endEdit(c: Comment) {
    discardEdit(c);
    ctx.focusEditor();
  }

  async function saveEdit(c: Comment, body: string) {
    if (await run(() => actions.editComment(c, body))) endEdit(c);
  }

  async function dismissDelete(c: Comment) {
    confirmDelete = null;
    await tick();
    actionButtons[c.id]?.focus({ preventScroll: true });
  }

  async function remove(c: Comment) {
    confirmDelete = null;
    if (await run(() => actions.deleteComment(thread, c))) {
      discardEdit(c);
      if (c.id === root?.id) drafts.remove(replyKey);
      ctx.focusEditor();
    }
  }

  async function toggleStatus() {
    const next = resolved ? 'open' : 'resolved';
    if (await run(() => actions.setStatus(thread, next))) {
      threadUi.resetCollapsed(thread.id);
      if (next === 'resolved') ctx.focusEditor();
    }
  }

  function toggleCollapsed() {
    threadUi.toggle(thread);
  }

  const summary = $derived(root ? firstLine(root.body) : '');
  const location = $derived(threadLocationLabel(thread, { rendered }));
</script>

{#snippet chevron(open: boolean)}
  <span class="chev" class:open><Icon name="chevron-right" size={12} /></span>
{/snippet}

{#snippet badges()}
  {#if thread.side === 'old'}<OldSideBadge />{/if}
  {#if anchorState === 'orphaned'}
    <span class="badge warn" title="The commented code is gone from this version of the file">outdated</span>
  {:else if anchorState === 'changed'}
    <span class="badge warn" title="The commented code changed after this comment was written">code changed since comment</span>
  {/if}
  <!-- "Resolved by X" says it where the resolver is known. -->
  {#if resolved && !thread.resolvedBy}<span class="badge success">resolved</span>{/if}
{/snippet}

<article
  class="gc-card"
  class:collapsed
  class:resolved
  class:flash={flashing}
  data-thread-id={thread.id}
  aria-label="Comment thread by {root?.author ?? 'unknown'}"
>
  {#if collapsed}
    <button type="button" class="summary" onclick={toggleCollapsed} aria-expanded="false" title="Expand thread">
      {@render chevron(false)}
      {@render badges()}
      {#if resolved && thread.resolvedBy}
        <span class="who">Resolved by {thread.resolvedBy}</span><span class="sep">--</span>
      {:else if root}
        <span class="who">{root.author}</span>
      {/if}
      <span class="text">{summary}</span>
      {#if replies.length}<span class="count">{plural(replies.length, 'reply', 'replies')}</span>{/if}
    </button>
  {:else}
    <header class="bar">
      <button type="button" class="icon-btn sm chev-btn" onclick={toggleCollapsed} aria-expanded="true" title="Collapse thread">
        {@render chevron(true)}
      </button>
      {#if location}<span class="where">{location}</span>{/if}
      {@render badges()}
      {#if anchorState === 'changed'}
        <button type="button" class="gc-link" onclick={() => (showOriginal = !showOriginal)} aria-expanded={showOriginal}>
          {showOriginal ? 'Hide original code' : 'Show original code'}
        </button>
      {/if}
      <span class="spacer"></span>
      <button type="button" class="btn sm" class:success={!resolved} disabled={busy} onclick={toggleStatus}>
        {resolved ? 'Reopen' : 'Resolve'}
      </button>
    </header>

    {#if anchorState === 'orphaned' || (anchorState === 'changed' && showOriginal)}
      <div class="orig">
        <div class="orig-label">{anchorState === 'orphaned' ? 'Original code' : 'Code when commented'}</div>
        <pre class="code">{thread.resolution.originalText.replace(/\n$/, '')}</pre>
      </div>
    {/if}

    {#each thread.comments as c, i (c.id)}
      <div class="comment" class:reply={i > 0}>
        <div class="meta">
          <span class="author">{c.author}</span>
          <time datetime={c.createdAt} title={absoluteTime(c.createdAt)}>{relativeTime(c.createdAt, clock.now)}</time>
          {#if c.updatedAt}<span class="edited" title="Edited {absoluteTime(c.updatedAt)}">edited</span>{/if}
          <span class="spacer"></span>
          {#if actions.isOwn(c) && edits[c.id] === undefined}
            <div class="menu-wrap">
              <button
                type="button"
                class="icon-btn sm more"
                aria-label="Comment actions"
                bind:this={actionButtons[c.id]}
                aria-haspopup="menu"
                aria-expanded={menuFor === c.id}
                onclick={() => (menuFor = menuFor === c.id ? null : c.id)}>⋯</button
              >
              {#if menuFor === c.id}
                <div class="popover gc-menu" role="menu" tabindex="-1" use:popover={() => (menuFor = null)}>
                  <button type="button" class="menu-row" role="menuitem" onclick={() => startEdit(c)}>Edit</button>
                  <button
                    type="button"
                    role="menuitem"
                    class="menu-row danger"
                    onclick={() => {
                      menuFor = null;
                      confirmDelete = c.id;
                    }}>{i === 0 ? 'Delete thread' : 'Delete'}</button
                  >
                </div>
              {/if}
            </div>
          {/if}
        </div>
        {#if edits[c.id] !== undefined}
          <div class="edit">
            <Composer
              bind:value={edits[c.id]}
              pristine={c.body}
              placeholder="Edit comment"
              autofocus
              submitLabel="Save"
              {busy}
              oninput={(v) => updateEdit(c, v)}
              onsubmit={(body) => saveEdit(c, body)}
              oncancel={() => endEdit(c)}
            />
          </div>
        {:else}
          <div class="body"><CommentBody body={c.body} /></div>
        {/if}
        {#if confirmDelete === c.id}
          <div
            class="confirm"
            role="alertdialog"
            aria-label="Confirm delete"
            tabindex="-1"
            onkeydown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                dismissDelete(c);
              }
            }}
          >
            <span>
              {#if i === 0}
                Delete this thread{replies.length ? ` and its ${plural(replies.length, 'reply', 'replies')}` : ''}?
              {:else}
                Delete this reply?
              {/if}
            </span>
            <span class="spacer"></span>
            <button type="button" class="btn sm ghost" onclick={() => dismissDelete(c)}>Cancel</button>
            <!-- svelte-ignore a11y_autofocus -->
            <button type="button" class="btn sm danger-solid" autofocus disabled={busy} onclick={() => remove(c)}>Delete</button>
          </div>
        {/if}
      </div>
    {/each}

    {#if resolved && thread.resolvedBy}
      <div class="resolved-note">Resolved by {thread.resolvedBy}{thread.resolvedAt ? ` ${relativeTime(thread.resolvedAt, clock.now)}` : ''}</div>
    {/if}

    <div class="reply-box">
      <Composer
        bind:value={replyText}
        compact
        placeholder="Reply…"
        submitLabel="Reply"
        {busy}
        oninput={(v) => drafts.set(replyKey, v)}
        onsubmit={submitReply}
        oncancel={cancelReply}
      />
    </div>
  {/if}
</article>

<style>
  .gc-card {
    box-sizing: border-box;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg-elev);
    padding: 6px 10px 8px;
    transition:
      box-shadow 200ms ease,
      border-color 200ms ease;
  }
  .gc-card + :global(.gc-card) {
    margin-top: 6px;
  }
  .gc-card.collapsed {
    padding: 0;
  }
  .gc-card.flash {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .summary {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    min-width: 0;
    padding: 4px 10px;
    border: none;
    background: none;
    color: var(--text-muted);
    font: inherit;
    font-size: var(--fs-small);
    text-align: left;
    cursor: pointer;
    border-radius: var(--radius);
  }
  .summary:hover {
    background: var(--bg-hover);
  }
  .summary:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  .summary .who {
    color: var(--text);
    font-weight: 600;
    flex: none;
  }
  .summary .sep {
    flex: none;
  }
  .summary .text {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .summary .count {
    flex: none;
    color: var(--text-faint);
  }
  .chev {
    display: inline-flex;
    color: var(--text-faint);
    transition: transform 120ms ease;
    flex: none;
  }
  .chev.open {
    transform: rotate(90deg);
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 24px;
    margin: 0 -4px 2px -6px;
    flex-wrap: wrap;
  }
  .where {
    color: var(--text-faint);
    font-family: var(--font-mono);
    font-size: var(--fs-small);
  }
  .spacer {
    flex: 1;
  }
  .orig {
    margin: 4px 0 6px;
  }
  .orig-label {
    font-size: var(--fs-small);
    color: var(--text-faint);
    margin-bottom: 2px;
  }
  .code {
    margin: 0;
    padding: 6px 8px;
    max-height: 220px;
    overflow: auto;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    background: var(--bg-sunken);
    font-family: var(--font-mono);
    font-size: var(--fs-code);
    line-height: 1.45;
    color: var(--text-muted);
    white-space: pre;
  }
  .comment {
    padding: 4px 0;
  }
  .comment.reply {
    border-top: 1px solid var(--border);
    margin-top: 2px;
    padding-top: 6px;
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 22px;
    font-size: var(--fs-small);
  }
  .author {
    font-weight: 600;
    color: var(--text);
  }
  time,
  .edited {
    color: var(--text-faint);
  }
  .body {
    margin-top: 1px;
  }
  .edit {
    margin-top: 4px;
  }
  .btn.success:hover:not(:disabled) {
    border-color: transparent;
    background: var(--success-soft);
    color: var(--success-text);
  }
  .more {
    opacity: 0;
  }
  .gc-card:hover .more,
  .gc-card:focus-within .more,
  .more[aria-expanded='true'] {
    opacity: 1;
  }
  .menu-wrap {
    position: relative;
  }
  .confirm {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 4px 0;
    padding: 5px 8px;
    border-radius: var(--radius-sm);
    background: var(--danger-soft);
    font-size: var(--fs-small);
    color: var(--text);
  }
  .resolved-note {
    margin: 2px 0 4px;
    font-size: var(--fs-small);
    color: var(--success);
  }
  .reply-box {
    margin-top: 6px;
  }
</style>
