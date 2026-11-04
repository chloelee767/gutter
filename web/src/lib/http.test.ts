import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError, request } from './http';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('request', () => {
  it('reports an unreachable server as OFFLINE instead of a bare "Failed to fetch"', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));

    const err = await request('GET', '/api/reviews').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiRequestError);
    expect((err as ApiRequestError).code).toBe('OFFLINE');
    expect((err as ApiRequestError).message).toBe('cannot reach the gutter server -- is it still running?');
  });

  it('passes aborts through unchanged', async () => {
    const abort = new DOMException('The operation was aborted.', 'AbortError');
    vi.stubGlobal('fetch', () => Promise.reject(abort));

    await expect(request('GET', '/api/reviews')).rejects.toBe(abort);
  });

  it('turns an error response into an ApiRequestError with the server code', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('{"error":{"code":"NOT_FOUND","message":"no such review"}}', { status: 404 })));

    const err = await request('GET', '/api/reviews/x').catch((e: unknown) => e);

    expect(err).toMatchObject({ status: 404, code: 'NOT_FOUND', message: 'no such review' });
  });
});
