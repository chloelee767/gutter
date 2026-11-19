import { describe, expect, it } from 'vitest';
import { thread } from './comments/testdata';
import { SAME_TEXT } from './textoffsets';
import { commentableSelection, highlightsFor, isMarkdownPath, lineToOffset, linkTarget } from './rendered';

describe('isMarkdownPath', () => {
  it('accepts .md, .markdown and .mdx in any case', () => {
    expect(isMarkdownPath('A.MD')).toBe(true);
    expect(isMarkdownPath('docs/plan.markdown')).toBe(true);
    expect(isMarkdownPath('page.Mdx')).toBe(true);
  });

  it('rejects other files', () => {
    expect(isMarkdownPath('a.txt')).toBe(false);
    expect(isMarkdownPath('md')).toBe(false);
    expect(isMarkdownPath('notes.md.bak')).toBe(false);
  });
});

describe('highlightsFor', () => {
  it('includes anchored and changed threads of both granularities on the new side of the path', () => {
    const threads = [
      thread('t_line', { path: 'doc.md', resolution: { start: 0, end: 10 } }),
      thread('t_chars', { path: 'doc.md', granularity: 'chars', resolution: { state: 'changed', start: 3, end: 5 } }),
    ];
    expect(highlightsFor(threads, 'doc.md', SAME_TEXT)).toEqual([
      { id: 't_line', start: 0, end: 10, className: 'm-anchored' },
      { id: 't_chars', start: 3, end: 5, className: 'm-changed' },
    ]);
  });

  it('marks resolved threads', () => {
    const threads = [thread('t_done', { path: 'doc.md', status: 'resolved', resolution: { start: 0, end: 4 } })];
    expect(highlightsFor(threads, 'doc.md', SAME_TEXT)).toEqual([{ id: 't_done', start: 0, end: 4, className: 'm-anchored m-resolved' }]);
  });

  it('excludes orphaned, old-side and other-path threads', () => {
    const threads = [
      thread('t_orphan', { path: 'doc.md', resolution: { state: 'orphaned', start: null, end: null, startLine: null, endLine: null } }),
      thread('t_old', { path: 'doc.md', side: 'old', resolution: { start: 0, end: 4 } }),
      thread('t_other', { path: 'other.md', resolution: { start: 0, end: 4 } }),
    ];
    expect(highlightsFor(threads, 'doc.md', SAME_TEXT)).toEqual([]);
  });

  it('is empty when the model text could not be matched to the disk text', () => {
    const threads = [thread('t_line', { path: 'doc.md', resolution: { start: 0, end: 10 } })];
    expect(highlightsFor(threads, 'doc.md', null)).toEqual([]);
  });
});

describe('lineToOffset', () => {
  it('returns the offset where a 1-based line starts', () => {
    expect(lineToOffset('a\nb\nc', 1)).toBe(0);
    expect(lineToOffset('a\nb\nc', 3)).toBe(4);
  });

  it('clamps lines past the end to the end of the text', () => {
    expect(lineToOffset('a\nb', 9)).toBe(3);
  });
});

describe('linkTarget', () => {
  it('resolves a relative link against the document folder, dropping the fragment', () => {
    expect(linkTarget('/notes', 'docs/a.md', '../b.md#x')).toEqual({ kind: 'review-file', path: 'b.md' });
    expect(linkTarget('/notes', 'docs/a.md', 'sub/c.md')).toEqual({ kind: 'review-file', path: 'docs/sub/c.md' });
  });

  it('decodes escaped paths', () => {
    expect(linkTarget('/notes', 'a.md', 'my%20notes/plan%20v2.md')).toEqual({ kind: 'review-file', path: 'my notes/plan v2.md' });
  });

  it('resolves a leading slash from the root', () => {
    expect(linkTarget('/notes', 'docs/a.md', '/README.md')).toEqual({ kind: 'review-file', path: 'README.md' });
  });

  it('treats URLs with a scheme as external', () => {
    expect(linkTarget('/notes', 'a.md', 'https://x')).toEqual({ kind: 'external' });
    expect(linkTarget('/notes', 'a.md', 'mailto:me@example.com')).toEqual({ kind: 'external' });
  });

  it('refuses paths escaping the root', () => {
    expect(linkTarget('/notes', 'docs/a.md', '../../etc/passwd')).toBeNull();
    expect(linkTarget('/notes', 'a.md', '../notes-other/x.md')).toBeNull();
  });

  it('refuses encoded slashes, dot segments and NUL that would escape or confuse the root check', () => {
    expect(linkTarget('/notes', 'a.md', 'x%2F..%2F..%2Fetc%2Fpasswd')).toBeNull();
    expect(linkTarget('/notes', 'a.md', 'x%2F..%2Fb.md')).toBeNull();
    expect(linkTarget('/notes', 'a.md', 'a%00.md')).toBeNull();
    expect(linkTarget('/notes', 'a.md', 'x%5C..%5Cb.md')).toBeNull();
  });

  it('refuses links to the root itself or to nothing', () => {
    expect(linkTarget('/notes', 'a.md', '#top')).toBeNull();
    expect(linkTarget('/notes', 'docs/a.md', '..')).toBeNull();
    expect(linkTarget('/notes', 'docs/a.md', '../')).toBeNull();
  });

  it('resolves a link ending in / to a folder', () => {
    expect(linkTarget('/notes', 'a.md', 'docs/')).toEqual({ kind: 'review-dir', path: 'docs' });
    expect(linkTarget('/notes', 'docs/a.md', '../img/#x')).toEqual({ kind: 'review-dir', path: 'img' });
  });

  it('resolves against a document folder or root containing # or ?', () => {
    expect(linkTarget('/notes', 'C#/a.md', 'b.md')).toEqual({ kind: 'review-file', path: 'C#/b.md' });
    expect(linkTarget('/my#notes', 'a.md', 'b.md')).toEqual({ kind: 'review-file', path: 'b.md' });
    expect(linkTarget('/notes', 'why?/a.md', 'b.md')).toEqual({ kind: 'review-file', path: 'why?/b.md' });
  });
});

describe('commentableSelection', () => {
  it('is null when the selection maps to no source range (generated text such as a list bullet or checkbox)', () => {
    expect(commentableSelection(null, '- [ ] task\n', SAME_TEXT)).toBeNull();
  });

  it('is null when the mapped source is only whitespace', () => {
    expect(commentableSelection({ start: 5, end: 8 }, 'para.\n\n\nnext', SAME_TEXT)).toBeNull();
  });

  it('is null for an empty range', () => {
    expect(commentableSelection({ start: 3, end: 3 }, 'some text', SAME_TEXT)).toBeNull();
  });

  it('passes a range covering text through', () => {
    expect(commentableSelection({ start: 5, end: 9 }, 'some text here', SAME_TEXT)).toEqual({ start: 5, end: 9 });
  });

  it('is null when the model text could not be matched to the disk text', () => {
    expect(commentableSelection({ start: 5, end: 9 }, 'some text here', null)).toBeNull();
  });
});
