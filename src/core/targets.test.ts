import { describe, expect, it } from 'vitest';
import { sha1Hex } from './hash.js';
import { defaultTitle, describeTarget, parseTargetArgs, reviewIdFor, targetKey, validateTarget } from './targets.js';

describe('parseTargetArgs', () => {
  it('defaults to local changes vs HEAD', () => {
    expect(parseTargetArgs([])).toEqual({ kind: 'local', base: 'HEAD', mergeBase: false });
    expect(parseTargetArgs(['HEAD'])).toEqual({ kind: 'local', base: 'HEAD', mergeBase: false });
  });

  it('treats a single rev as a merge-base local diff', () => {
    expect(parseTargetArgs(['main'])).toEqual({ kind: 'local', base: 'main', mergeBase: true });
  });

  it('parses two- and three-dot ranges, defaulting empty sides to HEAD', () => {
    expect(parseTargetArgs(['a..b'])).toEqual({ kind: 'range', base: 'a', head: 'b', mergeBase: false });
    expect(parseTargetArgs(['a...b'])).toEqual({ kind: 'range', base: 'a', head: 'b', mergeBase: true });
    expect(parseTargetArgs(['main...'])).toEqual({ kind: 'range', base: 'main', head: 'HEAD', mergeBase: true });
    expect(() => parseTargetArgs(['..'])).toThrow(/invalid range/);
  });

  it('parses PR numbers and URLs', () => {
    expect(parseTargetArgs(['pr', '12'])).toEqual({ kind: 'pr', number: 12 });
    expect(parseTargetArgs(['pr', '#12'])).toEqual({ kind: 'pr', number: 12 });
    const url = { kind: 'pr', owner: 'golang', repo: 'example', number: 7 };
    expect(parseTargetArgs(['pr', 'https://github.com/golang/example/pull/7'])).toEqual(url);
    expect(parseTargetArgs(['https://github.com/golang/example/pull/7/files'])).toEqual(url);
    expect(() => parseTargetArgs(['pr', 'abc'])).toThrow(/not a PR number/);
    expect(() => parseTargetArgs(['pr'])).toThrow(/usage/);
  });

  it('rejects option-like revs', () => {
    expect(() => parseTargetArgs(['--output=x'])).toThrow(/invalid revision/);
    expect(() => parseTargetArgs(['main..-x'])).toThrow(/invalid revision/);
  });
});

describe('keys and ids', () => {
  it('builds target keys per DESIGN', () => {
    expect(targetKey({ kind: 'local', base: 'HEAD', mergeBase: false })).toBe('local:HEAD');
    expect(targetKey({ kind: 'local', base: 'main', mergeBase: true })).toBe('local:main:mb');
    expect(targetKey({ kind: 'range', base: 'a', head: 'b', mergeBase: false })).toBe('range:a..b');
    expect(targetKey({ kind: 'range', base: 'a', head: 'b', mergeBase: true })).toBe('range:a...b');
    expect(targetKey({ kind: 'pr', owner: 'Golang', repo: 'Example', number: 3 })).toBe('pr:golang/example#3');
  });

  it('derives a stable 16-char review id', () => {
    const id = reviewIdFor('/repo', { kind: 'local', base: 'HEAD', mergeBase: false });
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(reviewIdFor('/repo', { kind: 'local', base: 'HEAD', mergeBase: false })).toBe(id);
    expect(reviewIdFor('/other', { kind: 'local', base: 'HEAD', mergeBase: false })).not.toBe(id);
  });

  it('titles targets', () => {
    expect(defaultTitle({ kind: 'local', base: 'HEAD', mergeBase: false })).toBe('Local changes vs HEAD');
    expect(defaultTitle({ kind: 'local', base: 'main', mergeBase: true })).toBe('main...working tree');
    expect(defaultTitle({ kind: 'pr', owner: 'o', repo: 'r', number: 5 }, 'Fix foo')).toBe('#5 Fix foo');
  });

  it('validates untrusted targets', () => {
    expect(validateTarget({ kind: 'local', base: 'main', mergeBase: true })).toEqual({ kind: 'local', base: 'main', mergeBase: true });
    expect(() => validateTarget({ kind: 'local', base: '-x' })).toThrow();
    expect(() => validateTarget({ kind: 'pr', owner: 'a/b', repo: 'r', number: 1 })).toThrow();
    expect(() => validateTarget(null)).toThrow();
  });
});

describe('files target', () => {
  it('keys, ids, titles and describes files reviews', () => {
    expect(targetKey({ kind: 'files' })).toBe('files');
    expect(reviewIdFor('/r', { kind: 'files' })).toBe(sha1Hex('/r\0files').slice(0, 16));
    expect(defaultTitle({ kind: 'files' })).toBe('Files');
    expect(describeTarget({ kind: 'files' })).toBe('files');
  });

  it('validates a files target, dropping extra fields', () => {
    expect(validateTarget({ kind: 'files', extra: 1 })).toEqual({ kind: 'files' });
  });
});
