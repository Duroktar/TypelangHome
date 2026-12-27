// ============================================================================
// Shared Monaco Editor Setup & LSP Provider Registration (Playground + IDE)
// ============================================================================

import { Diagnostic, QuickFix } from '../../lang/types';
import { ProjectWorkspace } from '../../lang/workspace';
import {
  getHoverInformation,
  getCompletionInformation,
  getDefinitionLocation,
  getWordAtPosition,
  getRenameLocations,
  getReferencesLocations,
  getSignatureHelp,
  RenameEdit,
  ReferenceLocation,
} from '../../lang/lsp';

export const TYPELANG_LANGUAGE_ID = 'typelang';

export interface MonacoDisposable {
  dispose: () => void;
}

export interface MonacoPosition {
  lineNumber: number;
  column: number;
}

export interface MonacoRange {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

export interface MonacoModel {
  uri: { path?: string; toString: () => string };
  getValue: () => string;
  getLineCount: () => number;
  getLineContent: (lineNumber: number) => string;
  getWordAtPosition: (position: MonacoPosition) => { word: string; startColumn: number; endColumn: number } | null;
  getWordUntilPosition: (position: MonacoPosition) => { word: string; startColumn: number; endColumn: number };
}

export interface MonacoMarkerData {
  owner: string;
  severity: number;
  message: string;
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

export interface MonacoNamespace {
  Range: new (startLineNumber: number, startColumn: number, endLineNumber: number, endColumn: number) => MonacoRange;
  MarkerSeverity: {
    Error: number;
    Warning: number;
    Info: number;
  };
  KeyMod: {
    CtrlCmd: number;
    Shift: number;
    Alt: number;
  };
  KeyCode: {
    Enter: number;
    KeyS: number;
    KeyP: number;
    KeyF: number;
  };
  languages: {
    getLanguages: () => Array<{ id: string }>;
    register: (lang: { id: string }) => void;
    setLanguageConfiguration: (id: string, cfg: Record<string, unknown>) => void;
    setMonarchTokensProvider: (id: string, provider: Record<string, unknown>) => void;
    registerDefinitionProvider: (id: string, provider: Record<string, unknown>) => MonacoDisposable;
    registerHoverProvider: (id: string, provider: Record<string, unknown>) => MonacoDisposable;
    registerCompletionItemProvider: (id: string, provider: Record<string, unknown>) => MonacoDisposable;
    registerCodeActionProvider: (id: string, provider: Record<string, unknown>) => MonacoDisposable;
    registerRenameProvider: (id: string, provider: Record<string, unknown>) => MonacoDisposable;
    registerReferenceProvider: (id: string, provider: Record<string, unknown>) => MonacoDisposable;
    registerSignatureHelpProvider: (id: string, provider: Record<string, unknown>) => MonacoDisposable;
    CompletionItemKind: Record<string, number>;
    CompletionItemInsertTextRule: { InsertAsSnippet: number };
    json?: {
      jsonDefaults?: {
        setDiagnosticsOptions: (opts: {
          validate: boolean;
          allowComments: boolean;
          trailingCommas: 'error' | 'warning' | 'ignore';
        }) => void;
      };
    };
  };
  editor: {
    defineTheme: (name: string, theme: Record<string, unknown>) => void;
    setTheme: (name: string) => void;
    setModelMarkers: (model: MonacoModel, owner: string, markers: Array<Omit<MonacoMarkerData, 'owner'>>) => void;
    getModelMarkers: (filter: { resource: MonacoModel['uri'] }) => MonacoMarkerData[];
    onDidChangeMarkers: (listener: (uris: Array<MonacoModel['uri']>) => void) => MonacoDisposable;
    colorize?: (text: string, languageId: string, options?: { theme?: string }) => Promise<string>;
  };
}

export interface TypeLangLspTarget {
  code: string;
  line: number;
  col: number;
  offsetLine: number;
  activeFilePath: string;
  lspCtx?: { workspace?: ProjectWorkspace; filePath?: string };
  resolveDefinition?: (loc: {
    file?: string;
    line: number;
    col: number;
    endLine?: number;
    endCol?: number;
  }) => {
    isSameFile: boolean;
    line: number;
    col: number;
    endLine: number;
    endCol: number;
    onOpenOther?: () => void;
  } | null;
}

export interface AsyncLspProviderBridge {
  getHover: (filePath: string, code: string, line: number, col: number) => Promise<import('../../lang/lsp').HoverResult | null>;
  getDefinition: (filePath: string, code: string, line: number, col: number) => Promise<import('../../lang/lsp').DefinitionLocation | null>;
  getCompletions: (filePath: string, code: string, line: number, col: number) => Promise<import('../../lang/lsp').CompletionItem[]>;
  getRename: (filePath: string, code: string, line: number, col: number, newName: string) => Promise<import('../../lang/lsp').RenameResult>;
  getReferences: (
    filePath: string,
    code: string,
    line: number,
    col: number,
    includeDeclaration?: boolean
  ) => Promise<ReferenceLocation[]>;
  getSignatureHelp: (filePath: string, code: string, line: number, col: number) => Promise<import('../../lang/lsp').SignatureHelpResult | null>;
}

export interface TypeLangLspProviderOptions {
  resolveTarget: (model: MonacoModel, position: MonacoPosition) => TypeLangLspTarget;
  getDiagnostics: () => Diagnostic[];
  getAsyncLspClient?: () => AsyncLspProviderBridge | null;
  onApplyOtherFileEdits?: (edits: RenameEdit[]) => void;
  onReferencesFound?: (symbol: string, refs: ReferenceLocation[]) => void;
  includeFallbackSnippets?: boolean;
  /** Optional range padding around the requested line for code actions (default: 1). */
  codeActionLinePadding?: number;
}

let isLanguageInitialized = false;
let isThemesInitialized = false;

export function getMonacoLanguageForPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tl') || lower.endsWith('.typelang')) return TYPELANG_LANGUAGE_ID;
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return 'json';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.ts')) return 'javascript';
  if (lower.endsWith('.toml') || lower.endsWith('.lock') || lower.endsWith('.ini')) return 'ini';
  return 'plaintext';
}

export function configureJsoncDiagnostics(monaco: MonacoNamespace): void {
  try {
    monaco.languages.json?.jsonDefaults?.setDiagnosticsOptions({
      validate: true,
      allowComments: true,
      trailingCommas: 'ignore',
    });
  } catch {
    // Monaco JSON worker options may be unavailable in stripped/test environments
  }
}

export function ensureTypeLangLanguageAndThemes(monaco: MonacoNamespace): void {
  configureJsoncDiagnostics(monaco);

  const langs = monaco.languages.getLanguages();
  if (!langs.some(l => l.id === TYPELANG_LANGUAGE_ID)) {
    monaco.languages.register({ id: TYPELANG_LANGUAGE_ID });
  }

  if (!isLanguageInitialized) {
    isLanguageInitialized = true;

    monaco.languages.setLanguageConfiguration(TYPELANG_LANGUAGE_ID, {
      comments: {
        lineComment: '//',
        blockComment: ['/*', '*/'],
      },
      brackets: [
        ['{', '}'],
        ['[', ']'],
        ['(', ')'],
      ],
      autoClosingPairs: [
        { open: '{', close: '}' },
        { open: '[', close: ']' },
        { open: '(', close: ')' },
        { open: '"', close: '"' },
        { open: "'", close: "'" },
        { open: '`', close: '`' },
      ],
      surroundingPairs: [
        { open: '{', close: '}' },
        { open: '[', close: ']' },
        { open: '(', close: ')' },
        { open: '"', close: '"' },
        { open: "'", close: "'" },
        { open: '`', close: '`' },
      ],
    });

    monaco.languages.setMonarchTokensProvider(TYPELANG_LANGUAGE_ID, {
      keywords: [
        'module', 'export', 'import', 'extern', 'as', 'type', 'function', 'fn',
        'match', 'if', 'else', 'then', 'mut', 'let', 'self',
        'for', 'while', 'switch', 'case', 'default', 'in', 'break', 'continue',
        'return', 'do', 'where', 'pure', 'pack', 'unpack',
      ],
      booleans: ['true', 'false'],
      typeKeywords: [
        'number', 'boolean', 'string', 'void', 'any', 'never', 'unknown',
        'Option', 'Result', 'List', 'Array', 'Map', 'Set', 'Promise',
      ],
      operators: [
        '=', '=>', '->', '<-', '==', '!=', '<=', '>=', '<', '>',
        '&&', '||', '+', '-', '*', '/', '%', '!', '?', ':',
        '...', '..=', '..', '+=', '-=', '*=', '/=', '|',
      ],
      tokenizer: {
        root: [
          { include: '@whitespace' },
          [/0[xX][0-9a-fA-F]+/, 'number.hex'],
          [/0[bB][01]+/, 'number.binary'],
          [/\d+(\.\d+)?([eE][+-]?\d+)?/, 'number'],
          [/"([^"\\]|\\.)*"/, 'string'],
          [/'([^'\\]|\\.)*'/, 'string'],
          [/`([^`\\]|\\.)*`/, 'string'],
          [/<-/, 'operator.bind'],
          [/=>/, 'operator.arrow'],
          [/->/, 'operator.arrow'],
          [/\.\.(=)?/, 'operator.range'],
          [/\.\.\./, 'operator.spread'],
          [
            /[a-zA-Z_][a-zA-Z0-9_]*/,
            {
              cases: {
                '@keywords': 'keyword',
                '@booleans': 'constant.language',
                '@typeKeywords': 'type',
                '^[A-Z][a-zA-Z0-9_]*$': 'type.identifier',
                '@default': 'identifier',
              },
            },
          ],
          [/[{}()\[\]]/, '@brackets'],
          [/[,:;]/, 'delimiter'],
          [
            /[=><!~?:&|+\-*\/\^%]+/,
            {
              cases: {
                '@operators': 'operator',
                '@default': 'operator',
              },
            },
          ],
        ],
        whitespace: [
          [/[ \t\r\n]+/, 'white'],
          [/\/\/.*$/, 'comment'],
          [/\/\*/, 'comment', '@comment'],
        ],
        comment: [
          [/[^\/*]+/, 'comment'],
          [/\*\//, 'comment', '@pop'],
          [/[\/*]/, 'comment'],
        ],
      },
    });
  }

  if (!isThemesInitialized) {
    isThemesInitialized = true;

    monaco.editor.defineTheme('typelang-dark', {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'keyword', foreground: 'C586C0', fontStyle: 'bold' },
        { token: 'constant.language', foreground: '569CD6', fontStyle: 'bold' },
        { token: 'type', foreground: '4EC9B0' },
        { token: 'typeKeywords', foreground: '4EC9B0' },
        { token: 'type.identifier', foreground: '4FC1FF', fontStyle: 'bold' },
        { token: 'identifier', foreground: '9CDCFE' },
        { token: 'string', foreground: 'CE9178' },
        { token: 'number', foreground: 'B5CEA8' },
        { token: 'number.hex', foreground: 'B5CEA8' },
        { token: 'number.binary', foreground: 'B5CEA8' },
        { token: 'comment', foreground: '6A9955', fontStyle: 'italic' },
        { token: 'operator', foreground: 'D4D4D4' },
        { token: 'operator.bind', foreground: 'F43F5E', fontStyle: 'bold' },
        { token: 'operator.arrow', foreground: 'D2A8FF', fontStyle: 'bold' },
        { token: 'operator.range', foreground: 'D4D4D4' },
        { token: 'operator.spread', foreground: 'D4D4D4' },
        { token: 'delimiter', foreground: '94A3B8' },
      ],
      colors: {
        'editor.background': '#0f172a',
        'editor.foreground': '#f8fafc',
        'editor.lineHighlightBackground': '#1e293b',
        'editorLineNumber.foreground': '#475569',
        'editorCursor.foreground': '#38bdf8',
        'editor.selectionBackground': '#33415580',
        'editorBracketMatch.background': '#334155',
        'editorBracketMatch.border': '#38bdf8',
      },
    });

    monaco.editor.defineTheme('typelang-ide-slate', {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'keyword', foreground: 'C586C0', fontStyle: 'bold' },
        { token: 'constant.language', foreground: '569CD6', fontStyle: 'bold' },
        { token: 'type', foreground: '4EC9B0' },
        { token: 'type.identifier', foreground: '38BDF8', fontStyle: 'bold' },
        { token: 'identifier', foreground: 'E2E8F0' },
        { token: 'string', foreground: 'A5D6A7' },
        { token: 'number', foreground: 'FCD34D' },
        { token: 'comment', foreground: '64748B', fontStyle: 'italic' },
        { token: 'operator.bind', foreground: 'FB7185', fontStyle: 'bold' },
        { token: 'operator.arrow', foreground: 'C084FC', fontStyle: 'bold' },
        { token: 'delimiter', foreground: '94A3B8' },
      ],
      colors: {
        'editor.background': '#0f172a',
        'editor.foreground': '#f8fafc',
        'editor.lineHighlightBackground': '#1e293b80',
        'editorLineNumber.foreground': '#475569',
        'editorCursor.foreground': '#38bdf8',
        'editor.selectionBackground': '#33415590',
        'editorBracketMatch.background': '#334155',
        'editorBracketMatch.border': '#38bdf8',
      },
    });
  }
}

export function setTypeLangModelMarkers(
  monaco: MonacoNamespace,
  model: MonacoModel,
  owner: string,
  diagnostics: Diagnostic[]
): void {
  const markers = diagnostics.map(diag => {
    const severity =
      diag.severity === 'error'
        ? monaco.MarkerSeverity.Error
        : diag.severity === 'warning'
          ? monaco.MarkerSeverity.Warning
          : monaco.MarkerSeverity.Info;
    return {
      severity,
      message: diag.message,
      startLineNumber: Math.max(1, diag.line),
      startColumn: Math.max(1, diag.col),
      endLineNumber: Math.max(1, diag.endLine || diag.line),
      endColumn: Math.max(2, diag.endCol || (diag.col + 4)),
    };
  });
  monaco.editor.setModelMarkers(model, owner, markers);
}

function mapCompletionKind(monaco: MonacoNamespace, kind?: string): number {
  const K = monaco.languages.CompletionItemKind;
  switch (kind) {
    case 'function': return K.Function;
    case 'method': return K.Method;
    case 'variable': return K.Variable;
    case 'type': return K.Class;
    case 'module': return K.Module;
    case 'keyword': return K.Keyword;
    case 'snippet': return K.Snippet;
    case 'constant': return K.Constant;
    case 'constructor': return K.Constructor;
    case 'property': return K.Property;
    default: return K.Text;
  }
}

function buildFallbackSnippets(monaco: MonacoNamespace, range: MonacoRange) {
  const K = monaco.languages.CompletionItemKind;
  const snippetRule = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
  return [
    {
      label: 'do',
      kind: K.Snippet,
      insertText: 'do {\n  ${1:x} <- ${2:computation};\n  pure ${3:result};\n}',
      insertTextRules: snippetRule,
      documentation: 'Monadic do-notation block with bind statements and pure return',
      range,
    },
    {
      label: 'where',
      kind: K.Snippet,
      insertText: 'where {\n  let ${1:helper} = ${2:value};\n}',
      insertTextRules: snippetRule,
      documentation: 'Scoped auxiliary bindings and helper functions',
      range,
    },
    {
      label: 'pure',
      kind: K.Keyword,
      insertText: 'pure ${1:value}',
      insertTextRules: snippetRule,
      documentation: 'Lifts a pure value into the current monad',
      range,
    },
    {
      label: 'function',
      kind: K.Snippet,
      insertText: 'function ${1:name}<${2:T}>(${3:param}: ${2:T}): ${4:void} {\n  $0\n}',
      insertTextRules: snippetRule,
      documentation: 'Define a generic polymorphic function',
      range,
    },
    {
      label: 'type (GADT)',
      kind: K.Snippet,
      insertText:
        'type ${1:Expr}<a> =\n  | ${2:Lit}(value: number): ${1:Expr}<number>\n  | ${3:Bool}(value: boolean): ${1:Expr}<boolean>\n  | ${4:Add}(left: ${1:Expr}<number>, right: ${1:Expr}<number>): ${1:Expr}<number>',
      insertTextRules: snippetRule,
      documentation: 'Declare a Generalized Algebraic Data Type (GADT)',
      range,
    },
    {
      label: 'match',
      kind: K.Snippet,
      insertText: 'match (${1:expr}) {\n  ${2:Pattern} => ${3:result}\n  ... => ${4:fallback}\n}',
      insertTextRules: snippetRule,
      documentation: 'Exhaustive pattern match expression',
      range,
    },
    {
      label: 'switch',
      kind: K.Snippet,
      insertText: 'switch (${1:expr}) {\n  case ${2:value} => ${3:result};\n  default => ${4:fallback};\n}',
      insertTextRules: snippetRule,
      documentation: 'Multi-branch switch statement',
      range,
    },
    {
      label: 'module',
      kind: K.Snippet,
      insertText: 'module ${1:ModuleName} {\n  export function ${2:doWork}(): ${3:void} {\n    $0\n  }\n}',
      insertTextRules: snippetRule,
      documentation: 'Define a named module namespace with exports',
      range,
    },
    {
      label: 'extern function',
      kind: K.Snippet,
      insertText: 'extern function ${1:name}(${2:param}: ${3:string}): ${4:void};',
      insertTextRules: snippetRule,
      documentation: 'Declare a foreign JavaScript function interface binding',
      range,
    },
  ];
}

function buildQuickFixTextEdit(
  monaco: MonacoNamespace,
  model: MonacoModel,
  diag: Diagnostic,
  fix: QuickFix,
  lineCount: number
): { range: MonacoRange; text: string } {
  const targetLine = fix.targetLine || diag.line;
  const safeLine = Math.min(Math.max(1, targetLine), lineCount);
  const lineContent = model.getLineContent(safeLine);

  if (fix.editRange) {
    return {
      range: new monaco.Range(
        Math.max(1, fix.editRange.startLine),
        Math.max(1, fix.editRange.startCol),
        Math.max(1, fix.editRange.endLine),
        Math.max(1, fix.editRange.endCol)
      ),
      text: fix.replacementText,
    };
  }
  if (fix.actionKind === 'insert_import') {
    return {
      range: new monaco.Range(1, 1, 1, 1),
      text: `${fix.replacementText.replace(/\n*$/, '')}\n`,
    };
  }
  if (fix.actionKind === 'add_match_arm') {
    return {
      range: new monaco.Range(safeLine, lineContent.length + 1, safeLine, lineContent.length + 1),
      text: `\n${fix.replacementText}`,
    };
  }
  if (fix.actionKind === 'add_let' && targetLine === 1 && !lineContent.startsWith('let ')) {
    return {
      range: new monaco.Range(1, 1, 1, 1),
      text: `${fix.replacementText.replace(/\n*$/, '')}\n`,
    };
  }
  return {
    range: new monaco.Range(safeLine, 1, safeLine, lineContent.length + 1),
    text: fix.replacementText,
  };
}

export function registerTypeLangLspProviders(
  monaco: MonacoNamespace,
  options: TypeLangLspProviderOptions
): MonacoDisposable[] {
  const padding = options.codeActionLinePadding ?? 1;
  const disposables: MonacoDisposable[] = [];

  // Definition
  disposables.push(
    monaco.languages.registerDefinitionProvider(TYPELANG_LANGUAGE_ID, {
      provideDefinition: (model: MonacoModel, position: MonacoPosition) => {
        const target = options.resolveTarget(model, position);
        const mapResult = (defLoc: ReturnType<typeof getDefinitionLocation>) => {
          if (!defLoc) return null;

          if (target.resolveDefinition) {
            const resolved = target.resolveDefinition(defLoc);
            if (!resolved) return null;
            if (!resolved.isSameFile) {
              resolved.onOpenOther?.();
              return null;
            }
            return {
              uri: model.uri,
              range: {
                startLineNumber: Math.max(1, resolved.line),
                startColumn: Math.max(1, resolved.col),
                endLineNumber: Math.max(1, resolved.endLine),
                endColumn: Math.max(1, resolved.endCol),
              },
            };
          }

          return {
            uri: model.uri,
            range: {
              startLineNumber: Math.max(1, defLoc.line - target.offsetLine),
              startColumn: Math.max(1, defLoc.col),
              endLineNumber: Math.max(1, (defLoc.endLine || defLoc.line) - target.offsetLine),
              endColumn: Math.max(1, defLoc.endCol || defLoc.col),
            },
          };
        };

        const asyncClient = options.getAsyncLspClient?.();
        if (asyncClient) {
          return asyncClient
            .getDefinition(target.activeFilePath, target.code, target.line, target.col)
            .then(mapResult)
            .catch(() => null);
        }
        return mapResult(getDefinitionLocation(target.code, target.line, target.col, target.lspCtx));
      },
    })
  );

  // Hover
  disposables.push(
    monaco.languages.registerHoverProvider(TYPELANG_LANGUAGE_ID, {
      provideHover: (model: MonacoModel, position: MonacoPosition) => {
        const target = options.resolveTarget(model, position);
        const word = model.getWordAtPosition(position);
        const mapResult = (hover: ReturnType<typeof getHoverInformation>) => {
          if (!hover || !hover.contents || hover.contents.length === 0) return null;

          const unique = Array.from(new Set(hover.contents.map(c => (c || '').trim()).filter(Boolean)));
          if (unique.length === 0) return null;

          return {
            range: word
              ? {
                  startLineNumber: position.lineNumber,
                  endLineNumber: position.lineNumber,
                  startColumn: word.startColumn,
                  endColumn: word.endColumn,
                }
              : undefined,
            contents: [{ value: unique.join('\n\n') }],
          };
        };

        const asyncClient = options.getAsyncLspClient?.();
        if (asyncClient) {
          return asyncClient
            .getHover(target.activeFilePath, target.code, target.line, target.col)
            .then(mapResult)
            .catch(() => null);
        }
        return mapResult(getHoverInformation(target.code, target.line, target.col, target.lspCtx));
      },
    })
  );

  // Completion (with import-specifier string quote range replacement)
  disposables.push(
    monaco.languages.registerCompletionItemProvider(TYPELANG_LANGUAGE_ID, {
      triggerCharacters: ['.', '{', ' ', ',', ':', '<', '"', '/', '@'],
      provideCompletionItems: (model: MonacoModel, position: MonacoPosition) => {
        const lineContent = model.getLineContent(position.lineNumber);
        const beforeCursor = lineContent.slice(0, position.column - 1);
        const word = model.getWordUntilPosition(position);
        let range: MonacoRange = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn,
        };

        const importStrMatch = beforeCursor.match(/\bimport\b(?:[\s\S]*?\bfrom\s+)?(["'])([^"']*)$/);
        if (importStrMatch) {
          const quoteIdx = beforeCursor.lastIndexOf(importStrMatch[1]);
          if (quoteIdx >= 0) {
            range = {
              startLineNumber: position.lineNumber,
              endLineNumber: position.lineNumber,
              startColumn: quoteIdx + 2,
              endColumn: position.column,
            };
          }
        }

        const target = options.resolveTarget(model, position);
        const mapResult = (items: ReturnType<typeof getCompletionInformation>) => {
          if (items.length === 0 && options.includeFallbackSnippets) {
            return { suggestions: buildFallbackSnippets(monaco, range) };
          }

          return {
            suggestions: items.map((item, idx) => ({
              label: item.label,
              kind: mapCompletionKind(monaco, item.kind),
              detail: item.detail,
              documentation: item.documentation ? { value: item.documentation, isTrusted: true } : undefined,
              insertText: item.insertText ?? item.label,
              insertTextRules: item.isSnippet
                ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
                : undefined,
              filterText: item.filterText,
              range,
              sortText: item.sortText || String(idx).padStart(4, '0'),
            })),
          };
        };

        const asyncClient = options.getAsyncLspClient?.();
        if (asyncClient) {
          return asyncClient
            .getCompletions(target.activeFilePath, target.code, target.line, target.col)
            .then(mapResult)
            .catch(() => ({ suggestions: [] }));
        }
        return mapResult(getCompletionInformation(target.code, target.line, target.col, target.lspCtx));
      },
    })
  );

  // Code actions / quick-fixes (range-aware native Monaco WorkspaceEdit)
  disposables.push(
    monaco.languages.registerCodeActionProvider(TYPELANG_LANGUAGE_ID, {
      provideCodeActions: (model: MonacoModel, range: MonacoRange) => {
        const lineCount = model.getLineCount();
        const matching = options.getDiagnostics().filter(
          d =>
            (d.line || 1) >= range.startLineNumber - padding &&
            (d.line || 1) <= range.endLineNumber + padding &&
            d.quickFixes?.length
        );
        const actions: Array<Record<string, unknown>> = [];

        for (const diag of matching) {
          for (const fix of diag.quickFixes || []) {
            const textEdit = buildQuickFixTextEdit(monaco, model, diag, fix, lineCount);
            actions.push({
              title: fix.title,
              kind: 'quickfix',
              isPreferred: true,
              edit: {
                edits: [
                  {
                    resource: model.uri,
                    textEdit,
                  },
                ],
              },
            });
          }
        }
        return { actions, dispose: () => {} };
      },
    })
  );

  // Rename (F2)
  disposables.push(
    monaco.languages.registerRenameProvider(TYPELANG_LANGUAGE_ID, {
      provideRenameEdits: (model: MonacoModel, position: MonacoPosition, newName: string) => {
        const target = options.resolveTarget(model, position);
        const useWorkspacePaths = Boolean(target.lspCtx?.workspace || options.getAsyncLspClient?.());
        const mapResult = (result: ReturnType<typeof getRenameLocations>) => {
          if (result.error) {
            return { edits: [], rejectReason: result.error };
          }
          const activePath = target.activeFilePath;
          const activeEdits = result.edits.filter(e =>
            useWorkspacePaths ? e.filePath === activePath : e.line > target.offsetLine
          );
          const otherEdits = useWorkspacePaths
            ? result.edits.filter(e => e.filePath !== activePath)
            : [];

          if (otherEdits.length > 0) {
            options.onApplyOtherFileEdits?.(otherEdits);
          }

          const lineCount = model.getLineCount();
          return {
            edits: activeEdits
              .map(e => {
                const localLine = useWorkspacePaths ? e.line : e.line - target.offsetLine;
                if (localLine < 1 || localLine > lineCount) return null;
                return {
                  resource: model.uri,
                  textEdit: {
                    range: new monaco.Range(localLine, e.startCol, localLine, e.endCol),
                    text: e.newText,
                  },
                };
              })
              .filter((item): item is NonNullable<typeof item> => item !== null),
          };
        };

        const asyncClient = options.getAsyncLspClient?.();
        if (asyncClient) {
          return asyncClient
            .getRename(target.activeFilePath, target.code, target.line, target.col, newName)
            .then(mapResult)
            .catch(err => ({ edits: [], rejectReason: String(err?.message || err) }));
        }
        return mapResult(getRenameLocations(target.code, target.line, target.col, newName, target.lspCtx));
      },
    })
  );

  // Find All References (Shift+F12)
  disposables.push(
    monaco.languages.registerReferenceProvider(TYPELANG_LANGUAGE_ID, {
      provideReferences: (
        model: MonacoModel,
        position: MonacoPosition,
        context?: { includeDeclaration?: boolean }
      ) => {
        const target = options.resolveTarget(model, position);
        const sym = getWordAtPosition(target.code, target.line, target.col) || '';
        const useWorkspacePaths = Boolean(target.lspCtx?.workspace || options.getAsyncLspClient?.());
        const mapResult = (refs: ReturnType<typeof getReferencesLocations>) => {
          if (sym && refs.length > 0) {
            options.onReferencesFound?.(sym, refs);
          }
          const lineCount = model.getLineCount();
          return refs
            .filter(r => (useWorkspacePaths ? r.filePath === target.activeFilePath : r.line > target.offsetLine))
            .map(r => {
              const localLine = useWorkspacePaths ? r.line : r.line - target.offsetLine;
              if (localLine < 1 || localLine > lineCount) return null;
              return {
                uri: model.uri,
                range: new monaco.Range(localLine, r.startCol, localLine, r.endCol),
              };
            })
            .filter((item): item is NonNullable<typeof item> => item !== null);
        };

        const includeDeclaration = context?.includeDeclaration !== false;
        const asyncClient = options.getAsyncLspClient?.();
        if (asyncClient) {
          return asyncClient
            .getReferences(target.activeFilePath, target.code, target.line, target.col, includeDeclaration)
            .then(mapResult)
            .catch(() => []);
        }
        return mapResult(
          getReferencesLocations(
            target.code,
            target.line,
            target.col,
            target.lspCtx,
            { includeDeclaration }
          )
        );
      },
    })
  );

  // Signature Help
  disposables.push(
    monaco.languages.registerSignatureHelpProvider(TYPELANG_LANGUAGE_ID, {
      signatureHelpTriggerCharacters: ['(', ','],
      signatureHelpRetriggerCharacters: [','],
      provideSignatureHelp: (model: MonacoModel, position: MonacoPosition) => {
        const target = options.resolveTarget(model, position);
        const mapResult = (help: ReturnType<typeof getSignatureHelp>) => {
          if (!help || help.signatures.length === 0) return null;
          return {
            value: {
              signatures: help.signatures.map(sig => ({
                label: sig.label,
                documentation: sig.documentation ? { value: sig.documentation } : undefined,
                parameters: sig.parameters.map(p => ({
                  label: p.label,
                  documentation: p.documentation ? { value: p.documentation } : undefined,
                })),
              })),
              activeSignature: help.activeSignature,
              activeParameter: help.activeParameter,
            },
            dispose: () => {},
          };
        };

        const asyncClient = options.getAsyncLspClient?.();
        if (asyncClient) {
          return asyncClient
            .getSignatureHelp(target.activeFilePath, target.code, target.line, target.col)
            .then(mapResult)
            .catch(() => null);
        }
        return mapResult(getSignatureHelp(target.code, target.line, target.col, target.lspCtx));
      },
    })
  );

  return disposables;
}

export function disposeMonacoDisposables(disposables: MonacoDisposable[]): void {
  for (const d of disposables) {
    try {
      d.dispose();
    } catch {
      // Monaco may already have disposed the provider during teardown
    }
  }
  disposables.length = 0;
}
