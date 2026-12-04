// One order for file lists, so the server's folder tree (files reviews), the web's diff file list and the palette
// agree: folders before files at each level, then by name ignoring case (byte order breaks ties).

export function compareNames(a: string, b: string): number {
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  if (al !== bl) return al < bl ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareEntries(a: { kind: 'dir' | 'file'; name: string }, b: { kind: 'dir' | 'file'; name: string }): number {
  if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
  return compareNames(a.name, b.name);
}

/** Relative file paths in the order a fully expanded folder tree lists them. */
export function comparePaths(a: string, b: string): number {
  const as = a.split('/');
  const bs = b.split('/');
  for (let i = 0; i < Math.min(as.length, bs.length); i++) {
    if (as[i] === bs[i]) continue;
    const aKind = i < as.length - 1 ? 'dir' : 'file';
    const bKind = i < bs.length - 1 ? 'dir' : 'file';
    return compareEntries({ kind: aKind, name: as[i] }, { kind: bKind, name: bs[i] });
  }
  return as.length - bs.length;
}
