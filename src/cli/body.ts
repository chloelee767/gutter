import { GutterError } from '../core/contracts.js';

/**
 * `-m <text>`, or `-m -` to read stdin. stdin is never read implicitly: agent
 * harnesses often leave it open as a pipe that never closes, which would hang.
 */
export async function resolveBody(option: string | undefined, readStdin: () => Promise<string>, required = true): Promise<string | undefined> {
  const body = option === '-' ? (await readStdin()).replace(/\n$/, '') : option;
  if (required && body === undefined) {
    throw new GutterError('INVALID', 'comment body is missing; pass -m <text> or -m - to read stdin');
  }
  if (body !== undefined && !body.trim()) throw new GutterError('INVALID', 'comment body is empty');
  return body;
}
