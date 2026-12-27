import React, { useRef, useEffect, useState, useCallback } from 'react';
import Editor, { OnMount } from '@monaco-editor/react';
import { Diagnostic, QuickFix } from '../../lang/types';
import { ProjectWorkspace } from '../../lang/workspace';
import { getWordAtPosition, RenameEdit, ReferenceLocation } from '../../lang/lsp';
import {
  AsyncLspProviderBridge,
  MonacoDisposable,
  MonacoMarkerData,
  MonacoModel,
  MonacoNamespace,
  disposeMonacoDisposables,
  ensureTypeLangLanguageAndThemes,
  getMonacoLanguageForPath,
  registerTypeLangLspProviders,
  setTypeLangModelMarkers,
} from '../editor/monacoSetup';

interface MonacoEditorHandle {
  getModel: () => MonacoModel | null;
  revealPositionInCenter: (pos: { lineNumber: number; column: number }) => void;
  setPosition: (pos: { lineNumber: number; column: number }) => void;
  focus: () => void;
  onDidChangeCursorPosition: (
    listener: (e: { position: { lineNumber: number; column: number } }) => void
  ) => MonacoDisposable;
  addCommand: (keybinding: number, handler: () => void) => string | null;
}

interface IdeMonacoEditorProps {
  filePath: string;
  code: string;
  workspace?: ProjectWorkspace | null;
  asyncLspClient?: AsyncLspProviderBridge | null;
  diagnostics: Diagnostic[];
  revealTarget?: { filePath: string; line: number; col: number; nonce: number } | null;
  onChange: (value: string) => void;
  onOpenFileAt: (targetFilePath: string, line?: number, col?: number) => void;
  onCursorChange?: (pos: { line: number; col: number; word?: string }) => void;
  onRunShortcut?: () => void;
  onSaveShortcut?: () => void;
  onQuickOpenShortcut?: () => void;
  onGlobalSearchShortcut?: () => void;
  onApplyWorkspaceEdits?: (edits: RenameEdit[]) => void;
  onReferencesFound?: (symbol: string, refs: ReferenceLocation[]) => void;
  onExternalDiagnosticsChange?: (filePath: string, diagnostics: Diagnostic[]) => void;
  onApplyQuickFix?: (filePath: string, fix: QuickFix) => void;
}

export const IdeMonacoEditor: React.FC<IdeMonacoEditorProps> = ({
  filePath,
  code,
  workspace = null,
  asyncLspClient = null,
  diagnostics,
  revealTarget,
  onChange,
  onOpenFileAt,
  onCursorChange,
  onRunShortcut,
  onSaveShortcut,
  onQuickOpenShortcut,
  onGlobalSearchShortcut,
  onApplyWorkspaceEdits,
  onReferencesFound,
  onExternalDiagnosticsChange,
  onApplyQuickFix,
}) => {
  const editorRef = useRef<MonacoEditorHandle | null>(null);
  const monacoRef = useRef<MonacoNamespace | null>(null);
  const disposablesRef = useRef<MonacoDisposable[]>([]);
  const [useFallback, setUseFallback] = useState(false);

  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const asyncLspClientRef = useRef(asyncLspClient);
  asyncLspClientRef.current = asyncLspClient;
  const diagnosticsRef = useRef(diagnostics);
  diagnosticsRef.current = diagnostics;
  const onOpenFileAtRef = useRef(onOpenFileAt);
  onOpenFileAtRef.current = onOpenFileAt;
  const onRunShortcutRef = useRef(onRunShortcut);
  onRunShortcutRef.current = onRunShortcut;
  const onSaveShortcutRef = useRef(onSaveShortcut);
  onSaveShortcutRef.current = onSaveShortcut;
  const onQuickOpenShortcutRef = useRef(onQuickOpenShortcut);
  onQuickOpenShortcutRef.current = onQuickOpenShortcut;
  const onGlobalSearchShortcutRef = useRef(onGlobalSearchShortcut);
  onGlobalSearchShortcutRef.current = onGlobalSearchShortcut;
  const onApplyWorkspaceEditsRef = useRef(onApplyWorkspaceEdits);
  onApplyWorkspaceEditsRef.current = onApplyWorkspaceEdits;
  const onReferencesFoundRef = useRef(onReferencesFound);
  onReferencesFoundRef.current = onReferencesFound;
  const onExternalDiagnosticsChangeRef = useRef(onExternalDiagnosticsChange);
  onExternalDiagnosticsChangeRef.current = onExternalDiagnosticsChange;
  const onApplyQuickFixRef = useRef(onApplyQuickFix);
  onApplyQuickFixRef.current = onApplyQuickFix;

  useEffect(() => {
    return () => {
      disposeMonacoDisposables(disposablesRef.current);
    };
  }, []);

  // Update Monaco diagnostic squigglies when active file or diagnostics change
  useEffect(() => {
    if (!monacoRef.current || !editorRef.current || useFallback) return;
    const model = editorRef.current.getModel();
    if (!model) return;
    setTypeLangModelMarkers(monacoRef.current, model, 'typelang-ide', diagnostics);
  }, [diagnostics, filePath, code, useFallback]);

  // Reveal line/column requested from Problems panel or Go-to-Definition
  useEffect(() => {
    if (!revealTarget || revealTarget.filePath !== filePath || !editorRef.current || useFallback) return;
    const lineNumber = Math.max(1, revealTarget.line);
    const column = Math.max(1, revealTarget.col);
    const timer = setTimeout(() => {
      if (!editorRef.current) return;
      editorRef.current.revealPositionInCenter({ lineNumber, column });
      editorRef.current.setPosition({ lineNumber, column });
      editorRef.current.focus();
    }, 50);
    return () => clearTimeout(timer);
  }, [revealTarget, filePath, useFallback]);

  const handleCursorMoved = useCallback(
    (line: number, col: number) => {
      if (!onCursorChange) return;
      const word = getWordAtPosition(code, line, col) || undefined;
      onCursorChange({ line, col, word });
    },
    [code, onCursorChange]
  );

  const handleDidMount: OnMount = (editorRaw, monacoRaw) => {
    const editor = editorRaw as unknown as MonacoEditorHandle;
    const monaco = monacoRaw as unknown as MonacoNamespace;
    editorRef.current = editor;
    monacoRef.current = monaco;
    disposeMonacoDisposables(disposablesRef.current);

    ensureTypeLangLanguageAndThemes(monaco);
    monaco.editor.setTheme('typelang-ide-slate');

    // Forward built-in Monaco language worker markers (JSON/JSONC/JS) to the unified Problems panel
    const syncExternalMarkersForUri = (uri: MonacoModel['uri']) => {
      if (!uri) return;
      const targetPath = uri.path || filePathRef.current;
      const markers: MonacoMarkerData[] = monaco.editor.getModelMarkers({ resource: uri }) || [];
      const external = markers
        .filter(m => m.owner !== 'typelang-ide')
        .map((m): Diagnostic => ({
          file: targetPath,
          line: Math.max(1, m.startLineNumber || 1),
          col: Math.max(1, m.startColumn || 1),
          endLine: Math.max(1, m.endLineNumber || m.startLineNumber || 1),
          endCol: Math.max(1, m.endColumn || (m.startColumn || 1) + 1),
          severity:
            m.severity === monaco.MarkerSeverity.Error
              ? 'error'
              : m.severity === monaco.MarkerSeverity.Warning
                ? 'warning'
                : 'info',
          category: m.owner === 'json' ? 'Module Resolution' : 'Syntax Error',
          message: m.message || 'Syntax diagnostic',
        }));
      onExternalDiagnosticsChangeRef.current?.(targetPath, external);
    };

    disposablesRef.current.push(
      monaco.editor.onDidChangeMarkers(uris => {
        const activeModel = editor.getModel();
        if (!activeModel) return;
        for (const uri of uris) {
          if (uri.toString() === activeModel.uri.toString()) {
            syncExternalMarkersForUri(uri);
          }
        }
      })
    );

    const initialModel = editor.getModel();
    if (initialModel) {
      syncExternalMarkersForUri(initialModel.uri);
    }

    disposablesRef.current.push(
      ...registerTypeLangLspProviders(monaco, {
        resolveTarget: (model, position) => ({
          code: model.getValue(),
          line: position.lineNumber,
          col: position.column,
          offsetLine: 0,
          activeFilePath: filePathRef.current,
          lspCtx: {
            workspace: workspaceRef.current || undefined,
            filePath: filePathRef.current,
          },
          resolveDefinition: defLoc => {
            const targetFile = defLoc.file || filePathRef.current;
            if (targetFile === filePathRef.current) {
              return {
                isSameFile: true,
                line: defLoc.line,
                col: defLoc.col,
                endLine: defLoc.endLine || defLoc.line,
                endCol: defLoc.endCol || defLoc.col,
              };
            }
            return {
              isSameFile: false,
              line: defLoc.line,
              col: defLoc.col,
              endLine: defLoc.endLine || defLoc.line,
              endCol: defLoc.endCol || defLoc.col,
              onOpenOther: () => onOpenFileAtRef.current(targetFile, defLoc.line, defLoc.col),
            };
          },
        }),
        getDiagnostics: () => diagnosticsRef.current,
        getAsyncLspClient: () => asyncLspClientRef.current,
        onApplyOtherFileEdits: edits => onApplyWorkspaceEditsRef.current?.(edits),
        onReferencesFound: (sym, refs) => onReferencesFoundRef.current?.(sym, refs),
        codeActionLinePadding: 1,
      })
    );

    disposablesRef.current.push(
      editor.onDidChangeCursorPosition(e => {
        handleCursorMoved(e.position.lineNumber, e.position.column);
      })
    );

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
      onRunShortcutRef.current?.();
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      onSaveShortcutRef.current?.();
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyP, () => {
      onQuickOpenShortcutRef.current?.();
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyF, () => {
      onGlobalSearchShortcutRef.current?.();
    });
  };

  if (useFallback) {
    return (
      <textarea
        value={code}
        onChange={e => onChange(e.target.value)}
        className="w-full h-full bg-[#0f172a] text-slate-100 font-mono text-sm p-4 focus:outline-none resize-none"
        spellCheck={false}
      />
    );
  }

  return (
    <div className="w-full h-full bg-[#0f172a] relative">
      <Editor
        height="100%"
        path={filePath}
        language={getMonacoLanguageForPath(filePath)}
        value={code}
        onChange={val => onChange(val ?? '')}
        onMount={handleDidMount}
        theme="typelang-ide-slate"
        loading={
          <div className="flex items-center justify-center h-full bg-[#0f172a] text-slate-500 text-xs font-mono">
            Initializing TypeLang LSP...
          </div>
        }
        options={{
          minimap: { enabled: false },
          fontSize: 13.5,
          fontFamily: '"JetBrains Mono", ui-monospace, monospace',
          lineNumbers: 'on',
          scrollBeyondLastLine: false,
          automaticLayout: true,
          tabSize: 2,
          padding: { top: 12, bottom: 12 },
          renderLineHighlight: 'line',
          quickSuggestions: true,
          suggestOnTriggerCharacters: true,
        }}
      />
      <button
        type="button"
        onClick={() => setUseFallback(true)}
        className="sr-only"
      >
        Use plain text editor fallback
      </button>
    </div>
  );
};
