// Ported from margin: web/src/lib/render/markdown.test.ts (keep in sync).
// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest';
import { renderMarkdown, resolveRelativePath } from './markdown';

function dom(md: string, docPath = '/home/me/notes/plan.md'): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = renderMarkdown(md, { docPath });
  return el;
}

describe('renderMarkdown', () => {
  test('stamps source positions that survive sanitize', () => {
    const el = dom('Hello *world*');
    const em = el.querySelector('em')!;
    expect(em.getAttribute('data-src-start')).toBe('6');
    expect(em.getAttribute('data-src-end')).toBe('13');
  });

  test('positions can be turned off (comment bodies)', () => {
    const el = document.createElement('div');
    el.innerHTML = renderMarkdown('Hello *world*', { positions: false });
    expect(el.querySelector('[data-src-start]')).toBeNull();
  });

  test('drops <style> elements including their content', () => {
    const el = dom('Before\n\n<style>.x { color: red }</style>\n\nAfter <style>p{}</style> inline');
    expect(el.querySelector('style')).toBeNull();
    expect(el.textContent).not.toContain('color');
    expect(el.textContent).not.toContain('p{}');
  });

  test('strips scripts and event handlers', () => {
    const el = dom('<script>alert(1)</script>\n\n<img src="x.png" onerror="alert(1)">\n\n[x](javascript:alert(1))');
    expect(el.querySelector('script')).toBeNull();
    expect(el.querySelector('img')!.getAttribute('onerror')).toBeNull();
    expect(el.querySelector('a')!.getAttribute('href')).toBeNull();
  });

  test('relative images go through /api/asset resolved against the doc directory', () => {
    const el = dom('![a](./img/a%20b.png) ![b](../b.png) ![c](https://x.test/c.png)');
    const srcs = Array.from(el.querySelectorAll('img')).map((i) => i.getAttribute('src'));
    expect(srcs).toEqual([
      `/api/asset?path=${encodeURIComponent('/home/me/notes/img/a b.png')}`,
      `/api/asset?path=${encodeURIComponent('/home/me/b.png')}`,
      'https://x.test/c.png',
    ]);
  });

  test('links to markdown files open in margin; external links open in a new tab', () => {
    const el = dom('[a](other.md#sec) [b](https://example.com) [c](#local) [d](./img.png)');
    const [a, b, c, d] = Array.from(el.querySelectorAll('a'));
    expect(a!.getAttribute('href')).toBe(`/?file=${encodeURIComponent('/home/me/notes/other.md')}#sec`);
    expect(a!.getAttribute('data-margin-doc')).toBe('/home/me/notes/other.md');
    expect(b!.getAttribute('target')).toBe('_blank');
    expect(b!.getAttribute('rel')).toBe('noopener noreferrer');
    expect(c!.getAttribute('href')).toBe('#local');
    expect(d!.getAttribute('href')).toBe('./img.png');
  });

  test('frontmatter renders as a subtle block, code gets highlighted', () => {
    const el = dom('---\na: 1\n---\n\n```js\nconst x = 1;\n```\n');
    expect(el.querySelector('pre.frontmatter code')!.textContent).toBe('a: 1');
    expect(el.querySelector('code.language-js .hljs-keyword')!.textContent).toBe('const');
  });

  test('task lists keep checkbox state; footnotes render', () => {
    const el = dom('- [x] done\n- [ ] todo\n\nText[^1]\n\n[^1]: Note.');
    const boxes = Array.from(el.querySelectorAll<HTMLInputElement>('input[type=checkbox]'));
    expect(boxes.map((b) => b.hasAttribute('checked'))).toEqual([true, false]);
    expect(el.querySelector('section.footnotes li')!.textContent).toContain('Note.');
  });

  test('unknown code languages do not throw', () => {
    expect(() => renderMarkdown('```nope-lang\nx\n```')).not.toThrow();
  });
});

test('resolveRelativePath', () => {
  expect(resolveRelativePath('/a/b', './c/d.md')).toBe('/a/b/c/d.md');
  expect(resolveRelativePath('/a/b/', '../x y.md')).toBe('/a/x y.md');
  expect(resolveRelativePath('/a b', 'c%20d.md')).toBe('/a b/c d.md');
});
