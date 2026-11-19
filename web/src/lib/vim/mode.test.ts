import { afterEach, describe, expect, it } from 'vitest';
import { settings } from '../settings.svelte';
import { blocksTyping, registerVimEditor, setVimMode } from './mode.svelte';

const initialVimKeys = settings.vimKeys;

afterEach(() => {
  settings.vimKeys = initialVimKeys;
  setVimMode('normal');
});

describe('blocksTyping', () => {
  it('blocks a main editor outside INSERT while vim is on', () => {
    const editor = {} as never;
    registerVimEditor(editor);
    settings.vimKeys = true;
    setVimMode('normal');
    expect(blocksTyping(editor)).toBe(true);
    setVimMode('visual-line');
    expect(blocksTyping(editor)).toBe(true);
    setVimMode('insert');
    expect(blocksTyping(editor)).toBe(false);
  });

  it('blocks other editors (peek previews) in every mode while vim is on', () => {
    const peek = {} as never;
    settings.vimKeys = true;
    setVimMode('insert');
    expect(blocksTyping(peek)).toBe(true);
  });

  it('never blocks with vim off', () => {
    const editor = {} as never;
    const peek = {} as never;
    registerVimEditor(editor);
    settings.vimKeys = false;
    setVimMode('normal');
    expect(blocksTyping(editor)).toBe(false);
    expect(blocksTyping(peek)).toBe(false);
  });
});
