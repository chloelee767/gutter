import { createHash } from 'node:crypto';

export function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function sha1Hex(content: string): string {
  return createHash('sha1').update(content, 'utf8').digest('hex');
}

export const SHA256_HEX = /^[0-9a-f]{64}$/;
