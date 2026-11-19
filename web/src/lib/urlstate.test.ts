import { describe, expect, it } from 'vitest';
import { formatHash, parseHash, parseRoute } from './urlstate';

describe('parseRoute', () => {
  it('recognizes landing and review routes', () => {
    expect(parseRoute('/')).toEqual({ kind: 'landing' });
    expect(parseRoute('/r/abc123')).toEqual({ kind: 'review', id: 'abc123' });
    expect(parseRoute('/r/abc123/')).toEqual({ kind: 'review', id: 'abc123' });
    expect(parseRoute('/nope')).toEqual({ kind: 'unknown' });
  });
});

describe('hash state', () => {
  it('round-trips a review file location', () => {
    const hash = formatHash({ kind: 'review-file', path: 'pkg/a b/c.go', line: 12 });
    expect(hash).toBe('#f=pkg/a%20b/c.go&l=12');
    expect(parseHash(hash)).toEqual({ kind: 'review-file', path: 'pkg/a b/c.go', line: 12 });
  });

  it('round-trips old side and thread ids', () => {
    const loc = { kind: 'review-file' as const, path: 'x.go', side: 'old' as const, line: 3, threadId: 't_abc123' };
    expect(parseHash(formatHash(loc))).toEqual(loc);
  });

  it('round-trips absolute paths with module-cache characters', () => {
    const loc = { kind: 'file' as const, absPath: '/Users/me/go/pkg/mod/github.com/foo/bar@v1.2.3/x.go', line: 5 };
    const hash = formatHash(loc);
    expect(hash).toBe('#a=/Users/me/go/pkg/mod/github.com/foo/bar@v1.2.3/x.go&l=5');
    expect(parseHash(hash)).toEqual(loc);
  });

  it('round-trips characters that need escaping', () => {
    const loc = { kind: 'review-file' as const, path: 'a&b=c#d%e.go' };
    expect(parseHash(formatHash(loc))).toEqual(loc);
  });

  it('ignores empty, malformed and invalid hashes', () => {
    expect(parseHash('')).toBeNull();
    expect(parseHash('#')).toBeNull();
    expect(parseHash('#f=%E0%A4%A')).toBeNull();
    expect(parseHash('#a=relative/path')).toBeNull();
    expect(parseHash('#f=a.go&l=-3')).toEqual({ kind: 'review-file', path: 'a.go' });
  });
});

describe('files review hashes', () => {
  it('parses a folder location', () => {
    expect(parseHash('#d=docs%2Fsub')).toEqual({ kind: 'dir', path: 'docs/sub' });
    expect(parseHash(formatHash({ kind: 'dir', path: 'my notes/sub' }))).toEqual({ kind: 'dir', path: 'my notes/sub' });
    expect(formatHash({ kind: 'dir', path: 'my notes/sub' })).toBe('#d=my%20notes/sub');
  });

  it('round-trips a path with spaces', () => {
    expect(parseHash('#f=my%20notes/plan%20v2.md')).toEqual({ kind: 'review-file', path: 'my notes/plan v2.md' });
    expect(formatHash({ kind: 'review-file', path: 'my notes/plan v2.md' })).toBe('#f=my%20notes/plan%20v2.md');
  });
});
