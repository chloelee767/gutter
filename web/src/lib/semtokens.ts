// Semantic token legend we style (see monaco.ts themes) and remapping of server token data onto it.
// Our legend is fixed so Monaco's per-provider styling cache stays valid while server legends arrive later.

export const SEMANTIC_LEGEND = {
  tokenTypes: [
    'namespace',
    'type',
    'class',
    'enum',
    'interface',
    'struct',
    'typeParameter',
    'parameter',
    'variable',
    'property',
    'enumMember',
    'event',
    'function',
    'method',
    'macro',
    'keyword',
    'modifier',
    'comment',
    'string',
    'number',
    'regexp',
    'operator',
    'decorator',
    'label',
  ],
  tokenModifiers: ['readonly', 'defaultLibrary', 'deprecated'],
};

const OUR_TYPES = new Map(SEMANTIC_LEGEND.tokenTypes.map((t, i) => [t, i]));
const OUR_MODIFIERS = new Map(SEMANTIC_LEGEND.tokenModifiers.map((m, i) => [m, i]));

/** Re-encode server token data onto our fixed legend, dropping token types we do not style. */
export function remapSemanticTokens(data: ArrayLike<number>, legend: { tokenTypes: string[]; tokenModifiers: string[] }): Uint32Array {
  const typeMap = legend.tokenTypes.map((t) => OUR_TYPES.get(t) ?? -1);
  const modMap = legend.tokenModifiers.map((m) => OUR_MODIFIERS.get(m) ?? -1);
  const out = new Uint32Array(data.length);
  let n = 0;
  let line = 0;
  let char = 0;
  let lastLine = 0;
  let lastChar = 0;
  for (let i = 0; i + 4 < data.length; i += 5) {
    const deltaLine = data[i];
    line += deltaLine;
    char = deltaLine === 0 ? char + data[i + 1] : data[i + 1];
    const type = typeMap[data[i + 3]] ?? -1;
    if (type < 0) continue;
    let mods = 0;
    let bits = data[i + 4];
    for (let b = 0; bits !== 0 && b < modMap.length; b++, bits >>>= 1) {
      if (bits & 1 && modMap[b] >= 0) mods |= 1 << modMap[b];
    }
    out[n++] = line - lastLine;
    out[n++] = line === lastLine ? char - lastChar : char;
    out[n++] = data[i + 2];
    out[n++] = type;
    out[n++] = mods;
    lastLine = line;
    lastChar = char;
  }
  return out.subarray(0, n);
}

