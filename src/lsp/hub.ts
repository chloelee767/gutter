// LspHub: routes LspRequests from the web client to per-(head root, server config) language servers.

import { realpathSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { GutterError, type LspHub } from '../core/contracts.js';
import type { LspFiles, LspRequest, LspResponse, LspStatus } from '../shared/types.js';
import { Allowlist } from './allowlist.js';
import { loadConfigs, matchLanguage, type ServerConfig } from './configs.js';
import { LspServer, type HubLogger } from './server.js';
import { isUnder, pathToUri, realpathOfNearest, uriToPath, visitUris } from './uris.js';

export interface LspHubOptions {
  home: string;
  log?: (line: string) => void;
  /** Stop a server after this long without requests (default 30 min). It restarts on the next request. */
  idleTimeoutMs?: number;
  /** Default request timeout (30s); references / implementation / workspace symbol / incoming calls use `longRequestTimeoutMs` (60s). */
  requestTimeoutMs?: number;
  longRequestTimeoutMs?: number;
}

const documentMethods = new Set([
  'textDocument/hover',
  'textDocument/definition',
  'textDocument/declaration',
  'textDocument/typeDefinition',
  'textDocument/implementation',
  'textDocument/references',
  'textDocument/documentHighlight',
  'textDocument/documentSymbol',
  'textDocument/semanticTokens/full',
  'textDocument/semanticTokens/range',
  'textDocument/signatureHelp',
  'textDocument/foldingRange',
  'textDocument/prepareCallHierarchy',
  'textDocument/codeLens',
]);
const callHierarchyMethods = new Set(['callHierarchy/incomingCalls', 'callHierarchy/outgoingCalls']);
const clientBufferMethods = new Set(['gutter/didChange', 'gutter/didSave', 'gutter/didClose']);
const longMethods = new Set(['textDocument/references', 'textDocument/implementation', 'workspace/symbol', 'callHierarchy/incomingCalls']);
/** Results of these never contain location URIs; skip walking them (semantic tokens can be large). */
const noUriMethods = new Set([
  'textDocument/hover',
  'textDocument/documentHighlight',
  'textDocument/semanticTokens/full',
  'textDocument/semanticTokens/range',
  'textDocument/signatureHelp',
  'textDocument/foldingRange',
  'textDocument/codeLens',
]);

export const allowedMethods: ReadonlySet<string> = new Set([...documentMethods, ...callHierarchyMethods, ...clientBufferMethods, 'workspace/symbol']);

const MAX_WORKSPACE_SYMBOLS = 500;
const FILES_CHANGED_DELAY_MS = 50;
const STAT_CONCURRENCY = 64;
const RECENT_BIRTH_MS = 10_000;

const FileChange = { Created: 1, Changed: 2, Deleted: 3 } as const;

interface RequestContext {
  reviewId: string;
  headRoot: string;
  allowRead: (absPath: string) => boolean;
}

export function createLspHub(opts: LspHubOptions): LspHub {
  return new Hub(opts);
}

class Hub implements LspHub {
  private readonly configs: ServerConfig[];
  private readonly servers = new Map<string, LspServer>(); // `${root}\0${configId}`
  private readonly realRoots = new Map<string, string>();
  private readonly allowlist = new Allowlist();
  private readonly listeners = new Set<(status: LspStatus) => void>();
  private readonly pendingChanges = new Map<string, Set<string>>();
  private readonly flushTimers = new Map<string, NodeJS.Timeout>();
  private readonly log: HubLogger;
  private readonly idleTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly longRequestTimeoutMs: number;
  private shuttingDown = false;

  constructor(opts: LspHubOptions) {
    const sink = opts.log ?? (() => {});
    const traffic = process.env.GUTTER_LSP_LOG === '1';
    this.log = {
      traffic,
      info: (line) => safe(() => sink(line)),
      debug: traffic ? (line) => safe(() => sink(line)) : () => {},
    };
    this.configs = loadConfigs(opts.home, this.log.info);
    this.idleTimeoutMs = opts.idleTimeoutMs ?? 30 * 60_000;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 30_000;
    this.longRequestTimeoutMs = opts.longRequestTimeoutMs ?? 60_000;
  }

  async request(ctx: RequestContext, req: LspRequest): Promise<LspResponse> {
    const method = req?.method;
    if (typeof method !== 'string' || !allowedMethods.has(method)) throw new GutterError('INVALID', `LSP method not allowed: ${String(method)}`);
    if (this.shuttingDown) return { result: null, unavailable: { state: 'stopped', message: 'gutter is shutting down' } };
    const root = path.resolve(ctx.headRoot);
    const timeoutMs = longMethods.has(method) ? this.longRequestTimeoutMs : this.requestTimeoutMs;
    if (method === 'workspace/symbol') return this.workspaceSymbol(ctx, root, req, timeoutMs);

    const params = (req.params ?? {}) as Record<string, any>;
    const uriHolder: Record<string, any> | undefined = callHierarchyMethods.has(method)
      ? params.item
      : clientBufferMethods.has(method)
        ? params
        : params.textDocument;
    const uri = uriHolder?.uri;
    if (typeof uri !== 'string') throw new GutterError('INVALID', `${method}: missing ${callHierarchyMethods.has(method) ? 'item' : 'textDocument'}.uri`);
    const absPath = this.resolveTarget(ctx, root, uri);
    const match = matchLanguage(this.configs, absPath);

    if (clientBufferMethods.has(method)) {
      if (!match) return { result: null };
      const server = this.getServer(root, match.config);
      if (method === 'gutter/didClose') {
        await server.clientClose(absPath);
        return { result: null };
      }
      if (typeof params.text !== 'string') throw new GutterError('INVALID', `${method}: missing text`);
      if (method === 'gutter/didChange') await server.clientChange(absPath, match.languageId, params.text);
      else await server.clientSave(absPath, match.languageId, params.text);
      return { result: null };
    }

    if (!match) {
      return { result: null, unavailable: { state: 'unavailable', message: `No language server configured for ${path.extname(absPath) || path.basename(absPath)} files` } };
    }
    const server = this.getServer(root, match.config);
    const canonicalUri = pathToUri(absPath);
    const forwarded = canonicalUri === uri ? params : withUri(method, params, canonicalUri);
    const response = await server.request(method, forwarded, { doc: { path: absPath, languageId: match.languageId }, timeoutMs });
    if (response.result !== null && !noUriMethods.has(method)) this.recordUris(ctx.reviewId, root, response.result);
    return response;
  }

  private async workspaceSymbol(ctx: RequestContext, root: string, req: LspRequest, timeoutMs: number): Promise<LspResponse> {
    const params = req.params ?? { query: '' };
    let servers: LspServer[];
    if (req.languageId) {
      const config = this.configForLanguage(req.languageId);
      if (!config) return { result: [], unavailable: { state: 'unavailable', message: `No language server configured for ${req.languageId}` } };
      servers = [this.getServer(root, config)];
    } else {
      servers = this.serversOf(root).filter((s) => !['unavailable', 'error'].includes(s.getStatus().state));
      if (servers.length === 0) return { result: [], unavailable: { state: 'stopped', message: 'No language server is running for this review yet' } };
    }
    const responses = await Promise.all(servers.map((s) => s.request('workspace/symbol', params, { timeoutMs })));
    const merged: unknown[] = [];
    for (const r of responses) {
      if (!Array.isArray(r.result)) continue;
      for (const item of r.result) {
        if (merged.length >= MAX_WORKSPACE_SYMBOLS) break;
        merged.push(item);
      }
    }
    this.recordUris(ctx.reviewId, root, merged);
    const failed = responses.filter((r) => r.unavailable);
    if (failed.length === responses.length && failed.length > 0) return { result: merged, unavailable: failed[0].unavailable };
    return { result: merged };
  }

  /** Validate a request URI: under the head root, or readable per the caller / LSP allowlist. Returns its abs path. */
  private resolveTarget(ctx: RequestContext, root: string, uri: string): string {
    let absPath = uriToPath(uri);
    if (!absPath) throw new GutterError('INVALID', `Not a file URI: ${uri}`);
    const realRoot = this.realRoot(root);
    if (realRoot !== root && isUnder(realRoot, absPath) && !isUnder(root, absPath)) absPath = path.join(root, path.relative(realRoot, absPath));
    // A symlink under the root may point anywhere: the server would read (and answer about) its target.
    if (isUnder(root, absPath) && isUnder(realRoot, realpathOfNearest(absPath))) return absPath;
    if (this.allowlist.has(ctx.reviewId, absPath) || ctx.allowRead(absPath)) return absPath;
    throw new GutterError('INVALID', `${absPath} is outside the review's head root`);
  }

  /** Normalize result URIs (realpath of the root -> root, canonical encoding) and allowlist their paths. */
  private recordUris(reviewId: string, root: string, result: unknown): void {
    const realRoot = this.realRoot(root);
    visitUris(result, (uri) => {
      let absPath = uriToPath(uri);
      if (!absPath) return;
      if (realRoot !== root && isUnder(realRoot, absPath)) absPath = path.join(root, path.relative(realRoot, absPath));
      this.allowlist.add(reviewId, absPath);
      return pathToUri(absPath);
    });
  }

  private realRoot(root: string): string {
    let real = this.realRoots.get(root);
    if (real === undefined) {
      try {
        real = realpathSync(root);
        this.realRoots.set(root, real);
      } catch {
        return root; // not created yet (managed worktree)
      }
    }
    return real;
  }

  private configForLanguage(languageId: string): ServerConfig | undefined {
    return this.configs.find((c) => c.id === languageId) ?? this.configs.find((c) => Object.values(c.languageIds).includes(languageId));
  }

  private getServer(root: string, config: ServerConfig): LspServer {
    const key = `${root}\0${config.id}`;
    let server = this.servers.get(key);
    if (!server) {
      server = new LspServer({ root, config, idleTimeoutMs: this.idleTimeoutMs, log: this.log, onStatus: (s) => this.emit(s) });
      this.servers.set(key, server);
    }
    return server;
  }

  private serversOf(root: string): LspServer[] {
    return [...this.servers.values()].filter((s) => s.root === root);
  }

  private emit(status: LspStatus): void {
    for (const listener of this.listeners) safe(() => listener(status));
  }

  warm(headRoot: string, languageIds: string[]): void {
    if (this.shuttingDown) return;
    const root = path.resolve(headRoot);
    for (const id of new Set(languageIds)) {
      const config = this.configForLanguage(id);
      if (!config) continue;
      this.getServer(root, config)
        .ensureRunning()
        .catch((err) => this.log.info(`lsp: warm ${config.id} failed: ${(err as Error).message}`));
    }
  }

  status(headRoot: string): LspStatus[] {
    return this.serversOf(path.resolve(headRoot)).map((s) => s.getStatus());
  }

  onStatus(listener: (status: LspStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  filesChanged(headRoot: string, absPaths: string[]): void {
    const root = path.resolve(headRoot);
    if (this.serversOf(root).length === 0) return;
    let pending = this.pendingChanges.get(root);
    if (!pending) {
      pending = new Set();
      this.pendingChanges.set(root, pending);
    }
    for (const p of absPaths) pending.add(path.resolve(root, p));
    if (this.flushTimers.has(root)) return;
    const timer = setTimeout(() => {
      this.flushTimers.delete(root);
      const paths = [...(this.pendingChanges.get(root) ?? [])];
      this.pendingChanges.delete(root);
      this.flushChanges(root, paths).catch((err) => this.log.info(`lsp: filesChanged failed: ${(err as Error).message}`));
    }, FILES_CHANGED_DELAY_MS);
    timer.unref();
    this.flushTimers.set(root, timer);
  }

  private async flushChanges(root: string, paths: string[]): Promise<void> {
    const servers = this.serversOf(root).filter((s) => s.isRunning());
    if (servers.length === 0 || paths.length === 0) return;
    const now = Date.now();
    const changes: { path: string; type: 1 | 2 | 3 }[] = new Array(paths.length);
    let next = 0;
    const worker = async () => {
      while (next < paths.length) {
        const i = next++;
        const p = paths[i];
        try {
          const st = await stat(p);
          const known = servers.some((s) => s.hasDoc(p));
          const recentlyBorn = st.birthtimeMs > 0 && now - st.birthtimeMs < RECENT_BIRTH_MS;
          changes[i] = { path: p, type: !known && recentlyBorn ? FileChange.Created : FileChange.Changed };
        } catch {
          changes[i] = { path: p, type: FileChange.Deleted };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(STAT_CONCURRENCY, paths.length) }, worker));
    await Promise.all(servers.map((s) => s.filesChanged(changes)));
  }

  isAllowed(reviewId: string, absPath: string): boolean {
    return this.allowlist.has(reviewId, path.resolve(absPath));
  }

  languageFor(absPath: string): string | null {
    return matchLanguage(this.configs, absPath)?.config.id ?? null;
  }

  lspFiles(): LspFiles {
    return {
      filenames: [...new Set(this.configs.flatMap((c) => c.filenames))],
      extensions: [...new Set(this.configs.flatMap((c) => c.extensions))],
    };
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const timer of this.flushTimers.values()) clearTimeout(timer);
    this.flushTimers.clear();
    await Promise.all([...this.servers.values()].map((s) => s.stop('shutdown').catch(() => {})));
  }
}

function withUri(method: string, params: Record<string, any>, uri: string): Record<string, any> {
  if (callHierarchyMethods.has(method)) return { ...params, item: { ...params.item, uri } };
  return { ...params, textDocument: { ...params.textDocument, uri } };
}

function safe(fn: () => void): void {
  try {
    fn();
  } catch {
    // listeners / loggers must not break the hub
  }
}
