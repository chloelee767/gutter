import { describe, expect, it } from 'vitest';
import { firstLine, relativeTime, threadLineLabel, threadLocationLabel } from './format';
import { thread } from './testdata';

const now = Date.parse('2026-11-04T12:00:00Z');

describe('relativeTime', () => {
  it.each([
    ['2026-11-04T11:59:30Z', 'just now'],
    ['2026-11-04T11:55:00Z', '5m ago'],
    ['2026-11-04T09:00:00Z', '3h ago'],
    ['2026-11-01T12:00:00Z', '3d ago'],
  ])('%s -> %s', (iso, want) => {
    expect(relativeTime(iso, now)).toBe(want);
  });

  it('falls back to a date after a week, and empty for garbage', () => {
    expect(relativeTime('2026-10-01T12:00:00Z', now)).toMatch(/Oct|10/);
    expect(relativeTime('nope', now)).toBe('');
  });
});

describe('firstLine', () => {
  it('skips blank lines and fences, strips markdown markers', () => {
    expect(firstLine('\n```go\nx := 1\n```')).toBe('x := 1');
    expect(firstLine('\n## Heading\nmore')).toBe('Heading');
    expect(firstLine('- item')).toBe('item');
    expect(firstLine('> quoted')).toBe('quoted');
    expect(firstLine('This **bold** `code` [link](https://x.y) ~~gone~~')).toBe('This bold code link gone');
    expect(firstLine('- [ ] todo')).toBe('todo');
  });
});

describe('threadLineLabel', () => {
  it('labels ranges, single lines and outdated threads', () => {
    expect(threadLineLabel(thread('a', { resolution: { startLine: 3, endLine: 7 } }))).toBe('L3-7');
    expect(threadLineLabel(thread('b', { resolution: { startLine: 3, endLine: 3 } }))).toBe('L3');
    expect(threadLineLabel(thread('c', { resolution: { state: 'orphaned', startLine: null, endLine: null, nearLine: 12 } }))).toBe('~L12');
    expect(threadLineLabel(thread('d', { resolution: { state: 'orphaned', startLine: null, endLine: null, nearLine: null } }))).toBe('outdated');
  });
});

describe('threadLocationLabel', () => {
  it('chars thread in the rendered view has no line label', () => {
    expect(threadLocationLabel(thread('a', { granularity: 'chars', resolution: { startLine: 4, endLine: 4 } }), { rendered: true })).toBe('');
  });

  it('chars thread in a code editor has its line label', () => {
    expect(threadLocationLabel(thread('a', { granularity: 'chars', resolution: { startLine: 4, endLine: 4 } }), { rendered: false })).toBe('L4');
  });

  it('outdated thread with no line left has no label (its badge says outdated)', () => {
    const outdated = thread('a', { resolution: { state: 'orphaned', startLine: null, endLine: null, nearLine: null } });
    expect(threadLocationLabel(outdated, { rendered: false })).toBe('');
  });

  it('range "L9-12"', () => {
    expect(threadLocationLabel(thread('a', { resolution: { startLine: 9, endLine: 12 } }), { rendered: false })).toBe('L9-12');
  });
});
