import { describe, expect, it } from 'vitest';
import type { ReviewView } from '../../../src/shared/types';
import { FILES_REVIEW_LABELS, SHORTCUT_GROUPS, shortcutGroups } from './shortcuthelp';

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

const labels = (groups: typeof SHORTCUT_GROUPS) => groups.flatMap((g) => g.items.map((i) => `${i.keys.join(' ')}: ${i.label}`));

describe('shortcutGroups', () => {
  it('is the plain listing for a diff review', () => {
    expect(shortcutGroups(review(true))).toBe(SHORTCUT_GROUPS);
  });

  it('overrides only labels that exist in the listing', () => {
    const existing = new Set(SHORTCUT_GROUPS.flatMap((g) => g.items.map((i) => i.label)));
    for (const label of Object.keys(FILES_REVIEW_LABELS)) expect(existing).toContain(label);
  });

  it('relabels file steps and diff-only keys in a files review', () => {
    const files = labels(shortcutGroups(review(false)));
    expect(files).toContain('Alt+J Alt+K: Next / previous file with open comments');
    expect(files).toContain(']f [f: Next / previous file with open comments');
    expect(files).toContain('Alt+V: Toggle viewed (diff reviews only)');
    expect(files).toContain('zR zM: Show / hide unchanged regions (diff reviews only)');
    expect(files).toContain('M: Middle of screen (in VISUAL)');
    expect(files).toContain('M: Mark unviewed (diff reviews only)');
  });
});
