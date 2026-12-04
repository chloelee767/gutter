import { describe, expect, it } from 'vitest';
import type { ReviewView } from '../../../src/shared/types';
import { shortcutGroups, type ShortcutGroup } from './shortcuthelp';

function review(diff: boolean): ReviewView {
  return {
    id: 'r1',
    title: 'Files',
    repoRoot: '/notes',
    repoName: 'notes',
    headRoot: '/notes',
    editable: true,
    target: { kind: 'files' },
    base: null,
    head: { label: 'folder', oid: null, shortOid: null },
    features: { diff, viewed: diff, git: false },
    files: [],
    threads: [],
    warnings: [],
  };
}

const rows = (groups: ShortcutGroup[]) => groups.flatMap((g) => g.items);
const row = (groups: ShortcutGroup[], label: string) => rows(groups).find((i) => i.label === label);

describe('shortcutGroups', () => {
  it('files review help has no ]c row', () => {
    const help = shortcutGroups(review(false), true);
    expect(rows(help).some((i) => i.keys.includes(']c'))).toBe(false);
    expect(row(help, 'Next file with open comments')?.keys).toEqual(['Alt+J', ']f']);
  });

  it('diff review, vim off: next file row shows Alt+J and, as all-files-view keys, J n ]f', () => {
    expect(row(shortcutGroups(review(true), false), 'Next file')).toEqual({ label: 'Next file', keys: ['Alt+J'], streamKeys: ['J', 'n', ']f'] });
  });

  it('diff review, vim on: next file row shows Alt+J and ]f; no Vim motions group when vim is off', () => {
    expect(row(shortcutGroups(review(true), true), 'Next file')).toEqual({ label: 'Next file', keys: ['Alt+J', ']f'], streamKeys: undefined });
    expect(shortcutGroups(review(true), true).map((g) => g.title)).toContain('Vim motions');
    expect(shortcutGroups(review(true), false).map((g) => g.title)).not.toContain('Vim motions');
  });

  it('diff review, vim off: m marks viewed and v toggles in the all-files view', () => {
    const help = shortcutGroups(review(true), false);
    expect(row(help, 'Mark viewed and go to the next unviewed file')?.streamKeys).toEqual(['m']);
    expect(row(help, 'Toggle viewed (and go to the next unviewed file)')?.streamKeys).toEqual(['v']);
  });

  it('diff review, vim on: ]c is listed once, on Next change', () => {
    const withKey = rows(shortcutGroups(review(true), true)).filter((i) => i.keys.includes(']c'));
    expect(withKey.map((i) => i.label)).toEqual(['Next change']);
  });

  it('has no duplicate rows', () => {
    for (const vim of [true, false]) {
      const all = rows(shortcutGroups(review(true), vim)).map((i) => `${i.label}: ${i.keys.join(' ')}`);
      expect(new Set(all).size).toBe(all.length);
    }
  });
});
