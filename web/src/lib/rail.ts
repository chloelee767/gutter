// Ported from margin: web/src/lib/rail.ts (keep in sync).
export interface RailItem {
  id: string;
  /** Desired top (px), i.e. the top of the thread's highlight. */
  top: number;
  height: number;
}

/**
 * Google-Docs-style rail layout: cards sit at their highlight's top; collisions stack
 * downward. The active card is pinned to its highlight and pushes neighbours away
 * (cards above move up, cards below move down). Nothing goes above the rail's top:
 * when the cards above the active one don't fit, the active card moves down instead.
 */
export function layoutRail(items: RailItem[], activeId: string | null, gap = 10): Map<string, number> {
  const sorted = [...items].sort((a, b) => a.top - b.top);
  const pinned = activeId ? sorted.findIndex((i) => i.id === activeId) : -1;
  const desired = sorted.map((i) => Math.max(0, i.top));
  if (pinned > 0) {
    // Cards above the active one stack naturally, then only those colliding with it move up.
    let bottom = -Infinity;
    for (let i = 0; i < pinned; i++) {
      desired[i] = Math.max(desired[i]!, bottom + gap);
      bottom = desired[i]! + sorted[i]!.height;
    }
    let top = desired[pinned]!;
    for (let i = pinned - 1; i >= 0; i--) {
      desired[i] = Math.min(desired[i]!, top - gap - sorted[i]!.height);
      top = desired[i]!;
    }
  }
  const pos = new Map<string, number>();
  let bottom = -Infinity;
  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i]!;
    const y = Math.max(desired[i]!, bottom + gap, 0);
    pos.set(item.id, y);
    bottom = y + item.height;
  }
  return pos;
}

export function railHeight(items: RailItem[], positions: Map<string, number>): number {
  let max = 0;
  for (const item of items) max = Math.max(max, (positions.get(item.id) ?? 0) + item.height);
  return max;
}
