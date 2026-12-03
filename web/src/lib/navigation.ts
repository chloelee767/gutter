// App navigation on top of the browser's session history: every jump pushes a history entry whose state
// carries our entry id, so browser back/forward (incl. mouse buttons and Cmd+[) and our own Back/Forward
// controls go through the same popstate path. Positions are captured when leaving an entry.
import { editors, type Captured } from './editors.svelte';
import { coalescesWithPreviousJump, NavigationHistory, throttleDelay, type JumpMark } from './history';
import { BASE_SCHEME } from './models';
import { monaco } from './monaco';
import { isPlainRelPath } from './paths';
import { updateSettings } from './settings.svelte';
import { app, setNavigator, type Location } from './state.svelte';
import { formatHash, parseHash } from './urlstate';
import { workspace } from './workspace.svelte';
import { api } from './api';
import { hasDiff, readmeOf } from './features';
import { findEntry, firstFile } from './files';
import { flow, inStream, revealInStream, streamAvailable } from './flow.svelte';

interface Entry {
  loc: Location;
  viewState?: unknown;
}

// Our history survives reloads (sessionStorage), so browser entries from before a reload still map to entries.
const STORAGE_KEY = `gutter.nav.${window.location.pathname}`;
let SESSION = Math.random().toString(36).slice(2);
let history = new NavigationHistory<Entry>();
let lastPopAt = 0;
let lastJump: (JumpMark & { loc: Location }) | null = null;

// Safari throws SecurityError after about 100 History API calls in 10 s; Chrome silently ignores bursts.
const REPLACE_INTERVAL_MS = 150;
let lastBrowserWriteAt = -Infinity;
let pendingReplace: { entryId: number; loc: Location } | null = null;
let replaceTimer: ReturnType<typeof setTimeout> | undefined;
/** A refused push left the shown file without an entry: the current entry is still the file before it. */
let shownWithoutEntry = false;
/** Entries that were current while the stream was on screen: going back to one shows the stream again, as it was left. */
const streamEntries = new Set<number>();

/**
 * A jump out of the stream (definition, reference, a file outside the diff) continues in the single-file view.
 * true = a stream editor had the keyboard.
 */
function leaveStream(): boolean {
  if (!inStream()) return false;
  if (history.current) streamEntries.add(history.current.id);
  flow.mode = 'focus';
  return !!document.activeElement?.closest('[data-flow-stream]');
}

/** The stream's editor is hidden with the stream: the keyboard follows to the single-file view once it is on screen. */
function keepKeyboard(shown: Promise<void>): Promise<void> {
  void shown.then(() =>
    requestAnimationFrame(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el.closest('[data-flow-stream]')) editors.focus();
    }),
  );
  return shown;
}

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
  workspace.canBack = history.canBack || shownWithoutEntry;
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
  scheduleReplace(cur.id, captured.loc);
}

/**
 * Jump list: save where a same-file jump starts into the current entry (Ctrl-o comes back here). The URL is left
 * to commitJump and the debounced replaceHashWithCurrent: one History API call per jump at most.
 */
export function beginJump(): void {
  rememberCurrent();
}

/** Every History API call goes through here: a refused write (throttled) must never break navigation. */
function writeBrowserEntry(kind: 'push' | 'replace', entryId: number, loc: Location): boolean {
  const state = { gutterNav: entryId, session: SESSION };
  lastBrowserWriteAt = performance.now();
  try {
    if (kind === 'push') window.history.pushState(state, '', url(loc));
    else window.history.replaceState(state, '', url(loc));
    return true;
  } catch (err) {
    console.warn('history update skipped:', err);
    return false;
  }
}

/** URL-only updates (a coalesced jump, the cursor hash): the latest one wins, at most one write per interval. */
function scheduleReplace(entryId: number, loc: Location): void {
  pendingReplace = { entryId, loc };
  if (replaceTimer !== undefined) return;
  replaceTimer = setTimeout(() => {
    replaceTimer = undefined;
    const pending = pendingReplace;
    pendingReplace = null;
    // A navigation since then pushed another entry: the old browser entry is no longer the current one.
    if (pending && history.current?.id === pending.entryId) writeBrowserEntry('replace', pending.entryId, pending.loc);
  }, throttleDelay(lastBrowserWriteAt, performance.now(), REPLACE_INTERVAL_MS));
}

/** A new entry in our history and the browser's; when the browser refuses it, ours stays as it was (no orphan entry). */
function pushEntry(value: Entry, browser: 'push' | 'replace'): { id: number } | null {
  const before = history.toJSON();
  const entry = history.push(value);
  if (writeBrowserEntry(browser, entry.id, value.loc)) {
    shownWithoutEntry = false;
    return entry;
  }
  history = NavigationHistory.fromJSON<Entry>(before) ?? history;
  return null;
}

/** Jump list: a new entry for where the jump landed, unless it stayed on the line beginJump saved. */
export function commitJump(): void {
  const current = history.current;
  const captured = current ? editors.capture(current.value.loc) : null;
  if (!current || !captured || (captured.loc.line === current.value.loc.line && sameFile(captured.loc, current.value.loc))) return;
  const now = { at: performance.now(), entryId: current.id };
  const value = { loc: captured.loc, viewState: captured.viewState };
  if (coalescesWithPreviousJump(lastJump, now, !!lastJump && sameFile(lastJump.loc, captured.loc))) {
    history.updateCurrent(value);
    scheduleReplace(current.id, captured.loc);
    lastJump = { ...now, loc: captured.loc };
  } else {
    const entry = pushEntry(value, 'push');
    lastJump = entry ? { at: now.at, entryId: entry.id, loc: captured.loc } : null;
  }
  syncFlags();
}

export async function jump(move: () => void | Promise<void>): Promise<void> {
  beginJump();
  await move();
  commitJump();
}

function sameFile(a: Location, b: Location): boolean {
  if (a.kind === 'review-file' && b.kind === 'review-file') return a.path === b.path && (a.side ?? 'new') === (b.side ?? 'new');
  return a.kind === 'file' && b.kind === 'file' && a.absPath === b.absPath;
}

/** Resolves when the editor shows `loc` (or a newer navigation superseded it). */
export function navigate(loc: Location): Promise<void> {
  const hadKeyboard = leaveStream();
  const show = () => (hadKeyboard ? keepKeyboard(editors.show(loc)) : editors.show(loc));
  const current = history.current;
  if (current && !loc.line && !(loc.kind === 'review-file' && loc.threadId) && sameFile(current.value.loc, loc)) {
    // Re-selecting the open file (tree click, palette) is not a jump: no new history entry.
    return show();
  }
  rememberCurrent();
  shownWithoutEntry = !pushEntry({ loc }, 'push');
  syncFlags();
  return show();
}

/** A location we have no entry for (first load, hand-edited hash): add it and label the browser entry with it. */
function adopt(loc: Location): void {
  pushEntry({ loc }, 'replace');
  syncFlags();
  void editors.show(loc);
}

export function back(): void {
  const current = history.current;
  if (shownWithoutEntry && current) {
    // Back from a file whose push was refused goes to the current entry, the file before it, not past it.
    shownWithoutEntry = false;
    syncFlags();
    void editors.show(current.value.loc, { viewState: current.value.viewState });
    return;
  }
  if (history.canBack) window.history.back();
}

export function forward(): void {
  if (history.canForward) window.history.forward();
}

function onPopState(e: PopStateEvent): void {
  lastPopAt = performance.now();
  shownWithoutEntry = false;
  const state = e.state as { gutterNav?: number; session?: string } | null;
  rememberCurrent();
  const entry = state?.session === SESSION && state.gutterNav ? history.goTo(state.gutterNav) : null;
  syncFlags();
  if (entry && streamAvailable()) {
    if (streamEntries.has(entry.id)) {
      flow.mode = 'stream';
      return;
    }
    flow.mode = 'focus';
  }
  if (entry) {
    void editors.show(entry.value.loc, { viewState: entry.value.viewState });
    return;
  }
  const loc = parseHash(window.location.hash);
  if (loc?.kind === 'dir') revealDir(loc.path);
  else if (loc) adopt(loc);
}

/** `#d=<dir>`: a files review's folder tree (shown for it) expands to the folder. */
export function revealDir(path: string): void {
  if (hasDiff(app.review) || !isPlainRelPath(path)) return;
  updateSettings({ sidebarCollapsed: false });
  workspace.treeRevealDir = path;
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
    if (!hasDiff(review)) return { kind: 'review-file', path: rel, line, column };
    const entry = review.files.find((f) => f.path === rel && f.status !== 'deleted');
    if (entry) return { kind: 'review-file', path: rel, line, column };
  }
  return { kind: 'file', absPath: abs, line, column };
}

/** Navigate to an LSP/Monaco URI (palette workspace symbols). */
export function navigateToUri(uri: monaco.Uri, pos?: monaco.IPosition): boolean {
  const loc = locationForUri(uri, pos);
  if (loc) void navigate(loc);
  return !!loc;
}

/** Files review without a location: the root README if there is one, else Main keeps showing the overview. */
async function openRootReadme(): Promise<void> {
  const review = app.review;
  if (!review) return;
  let readme: string | null = null;
  try {
    readme = readmeOf((await api.tree(review.id, '')).entries);
  } catch {
    return;
  }
  // The user may have opened something meanwhile.
  if (readme && !history.current && app.review?.id === review.id) adopt({ kind: 'review-file', path: readme });
}

let installed = false;

/** Wire navigation for the review page; opens the location in the hash (or the first file). */
export function initNavigation(): () => void {
  // Picking a file, line or thread (tree, comments list, palette) stays in the stream while it is on screen.
  setNavigator((loc) => {
    if (!revealInStream(loc)) void navigate(loc);
  });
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
          void navigate(loc);
          return true;
        },
      });
  installed = true;

  const hashed = parseHash(window.location.hash);
  if (hashed?.kind === 'dir') revealDir(hashed.path);
  const initial = hashed?.kind === 'dir' ? null : hashed;
  if (restorePersisted()) {
    // Reload: keep the history; the hash holds the latest position of the current entry.
    const current = history.current!;
    const loc = initial && sameFile(initial, current.value.loc) ? initial : current.value.loc;
    syncFlags();
    void editors.show(loc);
  } else if (initial && (initial.kind === 'file' || !hasDiff(app.review) || findEntry(initial.path))) {
    adopt(initial);
  } else if (!hasDiff(app.review)) {
    void openRootReadme();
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
