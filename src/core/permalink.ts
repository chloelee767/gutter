// GitHub blob permalinks for a line range, only claimed exact when the lines on GitHub match what the user sees.

import { posix, relative, sep } from 'node:path';
import type { Permalink, PermalinkRequest, Target } from '../shared/types.js';
import { GutterError } from './contracts.js';
import { existsAtCommit, isOnRemote, modifiedVsHead, remoteUrls, resolveCommit, toplevel } from './git.js';
import { githubRemoteUrls, pickRemote } from './github.js';
import { validateRelPath } from './paths.js';

export interface PermalinkInput {
  target: Target;
  repoRoot: string;
  headRoot: string;
  git: boolean;
  baseOid: string | null;
  headOid: string | null; // null = working tree
}

export async function githubPermalink(input: PermalinkInput, req: PermalinkRequest): Promise<Permalink> {
  const { target, repoRoot, headRoot } = input;
  validateRelPath(req.path);
  if (!Number.isInteger(req.startLine) || !Number.isInteger(req.endLine) || req.startLine < 1 || req.endLine < req.startLine) {
    throw new GutterError('INVALID', `invalid line range: ${req.startLine}-${req.endLine}`);
  }
  if (!input.git) throw new GutterError('UNAVAILABLE', 'not a git repository, so there is no GitHub link');

  const remote = pickRemote(await githubRemoteUrls(await remoteUrls(repoRoot)), target.kind === 'pr' ? { owner: target.owner, repo: target.repo } : undefined);
  if (!remote) throw new GutterError('UNAVAILABLE', 'no GitHub remote found');

  let oid: string;
  if (req.side === 'old') {
    if (input.baseOid === null) throw new GutterError('INVALID', 'this review has no old side');
    oid = input.baseOid;
  } else {
    oid = input.headOid ?? (await resolveCommit(repoRoot, 'HEAD'));
  }

  // A files review root may sit below the git toplevel; GitHub paths start at the toplevel.
  const prefix = relative(await toplevel(headRoot), headRoot).split(sep).join('/');
  const gitPath = posix.join(prefix, req.path);
  const encodedPath = gitPath.split('/').map(encodeURIComponent).join('/');
  const range = req.startLine === req.endLine ? `L${req.startLine}` : `L${req.startLine}-L${req.endLine}`;
  const url = `https://github.com/${remote.owner}/${remote.repo}/blob/${oid}/${encodedPath}#${range}`;

  // PR heads and bases are on GitHub whatever this clone has fetched.
  if (target.kind !== 'pr' && !(await isOnRemote(repoRoot, oid, remote.name))) {
    return { url: null, exact: false, reason: `commit ${oid.slice(0, 7)} is not on ${remote.name} (not pushed, or fetch needed)` };
  }
  if (!(await existsAtCommit(repoRoot, oid, gitPath))) {
    const where = input.headOid === null && req.side === 'new' ? 'HEAD' : oid.slice(0, 7);
    return { url: null, exact: false, reason: `${req.path} is not in ${where}, so it is not on GitHub` };
  }
  if (req.side === 'new' && input.headOid === null && (await modifiedVsHead(headRoot, req.path))) {
    return { url, exact: false, reason: `${req.path} has local changes; line numbers may not match GitHub` };
  }
  return { url, exact: true };
}
