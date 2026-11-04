import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ApiError, ErrorCode } from '../shared/types.js';
import { GutterError } from '../core/contracts.js';

export const DEFAULT_BODY_LIMIT = 1024 * 1024;

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  INVALID: 400,
  NOT_FOUND: 404,
  FILE_MISSING: 404,
  AMBIGUOUS: 409,
  CONFLICT: 409,
  UNAVAILABLE: 503,
};

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(data);
}

export function sendError(res: ServerResponse, err: unknown): void {
  if (err instanceof GutterError) {
    const body: ApiError = { error: { code: err.code, message: err.message } };
    sendJson(res, STATUS_BY_CODE[err.code], body);
    return;
  }
  console.error('gutter:', err);
  const body: ApiError = { error: { code: 'INTERNAL', message: err instanceof Error ? err.message : String(err) } };
  sendJson(res, 500, body);
}

export function sendText(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

export async function readJsonBody(req: IncomingMessage, maxBytes = DEFAULT_BODY_LIMIT): Promise<Record<string, unknown>> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) throw new GutterError('INVALID', 'request body too large');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) throw new GutterError('INVALID', 'request body too large');
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new GutterError('INVALID', 'request body is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new GutterError('INVALID', 'request body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

export function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value === '') throw new GutterError('INVALID', `missing "${name}"`);
  return value;
}

/** A string that may be empty. */
export function requireText(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new GutterError('INVALID', `"${name}" must be a string`);
  return value;
}

export function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new GutterError('INVALID', `"${name}" must be a string`);
  return value;
}

export function requireInteger(value: unknown, name: string): number {
  if (!Number.isInteger(value)) throw new GutterError('INVALID', `"${name}" must be an integer`);
  return value as number;
}

export function requireBoolean(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new GutterError('INVALID', `"${name}" must be a boolean`);
  return value;
}
