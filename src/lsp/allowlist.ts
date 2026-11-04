/** Per-review set of absolute paths returned by LSP responses (read allowlist), LRU-capped. */
export class Allowlist {
  private readonly byReview = new Map<string, Set<string>>();

  constructor(private readonly maxPerReview = 50_000) {}

  add(reviewId: string, absPath: string): void {
    let set = this.byReview.get(reviewId);
    if (!set) {
      set = new Set();
      this.byReview.set(reviewId, set);
    }
    if (set.has(absPath)) set.delete(absPath); // refresh recency (Set iterates in insertion order)
    set.add(absPath);
    if (set.size > this.maxPerReview) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
  }

  has(reviewId: string, absPath: string): boolean {
    return this.byReview.get(reviewId)?.has(absPath) ?? false;
  }
}
