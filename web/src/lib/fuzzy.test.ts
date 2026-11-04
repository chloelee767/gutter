import { describe, expect, it } from 'vitest';
import { fuzzyFilter, fuzzyMatch, highlightSegments, rankSymbols, symbolTier } from './fuzzy';

describe('fuzzyMatch', () => {
  it('matches subsequences case-insensitively', () => {
    expect(fuzzyMatch('SRV', 'internal/server.go')).not.toBeNull();
    expect(fuzzyMatch('xyz', 'internal/server.go')).toBeNull();
  });

  it('returns positions of the matched characters', () => {
    expect(fuzzyMatch('main', 'cmd/main.go')?.positions).toEqual([4, 5, 6, 7]);
  });

  it('requires every whitespace-separated term', () => {
    expect(fuzzyMatch('lsp hub', 'src/lsp/hub.ts')).not.toBeNull();
    expect(fuzzyMatch('lsp nope', 'src/lsp/hub.ts')).toBeNull();
  });

  it('treats an empty query as a match', () => {
    expect(fuzzyMatch('  ', 'a.go')).toEqual({ score: 0, positions: [] });
  });
});

describe('fuzzyFilter ranking', () => {
  const rank = (query: string, items: string[]) => fuzzyFilter(items, query, (s) => s).map((r) => r.item);

  it('prefers basename matches over directory matches', () => {
    expect(rank('state', ['state/x/other.ts', 'web/src/lib/state.svelte.ts'])[0]).toBe('web/src/lib/state.svelte.ts');
  });

  it('prefers contiguous matches', () => {
    expect(rank('hub', ['h/u/b.go', 'src/lsp/hub.ts'])[0]).toBe('src/lsp/hub.ts');
  });

  it('prefers word-boundary initials', () => {
    expect(rank('fb', ['afxbx.go', 'foo_bar.go'])[0]).toBe('foo_bar.go');
  });

  it('keeps input order for ties and applies the limit', () => {
    expect(rank('', ['b', 'a', 'c'])).toEqual(['b', 'a', 'c']);
    expect(fuzzyFilter(['a1', 'a2', 'a3'], 'a', (s) => s, 2)).toHaveLength(2);
  });

  it('filters 50k paths quickly', () => {
    const paths = Array.from({ length: 50_000 }, (_, i) => `pkg/module${i % 97}/sub${i % 13}/file_${i}.go`);
    const start = performance.now();
    const results = fuzzyFilter(paths, 'mod5 file12', (s) => s, 100);
    expect(results.length).toBeGreaterThan(0);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('highlightSegments', () => {
  it('groups hit and non-hit runs', () => {
    expect(highlightSegments('main.go', [0, 1, 2, 3])).toEqual([
      { text: 'main', hit: true },
      { text: '.go', hit: false },
    ]);
  });

  it('supports an offset into the matched string', () => {
    expect(highlightSegments('ab', [5], 4)).toEqual([
      { text: 'a', hit: false },
      { text: 'b', hit: true },
    ]);
  });
});

describe('symbol ranking', () => {
  it('classifies exact, prefix and other matches on the name or its last segment', () => {
    expect(symbolTier('lsp.Client.Hover', 'hover')).toBe(0);
    expect(symbolTier('Hover', 'Hover')).toBe(0);
    expect(symbolTier('lsp.Client.HoverInfo', 'hover')).toBe(1);
    expect(symbolTier('GetHoverInfo', 'hover')).toBe(2);
  });

  it('puts exact and prefix matches before better-scoring fuzzy ones', () => {
    const names = ['tools.GetHoverInfo', 'protocol.HoverParams', 'lsp.Client.Hover'];
    expect(rankSymbols(names, 'hover', (s) => s).map((r) => r.item)).toEqual(['lsp.Client.Hover', 'protocol.HoverParams', 'tools.GetHoverInfo']);
  });
});
