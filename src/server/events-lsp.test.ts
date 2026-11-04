import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { commitAll, gitSync, initRepo, isolateGitConfig, tempDir, writeFiles } from '../core/test-repo.js';
import { builtinConfigs, resolveCommand } from '../lsp/configs.js';
import { createLspHub } from '../lsp/hub.js';
import { positionIn, uri } from '../lsp/test-support.js';
import { startServer, type RunningServer } from './index.js';
import { createCoreServices } from './services.js';

const goplsFound = (await resolveCommand(builtinConfigs.find((c) => c.id === 'go')!, process.cwd())).ok;

beforeAll(() => isolateGitConfig());

const mainGo = 'package main\n\nimport "example.com/m/greet"\n\nfunc main() { greet.New() }\n';
const greetGo = 'package greet\n\nfunc New() int { return 1 }\n';

describe.skipIf(!goplsFound)('file changes reach the language server', () => {
  let dir: string;
  let repo: string;
  let server: RunningServer;
  let reviewId: string;

  beforeEach(async () => {
    dir = tempDir('gutter-events-lsp-');
    repo = join(dir, 'repo');
    mkdirSync(repo);
    initRepo(repo, { 'go.mod': 'module example.com/m\n\ngo 1.22\n', 'main.go': mainGo, 'greet/greet.go': greetGo });
    gitSync(repo, 'checkout', '-q', '-b', 'shifted');
    writeFiles(repo, { 'greet/greet.go': greetGo.replace('func New', '// One.\n// Two.\n// Three.\nfunc New') });
    commitAll(repo, 'shift New down');
    gitSync(repo, 'checkout', '-q', '-');

    const services = createCoreServices({ home: join(dir, 'home') });
    const hub = createLspHub({ home: services.home });
    server = await startServer({ ...services, hub }, { port: 0, webDir: join(dir, 'web'), watch: { debounceMs: 50 } });
    reviewId = await services.reviews.register(repo, { kind: 'local', base: 'HEAD', mergeBase: false });
  });

  afterEach(async () => {
    await server.close();
  });

  async function definitionLineOfNew(): Promise<number | undefined> {
    const res = await fetch(`${server.url}/api/reviews/${reviewId}/lsp`, {
      method: 'POST',
      headers: { 'X-Gutter': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        method: 'textDocument/definition',
        params: { textDocument: { uri: uri(join(repo, 'main.go')) }, position: positionIn(readFileSync(join(repo, 'main.go'), 'utf8'), 'greet.New', 6) },
      }),
    });
    const body = (await res.json()) as { result: { range: { start: { line: number } } }[] | null };
    return body.result?.[0]?.range.start.line;
  }

  async function openEvents(): Promise<() => Promise<void>> {
    const controller = new AbortController();
    const stream = await fetch(`${server.url}/api/reviews/${reviewId}/events`, { signal: controller.signal });
    await new Promise((r) => setTimeout(r, 300)); // let the watcher start
    return async () => {
      controller.abort();
      await stream.body?.cancel().catch(() => {});
      while (server.events.clientCount(reviewId) > 0) await new Promise((r) => setTimeout(r, 20));
    };
  }

  async function eventuallyDefinitionLineOfNew(expected: number): Promise<number | undefined> {
    let line: number | undefined;
    for (let attempt = 0; attempt < 30 && line !== expected; attempt++) {
      await new Promise((r) => setTimeout(r, 200));
      line = await definitionLineOfNew();
    }
    return line;
  }

  it('after a git checkout changes files the server has not opened', async () => {
    const closeEvents = await openEvents();
    try {
      expect(await definitionLineOfNew()).toBe(2);
      gitSync(repo, 'checkout', '-q', 'shifted');
      expect(await eventuallyDefinitionLineOfNew(5)).toBe(5);
    } finally {
      await closeEvents();
    }
  }, 30_000);

  it('after a git checkout while no client was watching', async () => {
    const closeFirst = await openEvents();
    expect(await definitionLineOfNew()).toBe(2);
    await closeFirst();
    gitSync(repo, 'checkout', '-q', 'shifted');

    const closeSecond = await openEvents();
    try {
      expect(await eventuallyDefinitionLineOfNew(5)).toBe(5);
    } finally {
      await closeSecond();
    }
  }, 30_000);
});
