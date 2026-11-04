import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LspHub } from '../core/contracts.js';
import { builtinConfigs, resolveCommand } from './configs.js';
import { createLspHub } from './hub.js';
import { copyFixture, locationLine, locationUri, positionOf, tempHome, uri, waitForState } from './test-support.js';

const tsFound = (await resolveCommand(builtinConfigs.find((c) => c.id === 'typescript')!, process.cwd())).ok;
if (!tsFound) console.warn('typescript-language-server not found: skipping (npm install -g typescript-language-server typescript)');

describe.skipIf(!tsFound)('LspHub with typescript-language-server', () => {
  let root: string;
  let hub: LspHub;
  const ctx = () => ({ reviewId: 'review-ts', headRoot: root, allowRead: () => false });
  const main = () => path.join(root, 'src', 'main.ts');
  const math = () => path.join(root, 'src', 'math.ts');

  beforeAll(async () => {
    root = copyFixture('ts-sample');
    hub = createLspHub({ home: tempHome() });
    hub.warm(root, ['typescript']);
    await waitForState(hub, root, 'typescript', 'ready', 60_000);
  }, 70_000);

  afterAll(async () => {
    await hub?.shutdown();
  });

  it('definition goes to the other module', async () => {
    const res = await hub.request(ctx(), {
      method: 'textDocument/definition',
      params: { textDocument: { uri: uri(main()) }, position: positionOf(main(), '{ add', 2) },
    });
    expect(res.unavailable).toBeUndefined();
    const locs = res.result as never[];
    expect(locationUri(locs[0])).toBe(uri(math()));
    expect(locationLine(locs[0])).toBe(positionOf(math(), 'export function add').line);
    expect(hub.isAllowed('review-ts', math())).toBe(true);
  });

  it('hover shows the signature and docs', async () => {
    const res = await hub.request(ctx(), {
      method: 'textDocument/hover',
      params: { textDocument: { uri: uri(main()) }, position: positionOf(main(), 'add(origin') },
    });
    const value = JSON.stringify((res.result as { contents: unknown }).contents);
    expect(value).toContain('add(a: number, b: number): number');
    expect(value).toContain('Adds two numbers.');
  });
});
