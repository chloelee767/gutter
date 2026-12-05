import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { CommentService, LspHub, ReviewStore } from '../core/contracts.js';
import { packageRoot } from '../core/package-root.js';
import type { GutterReviewService } from '../core/review.js';
import { handleApi, type ApiContext } from './api.js';
import { EventHub } from './events.js';
import { sendError, sendJson } from './http.js';
import { serveStatic } from './static.js';
import type { WatchOptions } from './watch.js';

export const DEFAULT_PORT = 4488;
export const PORT_ATTEMPTS = 21;
const HOST = '127.0.0.1';
const GC_CHECK_INTERVAL_MS = 60 * 60 * 1000;

export interface ServerServices {
  home: string;
  store: ReviewStore;
  reviews: GutterReviewService;
  comments: CommentService;
  hub: LspHub;
}

export interface ServerOptions {
  /** 0 = ephemeral. */
  port?: number;
  /** How many consecutive ports to try when the port is busy. */
  portAttempts?: number;
  webDir?: string;
  logRequests?: boolean;
  recordPollMs?: number;
  watch?: WatchOptions;
}

export interface RunningServer {
  port: number;
  url: string;
  events: EventHub;
  /** Stops HTTP, SSE, file watchers and language servers. */
  close(): Promise<void>;
}

function isAllowedHost(hostHeader: string | undefined, port: number): boolean {
  return hostHeader === `${HOST}:${port}` || hostHeader === `localhost:${port}`;
}

/**
 * Browsers label every request with where it came from. Only the UI itself (same-origin) or a
 * typed URL (none) may use the API, so another site cannot make the browser fetch /api/* (e.g.
 * with `<img src>`; such GETs carry no X-Gutter). Non-browser clients send no such header.
 */
function isCrossSiteBrowserRequest(req: IncomingMessage): boolean {
  const site = req.headers['sec-fetch-site'];
  return site !== undefined && site !== 'same-origin' && site !== 'none';
}

function forbid(res: ServerResponse, message: string): void {
  sendJson(res, 403, { error: { code: 'INVALID', message } });
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve((server.address() as AddressInfo).port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, HOST);
  });
}

async function listenWithFallback(server: Server, firstPort: number, attempts: number): Promise<number> {
  for (let i = 0; ; i++) {
    try {
      return await listen(server, firstPort === 0 ? 0 : firstPort + i);
    } catch (err) {
      const busy = (err as NodeJS.ErrnoException).code === 'EADDRINUSE';
      if (!busy || i + 1 >= attempts || firstPort === 0) throw err;
    }
  }
}

export async function startServer(services: ServerServices, options: ServerOptions = {}): Promise<RunningServer> {
  const events = new EventHub({
    home: services.home,
    reviews: services.reviews,
    hub: services.hub,
    recordPollMs: options.recordPollMs,
    watch: options.watch,
  });
  const ctx: ApiContext = { reviews: services.reviews, comments: services.comments, hub: services.hub, events };
  const webDir = options.webDir ?? join(packageRoot, 'dist', 'web');
  const logRequests = options.logRequests ?? process.env.GUTTER_LOG_REQUESTS === '1';
  let port = 0;

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (!isAllowedHost(req.headers.host, port)) return forbid(res, 'forbidden host');
    const url = new URL(req.url ?? '/', `http://${HOST}:${port}`);
    if (url.pathname.startsWith('/api/')) {
      if (isCrossSiteBrowserRequest(req)) return forbid(res, 'cross-site request');
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-gutter'] !== '1') {
        return forbid(res, 'missing X-Gutter: 1 header');
      }
      return handleApi(req, res, url, ctx);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return forbid(res, 'method not allowed');
    serveStatic(res, webDir, url.pathname, req.method === 'HEAD');
  };

  const server = createServer((req, res) => {
    const started = performance.now();
    if (logRequests) {
      res.on('finish', () => console.log(`${req.method} ${req.url} ${res.statusCode} ${Math.round(performance.now() - started)}ms`));
    }
    handle(req, res).catch((err) => {
      if (res.headersSent) res.end();
      else sendError(res, err);
    });
  });
  // SSE streams and slow LSP requests must not be cut off.
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;

  port = await listenWithFallback(server, options.port ?? DEFAULT_PORT, options.portAttempts ?? 1);

  const collectGarbage = () => {
    services.store.purgeExpiredTrash().catch((err) => console.error('gutter: trash cleanup failed:', err));
    services.store.collectGarbageIfDue().catch((err) => console.error('gutter: snapshot cleanup failed:', err));
  };
  collectGarbage();
  const gcTimer = setInterval(collectGarbage, GC_CHECK_INTERVAL_MS);
  gcTimer.unref();

  let closing: Promise<void> | null = null;
  return {
    port,
    url: `http://${HOST}:${port}`,
    events,
    close: () =>
      (closing ??= (async () => {
        clearInterval(gcTimer);
        events.close();
        await Promise.all([
          new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          }),
          services.hub.shutdown().catch((err) => console.error('gutter: stopping language servers failed:', err)),
        ]);
      })()),
  };
}
