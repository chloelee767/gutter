// Shared helpers for LSP integration tests (not imported by production code).

import { cpSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { LspHub } from '../core/contracts.js';
import type { LspState } from '../shared/types.js';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Copy a fixture into a fresh temp dir (realpath'd, so macOS /var -> /private/var symlinks don't matter). */
export function copyFixture(name: string): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `gutter-${name}-`)));
  cpSync(path.join(repoRoot, 'fixtures', name), dir, { recursive: true });
  return dir;
}

export function tempHome(): string {
  return realpathSync(mkdtempSync(path.join(tmpdir(), 'gutter-home-')));
}

export function uri(absPath: string): string {
  return pathToFileURL(absPath).href;
}

/** LSP position of `needle` (plus `offset` chars into it) in a file. */
export function positionOf(file: string, needle: string, offset = 0): { line: number; character: number } {
  return positionIn(readFileSync(file, 'utf8'), needle, offset);
}

export function positionIn(text: string, needle: string, offset = 0): { line: number; character: number } {
  const index = text.indexOf(needle);
  if (index === -1) throw new Error(`"${needle}" not found`);
  const before = text.slice(0, index + offset);
  const line = before.split('\n').length - 1;
  return { line, character: before.length - before.lastIndexOf('\n') - 1 };
}

export function waitForState(hub: LspHub, root: string, languageId: string, state: LspState, timeoutMs = 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const matches = () => hub.status(root).some((s) => s.languageId === languageId && s.state === state);
    if (matches()) return resolve();
    const timer = setTimeout(() => {
      off();
      reject(new Error(`timed out waiting for ${languageId} ${state}; status: ${JSON.stringify(hub.status(root))}`));
    }, timeoutMs);
    const off = hub.onStatus(() => {
      if (!matches()) return;
      clearTimeout(timer);
      off();
      resolve();
    });
  });
}

/** `uri` of a Location or `targetUri` of a LocationLink. */
export function locationUri(loc: { uri?: string; targetUri?: string }): string {
  return (loc.uri ?? loc.targetUri)!;
}

export function locationLine(loc: { range?: { start: { line: number } }; targetSelectionRange?: { start: { line: number } } }): number {
  return (loc.targetSelectionRange ?? loc.range)!.start.line;
}
