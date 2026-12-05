// Multi-select state for a list: a set of ids plus the anchor a shift-click range extends from.
export interface Selection {
  ids: ReadonlySet<string>;
  anchor: string | null;
}

export const emptySelection: Selection = { ids: new Set(), anchor: null };

/** Plain click toggles `id`; with `range`, selects everything between the anchor and `id` (inclusive) in `order`. */
export function toggle(sel: Selection, id: string, order: readonly string[], range: boolean): Selection {
  const anchorIndex = sel.anchor === null ? -1 : order.indexOf(sel.anchor);
  if (range && anchorIndex >= 0) {
    const to = order.indexOf(id);
    if (to >= 0) {
      const ids = new Set(sel.ids);
      for (const inRange of order.slice(Math.min(anchorIndex, to), Math.max(anchorIndex, to) + 1)) ids.add(inRange);
      return { ids, anchor: sel.anchor };
    }
  }
  const ids = new Set(sel.ids);
  if (!ids.delete(id)) ids.add(id);
  return { ids, anchor: id };
}

export function selectAll(order: readonly string[]): Selection {
  return { ids: new Set(order), anchor: null };
}

/** Drops ids (and the anchor) that are not in `order`, eg. rows hidden by a filter. */
export function pruneTo(sel: Selection, order: readonly string[]): Selection {
  const present = new Set(order);
  return {
    ids: new Set([...sel.ids].filter((id) => present.has(id))),
    anchor: sel.anchor !== null && present.has(sel.anchor) ? sel.anchor : null,
  };
}
