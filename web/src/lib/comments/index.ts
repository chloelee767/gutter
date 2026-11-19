// Comments UI entry points (owner: web-comments agent). The shell (web-shell agent) calls these.
// Signatures are a contract between the two agents; implement bodies, don't rename.

import type * as monaco from 'monaco-editor';
import type { Side } from '../../../../src/shared/types';
import { CommentsController } from './controller.svelte';
import type { ThreadStop } from './placement';

export interface CommentsAttachment {
  readonly editor: monaco.editor.ICodeEditor;
  /**
   * Re-read threads from app.review and re-render zones (call after content/model changes). `force: false` keeps
   * thread lines tracked through unsaved edits (use when only the diff mapping changed).
   */
  refresh(opts?: { force?: boolean }): void;
  /** Open the composer for lines [startLine, endLine] (1-based, inclusive) on this attachment's side. */
  startComment(startLine: number, endLine: number): void;
  /** Open the composer for the selected lines (the cursor line when nothing is selected). */
  startCommentAtSelection(): void;
  /** Scroll to and highlight a thread if it is rendered in this editor; returns false if not here. */
  revealThread(threadId: string): boolean;
  /** One stop per thread shown in this editor, in display order. */
  threadStops(): ThreadStop[];
  dispose(): void;
}

export interface AttachOptions {
  path: string; // repo-relative path of the file on this side (old path for side 'old' of renames)
  side: Side;
  /** sha256 of the content currently shown in the editor (FileSide.hash / OpenedFile.hash); null if unknown. */
  contentHash: () => string | null;
  /** True when the model has unsaved edits: new comments are disabled (line numbers would not match the saved file). */
  isDirty: () => boolean;
  /**
   * Inline diff mode only: the modified editor also hosts old-side threads. Maps an old-side line to the
   * modified-editor line after which its zone is placed. Provided by the shell from the diff's line changes.
   */
  mapOldLineToModified?: (oldLine: number) => number;
}

/**
 * Wire comment threads, the "+" gutter affordance, composer and the "Add comment" action into a code editor.
 * Thread changes in app.review are picked up automatically; call refresh() after replacing the model content.
 */
export function attachComments(editor: monaco.editor.ICodeEditor, opts: AttachOptions): CommentsAttachment {
  return new CommentsController(editor, opts);
}

// Also exported by the web-comments agent (Svelte components):
//   web/src/components/comments/CommentsPanel.svelte  -- sidebar "Comments" tab; props: none (reads app.review)
