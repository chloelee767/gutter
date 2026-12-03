import { describe, expect, it } from 'vitest';
import { ACTIONS, action, actionForKey, actionForStreamKey, availability, formatActionTitle, STREAM_PREFIXES, type ActionContext } from './actiontable';
import { chordCode, formatKeys, IS_MAC } from './keys';
import { KEYMAP, VIM_ACTION } from './vim/keymap';

const diffReview: ActionContext = {
  diff: true,
  pr: false,
  hideUnchanged: true,
  stream: false,
  file: true,
  markdown: true,
  viewKind: 'diff',
  editor: { side: 'new', inDiff: true, oldSideResolvable: true, lspUnavailable: null },
};

describe('ACTIONS', () => {
  it('every action id is unique and every label is unique', () => {
    expect(new Set(ACTIONS.map((a) => a.id)).size).toBe(ACTIONS.length);
    expect(new Set(ACTIONS.map((a) => a.label)).size).toBe(ACTIONS.length);
  });

  it('no two actions share a plain key, a vim key or an all-files-view key', () => {
    for (const field of ['keys', 'vimKeys', 'streamKeys'] as const) {
      const all = ACTIONS.flatMap((a) => (a[field] ?? []).map(formatKeys));
      expect(new Set(all).size, field).toBe(all.length);
    }
  });
});

// The handlers look keys up in the table (shortcuts.ts: actionForKey, flowkeys.ts: actionForStreamKey); vim keys go
// through KEYMAP and VIM_ACTION.
describe('every key in the table is bound', () => {
  it('global keys: each is a key chord that finds its action (Mod+Click is the editor\'s)', () => {
    for (const def of ACTIONS) {
      for (const keys of def.keys ?? []) {
        if (keys === 'Mod+Click') continue;
        expect(chordCode(keys), `${def.id} ${keys}`).not.toBeNull();
      }
    }
    const altJ = { key: '∆', code: 'KeyJ', ctrlKey: false, metaKey: false, altKey: true, shiftKey: false };
    expect(actionForKey(altJ, true)).toBe('next-file');
  });

  it('all-files-view keys: one key, or a prefix and a key', () => {
    for (const def of ACTIONS) {
      for (const key of def.streamKeys ?? []) {
        const single = key.length === 1 || key === 'Enter';
        expect(single || (key.length === 2 && STREAM_PREFIXES.includes(key[0]!)), `${def.id} ${key}`).toBe(true);
        expect(actionForStreamKey(key)).toBe(def.id);
      }
    }
  });

  it('vim keys: each has a KEYMAP binding whose command runs that action (ex commands and VISUAL forms aside)', () => {
    const notKeymap = [':N', ':w', 'v gc'];
    for (const def of ACTIONS) {
      for (const keys of def.vimKeys ?? []) {
        if (notKeymap.includes(keys)) continue;
        const binding = KEYMAP.find((b) => b.keys === keys && b.contexts.includes('normal'));
        expect(binding && VIM_ACTION[binding.command], `${def.id} ${keys}`).toBe(def.id);
      }
    }
  });

  it('vim keys: every KEYMAP binding that runs an action is listed in its vim keys', () => {
    const listedAs: Record<string, string> = { ':': ':N', gc: 'v gc' };
    for (const binding of KEYMAP) {
      const id = VIM_ACTION[binding.command];
      if (!id || (binding.macOnly && !IS_MAC)) continue;
      expect(action(id).vimKeys, binding.keys).toContain(listedAs[binding.keys] ?? binding.keys);
    }
  });
});

describe('availability', () => {
  it('diffOnly action in a files review -> hidden', () => {
    expect(availability(action('next-change'), { ...diffReview, diff: false })).toEqual({ state: 'hidden' });
  });

  it("needs 'lsp' in the rendered view -> disabled, 'Not available in the rendered view'", () => {
    expect(availability(action('references'), { ...diffReview, viewKind: 'rendered', editor: null })).toEqual({
      state: 'disabled',
      reason: 'Not available in the rendered view',
    });
  });

  it("needs 'editor' without an editor -> disabled, 'No code editor'", () => {
    expect(availability(action('add-comment'), { ...diffReview, viewKind: 'placeholder', editor: null })).toEqual({
      state: 'disabled',
      reason: 'No code editor',
    });
  });

  it("needs 'lsp' on the old side with oldSideResolvable false -> disabled, old-side reason", () => {
    const ctx: ActionContext = { ...diffReview, editor: { side: 'old', inDiff: true, oldSideResolvable: false, lspUnavailable: null } };
    expect(availability(action('definition'), ctx)).toEqual({
      state: 'disabled',
      reason: 'Navigation on the old side works on unchanged lines only',
    });
  });

  it("needs 'lsp' on the old side of a file with no language server -> the language server reason", () => {
    const ctx: ActionContext = { ...diffReview, editor: { ...diffReview.editor!, side: 'old', oldSideResolvable: false, lspUnavailable: 'No language server for this file' } };
    expect(availability(action('references'), ctx)).toEqual({ state: 'disabled', reason: 'No language server for this file' });
  });

  it("needs 'lsp' with lspUnavailable 'gopls not found' -> disabled with that message", () => {
    const ctx: ActionContext = { ...diffReview, editor: { side: 'new', inDiff: true, oldSideResolvable: true, lspUnavailable: 'gopls not found' } };
    expect(availability(action('hover'), ctx)).toEqual({ state: 'disabled', reason: 'gopls not found' });
  });

  it("needs 'lsp' with lspUnavailable null (no status yet / starting / stopped) -> enabled", () => {
    expect(availability(action('implementations'), diffReview)).toEqual({ state: 'enabled' });
  });

  it("needs 'file' or 'editor' with no file shown -> disabled, 'No file open'", () => {
    const empty: ActionContext = { ...diffReview, file: false, viewKind: 'empty', editor: null };
    expect(availability(action('go-to-line'), empty)).toEqual({ state: 'disabled', reason: 'No file open' });
    expect(availability(action('definition'), empty)).toEqual({ state: 'disabled', reason: 'No file open' });
  });

  it("needs 'editor' on the old side of a changed line -> enabled", () => {
    const ctx: ActionContext = { ...diffReview, editor: { side: 'old', inDiff: true, oldSideResolvable: false, lspUnavailable: null } };
    expect(availability(action('add-comment'), ctx)).toEqual({ state: 'enabled' });
  });

  it('add-comment in the rendered view -> enabled (it comments on the selected text)', () => {
    expect(availability(action('add-comment'), { ...diffReview, viewKind: 'rendered', editor: null })).toEqual({ state: 'enabled' });
  });

  it("markdown-view on a file that cannot render -> disabled, 'Not a markdown file'", () => {
    expect(availability(action('markdown-view'), { ...diffReview, markdown: false })).toEqual({ state: 'disabled', reason: 'Not a markdown file' });
  });

  it("markdown-view in the stream -> disabled, 'Switch to one file to toggle rendered markdown'", () => {
    expect(availability(action('markdown-view'), { ...diffReview, stream: true })).toEqual({
      state: 'disabled',
      reason: 'Switch to one file to toggle rendered markdown',
    });
  });
});

describe('formatActionTitle', () => {
  it('shows the global key, then the vim key with vim keys on', () => {
    expect(formatActionTitle(action('next-file'), { vimKeys: true, stream: false, diff: true })).toBe(`Next file (${formatKeys('Alt+J')}, ]f)`);
  });

  it('shows the all-files-view key with vim keys off, in that view only', () => {
    expect(formatActionTitle(action('next-file'), { vimKeys: false, stream: true, diff: true })).toBe(`Next file (${formatKeys('Alt+J')}, J)`);
    expect(formatActionTitle(action('next-file'), { vimKeys: false, stream: false, diff: true })).toBe(`Next file (${formatKeys('Alt+J')})`);
  });

  it('uses the files review label', () => {
    expect(formatActionTitle(action('prev-file'), { vimKeys: false, stream: false, diff: false })).toBe(`Previous file with open comments (${formatKeys('Alt+K')})`);
  });
});
