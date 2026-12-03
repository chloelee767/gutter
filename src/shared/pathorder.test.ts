import { expect, test } from 'vitest';
import { comparePaths } from './pathorder';

test('comparePaths lists folders before files at each level, then names ignoring case', () => {
  const paths = ['b.md', 'Makefile', 'a/z.go', 'a.go', 'a/b/c.go', 'A/x.go', 'docs/README.md'];

  expect([...paths].sort(comparePaths)).toEqual(['A/x.go', 'a/b/c.go', 'a/z.go', 'docs/README.md', 'a.go', 'b.md', 'Makefile']);
});
