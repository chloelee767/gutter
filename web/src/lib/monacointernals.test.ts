// Canary for an upgrade of monaco-editor: the private methods listed in monaco-internals.d.ts must still exist.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function monacoSource(path: string): string {
  return readFileSync(new URL(`../../../node_modules/monaco-editor/esm/vs/editor/${path}`, import.meta.url), 'utf8');
}

describe('Monaco internals gutter relies on', () => {
  it('the Mod+click contribution calls its own gotoDefinition method', () => {
    const source = monacoSource('contrib/gotoSymbol/browser/link/goToDefinitionAtPosition.js');
    expect(source).toContain("static { this.ID = 'editor.contrib.gotodefinitionatposition'; }");
    expect(source).toContain('this.gotoDefinition(');
    expect(source).toContain('async gotoDefinition(position, openToSide)');
  });

  it('the diff widget has collapseAllUnchangedRegions and _diffModel', () => {
    const source = monacoSource('browser/widget/diffEditor/diffEditorWidget.js');
    expect(source).toContain('collapseAllUnchangedRegions()');
    expect(source).toContain('this._diffModel = ');
  });

  it('the diff view model has unchangedRegions and reveals a line hidden in one', () => {
    const source = monacoSource('browser/widget/diffEditor/diffEditorViewModel.js');
    expect(source).toContain('this.unchangedRegions = ');
    expect(source).toContain('ensureModifiedLineIsVisible(lineNumber, preference, tx)');
    expect(source).toContain('ensureOriginalLineIsVisible(lineNumber, preference, tx)');
  });
});
