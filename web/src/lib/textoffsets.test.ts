// @vitest-environment happy-dom
import { PieceTreeTextBufferBuilder } from 'monaco-editor/editor/common/model/pieceTreeTextBuffer/pieceTreeTextBufferBuilder';
import { describe, expect, test } from 'vitest';
import { thread } from './comments/testdata';
import { renderMarkdown } from './render/markdown';
import { buildSourceMap, selectionToSource } from './render/sourcemap';
import { commentableSelection, highlightsFor } from './rendered';
import { textOffsets } from './textoffsets';

/** The text `monaco.editor.createModel(disk).getValue()` returns. */
function monacoText(disk: string): string {
  const builder = new PieceTreeTextBufferBuilder();
  builder.acceptChunk(disk);
  const { textBuffer } = builder.finish(true).create(1 /* DefaultEndOfLine.LF */);
  return textBuffer.getLinesContent().join(textBuffer.getEOL());
}

describe('textOffsets', () => {
  test.each([
    ['LF', '# T\n\nWe migrate the orders DB first.\n'],
    ['CRLF', '# T\r\n\r\nWe migrate the orders DB first.\r\n'],
    ['BOM', '\uFEFF# T\n\nWe migrate the orders DB first.\n'],
    ['BOM + CRLF', '\uFEFF# T\r\n\r\nWe migrate the orders DB first.\r\n'],
    ['mixed EOL', '# T\r\n\nline a\r\nline b\nline c\n\nWe migrate the orders DB first.\n'],
    ['lone CR', '# T\r\rline a\rWe migrate the orders DB first.\n'],
  ])('%s: a phrase maps between the model and the disk text', (_, disk) => {
    const model = monacoText(disk);
    const offsets = textOffsets(disk, model)!;
    const inDisk = { start: disk.indexOf('orders DB'), end: disk.indexOf('orders DB') + 9 };
    const inModel = { start: model.indexOf('orders DB'), end: model.indexOf('orders DB') + 9 };

    expect({ start: offsets.toDisk(inModel.start), end: offsets.toDisk(inModel.end) }).toEqual(inDisk);
    expect({ start: offsets.toModel(inDisk.start), end: offsets.toModel(inDisk.end) }).toEqual(inModel);
  });

  test('every model offset round-trips through the disk text of a mixed-EOL file with a BOM', () => {
    const disk = '\uFEFFa\r\nb\nc\rd\n\ne \u{1F680} f';
    const model = monacoText(disk);
    const offsets = textOffsets(disk, model)!;

    for (let i = 0; i <= model.length; i++) expect(offsets.toModel(offsets.toDisk(i))).toBe(i);
  });

  test('the ends of the text map to each other', () => {
    const disk = '\uFEFFa\r\nb\n';
    const model = monacoText(disk);
    const offsets = textOffsets(disk, model)!;

    expect(offsets.toModel(0)).toBe(0);
    expect(offsets.toModel(1)).toBe(0);
    expect(offsets.toDisk(0)).toBe(1);
    expect(offsets.toModel(disk.length)).toBe(model.length);
    expect(offsets.toDisk(model.length)).toBe(disk.length);
  });

  test('an offset inside a line break that the model shortened maps to that break in the model', () => {
    const disk = 'a\r\nb\nc\n';
    const model = monacoText(disk);
    const offsets = textOffsets(disk, model)!;

    expect(model).toBe('a\nb\nc\n');
    expect(offsets.toModel(1)).toBe(1);
    expect(offsets.toModel(2)).toBe(2);
    expect(offsets.toModel(3)).toBe(2);
  });

  test('is null when the model is not the disk text (edited)', () => {
    expect(textOffsets('# T\n\nWe migrate.\n', '# T\n\nWe migrated.\n')).toBeNull();
    expect(textOffsets('a\nb\n', 'a\n')).toBeNull();
  });
});

function renderInto(model: string): HTMLElement {
  document.body.innerHTML = '';
  const root = document.createElement('div');
  root.innerHTML = renderMarkdown(model);
  document.body.appendChild(root);
  buildSourceMap(root, model);
  return root;
}

function rangeOver(root: HTMLElement, needle: string): Range {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const at = node.data.indexOf(needle);
    if (at >= 0) {
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + needle.length);
      return range;
    }
  }
  throw new Error(`"${needle}" is not in the rendered document`);
}

// The rendered view shows Monaco's text of the file; the server anchors threads on the disk text.
describe('commenting on selected text in the rendered view', () => {
  test.each([
    ['LF', '# T\n\nWe migrate the orders DB first.\n', 'orders DB'],
    ['CRLF', '# T\r\n\r\nWe migrate the orders DB first.\r\nNext line\r\n', 'orders DB'],
    ['BOM', '\uFEFF# T\n\nWe migrate the orders DB first.\n', 'orders DB'],
    ['BOM, an emoji', '\uFEFF# T\n\nShip \u{1F680} now\n', '\u{1F680}'],
    ['mixed EOL', '# T\r\n\nline a\nline b\nline c\n\nWe migrate the orders DB first.\n', 'orders DB'],
    ['lone CR', '# T\r\rline a\rline b\r\rWe migrate the orders DB first.\n', 'orders DB'],
  ])('%s: the range sent is the selected disk text, and its highlight is the selected text', (_, disk, needle) => {
    const model = monacoText(disk);
    const offsets = textOffsets(disk, model);
    const root = renderInto(model);

    const range = commentableSelection(selectionToSource(rangeOver(root, needle), root), model, offsets)!;
    const [highlight] = highlightsFor([thread('t1', { path: 'a.md', granularity: 'chars', resolution: range })], 'a.md', offsets);

    expect(disk.slice(range.start, range.end)).toBe(needle);
    expect(model.slice(highlight!.start, highlight!.end)).toBe(needle);
  });
});
