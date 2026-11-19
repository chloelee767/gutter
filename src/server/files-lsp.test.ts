import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LspHub } from '../core/contracts.js';
import { builtinConfigs, resolveCommand } from '../lsp/configs.js';
import { createLspHub } from '../lsp/hub.js';
import { copyFixture, locationUri, positionOf, tempHome, uri, waitForState } from '../lsp/test-support.js';
import { startServer, type RunningServer } from './index.js';
import { createCoreServices } from './services.js';

const goplsFound = (await resolveCommand(builtinConfigs.find((c) => c.id === 'go')!, process.cwd())).ok;

describe.skipIf(!goplsFound)('LSP through a files review (non-git folder)', () => {
  let folder: string;
  let home: string;
  let hub: LspHub;
  let server: RunningServer;
  let reviewId: string;

  beforeAll(async () => {
    folder = copyFixture('go-sample');
    home = tempHome();
    const services = createCoreServices({ home });
    hub = createLspHub({ home, log: () => {} });
    server = await startServer({ ...services, hub }, { port: 0, webDir: join(home, 'web') });
    const res = await fetch(`${server.url}/api/reviews`, {
      method: 'POST',
      headers: { 'X-Gutter': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoRoot: folder, target: { kind: 'files' } }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    reviewId = ((await res.json()) as { id: string }).id;
  });

  afterAll(async () => {
    await server.close();
    rmSync(folder, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  async function lsp(method: string, params: unknown): Promise<{ result: unknown }> {
    const res = await fetch(`${server.url}/api/reviews/${reviewId}/lsp`, {
      method: 'POST',
      headers: { 'X-Gutter': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, params }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as { result: unknown };
  }

  const mainGo = () => join(folder, 'main.go');
  const onNew = () => ({ textDocument: { uri: uri(mainGo()) }, position: positionOf(mainGo(), 'New("Hello') });

  it('finds the definition in another package', async () => {
    const first = lsp('textDocument/definition', onNew());
    await waitForState(hub, folder, 'go', 'ready');
    const { result } = await first;
    const locations = (Array.isArray(result) ? result : [result]) as { uri?: string; targetUri?: string }[];
    expect(locations.map(locationUri)).toEqual([uri(join(folder, 'greet', 'greet.go'))]);
  }, 90_000);

  it('answers hover', async () => {
    const first = lsp('textDocument/hover', onNew());
    await waitForState(hub, folder, 'go', 'ready');
    const { result } = await first;
    const contents = (result as { contents: { value: string } }).contents;
    expect(contents.value).toContain('New');
  }, 90_000);
});
