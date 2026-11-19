export type LineQuery = { kind: 'line'; line: number; column: number | null } | { kind: 'save' } | { kind: 'quit' };

/** Parses the palette `:` query (leading colon already stripped). */
export function parseLineQuery(term: string): LineQuery | null {
  if (term === 'w' || term === 'wq' || term === 'x') return { kind: 'save' };
  if (term === 'q') return { kind: 'quit' };
  const m = /^(\d+)(?::(\d+))?$/.exec(term);
  if (!m) return null;
  return { kind: 'line', line: Number(m[1]), column: m[2] ? Number(m[2]) : null };
}
