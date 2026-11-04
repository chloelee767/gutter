import { describe, expect, it } from 'vitest';
import { parseGithubRemote, parsePullRequestUrl, pickRemote } from './github.js';

describe('parseGithubRemote', () => {
  it.each([
    ['git@github.com:golang/example.git', 'golang', 'example'],
    ['git@github.com:golang/example', 'golang', 'example'],
    ['ssh://git@github.com/golang/example.git', 'golang', 'example'],
    ['https://github.com/golang/example.git', 'golang', 'example'],
    ['https://github.com/golang/example', 'golang', 'example'],
    ['https://user@github.com/golang/example/', 'golang', 'example'],
    ['git://github.com/golang/example.git', 'golang', 'example'],
    ['https://github.com/my.org/my.repo.git', 'my.org', 'my.repo'],
  ])('%s', (url, owner, repo) => {
    expect(parseGithubRemote(url)).toEqual({ owner, repo });
  });

  it('ignores other hosts', () => {
    expect(parseGithubRemote('https://gitlab.com/a/b.git')).toBeNull();
    expect(parseGithubRemote('/local/path')).toBeNull();
  });
});

describe('parsePullRequestUrl', () => {
  it('parses PR URLs with suffixes', () => {
    expect(parsePullRequestUrl('https://github.com/a/b/pull/12')).toEqual({ owner: 'a', repo: 'b', number: 12 });
    expect(parsePullRequestUrl('https://github.com/a/b/pull/12/files#diff-x')).toEqual({ owner: 'a', repo: 'b', number: 12 });
    expect(parsePullRequestUrl('github.com/a/b/pull/12?w=1')).toEqual({ owner: 'a', repo: 'b', number: 12 });
    expect(parsePullRequestUrl('https://github.com/a/b/issues/12')).toBeNull();
  });
});

describe('pickRemote', () => {
  const remotes = new Map([
    ['fork', 'git@github.com:me/widget.git'],
    ['origin', 'git@github.com:me/widget.git'],
    ['upstream', 'https://github.com/acme/widget.git'],
  ]);

  it('prefers upstream, then origin', () => {
    expect(pickRemote(remotes)).toEqual({ name: 'upstream', owner: 'acme', repo: 'widget' });
    expect(pickRemote(new Map([['fork', 'git@github.com:me/w.git'], ['origin', 'git@github.com:me/w.git']]))?.name).toBe('origin');
  });

  it('finds the remote for a repo case-insensitively', () => {
    expect(pickRemote(remotes, { owner: 'Me', repo: 'Widget' })?.name).toBe('origin');
    expect(pickRemote(remotes, { owner: 'x', repo: 'y' })).toBeNull();
  });
});
