import { readFileSync, rmSync } from 'node:fs';
import { writeFileAtomic } from '../core/fs-atomic.js';
import { serverInfoFile } from '../core/paths.js';

export interface ServerInfo {
  port: number;
  pid: number;
  startedAt: string;
  version: string;
}

export function readServerInfo(home: string): ServerInfo | null {
  try {
    const info = JSON.parse(readFileSync(serverInfoFile(home), 'utf8')) as ServerInfo;
    return Number.isInteger(info.port) && Number.isInteger(info.pid) ? info : null;
  } catch {
    return null;
  }
}

export function writeServerInfo(home: string, info: ServerInfo): void {
  writeFileAtomic(serverInfoFile(home), JSON.stringify(info, null, 2) + '\n');
}

/** Removes server.json only if it still describes `pid` (another server may have replaced it). */
export function removeServerInfo(home: string, pid: number): void {
  if (readServerInfo(home)?.pid === pid) rmSync(serverInfoFile(home), { force: true });
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function isHealthy(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await res.json()) as { ok?: boolean };
    return res.ok && body.ok === true;
  } catch {
    return false;
  }
}

/** The server recorded in server.json, if its process is alive and it answers /api/health. */
export async function findRunningServer(home: string): Promise<ServerInfo | null> {
  const info = readServerInfo(home);
  if (!info || !isPidAlive(info.pid)) return null;
  return (await isHealthy(info.port)) ? info : null;
}
