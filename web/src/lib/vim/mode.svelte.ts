// Leaf module: global vim mode state. Imports settings and Monaco types only so models.ts can use it.
import type * as monaco from 'monaco-editor/editor';
import { settings } from '../settings.svelte';
import type { VimMode } from './types';

export type { VimMode } from './types';

type ICodeEditor = monaco.editor.ICodeEditor;

export const vim = $state<{ mode: VimMode; pending: string }>({ mode: 'normal', pending: '' });

const modeListeners = new Set<() => void>();
const editorListeners = new Set<(editor: ICodeEditor) => void>();
const registry = new WeakSet<ICodeEditor>();

export function setVimMode(mode: VimMode): void {
  if (vim.mode === mode) return;
  vim.mode = mode;
  for (const listener of modeListeners) listener();
}

export function onVimModeChange(listener: () => void): () => void {
  modeListeners.add(listener);
  return () => modeListeners.delete(listener);
}

export function registerVimEditor(editor: ICodeEditor): void {
  if (registry.has(editor)) return;
  registry.add(editor);
  for (const listener of editorListeners) listener(editor);
}

export function onVimEditorRegistered(listener: (editor: ICodeEditor) => void): () => void {
  editorListeners.add(listener);
  return () => editorListeners.delete(listener);
}

export function isVimEditor(editor: ICodeEditor): boolean {
  return registry.has(editor);
}

/** Main editors outside INSERT; with vim on, also every other editor (peek previews), where vim keys do not run. */
export function blocksTyping(editor: ICodeEditor): boolean {
  return settings.vimKeys && (!isVimEditor(editor) || vim.mode !== 'insert');
}

let userInputs = 0;

/** Clicks, cursor moves and editor commands: a landing still waiting for a file (`]f`, `]c`) must not override them. */
export function noteUserInput(): void {
  userInputs++;
}

export function userInputCount(): number {
  return userInputs;
}
