import { describe, expect, it } from 'vitest';
import { formatPathLabel, hasLanguageServer, isPlainRelPath, labelPath } from './paths';

const label = (abs: string, roots = {}) => formatPathLabel(labelPath(abs, roots));

describe('labelPath', () => {
  it('shows files under the head root relative to it', () => {
    expect(label('/w/repo/pkg/a.go', { headRoot: '/w/repo' })).toBe('pkg/a.go');
  });

  it('shows module cache files as module@version/path', () => {
    expect(label('/Users/me/go/pkg/mod/github.com/!burnt!sushi/toml@v1.3.2/decode.go')).toBe(
      'github.com/BurntSushi/toml@v1.3.2/decode.go',
    );
  });

  it('shows GOROOT files', () => {
    expect(label('/usr/local/go/src/fmt/print.go')).toBe('$GOROOT/src/fmt/print.go');
    expect(label('/opt/homebrew/Cellar/go/1.23.4/libexec/src/fmt/print.go')).toBe('$GOROOT/src/fmt/print.go');
  });

  it('shows toolchain GOROOTs from the module cache with their version', () => {
    expect(label('/Users/me/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.23.4.darwin-arm64/src/fmt/print.go')).toBe(
      '$GOROOT (go1.23.4)/src/fmt/print.go',
    );
  });

  it('shortens other home paths with ~', () => {
    expect(label('/Users/me/Code/other/x.ts')).toBe('~/Code/other/x.ts');
    expect(label('/etc/hosts')).toBe('/etc/hosts');
  });
});

describe('isPlainRelPath', () => {
  it('accepts a path of named segments', () => {
    expect(isPlainRelPath('a.md')).toBe(true);
    expect(isPlainRelPath('docs/my notes/a.md')).toBe(true);
    expect(isPlainRelPath('.github/ci.yml')).toBe(true);
  });

  it('rejects empty, dot and dot-dot segments and absolute paths', () => {
    for (const path of ['', '../a.md', 'docs/../../a.md', './a.md', 'docs//a.md', 'docs/', '/etc/hosts']) {
      expect(isPlainRelPath(path), path).toBe(false);
    }
  });
});

describe('hasLanguageServer', () => {
  const files = { filenames: ['go.mod'], extensions: ['.go', '.ts'] };

  it('matches by extension, case-insensitively, or by exact basename', () => {
    expect(hasLanguageServer(files, '/r/main.go')).toBe(true);
    expect(hasLanguageServer(files, '/r/src/App.TS')).toBe(true);
    expect(hasLanguageServer(files, '/r/go.mod')).toBe(true);
  });

  it('no server for other files, dotfiles or files without an extension', () => {
    expect(hasLanguageServer(files, '/r/README.md')).toBe(false);
    expect(hasLanguageServer(files, '/r/.go')).toBe(false);
    expect(hasLanguageServer(files, '/r/Makefile')).toBe(false);
  });

  it('unknown (no review yet) counts as having one', () => {
    expect(hasLanguageServer(undefined, '/r/README.md')).toBe(true);
  });
});
