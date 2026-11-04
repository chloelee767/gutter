import { describe, expect, it } from 'vitest';
import { SEMANTIC_LEGEND, remapSemanticTokens } from './semtokens';

const serverLegend = {
  tokenTypes: ['namespace', 'weirdType', 'function', 'variable'],
  tokenModifiers: ['declaration', 'readonly', 'defaultLibrary'],
};
const ours = (t: string) => SEMANTIC_LEGEND.tokenTypes.indexOf(t);
const mod = (m: string) => 1 << SEMANTIC_LEGEND.tokenModifiers.indexOf(m);

describe('remapSemanticTokens', () => {
  it('maps types and modifiers onto our legend', () => {
    // line 0 col 2 len 3 function; same line +5 len 1 variable readonly+declaration
    const data = [0, 2, 3, 2, 0, 0, 5, 1, 3, 0b011];
    expect(Array.from(remapSemanticTokens(data, serverLegend))).toEqual([0, 2, 3, ours('function'), 0, 0, 5, 1, ours('variable'), mod('readonly')]);
  });

  it('drops unknown token types and re-encodes following deltas', () => {
    // (0,2) namespace, (0,6) weirdType [dropped], (0,9) function, (2,1) weirdType [dropped], (2,4) variable
    const data = [0, 2, 2, 0, 0, 0, 4, 1, 1, 0, 0, 3, 2, 2, 0, 2, 1, 1, 1, 0, 0, 3, 1, 3, 0];
    expect(Array.from(remapSemanticTokens(data, serverLegend))).toEqual([
      0, 2, 2, ours('namespace'), 0,
      0, 7, 2, ours('function'), 0,
      2, 4, 1, ours('variable'), 0,
    ]);
  });

  it('keeps the first token of a new line absolute after a dropped token on the previous line', () => {
    // (0,5) weirdType [dropped], (1,3) function
    const data = [0, 5, 1, 1, 0, 1, 3, 2, 2, 0];
    expect(Array.from(remapSemanticTokens(data, serverLegend))).toEqual([1, 3, 2, ours('function'), 0]);
  });
});
