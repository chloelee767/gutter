// Git plumbing via subprocesses. NUL-separated output everywhere (paths may contain anything).

import { spawn } from 'node:child_process';
import { GutterError } from './contracts.js';

export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
export const ZERO_OID = /^0+$/;
export const SUBMODULE_MODE = '160000';
export const SYMLINK_MODE = '120000';

const MAX_OUTPUT_BYTES = 1024 * 1024 * 1024;

export interface RunResult {
  stdout: Buffer;
  stderr: string;
  code: number | null;
}

export interface RunOptions {
  cwd?: string;
  input?: string | Buffer;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export class CommandError extends Error {
  constructor(
    readonly command: string,
    readonly args: string[],
    readonly code: number | null,
    readonly stderr: string,
  ) {
    super(`${command} ${args.join(' ')} failed${code === null ? '' : ` (exit ${code})`}: ${stderr.trim() || 'no output'}`);
    this.name = 'CommandError';
  }
}

/** Runs a command to completion; never throws for a non-zero exit (see `code`). Throws if it cannot start. */
export function runProcess(command: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: opts.timeoutMs,
    });
    const out: Buffer[] = [];
    let outBytes = 0;
    const err: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes > MAX_OUTPUT_BYTES) child.kill();
      else out.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString('utf8'), code }));
    child.stdin.on('error', () => {}); // EPIPE when the child exits before reading all input
    child.stdin.end(opts.input ?? '');
  });
}

function gitEnv(): NodeJS.ProcessEnv {
  // Never prompt for credentials; never take optional locks (do not fight the user's own git commands).
  return { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
}

const GIT_PREFIX = ['-c', 'core.quotepath=false', '-c', 'color.ui=false'];

export async function gitRaw(cwd: string, args: string[], input?: string | Buffer): Promise<RunResult> {
  try {
    return await runProcess('git', [...GIT_PREFIX, ...args], { cwd, input, env: gitEnv() });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new GutterError('UNAVAILABLE', `cannot run git in ${cwd}: ${(err as Error).message}`);
    }
    throw err;
  }
}

export async function gitBuffer(cwd: string, args: string[], input?: string | Buffer): Promise<Buffer> {
  const result = await gitRaw(cwd, args, input);
  if (result.code !== 0) throw new CommandError('git', args, result.code, result.stderr);
  return result.stdout;
}

export async function git(cwd: string, args: string[], input?: string | Buffer): Promise<string> {
  return (await gitBuffer(cwd, args, input)).toString('utf8');
}

export function splitNul(text: string): string[] {
  const parts = text.split('\0');
  if (parts.at(-1) === '') parts.pop();
  return parts;
}

// ---------------------------------------------------------------- repos & revs

export async function toplevel(cwd: string): Promise<string> {
  const result = await gitRaw(cwd, ['rev-parse', '--show-toplevel']).catch(() => null);
  if (!result || result.code !== 0) throw new GutterError('INVALID', `not a git repository (or not a work tree): ${cwd}`);
  return result.stdout.toString('utf8').trim();
}

export async function commonDir(cwd: string): Promise<string> {
  return (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
}

/** Rejects rev specs that git could mistake for options or that cannot be a rev. */
export function validateRevSpec(rev: string): void {
  if (rev === '' || rev.startsWith('-') || /[\0\n\r]/.test(rev)) {
    throw new GutterError('INVALID', `invalid revision: ${JSON.stringify(rev)}`);
  }
}

export async function tryResolveCommit(repo: string, rev: string): Promise<string | null> {
  validateRevSpec(rev);
  const result = await gitRaw(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`]);
  return result.code === 0 ? result.stdout.toString('utf8').trim() : null;
}

export async function resolveCommit(repo: string, rev: string): Promise<string> {
  const oid = await tryResolveCommit(repo, rev);
  if (!oid) throw new GutterError('INVALID', `unknown revision: ${rev}`);
  return oid;
}

export async function hasCommits(repo: string): Promise<boolean> {
  return (await tryResolveCommit(repo, 'HEAD')) !== null;
}

export async function mergeBase(repo: string, a: string, b: string): Promise<string> {
  const result = await gitRaw(repo, ['merge-base', a, b]);
  if (result.code === 0) return result.stdout.toString('utf8').trim();
  if (result.code === 1) throw new GutterError('INVALID', `no common ancestor between ${a} and ${b}`);
  throw new CommandError('git', ['merge-base', a, b], result.code, result.stderr);
}

export async function objectExists(repo: string, oid: string): Promise<boolean> {
  return (await gitRaw(repo, ['cat-file', '-e', `${oid}^{commit}`])).code === 0;
}

/** Path of `dir` below its work tree root, with a trailing slash ('' at the root). Asked of git: comparing paths breaks on symlinks. */
export async function showPrefix(dir: string): Promise<string> {
  return (await git(dir, ['rev-parse', '--show-prefix'])).trim();
}

/** Whether a remote-tracking ref of `remote` contains `oid` (as of the last fetch). */
export async function isOnRemote(repo: string, oid: string, remote: string): Promise<boolean> {
  const out = await git(repo, ['for-each-ref', '--contains', oid, '--count=1', '--format=%(refname)', `refs/remotes/${remote}/`]);
  return out.trim() !== '';
}

/** Whether `path` (relative to the repo root) exists in commit `oid`. */
export async function existsAtCommit(repo: string, oid: string, path: string): Promise<boolean> {
  return (await gitRaw(repo, ['cat-file', '-e', `${oid}:${path}`])).code === 0;
}

/** Whether a tracked file differs from `HEAD` in the index or work tree. Untracked files are not "modified". */
export async function modifiedVsHead(repo: string, path: string): Promise<boolean> {
  const result = await gitRaw(repo, ['diff', '--quiet', 'HEAD', '--', path]);
  if (result.code !== 0 && result.code !== 1) throw new CommandError('git', ['diff', '--quiet', 'HEAD'], result.code, result.stderr);
  return result.code === 1;
}

/** Remote name -> configured url (raw config, before insteadOf rewriting). */
export async function remoteUrls(repo: string): Promise<Map<string, string>> {
  const result = await gitRaw(repo, ['config', '-z', '--get-regexp', '^remote\\..*\\.url$']);
  const remotes = new Map<string, string>();
  if (result.code !== 0) return remotes;
  for (const record of splitNul(result.stdout.toString('utf8'))) {
    const nl = record.indexOf('\n');
    const key = record.slice(0, nl);
    const name = key.slice('remote.'.length, -'.url'.length);
    if (!remotes.has(name)) remotes.set(name, record.slice(nl + 1));
  }
  return remotes;
}

// ---------------------------------------------------------------- diffs

export interface RawEntry {
  status: string; // A C D M R T U X
  oldMode: string;
  newMode: string;
  oldOid: string;
  newOid: string;
  path: string; // new path (old path for deletions)
  oldPath?: string; // renames / copies
}

export interface NumStat {
  additions: number; // -1 binary
  deletions: number;
}

function diffArgs(baseOid: string, headOid: string | null): string[] {
  return ['--no-ext-diff', '--no-textconv', '--no-relative', '-M', '--ignore-submodules=none', baseOid, ...(headOid ? [headOid] : []), '--'];
}

export function parseRawDiff(text: string): RawEntry[] {
  const parts = splitNul(text);
  const entries: RawEntry[] = [];
  for (let i = 0; i < parts.length; ) {
    const header = parts[i++]!;
    if (!header.startsWith(':')) continue;
    const [oldMode, newMode, oldOid, newOid, statusField] = header.slice(1).split(' ');
    const status = statusField![0]!;
    if (status === 'R' || status === 'C') {
      const oldPath = parts[i++]!;
      const path = parts[i++]!;
      entries.push({ status, oldMode: oldMode!, newMode: newMode!, oldOid: oldOid!, newOid: newOid!, path, oldPath });
    } else {
      entries.push({ status, oldMode: oldMode!, newMode: newMode!, oldOid: oldOid!, newOid: newOid!, path: parts[i++]! });
    }
  }
  return entries;
}

/** Keyed by new path. */
export function parseNumstat(text: string): Map<string, NumStat> {
  const parts = splitNul(text);
  const stats = new Map<string, NumStat>();
  for (let i = 0; i < parts.length; ) {
    const record = parts[i++]!;
    const t1 = record.indexOf('\t');
    const t2 = record.indexOf('\t', t1 + 1);
    if (t1 < 0 || t2 < 0) continue;
    const a = record.slice(0, t1);
    const d = record.slice(t1 + 1, t2);
    let path = record.slice(t2 + 1);
    if (path === '') {
      i++; // old path
      path = parts[i++] ?? '';
    }
    stats.set(path, a === '-' ? { additions: -1, deletions: -1 } : { additions: Number(a), deletions: Number(d) });
  }
  return stats;
}

/** `git diff --raw` + `--numstat` between base and head (null = working tree incl. index). */
export async function diffEntries(repo: string, baseOid: string, headOid: string | null): Promise<{ raw: RawEntry[]; numstat: Map<string, NumStat> }> {
  const [raw, numstat] = await Promise.all([
    git(repo, ['diff', '--raw', '-z', '--no-abbrev', ...diffArgs(baseOid, headOid)]),
    git(repo, ['diff', '--numstat', '-z', ...diffArgs(baseOid, headOid)]),
  ]);
  return { raw: parseRawDiff(raw), numstat: parseNumstat(numstat) };
}

export async function untrackedFiles(repo: string): Promise<string[]> {
  const out = await git(repo, ['ls-files', '--others', '--exclude-standard', '-z']);
  // Nested repositories are listed as "dir/"; they are not files.
  return splitNul(out).filter((p) => !p.endsWith('/'));
}

/**
 * `git status` entries (changed, deleted, untracked) under `dir`, with paths relative to `dir`:
 * porcelain paths are relative to the repo root, which differs when `dir` is a subfolder.
 */
export async function statusUnder(dir: string): Promise<{ xy: string; path: string }[]> {
  const [status, prefix] = await Promise.all([
    git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--', '.']),
    git(dir, ['rev-parse', '--show-prefix']),
  ]);
  const strip = prefix.trim();
  return splitNul(status).map((entry) => ({ xy: entry.slice(0, 2), path: entry.slice(3 + strip.length) }));
}

/** Tracked + untracked-not-ignored files of a work tree. */
export async function allWorkTreeFiles(root: string): Promise<string[]> {
  const out = await git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
  return [...new Set(splitNul(out).filter((p) => !p.endsWith('/')))];
}

/** Subset of `paths` (relative to `root`) that git ignores. Tracked files are never ignored. */
export async function checkIgnored(root: string, paths: string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  const result = await gitRaw(root, ['check-ignore', '--stdin', '-z'], paths.join('\0') + '\0');
  // Exit 1 means none of the paths is ignored.
  if (result.code !== 0 && result.code !== 1) throw new CommandError('git', ['check-ignore'], result.code, result.stderr);
  return new Set(splitNul(result.stdout.toString('utf8')));
}

/** Value of one attribute for many paths ('set' | 'unset' | 'unspecified' | value). */
export async function checkAttr(root: string, attr: string, paths: string[]): Promise<Map<string, string>> {
  const values = new Map<string, string>();
  if (paths.length === 0) return values;
  const out = await git(root, ['check-attr', '-z', '--stdin', attr], paths.join('\0') + '\0');
  const parts = splitNul(out);
  for (let i = 0; i + 2 < parts.length; i += 3) values.set(parts[i]!, parts[i + 2]!);
  return values;
}

// ---------------------------------------------------------------- blobs

export type BlobResult = { kind: 'ok'; data: Buffer } | { kind: 'missing' } | { kind: 'tooLarge'; size: number };

/** Reads one object (`<oid>` or `<rev>:<path>`) with a single `git cat-file --batch` process. */
export async function readBlob(repo: string, spec: string, maxBytes: number): Promise<BlobResult> {
  if (/[\n\r]/.test(spec)) return readBlobSlow(repo, spec, maxBytes);
  const out = await gitBuffer(repo, ['cat-file', '--batch'], spec + '\n');
  const nl = out.indexOf(0x0a);
  const header = out.subarray(0, nl).toString('utf8');
  const match = /^[0-9a-f]+ (\w+) (\d+)$/.exec(header);
  if (!match || match[1] !== 'blob') return { kind: 'missing' };
  const size = Number(match[2]);
  if (size > maxBytes) return { kind: 'tooLarge', size };
  return { kind: 'ok', data: out.subarray(nl + 1, nl + 1 + size) };
}

async function readBlobSlow(repo: string, spec: string, maxBytes: number): Promise<BlobResult> {
  const type = await gitRaw(repo, ['cat-file', '-t', spec]);
  if (type.code !== 0 || type.stdout.toString('utf8').trim() !== 'blob') return { kind: 'missing' };
  const size = Number((await git(repo, ['cat-file', '-s', spec])).trim());
  if (size > maxBytes) return { kind: 'tooLarge', size };
  return { kind: 'ok', data: await gitBuffer(repo, ['cat-file', 'blob', spec]) };
}

// ---------------------------------------------------------------- content helpers

/** git's heuristic: a NUL byte in the first 8000 bytes. */
export function isBinary(data: Buffer): boolean {
  return data.subarray(0, 8000).includes(0);
}

export function countLines(data: Buffer): number {
  if (data.length === 0) return 0;
  let lines = 0;
  for (let i = data.indexOf(0x0a); i !== -1; i = data.indexOf(0x0a, i + 1)) lines++;
  return data[data.length - 1] === 0x0a ? lines : lines + 1;
}
