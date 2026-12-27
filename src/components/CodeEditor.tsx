import React, { useRef, useEffect, useState, useCallback } from 'react';
import Editor, { OnMount } from '@monaco-editor/react';
import { Diagnostic, QuickFix } from '../lang/types';
import { ProjectFile } from '../types/project';
import {
  Sparkles,
  Info,
  Code2,
  AlertCircle,
  Plus,
  FileCode,
  X,
  Edit3,
  Trash2,
  Play,
  Square,
  Crosshair,
  Layers,
  ArrowRight,
  Maximize2,
  Minimize2,
  Settings2,
  WrapText,
  Sliders,
  Columns
} from 'lucide-react';
import { inspectTypeAtPosition, getWordAtPosition, TypeInspectionResult } from '../lang/lsp';
import {
  MonacoDisposable,
  MonacoNamespace,
  disposeMonacoDisposables,
  ensureTypeLangLanguageAndThemes,
  registerTypeLangLspProviders,
  setTypeLangModelMarkers,
} from './editor/monacoSetup';

// Module-level tracking for Monaco provider disposables to avoid duplicate providers across re-mounts
let playgroundLspDisposables: MonacoDisposable[] = [];

interface CodeEditorProps {
  files: ProjectFile[];
  activeFileId: string;
  onFileSelect: (id: string) => void;
  onFileAdd: () => void;
  onFileDelete: (id: string) => void;
  onFileRename: (id: string) => void;
  code: string;
  onChange: (value: string) => void;
  onRun: () => void;
  onStop?: () => void;
  isRunning?: boolean;
  onFormat?: () => void;
  onApplyQuickFix?: (fix: QuickFix) => void;
  diagnostics: Diagnostic[];
  onCursorChange?: (pos: { line: number; col: number; word?: string }) => void;
  onOpenTypeExplorer?: () => void;
  splitPct?: number;
  onSetSplitPct?: (pct: number) => void;
  isMaximized?: boolean;
  onToggleMaximize?: () => void;
  onOpenVSCodeModal?: () => void;
  currentExampleName?: string;
}

export const CodeEditor: React.FC<CodeEditorProps> = ({
  files,
  activeFileId,
  onFileSelect,
  onFileAdd,
  onFileDelete,
  onFileRename,
  code,
  onChange,
  onRun,
  onStop,
  isRunning = false,
  onFormat,
  onApplyQuickFix,
  diagnostics,
  onCursorChange,
  onOpenTypeExplorer,
  splitPct = 60,
  onSetSplitPct,
  isMaximized = false,
  onToggleMaximize,
  onOpenVSCodeModal,
  currentExampleName
}) => {
  const editorRef = useRef<any>(null);
  const monacoRef = useRef<any>(null);
  const filesRef = useRef(files);
  filesRef.current = files;
  const activeFileIdRef = useRef(activeFileId);
  activeFileIdRef.current = activeFileId;
  const onFileSelectRef = useRef(onFileSelect);
  onFileSelectRef.current = onFileSelect;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [useFallbackTextarea, setUseFallbackTextarea] = useState<boolean>(false);

  // Editor Display & Large Screen Customization Preferences
  const [fontSize, setFontSize] = useState<number>(() => {
    const saved = localStorage.getItem('typelang_editor_font_size');
    return saved ? parseInt(saved, 10) || 14 : 14;
  });
  const [showMinimap, setShowMinimap] = useState<boolean>(() => {
    return localStorage.getItem('typelang_editor_minimap') === 'true';
  });
  const [wordWrap, setWordWrap] = useState<'on' | 'off'>(() => {
    return (localStorage.getItem('typelang_editor_wordwrap') as 'on' | 'off') || 'off';
  });
  const [showSettingsMenu, setShowSettingsMenu] = useState<boolean>(false);
  const [showMobileKeys, setShowMobileKeys] = useState<boolean>(true);

  const insertSnippetAtCursor = (snippet: string) => {
    if (!useFallbackTextarea && editorRef.current) {
      const editor = editorRef.current;
      const selection = editor.getSelection();
      if (selection) {
        editor.executeEdits('mobile-keys', [{
          range: selection,
          text: snippet,
          forceMoveMarkers: true
        }]);
        editor.focus();
      }
      return;
    }
    if (textareaRef.current) {
      const el = textareaRef.current;
      const start = el.selectionStart || 0;
      const end = el.selectionEnd || 0;
      const next = code.slice(0, start) + snippet + code.slice(end);
      onChange(next);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(start + snippet.length, start + snippet.length);
      });
    }
  };

  const handleFontSizeChange = (delta: number) => {
    const nextSize = Math.min(24, Math.max(11, fontSize + delta));
    setFontSize(nextSize);
    localStorage.setItem('typelang_editor_font_size', nextSize.toString());
  };

  const handleToggleMinimap = () => {
    const next = !showMinimap;
    setShowMinimap(next);
    localStorage.setItem('typelang_editor_minimap', next ? 'true' : 'false');
  };

  const handleToggleWordWrap = () => {
    const next = wordWrap === 'on' ? 'off' : 'on';
    setWordWrap(next);
    localStorage.setItem('typelang_editor_wordwrap', next);
  };

  // Quick mobile type inspector preview popup
  const [mobileHoverResult, setMobileHoverResult] = useState<TypeInspectionResult | null>(null);
  const [mobileHoverColorized, setMobileHoverColorized] = useState<{ snippet: string; html: string } | null>(null);
  const mobileHoverTimeoutRef = useRef<any>(null);
  const mobileHoverSnippet = mobileHoverResult
    ? mobileHoverResult.category === 'keyword'
      ? mobileHoverResult.symbol
      : mobileHoverResult.signature || mobileHoverResult.typeString
    : '';

  useEffect(() => {
    const colorize = monacoRef.current?.editor?.colorize;
    if (!mobileHoverSnippet || !colorize || useFallbackTextarea) return;

    let isCurrent = true;
    void colorize(mobileHoverSnippet, 'typelang', { theme: 'typelang-dark' })
      .then((html: string) => {
        if (isCurrent) setMobileHoverColorized({ snippet: mobileHoverSnippet, html });
      })
      .catch(() => undefined);

    return () => {
      isCurrent = false;
    };
  }, [mobileHoverSnippet, useFallbackTextarea]);

  const diagnosticsRef = useRef<Diagnostic[]>(diagnostics);
  diagnosticsRef.current = diagnostics;
  const onApplyQuickFixRef = useRef(onApplyQuickFix);
  onApplyQuickFixRef.current = onApplyQuickFix;

  // Clean up global Monaco providers on unmount to prevent duplicate hover/completion entries
  useEffect(() => {
    return () => {
      disposeMonacoDisposables(playgroundLspDisposables);
    };
  }, []);

  const handleCursorMoved = useCallback((line: number, col: number) => {
    const word = getWordAtPosition(code, line, col) || undefined;
    if (onCursorChange) {
      onCursorChange({ line, col, word });
    }
  }, [code, onCursorChange]);

  const handleEditorDidMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;

    const sortFilesByDependencies = (fileList: ProjectFile[]) => {
      const graph = new Map<string, string[]>();
      const moduleToFile = new Map<string, string>();
      
      for (const f of fileList) {
        const modMatch = f.content.match(/module\s+([A-Za-z_][A-Za-z0-9_]*)/g);
        if (modMatch) {
          for (const m of modMatch) {
            const modName = m.replace('module', '').trim();
            moduleToFile.set(modName, f.id);
          }
        }
      }
      
      for (const f of fileList) {
        const deps = new Set<string>();
        const importMatch = f.content.match(/import\s+([A-Za-z_][A-Za-z0-9_]*)/g);
        if (importMatch) {
          for (const imp of importMatch) {
            const modName = imp.replace('import', '').trim();
            if (moduleToFile.has(modName) && moduleToFile.get(modName) !== f.id) {
              deps.add(moduleToFile.get(modName)!);
            }
          }
        }
        graph.set(f.id, Array.from(deps));
      }
      
      const result: ProjectFile[] = [];
      const visited = new Set<string>();
      const visiting = new Set<string>();
      
      const visit = (f: ProjectFile) => {
        if (visited.has(f.id)) return;
        if (visiting.has(f.id)) return;
        visiting.add(f.id);
        
        const deps = graph.get(f.id) || [];
        for (const depId of deps) {
          const depFile = fileList.find(x => x.id === depId);
          if (depFile) {
            visit(depFile);
          }
        }
        
        visiting.delete(f.id);
        visited.add(f.id);
        result.push(f);
      };
      
      for (const f of fileList) {
        visit(f);
      }
      
      return result;
    };

    const getVirtualWorkspace = (modelValue: string) => {
      const currentFiles = sortFilesByDependencies(filesRef.current);
      if (currentFiles.length === 0) {
        return { combinedSource: '', offsetLine: 0, map: [] };
      }
      if (currentFiles.length === 1) {
        return { 
          combinedSource: modelValue, 
          offsetLine: 0,
          map: [{
            fileId: currentFiles[0].id,
            filename: currentFiles[0].name,
            startLine: 1,
            endLine: modelValue.split('\n').length,
            content: modelValue
          }]
        };
      }

      let combinedSource = '';
      let currentLine = 1;
      let offsetLine = 0;
      const map: { fileId: string; filename: string; startLine: number; endLine: number; content: string }[] = [];

      currentFiles.forEach((f, index) => {
        const header = `// File: ${f.name}\n`;
        const isTarget = f.id === activeFileIdRef.current;
        const content = isTarget ? modelValue : f.content;
        
        if (isTarget) {
          offsetLine = currentLine;
        }
        
        const fileLines = content.split('\n').length;
        const startLine = currentLine + 1; // Code starts after header line
        const endLine = startLine + fileLines - 1;
        
        map.push({
          fileId: f.id,
          filename: f.name,
          startLine,
          endLine,
          content
        });

        combinedSource += header + content;
        if (index < currentFiles.length - 1) {
          combinedSource += '\n\n';
          currentLine = endLine + 2;
        }
      });
      
      return { combinedSource, offsetLine, map };
    };

    disposeMonacoDisposables(playgroundLspDisposables);

    const typedMonaco = monaco as unknown as MonacoNamespace;
    ensureTypeLangLanguageAndThemes(typedMonaco);
    typedMonaco.editor.setTheme('typelang-dark');

    playgroundLspDisposables = registerTypeLangLspProviders(typedMonaco, {
      resolveTarget: (model, position) => {
        const docCode = model.getValue();
        const virtualWs = getVirtualWorkspace(docCode);
        return {
          code: virtualWs.combinedSource,
          line: position.lineNumber + virtualWs.offsetLine,
          col: position.column,
          offsetLine: virtualWs.offsetLine,
          activeFilePath: activeFileIdRef.current,
          resolveDefinition: defLoc => {
            const targetFile = virtualWs.map.find(m => defLoc.line >= m.startLine && defLoc.line <= m.endLine);
            if (!targetFile) return null;
            const localLine = defLoc.line - targetFile.startLine + 1;
            const localEndLine = (defLoc.endLine || defLoc.line) - targetFile.startLine + 1;
            if (targetFile.fileId === activeFileIdRef.current) {
              return {
                isSameFile: true,
                line: localLine,
                col: defLoc.col,
                endLine: localEndLine,
                endCol: defLoc.endCol || defLoc.col,
              };
            }
            return {
              isSameFile: false,
              line: localLine,
              col: defLoc.col,
              endLine: localEndLine,
              endCol: defLoc.endCol || defLoc.col,
              onOpenOther: () => {
                onFileSelectRef.current(targetFile.fileId);
                setTimeout(() => {
                  if (editorRef.current) {
                    editorRef.current.revealPositionInCenter({ lineNumber: localLine, column: defLoc.col });
                    editorRef.current.setPosition({ lineNumber: localLine, column: defLoc.col });
                    editorRef.current.focus();
                  }
                }, 80);
              },
            };
          },
        };
      },
      getDiagnostics: () => diagnosticsRef.current.filter(d => !d.fileId || d.fileId === activeFileIdRef.current),
      includeFallbackSnippets: true,
      codeActionLinePadding: 0,
    });

    // Listen to cursor position changes to update Type Explorer
    editor.onDidChangeCursorPosition((e: any) => {
      if (e && e.position) {
        handleCursorMoved(e.position.lineNumber, e.position.column);
      }
    });

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
      onRun();
    });

    if (onFormat) {
      editor.addCommand(monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF, () => {
        onFormat();
      });
    }
  };

  /**
   * Triggers a hover action at the current cursor position.
   * Useful for mobile touchscreens or keyboard shortcuts.
   */
  const handleTriggerHoverAtCursor = () => {
    let line = 1;
    let col = 1;

    if (!useFallbackTextarea && editorRef.current) {
      const position = editorRef.current.getPosition();
      if (position) {
        line = position.lineNumber;
        col = position.column;
      }
      editorRef.current.focus();
      // Execute Monaco's native Show Hover action
      try {
        editorRef.current.getAction('editor.action.showHover')?.run();
      } catch (err) {
        console.warn('Monaco hover action error', err);
      }
    } else if (textareaRef.current) {
      const start = textareaRef.current.selectionStart || 0;
      const textUpToCursor = code.substring(0, start);
      const linesArray = textUpToCursor.split('\n');
      line = linesArray.length;
      col = linesArray[linesArray.length - 1].length + 1;
    }

    // Inspect the type at this position
    const inspected = inspectTypeAtPosition(code, line, col);
    if (inspected) {
      setMobileHoverResult(inspected);
      if (mobileHoverTimeoutRef.current) {
        clearTimeout(mobileHoverTimeoutRef.current);
      }
      mobileHoverTimeoutRef.current = setTimeout(() => {
        setMobileHoverResult(null);
      }, 7000);
    }

    if (onCursorChange) {
      const word = getWordAtPosition(code, line, col) || undefined;
      onCursorChange({ line, col, word });
    }
  };

  useEffect(() => {
    if (!monacoRef.current || !editorRef.current) return;
    const monaco = monacoRef.current;
    const model = editorRef.current.getModel();
    if (!model) return;

    const activeDiags = diagnostics.filter(d => !d.fileId || d.fileId === activeFileId);
    setTypeLangModelMarkers(monaco as unknown as MonacoNamespace, model, 'typelang', activeDiags);
  }, [diagnostics, activeFileId]);

  const linesCount = code.split('\n').length;

  return (
    <div className="w-full h-full flex flex-col bg-slate-900 border-r border-slate-800">
      {/* File Tabs Bar */}
      <div className="flex bg-slate-950 border-b border-slate-800 overflow-x-auto no-scrollbar scroll-smooth">
        {files.map(file => (
          <div
            key={file.id}
            onClick={() => onFileSelect(file.id)}
            className={`group relative flex items-center min-w-[120px] max-w-[200px] h-10 px-3 cursor-pointer transition-all border-r border-slate-800/50 ${
              activeFileId === file.id 
                ? 'bg-slate-900 text-indigo-400 border-b-2 border-b-indigo-500 shadow-[inset_0_-2px_10px_rgba(99,102,241,0.05)]' 
                : 'text-slate-500 hover:text-slate-300 hover:bg-slate-900/40'
            }`}
          >
            <FileCode className={`w-3.5 h-3.5 mr-2 shrink-0 ${activeFileId === file.id ? 'text-indigo-400' : 'text-slate-600'}`} />
            <span className="text-[11px] font-bold truncate flex-1 tracking-tight">
              {file.name}
            </span>
            
            <div className={`flex items-center space-x-1 transition-opacity ml-1 ${
              activeFileId === file.id ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            }`}>
              <button 
                onClick={(e) => { e.stopPropagation(); onFileRename(file.id); }}
                className="p-1.5 sm:p-1 hover:text-white rounded-md transition-colors cursor-pointer"
                title="Rename File"
              >
                <Edit3 className="w-3 h-3" />
              </button>
              {files.length > 1 && (
                <button 
                  onClick={(e) => { e.stopPropagation(); onFileDelete(file.id); }}
                  className="p-1.5 sm:p-1 hover:text-rose-400 rounded-md transition-colors cursor-pointer"
                  title="Delete File"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        ))}
        <button
          onClick={onFileAdd}
          className="flex items-center justify-center min-w-[40px] w-10 h-10 text-slate-500 hover:text-indigo-400 hover:bg-slate-900/60 transition-all border-r border-slate-800/50 shrink-0 cursor-pointer"
          title="Add New File"
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {/* Editor Controls & Layout Customization Bar */}
      <div className="bg-slate-900/70 px-2 sm:px-4 py-1.5 border-b border-slate-800 flex items-center justify-between gap-2 text-xs text-slate-400 overflow-x-auto no-scrollbar shrink-0">
        <div className="flex items-center space-x-1.5 sm:space-x-2.5 shrink-0">
          {currentExampleName && (
            <div 
              className="hidden md:flex items-center space-x-1.5 px-2.5 py-0.5 rounded-lg bg-indigo-500/10 border border-indigo-500/30 text-indigo-300 text-[11px] font-semibold shrink-0"
              title={`Active Loaded Example: ${currentExampleName}`}
            >
              <Sparkles className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span className="truncate max-w-[180px] lg:max-w-[240px] font-bold">{currentExampleName}</span>
            </div>
          )}

          <button
            onClick={() => setUseFallbackTextarea(!useFallbackTextarea)}
            className="text-[11px] px-2.5 min-h-[34px] sm:min-h-0 sm:py-0.5 rounded-lg sm:rounded bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold uppercase tracking-wider transition border border-slate-700 cursor-pointer whitespace-nowrap"
            title="Switch between Monaco and Lightweight Touch Editor"
          >
            {useFallbackTextarea ? 'Light' : 'Monaco'}
          </button>

          {/* Hover / Type Inspector Trigger Button */}
          <button
            onClick={handleTriggerHoverAtCursor}
            className="flex items-center space-x-1.5 px-2.5 min-h-[34px] sm:min-h-0 sm:py-1 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/35 text-indigo-300 border border-indigo-500/30 transition cursor-pointer text-[11px] font-semibold active:scale-95 shadow-sm whitespace-nowrap"
            title="Inspect Type at Cursor (Hover Trigger for Mobile & Desktop)"
          >
            <Crosshair className="w-3.5 h-3.5 text-indigo-400" />
            <span>Inspect</span>
          </button>

          <button
            onClick={() => setShowMobileKeys(prev => !prev)}
            className={`md:hidden flex items-center space-x-1 px-2.5 min-h-[34px] rounded-lg border text-[11px] font-semibold transition cursor-pointer whitespace-nowrap ${
              showMobileKeys
                ? 'bg-indigo-600/30 text-indigo-200 border-indigo-500/40'
                : 'bg-slate-800 text-slate-400 border-slate-700'
            }`}
            title="Toggle Quick Code Symbols Strip"
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>Keys</span>
          </button>

          {/* Large Screen / Laptop Width Split Presets */}
          {onSetSplitPct && (
            <div className="hidden md:flex items-center space-x-1 pl-1 border-l border-slate-800">
              <span className="text-[10px] uppercase font-bold text-slate-500 mr-0.5">Width:</span>
              {[
                { label: '50%', val: 50 },
                { label: '60%', val: 60 },
                { label: '75%', val: 75 },
                { label: '90%', val: 90 },
              ].map(preset => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    if (isMaximized && onToggleMaximize) {
                      onToggleMaximize();
                    }
                    onSetSplitPct(preset.val);
                  }}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-medium transition cursor-pointer active:scale-95 ${
                    Math.abs(splitPct - preset.val) < 3 && !isMaximized
                      ? 'bg-indigo-600 text-white font-bold shadow-sm'
                      : 'bg-slate-800/80 text-slate-400 hover:text-slate-200 hover:bg-slate-700'
                  }`}
                  title={`Set Editor split to ${preset.label}`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          )}

          {/* Font Size Adjusters */}
          <div className="hidden sm:flex items-center space-x-1 pl-1 border-l border-slate-800">
            <button
              onClick={() => handleFontSizeChange(-1)}
              className="px-1.5 py-0.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded text-[10px] font-bold transition border border-slate-700/60"
              title="Decrease Font Size"
            >
              A-
            </button>
            <span className="text-[10px] font-mono text-slate-400 min-w-[20px] text-center">{fontSize}px</span>
            <button
              onClick={() => handleFontSizeChange(1)}
              className="px-1.5 py-0.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded text-[10px] font-bold transition border border-slate-700/60"
              title="Increase Font Size"
            >
              A+
            </button>
          </div>

          {/* Word Wrap & Minimap Toggles */}
          <div className="hidden xl:flex items-center space-x-1 pl-1 border-l border-slate-800">
            <button
              onClick={handleToggleWordWrap}
              className={`p-1 rounded text-[10px] transition border cursor-pointer ${
                wordWrap === 'on'
                  ? 'bg-indigo-600/30 text-indigo-300 border-indigo-500/40'
                  : 'bg-slate-800/80 text-slate-500 border-slate-700/50 hover:text-slate-300'
              }`}
              title={`Word Wrap: ${wordWrap === 'on' ? 'ON' : 'OFF'}`}
            >
              <WrapText className="w-3 h-3" />
            </button>
            <button
              onClick={handleToggleMinimap}
              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold transition border cursor-pointer ${
                showMinimap
                  ? 'bg-indigo-600/30 text-indigo-300 border-indigo-500/40'
                  : 'bg-slate-800/80 text-slate-500 border-slate-700/50 hover:text-slate-300'
              }`}
              title={`Minimap: ${showMinimap ? 'ON' : 'OFF'}`}
            >
              Map
            </button>
          </div>
        </div>

        <div className="flex items-center space-x-1.5 sm:space-x-2.5 shrink-0">
          <button
            onClick={onRun}
            className="hidden sm:flex items-center space-x-1 px-2.5 py-1 bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-400 rounded-lg border border-emerald-500/20 transition-all text-[11px] font-bold uppercase tracking-wider cursor-pointer shadow-sm whitespace-nowrap"
            title="Run Active TypeLang Program (Ctrl+Enter)"
          >
            <Play className="w-3 h-3 fill-current" />
            <span>Run</span>
          </button>

          <button
            onClick={onStop}
            className={`hidden sm:flex items-center space-x-1 px-2.5 py-1 rounded-lg border transition-all text-[11px] font-bold uppercase tracking-wider cursor-pointer shadow-sm whitespace-nowrap ${
              isRunning
                ? 'bg-rose-600/30 hover:bg-rose-600/40 text-rose-300 border-rose-500/50'
                : 'bg-slate-800/80 hover:bg-rose-950/40 hover:text-rose-300 text-slate-400 border-slate-700/80'
            }`}
            title="Stop Running Code & Terminate All Loops/Audio (Escape)"
          >
            <Square className="w-3 h-3 fill-current text-rose-400" />
            <span>Stop</span>
          </button>

          {onFormat && (
            <button
              onClick={onFormat}
              className="flex items-center space-x-1 px-2.5 min-h-[34px] sm:min-h-0 sm:py-1 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-300 rounded-lg border border-indigo-500/20 transition-all text-[11px] font-bold uppercase tracking-wider cursor-pointer whitespace-nowrap"
              title="Auto-Format File"
            >
              <Sparkles className="w-3 h-3" />
              <span>Format</span>
            </button>
          )}

          {onOpenVSCodeModal && (
            <button
              onClick={onOpenVSCodeModal}
              className="hidden md:flex items-center space-x-1 px-2 py-1 bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 rounded-lg border border-sky-500/20 transition-all text-[11px] font-bold uppercase tracking-wider cursor-pointer whitespace-nowrap"
              title="Export VS Code Grammar (typelang.tmLanguage.json)"
            >
              <FileCode className="w-3 h-3 text-sky-400" />
              <span className="hidden lg:inline">VS Code</span>
            </button>
          )}

          {/* Maximize / Fullscreen Editor Mode Toggle */}
          {onToggleMaximize && (
            <button
              onClick={onToggleMaximize}
              className={`hidden md:flex items-center space-x-1 px-2 py-1 rounded-lg border transition-all text-[11px] font-bold uppercase tracking-wider cursor-pointer whitespace-nowrap ${
                isMaximized
                  ? 'bg-indigo-600 text-white border-indigo-500 shadow-md'
                  : 'bg-slate-800/80 text-slate-400 hover:text-white hover:bg-slate-700 border-slate-700/80'
              }`}
              title={isMaximized ? 'Restore Split View' : 'Maximize Editor (Focus Mode)'}
            >
              {isMaximized ? (
                <>
                  <Minimize2 className="w-3 h-3" />
                  <span className="hidden lg:inline">Split</span>
                </>
              ) : (
                <>
                  <Maximize2 className="w-3 h-3" />
                  <span className="hidden lg:inline">Max</span>
                </>
              )}
            </button>
          )}

          <span className="text-[11px] text-slate-500 hidden sm:inline font-mono whitespace-nowrap">⌘+Enter</span>
        </div>
      </div>

      {/* Mobile Quick-Symbol Accessory Strip */}
      {showMobileKeys && (
        <div className="md:hidden bg-slate-950 border-b border-slate-800 px-2 py-1 flex items-center space-x-1.5 overflow-x-auto no-scrollbar shrink-0">
          {['{', '}', '(', ')', '[', ']', '=>', '<-', ':', ';', '"', '  '].map((sym) => (
            <button
              key={sym}
              type="button"
              onClick={() => insertSnippetAtCursor(sym)}
              className="min-w-[36px] h-8 px-2 rounded-md bg-slate-900 active:bg-indigo-600 text-slate-200 border border-slate-800 font-mono text-xs font-bold shrink-0 cursor-pointer"
            >
              {sym === '  ' ? 'Tab' : sym}
            </button>
          ))}
        </div>
      )}

      {/* Editor Main Canvas */}
      <div className="flex-1 min-h-[200px] relative overflow-hidden flex">
        {useFallbackTextarea ? (
          <div className="flex-1 flex bg-slate-950 font-mono text-xs overflow-auto">
            <div className="py-3 px-2 bg-slate-950 border-r border-slate-800 text-slate-600 select-none text-right font-mono text-xs min-w-[36px]">
              {Array.from({ length: Math.max(1, linesCount) }, (_, i) => (
                <div key={i + 1} className="leading-5">{i + 1}</div>
              ))}
            </div>
            <textarea
              ref={textareaRef}
              value={code}
              onChange={e => onChange(e.target.value)}
              onSelect={e => {
                const target = e.target as HTMLTextAreaElement;
                const start = target.selectionStart || 0;
                const textUpToCursor = code.substring(0, start);
                const linesArray = textUpToCursor.split('\n');
                const line = linesArray.length;
                const col = linesArray[linesArray.length - 1].length + 1;
                handleCursorMoved(line, col);
              }}
              style={{ fontSize: `${fontSize}px` }}
              className="flex-1 p-3 bg-slate-900 text-slate-100 font-mono leading-5 focus:outline-none resize-none"
              spellCheck={false}
            />
          </div>
        ) : (
          <Editor
            height="100%"
            language="typelang"
            theme="typelang-dark"
            value={code}
            onChange={val => onChange(val || '')}
            onMount={handleEditorDidMount}
            options={{
              fontSize: fontSize,
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
              minimap: { enabled: showMinimap },
              wordWrap: wordWrap,
              scrollBeyondLastLine: false,
              padding: { top: 12, bottom: 12 },
              automaticLayout: true,
              tabSize: 2,
              lineNumbersMinChars: 3,
              quickSuggestions: {
                other: true,
                comments: false,
                strings: false
              },
              suggestOnTriggerCharacters: true,
              acceptSuggestionOnEnter: 'on',
              tabCompletion: 'on'
            }}
          />
        )}

        {/* Mobile Quick Type Hover Overlay Card */}
        {mobileHoverResult && (
          <div className="absolute bottom-4 left-4 right-4 z-40 bg-slate-950 p-3.5 rounded-xl border border-indigo-500/40 shadow-2xl space-y-2 text-xs">
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-2">
              <div className="flex items-center space-x-2">
                <span className="font-mono font-bold text-amber-300 text-sm">
                  {mobileHoverResult.symbol}
                </span>
                <span className="px-2 py-0.2 rounded-full text-[9px] font-bold uppercase tracking-wider bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                  {mobileHoverResult.category}
                </span>
              </div>
              <button
                onClick={() => setMobileHoverResult(null)}
                className="p-1 text-slate-400 hover:text-white rounded-md transition"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <pre className="bg-slate-900 p-2 rounded-md border border-slate-800 font-mono text-[11px] text-emerald-300 overflow-x-auto whitespace-pre">
              {!useFallbackTextarea && mobileHoverColorized?.snippet === mobileHoverSnippet
                ? <code dangerouslySetInnerHTML={{ __html: mobileHoverColorized.html }} />
                : mobileHoverSnippet}
            </pre>

            {onOpenTypeExplorer && (
              <div className="flex justify-end pt-1">
                <button
                  onClick={() => {
                    setMobileHoverResult(null);
                    onOpenTypeExplorer();
                  }}
                  className="flex items-center space-x-1 text-[11px] font-semibold text-indigo-400 hover:text-indigo-300 transition"
                >
                  <span>Open in Type Explorer</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};


