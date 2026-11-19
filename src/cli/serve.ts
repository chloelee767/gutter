import { spawn } from 'node:child_process';
import { packageVersion } from '../core/package-root.js';
import { createLspHub } from '../lsp/hub.js';
import { PORT_ATTEMPTS, startServer, type RunningServer } from '../server/index.js';
import { findRunningServer, removeServerInfo, writeServerInfo } from '../server/server-info.js';
import type { CoreServices } from '../server/services.js';

export interface ServeIO {
  env: NodeJS.ProcessEnv;
  stdout(text: string): void;
  stderr(text: string): void;
  /** When set, the caller owns the server's lifetime (tests); otherwise signals stop it. */
  onServer?(server: RunningServer): void;
}

export function openBrowser(url: string, stderr: (text: string) => void): void {
  const [command, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => stderr(`gutter: could not open a browser; visit ${url}`));
  child.unref();
}

export function reviewUrl(baseUrl: string, reviewId: string, hash = ''): string {
  return `${baseUrl}/r/${reviewId}${hash}`;
}

/** `#f=<path>` (file) or `#d=<path>` (folder) for the web UI; same encoding as web/src/lib/urlstate.ts. */
export function filesLocationHash(path: string, isDir: boolean): string {
  return `#${isDir ? 'd' : 'f'}=${encodeURIComponent(path).replace(/%2F/g, '/').replace(/%40/g, '@')}`;
}

/** Base URL of a healthy server recorded in $GUTTER_HOME/server.json, if any. */
export async function runningServerUrl(home: string): Promise<string | null> {
  const info = await findRunningServer(home);
  return info ? `http://127.0.0.1:${info.port}` : null;
}

/** Starts the server in this process; it runs until SIGINT/SIGTERM (or the caller closes it). */
export async function serveForeground(services: CoreServices, port: number, io: ServeIO): Promise<RunningServer> {
  const logLsp = io.env.GUTTER_LSP_LOG === '1';
  const hub = createLspHub({ home: services.home, log: (line) => logLsp && io.stderr(`lsp: ${line}`) });
  const server = await startServer({ ...services, hub }, { port, portAttempts: PORT_ATTEMPTS });
  writeServerInfo(services.home, { port: server.port, pid: process.pid, startedAt: new Date().toISOString(), version: packageVersion });
  io.stdout(`gutter ${packageVersion} serving ${server.url} (Ctrl-C to stop)`);

  if (io.onServer) {
    const close = server.close;
    server.close = async () => {
      await close();
      removeServerInfo(services.home, process.pid);
    };
    io.onServer(server);
    return server;
  }

  process.on('exit', () => removeServerInfo(services.home, process.pid));
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) process.exit(1); // second Ctrl-C: do not wait for language servers
    stopping = true;
    io.stderr(`gutter: ${signal}, shutting down`);
    const force = setTimeout(() => process.exit(0), 5000);
    force.unref();
    server.close().finally(() => {
      removeServerInfo(services.home, process.pid);
      process.exit(0);
    });
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  return server;
}
