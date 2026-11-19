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

export interface RenderOptions {
  /** Absolute path of the markdown file; enables relative image/link rewriting. */
  docPath?: string;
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
const MARKDOWN_RE = /\.(md|markdown|mdx)$/i;

function dirname(path: string): string {
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

/** Resolves a relative URL path against an absolute directory. Returns the decoded absolute path. */
export function resolveRelativePath(dir: string, rel: string): string {
  const url = new URL(rel, `file://${encodeURI(dir.endsWith('/') ? dir : dir + '/')}`);
  return decodeURIComponent(url.pathname);
}

const rewriteUrls: Plugin<[{ docPath?: string }], HastRoot> =
  ({ docPath }) =>
  (tree) => {
    const dir = docPath ? dirname(docPath) : null;
    visit(tree, 'element', (node: Element) => {
      if (node.tagName === 'img') {
        const src = node.properties?.src;
        if (dir && typeof src === 'string' && src && !EXTERNAL_RE.test(src)) {
          const abs = src.startsWith('/') ? decodeURIComponent(src) : resolveRelativePath(dir, src);
          node.properties.src = `/api/asset?path=${encodeURIComponent(abs)}`;
        }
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
        const [pathPart, hash] = splitHash(href);
        if (dir && MARKDOWN_RE.test(pathPart)) {
          const abs = pathPart.startsWith('/') ? decodeURIComponent(pathPart) : resolveRelativePath(dir, pathPart);
          node.properties.href = `/?file=${encodeURIComponent(abs)}${hash}`;
          node.properties.dataMarginDoc = abs;
        }
      }
    });
  };

function splitHash(href: string): [string, string] {
  const i = href.indexOf('#');
  return i === -1 ? [href, ''] : [href.slice(0, i), href.slice(i)];
}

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
    .use(rewriteUrls, { docPath: options.docPath });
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
