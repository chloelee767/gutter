import { describe, expect, it } from 'vitest';
import { emptySelection, pruneTo, selectAll, toggle } from './selection';

const order = ['a', 'b', 'c', 'd', 'e'];

describe('toggle', () => {
  it('adds then removes an id and moves the anchor to it', () => {
    const added = toggle(emptySelection, 'b', order, false);
    expect([...added.ids]).toEqual(['b']);
    expect(added.anchor).toBe('b');

    const removed = toggle(added, 'b', order, false);
    expect([...removed.ids]).toEqual([]);
  });

  it('selects an inclusive range downwards from the anchor', () => {
    const first = toggle(emptySelection, 'b', order, false);
    const ranged = toggle(first, 'd', order, true);
    expect([...ranged.ids].sort()).toEqual(['b', 'c', 'd']);
  });

  it('selects an inclusive range upwards from the anchor', () => {
    const first = toggle(emptySelection, 'd', order, false);
    const ranged = toggle(first, 'b', order, true);
    expect([...ranged.ids].sort()).toEqual(['b', 'c', 'd']);
  });

  it('unions a range with ids that are already selected', () => {
    let sel = toggle(emptySelection, 'a', order, false);
    sel = toggle(sel, 'c', order, false);
    sel = toggle(sel, 'd', order, true);
    expect([...sel.ids].sort()).toEqual(['a', 'c', 'd']);
  });

  it('toggles only the clicked id when the anchor is not in order', () => {
    const sel = { ids: new Set(['gone']), anchor: 'gone' };
    const ranged = toggle(sel, 'c', order, true);
    expect([...ranged.ids].sort()).toEqual(['c', 'gone']);
  });

  it('toggles only the clicked id for a range without an anchor', () => {
    const ranged = toggle(emptySelection, 'c', order, true);
    expect([...ranged.ids]).toEqual(['c']);
  });
});

describe('selectAll', () => {
  it('selects every id in order', () => {
    expect([...selectAll(order).ids]).toEqual(order);
  });
});

describe('pruneTo', () => {
  it('drops ids and the anchor that are no longer in order', () => {
    const sel = { ids: new Set(['a', 'c', 'e']), anchor: 'e' };
    const pruned = pruneTo(sel, ['a', 'b', 'c']);
    expect([...pruned.ids].sort()).toEqual(['a', 'c']);
    expect(pruned.anchor).toBeNull();
  });

  it('keeps the anchor when it is still in order', () => {
    const sel = { ids: new Set(['a', 'c']), anchor: 'a' };
    expect(pruneTo(sel, ['a', 'b']).anchor).toBe('a');
  });
});
