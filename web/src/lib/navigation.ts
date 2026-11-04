// App navigation on top of the browser's session history: every jump pushes a history entry whose state
// carries our entry id, so browser back/forward (incl. mouse buttons and Cmd+[) and our own Back/Forward
// controls go through the same popstate path. Positions are captured when leaving an entry.
import { editors, type Captured } from './editors.svelte';
import { NavigationHistory } from './history';
import { BASE_SCHEME } from './models';
import { monaco } from './monaco';
import { app, setNavigator, type Location } from './state.svelte';
import { formatHash, parseHash } from './urlstate';
import { workspace } from './workspace.svelte';
import { findEntry, firstFile } from './files';

interface Entry {
  loc: Location;
  viewState?: unknown;
}

// Our history survives reloads (sessionStorage), so browser entries from before a reload still map to entries.
const STORAGE_KEY = `gutter.nav.${window.location.pathname}`;
let SESSION = Math.random().toString(36).slice(2);
let history = new NavigationHistory<Entry>();
let lastPopAt = 0;

function persist(): void {
  try {
    const data = history.toJSON();
    // View states are large and only useful within this page load.
    data.entries = data.entries.map((e) => ({ id: e.id, value: { loc: e.value.loc } }));
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ session: SESSION, data }));
  } catch {
    // storage unavailable: history is per page load
  }
}

function restorePersisted(): boolean {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    const stored = raw ? (JSON.parse(raw) as { session?: string; data?: unknown }) : null;
    const state = window.history.state as { gutterNav?: number; session?: string } | null;
    if (!stored?.session || state?.session !== stored.session || !state.gutterNav) return false;
    const restored = NavigationHistory.fromJSON<Entry>(stored.data);
    if (!restored || !restored.goTo(state.gutterNav)) return false;
    history = restored;
    SESSION = stored.session;
    return true;
  } catch {
    return false;
  }
}

function syncFlags(): void {
  workspace.canBack = history.canBack;
  workspace.canForward = history.canForward;
  persist();
}

function url(loc: Location): string {
  return window.location.pathname + formatHash(loc);
}

/** Save the cursor/scroll of the entry being left -- only if the editor really shows that entry's file. */
function rememberCurrent(): void {
  const current = history.current;
  if (!current) return;
  const captured: Captured | null = editors.capture(current.value.loc);
  if (captured) history.updateCurrent({ loc: captured.loc, viewState: captured.viewState });
}

/** Hash for the current position (kept in sync on cursor moves, without adding history entries). */
export function replaceHashWithCurrent(): void {
  const cur = history.current;
  const captured = cur ? editors.capture(cur.value.loc) : null;
  if (!captured || !cur) return;
  window.history.replaceState({ gutterNav: cur.id, session: SESSION }, '', url(captured.loc));
}

function sameFile(a: Location, b: Location): boolean {
  if (a.kind === 'review-file' && b.kind === 'review-file') return a.path === b.path && (a.side ?? 'new') === (b.side ?? 'new');
  return a.kind === 'file' && b.kind === 'file' && a.absPath === b.absPath;
}

export function navigate(loc: Location): void {
  const current = history.current;
  if (current && !loc.line && !(loc.kind === 'review-file' && loc.threadId) && sameFile(current.value.loc, loc)) {
    // Re-selecting the open file (tree click, palette) is not a jump: no new history entry.
    void editors.show(loc);
    return;
  }
  rememberCurrent();
  const entry = history.push({ loc });
  window.history.pushState({ gutterNav: entry.id, session: SESSION }, '', url(loc));
  syncFlags();
  void editors.show(loc);
}

/** A location we have no entry for (first load, hand-edited hash): add it and label the browser entry with it. */
function adopt(loc: Location): void {
  const entry = history.push({ loc });
  window.history.replaceState({ gutterNav: entry.id, session: SESSION }, '', url(loc));
  syncFlags();
  void editors.show(loc);
}

export function back(): void {
  if (history.canBack) window.history.back();
}

export function forward(): void {
  if (history.canForward) window.history.forward();
}

function onPopState(e: PopStateEvent): void {
  lastPopAt = performance.now();
  const state = e.state as { gutterNav?: number; session?: string } | null;
  rememberCurrent();
  const entry = state?.session === SESSION && state.gutterNav ? history.goTo(state.gutterNav) : null;
  syncFlags();
  if (entry) {
    void editors.show(entry.value.loc, { viewState: entry.value.viewState });
    return;
  }
  const loc = parseHash(window.location.hash);
  if (loc) adopt(loc);
}

/** Mouse back/forward buttons: browsers that don't navigate natively get it from us (no double jump). */
function onMouseUp(e: MouseEvent): void {
  if (e.button !== 3 && e.button !== 4) return;
  e.preventDefault();
  const at = performance.now();
  const dir = e.button === 3 ? -1 : 1;
  setTimeout(() => {
    if (lastPopAt >= at) return; // the browser handled it
    if (dir < 0) back();
    else forward();
  }, 80);
}

function locationForUri(uri: monaco.Uri, pos: monaco.IPosition | undefined): Location | null {
  const review = app.review;
  if (!review) return null;
  const line = pos?.lineNumber;
  const column = pos?.column;
  if (uri.scheme === BASE_SCHEME) {
    const path = uri.path.replace(/^\//, '');
    const entry = findEntry(path, review);
    return entry ? { kind: 'review-file', path: entry.path, side: 'old', line, column } : null;
  }
  if (uri.scheme !== 'file') return null;
  const abs = uri.fsPath;
  const root = review.headRoot.endsWith('/') ? review.headRoot : review.headRoot + '/';
  if (abs.startsWith(root)) {
    const rel = abs.slice(root.length);
    const entry = review.files.find((f) => f.path === rel && f.status !== 'deleted');
    if (entry) return { kind: 'review-file', path: rel, line, column };
  }
  return { kind: 'file', absPath: abs, line, column };
}

/** Navigate to an LSP/Monaco URI (palette workspace symbols). */
export function navigateToUri(uri: monaco.Uri, pos?: monaco.IPosition): boolean {
  const loc = locationForUri(uri, pos);
  if (loc) navigate(loc);
  return !!loc;
}

let installed = false;

/** Wire navigation for the review page; opens the location in the hash (or the first file). */
export function initNavigation(): () => void {
  setNavigator(navigate);
  window.addEventListener('popstate', onPopState);
  window.addEventListener('mouseup', onMouseUp, true);
  const opener = installed
    ? null
    : monaco.editor.registerEditorOpener({
        openCodeEditor(_source, resource, selectionOrPosition) {
          const pos =
            selectionOrPosition && 'startLineNumber' in selectionOrPosition
              ? { lineNumber: selectionOrPosition.startLineNumber, column: selectionOrPosition.startColumn }
              : selectionOrPosition;
          const loc = locationForUri(resource, pos);
          if (!loc) return false;
          navigate(loc);
          return true;
        },
      });
  installed = true;

  const initial = parseHash(window.location.hash);
  if (restorePersisted()) {
    // Reload: keep the history; the hash holds the latest position of the current entry.
    const current = history.current!;
    const loc = initial && sameFile(initial, current.value.loc) ? initial : current.value.loc;
    syncFlags();
    void editors.show(loc);
  } else if (initial && (initial.kind === 'file' || findEntry(initial.path))) {
    adopt(initial);
  } else {
    const first = firstFile();
    if (first) adopt({ kind: 'review-file', path: first.path });
  }

  return () => {
    window.removeEventListener('popstate', onPopState);
    window.removeEventListener('mouseup', onMouseUp, true);
    opener?.dispose();
    installed = false;
  };
}

// Debug/automation handle (see editors.svelte.ts).
Object.assign((window as unknown as { gutter: object }).gutter, { navigate, back, forward });
