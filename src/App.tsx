import React, { useState, useEffect, Suspense, lazy } from 'react';
import { Header } from './components/Header';
import { CodeEditor } from './components/CodeEditor';
import { OutputPanel } from './components/OutputPanel';
import { ConfirmationDialog } from './components/ConfirmationDialog';
import { PromptDialog } from './components/PromptDialog';
import { LiveAppPreview } from './components/LiveAppPreview';
import { LandingPage } from './components/LandingPage';
import { EXAMPLES, ExampleProgram } from './lang/examples';

const SpecDoc = lazy(() => import('./components/SpecDoc').then(m => ({ default: m.SpecDoc })));
const IdeWorkspace = lazy(() => import('./components/ide/IdeWorkspace').then(m => ({ default: m.IdeWorkspace })));
const ExtensionPage = lazy(() => import('./components/ExtensionPage').then(m => ({ default: m.ExtensionPage })));
const DownloadsPage = lazy(() => import('./components/DownloadsPage').then(m => ({ default: m.DownloadsPage })));
const StdLibReferencePage = lazy(() => import('./components/StdLibReferencePage').then(m => ({ default: m.StdLibReferencePage })));
const LLVMStudioModal = lazy(() => import('./components/LLVMStudioModal').then(m => ({ default: m.LLVMStudioModal })));
const VSCodeExportModal = lazy(() => import('./components/VSCodeExportModal').then(m => ({ default: m.VSCodeExportModal })));
const TaskManagerModal = lazy(() => import('./components/TaskManagerModal').then(m => ({ default: m.TaskManagerModal })));
import { Lexer } from './lang/lexer';
import { Parser } from './lang/parser';
import { TypeChecker, TypeEnv } from './lang/checker';
import { Evaluator } from './lang/evaluator';
import { LLVMGenerator } from './lang/codegen';
import { VirtualSystemHost } from './lang/vfs';
import { compileVirtualProject } from './lang/browser_cli';
import { CoreLowerer } from './lang/core_lower';
import { CoreLLVMCodeGen } from './lang/core_codegen_llvm';
import { JSCodeGenerator } from './lang/codegen_js';
import { Diagnostic, QuickFix } from './lang/types';
import { Program } from './lang/ast';
import { ProjectFile } from './types/project';
import { enrichDiagnostics, createDiagnosticFromError } from './lang/diagnostics';
import { MiniConsole } from './components/MiniConsole';
import { formatTypeLangCode } from './lang/formatter';
import { taskManager } from './lang/taskManager';
import { Code2, Terminal as TerminalIcon, Eye, Sparkles, Download, Play, Square, X, ChevronDown, Wand2, Crosshair, GripVertical, ChevronsLeft, ChevronsRight, Maximize2, Minimize2, RotateCcw } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { JSSandbox } from './lang/js_runtime';

const STORAGE_KEY = 'typelang_project_v1';

export default function App() {
  const [currentView, setCurrentView] = useState<'landing' | 'playground' | 'ide' | 'extension' | 'downloads' | 'stdlib'>(() => {
    if (typeof window !== 'undefined') {
      const path = window.location.pathname;
      const hash = window.location.hash;
      const viewParam = new URLSearchParams(window.location.search).get('view');
      if (viewParam === 'stdlib' || path === '/stdlib' || path === '/stdlib/' || hash.startsWith('#stdlib')) {
        return 'stdlib';
      }
      if (viewParam === 'downloads' || path === '/downloads' || path === '/downloads/' || hash.includes('downloads')) {
        return 'downloads';
      }
      if (viewParam === 'extension' || path.includes('/extension') || hash.includes('extension')) {
        return 'extension';
      }
      if (viewParam === 'ide' || path.includes('/ide') || hash.includes('ide')) {
        return 'ide';
      }
      if (viewParam === 'playground' || path.includes('playground') || hash.includes('playground')) {
        return 'playground';
      }
    }
    return 'landing';
  });

  const navigateToView = (view: 'landing' | 'playground' | 'ide' | 'extension' | 'downloads' | 'stdlib') => {
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (view === 'extension' || view === 'downloads' || view === 'stdlib') {
        url.searchParams.set('view', view);
        url.hash = `#${view}`;
      } else {
        url.searchParams.delete('view');
        url.hash = `#${view}`;
      }
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
    setCurrentView(view);
  };

  useEffect(() => {
    const handleRouteChange = () => {
      const hash = window.location.hash;
      const viewParam = new URLSearchParams(window.location.search).get('view');
      if (viewParam === 'stdlib' || hash.startsWith('#stdlib')) {
        setCurrentView('stdlib');
      } else if (viewParam === 'downloads' || hash.includes('downloads')) {
        setCurrentView('downloads');
      } else if (viewParam === 'extension' || hash.includes('extension')) {
        setCurrentView('extension');
      } else if (viewParam === 'ide' || hash.includes('ide')) {
        setCurrentView('ide');
      } else if (viewParam === 'playground' || hash.includes('playground')) {
        setCurrentView('playground');
      } else if (hash === '#landing' || hash === '#/' || hash === '') {
        setCurrentView('landing');
      }
    };
    window.addEventListener('hashchange', handleRouteChange);
    window.addEventListener('popstate', handleRouteChange);
    return () => {
      window.removeEventListener('hashchange', handleRouteChange);
      window.removeEventListener('popstate', handleRouteChange);
    };
  }, []);

  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [activeFileId, setActiveFileId] = useState<string>('');
  const [currentExampleId, setCurrentExampleId] = useState<string>('');

  const [stdout, setStdout] = useState<string[]>([]);
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [programAST, setProgramAST] = useState<Program | null>(null);
  const [typeEnv, setTypeEnv] = useState<TypeEnv | null>(null);
  const [llvmCode, setLlvmCode] = useState<string>('');
  const [jsCode, setJsCode] = useState<string>('');
  const [nodeCode, setNodeCode] = useState<string>('');
  const [executionTimeMs, setExecutionTimeMs] = useState<number | null>(null);
  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [hasError, setHasError] = useState<boolean>(false);
  const [lastError, setLastError] = useState<string | null>(null);

  const [isSpecOpen, setIsSpecOpen] = useState<boolean>(false);
  const [isLLVMStudioOpen, setIsLLVMStudioOpen] = useState<boolean>(false);
  const [isVSCodeModalOpen, setIsVSCodeModalOpen] = useState<boolean>(false);
  const [isTaskManagerOpen, setIsTaskManagerOpen] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  // Split pane sizing & resizability for laptop / desktop screens
  const splitAreaRef = React.useRef<HTMLDivElement>(null);
  const [splitPct, setSplitPct] = useState<number>(() => {
    const saved = localStorage.getItem('typelang_editor_split_pct');
    if (saved) {
      const parsed = parseFloat(saved);
      if (!isNaN(parsed) && parsed >= 15 && parsed <= 88) return parsed;
    }
    return 60; // 60% default is spacious and comfortable on laptops & large screens
  });
  const [isMaximized, setIsMaximized] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const updateSplitPct = (pct: number) => {
    const clamped = Math.min(88, Math.max(15, Math.round(pct * 10) / 10));
    setSplitPct(clamped);
    setIsMaximized(false);
    localStorage.setItem('typelang_editor_split_pct', clamped.toString());
  };

  const handleStartDrag = (e: React.MouseEvent | React.TouchEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  useEffect(() => {
    if (!isDragging) return;

    const handleMove = (clientX: number) => {
      if (!splitAreaRef.current) return;
      const rect = splitAreaRef.current.getBoundingClientRect();
      const newPct = ((clientX - rect.left) / rect.width) * 100;
      updateSplitPct(newPct);
    };

    const onMouseMove = (e: MouseEvent) => {
      handleMove(e.clientX);
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length > 0) {
        handleMove(e.touches[0].clientX);
      }
    };

    const onEnd = () => {
      setIsDragging(false);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onEnd);
    window.addEventListener('touchmove', onTouchMove);
    window.addEventListener('touchend', onEnd);

    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onEnd);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onEnd);
    };
  }, [isDragging]);

  // Responsive breakpoint & Mobile layout active tab
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const [mobileTab, setMobileTab] = useState<'editor' | 'output' | 'preview'>('editor');
  const [isLivePreviewOpen, setIsLivePreviewOpen] = useState<boolean>(false);
  const [outputPanelTab, setOutputPanelTab] = useState<'console' | 'explorer' | 'stdlib' | 'types' | 'hierarchy' | 'preview' | 'ffi' | 'ast' | 'env' | 'codegen' | 'tests' | 'parity'>('console');
  const [cursorPos, setCursorPos] = useState<{ line: number; col: number; word?: string } | null>(null);

  // Confirmation Dialog State
  const [confirmState, setConfirmState] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
    variant: 'danger' | 'warning' | 'info';
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {},
    variant: 'warning'
  });

  // Prompt Dialog State
  const [promptState, setPromptState] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    initialValue: string;
    placeholder: string;
    onConfirm: (value: string) => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    initialValue: '',
    placeholder: '',
    onConfirm: () => {},
  });

  const activeFile = files.find(f => f.id === activeFileId) || files[0];
  const activeCode = activeFile?.content || '';

  // Load from localStorage on mount
  useEffect(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed.files && parsed.files.length > 0) {
          setFiles(parsed.files);
          setActiveFileId(parsed.activeFileId || parsed.files[0].id);
          setCurrentExampleId(parsed.currentExampleId || '');
          return;
        }
      } catch (e) {
        console.error('Failed to load project from localStorage', e);
      }
    }
    // Default to first example if nothing saved
    const initialFiles = [{ id: 'main', name: 'main.tl', content: EXAMPLES[0].code }];
    setFiles(initialFiles);
    setActiveFileId('main');
    setCurrentExampleId(EXAMPLES[0].id);
  }, []);

  // Auto-save to localStorage
  useEffect(() => {
    if (files.length > 0) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        files,
        activeFileId,
        currentExampleId,
        timestamp: new Date().toISOString()
      }));
    }
  }, [files, activeFileId, currentExampleId]);

  const confirm = (title: string, message: string, onConfirm: () => void, variant: 'danger' | 'warning' | 'info' = 'warning') => {
    setConfirmState({ isOpen: true, title, message, onConfirm, variant });
  };

  const sortFilesByDependencies = (fileList: ProjectFile[]) => {
    const graph = new Map<string, string[]>();
    const moduleToFile = new Map<string, string>();
    
    // Pass 1: map modules to the files that define them
    for (const f of fileList) {
      const modMatch = f.content.match(/module\s+([A-Za-z_][A-Za-z0-9_]*)/g);
      if (modMatch) {
        for (const m of modMatch) {
          const modName = m.replace('module', '').trim();
          moduleToFile.set(modName, f.id);
        }
      }
    }
    
    // Pass 2: map files to their dependencies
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
    
    // Topological sort
    const result: ProjectFile[] = [];
    const visited = new Set<string>();
    const visiting = new Set<string>();
    
    const visit = (f: ProjectFile) => {
      if (visited.has(f.id)) return;
      if (visiting.has(f.id)) return; // Circular dependency, just ignore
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

  // Concatenate all files into a single virtual source for the compiler and track line mapping
  const getCombinedSourceWithMap = (fileList: ProjectFile[]) => {
    fileList = sortFilesByDependencies(fileList);
    
    if (fileList.length === 0) {
      return { combinedSource: '', map: [] };
    }

    if (fileList.length === 1) {
      return {
        combinedSource: fileList[0].content,
        map: [{
          fileId: fileList[0].id,
          filename: fileList[0].name,
          startLine: 1,
          endLine: fileList[0].content.split('\n').length,
          content: fileList[0].content
        }]
      };
    }

    let combinedSource = '';
    let currentLine = 1;
    const map: { fileId: string; filename: string; startLine: number; endLine: number; content: string }[] = [];

    fileList.forEach((f, index) => {
      const header = `// File: ${f.name}\n`;
      const fileLines = f.content.split('\n').length;
      const startLine = currentLine + 1; // Code starts after header line
      const endLine = startLine + fileLines - 1;

      combinedSource += header + f.content;
      if (index < fileList.length - 1) {
        combinedSource += '\n\n';
        currentLine = endLine + 2;
      } else {
        currentLine = endLine;
      }

      map.push({
        fileId: f.id,
        filename: f.name,
        startLine,
        endLine,
        content: f.content
      });
    });

    return { combinedSource, map };
  };

  const processDiagnostics = (rawDiagnostics: Diagnostic[], combinedSource: string, mapEntries: { fileId: string; filename: string; startLine: number; endLine: number; content: string }[]) => {
    return rawDiagnostics.map(diag => {
      const entry = mapEntries.find(e => diag.line >= e.startLine && diag.line <= e.endLine) || mapEntries[0];
      const lineOffset = entry ? entry.startLine - 1 : 0;
      const mappedLine = Math.max(1, diag.line - lineOffset);
      const mappedEndLine = diag.endLine ? Math.max(mappedLine, diag.endLine - lineOffset) : mappedLine;

      const fileDiag: Diagnostic = {
        ...diag,
        line: mappedLine,
        endLine: mappedEndLine,
        fileId: entry?.fileId,
        filename: entry?.filename
      };

      const fileContent = entry?.content || combinedSource;
      const filename = entry?.filename || 'main.tl';

      const enrichedList = enrichDiagnostics([fileDiag], fileContent, filename);
      return enrichedList[0] || fileDiag;
    });
  };

  const stopAllExecution = () => {
    JSSandbox.cleanup();
    taskManager.killAllTasks();
    setIsExecuting(false);
    setStdout(prev => (prev.length > 0 && prev[prev.length - 1].includes('Program execution stopped') ? prev : [...prev, '⏹ [Program execution stopped by user]']));
  };

  // Global Escape key shortcut to stop running code
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSpecOpen && !isLLVMStudioOpen && !isVSCodeModalOpen && !isTaskManagerOpen && !confirmState.isOpen && !promptState.isOpen) {
        stopAllExecution();
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [isSpecOpen, isLLVMStudioOpen, isVSCodeModalOpen, isTaskManagerOpen, confirmState.isOpen, promptState.isOpen]);

  const clearPreviewAndStatus = () => {
    JSSandbox.cleanup();
    taskManager.killAllTasks();
    setStdout([]);
    setDiagnostics([]);
    setProgramAST(null);
    setExecutionTimeMs(null);
    setHasError(false);
    setLastError(null);
    setJsCode('');
    setLlvmCode('');
    setNodeCode('');
    setIsLivePreviewOpen(false);
    setMobileTab('editor');
  };

  const isManifestWorkspaceProject = (fileList: ProjectFile[]) =>
    fileList.some(
      f =>
        f.name === 'typelang.toml' ||
        f.name === 'typelang.jsonc' ||
        f.name === 'typelang.json' ||
        f.name === 'typelang.lock' ||
        f.name.includes('/')
    );

  const runVirtualManifestProject = (fileList: ProjectFile[], execute: boolean) => {
    const start = performance.now();
    const vfsFiles: Record<string, string> = {};
    const idByPath = new Map<string, string>();
    for (const f of fileList) {
      const abs = `/project/${f.name.replace(/^\/+/, '')}`;
      vfsFiles[abs] = f.content;
      idByPath.set(abs, f.id);
    }
    const host = new VirtualSystemHost(vfsFiles, null);
    const compiled = compileVirtualProject(host, '/project', '/project');
    const mappedDiags: Diagnostic[] = compiled.diagnostics.map(item => ({
      ...item.diagnostic,
      fileId: idByPath.get(item.filePath),
      filename: item.filePath.replace(/^\/project\//, ''),
    }));

    setDiagnostics(mappedDiags);
    if (compiled.linkedProgram) {
      setProgramAST(compiled.linkedProgram);
    }

    const errors = mappedDiags.filter(d => d.severity === 'error');
    if (errors.length > 0 || !compiled.linkedProgram) {
      setHasError(true);
      if (execute) {
        setStdout([]);
        setIsExecuting(false);
      }
      return;
    }

    setHasError(false);
    const needsCodegen =
      execute ||
      outputPanelTab === 'codegen' ||
      outputPanelTab === 'preview' ||
      isLivePreviewOpen ||
      mobileTab === 'preview' ||
      isLLVMStudioOpen;
    if (needsCodegen) {
      const coreProg = new CoreLowerer().lower(compiled.linkedProgram);
      setLlvmCode(new CoreLLVMCodeGen().generate(coreProg));
      setJsCode(new JSCodeGenerator().generate(compiled.linkedProgram));
      setNodeCode(new JSCodeGenerator().generate(compiled.linkedProgram, { target: 'node', includePrelude: true }));
    }

    if (execute) {
      try {
        const ev = new Evaluator();
        const evRes = ev.evalProgram(compiled.linkedProgram);
        setStdout((evRes.stdout || []).map(s => s.replace(/\r?\n$/, '')));
        setExecutionTimeMs(Math.round(performance.now() - start));
      } catch (evErr: any) {
        setHasError(true);
        setLastError(evErr?.message || String(evErr));
      } finally {
        setIsExecuting(false);
      }
    }
  };

  const runCode = () => {
    if (isManifestWorkspaceProject(files)) {
      setIsExecuting(true);
      setHasError(false);
      setLastError(null);
      try {
        runVirtualManifestProject(files, true);
      } catch (err: any) {
        setIsExecuting(false);
        setHasError(true);
        setLastError(err?.message || String(err));
      }
      return;
    }

    const { combinedSource, map } = getCombinedSourceWithMap(files);
    setIsExecuting(true);
    setHasError(false);
    setLastError(null);
    setStdout([]);

    taskManager.runWorkerTask(
      `Eval: ${activeFile?.name || 'main.tl'}`,
      'eval',
      {
        action: 'eval',
        combinedSource,
        mapEntries: map
      },
      (res) => {
        setIsExecuting(false);
        if (res.ast) setProgramAST(res.ast);
        if (res.diagnostics) setDiagnostics(res.diagnostics);
        if (res.stdout) setStdout(res.stdout);
        if (res.executionTimeMs !== undefined) setExecutionTimeMs(res.executionTimeMs);
        if (res.llvmCode) setLlvmCode(res.llvmCode);
        if (res.jsCode) setJsCode(res.jsCode);
        if (res.nodeCode) setNodeCode(res.nodeCode);
        setHasError(!res.success);
      },
      (err) => {
        setIsExecuting(false);
        setHasError(true);
      },
      (chunk) => {
        setStdout(prev => [...prev, chunk]);
      }
    );
  };

  const needsCodegen =
    outputPanelTab === 'codegen' ||
    outputPanelTab === 'preview' ||
    isLivePreviewOpen ||
    mobileTab === 'preview' ||
    isLLVMStudioOpen;

  // Debounced live type-checking offloaded to worker thread (or VirtualSystemHost for manifest projects)
  useEffect(() => {
    if (currentView !== 'playground') return;
    const timer = setTimeout(() => {
      if (files.length === 0) return;

      if (isManifestWorkspaceProject(files)) {
        try {
          runVirtualManifestProject(files, false);
        } catch (err: any) {
          setHasError(true);
          setDiagnostics([createDiagnosticFromError(err, activeCode)]);
        }
        return;
      }

      const { combinedSource, map } = getCombinedSourceWithMap(files);

      taskManager.runWorkerTask(
        `Typecheck: ${activeFile?.name || 'main.tl'}`,
        'typecheck',
        {
          action: 'typecheck',
          combinedSource,
          mapEntries: map,
          emitCodegen: needsCodegen
        },
        (res) => {
          if (res.ast) setProgramAST(res.ast);
          if (res.diagnostics) {
            setDiagnostics(res.diagnostics);
            setHasError(res.diagnostics.some(d => d.severity === 'error'));
          }
          if (res.llvmCode !== undefined) setLlvmCode(res.llvmCode);
          if (res.jsCode !== undefined) setJsCode(res.jsCode);
          if (res.nodeCode !== undefined) setNodeCode(res.nodeCode);
        }
      );
    }, 400);

    return () => clearTimeout(timer);
  }, [files, activeFile?.name, currentView, needsCodegen]);

  const handleSelectExample = (ex: ExampleProgram) => {
    confirm(
      "Load Example?",
      "This will replace your current files. Make sure you have saved your work.",
      () => {
        clearPreviewAndStatus();
        setCurrentExampleId(ex.id);
        
        if (ex.files && ex.files.length > 0) {
          const newFiles = ex.files.map(f => ({
            id: Math.random().toString(36).substring(7),
            name: f.name,
            content: f.content
          }));
          setFiles(newFiles);
          // Set src/main.tl or main.tl as active if it exists, otherwise the first one
          const mainFile = newFiles.find(f => f.name === 'main.tl' || f.name === 'src/main.tl');
          setActiveFileId(mainFile ? mainFile.id : newFiles[0].id);
        } else {
          const newFiles = [{ id: 'main', name: 'main.tl', content: ex.code || '' }];
          setFiles(newFiles);
          setActiveFileId('main');
        }
      },
      'warning'
    );
  };

  const handleFormatCode = () => {
    taskManager.runWorkerTask(
      `Format: ${activeFile?.name || 'main.tl'}`,
      'format',
      {
        action: 'format',
        code: activeCode
      },
      (res) => {
        if (res.formattedCode) {
          updateFileContent(activeFileId, res.formattedCode);
        }
      }
    );
  };

  const updateFileContent = (id: string, content: string) => {
    setFiles(prev => prev.map(f => f.id === id ? { ...f, content } : f));
  };

  const handleAddFile = () => {
    setPromptState({
      isOpen: true,
      title: 'New File',
      message: 'Enter a name for your new TypeLang module:',
      initialValue: '',
      placeholder: 'utils.tl',
      onConfirm: (name) => {
        const id = Math.random().toString(36).substring(7);
        const newFile = { id, name: name.endsWith('.tl') ? name : `${name}.tl`, content: '' };
        setFiles(prev => [...prev, newFile]);
        setActiveFileId(id);
      }
    });
  };

  const handleDeleteFile = (id: string) => {
    if (files.length <= 1) {
      setLastError('Cannot delete the last file in the project.');
      return;
    }
    confirm(
      "Delete File?",
      "Are you sure you want to delete this file? This action cannot be undone.",
      () => {
        const newFiles = files.filter(f => f.id !== id);
        setFiles(newFiles);
        if (activeFileId === id) {
          setActiveFileId(newFiles[0].id);
        }
      },
      'danger'
    );
  };

  const handleRenameFile = (id: string) => {
    const file = files.find(f => f.id === id);
    if (!file) return;
    
    setPromptState({
      isOpen: true,
      title: 'Rename File',
      message: `Enter a new name for "${file.name}":`,
      initialValue: file.name,
      placeholder: 'new_name.tl',
      onConfirm: (newName) => {
        setFiles(prev => prev.map(f => f.id === id ? { ...f, name: newName.endsWith('.tl') ? newName : `${newName}.tl` } : f));
      }
    });
  };

  const handleApplyQuickFix = (fix: QuickFix) => {
    if (!fix.replacementText && !fix.title) return;
    const lines = activeCode.split('\n');
    const targetLineNum = fix.targetLine || 1;
    const targetIndex = Math.max(0, Math.min(lines.length - 1, targetLineNum - 1));

    if (fix.replacementText !== undefined) {
      const newLines = fix.replacementText.split('\n');
      lines.splice(targetIndex, 1, ...newLines);
      updateFileContent(activeFileId, lines.join('\n'));
    }
  };

  const handleShare = () => {
    navigator.clipboard.writeText(activeCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleNewProject = () => {
    confirm(
      "Create New Project?",
      "This will clear all your files. Make sure you have saved your work if needed.",
      () => {
        const newFiles = [{ id: 'main', name: 'main.tl', content: '' }];
        setFiles(newFiles);
        setActiveFileId('main');
        setCurrentExampleId('');
        clearPreviewAndStatus();
      },
      'danger'
    );
  };

  const handleSaveProject = () => {
    const project = {
      name: 'TypeLang Project',
      files,
      activeFileId,
      timestamp: new Date().toISOString(),
      version: '0.2'
    };
    const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `project_${new Date().getTime()}.tl.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleLoadProject = (file: File) => {
    confirm(
      "Load Project File?",
      "This will replace your current files with the contents of the project file.",
      () => {
        const reader = new FileReader();
        reader.onload = (e) => {
          try {
            const project = JSON.parse(e.target?.result as string);
            if (project && project.files) {
              setFiles(project.files);
              setActiveFileId(project.activeFileId || project.files[0].id);
              clearPreviewAndStatus();
            } else if (project && typeof project.code === 'string') {
              // Backward compatibility
              setFiles([{ id: 'main', name: 'main.tl', content: project.code }]);
              setActiveFileId('main');
              clearPreviewAndStatus();
            }
          } catch (err) {
            setLastError('Failed to load project file: Invalid JSON format.');
          }
        };
        reader.readAsText(file);
      },
      'warning'
    );
  };

  if (currentView === 'stdlib') {
    return (
      <>
        <Suspense
          fallback={
            <div className="flex items-center justify-center h-[100dvh] w-screen bg-slate-950 text-slate-400 text-xs font-mono">
              Loading Standard Library Reference…
            </div>
          }
        >
          <StdLibReferencePage
            onNavigateHome={() => navigateToView('landing')}
            onNavigatePlayground={() => navigateToView('playground')}
            onNavigateIde={() => navigateToView('ide')}
            onNavigateDownloads={() => navigateToView('downloads')}
            onNavigateExtension={() => navigateToView('extension')}
            onOpenSpec={() => setIsSpecOpen(true)}
            onLoadCodeInPlayground={(code, filename) => {
              const id = Math.random().toString(36).substring(7);
              setFiles([{ id, name: filename || 'main.tl', content: code }]);
              setActiveFileId(id);
              navigateToView('playground');
            }}
          />
        </Suspense>
        {isSpecOpen && (
          <Suspense fallback={null}>
            <SpecDoc isOpen={isSpecOpen} onClose={() => setIsSpecOpen(false)} />
          </Suspense>
        )}
      </>
    );
  }

  if (currentView === 'downloads') {
    return (
      <>
        <Suspense
          fallback={
            <div className="flex items-center justify-center h-[100dvh] w-screen bg-slate-950 text-slate-400 text-xs font-mono">
              Loading Downloads…
            </div>
          }
        >
          <DownloadsPage
            onNavigateHome={() => navigateToView('landing')}
            onNavigatePlayground={() => navigateToView('playground')}
            onNavigateIde={() => navigateToView('ide')}
            onNavigateExtension={() => navigateToView('extension')}
            onNavigateStdLib={() => navigateToView('stdlib')}
            onOpenSpec={() => setIsSpecOpen(true)}
          />
        </Suspense>
        {isSpecOpen && (
          <Suspense fallback={null}>
            <SpecDoc isOpen={isSpecOpen} onClose={() => setIsSpecOpen(false)} />
          </Suspense>
        )}
      </>
    );
  }

  if (currentView === 'extension') {
    return (
      <>
        <Suspense
          fallback={
            <div className="flex items-center justify-center h-[100dvh] w-screen bg-slate-950 text-slate-400 text-xs font-mono">
              Loading VS Code Extension…
            </div>
          }
        >
          <ExtensionPage
            onNavigateHome={() => navigateToView('landing')}
            onNavigatePlayground={() => navigateToView('playground')}
            onNavigateIde={() => navigateToView('ide')}
            onNavigateDownloads={() => navigateToView('downloads')}
            onNavigateStdLib={() => navigateToView('stdlib')}
            onOpenSpec={() => setIsSpecOpen(true)}
          />
        </Suspense>
        {isSpecOpen && (
          <Suspense fallback={null}>
            <SpecDoc isOpen={isSpecOpen} onClose={() => setIsSpecOpen(false)} />
          </Suspense>
        )}
      </>
    );
  }

  if (currentView === 'landing') {
    return (
      <>
        <LandingPage
          onOpenPlayground={() => navigateToView('playground')}
          onOpenIde={() => navigateToView('ide')}
          onOpenDownloads={() => navigateToView('downloads')}
          onOpenExtension={() => navigateToView('extension')}
          onOpenStdLib={() => navigateToView('stdlib')}
          onOpenSpec={() => setIsSpecOpen(true)}
          onLoadExampleInPlayground={(code) => {
            const id = Math.random().toString(36).substring(7);
            setFiles([{ id, name: 'main.tl', content: code }]);
            setActiveFileId(id);
            navigateToView('playground');
          }}
        />
        {isSpecOpen && (
          <Suspense fallback={null}>
            <SpecDoc isOpen={isSpecOpen} onClose={() => setIsSpecOpen(false)} />
          </Suspense>
        )}
      </>
    );
  }

  if (currentView === 'ide') {
    return (
      <>
        <Suspense
          fallback={
            <div className="flex items-center justify-center h-[100dvh] w-screen bg-slate-950 text-slate-400 text-xs font-mono">
              Loading TypeLang IDE...
            </div>
          }
        >
          <IdeWorkspace
            onNavigateHome={() => navigateToView('landing')}
            onNavigatePlayground={() => navigateToView('playground')}
            onNavigateExtension={() => navigateToView('extension')}
            onOpenSpec={() => setIsSpecOpen(true)}
          />
        </Suspense>
        {isSpecOpen && (
          <Suspense fallback={null}>
            <SpecDoc isOpen={isSpecOpen} onClose={() => setIsSpecOpen(false)} />
          </Suspense>
        )}
      </>
    );
  }

  return (
    <div className="flex flex-col h-[100dvh] w-screen bg-slate-950 font-sans text-slate-100 overflow-hidden">
      <Header
        currentExampleId={currentExampleId}
        onSelectExample={handleSelectExample}
        onRun={runCode}
        onStop={stopAllExecution}
        isRunning={isExecuting}
        isExecuting={isExecuting}
        onOpenSpec={() => setIsSpecOpen(true)}
        onOpenStdLib={() => {
          setOutputPanelTab('stdlib');
          setMobileTab('output');
        }}
        onOpenLLVMStudio={() => setIsLLVMStudioOpen(true)}
        onOpenVSCodeModal={() => setIsVSCodeModalOpen(true)}
        onOpenExtension={() => navigateToView('extension')}
        onOpenTaskManager={() => setIsTaskManagerOpen(true)}
        onOpenIde={() => navigateToView('ide')}
        onFormat={handleFormatCode}
        onShare={handleShare}
        onNew={handleNewProject}
        onSave={handleSaveProject}
        onLoad={handleLoadProject}
        onTogglePreview={() => {
          if (!isDesktop) {
            setMobileTab(prev => (prev === 'preview' ? 'editor' : 'preview'));
          } else {
            setIsLivePreviewOpen(prev => !prev);
          }
        }}
        isPreviewOpen={isDesktop ? isLivePreviewOpen : mobileTab === 'preview'}
        copied={copied}
        onBackToLanding={() => navigateToView('landing')}
      />

      <div ref={splitAreaRef} className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden relative">
        {/* Left Panel: Code Editor */}
        <div
          style={{
            flex: isDesktop ? (isMaximized ? '1 1 100%' : `0 0 ${splitPct}%`) : undefined,
            width: isDesktop ? (isMaximized ? '100%' : `${splitPct}%`) : undefined,
            maxWidth: isDesktop ? (isMaximized ? '100%' : `${splitPct}%`) : undefined
          }}
          className={`h-full min-h-0 relative ${
            mobileTab === 'editor' ? 'flex-1 md:flex-none block' : 'hidden md:block'
          } ${isMaximized ? 'w-full' : ''}`}
        >
          <CodeEditor
            files={files}
            activeFileId={activeFileId}
            onFileSelect={setActiveFileId}
            onFileAdd={handleAddFile}
            onFileDelete={handleDeleteFile}
            onFileRename={handleRenameFile}
            code={activeCode}
            onChange={val => updateFileContent(activeFileId, val)}
            onRun={runCode}
            onStop={stopAllExecution}
            isRunning={isExecuting}
            onFormat={handleFormatCode}
            onApplyQuickFix={handleApplyQuickFix}
            diagnostics={diagnostics}
            onCursorChange={setCursorPos}
            onOpenTypeExplorer={() => {
              setMobileTab('output');
              setOutputPanelTab('explorer');
            }}
            splitPct={splitPct}
            onSetSplitPct={updateSplitPct}
            isMaximized={isMaximized}
            onToggleMaximize={() => setIsMaximized(!isMaximized)}
            onOpenVSCodeModal={() => setIsVSCodeModalOpen(true)}
            currentExampleName={EXAMPLES.find(ex => ex.id === currentExampleId)?.name}
          />

          <MiniConsole 
            stdout={stdout}
            executionTimeMs={executionTimeMs || undefined}
            error={lastError}
            onStop={stopAllExecution}
            isRunning={isExecuting}
            onClear={() => {
              setStdout([]);
              setLastError(null);
            }}
          />
        </div>

        {/* Desktop Splitter Bar (Draggable Resize Divider) */}
        {!isMaximized && (
          <div
            onMouseDown={handleStartDrag}
            onTouchStart={handleStartDrag}
            onDoubleClick={() => updateSplitPct(60)}
            className={`hidden md:flex relative group cursor-col-resize select-none shrink-0 w-2.5 hover:w-3.5 bg-slate-950 border-x border-slate-800 hover:bg-indigo-600/40 active:bg-indigo-600 transition-all z-30 flex-col items-center justify-center ${
              isDragging ? 'bg-indigo-600 w-3.5 shadow-[0_0_15px_rgba(99,102,241,0.5)]' : ''
            }`}
            title="Drag to resize panels. Double-click to reset to 60%."
          >
            {/* Grip handle indicator */}
            <div className="flex flex-col items-center space-y-1 py-4 px-0.5 rounded-full bg-slate-800/90 group-hover:bg-indigo-500 transition-colors pointer-events-none shadow-sm">
              <div className="w-1 h-1 rounded-full bg-slate-400 group-hover:bg-white transition-colors" />
              <div className="w-1 h-1 rounded-full bg-slate-400 group-hover:bg-white transition-colors" />
              <div className="w-1 h-1 rounded-full bg-slate-400 group-hover:bg-white transition-colors" />
              <div className="w-1 h-1 rounded-full bg-slate-400 group-hover:bg-white transition-colors" />
            </div>

            {/* Quick mini collapse / snap buttons on hover */}
            <div 
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              className="absolute top-1/2 -translate-y-1/2 left-1/2 -translate-x-1/2 flex flex-col space-y-1.5 opacity-0 group-hover:opacity-100 transition-opacity z-50 bg-slate-900 p-1 rounded-2xl border border-slate-700 shadow-2xl pointer-events-auto"
            >
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  updateSplitPct(Math.max(20, splitPct - 10));
                }}
                className="w-6 h-6 bg-slate-800 hover:bg-indigo-600 text-slate-300 hover:text-white rounded-full flex items-center justify-center shadow transition active:scale-90 cursor-pointer"
                title="Shrink Editor (-10%)"
              >
                <ChevronsLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  updateSplitPct(60);
                }}
                className="w-6 h-6 bg-slate-800 hover:bg-indigo-600 text-slate-300 hover:text-white rounded-full flex items-center justify-center shadow transition active:scale-90 cursor-pointer text-[10px] font-bold"
                title="Reset to Default (60%)"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  updateSplitPct(Math.min(85, splitPct + 10));
                }}
                className="w-6 h-6 bg-slate-800 hover:bg-indigo-600 text-slate-300 hover:text-white rounded-full flex items-center justify-center shadow transition active:scale-90 cursor-pointer"
                title="Expand Editor (+10%)"
              >
                <ChevronsRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Hover Tooltip showing width ratio & click-to-cycle */}
            <div 
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                e.preventDefault();
                const presets = [50, 60, 75, 90];
                const current = Math.round(splitPct);
                const next = presets.find(p => p > current + 2) || presets[0];
                updateSplitPct(next);
              }}
              className="absolute top-3 left-1/2 -translate-x-1/2 opacity-0 group-hover:opacity-100 transition-opacity bg-slate-950/95 text-indigo-300 text-[10px] font-mono font-bold px-2 py-0.5 rounded border border-slate-700 shadow-xl whitespace-nowrap z-50 cursor-pointer hover:bg-indigo-950/80 hover:text-white pointer-events-auto active:scale-95"
              title="Click to cycle preset splits (50% -> 60% -> 75% -> 90%)"
            >
              {Math.round(splitPct)}% : {Math.round(100 - splitPct)}%
            </div>
          </div>
        )}

        {/* Right Panel: Output / Diagnostics / Preview */}
        <div
          style={{
            flex: isDesktop ? (isMaximized ? '0 0 0%' : `1 1 ${100 - splitPct}%`) : undefined,
            width: isDesktop ? (isMaximized ? '0%' : `${100 - splitPct}%`) : undefined,
            maxWidth: isDesktop ? (isMaximized ? '0%' : `${100 - splitPct}%`) : undefined
          }}
          className={`h-full min-h-0 relative ${
            mobileTab === 'output' ? 'flex-1 md:flex-none block' : mobileTab === 'preview' ? 'flex-1 md:flex-none block md:hidden' : isMaximized ? 'hidden' : 'hidden md:block'
          }`}
        >
          {mobileTab === 'preview' ? (
            <div className="absolute inset-0 bg-slate-950 z-20 overflow-hidden">
               <LiveAppPreview 
                jsCode={jsCode} 
                onStop={stopAllExecution}
                isRunning={isExecuting}
                onLoadCodeIntoEditor={(c) => {
                  const id = Math.random().toString(36).substring(7);
                  setFiles([...files, { id, name: `test_${Date.now()}.tl`, content: c }]);
                  setActiveFileId(id);
                  setMobileTab('editor');
                }} 
              />
            </div>
          ) : (
            <OutputPanel
              stdout={stdout}
              diagnostics={diagnostics}
              programAST={programAST}
              typeEnv={typeEnv}
              llvmCode={llvmCode}
              jsCode={jsCode}
              nodeCode={nodeCode}
              executionTimeMs={executionTimeMs}
              hasError={hasError}
              onClearStdout={() => setStdout([])}
              onStop={stopAllExecution}
              isRunning={isExecuting}
              onApplyQuickFix={handleApplyQuickFix}
              onOpenLLVMStudio={() => setIsLLVMStudioOpen(true)}
              onLoadCodeIntoEditor={(testCode) => {
                const id = Math.random().toString(36).substring(7);
                setFiles([...files, { id, name: `test_${Date.now()}.tl`, content: testCode }]);
                setActiveFileId(id);
              }}
              onSelectExample={handleSelectExample}
              code={activeCode}
              cursorPos={cursorPos}
              activeTab={outputPanelTab}
              onTabChange={setOutputPanelTab}
            />
          )}
        </div>

        {/* Fullscreen drag barrier overlay to prevent iframe / monaco capturing pointer */}
        {isDragging && (
          <div className="fixed inset-0 cursor-col-resize z-[100] select-none pointer-events-auto" />
        )}

        <AnimatePresence>
          {isLivePreviewOpen && (
            <motion.div
              initial={{ opacity: 0, x: 100 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 100 }}
              className="hidden md:flex absolute top-4 right-4 bottom-4 w-[450px] bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl z-50 flex-col overflow-hidden"
            >
              <div className="p-3 bg-slate-950 border-b border-slate-800 flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <Play className="w-4 h-4 text-emerald-400" />
                  <span className="text-xs font-bold uppercase tracking-widest text-slate-400">Live Runtime Preview</span>
                </div>
                <button 
                  onClick={() => setIsLivePreviewOpen(false)}
                  className="p-1 hover:bg-slate-800 rounded-lg text-slate-500 hover:text-white transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 min-h-0">
                <LiveAppPreview 
                  jsCode={jsCode} 
                  onStop={stopAllExecution}
                  isRunning={isExecuting}
                  onLoadCodeIntoEditor={(c) => {
                    const id = Math.random().toString(36).substring(7);
                    setFiles([...files, { id, name: `generated_${Date.now()}.tl`, content: c }]);
                    setActiveFileId(id);
                  }} 
                />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Mobile Bottom Thumb-Zone Navigation Bar */}
      <nav
        aria-label="Mobile workspace navigation"
        className="md:hidden shrink-0 bg-slate-950 border-t border-slate-800 px-2 py-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] grid grid-cols-4 gap-1 z-40"
      >
        <button
          onClick={() => setMobileTab('editor')}
          className={`min-h-[44px] py-1 flex flex-col items-center justify-center rounded-xl transition-colors cursor-pointer ${
            mobileTab === 'editor' ? 'bg-indigo-600/20 text-indigo-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Code2 className="w-5 h-5" />
          <span className="text-[10px] font-semibold tracking-tight mt-0.5">Editor</span>
        </button>

        <button
          onClick={() => {
            setMobileTab('output');
            setOutputPanelTab('explorer');
          }}
          className={`min-h-[44px] py-1 flex flex-col items-center justify-center rounded-xl transition-colors cursor-pointer ${
            mobileTab === 'output' && outputPanelTab === 'explorer' ? 'bg-amber-600/20 text-amber-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Crosshair className="w-5 h-5" />
          <span className="text-[10px] font-semibold tracking-tight mt-0.5">Explorer</span>
        </button>

        <button
          onClick={() => {
            setMobileTab('output');
            if (outputPanelTab === 'explorer') setOutputPanelTab('console');
          }}
          className={`min-h-[44px] py-1 flex flex-col items-center justify-center rounded-xl relative transition-colors cursor-pointer ${
            mobileTab === 'output' && outputPanelTab !== 'explorer' ? 'bg-indigo-600/20 text-indigo-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <div className="relative">
            <TerminalIcon className="w-5 h-5" />
            {(hasError || stdout.length > 0) && (
              <span
                className={`absolute -top-0.5 -right-1 w-2 h-2 rounded-full ${
                  hasError ? 'bg-rose-500' : 'bg-emerald-400'
                }`}
              />
            )}
          </div>
          <span className="text-[10px] font-semibold tracking-tight mt-0.5">Output</span>
        </button>

        <button
          onClick={() => setMobileTab('preview')}
          className={`min-h-[44px] py-1 flex flex-col items-center justify-center rounded-xl transition-colors cursor-pointer ${
            mobileTab === 'preview' ? 'bg-emerald-600/20 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Eye className="w-5 h-5" />
          <span className="text-[10px] font-semibold tracking-tight mt-0.5">Preview</span>
        </button>
      </nav>

      {isSpecOpen && (
        <Suspense fallback={null}>
          <SpecDoc isOpen={isSpecOpen} onClose={() => setIsSpecOpen(false)} />
        </Suspense>
      )}

      {isLLVMStudioOpen && (
        <Suspense fallback={null}>
          <LLVMStudioModal
            isOpen={isLLVMStudioOpen}
            onClose={() => setIsLLVMStudioOpen(false)}
            initialLLVMCode={llvmCode}
            currentSourceCode={getCombinedSourceWithMap(files).combinedSource || activeCode}
            programAST={programAST}
          />
        </Suspense>
      )}

      {isVSCodeModalOpen && (
        <Suspense fallback={null}>
          <VSCodeExportModal
            isOpen={isVSCodeModalOpen}
            onClose={() => setIsVSCodeModalOpen(false)}
            onOpenExtensionPage={() => {
              setIsVSCodeModalOpen(false);
              navigateToView('extension');
            }}
          />
        </Suspense>
      )}

      {isTaskManagerOpen && (
        <Suspense fallback={null}>
          <TaskManagerModal
            isOpen={isTaskManagerOpen}
            onClose={() => setIsTaskManagerOpen(false)}
          />
        </Suspense>
      )}

      <ConfirmationDialog
        isOpen={confirmState.isOpen}
        title={confirmState.title}
        message={confirmState.message}
        confirmLabel="Confirm"
        onConfirm={confirmState.onConfirm}
        onCancel={() => setConfirmState(prev => ({ ...prev, isOpen: false }))}
        variant={confirmState.variant}
      />

      <PromptDialog
        isOpen={promptState.isOpen}
        title={promptState.title}
        message={promptState.message}
        initialValue={promptState.initialValue}
        placeholder={promptState.placeholder}
        confirmLabel="Confirm"
        onConfirm={promptState.onConfirm}
        onCancel={() => setPromptState(prev => ({ ...prev, isOpen: false }))}
      />
    </div>
  );
}
