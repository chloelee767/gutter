import { SemanticTokenModifiers, SemanticTokenTypes, type ClientCapabilities, type SymbolKind } from 'vscode-languageserver-protocol/node';

const symbolKinds = Array.from({ length: 26 }, (_, i) => (i + 1) as SymbolKind);

/** Rich capabilities so servers enable everything the web client uses (Monaco providers). */
export const clientCapabilities: ClientCapabilities = {
  general: {
    positionEncodings: ['utf-16'],
    markdown: { parser: 'marked', version: '18' },
  },
  window: {
    workDoneProgress: true,
    showMessage: { messageActionItem: { additionalPropertiesSupport: false } },
    showDocument: { support: false },
  },
  workspace: {
    configuration: true,
    workspaceFolders: true,
    applyEdit: false,
    didChangeConfiguration: { dynamicRegistration: true },
    didChangeWatchedFiles: { dynamicRegistration: true, relativePatternSupport: true },
    symbol: {
      dynamicRegistration: false,
      symbolKind: { valueSet: symbolKinds },
      tagSupport: { valueSet: [1] },
      resolveSupport: { properties: ['location.range'] },
    },
    semanticTokens: { refreshSupport: false },
    codeLens: { refreshSupport: false },
    inlayHint: { refreshSupport: false },
    diagnostics: { refreshSupport: false },
    workspaceEdit: { documentChanges: false },
  },
  textDocument: {
    synchronization: { dynamicRegistration: false, didSave: true, willSave: false, willSaveWaitUntil: false },
    hover: { dynamicRegistration: false, contentFormat: ['markdown', 'plaintext'] },
    definition: { dynamicRegistration: false, linkSupport: true },
    declaration: { dynamicRegistration: false, linkSupport: true },
    typeDefinition: { dynamicRegistration: false, linkSupport: true },
    implementation: { dynamicRegistration: false, linkSupport: true },
    references: { dynamicRegistration: false },
    documentHighlight: { dynamicRegistration: false },
    documentSymbol: {
      dynamicRegistration: false,
      hierarchicalDocumentSymbolSupport: true,
      symbolKind: { valueSet: symbolKinds },
      tagSupport: { valueSet: [1] },
      labelSupport: true,
    },
    semanticTokens: {
      dynamicRegistration: false,
      requests: { full: { delta: false }, range: true },
      tokenTypes: Object.values(SemanticTokenTypes),
      tokenModifiers: Object.values(SemanticTokenModifiers),
      formats: ['relative'],
      overlappingTokenSupport: false,
      multilineTokenSupport: true,
      augmentsSyntaxTokens: true,
    },
    callHierarchy: { dynamicRegistration: false },
    foldingRange: { dynamicRegistration: false, lineFoldingOnly: true },
    signatureHelp: {
      dynamicRegistration: false,
      signatureInformation: {
        documentationFormat: ['markdown', 'plaintext'],
        parameterInformation: { labelOffsetSupport: true },
        activeParameterSupport: true,
      },
      contextSupport: true,
    },
    codeLens: { dynamicRegistration: false },
    publishDiagnostics: { relatedInformation: false },
  },
};
