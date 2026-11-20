import { afterEach, describe, expect, it } from 'vitest';
import { dismissToast, pushToast, toasts } from './toasts.svelte';

afterEach(() => {
  while (toasts.length > 0) dismissToast(toasts[0]!.id);
});

describe('toasts with an action', () => {
  it('keeps the action and does not coalesce with an identical message', () => {
    let ran = 0;
    pushToast('same', 'error');
    pushToast('same', 'error', { label: 'Go', run: () => ran++ });
    expect(toasts).toHaveLength(2);
    toasts[1]!.action!.run();
    expect(ran).toBe(1);
    expect(toasts[1]!.action!.label).toBe('Go');
  });

  it('still coalesces plain identical messages', () => {
    pushToast('same');
    pushToast('same');
    expect(toasts).toHaveLength(1);
    expect(toasts[0]!.count).toBe(2);
  });
});
