import {
  createConnection,
  TextDocuments,
  Diagnostic,
  DiagnosticSeverity,
  DidChangeConfigurationNotification,
  ProposedFeatures,
  InitializeParams,
  DidChangeConfigurationParams,
  CompletionItem as LSPCompletionItem,
  CompletionItemKind,
  TextDocumentPositionParams,
  Hover,
  MarkupKind,
  Location,
  PrepareRenameParams,
  RenameParams,
  ReferenceParams,
  SignatureHelpParams,
  SignatureHelp,
  DocumentFormattingParams,
  CodeActionParams,
  CodeAction,
  CodeActionKind,
  TextEdit,
  WorkspaceEdit,
  Range,
} from 'vscode-languageserver/node.js';
import { pathToFileURL } from 'url';
import { TextDocument } from 'vscode-languageserver-textdocument';
import {
  Lexer,
  Parser,
  TypeChecker,
  ProjectWorkspace,
  NodeSystemHost,
  getHoverInformation,
  getCompletionInformation,
  getDefinitionLocation,
  getRenameLocations,
  getReferencesLocations,
  getSignatureHelp,
  getInlineValues,
  getMissingImportQuickFixes,
  getWordAtPosition,
  formatTypeLangCode,
} from '@typelang/lang';
import type {
  CompletionItem as TLCompletionItem,
  HoverResult,
  DefinitionLocation,
  Diagnostic as TLDiagnostic,
  QuickFix as TLQuickFix,
} from '@typelang/lang';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type CompilerEngineConfig,
  type EngineResolution,
  computeImmutableToMutFix,
  normalizeEngineConfig,
  resolveEngineState,
  runNativeCompilerCheckAsync,
} from './engine';

// Initialize Node host & multi-file workspace for TypeLang
const systemHost = new NodeSystemHost();
const workspace = new ProjectWorkspace(systemHost);

// Retain raw TypeLang diagnostics per URI so code actions can emit exact quick fixes
const rawDiagnosticsByUri = new Map<string, TLDiagnostic[]>();

// Create a connection for the server using Node IPC
const connection = createConnection(ProposedFeatures.all);

// Create a text document manager
const documents: TextDocuments<TextDocument> = new TextDocuments(TextDocument);

let hasConfigurationCapability = false;
let engineConfig: CompilerEngineConfig = {
  engine: 'typescript',
  nativePath: '',
  fallbackToTypeScript: true,
};
let engineState: EngineResolution = resolveEngineState(engineConfig);

async function refreshEngineConfigFromClient(): Promise<void> {
  if (!hasConfigurationCapability) {
    engineState = resolveEngineState(engineConfig);
    return;
  }
  try {
    const raw = await connection.workspace.getConfiguration('typelang');
    engineConfig = normalizeEngineConfig(raw);
    engineState = resolveEngineState(engineConfig);
  } catch {
    engineState = resolveEngineState(engineConfig);
  }
}

connection.onInitialize((params: InitializeParams) => {
  const capabilities = params.capabilities;

  hasConfigurationCapability = !!(
    capabilities.workspace && capabilities.workspace.configuration
  );

  if (params.initializationOptions) {
    engineConfig = normalizeEngineConfig(params.initializationOptions);
    engineState = resolveEngineState(engineConfig);
  }

  return {
    capabilities: {
      textDocumentSync: 2, // Incremental ranged edits (TextDocumentSyncKind.Incremental)
      hoverProvider: true,
      definitionProvider: true,
      referencesProvider: true,
      renameProvider: {
        prepareProvider: true,
      },
      signatureHelpProvider: {
        triggerCharacters: ['(', ','],
        retriggerCharacters: [','],
      },
      documentFormattingProvider: true,
      codeActionProvider: {
        codeActionKinds: [CodeActionKind.QuickFix],
      },
      completionProvider: {
        resolveProvider: false,
        triggerCharacters: ['.', '{', ':', '<', '"', '/', '@'],
      },
      experimental: {
        inlineValuesProvider: true,
        compilerEngineSwitcher: true,
      },
    },
  };
});

connection.onInitialized(async () => {
  if (hasConfigurationCapability) {
    connection.client.register(
      DidChangeConfigurationNotification.type,
      undefined
    );
    await refreshEngineConfigFromClient();
    documents.all().forEach((doc) => {
      void validateTextDocument(doc);
    });
  }
});

connection.onDidChangeConfiguration(async (change: DidChangeConfigurationParams) => {
  if (change.settings && typeof change.settings === 'object') {
    const settingsObj = change.settings as Record<string, unknown>;
    const section = settingsObj.typelang ?? settingsObj;
    engineConfig = normalizeEngineConfig(section);
    engineState = resolveEngineState(engineConfig);
  } else {
    await refreshEngineConfigFromClient();
  }
  // Re-validate all open text documents
  documents.all().forEach((doc) => {
    void validateTextDocument(doc);
  });
});

connection.onRequest('typelang/getEngineStatus', () => {
  engineState = resolveEngineState(engineConfig);
  return {
    ...engineState,
    config: engineConfig,
  };
});

connection.onRequest('typelang/setEngine', (params: unknown) => {
  const next = normalizeEngineConfig(params);
  engineConfig = {
    engine: next.engine,
    nativePath: next.nativePath || engineConfig.nativePath,
    fallbackToTypeScript:
      params && typeof params === 'object' && 'fallbackToTypeScript' in (params as Record<string, unknown>)
        ? next.fallbackToTypeScript
        : engineConfig.fallbackToTypeScript,
  };
  engineState = resolveEngineState(engineConfig);
  documents.all().forEach((doc) => {
    void validateTextDocument(doc);
  });
  return {
    ...engineState,
    config: engineConfig,
  };
});

const VALIDATE_DEBOUNCE_MS = 140;
const VALIDATE_MAX_WAIT_MS = 500;
const pendingValidations = new Map<
  string,
  { timer: ReturnType<typeof setTimeout>; firstQueuedAt: number }
>();
const validatedOnceUris = new Set<string>();
const validationSeqByUri = new Map<string, number>();
const activeNativeAbortByUri = new Map<string, AbortController>();

function clearPendingValidation(uri: string): void {
  const entry = pendingValidations.get(uri);
  if (entry) {
    clearTimeout(entry.timer);
    pendingValidations.delete(uri);
  }
}

function abortActiveValidation(uri: string): void {
  const controller = activeNativeAbortByUri.get(uri);
  if (controller) {
    activeNativeAbortByUri.delete(uri);
    controller.abort();
  }
}

function scheduleValidation(document: TextDocument): void {
  const uri = document.uri;
  // First open validates immediately for crisp startup diagnostics
  if (!validatedOnceUris.has(uri)) {
    validatedOnceUris.add(uri);
    clearPendingValidation(uri);
    void validateTextDocument(document);
    return;
  }

  const now = Date.now();
  const existing = pendingValidations.get(uri);
  const firstQueuedAt = existing ? existing.firstQueuedAt : now;
  if (existing) {
    clearTimeout(existing.timer);
  }

  const elapsed = now - firstQueuedAt;
  const delay = Math.max(0, Math.min(VALIDATE_DEBOUNCE_MS, VALIDATE_MAX_WAIT_MS - elapsed));

  const timer = setTimeout(() => {
    pendingValidations.delete(uri);
    const latestDoc = documents.get(uri);
    if (latestDoc) {
      void validateTextDocument(latestDoc);
    }
  }, delay);

  pendingValidations.set(uri, { timer, firstQueuedAt });
}

// When a text document is opened or its content changes
documents.onDidChangeContent((change) => {
  scheduleValidation(change.document);
});

// Flush any pending debounce and re-validate immediately on save
documents.onDidSave((event) => {
  clearPendingValidation(event.document.uri);
  validatedOnceUris.add(event.document.uri);
  void validateTextDocument(event.document);
});

// Clean up cached files, timers, diagnostics, and overlays when documents close
documents.onDidClose((event) => {
  const uri = event.document.uri;
  clearPendingValidation(uri);
  abortActiveValidation(uri);
  validationSeqByUri.delete(uri);
  validatedOnceUris.delete(uri);
  rawDiagnosticsByUri.delete(uri);
  const filePath = uriToFilePath(uri);
  systemHost.removeOverlay(filePath);
  workspace.invalidateFile(filePath);
  connection.sendDiagnostics({ uri, diagnostics: [] });
});

/**
 * Normalizes document URI to a file path
 */
function uriToFilePath(uri: string): string {
  if (uri.startsWith('file://')) {
    try {
      return decodeURIComponent(uri.slice('file://'.length));
    } catch {
      return uri.slice('file://'.length);
    }
  }
  return uri;
}

function filePathToUri(filePath: string): string {
  if (filePath.startsWith('file://')) return filePath;
  try {
    return pathToFileURL(filePath).href;
  } catch {
    return `file://${filePath}`;
  }
}

function ensureWorkspaceSynced(uri: string, document: TextDocument): { text: string; filePath: string } {
  const text = document.getText();
  const filePath = uriToFilePath(uri);
  systemHost.setOverlay(filePath, text);
  workspace.invalidateIfChanged(filePath);
  return { text, filePath };
}

function toLspRange(line: number, col: number, endLine?: number, endCol?: number): Range {
  return {
    start: {
      line: Math.max(0, line - 1),
      character: Math.max(0, col - 1),
    },
    end: {
      line: Math.max(0, (endLine ?? line) - 1),
      character: Math.max(0, (endCol ?? col) - 1),
    },
  };
}

function buildQuickFixTextEdit(document: TextDocument, diag: TLDiagnostic, fix: TLQuickFix): TextEdit | null {
  if (typeof fix.replacementText !== 'string') return null;

  const lineCount = Math.max(1, document.lineCount);
  const targetLine1Based = fix.targetLine || diag.line || 1;
  const safeLine0 = Math.min(Math.max(0, targetLine1Based - 1), lineCount - 1);
  const lineStart = { line: safeLine0, character: 0 };
  const lineEnd = { line: safeLine0 + 1, character: 0 };
  const currentLineText = document.getText({ start: lineStart, end: lineEnd }).replace(/\r?\n$/, '');

  if (fix.editRange) {
    return TextEdit.replace(
      toLspRange(
        fix.editRange.startLine,
        fix.editRange.startCol,
        fix.editRange.endLine,
        fix.editRange.endCol
      ),
      fix.replacementText
    );
  }
  if (fix.actionKind === 'insert_import') {
    return TextEdit.insert(
      { line: 0, character: 0 },
      `${fix.replacementText.replace(/\n*$/, '')}\n`
    );
  }
  if (fix.actionKind === 'add_match_arm') {
    return TextEdit.insert(
      { line: safeLine0, character: currentLineText.length },
      `\n${fix.replacementText}`
    );
  }
  if (fix.actionKind === 'add_let' && targetLine1Based === 1 && !currentLineText.startsWith('let ')) {
    return TextEdit.insert(
      { line: 0, character: 0 },
      `${fix.replacementText.replace(/\n*$/, '')}\n`
    );
  }
  return TextEdit.replace(
    {
      start: { line: safeLine0, character: 0 },
      end: { line: safeLine0, character: currentLineText.length },
    },
    fix.replacementText
  );
}

/**
 * Validates TypeLang document and publishes diagnostics
 */
async function validateTextDocument(textDocument: TextDocument): Promise<void> {
  const uri = textDocument.uri;
  clearPendingValidation(uri);
  abortActiveValidation(uri);

  const seq = (validationSeqByUri.get(uri) ?? 0) + 1;
  validationSeqByUri.set(uri, seq);
  const isStale = () => validationSeqByUri.get(uri) !== seq || !documents.get(uri);

  const { text, filePath } = ensureWorkspaceSynced(uri, textDocument);
  const normalizedFilePath = systemHost.resolvePath(filePath, '.');
  const diagnostics: Diagnostic[] = [];
  const rawDiags: TLDiagnostic[] = [];
  engineState = resolveEngineState(engineConfig);

  let activeDiagnosticSource = 'typelang';
  if (engineState.requested === 'native') {
    if (engineState.nativeBinary) {
      let tmpDir: string | null = null;
      let targetFile = filePath;
      try {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-lsp-native-'));
        const baseName = path.basename(filePath || 'buffer.tl') || 'buffer.tl';
        targetFile = path.join(tmpDir, baseName);
        fs.writeFileSync(targetFile, text, 'utf8');
      } catch {
        targetFile = filePath;
      }

      const abortController = new AbortController();
      activeNativeAbortByUri.set(uri, abortController);
      let nativeRes;
      try {
        const cwd = filePath ? path.dirname(filePath) : undefined;
        nativeRes = await runNativeCompilerCheckAsync(
          engineState.nativeBinary,
          targetFile,
          cwd,
          3000,
          abortController.signal
        );
      } finally {
        if (activeNativeAbortByUri.get(uri) === abortController) {
          activeNativeAbortByUri.delete(uri);
        }
        if (tmpDir) {
          try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          } catch {
            // ignore cleanup errors
          }
        }
      }

      if (isStale()) {
        return;
      }

      if (nativeRes.structured) {
        activeDiagnosticSource = 'typelang-native';
        for (const d of nativeRes.diagnostics) {
          rawDiags.push({
            severity: d.severity,
            line: d.line,
            col: d.col,
            endLine: d.endLine,
            endCol: d.endCol,
            category: d.category,
            message: d.message,
          } as TLDiagnostic);
          diagnostics.push({
            severity:
              d.severity === 'warning'
                ? DiagnosticSeverity.Warning
                : d.severity === 'info'
                ? DiagnosticSeverity.Information
                : DiagnosticSeverity.Error,
            range: toLspRange(d.line, d.col, d.endLine, d.endCol),
            message: d.message,
            code: d.category || undefined,
            source: 'typelang-native',
          });
        }
        rawDiagnosticsByUri.set(uri, rawDiags);
        connection.sendDiagnostics({ uri, diagnostics });
        return;
      }

      if (nativeRes.ran && nativeRes.ok) {
        activeDiagnosticSource = 'typelang-native';
      } else if (!engineConfig.fallbackToTypeScript) {
        diagnostics.push({
          severity: DiagnosticSeverity.Error,
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
          message:
            nativeRes.fallbackReason ||
            nativeRes.stderr.trim() ||
            `Native TypeLang compiler exited with code ${nativeRes.exitCode ?? 'unknown'}.`,
          code: 'native-engine',
          source: 'typelang-native',
        });
        rawDiagnosticsByUri.set(uri, rawDiags);
        connection.sendDiagnostics({ uri, diagnostics });
        return;
      } else {
        engineState = {
          ...engineState,
          effective: 'typescript',
          fallbackReason:
            nativeRes.fallbackReason ||
            `Native compiler returned code ${nativeRes.exitCode ?? 'unknown'} for this file; using TypeScript checker.`,
        };
      }
    } else if (!engineConfig.fallbackToTypeScript) {
      diagnostics.push({
        severity: DiagnosticSeverity.Error,
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
        message: engineState.fallbackReason || 'Native TypeLang compiler binary not found.',
        code: 'native-engine-missing',
        source: 'typelang-native',
      });
      rawDiagnosticsByUri.set(uri, rawDiags);
      connection.sendDiagnostics({ uri, diagnostics });
      return;
    }
  }

  try {
    // Multi-file workspace checking (reuses cached dependencies whose content hashes match)
    workspace.checkFile(filePath);
    const fileRecord = workspace.getFileRecord(filePath);

    // Collect diagnostics from workspace for this file
    const fileDiags = workspace.diagnostics.filter(
      (d: any) => !d.file || d.file === filePath || d.file === normalizedFilePath
    );

    const toLspDiagnostic = (diag: any): Diagnostic => ({
      severity:
        diag.severity === 'warning'
          ? DiagnosticSeverity.Warning
          : diag.severity === 'info'
          ? DiagnosticSeverity.Information
          : DiagnosticSeverity.Error,
      range: toLspRange(
        diag.line,
        diag.col,
        diag.endLine || diag.line,
        diag.endCol || diag.col + 1
      ),
      message: diag.message,
      code: diag.category || undefined,
      source: activeDiagnosticSource,
    });

    if (fileDiags.length > 0) {
      for (const diag of fileDiags) {
        rawDiags.push(diag as TLDiagnostic);
        diagnostics.push(toLspDiagnostic(diag));
      }
    } else if (!fileRecord) {
      // Only fall back to standalone validation if workspace did not produce a file record
      const lexer = new Lexer(text);
      const tokens = lexer.tokenize();
      const parser = new Parser(tokens);
      const ast = parser.parseProgram();

      const checker = new TypeChecker();
      checker.checkProgram(ast);

      for (const diag of checker.diagnostics) {
        rawDiags.push(diag as TLDiagnostic);
        diagnostics.push(toLspDiagnostic(diag));
      }
    }
  } catch (err: any) {
    if (err && err.loc) {
      diagnostics.push({
        severity: DiagnosticSeverity.Error,
        range: toLspRange(
          err.loc.line,
          err.loc.col,
          err.loc.endLine || err.loc.line,
          err.loc.endCol || err.loc.col + 1
        ),
        message: err.message || 'Syntax error',
        source: 'typelang',
      });
    } else {
      diagnostics.push({
        severity: DiagnosticSeverity.Error,
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 1 },
        },
        message: err?.message || 'Unexpected compiler error',
        source: 'typelang',
      });
    }
  }

  rawDiagnosticsByUri.set(textDocument.uri, rawDiags);
  connection.sendDiagnostics({ uri: textDocument.uri, diagnostics });
}

// Hover support
connection.onHover((params: TextDocumentPositionParams): Hover | null => {
  const document = documents.get(params.textDocument.uri);
  if (!document) return null;

  const { text, filePath } = ensureWorkspaceSynced(params.textDocument.uri, document);
  const line = params.position.line + 1;
  const col = params.position.character + 1;

  try {
    const info: HoverResult | null = getHoverInformation(text, line, col, { workspace, filePath });
    if (!info || !info.contents || info.contents.length === 0) return null;

    const seen = new Set<string>();
    const uniqueContents: string[] = [];
    for (const item of info.contents) {
      const trimmed = (item || '').trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        uniqueContents.push(trimmed);
      }
    }

    if (uniqueContents.length === 0) return null;

    return {
      contents: {
        kind: MarkupKind.Markdown,
        value: uniqueContents.join('\n\n'),
      },
    };
  } catch {
    return null;
  }
});

// Go-to-Definition support (including cross-file navigation across local & cached packages)
connection.onDefinition(
  (params: TextDocumentPositionParams): Location | null => {
    const document = documents.get(params.textDocument.uri);
    if (!document) return null;

    const { text, filePath } = ensureWorkspaceSynced(params.textDocument.uri, document);
    const line = params.position.line + 1;
    const col = params.position.character + 1;

    try {
      const defLoc: DefinitionLocation | null = getDefinitionLocation(
        text,
        line,
        col,
        { workspace, filePath }
      );
      if (!defLoc) return null;

      const targetUri = defLoc.file
        ? filePathToUri(defLoc.file)
        : params.textDocument.uri;

      return {
        uri: targetUri,
        range: toLspRange(
          defLoc.line,
          defLoc.col,
          defLoc.endLine || defLoc.line,
          defLoc.endCol || defLoc.col
        ),
      };
    } catch {
      return null;
    }
  }
);

// Find All References (Shift+F12) across workspace files
connection.onReferences((params: ReferenceParams): Location[] => {
  const document = documents.get(params.textDocument.uri);
  if (!document) return [];

  const { text, filePath } = ensureWorkspaceSynced(params.textDocument.uri, document);
  const line = params.position.line + 1;
  const col = params.position.character + 1;

  try {
    const refs = getReferencesLocations(
      text,
      line,
      col,
      { workspace, filePath },
      { includeDeclaration: params.context?.includeDeclaration !== false }
    );
    return refs.map((ref) => ({
      uri: filePathToUri(ref.filePath),
      range: toLspRange(ref.line, ref.startCol, ref.line, ref.endCol),
    }));
  } catch {
    return [];
  }
});

// Prepare Rename (F2 validation before showing rename box)
connection.onPrepareRename(
  (params: PrepareRenameParams): { range: Range; placeholder: string } | null => {
    const document = documents.get(params.textDocument.uri);
    if (!document) return null;

    const { text, filePath } = ensureWorkspaceSynced(params.textDocument.uri, document);
    const line = params.position.line + 1;
    const col = params.position.character + 1;

    try {
      const word = getWordAtPosition(text, line, col);
      if (!word) return null;
      const refs = getReferencesLocations(
        text,
        line,
        col,
        { workspace, filePath },
        { includeDeclaration: true }
      );
      if (refs.length === 0) return null;
      const current = refs.find(
        (r) => r.filePath === filePath && r.line === line && col >= r.startCol && col <= r.endCol
      );
      if (!current) {
        return {
          range: toLspRange(line, Math.max(1, col - word.length + 1), line, col + 1),
          placeholder: word,
        };
      }
      return {
        range: toLspRange(current.line, current.startCol, current.line, current.endCol),
        placeholder: word,
      };
    } catch {
      return null;
    }
  }
);

// Cross-file Rename Refactoring (F2)
connection.onRenameRequest((params: RenameParams): WorkspaceEdit | null => {
  const document = documents.get(params.textDocument.uri);
  if (!document) return null;

  const { text, filePath } = ensureWorkspaceSynced(params.textDocument.uri, document);
  const line = params.position.line + 1;
  const col = params.position.character + 1;

  try {
    const result = getRenameLocations(text, line, col, params.newName, { workspace, filePath });
    if (result.error || result.edits.length === 0) return null;

    const changes: Record<string, TextEdit[]> = {};
    for (const edit of result.edits) {
      const targetUri = filePathToUri(edit.filePath);
      if (!changes[targetUri]) changes[targetUri] = [];
      changes[targetUri].push(
        TextEdit.replace(
          toLspRange(edit.line, edit.startCol, edit.line, edit.endCol),
          edit.newText
        )
      );
    }

    return { changes };
  } catch {
    return null;
  }
});

// Signature Help inside calls `fn(a, |)`
connection.onSignatureHelp((params: SignatureHelpParams): SignatureHelp | null => {
  const document = documents.get(params.textDocument.uri);
  if (!document) return null;

  const { text, filePath } = ensureWorkspaceSynced(params.textDocument.uri, document);
  const line = params.position.line + 1;
  const col = params.position.character + 1;

  try {
    const help = getSignatureHelp(text, line, col, { workspace, filePath });
    if (!help || help.signatures.length === 0) return null;

    return {
      signatures: help.signatures.map((sig) => ({
        label: sig.label,
        documentation: sig.documentation
          ? { kind: MarkupKind.Markdown, value: sig.documentation }
          : undefined,
        parameters: sig.parameters.map((p) => ({
          label: p.label,
          documentation: p.documentation
            ? { kind: MarkupKind.Markdown, value: p.documentation }
            : undefined,
        })),
      })),
      activeSignature: help.activeSignature,
      activeParameter: help.activeParameter,
    };
  } catch {
    return null;
  }
});

// Debug Inline Variable Values (`typelang/inlineValues` custom request for VS Code InlineValuesProvider)
interface InlineValuesRequestParams {
  textDocument: { uri: string };
  range: Range;
  context: {
    frameId: number;
    stoppedLocation: Range;
  };
}

interface InlineValueResponseItem {
  range: Range;
  kind: 'variable' | 'evaluatableExpression';
  variableName?: string;
  expression?: string;
  caseSensitiveLookup: boolean;
}

connection.onRequest(
  'typelang/inlineValues',
  (params: InlineValuesRequestParams): InlineValueResponseItem[] => {
    const document = documents.get(params.textDocument.uri);
    if (!document) return [];

    const { text, filePath } = ensureWorkspaceSynced(params.textDocument.uri, document);
    try {
      const items = getInlineValues(
        text,
        {
          startLine: params.range.start.line + 1,
          endLine: params.range.end.line + 1,
        },
        {
          stoppedLine: params.context.stoppedLocation.start.line + 1,
          stoppedEndLine: params.context.stoppedLocation.end.line + 1,
          stoppedCol: params.context.stoppedLocation.start.character + 1,
          stoppedEndCol: params.context.stoppedLocation.end.character + 1,
        },
        { workspace, filePath }
      );
      return items.map((item) => ({
        range: toLspRange(item.line, item.startCol, item.line, item.endCol),
        kind: item.kind,
        variableName: item.variableName,
        expression: item.expression,
        caseSensitiveLookup: item.caseSensitiveLookup,
      }));
    } catch {
      return [];
    }
  }
);

// Document Formatting (Shift+Alt+F / Format Document)
connection.onDocumentFormatting((params: DocumentFormattingParams): TextEdit[] => {
  const document = documents.get(params.textDocument.uri);
  if (!document) return [];

  const text = document.getText();
  try {
    const formatted = formatTypeLangCode(text);
    if (formatted === text) return [];

    const endPos = document.positionAt(text.length);
    return [
      TextEdit.replace(
        {
          start: { line: 0, character: 0 },
          end: endPos,
        },
        formatted
      ),
    ];
  } catch {
    return [];
  }
});

// Code Actions & Quick Fixes (diagnostic quick-fixes + missing-import suggestions)
connection.onCodeAction((params: CodeActionParams): CodeAction[] => {
  const document = documents.get(params.textDocument.uri);
  if (!document) return [];

  const { filePath } = ensureWorkspaceSynced(params.textDocument.uri, document);
  const rawDiags = rawDiagnosticsByUri.get(params.textDocument.uri) || [];
  if (rawDiags.length === 0) return [];

  const startLine1 = params.range.start.line + 1;
  const endLine1 = params.range.end.line + 1;
  const actions: CodeAction[] = [];
  const seenTitles = new Set<string>();

  const pushUniqueAction = (action: CodeAction) => {
    const key = `${action.title}`;
    if (seenTitles.has(key)) return;
    seenTitles.add(key);
    actions.push(action);
  };

  for (const diag of rawDiags) {
    const diagLine = diag.line || 1;
    if (diagLine < startLine1 - 1 || diagLine > endLine1 + 1) continue;

    // 1. Emit structured compiler quick fixes attached directly to the diagnostic
    if (diag.quickFixes && diag.quickFixes.length > 0) {
      for (const fix of diag.quickFixes) {
        const textEdit = buildQuickFixTextEdit(document, diag, fix);
        if (!textEdit) continue;
        pushUniqueAction({
          title: fix.title,
          kind: CodeActionKind.QuickFix,
          isPreferred: true,
          edit: {
            changes: {
              [params.textDocument.uri]: [textEdit],
            },
          },
        });
      }
      continue;
    }

    // 2. Quick fix for reassigning an immutable `let` binding (works for both TS & native diagnostics)
    const immutFix = computeImmutableToMutFix(document.getText(), diag.message, diagLine);
    if (immutFix) {
      const targetLine0 = Math.max(0, immutFix.line - 1);
      const lineLen = document
        .getText({
          start: { line: targetLine0, character: 0 },
          end: { line: targetLine0 + 1, character: 0 },
        })
        .replace(/\r?\n$/, '').length;
      pushUniqueAction({
        title: immutFix.title,
        kind: CodeActionKind.QuickFix,
        isPreferred: true,
        edit: {
          changes: {
            [params.textDocument.uri]: [
              TextEdit.replace(
                {
                  start: { line: targetLine0, character: 0 },
                  end: { line: targetLine0, character: lineLen },
                },
                immutFix.replacementText
              ),
            ],
          },
        },
      });
    }

    // 3. Fallback: suggest missing imports for undefined identifiers exported by workspace files
    const undefMatch = diag.message.match(
      /(?:Undefined|Unknown|Unbound)\s+(?:variable|identifier|symbol|function|type|value)\s+['"`]([A-Za-z_][A-Za-z0-9_]*)['"`]/i
    );
    if (undefMatch) {
      const symbolName = undefMatch[1];
      const importFixes = getMissingImportQuickFixes(symbolName, { workspace, filePath });
      for (const imp of importFixes) {
        pushUniqueAction({
          title: imp.title,
          kind: CodeActionKind.QuickFix,
          isPreferred: true,
          edit: {
            changes: {
              [params.textDocument.uri]: [
                TextEdit.insert({ line: 0, character: 0 }, imp.importText),
              ],
            },
          },
        });
      }
    }
  }

  return actions;
});

// Autocompletion support
connection.onCompletion(
  (params: TextDocumentPositionParams): LSPCompletionItem[] => {
    const document = documents.get(params.textDocument.uri);
    if (!document) return [];

    const { text, filePath } = ensureWorkspaceSynced(params.textDocument.uri, document);
    const line = params.position.line + 1;
    const col = params.position.character + 1;

    try {
      const items: TLCompletionItem[] = getCompletionInformation(
        text,
        line,
        col,
        { workspace, filePath }
      );
      if (items && items.length > 0) {
        return items.map((item) => ({
          label: item.label,
          kind: mapCompletionKind(item.kind),
          detail: item.detail,
          documentation: item.documentation,
          insertText: item.insertText || item.label,
          sortText: item.sortText,
          filterText: item.filterText,
        }));
      }
    } catch {
      // Incomplete syntax fallback
    }

    return [];
  }
);

/**
 * Map TypeLang completion item kinds to LSP CompletionItemKind
 */
function mapCompletionKind(
  kind?: string
): CompletionItemKind {
  switch (kind) {
    case 'function':
      return CompletionItemKind.Function;
    case 'method':
      return CompletionItemKind.Method;
    case 'variable':
      return CompletionItemKind.Variable;
    case 'type':
      return CompletionItemKind.Class;
    case 'module':
      return CompletionItemKind.Module;
    case 'constructor':
      return CompletionItemKind.Constructor;
    case 'snippet':
      return CompletionItemKind.Snippet;
    case 'keyword':
      return CompletionItemKind.Keyword;
    case 'property':
      return CompletionItemKind.Property;
    case 'constant':
      return CompletionItemKind.Constant;
    default:
      return CompletionItemKind.Text;
  }
}

// Text document management
documents.listen(connection);

// Listen on the connection
connection.listen();
