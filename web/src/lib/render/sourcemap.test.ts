// Ported from margin: web/src/lib/render/sourcemap.test.ts (keep in sync).
// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from 'vitest';
import source from '../../../../fixtures/kitchen-sink.md?raw';
import { renderMarkdown } from './markdown';
import {
  anchorUnmarked,
  buildSourceMap,
  clearHighlights,
  getCharMap,
  highlightRanges,
  selectionToSource,
} from './sourcemap';


function mount(src: string): HTMLElement {
  document.body.innerHTML = '';
  const root = document.createElement('div');
  root.innerHTML = renderMarkdown(src);
  document.body.appendChild(root);
  buildSourceMap(root, src);
  return root;
}

function textNodes(root: Node): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const out: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n as Text);
  return out;
}

/** DOM range covering the `occurrence`-th match of `needle` in the root's concatenated text. Whitespace in the needle matches any whitespace run. */
function rangeFor(root: HTMLElement, needle: string, occurrence = 0): Range {
  const nodes = textNodes(root);
  const full = nodes.map((n) => n.data).join('');
  const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'g');
  let match: RegExpExecArray | null = null;
  for (let i = 0; i <= occurrence; i++) match = pattern.exec(full);
  if (!match) throw new Error(`needle not found: ${needle}`);
  const at = (pos: number, preferEnd: boolean): [Text, number] => {
    let acc = 0;
    for (const n of nodes) {
      const inside = preferEnd ? pos <= acc + n.length : pos < acc + n.length;
      if (inside) return [n, pos - acc];
      acc += n.length;
    }
    const last = nodes[nodes.length - 1]!;
    return [last, last.length];
  };
  const range = document.createRange();
  range.setStart(...at(match.index, false));
  range.setEnd(...at(match.index + match[0].length, true));
  return range;
}

function sliceFor(root: HTMLElement, needle: string, occurrence = 0): string | null {
  const r = selectionToSource(rangeFor(root, needle, occurrence), root);
  return r ? source.slice(r.start, r.end) : null;
}

describe('selectionToSource on kitchen-sink.md', () => {
  let root: HTMLElement;
  beforeEach(() => {
    root = mount(source);
  });

  test.each([
    ['A fixture covering', 'A fixture covering'],
    ['emphasis', 'emphasis'],
    ['with emphasis, underscore', 'with *emphasis*, _underscore'],
    ['strong, underscore strong', '**strong**, __underscore strong__'],
    ['both at once', 'both at once'],
    ['strikethrough', 'strikethrough'],
    ['inline code', 'inline code'],
    ['bold with italic and code inside', 'bold with *italic* and `code` inside'],
    ['*not emphasis*', '\\*not emphasis\\*'],
    ['literal backslash \\ survive', 'literal backslash \\\\ survive'],
    ['&', '&amp;'],
    ['©', '&copy;'],
    ['<tag>', '&lt;tag&gt;'],
    ['"quoted"', '&quot;quoted&quot;'],
    ['😀', '&#x1F600;'],
    ['inline link', 'inline link'],
    ['relative doc, reference', '[relative doc](./demo.md), [reference'],
    ['https://autolink.example.com', 'https://autolink.example.com'],
    ['hard break line two', 'hard break  \nline two'],
    ['break. Line three', 'break.\\\nLine three'],
    ['日本語のテキスト', '日本語のテキスト'],
    ['👩‍👩‍👧 family', '👩‍👩‍👧 family'],
    ['𝒳', '𝒳'],
    ['First bullet', 'First bullet'],
    ['Nested bullet Another', 'Nested bullet\n  - Another'],
    ['Deeply nested with code', 'Deeply nested with `code`'],
    ['Ordered two Nested ordered', 'Ordered two\n   1. Nested ordered'],
    ['Starts at seven Then', 'Starts at seven\n8. Then'],
    ['Checked task with emphasis', 'Checked task with *emphasis*'],
    ['second paragraph. The second', 'second paragraph.\n\n  The second'],
    ['wraps onto a second', 'wraps\n> onto a second'],
    ['inside it. With two', 'inside it.\n> > With two'],
    ['third line. A nested', 'third line.\n>\n> > A nested'],
    ['fenced code with a language', 'fenced code with a language'],
    ['return a + b; // <not html>', 'return a + b; // <not html>'],
    ['keeps   its   spacing', 'keeps   its   spacing'],
    ['block second line', 'block\n    second line'],
    ['return f"hello {name}"', 'return f"hello {name}"'],
    ['Feature', 'Feature'],
    ['Bold cell', '**Bold** cell'],
    ['Escaped | pipe', 'Escaped \\| pipe'],
    ['italic text', '*italic* text'],
    ['Click to expand', 'Click to expand'],
    ['Hidden content with markdown', 'Hidden content with **markdown**'],
    ['Raw HTML block with inline', '<strong>Raw HTML block</strong> with <em>inline</em>'],
    ['Ctrl+C', '<kbd>Ctrl</kbd>+<kbd>C</kbd>'],
    ['marked text', '<mark>marked</mark> text'],
    ['sentence with a footnote.', 'sentence with a footnote.'],
    ['The first footnote.', 'The first footnote.'],
    ['named footnote with code', 'named footnote with `code`'],
    ['Above the rule. Below', 'Above the rule.\n\n---\n\nBelow'],
    ['Setext heading level one', 'Setext heading level one'],
    ['one Setext heading level two', 'one\n========================\n\nSetext heading level two'],
    ['Heading with code and emphasis', 'Heading with `code` and *emphasis*'],
    ['title: Kitchen sink', 'title: Kitchen sink'],
    ['Final paragraph.', 'Final paragraph.'],
  ])('%j -> %j', (needle, expected) => {
    expect(sliceFor(root, needle)).toBe(expected);
  });

  test('a selection covering an inline element at one edge includes its markup (balanced quotes)', () => {
    const src = 'Some **Bold** cell, `code` here and a [link](https://x.test) too.\n';
    const root = mount(src);
    const slice = (needle: string) => {
      const r = selectionToSource(rangeFor(root, needle), root)!;
      return src.slice(r.start, r.end);
    };
    expect(slice('Bold cell')).toBe('**Bold** cell');
    expect(slice('Some Bold')).toBe('Some **Bold**');
    expect(slice('code here')).toBe('`code` here');
    expect(slice('a link too')).toBe('a [link](https://x.test) too');
    // Fully inside the element: the plain text is already balanced.
    expect(slice('Bold')).toBe('Bold');
    // Partially covered element: nothing to balance against.
    expect(slice('old cell')).toBe('old** cell');
  });

  test('cross-block selection spanning heading, list and paragraph', () => {
    const r = selectionToSource(rangeFor(root, 'Lists First bullet'), root)!;
    expect(source.slice(r.start, r.end)).toBe('Lists\n\n- First bullet');
  });

  test('selection spanning a table row maps across cells', () => {
    const r = selectionToSource(rangeFor(root, 'Bold cell code link'), root)!;
    expect(source.slice(r.start, r.end)).toBe('**Bold** cell | `code` | [link](https://example.com)');
  });

  test('whitespace-only selection maps to null', () => {
    const range = document.createRange();
    const p = root.querySelector('p')!;
    const text = p.firstChild as Text;
    range.setStart(text, 1);
    range.setEnd(text, 1);
    expect(selectionToSource(range, root)).toBeNull();
    const ws = textNodes(root).find((n) => /^\s+$/.test(n.data))!;
    range.selectNodeContents(ws);
    expect(selectionToSource(range, root)).toBeNull();
  });

  test('element-boundary selection (like triple-click) maps to the whole block text', () => {
    const p = Array.from(root.querySelectorAll('p')).find((e) => e.textContent?.startsWith('Above'))!;
    const range = document.createRange();
    range.selectNodeContents(p);
    const r = selectionToSource(range, root)!;
    expect(source.slice(r.start, r.end)).toBe('Above the rule.');
  });

  test('selection ending at the start of the next block (browser triple-click shape)', () => {
    const above = Array.from(root.querySelectorAll('p')).find((e) => e.textContent?.startsWith('Above'))!;
    const range = document.createRange();
    range.setStart(above.firstChild!, 0);
    range.setEnd(above.nextElementSibling!.nextElementSibling!, 0);
    const r = selectionToSource(range, root)!;
    expect(source.slice(r.start, r.end)).toBe('Above the rule.');
  });

  test('a selection that starts outside the root is clipped to it', () => {
    const outside = document.createElement('p');
    outside.textContent = 'outside';
    document.body.insertBefore(outside, root);
    const range = document.createRange();
    range.setStart(outside.firstChild!, 2);
    const h1 = root.querySelector('h1')!;
    range.setEnd(h1.firstChild!, 7);
    const r = selectionToSource(range, root)!;
    expect(source.slice(r.start, r.end)).toBe('title: Kitchen sink\ntags: [fixture, markdown]\ndraft: false\n---\n\n# Kitchen');
  });
});

describe('char map invariants on kitchen-sink.md', () => {
  const root = mount(source);
  const nodes = textNodes(root);

  function decodes(offset: number, ch: string): boolean {
    if (source[offset] === ch) return true;
    const entity = /^&(?:#x[0-9a-f]+|#[0-9]+|[a-z0-9]+);/i.exec(source.slice(offset))?.[0];
    if (!entity) return false;
    const el = document.createElement('textarea');
    el.innerHTML = entity;
    return el.value.includes(ch);
  }

  function rangedAncestor(node: Node): { start: number; end: number } | null {
    for (let el = node.parentElement; el && el !== root; el = el.parentElement) {
      if (el.hasAttribute('data-src-start')) {
        return { start: Number(el.getAttribute('data-src-start')), end: Number(el.getAttribute('data-src-end')) };
      }
    }
    return null;
  }

  test('every text node has a char map of the right length', () => {
    for (const n of nodes) expect(getCharMap(n)?.length).toBe(n.length);
  });

  test('every mapped char points at the same char in the source (or an entity decoding to it)', () => {
    const bad: string[] = [];
    for (const n of nodes) {
      const map = getCharMap(n)!;
      for (let i = 0; i < n.length; i++) {
        if (map[i]! >= 0 && !decodes(map[i]!, n.data[i]!)) bad.push(`${JSON.stringify(n.data[i])}@${map[i]}`);
      }
    }
    expect(bad).toEqual([]);
  });

  test('mapped offsets are non-decreasing within a node and inside the nearest ranged ancestor', () => {
    for (const n of nodes) {
      const map = getCharMap(n)!;
      const bounds = rangedAncestor(n) ?? { start: 0, end: source.length };
      let prev = -1;
      for (const o of map) {
        if (o < 0) continue;
        expect(o).toBeGreaterThanOrEqual(prev);
        expect(o).toBeGreaterThanOrEqual(bounds.start);
        expect(o).toBeLessThan(bounds.end);
        prev = o;
      }
    }
  });

  test('only generated text is unmapped', () => {
    const unmapped = new Set<string>();
    for (const n of nodes) {
      const map = getCharMap(n)!;
      let run = '';
      for (let i = 0; i < n.length; i++) {
        if (map[i]! < 0 && /\S/.test(n.data[i]!)) run += n.data[i];
        else if (run) {
          unmapped.add(run);
          run = '';
        }
      }
      if (run) unmapped.add(run);
    }
    // Footnote section heading, the label of [^note] and back-reference arrows.
    expect([...unmapped].sort()).toEqual(['2', 'Footnotes', '↩']);
  });

  test('selecting each text node in full yields a source slice containing its chars in order', () => {
    for (const n of nodes) {
      if (!/\S/.test(n.data)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const r = selectionToSource(range, root);
      const map = getCharMap(n)!;
      if (!map.some((o) => o >= 0)) {
        expect(r).toBeNull();
        continue;
      }
      expect(r).not.toBeNull();
      for (let i = 0; i < n.length; i++) {
        if (map[i]! >= 0 && /\S/.test(n.data[i]!)) {
          expect(map[i]).toBeGreaterThanOrEqual(r!.start);
          expect(map[i]).toBeLessThan(r!.end);
        }
      }
    }
  });
});

describe('highlightRanges', () => {
  test('a source range covering a word wraps exactly that word, for every word in the doc', () => {
    const root = mount(source);
    const pristine = root.innerHTML;
    const words: { word: string; start: number; end: number }[] = [];
    for (const n of textNodes(root)) {
      const map = getCharMap(n)!;
      for (const m of n.data.matchAll(/[A-Za-z]{3,}/g)) {
        const start = map[m.index]!;
        const end = map[m.index + m[0].length - 1]! + 1;
        if (start >= 0 && source.slice(start, end) === m[0]) words.push({ word: m[0], start, end });
      }
    }
    expect(words.length).toBeGreaterThan(300);
    for (const { word, start, end } of words) {
      highlightRanges(root, [{ id: 't1', start, end }]);
      const marks = Array.from(root.querySelectorAll('mark.m-hl'));
      expect(marks.map((m) => m.textContent).join('')).toBe(word);
      clearHighlights(root);
      expect(root.querySelectorAll('mark.m-hl').length).toBe(0);
    }
    expect(root.innerHTML).toBe(pristine);
  });

  test('a range spanning inline formatting wraps each text piece', () => {
    const root = mount(source);
    const start = source.indexOf('bold with *italic*');
    highlightRanges(root, [{ id: 't1', start, end: start + 'bold with *italic*'.length, className: 'x' }]);
    const marks = Array.from(root.querySelectorAll<HTMLElement>('mark[data-thread="t1"]'));
    expect(marks.map((m) => m.textContent).join('')).toBe('bold with italic');
    expect(marks.every((m) => m.classList.contains('x'))).toBe(true);
  });

  test('overlapping ranges nest marks and each id covers its own text', () => {
    const root = mount(source);
    const base = source.indexOf('Lorem ipsum dolor sit amet');
    highlightRanges(root, [
      { id: 'a', start: base, end: base + 'Lorem ipsum dolor'.length },
      { id: 'b', start: base + 'Lorem '.length, end: base + 'Lorem ipsum dolor sit'.length },
    ]);
    const text = (id: string) =>
      Array.from(root.querySelectorAll(`mark[data-thread="${id}"]`))
        .map((m) => m.textContent)
        .join('');
    expect(text('a')).toBe('Lorem ipsum dolor');
    expect(text('b')).toBe('ipsum dolor sit');
    expect(root.querySelector('mark[data-thread="a"] mark[data-thread="b"]')?.textContent).toBe('ipsum dolor');
  });

  test('ranges inside code blocks and table cells', () => {
    const root = mount(source);
    const code = source.indexOf('return a + b;');
    const cell = source.indexOf('Escaped \\| pipe');
    highlightRanges(root, [
      { id: 'code', start: code, end: code + 'return a + b;'.length },
      { id: 'cell', start: cell, end: cell + 'Escaped \\| pipe'.length },
    ]);
    const text = (id: string) =>
      Array.from(root.querySelectorAll(`mark[data-thread="${id}"]`))
        .map((m) => m.textContent)
        .join('');
    expect(text('code')).toBe('return a + b;');
    expect(text('cell')).toBe('Escaped | pipe');
  });

  test('the selection mapping still works after highlighting', () => {
    const root = mount(source);
    const start = source.indexOf('consectetur');
    highlightRanges(root, [{ id: 'x', start, end: start + 'consectetur adipiscing'.length }]);
    const r = selectionToSource(rangeFor(root, 'ipsum dolor sit amet, consectetur adipiscing elit'), root)!;
    expect(source.slice(r.start, r.end)).toBe('ipsum dolor sit amet, consectetur adipiscing elit');
  });

  test('no mark is inserted directly into table structure or list containers', () => {
    const root = mount(source);
    highlightRanges(root, [{ id: 'all', start: 0, end: source.length }]);
    for (const mark of Array.from(root.querySelectorAll('mark'))) {
      expect(['TABLE', 'THEAD', 'TBODY', 'TR', 'UL', 'OL']).not.toContain(mark.parentElement!.tagName);
    }
  });
});

describe('robustness', () => {
  function rng(seed: number) {
    return () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
  }

  test('random DOM ranges never throw and stay in bounds', () => {
    const root = mount(source);
    const nodes = textNodes(root);
    const rand = rng(42);
    for (let k = 0; k < 3000; k++) {
      const a = nodes[Math.floor(rand() * nodes.length)]!;
      const b = nodes[Math.floor(rand() * nodes.length)]!;
      const range = document.createRange();
      const [first, second] = a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING ? [b, a] : [a, b];
      range.setStart(first, Math.floor(rand() * (first.length + 1)));
      range.setEnd(second, Math.floor(rand() * (second.length + 1)));
      if (range.collapsed && first !== second) continue;
      const r = selectionToSource(range, root);
      if (r) {
        expect(r.start).toBeGreaterThanOrEqual(0);
        expect(r.end).toBeLessThanOrEqual(source.length);
        expect(r.end).toBeGreaterThan(r.start);
      }
    }
  });

  test('random highlight ranges never throw and clear back to the original DOM', () => {
    const root = mount(source);
    const pristine = root.innerHTML;
    const rand = rng(7);
    for (let k = 0; k < 200; k++) {
      const ranges = Array.from({ length: 1 + Math.floor(rand() * 4) }, (_, i) => {
        const start = Math.floor(rand() * source.length);
        return { id: `r${i}`, start, end: start + Math.floor(rand() * 400) };
      });
      highlightRanges(root, ranges);
      clearHighlights(root);
    }
    expect(root.innerHTML).toBe(pristine);
  });

  test('random markdown soup renders and maps without throwing', () => {
    const tokens = [
      '# ', '## ', '*', '**', '_', '`', '```\n', '> ', '- ', '1. ', '| a | b |\n|---|---|\n', '[x](y)', '![i](./i.png)',
      '&amp;', '&bogus;', '&#0;', '\\', '<div>', '</div>', '<span>', '[^1]', '[^1]: note\n', '\n', '\n\n', '    ',
      'word ', 'ünï ', '😀', '---\n', '<!-- c -->', '<details>', '~~', '- [ ] ', '\t', '\r\n',
    ];
    const rand = rng(1);
    for (let k = 0; k < 150; k++) {
      let src = '';
      const len = Math.floor(rand() * 60);
      for (let i = 0; i < len; i++) src += tokens[Math.floor(rand() * tokens.length)];
      const root = mount(src);
      const nodes = textNodes(root);
      for (const n of nodes) {
        for (const o of getCharMap(n) ?? []) expect(o).toBeLessThan(Math.max(src.length, 1));
      }
      if (nodes.length) {
        const range = document.createRange();
        range.setStart(nodes[0]!, 0);
        const last = nodes[nodes.length - 1]!;
        range.setEnd(last, last.length);
        const r = selectionToSource(range, root);
        if (r) expect(r.end).toBeLessThanOrEqual(src.length);
        highlightRanges(root, [{ id: 'z', start: 0, end: src.length }]);
        clearHighlights(root);
      }
    }
  });

  test('buildSourceMap tolerates bogus data-src attributes', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p data-src-start="x" data-src-end="5">hello</p><p data-src-start="50" data-src-end="2">world</p><p data-src-start="-4" data-src-end="9999">again</p>';
    expect(() => buildSourceMap(root, 'hello world again')).not.toThrow();
    for (const n of textNodes(root)) for (const o of getCharMap(n)!) expect(o).toBeLessThan(17);
  });
});

describe('other sources', () => {
  test('CRLF line endings', () => {
    const src = '# Title\r\n\r\nFirst line\r\nsecond *line*\r\n\r\n> quoted\r\n> more\r\n';
    const root = mount(src);
    const r = selectionToSource(rangeFor(root, 'line second line'), root)!;
    expect(src.slice(r.start, r.end)).toBe('line\r\nsecond *line*');
    const q = selectionToSource(rangeFor(root, 'quoted more'), root)!;
    expect(src.slice(q.start, q.end)).toBe('quoted\r\n> more');
  });

  test('list item text starting with a digit does not align to the marker', () => {
    const src = '1. 1st place\n2. 2nd place\n\n- [x] xylophone\n';
    const root = mount(src);
    for (const needle of ['1st', '2nd place', 'xylophone']) {
      const r = selectionToSource(rangeFor(root, needle), root)!;
      expect(src.slice(r.start, r.end)).toBe(needle);
    }
  });

  test('code fence info string and raw html tag names are not aligned to', () => {
    const src = '```ts\nts.compile()\n```\n\n<summary>summary text</summary>\n\nInline <span title="s>pan">span</span> end\n';
    const root = mount(src);
    for (const needle of ['ts.compile()', 'summary text', 'span']) {
      const r = selectionToSource(rangeFor(root, needle), root)!;
      expect(src.slice(r.start, r.end)).toBe(needle);
    }
  });
});

describe('anchorUnmarked', () => {
  const src = 'Intro para.\n\n```js\nconst a = 1;\n```\n\n[ref]: https://x.test\n\nAfter ref.\n\n---\n\n| a | b |\n|---|---|\n| c | d |\n\nEnd.\n';
  const at = (needle: string) => src.indexOf(needle);

  test('ranges that render no text get an empty anchor mark at the nearest element', () => {
    const root = mount(src);
    const ranges = [
      { id: 'fence', start: at('```js'), end: at('```js') + 5 },
      { id: 'refdef', start: at('[ref]:'), end: at('After') - 2 },
      { id: 'rule', start: at('---\n'), end: at('---\n') + 3 },
      { id: 'blank', start: at('\n\nEnd') + 1, end: at('End') },
      { id: 'delim', start: at('|---|'), end: at('|---|') + 9 },
      { id: 'text', start: at('Intro'), end: at('Intro') + 5 },
    ];
    highlightRanges(root, ranges);
    anchorUnmarked(root, ranges);
    const anchor = (id: string) => root.querySelector<HTMLElement>(`mark.m-anchor[data-thread="${id}"]`);
    expect(anchor('fence')?.closest('pre')).not.toBeNull();
    expect(anchor('refdef')?.parentElement?.textContent).toContain('After ref.');
    expect(anchor('rule')?.nextElementSibling?.tagName).toBe('HR');
    expect(anchor('blank')?.parentElement?.textContent).toBe('End.');
    expect(anchor('delim')?.nextElementSibling?.tagName).toBe('TABLE');
    expect(anchor('text')).toBeNull();
    expect(root.querySelectorAll('mark.m-anchor')).toHaveLength(5);
    for (const m of root.querySelectorAll('mark.m-anchor')) expect(m.textContent).toBe('');
  });

  test('anchors are removed by clearHighlights and leave the char map untouched', () => {
    const root = mount(src);
    const before = root.innerHTML;
    const ranges = [{ id: 'rule', start: at('---\n'), end: at('---\n') + 3 }];
    highlightRanges(root, ranges);
    anchorUnmarked(root, ranges);
    expect(root.querySelector('mark.m-anchor')).not.toBeNull();
    clearHighlights(root);
    expect(root.innerHTML).toBe(before);
  });
});
