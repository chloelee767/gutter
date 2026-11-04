import { describe, expect, it } from 'vitest';
import { coarseRanges, diffSegments, insertedRanges, type Segment } from './diff.js';

function render(oldText: string, newText: string, segments: Segment[]): string[] {
  let oldPos = 0;
  let newPos = 0;
  return segments.map((s) => {
    const before = oldText.slice(oldPos, (oldPos += s.oldLength));
    const after = newText.slice(newPos, (newPos += s.newLength));
    return s.equal ? `=${before}` : `-${before}+${after}`;
  });
}

describe('diffSegments', () => {
  it('accounts for every character of both texts', () => {
    const oldText = 'one\ntwo\nthree\nfour\n';
    const newText = 'zero\none\n2\nthree\nfour';
    const segments = diffSegments(oldText, newText);
    expect(segments.reduce((n, s) => n + s.oldLength, 0)).toBe(oldText.length);
    expect(segments.reduce((n, s) => n + s.newLength, 0)).toBe(newText.length);
  });

  it('refines a changed line down to the changed characters', () => {
    const oldText = '# Title\n\n| payments | Kafka | 5 |\n\nEnd.\n';
    const newText = '# Title\n\n| payments | PubSub | 5 |\n\nEnd.\n';
    expect(render(oldText, newText, diffSegments(oldText, newText))).toEqual([
      '=# Title\n\n| payments | ',
      '-Kafka+PubSub',
      '= | 5 |\n\nEnd.\n',
    ]);
  });

  it('keeps look-alike lines with their own unique neighbours when blocks move', () => {
    const block = (name: string) => `## ${name}\nStatus: open\n`;
    const oldText = block('A') + block('B') + block('C');
    const newText = block('C') + block('A') + block('B');
    expect(insertedRanges(diffSegments(oldText, newText))).toEqual([{ start: 0, end: block('C').length }]);
  });

  it('aligns repeated blocks when no line is unique', () => {
    const body = 'alpha beta\ngamma delta\n';
    const oldText = Array.from({ length: 3 }, (_, i) => `## Section ${i}\n${body}`).join('');
    const newText = Array.from({ length: 3 }, (_, i) => `## Part ${i}\n${body}`).join('');
    const changed = render(oldText, newText, diffSegments(oldText, newText)).filter((s) => !s.startsWith('='));
    expect(changed).toEqual(['-Section+Part', '-Section+Part', '-Section+Part']);
  });

  it('matches lines across a CRLF switch, marking only the inserted carriage returns', () => {
    const oldText = 'one\ntwo\n';
    const newText = 'one\r\ntwo\r\n';
    expect(render(oldText, newText, diffSegments(oldText, newText))).toEqual(['=one', '-+\r', '=\ntwo', '-+\r', '=\n']);
  });

  it('keeps a block with the neighbour it was glued to when a copy is pasted next to it', () => {
    const block = 'Returns 200.\nRequires auth.\n';
    const oldText = `# API\n\n${block}Limit 10.\n`;
    const newText = `# API\n\n${block}Limit 50.\n\n${block}Limit 10.\n`;
    const [inserted, ...rest] = insertedRanges(diffSegments(oldText, newText));
    expect(rest).toEqual([]);
    expect(newText.slice(inserted!.start, inserted!.end)).toBe(`\n${block}Limit 50.\n`);
  });

  it('does not pair a moved line with the look-alike that took its slot', () => {
    const oldText = '- checkout: 200ms\n- search: 500ms\n- payments: 300ms\n- account: 250ms\n';
    const newText = '- account: 250ms\n- checkout: 200ms\n- payments: 300ms\n- search: 500ms\n';
    const changed = render(oldText, newText, diffSegments(oldText, newText)).filter((s) => !s.startsWith('='));
    expect(changed).toEqual(['-+- account: 250ms\n', '-- search: 500ms\n+', '-- account: 250ms\n+', '-+- search: 500ms\n']);
  });

  it('pairs edited lines by similarity, not position, when a list is reordered', () => {
    const oldText = '- alpha one\n- beta two\n- gamma three\n';
    const newText = '- beta two!\n- gamma three!\n- alpha one!\n';
    const changed = render(oldText, newText, diffSegments(oldText, newText)).filter((s) => !s.startsWith('='));
    expect(changed).toEqual(['-- alpha one\n+', '-+!', '-+!', '-+- alpha one!\n']);
  });

  it('leaves a replacement too big to refine coarse, and out of the inserted ranges', () => {
    const oldText = 'x'.repeat(150_000) + '\n';
    const newText = 'y'.repeat(150_000) + '\n';
    const segments = diffSegments(oldText, newText);
    expect(coarseRanges(segments)).toEqual([{ start: 0, end: 150_000 }]);
    expect(insertedRanges(segments)).toEqual([]);
  });
});

