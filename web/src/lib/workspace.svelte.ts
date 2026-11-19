// Shell-only UI state (what the main area shows, cursor, dirty files, LSP status, overlays).
import type { FileDiff, LspStatus, OpenedFile } from '../../../src/shared/types';
import type { Location } from './state.svelte';

export type MainView =
  | { kind: 'empty' }
  | { kind: 'loading'; loc: Location }
  | { kind: 'diff'; loc: Location; file: FileDiff; notice: string | null }
  | { kind: 'single'; loc: Location; file: FileDiff | null; opened: OpenedFile | null; side: 'old' | 'new'; notice: string | null }
  /**
   * A markdown file shown rendered (its head model stays loaded, so switching to the source keeps edits).
   * `opened`: null for a diff review's file (rendered from its new side).
   */
  | { kind: 'rendered'; loc: Location; opened: OpenedFile | null; notice: string | null }
  | { kind: 'placeholder'; loc: Location; file: FileDiff | null; title: string; detail: string }
  | { kind: 'error'; loc: Location; message: string };

export interface ConflictState {
  uri: string;
  path: string; // repo-relative
}

export const workspace = $state({
  view: { kind: 'empty' } as MainView,
  /** Repo-relative path of the review file shown (null for non-review files). */
  currentPath: null as string | null,
  /** URI of the head model shown, if any (for save, dirty marker). */
  currentHeadUri: null as string | null,
  cursor: null as { line: number; column: number } | null,
  languageId: null as string | null,
  /** Effective diff layout (user setting, or inline when the editor is narrow). */
  inline: false,
  dirty: {} as Record<string, true>,
  diskChanged: {} as Record<string, true>,
  lsp: [] as LspStatus[],
  connected: true,
  paletteOpen: false,
  paletteInitial: '',
  helpOpen: false,
  /** Files review: folder the tree expands to (`#d=<dir>` from the CLI), relative to the root. */
  treeRevealDir: null as string | null,
  /** Files changed on disk (SSE, coalesced like the review refetch); `paths: null` = unknown which. The folder tree refetches what they touch. */
  diskChange: null as { paths: string[] | null } | null,
  /** The file tree takes focus once it is mounted (it may be opening with the sidebar). */
  treeFocusPending: false,
  conflict: null as ConflictState | null,
  saving: false,
  canBack: false,
  canForward: false,
});

/** All files at head (palette). Raw state: tens of thousands of paths must not become per-item signals. */
class AllFiles {
  paths = $state.raw<string[] | null>(null);
  fetchedAt = 0;
}

export const allFiles = new AllFiles();
