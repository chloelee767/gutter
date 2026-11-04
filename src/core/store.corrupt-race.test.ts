import * as fs from 'node:fs';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createStore } from './store.js';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

let home: string;

afterEach(() => rmSync(home, { recursive: true, force: true }));

it('tolerates another process moving the same corrupted record aside first', async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  home = mkdtempSync(join(tmpdir(), 'gutter-store-'));
  const store = createStore({ home });
  mkdirSync(join(home, 'reviews'), { recursive: true });
  writeFileSync(store.reviewFile('r1'), '{ not json');

  vi.mocked(fs.renameSync).mockImplementationOnce((from, to) => {
    actual.renameSync(from, `${String(to)}-by-other-process`);
    actual.renameSync(from, to);
  });

  expect(await store.read('r1')).toBeNull();
  expect(readdirSync(join(home, 'reviews'))).toEqual([expect.stringMatching(/\.corrupt-\d+-by-other-process$/)]);
});
