import { describe, expect, it } from 'vitest';
import { formatCounts, formatRevs, lspLanguageLabel, purgeIn, revsLabel } from './format';

describe('formatRevs', () => {
  it('local changes: base then working tree, like the review header', () => {
    expect(formatRevs({ target: { kind: 'local', base: 'HEAD', mergeBase: false } })).toEqual({ base: 'HEAD', head: 'working tree' });
    expect(formatRevs({ target: { kind: 'local', base: 'main', mergeBase: true } })).toEqual({ base: 'main (merge base)', head: 'working tree' });
  });

  it('range: base then head; a three-dot range says it starts at the merge base', () => {
    expect(formatRevs({ target: { kind: 'range', base: 'main', head: 'topic', mergeBase: false } })).toEqual({ base: 'main', head: 'topic' });
    expect(formatRevs({ target: { kind: 'range', base: 'main', head: 'topic', mergeBase: true } })).toEqual({ base: 'main (merge base)', head: 'topic' });
  });

  it('a loaded three-dot review marks the server label too', () => {
    const target = { kind: 'range', base: 'main', head: 'topic', mergeBase: true } as const;
    expect(formatRevs({ target, base: { label: 'main' }, head: { label: 'topic' } })).toEqual({ base: 'main (merge base)', head: 'topic' });
  });

  it('revsLabel: one line, with or without a base', () => {
    expect(revsLabel({ target: { kind: 'local', base: 'HEAD', mergeBase: false } })).toBe('HEAD → working tree');
    expect(revsLabel({ target: { kind: 'files' } })).toBe('files');
  });

  it('a loaded review uses the labels the server resolved', () => {
    const target = { kind: 'local', base: 'HEAD', mergeBase: false } as const;
    expect(formatRevs({ target, base: { label: 'HEAD (no commits yet)' }, head: { label: 'working tree' } })).toEqual({
      base: 'HEAD (no commits yet)',
      head: 'working tree',
    });
  });

  it('PR summary and files review: one label', () => {
    expect(formatRevs({ target: { kind: 'pr', owner: 'o', repo: 'r', number: 12 } })).toEqual({ base: null, head: 'o/r#12' });
    expect(formatRevs({ target: { kind: 'files' } })).toEqual({ base: null, head: 'files' });
  });
});

describe('formatCounts', () => {
  it('hides a zero count', () => {
    expect(formatCounts(3, 0)).toEqual({ add: '+3', del: null });
    expect(formatCounts(0, 2)).toEqual({ add: null, del: '−2' });
  });

  it('hides both when nothing changed', () => {
    expect(formatCounts(0, 0)).toEqual({ add: null, del: null });
  });
});

describe('lspLanguageLabel', () => {
  it('shortens long language ids and keeps the rest', () => {
    expect(lspLanguageLabel('typescript')).toBe('ts');
    expect(lspLanguageLabel('go')).toBe('go');
    expect(lspLanguageLabel('zig')).toBe('zig');
  });
});

describe('purgeIn', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');

  it('rounds the days left up', () => {
    expect(purgeIn('2026-12-12T12:00:00Z', now)).toBe('purged in 7 days');
    expect(purgeIn('2026-12-08T00:00:00Z', now)).toBe('purged in 3 days');
  });

  it('says 1 day when a day is left', () => {
    expect(purgeIn('2026-12-06T12:00:00Z', now)).toBe('purged in 1 day');
  });

  it('says today when less than a day is left or the time has passed', () => {
    expect(purgeIn('2026-12-06T11:59:00Z', now)).toBe('purged today');
    expect(purgeIn('2026-12-01T12:00:00Z', now)).toBe('purged today');
  });
});
