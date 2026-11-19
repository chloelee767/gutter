// URL <-> app state: routes ("/", "/r/<id>") and the location hash ("#f=<path>&l=<line>", "#a=<abs>&l=<line>", or
// "#d=<dir>": a folder of a files review, only used to expand the tree).
import type { Location } from './state.svelte';

export type HashLocation = Location | { kind: 'dir'; path: string };

export type Route = { kind: 'landing' } | { kind: 'review'; id: string } | { kind: 'unknown' };

export function parseRoute(pathname: string): Route {
  if (pathname === '/' || pathname === '') return { kind: 'landing' };
  const m = /^\/r\/([^/]+)\/?$/.exec(pathname);
  if (m) return { kind: 'review', id: decodeURIComponent(m[1]) };
  return { kind: 'unknown' };
}

function encodePath(path: string): string {
  return encodeURIComponent(path).replace(/%2F/g, '/').replace(/%40/g, '@');
}

function positiveInt(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

export function formatHash(loc: HashLocation): string {
  if (loc.kind === 'dir') return `#d=${encodePath(loc.path)}`;
  const parts: string[] = [];
  if (loc.kind === 'review-file') {
    parts.push(`f=${encodePath(loc.path)}`);
    if (loc.side === 'old') parts.push('s=old');
  } else {
    parts.push(`a=${encodePath(loc.absPath)}`);
  }
  if (loc.line) parts.push(`l=${loc.line}`);
  if (loc.kind === 'review-file' && loc.threadId) parts.push(`t=${encodeURIComponent(loc.threadId)}`);
  return `#${parts.join('&')}`;
}

export function parseHash(hash: string): HashLocation | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return null;
  const params = new Map<string, string>();
  for (const part of raw.split('&')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    try {
      params.set(part.slice(0, eq), decodeURIComponent(part.slice(eq + 1)));
    } catch {
      return null;
    }
  }
  const line = positiveInt(params.get('l'));
  const file = params.get('f');
  if (file) {
    const loc: Location = { kind: 'review-file', path: file };
    if (params.get('s') === 'old') loc.side = 'old';
    if (line) loc.line = line;
    const thread = params.get('t');
    if (thread) loc.threadId = thread;
    return loc;
  }
  const dir = params.get('d');
  if (dir) return { kind: 'dir', path: dir };
  const abs = params.get('a');
  if (abs && abs.startsWith('/')) {
    const loc: Location = { kind: 'file', absPath: abs };
    if (line) loc.line = line;
    return loc;
  }
  return null;
}
