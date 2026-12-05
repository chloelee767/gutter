// CLI target syntax, target keys, review ids and titles.

import type { OpenChoice, Target } from '../shared/types.js';
import { GutterError } from './contracts.js';
import { sha1Hex } from './hash.js';
import { validateRevSpec } from './git.js';
import { parsePullRequestUrl } from './github.js';

/** Syntactic parse of CLI target args; PR owner/repo are filled in later from remotes when absent. */
export type TargetSpec =
  | { kind: 'local'; base: string; mergeBase: boolean }
  | { kind: 'range'; base: string; head: string; mergeBase: boolean }
  | { kind: 'pr'; number: number; owner?: string; repo?: string };

function parsePrRef(value: string): TargetSpec {
  const url = parsePullRequestUrl(value);
  if (url) return { kind: 'pr', ...url };
  const match = /^#?(\d+)$/.exec(value.trim());
  if (!match || Number(match[1]) <= 0) throw new GutterError('INVALID', `not a PR number or URL: ${JSON.stringify(value)}`);
  return { kind: 'pr', number: Number(match[1]) };
}

/** Words that always mean a path, never a revision: `.`, `..`, and `./`, `../`, `/` prefixes. */
export function forcesPath(word: string): boolean {
  return word === '.' || word === '..' || word.startsWith('./') || word.startsWith('../') || word.startsWith('/');
}

export function parseTargetArgs(args: string[]): TargetSpec {
  const words = args.map((a) => a.trim()).filter((a) => a !== '');
  if (words.length === 0) return { kind: 'local', base: 'HEAD', mergeBase: false };
  if (words[0] === 'pr') {
    if (words.length !== 2) throw new GutterError('INVALID', 'usage: gutter pr <number|url>');
    return parsePrRef(words[1]!);
  }
  if (words.length !== 1) throw new GutterError('INVALID', `expected one target, got: ${words.join(' ')}`);
  const word = words[0]!;
  const url = parsePullRequestUrl(word);
  if (url) return { kind: 'pr', ...url };

  for (const sep of ['...', '..']) {
    const at = word.indexOf(sep);
    if (at < 0) continue;
    const base = word.slice(0, at) || 'HEAD';
    const head = word.slice(at + sep.length) || 'HEAD';
    if (word === sep) throw new GutterError('INVALID', `invalid range: ${word}`);
    validateRevSpec(base);
    validateRevSpec(head);
    return { kind: 'range', base, head, mergeBase: sep === '...' };
  }
  validateRevSpec(word);
  // `gutter HEAD` is the same as plain `gutter`.
  if (word === 'HEAD') return { kind: 'local', base: 'HEAD', mergeBase: false };
  return { kind: 'local', base: word, mergeBase: true };
}

export function targetKey(target: Target): string {
  switch (target.kind) {
    case 'local':
      return `local:${target.base}${target.mergeBase ? ':mb' : ''}`;
    case 'range':
      return `range:${target.base}${target.mergeBase ? '...' : '..'}${target.head}`;
    case 'pr':
      return `pr:${target.owner.toLowerCase()}/${target.repo.toLowerCase()}#${target.number}`;
    case 'files':
      return 'files';
  }
}

export function reviewIdFor(repoRoot: string, target: Target): string {
  return sha1Hex(repoRoot + '\0' + targetKey(target)).slice(0, 16);
}

export function defaultTitle(target: Target, prTitle?: string): string {
  switch (target.kind) {
    case 'local':
      return target.mergeBase ? `${target.base}...working tree` : `Local changes vs ${target.base}`;
    case 'range':
      return `${target.base}${target.mergeBase ? '...' : '..'}${target.head}`;
    case 'pr':
      return prTitle ? `#${target.number} ${prTitle}` : `PR #${target.number} (${target.owner}/${target.repo})`;
    case 'files':
      return 'Files';
  }
}

/** Short CLI form of a target, e.g. "main", "a..b", "pr owner/repo#12". */
export function describeTarget(target: Target): string {
  switch (target.kind) {
    case 'local':
      return target.mergeBase ? target.base : target.base === 'HEAD' ? '(local changes)' : `local vs ${target.base}`;
    case 'range':
      return `${target.base}${target.mergeBase ? '...' : '..'}${target.head}`;
    case 'pr':
      return `pr ${target.owner}/${target.repo}#${target.number}`;
    case 'files':
      return 'files';
  }
}

function isRev(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    validateRevSpec(value);
    return true;
  } catch {
    return false;
  }
}

/** Validates an untrusted Target (e.g. from POST /api/reviews). */
export function validateTarget(value: unknown): Target {
  const t = value as Record<string, unknown> | null;
  const invalid = () => new GutterError('INVALID', `invalid target: ${JSON.stringify(value)}`);
  if (typeof t !== 'object' || t === null) throw invalid();
  if (t.kind === 'files') return { kind: 'files' };
  if (t.kind === 'local' && isRev(t.base)) return { kind: 'local', base: t.base, mergeBase: t.mergeBase === true };
  if (t.kind === 'range' && isRev(t.base) && isRev(t.head)) {
    return { kind: 'range', base: t.base, head: t.head, mergeBase: t.mergeBase === true };
  }
  const name = /^[A-Za-z0-9_.-]+$/;
  if (
    t.kind === 'pr' &&
    typeof t.owner === 'string' &&
    name.test(t.owner) &&
    typeof t.repo === 'string' &&
    name.test(t.repo) &&
    Number.isInteger(t.number) &&
    (t.number as number) > 0
  ) {
    return { kind: 'pr', owner: t.owner, repo: t.repo, number: t.number as number };
  }
  throw invalid();
}

const MAX_SPEC_LENGTH = 256;

/** Validates an untrusted OpenChoice (e.g. from POST /api/open); `undefined` and `null` mean "no choice". */
export function parseOpenChoice(value: unknown): OpenChoice | undefined {
  if (value === undefined || value === null) return undefined;
  const choice = value as Record<string, unknown>;
  if (typeof choice !== 'object' || Array.isArray(choice)) throw new GutterError('INVALID', '"choice" must be an object');
  switch (choice.mode) {
    case 'files':
      return { mode: 'files' };
    case 'local':
      return { mode: 'local' };
    case 'branch': {
      const spec = choice.spec;
      if (typeof spec !== 'string' || spec.trim() === '') throw new GutterError('INVALID', 'a branch choice needs a "spec"');
      if (spec.length > MAX_SPEC_LENGTH) throw new GutterError('INVALID', `"spec" is longer than ${MAX_SPEC_LENGTH} characters`);
      validateRevSpec(spec.trim());
      return { mode: 'branch', spec };
    }
    default:
      throw new GutterError('INVALID', '"choice.mode" must be "files", "local" or "branch"');
  }
}
