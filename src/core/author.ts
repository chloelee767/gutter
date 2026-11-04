import { execFileSync } from 'node:child_process';

export function gitUserName(cwd?: string): string | null {
  try {
    const name = execFileSync('git', ['config', 'user.name'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    }).trim();
    return name || null;
  } catch {
    return null;
  }
}

/** `--author`, else $GUTTER_AUTHOR, else `git config user.name`, else $USER. */
export function defaultAuthor(explicit?: string, env: NodeJS.ProcessEnv = process.env): string {
  return explicit?.trim() || env.GUTTER_AUTHOR?.trim() || gitUserName() || env.USER?.trim() || 'anonymous';
}
