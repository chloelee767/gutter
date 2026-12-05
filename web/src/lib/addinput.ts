// Pure helpers for the landing page's add box: what to open for an inspected input, and where to go afterwards.
import type { InputInspection, OpenChoice, OpenResult } from '../../../src/shared/types';
import { formatHash } from './urlstate';

export type PathChoice = 'local' | 'files' | 'branch';

export function defaultPathChoice(i: Extract<InputInspection, { kind: 'path' }>): PathChoice {
  return i.git ? 'local' : 'files';
}

/** undefined for a PR: the server ignores the choice there. */
export function buildChoice(i: InputInspection, picked: PathChoice, spec: string): OpenChoice | undefined {
  if (i.kind === 'pr') return undefined;
  return picked === 'branch' ? { mode: 'branch', spec: spec.trim() } : { mode: picked };
}

export function canSubmit(i: InputInspection, picked: PathChoice, spec: string): boolean {
  return i.kind === 'pr' || picked !== 'branch' || spec.trim() !== '';
}

export function pendingLabel(i: InputInspection, picked: PathChoice = i.kind === 'path' ? defaultPathChoice(i) : 'files'): string {
  if (i.kind === 'pr') return `${i.owner}/${i.repo}#${i.number}`;
  return i.git && picked !== 'files' ? i.git.repoRoot : `files review of ${i.filesRoot.root}`;
}

/** The route CLI users land on after opening: the review, focused on the path for a files review. */
export function afterAddUrl(result: OpenResult, i: InputInspection): string {
  const route = `/r/${encodeURIComponent(result.id)}`;
  if (!result.path || i.kind !== 'path') return route;
  return route + formatHash(i.isDir ? { kind: 'dir', path: result.path } : { kind: 'review-file', path: result.path });
}
