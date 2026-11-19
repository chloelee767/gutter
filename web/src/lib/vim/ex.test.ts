import { describe, expect, it } from 'vitest';
import { parseLineQuery } from './ex';

describe('parseLineQuery', () => {
  it('parses line and line:column', () => {
    expect(parseLineQuery('120')).toEqual({ kind: 'line', line: 120, column: null });
    expect(parseLineQuery('120:8')).toEqual({ kind: 'line', line: 120, column: 8 });
  });

  it('parses w, wq and x as save and q as quit', () => {
    expect(parseLineQuery('w')).toEqual({ kind: 'save' });
    expect(parseLineQuery('wq')).toEqual({ kind: 'save' });
    expect(parseLineQuery('x')).toEqual({ kind: 'save' });
    expect(parseLineQuery('q')).toEqual({ kind: 'quit' });
  });

  it('rejects anything else', () => {
    expect(parseLineQuery('')).toBeNull();
    expect(parseLineQuery('q!')).toBeNull();
    expect(parseLineQuery('12a')).toBeNull();
  });
});
