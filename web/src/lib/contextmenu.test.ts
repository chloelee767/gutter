import { describe, expect, it } from 'vitest';
import type { ActionContext } from './actiontable';
import { formatKeys } from './keys';
import { menuModel, stepIndex, type MenuEntry, type MenuModel } from './contextmenu';

const diffReview: ActionContext = {
  diff: true,
  pr: false,
  hideUnchanged: true,
  stream: false,
  file: true,
  markdown: false,
  viewKind: 'diff',
  editor: { side: 'new', inDiff: true, oldSideResolvable: true, lspUnavailable: null },
};

const LSP_ROWS = ['definition', 'type-definition', 'references', 'implementations'];

function entry(model: MenuModel, id: string): MenuEntry | undefined {
  return model.entries.find((e): e is MenuEntry => e !== 'separator' && e.id === id);
}

describe('menuModel', () => {
  it('diff review, new side: every row is enabled and there is no reason', () => {
    const model = menuModel(diffReview, false);
    expect(model.entries.filter((e) => e !== 'separator').every((e) => e.availability.state === 'enabled')).toBe(true);
    expect(model.reason).toBeNull();
  });

  it('labels and keys come from the action table', () => {
    const model = menuModel(diffReview, true);
    expect(entry(model, 'references')).toMatchObject({ label: 'Find references', keys: `${formatKeys('Shift+F12')}, gr` });
    expect(entry(model, 'copy-selection')).toMatchObject({ label: 'Copy', keys: '' });
  });

  it('rendered view: the LSP rows are disabled with the rendered reason', () => {
    const model = menuModel({ ...diffReview, viewKind: 'rendered', editor: null }, false);
    for (const id of LSP_ROWS) expect(entry(model, id)?.availability).toEqual({ state: 'disabled', reason: 'Not available in the rendered view' });
    expect(model.reason).toBe('Not available in the rendered view');
  });

  it('old side, not resolvable: the LSP rows are disabled with the old-side reason', () => {
    const model = menuModel({ ...diffReview, editor: { side: 'old', inDiff: true, oldSideResolvable: false, lspUnavailable: null } }, false);
    for (const id of LSP_ROWS) expect(entry(model, id)?.availability.state).toBe('disabled');
    expect(model.reason).toBe('Navigation on the old side works on unchanged lines only');
  });

  it('language server unavailable: the LSP rows are disabled with its message', () => {
    const model = menuModel({ ...diffReview, editor: { side: 'new', inDiff: true, oldSideResolvable: true, lspUnavailable: 'gopls not found' } }, false);
    for (const id of LSP_ROWS) expect(entry(model, id)?.availability.state).toBe('disabled');
    expect(model.reason).toBe('gopls not found');
  });

  it('files review: collapse unchanged lines here is absent', () => {
    expect(entry(menuModel({ ...diffReview, diff: false }, false), 'collapse-unchanged-here')).toBeUndefined();
  });

  it('a single editor in a diff review: collapse unchanged lines here is disabled, not a diff', () => {
    const model = menuModel({ ...diffReview, viewKind: 'single', editor: { side: 'new', inDiff: false, oldSideResolvable: true, lspUnavailable: null } }, false);
    expect(entry(model, 'collapse-unchanged-here')?.availability).toEqual({ state: 'disabled', reason: 'Not a diff' });
  });

  it('hide unchanged lines off: collapse unchanged lines here is disabled with the reason', () => {
    expect(entry(menuModel({ ...diffReview, hideUnchanged: false }, false), 'collapse-unchanged-here')?.availability).toEqual({
      state: 'disabled',
      reason: 'Unchanged lines are shown (Hide unchanged lines is off)',
    });
  });

  it('no leading, trailing or double separators after hidden rows are dropped', () => {
    const entries = menuModel({ ...diffReview, diff: false }, false).entries;
    expect(entries[0]).not.toBe('separator');
    expect(entries.at(-1)).not.toBe('separator');
    entries.forEach((e, i) => {
      if (e === 'separator') expect(entries[i + 1]).not.toBe('separator');
    });
  });
});

describe('stepIndex', () => {
  const on = { state: 'enabled' } as const;
  const off = { state: 'disabled', reason: 'no' } as const;
  const row = (id: MenuEntry['id'], availability: MenuEntry['availability']): MenuEntry => ({ id, label: id, keys: '', availability });
  const entries: MenuModel['entries'] = [row('definition', on), 'separator', row('references', off), row('add-comment', on), row('copy-selection', on)];

  it('skips separators and disabled rows', () => {
    expect(stepIndex(entries, 0, 1)).toBe(3);
    expect(stepIndex(entries, 3, -1)).toBe(0);
  });

  it('wraps at both ends', () => {
    expect(stepIndex(entries, 4, 1)).toBe(0);
    expect(stepIndex(entries, 0, -1)).toBe(4);
  });

  it('from nothing selected: down picks the first enabled row, up the last', () => {
    expect(stepIndex(entries, -1, 1)).toBe(0);
    expect(stepIndex(entries, -1, -1)).toBe(4);
  });

  it('no enabled row -> -1', () => {
    expect(stepIndex([row('definition', off)], -1, 1)).toBe(-1);
  });
});
