import { execFileSync } from 'node:child_process';
import { readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LspHub } from '../core/contracts.js';
import type { LspStatus } from '../shared/types.js';
import { resolveCommand, builtinConfigs } from './configs.js';
import { createLspHub } from './hub.js';
import { copyFixture, locationLine, locationUri, positionIn, positionOf, tempHome, uri, waitForState } from './test-support.js';

const goplsFound = (await resolveCommand(builtinConfigs.find((c) => c.id === 'go')!, process.cwd())).ok;
if (!goplsFound) console.warn('gopls not found: skipping gopls integration tests (go install golang.org/x/tools/gopls@latest)');
const goroot = goplsFound ? execFileSync('go', ['env', 'GOROOT'], { encoding: 'utf8' }).trim() : '';

describe.skipIf(!goplsFound)('LspHub with gopls', () => {
  let root: string;
  let hub: LspHub;
  const statuses: LspStatus[] = [];
  const reviewId = 'review-go';
  const ctx = () => ({ reviewId, headRoot: root, allowRead: () => false });
  const main = () => path.join(root, 'main.go');
  const greetFile = () => path.join(root, 'greet', 'greet.go');
  const shapeFile = () => path.join(root, 'shapes', 'shape.go');
  const describeFile = () => path.join(root, 'shapes', 'describe.go');

  beforeAll(async () => {
    root = copyFixture('go-sample');
    hub = createLspHub({ home: tempHome() });
    hub.onStatus((s) => statuses.push(s));
    hub.warm(root, ['go']);
    await waitForState(hub, root, 'go', 'ready', 120_000);
  }, 130_000);

  afterAll(async () => {
    await hub?.shutdown();
  });

  it('reports starting then ready, with a semantic tokens legend', () => {
    expect(statuses[0]).toMatchObject({ languageId: 'go', serverName: 'gopls', root, state: 'starting' });
    const states = statuses.map((s) => s.state).filter((state, i, all) => state !== all[i - 1]);
    expect(states).toEqual(['starting', 'indexing', 'ready']);
    expect(statuses.find((s) => s.state === 'indexing')?.message).toContain('Loading packages');
    const status = hub.status(root);
    expect(status).toHaveLength(1);
    expect(status[0].state).toBe('ready');
    expect(status[0].semanticTokensLegend?.tokenTypes).toContain('function');
    expect(hub.languageFor(main())).toBe('go');
    expect(hub.languageFor(path.join(root, 'go.mod'))).toBe('go');
    expect(hub.languageFor(path.join(root, 'README.md'))).toBeNull();
  });

  it('hover returns markdown for a function', async () => {
    const res = await hub.request(ctx(), {
      method: 'textDocument/hover',
      params: { textDocument: { uri: uri(main()) }, position: positionOf(main(), 'g.Greet(', 2) },
    });
    expect(res.unavailable).toBeUndefined();
    const contents = (res.result as { contents: { kind: string; value: string } }).contents;
    expect(contents.kind).toBe('markdown');
    expect(contents.value).toContain('func (g *greet.Greeter) Greet(name string) string');
    expect(contents.value).toContain('Greet returns a greeting for name');
  });

  it('definition across packages', async () => {
    const res = await hub.request(ctx(), {
      method: 'textDocument/definition',
      params: { textDocument: { uri: uri(main()) }, position: positionOf(main(), 'greet.New', 6) },
    });
    const locs = res.result as { uri?: string; targetUri?: string }[];
    expect(locs).toHaveLength(1);
    expect(locationUri(locs[0])).toBe(uri(greetFile()));
    expect(locationLine(locs[0] as never)).toBe(positionOf(greetFile(), 'func New').line);
  });

  it('definition into the standard library is allowlisted, and requests on that file work', async () => {
    const res = await hub.request(ctx(), {
      method: 'textDocument/definition',
      params: { textDocument: { uri: uri(main()) }, position: positionOf(main(), 'fmt.Println', 4) },
    });
    const locs = res.result as { uri?: string; targetUri?: string }[];
    const printGo = path.join(goroot, 'src', 'fmt', 'print.go');
    expect(locationUri(locs[0])).toBe(uri(printGo));
    expect(hub.isAllowed(reviewId, printGo)).toBe(true);
    expect(hub.isAllowed('other-review', printGo)).toBe(false);

    // From inside fmt/print.go to another stdlib package (os.Stdout).
    const inStdlib = await hub.request(ctx(), {
      method: 'textDocument/definition',
      params: { textDocument: { uri: uri(printGo) }, position: positionOf(printGo, 'Fprintln(os.Stdout', 12) },
    });
    expect(inStdlib.unavailable).toBeUndefined();
    const target = locationUri((inStdlib.result as { uri?: string; targetUri?: string }[])[0]);
    expect(target).toBe(uri(path.join(goroot, 'src', 'os', 'file.go')));
    expect(hub.isAllowed(reviewId, path.join(goroot, 'src', 'os', 'file.go'))).toBe(true);
  });

  it('references across packages', async () => {
    const res = await hub.request(ctx(), {
      method: 'textDocument/references',
      params: { textDocument: { uri: uri(describeFile()) }, position: positionOf(describeFile(), 'func Describe', 5), context: { includeDeclaration: true } },
    });
    const uris = (res.result as { uri: string }[]).map((l) => l.uri).sort();
    expect(uris).toEqual([uri(main()), uri(describeFile())].sort());
  });

  it('implementation of an interface lists both implementations', async () => {
    const res = await hub.request(ctx(), {
      method: 'textDocument/implementation',
      params: { textDocument: { uri: uri(shapeFile()) }, position: positionOf(shapeFile(), 'type Shape', 5) },
    });
    const lines = (res.result as never[]).map((l) => locationLine(l)).sort((a, b) => a - b);
    expect(lines).toEqual([positionOf(shapeFile(), 'type Rect').line, positionOf(shapeFile(), 'type Circle').line]);
  });

  it('typeDefinition of a variable goes to its type', async () => {
    const res = await hub.request(ctx(), {
      method: 'textDocument/typeDefinition',
      params: { textDocument: { uri: uri(main()) }, position: positionOf(main(), 'g := ') },
    });
    const locs = res.result as never[];
    expect(locationUri(locs[0])).toBe(uri(greetFile()));
    expect(locationLine(locs[0])).toBe(positionOf(greetFile(), 'type Greeter').line);
  });

  it('documentSymbol is hierarchical', async () => {
    const res = await hub.request(ctx(), { method: 'textDocument/documentSymbol', params: { textDocument: { uri: uri(shapeFile()) } } });
    const symbols = res.result as { name: string; children?: { name: string }[] }[];
    const names = symbols.map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(['Shape', 'Rect', 'Circle']));
    expect(symbols.find((s) => s.name === 'Shape')!.children!.map((c) => c.name)).toEqual(['Area', 'Name']);
  });

  it('workspace/symbol finds symbols and allowlists their files', async () => {
    const res = await hub.request(ctx(), { method: 'workspace/symbol', params: { query: 'Largest' }, languageId: 'go' });
    const symbols = res.result as { name: string; location: { uri: string } }[];
    const largest = symbols.find((s) => s.name.endsWith('Largest'));
    expect(largest?.location.uri).toBe(uri(describeFile()));

    const fanOut = await hub.request(ctx(), { method: 'workspace/symbol', params: { query: 'Greeter' } });
    expect((fanOut.result as { name: string }[]).some((s) => s.name.endsWith('Greeter'))).toBe(true);
  });

  it('semanticTokens/full returns relative token data', async () => {
    const res = await hub.request(ctx(), { method: 'textDocument/semanticTokens/full', params: { textDocument: { uri: uri(main()) } } });
    const data = (res.result as { data: number[] }).data;
    expect(data.length).toBeGreaterThan(0);
    expect(data.length % 5).toBe(0);
  });

  it('gutter/didChange makes unsaved buffers visible; gutter/didClose reverts to disk', async () => {
    const greetText = readFileSync(greetFile(), 'utf8') + '\n// Extra is only in the client buffer.\nfunc Extra() int { return 1 }\n';
    const mainText = readFileSync(main(), 'utf8').replace('g.Count())', 'g.Count(), greet.Extra())');
    await hub.request(ctx(), { method: 'gutter/didChange', params: { uri: uri(greetFile()), text: greetText } });
    await hub.request(ctx(), { method: 'gutter/didChange', params: { uri: uri(main()), text: mainText } });

    const at = positionIn(mainText, 'greet.Extra', 6);
    const res = await hub.request(ctx(), { method: 'textDocument/definition', params: { textDocument: { uri: uri(main()) }, position: at } });
    const locs = res.result as never[];
    expect(locationUri(locs[0])).toBe(uri(greetFile()));
    expect(locationLine(locs[0])).toBe(greetText.split('\n').findIndex((l) => l.startsWith('func Extra')));

    await hub.request(ctx(), { method: 'gutter/didClose', params: { uri: uri(greetFile()) } });
    const after = await hub.request(ctx(), { method: 'textDocument/definition', params: { textDocument: { uri: uri(main()) }, position: at } });
    expect((after.result as unknown[] | null) ?? []).toHaveLength(0);

    await hub.request(ctx(), { method: 'gutter/didClose', params: { uri: uri(main()) } });
    const hover = await hub.request(ctx(), {
      method: 'textDocument/hover',
      params: { textDocument: { uri: uri(main()) }, position: positionOf(main(), 'g.Greet(', 2) },
    });
    expect((hover.result as { contents: { value: string } }).contents.value).toContain('Greet');
  });

  it('filesChanged picks up a new file and an edited open file on disk', async () => {
    const bonus = path.join(root, 'greet', 'bonus.go');
    writeFileSync(bonus, 'package greet\n\n// Bonus is new on disk.\nfunc Bonus() string { return "bonus" }\n');
    const mainText = readFileSync(main(), 'utf8').replace('g.Count())', 'g.Count(), greet.Bonus())');
    writeFileSync(main(), mainText);
    hub.filesChanged(root, [bonus, main()]);

    let locs: never[] = [];
    for (let attempt = 0; attempt < 20 && locs.length === 0; attempt++) {
      await new Promise((r) => setTimeout(r, 150));
      const res = await hub.request(ctx(), {
        method: 'textDocument/definition',
        params: { textDocument: { uri: uri(main()) }, position: positionOf(main(), 'greet.Bonus', 6) },
      });
      locs = (res.result as never[] | null) ?? [];
    }
    expect(locationUri(locs[0])).toBe(uri(bonus));
  });

  it('rejects methods outside the allowlist and URIs outside the root', async () => {
    await expect(hub.request(ctx(), { method: 'workspace/executeCommand', params: {} })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(
      hub.request(ctx(), { method: 'textDocument/hover', params: { textDocument: { uri: 'file:///etc/passwd.go' }, position: { line: 0, character: 0 } } }),
    ).rejects.toMatchObject({ code: 'INVALID' });
    const allowed = await hub.request(
      { ...ctx(), allowRead: (p) => p === path.join(goroot, 'src', 'strings', 'strings.go') },
      { method: 'textDocument/documentSymbol', params: { textDocument: { uri: uri(path.join(goroot, 'src', 'strings', 'strings.go')) } } },
    );
    expect((allowed.result as { name: string }[]).some((s) => s.name === 'ToUpper')).toBe(true);
  });

  it('explains why a file excluded by build tags cannot be navigated', async () => {
    const tagged = path.join(root, 'shapes', 'extra_integration.go');
    writeFileSync(tagged, '//go:build integration\n\npackage shapes\n\nfunc extra() Shape { return Rect{} }\n');
    try {
      const res = await hub.request(ctx(), {
        method: 'textDocument/definition',
        params: { textDocument: { uri: uri(tagged) }, position: positionOf(tagged, 'Rect{}') },
      });
      expect(res.unavailable?.message).toContain('no package metadata');
      expect(res.unavailable?.message).toContain('"buildFlags": ["-tags=integration"]');
    } finally {
      unlinkSync(tagged);
      hub.filesChanged(root, [tagged]);
    }
  });

  it('rejects a symlink under the root that points outside it', async () => {
    const outside = copyFixture('go-sample');
    writeFileSync(path.join(outside, 'secret.go'), 'package main\n\nfunc SecretName() {}\n');
    const link = path.join(root, 'greet', 'leak.go');
    symlinkSync(path.join(outside, 'secret.go'), link);
    try {
      await expect(hub.request(ctx(), { method: 'textDocument/documentSymbol', params: { textDocument: { uri: uri(link) } } })).rejects.toMatchObject({
        code: 'INVALID',
      });
      const allowed = await hub.request(
        { ...ctx(), allowRead: (p) => p === link },
        { method: 'textDocument/documentSymbol', params: { textDocument: { uri: uri(link) } } },
      );
      expect((allowed.result as { name: string }[]).map((s) => s.name)).toEqual(['SecretName']);
    } finally {
      unlinkSync(link);
    }
  });

  it('stops after the idle timeout and restarts transparently', async () => {
    const idleRoot = copyFixture('go-sample');
    const idleHub = createLspHub({ home: tempHome(), idleTimeoutMs: 1500 });
    try {
      const hoverMain = () =>
        idleHub.request(
          { reviewId: 'idle', headRoot: idleRoot, allowRead: () => false },
          { method: 'textDocument/hover', params: { textDocument: { uri: uri(path.join(idleRoot, 'main.go')) }, position: positionOf(path.join(idleRoot, 'main.go'), 'g.Greet(', 2) } },
        );
      expect((await hoverMain()).result).not.toBeNull();
      await waitForState(idleHub, idleRoot, 'go', 'stopped', 20_000);
      const again = await hoverMain();
      expect(again.unavailable).toBeUndefined();
      expect((again.result as { contents: { value: string } }).contents.value).toContain('Greet');
      expect(idleHub.status(idleRoot)[0].state).not.toBe('stopped');
    } finally {
      await idleHub.shutdown();
    }
  }, 60_000);
});
