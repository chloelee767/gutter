import DOMPurify from 'dompurify';
import { Marked } from 'marked';

const marked = new Marked({ gfm: true, breaks: true, async: false });

let hooked = false;
function ensureHooks() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A' && node.getAttribute('href')) {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
    // Remote images (PR descriptions) should not tell their host which page embedded them.
    if (node.tagName === 'IMG') node.setAttribute('referrerpolicy', 'no-referrer');
  });
}

const cache = new Map<string, string>();
const CACHE_LIMIT = 500;

/** Markdown (comments, PR descriptions) -> sanitized HTML: links open in a new tab, no inline styles (no UI overlays). */
export function renderMarkdown(body: string): string {
  const hit = cache.get(body);
  if (hit !== undefined) return hit;
  ensureHooks();
  const html = DOMPurify.isSupported ? DOMPurify.sanitize(marked.parse(body) as string, { ADD_ATTR: ['target', 'referrerpolicy'], FORBID_ATTR: ['style'] }) : `<pre>${escapeHtml(body)}</pre>`;
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  cache.set(body, html);
  return html;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
