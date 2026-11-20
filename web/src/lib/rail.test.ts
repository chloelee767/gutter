// Ported from margin: web/src/lib/rail.test.ts (keep in sync).
import { describe, expect, test } from 'vitest';
import { layoutRail } from './rail';

describe('layoutRail', () => {
  test('cards without collisions sit at their highlight', () => {
    const pos = layoutRail(
      [
        { id: 'a', top: 0, height: 50 },
        { id: 'b', top: 100, height: 50 },
      ],
      null,
    );
    expect(Object.fromEntries(pos)).toEqual({ a: 0, b: 100 });
  });

  test('collisions stack downward in highlight order', () => {
    const pos = layoutRail(
      [
        { id: 'b', top: 20, height: 50 },
        { id: 'a', top: 0, height: 50 },
        { id: 'c', top: 30, height: 50 },
      ],
      null,
      10,
    );
    expect(Object.fromEntries(pos)).toEqual({ a: 0, b: 60, c: 120 });
  });

  test('the active card is pinned to its highlight and pushes neighbours both ways', () => {
    const pos = layoutRail(
      [
        { id: 'a', top: 100, height: 50 },
        { id: 'b', top: 120, height: 50 },
        { id: 'c', top: 130, height: 50 },
      ],
      'b',
      10,
    );
    expect(Object.fromEntries(pos)).toEqual({ a: 60, b: 120, c: 180 });
  });

  test('cards above the active one never go above the rail top; the active card moves down instead', () => {
    const pos = layoutRail(
      [
        { id: 'a', top: 0, height: 50 },
        { id: 'b', top: 20, height: 50 },
        { id: 'c', top: 30, height: 50 },
      ],
      'c',
      10,
    );
    expect(Object.fromEntries(pos)).toEqual({ a: 0, b: 60, c: 120 });
  });

  test('an active card far below leaves a cluster above it stacked downward from its highlights', () => {
    const pos = layoutRail(
      [
        { id: 'a', top: 100, height: 50 },
        { id: 'b', top: 110, height: 50 },
        { id: 'z', top: 2000, height: 50 },
      ],
      'z',
      10,
    );
    expect(Object.fromEntries(pos)).toEqual({ a: 100, b: 160, z: 2000 });
  });

  test('negative highlight tops are clamped to the rail top', () => {
    const pos = layoutRail([{ id: 'a', top: -30, height: 20 }], null);
    expect(Object.fromEntries(pos)).toEqual({ a: 0 });
  });

  test('cards above the active one only move when they would overlap it', () => {
    const pos = layoutRail(
      [
        { id: 'a', top: 0, height: 20 },
        { id: 'b', top: 200, height: 50 },
      ],
      'b',
    );
    expect(Object.fromEntries(pos)).toEqual({ a: 0, b: 200 });
  });

  test('an unknown active id falls back to plain stacking', () => {
    const pos = layoutRail([{ id: 'a', top: 5, height: 10 }], 'zzz');
    expect(Object.fromEntries(pos)).toEqual({ a: 5 });
  });
});
