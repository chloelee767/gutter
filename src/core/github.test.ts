import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { githubRemoteUrls, parseGithubRemote, parsePullRequestUrl, pickRemote } from './github.js';
import { tempDir, writeExecutable } from './test-repo.js';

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

describe('githubRemoteUrls', () => {
  let dir: string;
  let binDir: string;

  beforeAll(() => {
    dir = tempDir();
    binDir = join(dir, 'bin');
    // `ssh -G <host>` prints the effective config; only "github-work" is an alias of github.com.
    writeExecutable(
      binDir,
      'ssh',
      `#!/bin/sh
echo "$@" >> "${join(dir, 'ssh.log')}"
if [ "$2" = "github-work" ]; then echo "user git"; echo "hostname github.com"; else echo "hostname $2"; fi
`,
    );
    process.env.PATH = `${binDir}:${process.env.PATH}`;
  });

  afterAll(() => {
    process.env.PATH = process.env.PATH!.split(':').filter((p) => p !== binDir).join(':');
    rmSync(dir, { recursive: true, force: true });
  });

  it('recognizes ssh host aliases of github.com', async () => {
    const remotes = await githubRemoteUrls(
      new Map([
        ['work', 'git@github-work:acme/widget.git'],
        ['work2', 'ssh://git@github-work/acme/gadget.git'],
        ['other', 'git@gitlab.example.com:a/b.git'],
        ['plain', 'https://github.com/me/widget.git'],
        ['local', '/srv/repos/x.git'],
      ]),
    );
    expect(parseGithubRemote(remotes.get('work')!)).toEqual({ owner: 'acme', repo: 'widget' });
    expect(parseGithubRemote(remotes.get('work2')!)).toEqual({ owner: 'acme', repo: 'gadget' });
    expect(parseGithubRemote(remotes.get('other')!)).toBeNull();
    expect(remotes.get('plain')).toBe('https://github.com/me/widget.git');
    expect(remotes.get('local')).toBe('/srv/repos/x.git');
    expect(pickRemote(remotes, { owner: 'acme', repo: 'widget' })?.name).toBe('work');

    await githubRemoteUrls(new Map([['work', 'git@github-work:acme/widget.git']]));
    const lookups = readFileSync(join(dir, 'ssh.log'), 'utf8').trim().split('\n');
    expect(lookups.filter((l) => l === '-G github-work')).toHaveLength(1); // cached per process
  });
});
