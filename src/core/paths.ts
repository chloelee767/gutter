import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { GutterError } from './contracts.js';

/** $GUTTER_HOME, default ~/.gutter. */
export function gutterHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.GUTTER_HOME || join(homedir(), '.gutter');
}

export function worktreesDir(home: string): string {
  return join(home, 'worktrees');
}

export function clonesDir(home: string): string {
  return join(home, 'clones');
}

export function reviewsDir(home: string): string {
  return join(home, 'reviews');
}

export function reviewFile(home: string, reviewId: string): string {
  return join(reviewsDir(home), `${reviewId}.json`);
}

export function serverInfoFile(home: string): string {
  return join(home, 'server.json');
}

export function configFile(home: string): string {
  return join(home, 'config.json');
}

export function isValidRelPath(path: unknown): path is string {
  if (typeof path !== 'string' || path === '' || path.includes('\0') || isAbsolute(path) || path.startsWith('\\')) return false;
  return !path.split('/').some((s) => s === '..' || s === '' || s === '.');
}

/** Repo-relative path from a client: no absolute paths, no `..`, no NUL. */
export function validateRelPath(path: unknown): string {
  if (!isValidRelPath(path)) throw new GutterError('INVALID', `invalid path: ${JSON.stringify(path)}`);
  return path;
}
