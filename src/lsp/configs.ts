// Language server configs: built-ins (DESIGN §6.4) merged with `$GUTTER_HOME/config.json` `{ lsp: {...} }`.

import { execFile } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export interface ServerConfig {
  /** Config key, reported as `LspStatus.languageId` (e.g. "go"). */
  id: string;
  /** Display name for status (e.g. "gopls"); defaults to the binary's basename. */
  name: string;
  /** Candidate commands, tried in order; the first whose binary resolves wins. */
  commands: string[][];
  extensions: string[]; // lowercase, with leading dot
  filenames: string[]; // exact basenames (e.g. go.mod)
  /** Extension (".tsx") or basename ("go.mod") -> LSP languageId sent in didOpen. Default: config id. */
  languageIds: Record<string, string>;
  initializationOptions?: unknown;
  /** Answers `workspace/configuration` by dotted `section` path. */
  settings?: Record<string, unknown>;
  /** Shown when no command resolves. */
  installHint?: string;
  /** After opening a document, wait up to this long for the server's progress (project load) to begin, then for it to end. */
  settleAfterOpenMs?: number;
  /** Advice appended to an error the server returned for a request on a document, or null. */
  errorHint?: (message: string, documentText: string) => string | null;
}

interface UserServerConfig {
  command?: string[];
  extensions?: string[];
  filenames?: string[];
  languageIds?: Record<string, string>;
  initializationOptions?: unknown;
  settings?: Record<string, unknown>;
  disabled?: boolean;
  name?: string;
}

const goplsSettings = {
  semanticTokens: true,
  hoverKind: 'FullDocumentation',
  linksInHover: true,
  usePlaceholders: false,
  // gutter never shows diagnostics; avoid re-diagnosing on every unsaved keystroke.
  diagnosticsTrigger: 'Save',
  // Workspace symbol search is for finding code in the repo under review; "all" floods results with stdlib matches.
  symbolScope: 'workspace',
};

export const builtinConfigs: ServerConfig[] = [
  {
    id: 'go',
    name: 'gopls',
    commands: [['gopls']],
    extensions: ['.go'],
    filenames: ['go.mod', 'go.work', 'go.sum'],
    languageIds: { '.go': 'go', 'go.mod': 'go.mod', 'go.work': 'go.work', 'go.sum': 'go.sum' },
    initializationOptions: goplsSettings,
    settings: { gopls: goplsSettings },
    installHint: 'go install golang.org/x/tools/gopls@latest',
    errorHint: (message, text) =>
      message.includes('no package metadata') && /^\/\/go:build /m.test(text)
        ? 'this file is probably excluded by its //go:build constraint; to navigate it, add the tags to gopls buildFlags in ~/.gutter/config.json: { "lsp": { "go": { "settings": { "gopls": { "buildFlags": ["-tags=integration"] } } } } }'
        : null,
  },
  {
    id: 'typescript',
    name: 'typescript-language-server',
    commands: [['typescript-language-server', '--stdio']],
    extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
    filenames: [],
    languageIds: {
      '.ts': 'typescript',
      '.mts': 'typescript',
      '.cts': 'typescript',
      '.tsx': 'typescriptreact',
      '.js': 'javascript',
      '.mjs': 'javascript',
      '.cjs': 'javascript',
      '.jsx': 'javascriptreact',
    },
    installHint: 'npm install -g typescript-language-server typescript',
    settleAfterOpenMs: 200,
  },
  {
    id: 'python',
    name: 'pyright',
    commands: [['pyright-langserver', '--stdio'], ['basedpyright-langserver', '--stdio'], ['pylsp']],
    extensions: ['.py', '.pyi'],
    filenames: [],
    languageIds: { '.py': 'python', '.pyi': 'python' },
    installHint: 'npm install -g pyright (or pipx install basedpyright / python-lsp-server)',
  },
  {
    id: 'rust',
    name: 'rust-analyzer',
    commands: [['rust-analyzer']],
    extensions: ['.rs'],
    filenames: [],
    languageIds: { '.rs': 'rust' },
    installHint: 'rustup component add rust-analyzer',
  },
  {
    id: 'cpp',
    name: 'clangd',
    commands: [['clangd']],
    extensions: ['.c', '.h', '.cc', '.cpp', '.hpp', '.cxx', '.hh', '.hxx'],
    filenames: [],
    languageIds: { '.c': 'c', '.h': 'cpp', '.cc': 'cpp', '.cpp': 'cpp', '.hpp': 'cpp', '.cxx': 'cpp', '.hh': 'cpp', '.hxx': 'cpp' },
    installHint: 'install clangd (e.g. brew install llvm)',
  },
  {
    id: 'java',
    name: 'jdtls',
    commands: [['jdtls']],
    extensions: ['.java'],
    filenames: [],
    languageIds: { '.java': 'java' },
    installHint: 'install Eclipse JDT Language Server (e.g. brew install jdtls)',
  },
];

/** Built-ins merged with `$home/config.json` `lsp` overrides. Malformed config -> built-ins + warning. */
export function loadConfigs(home: string, log: (line: string) => void): ServerConfig[] {
  let user: Record<string, UserServerConfig> = {};
  const file = path.join(home, 'config.json');
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { lsp?: unknown };
    if (parsed && typeof parsed.lsp === 'object' && parsed.lsp !== null) user = parsed.lsp as Record<string, UserServerConfig>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log(`lsp: ignoring unreadable ${file}: ${(err as Error).message}`);
  }
  return mergeConfigs(builtinConfigs, user, log);
}

export function mergeConfigs(builtins: ServerConfig[], user: Record<string, UserServerConfig>, log: (line: string) => void): ServerConfig[] {
  const byId = new Map(builtins.map((c) => [c.id, c]));
  for (const [id, u] of Object.entries(user)) {
    if (!u || typeof u !== 'object') continue;
    if (u.disabled || (Array.isArray(u.command) && u.command.length === 0)) {
      byId.delete(id);
      continue;
    }
    const base = byId.get(id);
    if (!base && !(Array.isArray(u.command) && Array.isArray(u.extensions))) {
      log(`lsp: config "${id}" needs "command" and "extensions"; ignored`);
      continue;
    }
    const commands = Array.isArray(u.command) ? [u.command.map(String)] : base!.commands;
    const merged: ServerConfig = {
      id,
      name: u.name ?? (Array.isArray(u.command) ? path.basename(u.command[0]) : base!.name),
      commands,
      extensions: (u.extensions ?? base?.extensions ?? []).map(normalizeExtension),
      filenames: u.filenames ?? base?.filenames ?? [],
      languageIds: { ...(base?.languageIds ?? {}), ...(u.languageIds ?? {}) },
      initializationOptions: u.initializationOptions ?? base?.initializationOptions,
      settings: u.settings ?? base?.settings,
      installHint: Array.isArray(u.command) ? undefined : base?.installHint,
      settleAfterOpenMs: base?.settleAfterOpenMs,
      errorHint: base?.errorHint,
    };
    byId.set(id, merged);
  }
  return [...byId.values()];
}

function normalizeExtension(ext: string): string {
  const lower = String(ext).toLowerCase();
  return lower.startsWith('.') ? lower : `.${lower}`;
}

export interface LanguageMatch {
  config: ServerConfig;
  /** LSP languageId for didOpen. */
  languageId: string;
}

export function matchLanguage(configs: ServerConfig[], absPath: string): LanguageMatch | null {
  const base = path.basename(absPath);
  for (const config of configs) {
    if (config.filenames.includes(base)) return { config, languageId: config.languageIds[base] ?? config.id };
  }
  const ext = path.extname(base).toLowerCase();
  if (!ext) return null;
  for (const config of configs) {
    if (config.extensions.includes(ext)) return { config, languageId: config.languageIds[ext] ?? config.id };
  }
  return null;
}

export type ResolvedCommand = { ok: true; command: string; args: string[] } | { ok: false; message: string };

/**
 * Resolve the first candidate command whose binary exists: absolute/relative paths as is, bare names via PATH,
 * then well-known install dirs (GOPATH/bin, ~/go/bin, ~/.cargo/bin, ~/.local/bin, Homebrew).
 */
export async function resolveCommand(config: ServerConfig, cwd: string): Promise<ResolvedCommand> {
  for (const [bin, ...args] of config.commands) {
    if (!bin) continue;
    const found = await findBinary(bin, cwd);
    if (found) return { ok: true, command: found, args };
  }
  const tried = config.commands.map((c) => c[0]).filter(Boolean).join(', ');
  const configHint = `set "lsp.${config.id}.command" in ~/.gutter/config.json`;
  const hint = config.installHint ? `: ${config.installHint}, or ${configHint}` : ` -- install it, or ${configHint}`;
  return { ok: false, message: `${tried || config.name} not found${hint}` };
}

async function findBinary(bin: string, cwd: string): Promise<string | null> {
  if (bin.includes('/')) {
    const abs = path.resolve(cwd, bin.startsWith('~/') ? path.join(homedir(), bin.slice(2)) : bin);
    return isExecutable(abs) ? abs : null;
  }
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, bin);
    if (isExecutable(candidate)) return candidate;
  }
  for (const dir of await fallbackDirs()) {
    const candidate = path.join(dir, bin);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function isExecutable(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

let fallbackDirsPromise: Promise<string[]> | null = null;

function fallbackDirs(): Promise<string[]> {
  fallbackDirsPromise ??= (async () => {
    const home = homedir();
    const dirs: string[] = [];
    const gopath = await goEnv('GOPATH');
    if (gopath) for (const p of gopath.split(path.delimiter)) if (p) dirs.push(path.join(p, 'bin'));
    dirs.push(path.join(home, 'go', 'bin'), path.join(home, '.cargo', 'bin'), path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin');
    return [...new Set(dirs)];
  })();
  return fallbackDirsPromise;
}

function goEnv(name: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile('go', ['env', name], { timeout: 5000 }, (err, stdout) => resolve(err ? null : stdout.trim() || null));
    } catch {
      resolve(null);
    }
  });
}
