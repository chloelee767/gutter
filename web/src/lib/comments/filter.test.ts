// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { ReviewView } from '../../../../src/shared/types';
import { app } from '../state.svelte';
import { commentsFilter, filterStorageKey, loadFilter, setCommentsFilter } from './filter.svelte';

afterEach(() => {
  localStorage.clear();
  app.review = null;
});

describe('comments filter storage', () => {
  it('filterStorageKey is per review', () => {
    expect(filterStorageKey('abc')).toBe('gutter:comments-filter:abc');
    expect(filterStorageKey('abc')).not.toBe(filterStorageKey('def'));
  });

  it('loadFilter reads the review own choice', () => {
    localStorage.setItem('gutter:comments-filter:abc', 'resolved');
    expect(loadFilter('abc')).toBe('resolved');
    expect(loadFilter('def')).toBe('open');
  });

  it('loadFilter falls back to open for an unknown stored value', () => {
    localStorage.setItem('gutter:comments-filter:abc', 'bogus');
    expect(loadFilter('abc')).toBe('open');
  });

  it('loadFilter ignores the old global key', () => {
    localStorage.setItem('gutter:comments-filter', 'resolved');
    expect(loadFilter('abc')).toBe('open');
  });
});

describe('commentsFilter', () => {
  it('choosing a filter in one review leaves another review alone', () => {
    app.review = { id: 'review-a' } as ReviewView;
    setCommentsFilter('resolved');
    app.review = { id: 'review-b' } as ReviewView;
    expect(commentsFilter.value).toBe('open');
    app.review = { id: 'review-a' } as ReviewView;
    expect(commentsFilter.value).toBe('resolved');
    expect(localStorage.getItem('gutter:comments-filter:review-a')).toBe('resolved');
    expect(localStorage.getItem('gutter:comments-filter:review-b')).toBeNull();
  });
});
