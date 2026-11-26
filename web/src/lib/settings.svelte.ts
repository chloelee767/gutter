// User preferences persisted in localStorage (best effort: storage may be unavailable).

export type SidebarTab = 'files' | 'comments' | 'overview';
export type MarkdownView = 'rendered' | 'source';

export type UiLayout = 'flow' | 'classic';

export interface Settings {
  /** `flow`: all files in one scroll plus a single-file view; `classic`: the sidebar + one editor shell. */
  ui: UiLayout;
  diffMode: 'side-by-side' | 'inline';
  ignoreWhitespace: boolean;
  wordWrap: boolean;
  hideUnchanged: boolean;
  semanticHighlighting: boolean;
  minimap: boolean;
  fontSize: number;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  sidebarTab: SidebarTab;
  vimKeys: boolean;
  /** How markdown files open, remembered separately for files reviews and diff reviews. */
  markdownViewFiles: MarkdownView;
  markdownViewDiff: MarkdownView;
}

const KEY = 'gutter.settings.v1';

const DEFAULTS: Settings = {
  ui: 'flow',
  diffMode: 'side-by-side',
  ignoreWhitespace: false,
  wordWrap: false,
  hideUnchanged: true,
  semanticHighlighting: true,
  minimap: false,
  fontSize: 12,
  sidebarWidth: 300,
  sidebarCollapsed: false,
  sidebarTab: 'files',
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
