import { describe, expect, it } from 'vitest';
import { NavigationHistory } from './history';

describe('NavigationHistory', () => {
  it('starts empty', () => {
    const h = new NavigationHistory<string>();
    expect(h.current).toBeNull();
    expect(h.canBack).toBe(false);
    expect(h.canForward).toBe(false);
    expect(h.back()).toBeNull();
  });

  it('moves back and forward through pushed entries', () => {
    const h = new NavigationHistory<string>();
    h.push('a');
    h.push('b');
    h.push('c');
    expect(h.back()?.value).toBe('b');
    expect(h.back()?.value).toBe('a');
    expect(h.back()).toBeNull();
    expect(h.forward()?.value).toBe('b');
    expect(h.current?.value).toBe('b');
  });

  it('drops forward entries on push', () => {
    const h = new NavigationHistory<string>();
    h.push('a');
    h.push('b');
    h.back();
    h.push('c');
    expect(h.canForward).toBe(false);
    expect(h.size).toBe(2);
    expect(h.back()?.value).toBe('a');
  });

  it('updates the current entry in place', () => {
    const h = new NavigationHistory<{ line: number }>();
    h.push({ line: 1 });
    h.push({ line: 5 });
    h.back();
    h.updateCurrent({ line: 3 });
    expect(h.forward()?.value).toEqual({ line: 5 });
    expect(h.back()?.value).toEqual({ line: 3 });
  });

  it('jumps to an entry by id and reports offsets', () => {
    const h = new NavigationHistory<string>();
    const a = h.push('a');
    h.push('b');
    const c = h.push('c');
    expect(h.offsetOf(a.id)).toBe(-2);
    expect(h.goTo(a.id)?.value).toBe('a');
    expect(h.offsetOf(c.id)).toBe(2);
    expect(h.goTo(999)).toBeNull();
    expect(h.current?.value).toBe('a');
  });

  it('caps the number of entries', () => {
    const h = new NavigationHistory<number>(3);
    for (let i = 0; i < 5; i++) h.push(i);
    expect(h.size).toBe(3);
    expect(h.back()?.value).toBe(3);
    expect(h.back()?.value).toBe(2);
    expect(h.back()).toBeNull();
  });
});
