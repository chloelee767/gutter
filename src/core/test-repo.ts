// Helpers for tests that need real git repositories in temp dirs (logic-free by design).

import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** Keeps the user's global/system git config (signing, hooks, templates) out of tests. Call once per test file. */
export function isolateGitConfig(): void {
  const dir = mkdtempSync(join(tmpdir(), 'gutter-gitconfig-'));
  const file = join(dir, 'gitconfig');
  writeFileSync(file, '[user]\n\tname = Test User\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n[protocol "file"]\n\tallow = always\n');
  process.env.GIT_CONFIG_GLOBAL = file;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  delete process.env.GIT_DIR;
  delete process.env.GIT_WORK_TREE;
}

export function tempDir(prefix = 'gutter-test-'): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export function sh(cwd: string, command: string, args: string[], input?: string): string {
  return execFileSync(command, args, { cwd, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });
}

export function gitSync(cwd: string, ...args: string[]): string {
  return sh(cwd, 'git', args).trim();
}

export function writeFiles(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

export function initRepo(dir: string, files: Record<string, string> = {}): string {
  gitSync(dir, 'init', '-q', '-b', 'main');
  writeFiles(dir, files);
  if (Object.keys(files).length > 0) commitAll(dir, 'initial');
  return dir;
}

export function commitAll(dir: string, message: string): string {
  gitSync(dir, 'add', '-A');
  gitSync(dir, 'commit', '-q', '--no-verify', '-m', message);
  return gitSync(dir, 'rev-parse', 'HEAD');
}

/** Writes an executable script (e.g. a fake `gh`) into `binDir`. */
export function writeExecutable(binDir: string, name: string, script: string): string {
  mkdirSync(binDir, { recursive: true });
  const path = join(binDir, name);
  writeFileSync(path, script);
  chmodSync(path, 0o755);
  return path;
}
