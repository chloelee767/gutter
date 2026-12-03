import { existsSync, readFileSync, statSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { join, resolve, sep } from 'node:path';
import { mimeType } from './mime.js';
import { sendText } from './http.js';

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function sendFile(res: ServerResponse, path: string, cacheControl: string, headOnly: boolean, status = 200): void {
  const data = readFileSync(path);
  res.writeHead(status, {
    'Content-Type': mimeType(path),
    'Content-Length': data.length,
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(headOnly ? undefined : data);
}

/** SPA routes that get index.html. */
function isAppRoute(pathname: string): boolean {
  return pathname === '/' || pathname === '/index.html' || pathname === '/r' || pathname.startsWith('/r/');
}

/** A mistyped page address (no file extension, not an asset): the SPA answers it with its styled not-found page. */
function isPageLike(pathname: string): boolean {
  if (pathname.startsWith('/assets/')) return false;
  const last = pathname.slice(pathname.lastIndexOf('/') + 1);
  return !last.includes('.');
}

export function serveStatic(res: ServerResponse, webDir: string, pathname: string, headOnly = false): void {
  const indexFile = join(webDir, 'index.html');
  if (!existsSync(indexFile)) {
    sendText(
      res,
      503,
      `gutter: the web UI has not been built (${indexFile} is missing).\n` +
        'Run `corepack pnpm build` in the gutter repo, then reload.\n' +
        'The CLI and /api/* work without it.\n',
    );
    return;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendText(res, 400, 'bad path\n');
    return;
  }
  if (decoded.includes('\0')) {
    sendText(res, 400, 'bad path\n');
    return;
  }
  if (isAppRoute(decoded)) {
    sendFile(res, indexFile, 'no-cache', headOnly);
    return;
  }
  const root = resolve(webDir);
  const target = resolve(root, '.' + decoded);
  if ((target === root || target.startsWith(root + sep)) && isFile(target)) {
    const immutable = target.startsWith(join(root, 'assets') + sep);
    sendFile(res, target, immutable ? 'public, max-age=31536000, immutable' : 'no-cache', headOnly);
    return;
  }
  if (isPageLike(decoded)) {
    sendFile(res, indexFile, 'no-cache', headOnly, 404);
    return;
  }
  sendText(res, 404, 'not found\n');
}
