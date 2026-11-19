export type StopStep = { kind: 'index'; index: number } | { kind: 'exhausted'; last: number | null };

/** Thread stops in display order (several may share a line). `currentIndex`: the stop last jumped to, if the cursor is still on its line. */
export function stepStops(lines: readonly number[], currentIndex: number | null, cursorLine: number, direction: 1 | -1, count: number): StopStep {
  const edge = direction === 1 ? lines.length - 1 : 0;
  let from: number;
  let steps: number;
  let reachedFrom: boolean;
  if (currentIndex !== null) {
    from = currentIndex;
    steps = count;
    reachedFrom = false;
  } else {
    from = direction === 1 ? lines.findIndex((l) => l > cursorLine) : lines.findLastIndex((l) => l < cursorLine);
    if (from < 0) return { kind: 'exhausted', last: null };
    steps = count - 1;
    reachedFrom = true;
  }
  const target = from + direction * steps;
  if (target >= 0 && target < lines.length) return { kind: 'index', index: target };
  return { kind: 'exhausted', last: reachedFrom || from !== edge ? edge : null };
}
