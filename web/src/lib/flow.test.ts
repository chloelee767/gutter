import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flow, showSidebar, sidebarShown } from './flow.svelte';
import { settings } from './settings.svelte';

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
});

afterEach(() => {
  flow.narrow = false;
  flow.railOverlay = false;
  settings.sidebarCollapsed = false;
  vi.unstubAllGlobals();
});

describe('showSidebar', () => {
  it('narrow window: opens the overlay and leaves the saved setting alone', () => {
    flow.narrow = true;
    settings.sidebarCollapsed = true;
    showSidebar(true);
    expect(flow.railOverlay).toBe(true);
    expect(settings.sidebarCollapsed).toBe(true);
    expect(sidebarShown()).toBe(true);
  });

  it('wide window: saves the setting and opens no overlay', () => {
    showSidebar(false);
    expect(settings.sidebarCollapsed).toBe(true);
    expect(flow.railOverlay).toBe(false);
    expect(sidebarShown()).toBe(false);
  });
});
