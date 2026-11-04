import type { ApiError } from '../../../src/shared/types';

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

/** JSON request to the gutter server. Non-GET requests carry the CSRF header the server requires. */
export async function request<T>(method: string, path: string, body?: unknown, init?: { signal?: AbortSignal }): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== 'GET') headers['X-Gutter'] = '1';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: init?.signal,
    });
  } catch (err) {
    if (err instanceof TypeError) throw new ApiRequestError(0, 'OFFLINE', 'cannot reach the gutter server -- is it still running?');
    throw err; // aborted
  }
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new ApiRequestError(res.status, 'INTERNAL', `bad response from server (${res.status})`);
    }
  }
  if (!res.ok) {
    const err = (parsed as ApiError | null)?.error;
    throw new ApiRequestError(res.status, err?.code ?? 'INTERNAL', err?.message ?? `request failed (${res.status})`);
  }
  return parsed as T;
}
