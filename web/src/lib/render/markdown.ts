// Ported from margin: web/src/lib/render/markdown.ts (keep in sync).
import { unified, type Plugin } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkFrontmatter from 'remark-frontmatter';
import remarkRehype, { type Options as RemarkRehypeOptions } from 'remark-rehype';
import rehypeRaw from 'rehype-raw';
import rehypeHighlight from 'rehype-highlight';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import { toHtml } from 'hast-util-to-html';
import { visit } from 'unist-util-visit';
import type { Element, Root as HastRoot } from 'hast';

type Handler = NonNullable<NonNullable<RemarkRehypeOptions['handlers']>['root']>;

export const SRC_START_ATTR = 'data-src-start';
export const SRC_END_ATTR = 'data-src-end';

/**
 * Applied after sanitizing: the returned href and attrs reach the DOM as they are. Return only URLs and attribute
 * values the caller built itself (never the input href), and no event-handler or style attributes.
 */
export type RewriteUrl = (
  kind: 'img' | 'link',
  href: string,
) => { href: string; attrs?: Record<string, string> } | null;

export interface RenderOptions {
  /** Rewrites relative image sources and link hrefs (as written in the source); null leaves the URL unchanged. */
  rewriteUrl?: RewriteUrl;
  /** Stamp data-src-start/end on elements (needed for the DOM <-> source map). Default true. */
  positions?: boolean;
}

const schema = {
  ...defaultSchema,
  // Drop the contents of <style> too, not just the tag (it would show as text).
  strip: [...(defaultSchema.strip ?? []), 'style'],
  tagNames: [...(defaultSchema.tagNames ?? []), 'mark', 'u', 'abbr', 'figure', 'figcaption'],
  attributes: {
    ...defaultSchema.attributes,
    '*': [...(defaultSchema.attributes?.['*'] ?? []), 'className', 'dataSrcStart', 'dataSrcEnd'],
    input: [...(defaultSchema.attributes?.input ?? []), 'checked'],
  },
};

const frontmatterHandler: Handler = (_state, node) => {
  const value = String((node as { value?: string }).value ?? '');
  const code: Element = {
    type: 'element',
    tagName: 'code',
    properties: { className: ['language-yaml'] },
    children: [{ type: 'text', value }],
    position: node.position,
  };
  return {
    type: 'element',
    tagName: 'pre',
    properties: { className: ['frontmatter'] },
    children: [code],
    position: node.position,
  };
};

/** Copies hast positions into properties so they survive rehype-sanitize (which drops `position`). */
const stampPositions: Plugin<[], HastRoot> = () => (tree) => {
  visit(tree, 'element', (node: Element) => {
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;
    if (typeof start === 'number' && typeof end === 'number' && end >= start) {
      node.properties = { ...node.properties, dataSrcStart: start, dataSrcEnd: end };
    }
  });
};

const EXTERNAL_RE = /^[a-z][a-z0-9+.-]*:|^\/\//i;

/** Resolves a relative URL path against an absolute directory. Returns the decoded absolute path. */
export function resolveRelativePath(dir: string, rel: string): string {
  // Per segment: encodeURI keeps `#` and `?`, which would end the base path.
  const base = (dir.endsWith('/') ? dir : dir + '/').split('/').map(encodeURIComponent).join('/');
  const url = new URL(rel, `file://${base}`);
  return decodeURIComponent(url.pathname);
}

const rewriteUrls: Plugin<[{ rewriteUrl?: RewriteUrl }], HastRoot> =
  ({ rewriteUrl }) =>
  (tree) => {
    const apply = (node: Element, kind: 'img' | 'link', prop: 'src' | 'href', url: string) => {
      const rewritten = rewriteUrl?.(kind, url);
      if (!rewritten) return;
      node.properties[prop] = rewritten.href;
      Object.assign(node.properties, rewritten.attrs);
    };
    visit(tree, 'element', (node: Element) => {
      if (node.tagName === 'img') {
        const src = node.properties?.src;
        if (typeof src === 'string' && src && !EXTERNAL_RE.test(src)) apply(node, 'img', 'src', src);
        node.properties.loading = 'lazy';
      }
      if (node.tagName === 'a') {
        const href = node.properties?.href;
        if (typeof href !== 'string' || !href) return;
        if (EXTERNAL_RE.test(href)) {
          if (/^https?:|^\/\//i.test(href)) {
            node.properties.target = '_blank';
            node.properties.rel = ['noopener', 'noreferrer'];
          }
          return;
        }
        if (href.startsWith('#')) return;
        apply(node, 'link', 'href', href);
      }
    });
  };

function processor(options: RenderOptions) {
  const withPositions = options.positions !== false;
  return unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkFrontmatter, ['yaml'])
    .use(remarkRehype, {
      allowDangerousHtml: true,
      // rehype-sanitize prefixes ids itself; avoid "user-content-user-content-".
      clobberPrefix: '',
      handlers: { yaml: frontmatterHandler } as RemarkRehypeOptions['handlers'],
    })
    .use(rehypeRaw)
    .use(withPositions ? stampPositions : () => undefined)
    .use(rehypeHighlight, { detect: false })
    .use(rehypeSanitize, schema)
    .use(rewriteUrls, { rewriteUrl: options.rewriteUrl });
}

export function renderMarkdownToHast(source: string, options: RenderOptions = {}): HastRoot {
  const proc = processor(options);
  return proc.runSync(proc.parse(source)) as HastRoot;
}

export function renderMarkdown(source: string, options: RenderOptions = {}): string {
  try {
    return toHtml(renderMarkdownToHast(source, options));
  } catch (err) {
    console.error('margin: markdown render failed', err);
    return `<pre ${SRC_START_ATTR}="0" ${SRC_END_ATTR}="${source.length}">${escapeHtml(source)}</pre>`;
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
