// User preferences persisted in localStorage (best effort: storage may be unavailable).

export type MarkdownView = 'rendered' | 'source';

export interface Settings {
  diffMode: 'side-by-side' | 'inline';
  ignoreWhitespace: boolean;
  wordWrap: boolean;
  hideUnchanged: boolean;
  semanticHighlighting: boolean;
  minimap: boolean;
  fontSize: number;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  drawerWidth: number;
  vimKeys: boolean;
  /** How markdown files open, remembered separately for files reviews and diff reviews. */
  markdownViewFiles: MarkdownView;
  markdownViewDiff: MarkdownView;
}

const KEY = 'gutter.settings.v1';

const DEFAULTS: Settings = {
  diffMode: 'side-by-side',
  ignoreWhitespace: false,
  wordWrap: false,
  hideUnchanged: true,
  semanticHighlighting: true,
  minimap: false,
  fontSize: 12,
  sidebarWidth: 300,
  sidebarCollapsed: false,
  drawerWidth: 360,
  vimKeys: true,
  markdownViewFiles: 'rendered',
  markdownViewDiff: 'source',
};

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<Settings>;
    const merged = { ...DEFAULTS };
    for (const k of Object.keys(DEFAULTS) as (keyof Settings)[]) {
      if (parsed[k] !== undefined && typeof parsed[k] === typeof DEFAULTS[k]) (merged as Record<string, unknown>)[k] = parsed[k];
    }
    return merged;
  } catch {
    return { ...DEFAULTS };
  }
}

export const settings = $state<Settings>(load());

let saveTimer: ReturnType<typeof setTimeout> | null = null;

function persist(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  try {
    localStorage.setItem(KEY, JSON.stringify($state.snapshot(settings)));
  } catch {
    // storage unavailable (private mode, quota): settings live for this session only
  }
}

/** Persist after direct mutations (debounced so dragging the sidebar does not hammer storage). */
export function saveSettings(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(persist, 200);
}

export const PANEL_MIN_WIDTH = { sidebarWidth: 180, drawerWidth: 280 };
export const STAGE_MIN_WIDTH = 480;

/** A side panel takes at most half the window, and leaves the stage STAGE_MIN_WIDTH beside the other panel. */
export function panelMaxWidth(windowWidth: number, otherPanelWidth: number): number {
  return Math.min(windowWidth * 0.5, windowWidth - otherPanelWidth - STAGE_MIN_WIDTH);
}

/** Dragging a panel's edge: at least its minimum, at most `maxWidth` (panelMaxWidth). */
export function resizePanel(key: keyof typeof PANEL_MIN_WIDTH, width: number, maxWidth: number): void {
  settings[key] = Math.round(Math.max(PANEL_MIN_WIDTH[key], Math.min(maxWidth, width)));
  saveSettings();
}

/** One-off changes (toggles) persist at once: leaving the page right after one must not lose it. */
export function updateSettings(patch: Partial<Settings>): void {
  Object.assign(settings, patch);
  persist();
}

/** Small per-review UI memory (collapsed dirs etc.), also best effort. */
export function loadLocal<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function saveLocal(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore
  }
}
