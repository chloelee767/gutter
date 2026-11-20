import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settings, updateSettings } from './settings.svelte';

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
