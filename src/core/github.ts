// GitHub access through the `gh` CLI (auth, enterprise config etc. are gh's job).

import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import type { PullRequestInfo } from '../shared/types.js';
import { GutterError } from './contracts.js';
import { ensurePrivateDir } from './fs-atomic.js';
import { CommandError, runProcess } from './git.js';

export interface RepoRef {
  owner: string;
  repo: string;
}

export interface PullRequestDetails extends PullRequestInfo {
  baseRefOid: string;
  headRefOid: string;
}

function ghCommand(): string {
  return process.env.GUTTER_GH || 'gh';
}

const NAME = '[A-Za-z0-9_.-]+';

/** owner/repo of a github.com remote URL (https, ssh, scp-like, git://), else null. */
export function parseGithubRemote(url: string): RepoRef | null {
  const patterns = [
    new RegExp(`^(?:https?|git|ssh)://(?:[^@/]+@)?(?:www\\.)?github\\.com(?::\\d+)?/(${NAME})/(${NAME}?)(?:\\.git)?/?$`, 'i'),
    new RegExp(`^(?:[^@/]+@)?github\\.com:/?(${NAME})/(${NAME}?)(?:\\.git)?/?$`, 'i'),
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(url.trim());
    if (match) return { owner: match[1]!, repo: match[2]!.replace(/\.git$/i, '') };
  }
  return null;
}

const sshHostnames = new Map<string, Promise<string | null>>();

/** The host an ssh alias (`Host github-work` in ~/.ssh/config) connects to, via `ssh -G`; cached per process. */
function sshHostname(alias: string): Promise<string | null> {
  let hostname = sshHostnames.get(alias);
  if (!hostname) {
    hostname = runProcess('ssh', ['-G', alias], { timeoutMs: 5_000 })
      .then((r) => (r.code === 0 ? (/^hostname (\S+)$/m.exec(r.stdout.toString('utf8'))?.[1] ?? null) : null))
      .catch(() => null);
    sshHostnames.set(alias, hostname);
  }
  return hostname;
}

/** A remote URL whose ssh host is an alias of github.com, rewritten to name github.com; others unchanged. */
async function canonicalRemoteUrl(url: string): Promise<string> {
  const scp = /^(?:([^@/:]+)@)?([^@/:]+):(?!\/\/)(.+)$/.exec(url);
  const ssh = /^ssh:\/\/(?:([^@/]+)@)?([^@/:]+)(?::\d+)?\/(.+)$/i.exec(url);
  const match = ssh ?? scp;
  if (!match || match[2]!.toLowerCase() === 'github.com') return url;
  if ((await sshHostname(match[2]!))?.toLowerCase() !== 'github.com') return url;
  return `git@github.com:${match[3]!.replace(/^\//, '')}`;
}

/** Remote name -> url, with ssh host aliases of github.com resolved (so `pickRemote` recognizes them). */
export async function githubRemoteUrls(remotes: Map<string, string>): Promise<Map<string, string>> {
  const entries = await Promise.all([...remotes].map(async ([name, url]) => [name, await canonicalRemoteUrl(url)] as const));
  return new Map(entries);
}

/** https://github.com/<owner>/<repo>/pull/<n>[/...][?...][#...] */
export function parsePullRequestUrl(value: string): (RepoRef & { number: number }) | null {
  const match = new RegExp(`^(?:https?://)?(?:www\\.)?github\\.com/(${NAME})/(${NAME})/pulls?/(\\d+)(?:[/?#].*)?$`, 'i').exec(value.trim());
  if (!match || Number(match[3]) <= 0) return null;
  return { owner: match[1]!, repo: match[2]!, number: Number(match[3]) };
}

const REMOTE_PREFERENCE = ['upstream', 'origin'];

function byPreference(names: string[]): string[] {
  const rank = (name: string) => {
    const i = REMOTE_PREFERENCE.indexOf(name);
    return i < 0 ? REMOTE_PREFERENCE.length : i;
  };
  return [...names].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** The remote pointing at owner/repo (or, without one, the preferred GitHub remote: upstream, origin, others). */
export function pickRemote(remotes: Map<string, string>, want?: RepoRef): ({ name: string } & RepoRef) | null {
  for (const name of byPreference([...remotes.keys()])) {
    const ref = parseGithubRemote(remotes.get(name)!);
    if (!ref) continue;
    if (!want || (ref.owner.toLowerCase() === want.owner.toLowerCase() && ref.repo.toLowerCase() === want.repo.toLowerCase())) {
      return { name, ...ref };
    }
  }
  return null;
}

async function gh(args: string[], timeoutMs = 60_000): Promise<string> {
  let result;
  try {
    result = await runProcess(ghCommand(), args, { env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }, timeoutMs });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new GutterError('UNAVAILABLE', 'the GitHub CLI (gh) is not installed or not on PATH; see https://cli.github.com');
    }
    throw err;
  }
  if (result.code !== 0) throw new CommandError('gh', args, result.code, result.stderr);
  return result.stdout.toString('utf8');
}

const PR_FIELDS = 'number,title,body,author,state,url,baseRefName,headRefName,baseRefOid,headRefOid';

export async function viewPullRequest(ref: RepoRef, number: number): Promise<PullRequestDetails> {
  const out = await gh(['pr', 'view', String(number), '--repo', `${ref.owner}/${ref.repo}`, '--json', PR_FIELDS]);
  const pr = JSON.parse(out) as {
    number: number;
    title: string;
    body: string;
    author?: { login?: string } | null;
    state: string;
    url: string;
    baseRefName: string;
    headRefName: string;
    baseRefOid: string;
    headRefOid: string;
  };
  return {
    owner: ref.owner,
    repo: ref.repo,
    number: pr.number,
    url: pr.url,
    title: pr.title,
    body: pr.body ?? '',
    author: pr.author?.login ?? '',
    state: pr.state,
    baseRef: pr.baseRefName,
    headRef: pr.headRefName,
    baseRefOid: pr.baseRefOid,
    headRefOid: pr.headRefOid,
  };
}

/** Blobless clone (no checkout: PR heads live in managed worktrees). */
export async function cloneRepo(ref: RepoRef, dest: string): Promise<void> {
  if (existsSync(dest)) throw new GutterError('CONFLICT', `${dest} already exists`);
  ensurePrivateDir(dirname(dest));
  await gh(['repo', 'clone', `${ref.owner}/${ref.repo}`, dest, '--', '--filter=blob:none', '--no-checkout'], 30 * 60_000);
}
