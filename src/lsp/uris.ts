import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function pathToUri(absPath: string): string {
  return pathToFileURL(absPath).href;
}

/** Absolute path of a file:// URI, or null for other schemes / malformed URIs. */
export function uriToPath(uri: string): string | null {
  if (typeof uri !== 'string' || !uri.startsWith('file:')) return null;
  try {
    return path.normalize(fileURLToPath(uri));
  } catch {
    return null;
  }
}

export function isUnder(root: string, absPath: string): boolean {
  if (absPath === root) return true;
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return absPath.startsWith(prefix);
}

/**
 * Visit every `uri` / `targetUri` string in an LSP result (Location, LocationLink, SymbolInformation,
 * WorkspaceSymbol, CallHierarchyItem, ...). `visit` may return a replacement URI. Mutates `value`.
 */
export function visitUris(value: unknown, visit: (uri: string) => string | void): void {
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    if (value.length > 0 && typeof value[0] !== 'object') return; // e.g. semantic token data
    for (const item of value) visitUris(item, visit);
    return;
  }
  const obj = value as Record<string, unknown>;
  for (const key in obj) {
    const v = obj[key];
    if ((key === 'uri' || key === 'targetUri') && typeof v === 'string') {
      const replacement = visit(v);
      if (replacement !== undefined && replacement !== v) obj[key] = replacement;
    } else if (v !== null && typeof v === 'object') {
      visitUris(v, visit);
    }
  }
}
