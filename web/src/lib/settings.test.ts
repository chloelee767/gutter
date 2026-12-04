import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { panelMaxWidth, resizePanel, settings, updateSettings } from './settings.svelte';

const initial = { ...settings };
let stored: Map<string, string>;

beforeEach(() => {
  stored = new Map();
  vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) });
});

afterEach(() => {
  Object.assign(settings, initial);
  vi.unstubAllGlobals();
});

describe('updateSettings', () => {
  it('persists at once, so leaving the page right after a toggle keeps it', () => {
    updateSettings({ markdownViewDiff: 'rendered' });
    expect(JSON.parse(stored.get('gutter.settings.v1')!)).toMatchObject({ markdownViewDiff: 'rendered' });
  });
});

describe('resizePanel', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('drawerWidth is clamped and persisted like sidebarWidth', () => {
    resizePanel('drawerWidth', 100, 500);
    expect(settings.drawerWidth).toBe(280);
    resizePanel('drawerWidth', 900, 500);
    expect(settings.drawerWidth).toBe(500);
    resizePanel('sidebarWidth', 100, 500);
    expect(settings.sidebarWidth).toBe(180);

    vi.runAllTimers();
    expect(JSON.parse(stored.get('gutter.settings.v1')!)).toMatchObject({ drawerWidth: 500, sidebarWidth: 180 });
  });
});

describe('panelMaxWidth', () => {
  it('is half the window when the other panel leaves room', () => {
    expect(panelMaxWidth(2000, 300)).toBe(1000);
  });

  it('keeps 480px for the stage beside the other panel', () => {
    expect(panelMaxWidth(1100, 300)).toBe(320);
  });
});
