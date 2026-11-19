// Monaco adapters shared by the vim commands and the editor controller (no app imports, so no import cycles).
import { monaco } from '../monaco';
import { nearestShownLine, type TextLines } from './motions';

type ICodeEditor = monaco.editor.ICodeEditor;

export function textLines(model: monaco.editor.ITextModel): TextLines {
  return { lineCount: model.getLineCount(), lineText: (line) => model.getLineContent(line) };
}

// Monaco's horizontal reveal keeps this much room left of the cursor (ViewLines.HORIZONTAL_EXTRA_PX, not exported).
const REVEAL_LEFT_PADDING_PX = 30;

/** Horizontal-only reveal: revealPosition also scrolls vertically to fit its padding (sticky lines, an extra row below). */
export function revealColumn(editor: ICodeEditor, pos: monaco.IPosition): void {
  const left = editor.getOffsetForColumn(pos.lineNumber, pos.column);
  if (left < 0) return;
  const { contentWidth, verticalScrollbarWidth } = editor.getLayoutInfo();
  const viewportWidth = contentWidth - verticalScrollbarWidth;
  const scrollLeft = editor.getScrollLeft();
  const boxStart = Math.max(0, left - REVEAL_LEFT_PADDING_PX);
  const boxEnd = left + editor.getOption(monaco.editor.EditorOption.revealHorizontalRightPadding);
  if (boxStart < scrollLeft) editor.setScrollLeft(boxStart, monaco.editor.ScrollType.Immediate);
  else if (boxEnd > scrollLeft + viewportWidth) editor.setScrollLeft(boxEnd - viewportWidth, monaco.editor.ScrollType.Immediate);
}

/**
 * A cursor inside a hidden unchanged region goes to the nearest shown line (first non-blank). Call it once the
 * cursor was revealed, so the lines around it are the visible ranges. true = moved.
 */
export function moveCursorToShownLine(editor: ICodeEditor): boolean {
  const model = editor.getModel();
  const pos = editor.getPosition();
  if (!model || !pos) return false;
  const shown = editor.getVisibleRanges().map((r) => ({ start: r.startLineNumber, end: r.endLineNumber }));
  const line = nearestShownLine(shown, pos.lineNumber);
  if (line === null || line === pos.lineNumber) return false;
  editor.setPosition({ lineNumber: line, column: model.getLineFirstNonWhitespaceColumn(line) || 1 }, 'vim');
  return true;
}
