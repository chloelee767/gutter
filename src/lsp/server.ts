// One language server (process + lifecycle + document sync) for a (head root, server config) pair.

import { spawn, type ChildProcess } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  CancellationTokenSource,
  createMessageConnection,
  ResponseError,
  StreamMessageReader,
  StreamMessageWriter,
  type MessageConnection,
} from 'vscode-jsonrpc/node';
import type {
  FileChangeType,
  FileEvent,
  InitializeParams,
  InitializeResult,

  RegistrationParams,
  ServerCapabilities,
  UnregistrationParams,
  WorkDoneProgressBegin,
  WorkDoneProgressReport,
} from 'vscode-languageserver-protocol/node';
import type { LspResponse, LspState, LspStatus } from '../shared/types.js';
import { clientCapabilities } from './capabilities.js';
import { resolveCommand, type ServerConfig } from './configs.js';
import { globToRegExp } from './glob.js';
import { isUnder, pathToUri, uriToPath } from './uris.js';

export interface HubLogger {
  info(line: string): void;
  debug(line: string): void;
  /** GUTTER_LSP_LOG=1: per-message traffic summaries. */
  readonly traffic: boolean;
}

export interface LspServerOptions {
  root: string;
  config: ServerConfig;
  idleTimeoutMs: number;
  log: HubLogger;
  onStatus: (status: LspStatus) => void;
}

export const MAX_DOC_BYTES = 20 * 1024 * 1024;
const MAX_OPEN_DOCS = 300;
const MAX_OPEN_CHARS = 256 * 1024 * 1024; // keep the most recent doc open even if it alone exceeds this
const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 5 * 60_000;
const READY_GRACE_MS = 300;
const INIT_TIMEOUT_MS = 60_000;
const STATUS_THROTTLE_MS = 250;
const STDERR_TAIL_BYTES = 4096;
const UNAVAILABLE_RECHECK_MS = 30_000;
const ContentModified = -32801;
const RequestCancelled = -32800;

interface Progress {
  title: string;
  message?: string;
  percentage?: number;
}

interface WatchMatcher {
  base: string | null;
  regex: RegExp;
  kind: number; // WatchKind bitmask: Create=1 Change=2 Delete=4
}

/** One OS process lifetime. */
interface Proc {
  child: ChildProcess;
  conn: MessageConnection;
  ready: Promise<void>;
  initialized: boolean;
  capabilities: ServerCapabilities | null;
  progress: Map<string | number, Progress>;
  progressListeners: Set<() => void>;
  lastOpenAt: number;
  watchers: Map<string, WatchMatcher[]>;
  stderrTail: string;
  exited: boolean;
  stopping: boolean;
  exitPromise: Promise<void>;
  /** Why gutter killed it (shown instead of "killed by SIGKILL"). */
  killReason: string | null;
}

interface Doc {
  path: string;
  uri: string;
  languageId: string;
  text: string;
  version: number;
  dirty: boolean; // unsaved client buffer: disk changes must not overwrite it
  mtimeMs: number;
  size: number;
  openIn: Proc | null;
  pendingChange: boolean; // text differs from what the server last saw
}

class DocTooLarge extends Error {}

export interface RequestOptions {
  /** Document to ensure is opened before the request. */
  doc?: { path: string; languageId: string };
  timeoutMs: number;
}

export class LspServer {
  readonly root: string;
  readonly config: ServerConfig;
  private status: LspStatus;
  private proc: Proc | null = null;
  private starting: Promise<Proc | null> | null = null;
  private stopping: Promise<void> | null = null;
  private readonly docs = new Map<string, Doc>(); // LRU order: oldest first
  private readonly opening = new Map<string, Promise<Doc>>();
  private crashes: number[] = [];
  private lastUsed = Date.now();
  private idleTimer: NodeJS.Timeout | null = null;
  private statusTimer: NodeJS.Timeout | null = null;
  private lastStatusEmit = 0;
  private lastStatusJson = '';
  private unavailableAt = 0;
  private disposed = false;

  constructor(private readonly opts: LspServerOptions) {
    this.root = opts.root;
    this.config = opts.config;
    this.status = {
      languageId: opts.config.id,
      serverName: opts.config.name,
      root: opts.root,
      state: 'stopped',
      message: null,
      semanticTokensLegend: null,
    };
  }

  getStatus(): LspStatus {
    return { ...this.status };
  }

  isRunning(): boolean {
    return this.proc !== null && !this.proc.exited;
  }

  hasDoc(absPath: string): boolean {
    return this.docs.has(absPath);
  }

  /** Start the process if needed. Returns null when the server cannot run (unavailable / error). */
  ensureRunning(): Promise<Proc | null> {
    if (this.stopping) return this.stopping.then(() => this.ensureRunning());
    if (this.proc && !this.proc.exited) return Promise.resolve(this.proc);
    if (this.starting) return this.starting;
    if (this.disposed) return Promise.resolve(null);
    if (this.status.state === 'error' && Date.now() - (this.crashes.at(-1) ?? 0) < RESTART_WINDOW_MS) return Promise.resolve(null);
    if (this.status.state === 'unavailable' && Date.now() - this.unavailableAt < UNAVAILABLE_RECHECK_MS) return Promise.resolve(null);
    this.starting = this.spawnProcess().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  async request(method: string, params: unknown, opts: RequestOptions): Promise<LspResponse> {
    this.touch();
    const started = performance.now();
    const requestStart = Date.now();
    const deadline = requestStart + opts.timeoutMs;
    const proc = await this.ensureRunning();
    if (!proc) return this.unavailable();
    try {
      await withDeadline(proc.ready, deadline);
    } catch (err) {
      if (err instanceof DeadlineError) return this.timeoutResponse(method, opts.timeoutMs);
      return this.unavailable();
    }
    if (opts.doc) {
      try {
        await this.ensureOpen(proc, opts.doc.path, opts.doc.languageId);
      } catch (err) {
        if (err instanceof DocTooLarge) return { result: null, unavailable: { state: this.status.state, message: err.message } };
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') return { result: null, unavailable: { state: this.status.state, message: `File not found: ${opts.doc.path}` } };
        return { result: null, unavailable: { state: this.status.state, message: `Could not open ${opts.doc.path}: ${(err as Error).message}` } };
      }
    }
    const settleMs = this.config.settleAfterOpenMs;
    if (settleMs !== undefined && (proc.lastOpenAt >= requestStart || proc.progress.size > 0)) {
      await waitForSettle(proc, settleMs, deadline);
    }
    let response = await this.send(proc, method, params, deadline, opts.timeoutMs);
    if (response === ContentModified) response = await this.send(proc, method, params, deadline, opts.timeoutMs);
    if (response === ContentModified) response = { result: null, unavailable: { state: this.status.state, message: `${this.config.name}: content modified, try again` } };
    const hint = response.unavailable && opts.doc ? this.config.errorHint?.(response.unavailable.message, this.docs.get(opts.doc.path)?.text ?? '') : null;
    if (hint) response.unavailable!.message += ` -- ${hint}`;
    if (this.opts.log.traffic) {
      const size = JSON.stringify(response.result ?? null).length;
      this.opts.log.debug(`lsp ${this.config.name} ${method} ${(performance.now() - started).toFixed(1)}ms res=${size}B${response.unavailable ? ` unavailable: ${response.unavailable.message}` : ''}`);
    }
    return response;
  }

  private async send(proc: Proc, method: string, params: unknown, deadline: number, timeoutMs: number): Promise<LspResponse | typeof ContentModified> {
    const cts = new CancellationTokenSource();
    const pending = proc.conn.sendRequest<unknown>(method, params, cts.token);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), Math.max(0, deadline - Date.now()));
    });
    try {
      const result = await Promise.race([pending, timeout]);
      if (result === 'timeout') {
        cts.cancel(); // sends $/cancelRequest
        pending.catch(() => {});
        return this.timeoutResponse(method, timeoutMs);
      }
      return { result: result ?? null };
    } catch (err) {
      if (err instanceof ResponseError) {
        if (err.code === ContentModified) return ContentModified;
        if (err.code === RequestCancelled) return { result: null, unavailable: { state: this.status.state, message: `${this.config.name}: request cancelled` } };
        return { result: null, unavailable: { state: this.status.state, message: `${this.config.name}: ${err.message}` } };
      }
      if (proc.exited || proc.stopping) return { result: null, unavailable: { state: this.status.state, message: `${this.config.name} exited; ${this.status.state === 'error' ? 'not restarting' : 'restarting'}` } };
      return { result: null, unavailable: { state: this.status.state, message: `${this.config.name}: ${(err as Error).message}` } };
    } finally {
      clearTimeout(timer);
      cts.dispose();
    }
  }

  private timeoutResponse(method: string, timeoutMs: number): LspResponse {
    const progress = this.status.state === 'indexing' && this.status.message ? ` (${this.status.message})` : '';
    return {
      result: null,
      unavailable: { state: this.status.state, message: `${this.config.name}: ${method} timed out after ${Math.round(timeoutMs / 1000)}s${progress}` },
    };
  }

  private unavailable(): LspResponse {
    const { state, message } = this.status;
    return { result: null, unavailable: { state, message: message ?? `${this.config.name} is ${state}` } };
  }

  // ---------- client buffers (gutter/didChange, didSave, didClose) ----------

  async clientChange(absPath: string, languageId: string, text: string): Promise<void> {
    this.touch();
    const doc = this.upsertDoc(absPath, languageId, text);
    doc.dirty = true;
    const proc = await this.ensureRunning();
    if (proc?.initialized) this.sync(proc, doc);
  }

  async clientSave(absPath: string, languageId: string, text: string): Promise<void> {
    this.touch();
    const doc = this.upsertDoc(absPath, languageId, text);
    doc.dirty = false;
    doc.mtimeMs = -1; // force a disk re-check on next use
    const proc = await this.ensureRunning();
    if (!proc?.initialized) return;
    this.sync(proc, doc);
    if (hasSaveSupport(proc.capabilities)) {
      const includeText = saveIncludesText(proc.capabilities);
      notify(proc, 'textDocument/didSave', { textDocument: { uri: doc.uri }, ...(includeText ? { text: doc.text } : {}) });
    }
  }

  async clientClose(absPath: string): Promise<void> {
    this.touch();
    const doc = this.docs.get(absPath);
    if (!doc) return;
    doc.dirty = false;
    try {
      await this.refreshFromDisk(doc, true);
    } catch {
      this.closeDoc(doc); // gone from disk (or too large now)
    }
  }

  private upsertDoc(absPath: string, languageId: string, text: string): Doc {
    let doc = this.docs.get(absPath);
    if (!doc) {
      doc = { path: absPath, uri: pathToUri(absPath), languageId, text, version: 0, dirty: false, mtimeMs: -1, size: -1, openIn: null, pendingChange: false };
    } else if (doc.text !== text) {
      doc.text = text;
      doc.version++;
      doc.pendingChange = true;
    }
    this.touchDoc(doc);
    return doc;
  }

  /** Make the server's view of `doc` match `doc.text`. */
  private sync(proc: Proc, doc: Doc): void {
    if (doc.openIn !== proc) {
      doc.version++;
      notify(proc, 'textDocument/didOpen', { textDocument: { uri: doc.uri, languageId: doc.languageId, version: doc.version, text: doc.text } });
      proc.lastOpenAt = Date.now();
      doc.openIn = proc;
      doc.pendingChange = false;
      this.evict(proc);
    } else if (doc.pendingChange) {
      notify(proc, 'textDocument/didChange', { textDocument: { uri: doc.uri, version: doc.version }, contentChanges: [{ text: doc.text }] });
      doc.pendingChange = false;
    }
  }

  // ---------- documents ----------

  private touchDoc(doc: Doc): void {
    this.docs.delete(doc.path);
    this.docs.set(doc.path, doc);
  }

  private async ensureOpen(proc: Proc, absPath: string, languageId: string): Promise<Doc> {
    const existing = this.docs.get(absPath);
    if (existing) {
      this.touchDoc(existing);
      if (!existing.dirty) await this.refreshFromDisk(existing, false).catch(() => {});
      this.sync(proc, existing);
      return existing;
    }
    let pending = this.opening.get(absPath);
    if (!pending) {
      pending = (async () => {
        const { text, mtimeMs, size } = await readDoc(absPath);
        const raced = this.docs.get(absPath); // a client buffer may have arrived meanwhile
        if (raced) return raced;
        const doc: Doc = { path: absPath, uri: pathToUri(absPath), languageId, text, version: 0, dirty: false, mtimeMs, size, openIn: null, pendingChange: false };
        this.docs.set(absPath, doc);
        return doc;
      })().finally(() => this.opening.delete(absPath));
      this.opening.set(absPath, pending);
    }
    const doc = await pending;
    if (!proc.exited) this.sync(proc, doc);
    return doc;
  }

  /** Re-read a non-dirty doc from disk if it changed (cheap stat when it did not). Throws if the file is gone. */
  private async refreshFromDisk(doc: Doc, force: boolean): Promise<void> {
    const st = await stat(doc.path);
    if (!force && st.mtimeMs === doc.mtimeMs && st.size === doc.size) return;
    if (st.size > MAX_DOC_BYTES) throw new DocTooLarge(`${path.basename(doc.path)} is too large for the language server (> 20MB)`);
    const text = await readFile(doc.path, 'utf8');
    if (doc.dirty) return; // a client buffer arrived while reading
    doc.mtimeMs = st.mtimeMs;
    doc.size = st.size;
    if (text === doc.text) return;
    doc.text = text;
    doc.version++;
    doc.pendingChange = true;
    const proc = this.proc;
    if (proc?.initialized && doc.openIn === proc) this.sync(proc, doc);
  }

  private closeDoc(doc: Doc): void {
    this.docs.delete(doc.path);
    const proc = this.proc;
    if (proc && doc.openIn === proc && !proc.exited) notify(proc, 'textDocument/didClose', { textDocument: { uri: doc.uri } });
  }

  private evict(proc: Proc): void {
    let totalChars = 0;
    for (const doc of this.docs.values()) totalChars += doc.text.length;
    if (this.docs.size <= MAX_OPEN_DOCS && totalChars <= MAX_OPEN_CHARS) return;
    for (const doc of [...this.docs.values()].slice(0, -1)) {
      if (this.docs.size <= MAX_OPEN_DOCS && totalChars <= MAX_OPEN_CHARS) break;
      if (doc.dirty) continue;
      this.docs.delete(doc.path);
      totalChars -= doc.text.length;
      if (doc.openIn === proc) notify(proc, 'textDocument/didClose', { textDocument: { uri: doc.uri } });
    }
  }

  // ---------- disk changes ----------

  /** `changes` are already classified (Created/Changed/Deleted) by the hub. */
  async filesChanged(changes: { path: string; type: FileChangeType }[]): Promise<void> {
    for (const { path: p } of changes) {
      const doc = this.docs.get(p);
      if (!doc || doc.dirty) continue;
      try {
        await this.refreshFromDisk(doc, false);
      } catch {
        this.closeDoc(doc);
      }
    }
    const proc = this.proc;
    if (!proc || !proc.initialized || proc.exited || proc.watchers.size === 0) return;
    const matchers = [...proc.watchers.values()].flat();
    const relevant: FileEvent[] = changes
      .filter((change) => matchesWatchers(matchers, change.path, change.type, this.root))
      .map((change) => ({ uri: pathToUri(change.path), type: change.type }));
    if (relevant.length === 0) return;
    notify(proc, 'workspace/didChangeWatchedFiles', { changes: relevant });
    this.opts.log.debug(`lsp ${this.config.name} didChangeWatchedFiles ${relevant.length} changes`);
  }

  // ---------- process lifecycle ----------

  private async spawnProcess(): Promise<Proc | null> {
    this.setState('starting', null);
    const resolved = await resolveCommand(this.config, this.root);
    if (this.disposed) return null;
    if (!resolved.ok) {
      this.unavailableAt = Date.now();
      this.setState('unavailable', resolved.message);
      return null;
    }
    let child: ChildProcess;
    try {
      child = spawn(resolved.command, resolved.args, {
        cwd: this.root,
        // PWD lets Go (and others) report paths under the root as given, not its realpath.
        env: { ...process.env, PWD: this.root },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      this.setState('error', `${this.config.name}: failed to start: ${(err as Error).message}`);
      return null;
    }
    this.opts.log.info(`lsp: started ${resolved.command} ${resolved.args.join(' ')} (pid ${child.pid}) in ${this.root}`);

    let resolveExit!: () => void;
    const exitPromise = new Promise<void>((resolve) => (resolveExit = resolve));
    const conn = createMessageConnection(new StreamMessageReader(child.stdout!), new StreamMessageWriter(child.stdin!));
    const proc: Proc = {
      child,
      conn,
      ready: Promise.resolve(),
      initialized: false,
      capabilities: null,
      progress: new Map(),
      progressListeners: new Set(),
      lastOpenAt: 0,
      watchers: new Map(),
      stderrTail: '',
      exited: false,
      stopping: false,
      exitPromise,
      killReason: null,
    };

    const onGone = (description: string) => {
      if (proc.exited) return;
      proc.exited = true;
      resolveExit();
      this.onExit(proc, description);
    };
    child.on('error', (err) => onGone(`failed: ${err.message}`));
    child.on('exit', (code, signal) => onGone(proc.killReason ?? (signal ? `killed by ${signal}` : `exited with code ${code}`)));
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.on('error', () => {}); // EPIPE etc.: 'exit' follows
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      proc.stderrTail = (proc.stderrTail + chunk).slice(-STDERR_TAIL_BYTES);
      if (this.opts.log.traffic) this.opts.log.debug(`lsp ${this.config.name} stderr: ${chunk.trimEnd()}`);
    });

    this.registerHandlers(proc);
    conn.onError(([err]) => {
      // Malformed output or a broken pipe: the stream cannot be trusted any more; treat as a crash.
      this.opts.log.info(`lsp ${this.config.name}: connection error: ${err?.message}`);
      if (proc.exited || proc.stopping) return;
      proc.killReason ??= `wrote invalid LSP output to stdout (${err?.message ?? 'unknown error'})`;
      proc.child.kill('SIGKILL');
    });
    conn.onClose(() => {
      if (!proc.exited && !proc.stopping) proc.child.kill('SIGKILL'); // stream closed: process is unusable
    });
    try {
      conn.listen();
    } catch (err) {
      this.opts.log.info(`lsp ${this.config.name}: listen failed: ${(err as Error).message}`);
    }
    this.proc = proc;
    proc.ready = this.initialize(proc);
    proc.ready.catch(() => {});
    this.armIdleTimer();
    return proc;
  }

  private async initialize(proc: Proc): Promise<void> {
    const params: InitializeParams = {
      processId: process.pid,
      clientInfo: { name: 'gutter', version: '0.1.0' },
      locale: 'en',
      rootPath: this.root,
      rootUri: pathToUri(this.root),
      workspaceFolders: [{ uri: pathToUri(this.root), name: path.basename(this.root) }],
      capabilities: clientCapabilities,
      initializationOptions: this.config.initializationOptions,
      trace: 'off',
    };
    let result: InitializeResult;
    try {
      result = await withDeadline(proc.conn.sendRequest<InitializeResult>('initialize', params), Date.now() + INIT_TIMEOUT_MS);
    } catch (err) {
      if (proc.exited) throw err; // onExit handles restarts
      const reason = err instanceof DeadlineError ? 'initialize timed out' : `initialize failed: ${(err as Error).message}`;
      this.crashes.push(Date.now());
      this.setState('error', `${this.config.name}: ${reason}${tail(proc.stderrTail)}`);
      proc.stopping = true;
      proc.child.kill('SIGKILL');
      throw err;
    }
    if (proc.exited) throw new Error(`${this.config.name} exited during initialize`);
    proc.capabilities = result.capabilities ?? {};
    const legend = proc.capabilities.semanticTokensProvider?.legend;
    this.status.semanticTokensLegend = legend ? { tokenTypes: [...legend.tokenTypes], tokenModifiers: [...legend.tokenModifiers] } : null;
    notify(proc, 'initialized', {});
    proc.initialized = true;
    for (const doc of this.docs.values()) if (doc.dirty) this.sync(proc, doc);
    if (proc.progress.size > 0) this.updateProgressState(proc, true);
    else {
      this.emitStatus(true); // legend
      setTimeout(() => {
        if (this.proc === proc && (this.status.state === 'starting' || this.status.state === 'indexing')) this.updateProgressState(proc, true);
      }, READY_GRACE_MS).unref();
    }
  }

  private registerHandlers(proc: Proc): void {
    const { conn } = proc;
    conn.onRequest('workspace/configuration', (params: { items?: { section?: string }[] }) =>
      (params?.items ?? []).map((item) => lookupSection(this.config.settings, item.section)),
    );
    conn.onRequest('client/registerCapability', (params: RegistrationParams) => {
      for (const reg of params?.registrations ?? []) {
        if (reg.method !== 'workspace/didChangeWatchedFiles') continue;
        proc.watchers.set(reg.id, compileWatchers(reg.registerOptions, this.opts.log));
        this.opts.log.debug(`lsp ${this.config.name} registered file watchers: ${JSON.stringify(reg.registerOptions)}`);
      }
      return null;
    });
    conn.onRequest('client/unregisterCapability', (params: UnregistrationParams & { unregistrations?: { id: string }[] }) => {
      for (const unreg of params?.unregisterations ?? params?.unregistrations ?? []) proc.watchers.delete(unreg.id);
      return null;
    });
    conn.onRequest('window/workDoneProgress/create', () => null);
    conn.onRequest('workspace/workspaceFolders', () => [{ uri: pathToUri(this.root), name: path.basename(this.root) }]);
    conn.onRequest('window/showMessageRequest', () => null);
    conn.onRequest('workspace/applyEdit', () => ({ applied: false, failureReason: 'gutter does not apply server edits' }));
    conn.onRequest('window/showDocument', () => ({ success: false }));
    conn.onRequest((method) => {
      if (method.endsWith('/refresh')) return null;
      return new ResponseError(-32601, `gutter does not handle ${method}`);
    });
    conn.onNotification('$/progress', (params: { token: string | number; value: WorkDoneProgressBegin | WorkDoneProgressReport | { kind: 'end' } }) => {
      const value = params?.value;
      if (!value || typeof value !== 'object' || !('kind' in value)) return;
      if (value.kind === 'begin') {
        proc.progress.set(params.token, { title: value.title, message: value.message, percentage: value.percentage });
        this.updateProgressState(proc, true);
      } else if (value.kind === 'report') {
        const p = proc.progress.get(params.token);
        if (!p) return;
        if (value.message !== undefined) p.message = value.message;
        if (value.percentage !== undefined) p.percentage = value.percentage;
        proc.progress.delete(params.token);
        proc.progress.set(params.token, p); // most recently updated last
        this.updateProgressState(proc, false);
      } else if (value.kind === 'end') {
        proc.progress.delete(params.token);
        this.updateProgressState(proc, true);
      }
      for (const listener of [...proc.progressListeners]) listener();
    });
    conn.onNotification('window/logMessage', (params: { type?: number; message?: string }) => {
      this.opts.log.debug(`lsp ${this.config.name} log: ${params?.message ?? ''}`);
    });
    conn.onNotification('window/showMessage', (params: { type?: number; message?: string }) => {
      this.opts.log.debug(`lsp ${this.config.name} message: ${params?.message ?? ''}`);
    });
    conn.onNotification(() => {}); // publishDiagnostics, telemetry, ...
  }

  private updateProgressState(proc: Proc, immediate: boolean): void {
    if (this.proc !== proc || proc.exited || proc.stopping) return;
    if (proc.progress.size > 0) {
      const latest = [...proc.progress.values()].at(-1)!;
      this.setState('indexing', formatProgress(latest), immediate);
    } else if (proc.initialized) {
      this.setState('ready', null, true);
    }
  }

  private onExit(proc: Proc, description: string): void {
    try {
      proc.conn.dispose();
    } catch {
      // already disposed
    }
    if (this.proc === proc) this.proc = null;
    for (const doc of [...this.docs.values()]) {
      if (doc.openIn !== proc) continue;
      if (doc.dirty) doc.openIn = null;
      else this.docs.delete(doc.path);
    }
    if (proc.stopping) {
      this.opts.log.info(`lsp: ${this.config.name} (pid ${proc.child.pid}) stopped`);
      return;
    }
    const now = Date.now();
    this.crashes = this.crashes.filter((t) => now - t < RESTART_WINDOW_MS);
    this.crashes.push(now);
    const message = `${this.config.name} ${description}`;
    this.opts.log.info(`lsp: ${message} (pid ${proc.child.pid})${tail(proc.stderrTail)}`);
    if (this.crashes.length > MAX_RESTARTS) {
      this.setState('error', `${message}; gave up after ${MAX_RESTARTS} restarts in 5 minutes${tail(proc.stderrTail)}`);
      return;
    }
    if (this.disposed) return;
    this.setState('starting', `Restarting after: ${message}`);
    setTimeout(() => void this.ensureRunning(), 250 * this.crashes.length).unref();
  }

  private touch(): void {
    this.lastUsed = Date.now();
  }

  private armIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const remaining = Math.max(0, this.lastUsed + this.opts.idleTimeoutMs - Date.now());
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (!this.isRunning() || this.disposed) return;
      if (Date.now() - this.lastUsed >= this.opts.idleTimeoutMs) void this.stop('idle');
      else this.armIdleTimer();
    }, remaining + 10);
    this.idleTimer.unref();
  }

  stop(reason: 'idle' | 'shutdown'): Promise<void> {
    if (reason === 'shutdown') this.disposed = true;
    this.stopping ??= this.doStop(reason).finally(() => {
      this.stopping = null;
    });
    return this.stopping;
  }

  private async doStop(reason: 'idle' | 'shutdown'): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.statusTimer) clearTimeout(this.statusTimer);
    const proc = this.proc ?? (this.starting ? await this.starting : null);
    if (proc && !proc.exited) {
      proc.stopping = true;
      if (proc.initialized) {
        try {
          await withDeadline(proc.conn.sendRequest('shutdown'), Date.now() + 3000);
          notify(proc, 'exit', undefined);
        } catch {
          // fall through to kill
        }
      }
      if (!(await waitFor(proc.exitPromise, proc.initialized ? 2000 : 0))) {
        proc.child.kill('SIGKILL');
        await waitFor(proc.exitPromise, 2000);
      }
    }
    if (this.proc === proc) this.proc = null;
    if (reason === 'idle') {
      this.setState('stopped', `Stopped after ${Math.round(this.opts.idleTimeoutMs / 60_000)} min idle; restarts on the next request`, true);
    } else if (this.status.state !== 'unavailable' && this.status.state !== 'error') {
      this.setState('stopped', null, true);
    }
  }

  // ---------- status ----------

  private setState(state: LspState, message: string | null, immediate = true): void {
    if (state === 'unavailable' || state === 'error') this.status.semanticTokensLegend = null;
    this.status.state = state;
    this.status.message = message;
    this.emitStatus(immediate);
  }

  private emitStatus(immediate: boolean): void {
    const now = Date.now();
    if (!immediate && now - this.lastStatusEmit < STATUS_THROTTLE_MS) {
      this.statusTimer ??= setTimeout(() => {
        this.statusTimer = null;
        this.emitStatus(true);
      }, STATUS_THROTTLE_MS - (now - this.lastStatusEmit));
      this.statusTimer.unref();
      return;
    }
    if (this.statusTimer) {
      clearTimeout(this.statusTimer);
      this.statusTimer = null;
    }
    const snapshot = this.getStatus();
    const json = JSON.stringify(snapshot);
    if (json === this.lastStatusJson) return;
    this.lastStatusJson = json;
    this.lastStatusEmit = now;
    this.opts.onStatus(snapshot);
  }
}

// ---------- helpers ----------

function notify(proc: Proc, method: string, params: unknown): void {
  if (proc.exited) return;
  proc.conn.sendNotification(method, params).catch(() => {});
}

async function readDoc(absPath: string): Promise<{ text: string; mtimeMs: number; size: number }> {
  const st = await stat(absPath);
  if (!st.isFile()) throw new Error('not a file');
  if (st.size > MAX_DOC_BYTES) throw new DocTooLarge(`${path.basename(absPath)} is too large for the language server (> 20MB)`);
  return { text: await readFile(absPath, 'utf8'), mtimeMs: st.mtimeMs, size: st.size };
}

class DeadlineError extends Error {}

/**
 * Wait until no work-done progress is active, allowing `graceMs` for one to begin (e.g. tsserver loads a
 * project on the first didOpen and answers from a half-built program until it is done). Bounded by `deadline`.
 */
async function waitForSettle(proc: Proc, graceMs: number, deadline: number): Promise<void> {
  const graceEnd = Math.min(deadline, Date.now() + graceMs);
  while (!proc.exited) {
    const now = Date.now();
    const until = proc.progress.size > 0 ? deadline - 50 : graceEnd;
    if (now >= until) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        proc.progressListeners.delete(done);
        resolve();
      };
      const timer = setTimeout(done, until - now);
      proc.progressListeners.add(done);
    });
  }
}

function withDeadline<T>(promise: Promise<T>, deadline: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new DeadlineError('deadline exceeded')), Math.max(0, deadline - Date.now()));
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

async function waitFor(promise: Promise<void>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
  const done = await Promise.race([promise.then(() => true as const), timeout]);
  clearTimeout(timer);
  return done;
}

function tail(stderr: string): string {
  const trimmed = stderr.trim();
  return trimmed ? `\n${trimmed.slice(-1500)}` : '';
}

function formatProgress(p: Progress): string {
  let text = p.title || 'Working';
  if (p.message) text += `: ${p.message}`;
  if (typeof p.percentage === 'number') text += ` (${Math.round(p.percentage)}%)`;
  return text;
}

function lookupSection(settings: Record<string, unknown> | undefined, section: string | undefined): unknown {
  if (!settings) return null;
  if (!section) return settings;
  let cur: unknown = settings;
  for (const part of section.split('.')) {
    if (cur === null || typeof cur !== 'object') return null;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur ?? null;
}

function hasSaveSupport(caps: ServerCapabilities | null): boolean {
  const sync = caps?.textDocumentSync;
  return typeof sync === 'object' && sync !== null && !!sync.save;
}

function saveIncludesText(caps: ServerCapabilities | null): boolean {
  const sync = caps?.textDocumentSync;
  return typeof sync === 'object' && sync !== null && typeof sync.save === 'object' && !!sync.save.includeText;
}

function compileWatchers(options: unknown, log: HubLogger): WatchMatcher[] {
  const watchers = (options as { watchers?: { globPattern: unknown; kind?: number }[] } | undefined)?.watchers ?? [];
  const out: WatchMatcher[] = [];
  for (const w of watchers) {
    try {
      const kind = typeof w.kind === 'number' ? w.kind : 7;
      if (typeof w.globPattern === 'string') {
        out.push({ base: null, regex: globToRegExp(w.globPattern), kind });
      } else if (w.globPattern && typeof w.globPattern === 'object') {
        const { baseUri, pattern } = w.globPattern as { baseUri: string | { uri: string }; pattern: string };
        const base = uriToPath(typeof baseUri === 'string' ? baseUri : baseUri?.uri);
        out.push({ base, regex: globToRegExp(pattern), kind });
      }
    } catch (err) {
      log.debug(`lsp: unsupported watcher glob ${JSON.stringify(w.globPattern)}: ${(err as Error).message}; matching everything`);
      out.push({ base: null, regex: /.*/, kind: 7 });
    }
  }
  return out;
}

const watchKindFor: Record<number, number> = { 1: 1, 2: 2, 3: 4 }; // FileChangeType -> WatchKind bit

function matchesWatchers(matchers: WatchMatcher[], absPath: string, type: number, root: string): boolean {
  const bit = watchKindFor[type] ?? 7;
  const posix = absPath.split(path.sep).join('/');
  for (const m of matchers) {
    if ((m.kind & bit) === 0) continue;
    if (m.base) {
      if (!isUnder(m.base, absPath)) continue;
      if (m.regex.test(path.relative(m.base, absPath).split(path.sep).join('/'))) return true;
    } else if (m.regex.test(posix) || (isUnder(root, absPath) && m.regex.test(path.relative(root, absPath).split(path.sep).join('/')))) {
      return true;
    }
  }
  return false;
}
