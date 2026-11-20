// Monaco's model of a file is not always the file's text: it drops a leading BOM, and when a file mixes line
// breaks (or has a lone \r) it turns every break into one EOL. Comment offsets are into the text on disk (the
// server anchors on it), so offsets read from the model or shown in it are translated through this map.

export interface TextOffsets {
  toModel(diskOffset: number): number;
  toDisk(modelOffset: number): number;
}

/** A stretch of identical text in both versions. Between two runs is a line break (or the BOM) that differs. */
interface Run {
  disk: number;
  model: number;
  length: number;
}

/** The model holds the disk text as is (as after a save, which writes the model's text). */
export const SAME_TEXT: TextOffsets = { toModel: (d) => d, toDisk: (m) => m };

const LINE_BREAK = /\r\n|\r|\n/g;
const BOM = '\uFEFF';

/** null when `model` is not `disk` with a BOM dropped and line breaks changed (e.g. it has unsaved edits). */
export function textOffsets(disk: string, model: string): TextOffsets | null {
  const runs = alignRuns(disk, model);
  return runs && { toModel: (d) => translate(runs, d, 'disk', 'model'), toDisk: (m) => translate(runs, m, 'model', 'disk') };
}

function alignRuns(disk: string, model: string): Run[] | null {
  if (disk === model) return [{ disk: 0, model: 0, length: disk.length }];
  let d = disk.startsWith(BOM) && !model.startsWith(BOM) ? BOM.length : 0;
  let m = 0;
  const runs: Run[] = [{ disk: 0, model: 0, length: 0 }];
  let run: Run = { disk: d, model: m, length: 0 };
  for (;;) {
    const diskBreak = nextBreak(disk, d);
    const modelBreak = nextBreak(model, m);
    const lineLength = diskBreak.index - d;
    if (lineLength !== modelBreak.index - m || disk.slice(d, diskBreak.index) !== model.slice(m, modelBreak.index)) return null;
    if (!diskBreak.text || !modelBreak.text) {
      if (diskBreak.text !== modelBreak.text) return null;
      run.length += lineLength;
      runs.push(run);
      return runs;
    }
    d = diskBreak.index + diskBreak.text.length;
    m = modelBreak.index + modelBreak.text.length;
    if (diskBreak.text === modelBreak.text) {
      run.length += lineLength + diskBreak.text.length;
    } else {
      run.length += lineLength;
      runs.push(run);
      run = { disk: d, model: m, length: 0 };
    }
  }
}

function nextBreak(text: string, from: number): { index: number; text: string } {
  LINE_BREAK.lastIndex = from;
  const match = LINE_BREAK.exec(text);
  return match ? { index: match.index, text: match[0] } : { index: text.length, text: '' };
}

/**
 * Inside a run the offset moves by the same amount; inside the gap after it (a line break written differently)
 * it lands at the same distance into the other version's break, at most at its end.
 */
function translate(runs: Run[], offset: number, from: 'disk' | 'model', to: 'disk' | 'model'): number {
  let lo = 0;
  let hi = runs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (runs[mid]![from] <= offset) lo = mid;
    else hi = mid - 1;
  }
  const run = runs[lo]!;
  const intoRun = offset - run[from];
  if (intoRun <= run.length) return run[to] + intoRun;
  const next = runs[lo + 1];
  const gapStart = run[to] + run.length;
  const gapLength = next ? next[to] - gapStart : 0;
  return gapStart + Math.min(intoRun - run.length, gapLength);
}
