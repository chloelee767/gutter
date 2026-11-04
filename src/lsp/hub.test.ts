import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { builtinConfigs, loadConfigs, matchLanguage } from './configs.js';
import { globToRegExp } from './glob.js';
import { createLspHub } from './hub.js';
import { copyFixture, tempHome, uri, waitForState } from './test-support.js';

function homeWithConfig(config: unknown): string {
  const home = tempHome();
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, 'config.json'), JSON.stringify(config));
  return home;
}

describe('LspHub without a working server', () => {
  it('reports a missing binary as unavailable with a helpful message', async () => {
    const root = copyFixture('go-sample');
    const hub = createLspHub({ home: homeWithConfig({ lsp: { go: { command: ['gutter-no-such-gopls'] } } }) });
    try {
      const res = await hub.request(
        { reviewId: 'r', headRoot: root, allowRead: () => false },
        { method: 'textDocument/hover', params: { textDocument: { uri: uri(path.join(root, 'main.go')) }, position: { line: 0, character: 0 } } },
      );
      expect(res.result).toBeNull();
      expect(res.unavailable?.state).toBe('unavailable');
      expect(res.unavailable?.message).toBe('gutter-no-such-gopls not found -- install it, or set "lsp.go.command" in ~/.gutter/config.json');
      expect(hub.status(root)).toMatchObject([{ languageId: 'go', serverName: 'gutter-no-such-gopls', state: 'unavailable' }]);
    } finally {
      await hub.shutdown();
    }
  });

  it('names the install command for a missing built-in server', async () => {
    const root = copyFixture('go-sample');
    const hub = createLspHub({ home: tempHome() });
    const savedPath = process.env.PATH;
    try {
      process.env.PATH = '/nonexistent';
      const config = builtinConfigs.find((c) => c.id === 'java')!;
      const javaFile = path.join(root, 'Main.java');
      writeFileSync(javaFile, 'class Main {}\n');
      const res = await hub.request(
        { reviewId: 'r', headRoot: root, allowRead: () => false },
        { method: 'textDocument/hover', params: { textDocument: { uri: uri(javaFile) }, position: { line: 0, character: 0 } } },
      );
      expect(res.unavailable?.state).toBe('unavailable');
      expect(res.unavailable?.message).toBe(`jdtls not found: ${config.installHint}, or set "lsp.java.command" in ~/.gutter/config.json`);
    } finally {
      process.env.PATH = savedPath;
      await hub.shutdown();
    }
  });

  it('rejects disallowed methods, URIs outside the root, and non-file URIs', async () => {
    const root = copyFixture('go-sample');
    const hub = createLspHub({ home: tempHome() });
    const ctx = { reviewId: 'r', headRoot: root, allowRead: () => false };
    await expect(hub.request(ctx, { method: 'workspace/executeCommand', params: {} })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(hub.request(ctx, { method: 'shutdown', params: null })).rejects.toMatchObject({ code: 'INVALID' });
    await expect(
      hub.request(ctx, { method: 'textDocument/definition', params: { textDocument: { uri: uri('/etc/hosts') }, position: { line: 0, character: 0 } } }),
    ).rejects.toMatchObject({ code: 'INVALID' });
    await expect(
      hub.request(ctx, { method: 'textDocument/definition', params: { textDocument: { uri: 'https://example.com/a.go' }, position: { line: 0, character: 0 } } }),
    ).rejects.toMatchObject({ code: 'INVALID' });
    await expect(hub.request(ctx, { method: 'textDocument/hover', params: {} })).rejects.toMatchObject({ code: 'INVALID' });
    await hub.shutdown();
  });

  it('answers requests for files without a configured server as unavailable', async () => {
    const root = copyFixture('go-sample');
    const hub = createLspHub({ home: tempHome() });
    const res = await hub.request(
      { reviewId: 'r', headRoot: root, allowRead: () => false },
      { method: 'textDocument/hover', params: { textDocument: { uri: uri(path.join(root, 'notes.txt')) }, position: { line: 0, character: 0 } } },
    );
    expect(res).toEqual({ result: null, unavailable: { state: 'unavailable', message: 'No language server configured for .txt files' } });
    await hub.shutdown();
  });
});

describe('configs', () => {
  it('merges user overrides and additions over built-ins', () => {
    const home = homeWithConfig({
      lsp: {
        go: { command: ['/opt/gopls-dev', '-remote=auto'], settings: { gopls: { hoverKind: 'SingleLine' } } },
        python: { disabled: true },
        rust: { command: [] },
        zig: { command: ['zls'], extensions: ['zig'], languageIds: { '.zig': 'zig' } },
      },
    });
    const configs = loadConfigs(home, () => {});
    const go = configs.find((c) => c.id === 'go')!;
    expect(go.commands).toEqual([['/opt/gopls-dev', '-remote=auto']]);
    expect(go.extensions).toEqual(['.go']);
    expect(go.settings).toEqual({ gopls: { hoverKind: 'SingleLine' } });
    expect(configs.find((c) => c.id === 'python')).toBeUndefined();
    expect(configs.find((c) => c.id === 'rust')).toBeUndefined();
    expect(matchLanguage(configs, '/x/main.zig')).toMatchObject({ config: { id: 'zig', name: 'zls' }, languageId: 'zig' });
  });

  it('ignores a malformed config file', () => {
    const home = tempHome();
    writeFileSync(path.join(home, 'config.json'), '{ not json');
    const lines: string[] = [];
    expect(loadConfigs(home, (l) => lines.push(l)).map((c) => c.id)).toEqual(builtinConfigs.map((c) => c.id));
    expect(lines[0]).toContain('ignoring unreadable');
  });

  it('maps paths to LSP language ids', () => {
    expect(matchLanguage(builtinConfigs, '/a/b.tsx')).toMatchObject({ config: { id: 'typescript' }, languageId: 'typescriptreact' });
    expect(matchLanguage(builtinConfigs, '/a/go.mod')).toMatchObject({ config: { id: 'go' }, languageId: 'go.mod' });
    expect(matchLanguage(builtinConfigs, '/a/B.GO')).toMatchObject({ config: { id: 'go' }, languageId: 'go' });
    expect(matchLanguage(builtinConfigs, '/a/Makefile')).toBeNull();
  });
});

describe('globToRegExp', () => {
  it.each([
    ['**/*.go', 'a/b/c.go', true],
    ['**/*.go', 'c.go', true],
    ['**/*.{go,mod}', 'x/go.mod', true],
    ['**/*.{go,mod}', 'x/go.sum', false],
    ['/root/**/*.go', '/root/pkg/a.go', true],
    ['/root/**/*.go', '/other/pkg/a.go', false],
    ['*.go', 'a/b.go', false],
    ['file?.ts', 'file1.ts', true],
    ['[!a]*.ts', 'b.ts', true],
    ['[!a]*.ts', 'a.ts', false],
    ['**', 'anything/at/all', true],
  ])('%s matches %s: %s', (glob, p, expected) => {
    expect(globToRegExp(glob).test(p)).toBe(expected);
  });
});

/** A minimal stdio LSP server: answers initialize (after `beforeInitResult` notifications), hover, shutdown. */
function fakeServer(beforeInitResult: unknown[]): string[] {
  const script = `
    let buf = Buffer.alloc(0);
    const send = (m) => { const s = JSON.stringify(m); process.stdout.write('Content-Length: ' + Buffer.byteLength(s) + '\\r\\n\\r\\n' + s); };
    process.stdin.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        const end = buf.indexOf('\\r\\n\\r\\n');
        if (end < 0) return;
        const len = Number(/Content-Length: (\\d+)/i.exec(buf.subarray(0, end).toString())[1]);
        if (buf.length < end + 4 + len) return;
        const msg = JSON.parse(buf.subarray(end + 4, end + 4 + len).toString());
        buf = buf.subarray(end + 4 + len);
        if (msg.method === 'initialize') {
          for (const n of ${JSON.stringify(beforeInitResult)}) send({ jsonrpc: '2.0', ...n });
          send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { hoverProvider: true, textDocumentSync: 1 } } });
        } else if (msg.method === 'textDocument/hover') send({ jsonrpc: '2.0', id: msg.id, result: { contents: 'fake hover' } });
        else if (msg.method === 'shutdown') send({ jsonrpc: '2.0', id: msg.id, result: null });
        else if (msg.method === 'exit') process.exit(0);
      }
    });`;
  return [process.execPath, '-e', script];
}

describe('LspHub with a minimal server', () => {
  it('becomes ready when progress begins and ends before the initialize result', async () => {
    const root = copyFixture('go-sample');
    const progress = (value: unknown) => ({ method: '$/progress', params: { token: 'early', value } });
    const command = fakeServer([progress({ kind: 'report', message: 'no begin' }), progress({ kind: 'begin', title: 'Early' }), progress({ kind: 'end' })]);
    const hub = createLspHub({ home: homeWithConfig({ lsp: { go: { command } } }) });
    try {
      hub.warm(root, ['go']);
      await waitForState(hub, root, 'go', 'ready', 5000);
    } finally {
      await hub.shutdown();
    }
  });
});

describe('LspHub with broken servers', () => {
  const hover = (hub: ReturnType<typeof createLspHub>, root: string) =>
    hub.request(
      { reviewId: 'r', headRoot: root, allowRead: () => false },
      { method: 'textDocument/hover', params: { textDocument: { uri: uri(path.join(root, 'main.go')) }, position: { line: 0, character: 0 } } },
    );

  it('gives up with status error and the stderr tail after 3 restarts', async () => {
    const root = copyFixture('go-sample');
    const hub = createLspHub({ home: homeWithConfig({ lsp: { go: { command: ['/bin/sh', '-c', 'echo boom-from-server >&2; exit 3'] } } }) });
    try {
      hub.warm(root, ['go']);
      await waitForState(hub, root, 'go', 'error', 20_000);
      const [status] = hub.status(root);
      expect(status.message).toContain('exited with code 3');
      expect(status.message).toContain('boom-from-server');
      expect((await hover(hub, root)).unavailable?.state).toBe('error');
    } finally {
      await hub.shutdown();
    }
  });

  it('treats malformed protocol output as a crash instead of hanging', async () => {
    const root = copyFixture('go-sample');
    const hub = createLspHub({ home: homeWithConfig({ lsp: { go: { command: ['/bin/sh', '-c', 'printf "not json rpc\\r\\n\\r\\n"; sleep 30'] } } }) });
    try {
      const res = await hover(hub, root);
      expect(res.result).toBeNull();
      expect(res.unavailable).toBeDefined();
      await waitForState(hub, root, 'go', 'error', 20_000);
      expect(hub.status(root)[0].message).toContain('sh wrote invalid LSP output to stdout');
    } finally {
      await hub.shutdown();
    }
  });
});
