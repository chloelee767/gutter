import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readTrashRetentionDays } from './config.js';

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'gutter-config-'));
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

function writeConfig(content: string): void {
  writeFileSync(join(home, 'config.json'), content);
}

describe('readTrashRetentionDays', () => {
  it('defaults to 7 days without a config file', () => {
    expect(readTrashRetentionDays(home)).toBe(7);
  });

  it('reads trashRetentionDays from config.json', () => {
    writeConfig(JSON.stringify({ trashRetentionDays: 30 }));
    expect(readTrashRetentionDays(home)).toBe(30);
  });

  it('accepts a fraction of a day', () => {
    writeConfig(JSON.stringify({ trashRetentionDays: 0.5 }));
    expect(readTrashRetentionDays(home)).toBe(0.5);
  });

  it.each([0, -3, '14', null, true])('falls back to the default for %j', (value) => {
    writeConfig(JSON.stringify({ trashRetentionDays: value }));
    expect(readTrashRetentionDays(home)).toBe(7);
  });

  it('falls back to the default when config.json is malformed or has no such key', () => {
    writeConfig('{ nope');
    expect(readTrashRetentionDays(home)).toBe(7);
    writeConfig(JSON.stringify({ lsp: {} }));
    expect(readTrashRetentionDays(home)).toBe(7);
  });
});
