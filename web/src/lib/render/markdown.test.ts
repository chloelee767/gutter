// Ported from margin: web/src/lib/render/markdown.test.ts (keep in sync).
// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest';
import { renderMarkdown, resolveRelativePath, type RenderOptions } from './markdown';

function dom(md: string, options: RenderOptions = {}): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = renderMarkdown(md, options);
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

  test('rewriteUrl rewrites relative image sources', () => {
    const el = dom('![a](./img/a%20b.png) ![b](https://x.test/b.png)', {
      rewriteUrl: (kind, href) => (kind === 'img' ? { href: `/asset?path=${href}` } : null),
    });
    const [a, b] = Array.from(el.querySelectorAll('img'));
    expect(a!.getAttribute('src')).toBe('/asset?path=./img/a%20b.png');
    expect(a!.getAttribute('loading')).toBe('lazy');
    expect(b!.getAttribute('src')).toBe('https://x.test/b.png');
  });

  test('rewriteUrl rewrites relative links and adds its attributes; external links open in a new tab', () => {
    const el = dom('[a](b.md#sec) [b](https://example.com) [c](#local)', {
      rewriteUrl: (kind) => (kind === 'link' ? { href: '/x', attrs: { 'data-gutter-path': 'docs/b.md' } } : null),
    });
    const [a, b, c] = Array.from(el.querySelectorAll('a'));
    expect(a!.getAttribute('href')).toBe('/x');
    expect(a!.getAttribute('data-gutter-path')).toBe('docs/b.md');
    expect(b!.getAttribute('href')).toBe('https://example.com');
    expect(b!.getAttribute('target')).toBe('_blank');
    expect(b!.getAttribute('rel')).toBe('noopener noreferrer');
    expect(c!.getAttribute('href')).toBe('#local');
  });

  test('rewriteUrl receives the URL as written; returning null leaves it unchanged', () => {
    const seen: string[] = [];
    const el = dom('[a](./img.png) ![b](../b.png)', {
      rewriteUrl: (kind, href) => {
        seen.push(`${kind} ${href}`);
        return null;
      },
    });
    expect(seen).toEqual(['link ./img.png', 'img ../b.png']);
    expect(el.querySelector('a')!.getAttribute('href')).toBe('./img.png');
    expect(el.querySelector('img')!.getAttribute('src')).toBe('../b.png');
  });

  test('without rewriteUrl relative URLs are left as written', () => {
    const el = dom('[a](b.md) ![b](./b.png)');
    expect(el.querySelector('a')!.getAttribute('href')).toBe('b.md');
    expect(el.querySelector('img')!.getAttribute('src')).toBe('./b.png');
  });

  test('sanitize strips data-gutter-path written in the markdown source', () => {
    const el = dom('<a href="https://example.com" data-gutter-path="docs/b.md">x</a>');
    expect(el.querySelector('a')!.hasAttribute('data-gutter-path')).toBe(false);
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
  expect(resolveRelativePath('/notes/C#', 'b.md')).toBe('/notes/C#/b.md');
  expect(resolveRelativePath('/my?notes/50%', '../x.md')).toBe('/my?notes/x.md');
});
