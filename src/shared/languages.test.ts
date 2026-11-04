import { describe, expect, it } from 'vitest';
import { languageIdForPath } from './languages.js';

describe('languageIdForPath', () => {
  it.each([
    ['main.go', 'go'],
    ['go.mod', 'plaintext'],
    ['go.sum', 'plaintext'],
    ['src/App.tsx', 'typescript'],
    ['a/b.mjs', 'javascript'],
    ['x.yml', 'yaml'],
    ['README.md', 'markdown'],
    ['lib.rs', 'rust'],
    ['foo.h', 'cpp'],
    ['api.proto', 'proto'],
    ['Dockerfile', 'dockerfile'],
    ['build/Dockerfile.prod', 'dockerfile'],
    ['Makefile', 'plaintext'],
    ['Cargo.toml', 'ini'],
    ['.env', 'ini'],
    ['run.sh', 'shell'],
    ['noext', 'plaintext'],
    ['weird.unknownext', 'plaintext'],
  ])('%s -> %s', (path, id) => {
    expect(languageIdForPath(path)).toBe(id);
  });
});
