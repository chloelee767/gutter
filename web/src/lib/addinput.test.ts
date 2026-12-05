import { describe, expect, it } from 'vitest';
import type { InputInspection } from '../../../src/shared/types';
import { afterAddUrl, buildChoice, canSubmit, defaultPathChoice, pendingLabel } from './addinput';

const pr: InputInspection = { kind: 'pr', owner: 'acme', repo: 'widget', number: 456 };
const gitDir: Extract<InputInspection, { kind: 'path' }> = {
  kind: 'path',
  absPath: '/code/foo/src',
  isDir: true,
  git: { repoRoot: '/code/foo' },
  filesRoot: { root: '/code/foo', path: 'src' },
};
const plainDir: Extract<InputInspection, { kind: 'path' }> = {
  kind: 'path',
  absPath: '/notes',
  isDir: true,
  git: null,
  filesRoot: { root: '/notes', path: '' },
};
const plainFile: Extract<InputInspection, { kind: 'path' }> = {
  kind: 'path',
  absPath: '/notes/a.txt',
  isDir: false,
  git: null,
  filesRoot: { root: '/notes', path: 'a.txt' },
};

describe('defaultPathChoice', () => {
  it('is local for a path in a git repo and files otherwise', () => {
    expect(defaultPathChoice(gitDir)).toBe('local');
    expect(defaultPathChoice(plainDir)).toBe('files');
  });
});

describe('buildChoice', () => {
  it('is undefined for a PR', () => {
    expect(buildChoice(pr, 'local', '')).toBeUndefined();
  });

  it('maps files and local to their modes', () => {
    expect(buildChoice(gitDir, 'files', '')).toEqual({ mode: 'files' });
    expect(buildChoice(gitDir, 'local', '')).toEqual({ mode: 'local' });
  });

  it('trims the branch spec', () => {
    expect(buildChoice(gitDir, 'branch', '  main..feature  ')).toEqual({ mode: 'branch', spec: 'main..feature' });
  });
});

describe('canSubmit', () => {
  it('needs a non-blank spec for branch only', () => {
    expect(canSubmit(gitDir, 'branch', '   ')).toBe(false);
    expect(canSubmit(gitDir, 'branch', 'main')).toBe(true);
    expect(canSubmit(gitDir, 'local', '')).toBe(true);
    expect(canSubmit(gitDir, 'files', '')).toBe(true);
  });

  it('is true for a PR', () => {
    expect(canSubmit(pr, 'local', '')).toBe(true);
  });
});

describe('pendingLabel', () => {
  it('labels a PR by owner, repo and number', () => {
    expect(pendingLabel(pr)).toBe('acme/widget#456');
  });

  it('labels a non-git path as a files review of its root', () => {
    expect(pendingLabel(plainDir)).toBe('files review of /notes');
  });

  it('labels a path in a git repo by the repo root', () => {
    expect(pendingLabel(gitDir)).toBe('/code/foo');
    expect(pendingLabel(gitDir, 'local')).toBe('/code/foo');
    expect(pendingLabel(gitDir, 'branch')).toBe('/code/foo');
  });

  it('labels a files pick in a git repo as a files review of its files root', () => {
    expect(pendingLabel(gitDir, 'files')).toBe('files review of /code/foo');
  });
});

describe('afterAddUrl', () => {
  it('is just the review route for a PR', () => {
    expect(afterAddUrl({ id: 'abc', path: null, restored: false }, pr)).toBe('/r/abc');
  });

  it('is just the review route for a local review', () => {
    expect(afterAddUrl({ id: 'abc', path: null, restored: false }, gitDir)).toBe('/r/abc');
  });

  it('expands the folder for a files review of a directory', () => {
    expect(afterAddUrl({ id: 'abc', path: 'src', restored: false }, gitDir)).toBe('/r/abc#d=src');
  });

  it('opens the file for a files review of a file', () => {
    expect(afterAddUrl({ id: 'abc', path: 'src/a.txt', restored: false }, plainFile)).toBe('/r/abc#f=src/a.txt');
  });

  it('has no hash for a files review of the root', () => {
    expect(afterAddUrl({ id: 'abc', path: '', restored: false }, plainDir)).toBe('/r/abc');
  });

  it('encodes the review id', () => {
    expect(afterAddUrl({ id: 'a b', path: null, restored: false }, pr)).toBe('/r/a%20b');
  });
});
