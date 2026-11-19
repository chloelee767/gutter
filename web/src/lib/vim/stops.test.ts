import { describe, expect, it } from 'vitest';
import { stepStops } from './stops';

describe('stepStops', () => {
  it('starts from the cursor line without a current stop', () => {
    expect(stepStops([4, 10, 20], null, 5, 1, 1)).toEqual({ kind: 'index', index: 1 });
    expect(stepStops([4, 10, 20], null, 15, -1, 1)).toEqual({ kind: 'index', index: 1 });
  });

  it('steps by index so threads on the same line are each visited', () => {
    expect(stepStops([10, 10, 20], 0, 10, 1, 1)).toEqual({ kind: 'index', index: 1 });
    expect(stepStops([10, 10, 20], 1, 10, 1, 1)).toEqual({ kind: 'index', index: 2 });
  });

  it('applies the count', () => {
    expect(stepStops([4, 10, 20], null, 1, 1, 3)).toEqual({ kind: 'index', index: 2 });
  });

  it('reports the farthest stop when it runs out', () => {
    expect(stepStops([4, 10], 0, 4, 1, 5)).toEqual({ kind: 'exhausted', last: 1 });
    expect(stepStops([4, 10], 1, 10, 1, 1)).toEqual({ kind: 'exhausted', last: null });
    expect(stepStops([], null, 1, 1, 1)).toEqual({ kind: 'exhausted', last: null });
  });

  it('reports the first stop as farthest when it is already the edge', () => {
    expect(stepStops([4, 10], null, 5, 1, 3)).toEqual({ kind: 'exhausted', last: 1 });
    expect(stepStops([4, 10], null, 5, -1, 3)).toEqual({ kind: 'exhausted', last: 0 });
  });
});
