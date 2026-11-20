// Monaco internals used by tests to get the text a model holds for a file, without a DOM-backed editor.
declare module 'monaco-editor/editor/common/model/pieceTreeTextBuffer/pieceTreeTextBufferBuilder' {
  export class PieceTreeTextBufferBuilder {
    acceptChunk(chunk: string): void;
    finish(normalizeEOL?: boolean): {
      create(defaultEOL: number): { textBuffer: { getLinesContent(): string[]; getEOL(): string } };
    };
  }
}
