import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Code2,
  Play,
  ShieldCheck,
  PackagePlus,
  Plus,
  FolderKanban,
  Wand2,
  BookOpen,
  Terminal as TerminalIcon,
  AlertTriangle,
  Cpu,
  Eye,
  X,
  PanelLeft,
  RotateCcw,
  Download,
  Lock,
  CheckCircle2,
  ChevronRight,
  Trash2,
  Search,
  Files,
  Package,
  GitBranch,
  Square,
  Check,
} from 'lucide-react';
import { VirtualSystemHost } from '../../lang/vfs';
import {
  executeBrowserCliCommand,
  BrowserCliDiagnosticItem,
  BrowserCliArtifacts,
  TerminalLine,
} from '../../lang/browser_cli';
import {
  findManifestInHost,
  parseLockfile,
  LOCKFILE_FILENAME,
} from '../../lang/manifest';
import { Diagnostic, QuickFix } from '../../lang/types';
import { RenameEdit, ReferenceLocation } from '../../lang/lsp';
import { IdeWorkerClient } from './ideWorkerClient';
import { downloadProjectZip } from './exportProjectZip';
import {
  IdeProjectRecord,
  IDE_PROJECT_ROOT,
  loadSavedWorkspaces,
  saveWorkspaces,
  loadActiveWorkspaceId,
  saveActiveWorkspaceId,
  createStarterWorkspaces,
  createNewWorkspaceProject,
  buildHostFromWorkspace,
  extractWorkspaceAndCacheFromHost,
  saveGlobalCacheFiles,
  saveCompileCacheSnapshot,
  clearCompileCacheSnapshot,
} from './workspaceStore';
import { IdeFileTree } from './IdeFileTree';
import { IdeSearchPanel } from './IdeSearchPanel';
import { IdeDependenciesPanel } from './IdeDependenciesPanel';
import { IdeQuickOpenModal } from './IdeQuickOpenModal';
import { IdeMonacoEditor } from './IdeMonacoEditor';
import { IdeTerminal, TerminalEntry } from './IdeTerminal';
import { LiveAppPreview } from '../LiveAppPreview';
import { ConfirmationDialog } from '../ConfirmationDialog';
import { PromptDialog } from '../PromptDialog';

interface IdeWorkspaceProps {
  onNavigateHome: () => void;
  onNavigatePlayground: () => void;
  onNavigateExtension?: () => void;
  onOpenSpec: () => void;
}

type WorkbenchTab = 'terminal' | 'problems' | 'references' | 'output' | 'preview';
type OutputIrMode = 'llvm' | 'core' | 'js';

function makeWelcomeBanner(projectName: string): TerminalEntry {
  const lines: TerminalLine[] = [
    {
      segments: [
        { text: 'TypeLang Workspace Shell  ', tone: 'accent', bold: true },
        { text: `project: ${projectName}`, tone: 'dim' },
      ],
    },
    {
      segments: [
        { text: 'Commands: ', tone: 'dim' },
        { text: 'typelang check  •  typelang run  •  typelang install <git-or-gist-url>  •  typelang verify  •  help', tone: 'default' },
      ],
    },
  ];
  return {
    id: `banner_${Date.now()}`,
    kind: 'banner',
    lines,
  };
}

export const IdeWorkspace: React.FC<IdeWorkspaceProps> = ({
  onNavigateHome,
  onNavigatePlayground,
  onNavigateExtension,
  onOpenSpec,
}) => {
  const [workspaces, setWorkspaces] = useState<IdeProjectRecord[]>(() => loadSavedWorkspaces());
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>(() =>
    loadActiveWorkspaceId(loadSavedWorkspaces())
  );

  const activeWorkspace = useMemo(
    () => workspaces.find(w => w.id === activeWorkspaceId) || workspaces[0],
    [workspaces, activeWorkspaceId]
  );

  const hostRef = useRef<VirtualSystemHost>(buildHostFromWorkspace(activeWorkspace));
  const [fsVersion, setFsVersion] = useState(0);
  const [cwd, setCwd] = useState<string>(IDE_PROJECT_ROOT);
  const [openTabs, setOpenTabs] = useState<string[]>(() =>
    activeWorkspace.openTabs.map(p => `${IDE_PROJECT_ROOT}/${p.replace(/^\/+/, '')}`)
  );
  const [activeFilePath, setActiveFilePath] = useState<string>(
    () => `${IDE_PROJECT_ROOT}/${activeWorkspace.activeFile.replace(/^\/+/, '')}`
  );

  // Layout controls
  const [showSidebar, setShowSidebar] = useState<boolean>(true);
  const [sidebarTab, setSidebarTab] = useState<'files' | 'search' | 'packages'>('files');
  const [showQuickOpen, setShowQuickOpen] = useState<boolean>(false);
  const [searchFocusTrigger, setSearchFocusTrigger] = useState<number>(0);
  const [referencesState, setReferencesState] = useState<{ symbol: string; refs: ReferenceLocation[] } | null>(null);
  const [watchConfig, setWatchConfig] = useState<{ action: 'check' | 'run'; fileArg?: string } | null>(null);
  const watchSkipVersionRef = useRef<number>(-1);
  const [showCacheTree, setShowCacheTree] = useState<boolean>(false);
  const [workbenchTab, setWorkbenchTab] = useState<WorkbenchTab>('terminal');
  const [outputIrMode, setOutputIrMode] = useState<OutputIrMode>('llvm');
  const [workbenchHeightPx, setWorkbenchHeightPx] = useState<number>(255);
  const [isDraggingSplit, setIsDraggingSplit] = useState<boolean>(false);
  const centerColumnRef = useRef<HTMLDivElement>(null);

  // Compiler, LSP Worker, Terminal & Diagnostics State
  const [workerClient, setWorkerClient] = useState<IdeWorkerClient | null>(null);
  const dirtyPathsRef = useRef<Set<string>>(new Set());
  const deletedPathsRef = useRef<Set<string>>(new Set());
  const fullInvalidationRef = useRef<boolean>(false);
  const workerNeedsResetRef = useRef<boolean>(true);
  const checkSeqRef = useRef<number>(0);
  const checkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const checkFirstQueuedAtRef = useRef<number | null>(null);
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [diagnostics, setDiagnostics] = useState<BrowserCliDiagnosticItem[]>([]);
  const [livePreviewJs, setLivePreviewJs] = useState<string>('');
  const [externalDiagnosticsByFile, setExternalDiagnosticsByFile] = useState<Record<string, Diagnostic[]>>({});
  const [artifacts, setArtifacts] = useState<BrowserCliArtifacts>({});
  const [cursorPos, setCursorPos] = useState<{ line: number; col: number; word?: string } | null>({
    line: 1,
    col: 1,
  });
  const [revealTarget, setRevealTarget] = useState<{
    filePath: string;
    line: number;
    col: number;
    nonce: number;
  } | null>(null);

  const [terminalEntries, setTerminalEntries] = useState<TerminalEntry[]>(() => [
    makeWelcomeBanner(activeWorkspace.name),
  ]);
  const [isCliBusy, setIsCliBusy] = useState(false);
  const [zipExported, setZipExported] = useState(false);
  const zipFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Dialog states (no native alert/prompt/confirm)
  const [confirmState, setConfirmState] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    variant: 'danger' | 'warning' | 'info';
    onConfirm: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    variant: 'warning',
    onConfirm: () => {},
  });

  const [promptState, setPromptState] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    initialValue: string;
    placeholder: string;
    onConfirm: (val: string) => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    initialValue: '',
    placeholder: '',
    onConfirm: () => {},
  });

  const persistCurrentHost = useCallback(
    (nextTabs?: string[], nextActiveFile?: string) => {
      if (persistTimerRef.current) {
        clearTimeout(persistTimerRef.current);
        persistTimerRef.current = null;
      }
      const { projectFiles, cacheFiles } = extractWorkspaceAndCacheFromHost(hostRef.current);
      saveGlobalCacheFiles(cacheFiles);
      const tabsToSave = (nextTabs ?? openTabs)
        .filter(p => p.startsWith(`${IDE_PROJECT_ROOT}/`))
        .map(p => p.slice(IDE_PROJECT_ROOT.length + 1));
      const activeRel = (nextActiveFile ?? activeFilePath).startsWith(`${IDE_PROJECT_ROOT}/`)
        ? (nextActiveFile ?? activeFilePath).slice(IDE_PROJECT_ROOT.length + 1)
        : 'src/main.tl';

      setWorkspaces(prev => {
        const updated = prev.map(w =>
          w.id === activeWorkspace.id
            ? {
                ...w,
                files: projectFiles,
                openTabs: tabsToSave,
                activeFile: activeRel,
                updatedAt: new Date().toISOString(),
              }
            : w
        );
        saveWorkspaces(updated);
        return updated;
      });
    },
    [activeWorkspace.id, activeFilePath, openTabs]
  );

  const persistCurrentHostRef = useRef(persistCurrentHost);
  persistCurrentHostRef.current = persistCurrentHost;

  const schedulePersistCurrentHost = useCallback(() => {
    if (persistTimerRef.current) {
      clearTimeout(persistTimerRef.current);
    }
    persistTimerRef.current = setTimeout(() => {
      persistTimerRef.current = null;
      persistCurrentHostRef.current();
    }, 400);
  }, []);

  // Flush debounced localStorage save on page unload / unmount
  useEffect(() => {
    const onBeforeUnload = () => {
      if (persistTimerRef.current) {
        persistCurrentHostRef.current();
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      if (persistTimerRef.current) {
        persistCurrentHostRef.current();
      }
    };
  }, []);

  // Manage dedicated background compiler/LSP Web Worker lifecycle
  useEffect(() => {
    const client = new IdeWorkerClient();
    setWorkerClient(client);
    return () => {
      if (checkTimerRef.current) {
        clearTimeout(checkTimerRef.current);
        checkTimerRef.current = null;
      }
      client.dispose();
    };
  }, []);

  const resetIncrementalWorkspace = useCallback(() => {
    dirtyPathsRef.current.clear();
    deletedPathsRef.current.clear();
    fullInvalidationRef.current = false;
    workerNeedsResetRef.current = true;
    setLivePreviewJs('');
  }, []);

  const markPathDirty = useCallback((absPath: string) => {
    deletedPathsRef.current.delete(absPath);
    dirtyPathsRef.current.add(absPath);
  }, []);

  const markPathDeleted = useCallback((absPath: string) => {
    dirtyPathsRef.current.delete(absPath);
    deletedPathsRef.current.add(absPath);
  }, []);

  const collectFullHostFiles = useCallback((): Record<string, string> => {
    const files: Record<string, string> = {};
    const { projectFiles, cacheFiles } = extractWorkspaceAndCacheFromHost(hostRef.current);
    for (const [rel, content] of Object.entries(projectFiles)) {
      files[`${IDE_PROJECT_ROOT}/${rel.replace(/^\/+/, '')}`] = content;
    }
    for (const [abs, content] of Object.entries(cacheFiles)) {
      files[abs] = content;
    }
    return files;
  }, []);

  // Switch active saved workspace cleanly
  const switchWorkspace = useCallback(
    (targetId: string) => {
      const target = workspaces.find(w => w.id === targetId);
      if (!target || target.id === activeWorkspace.id) return;
      persistCurrentHost();
      saveActiveWorkspaceId(target.id);
      setActiveWorkspaceId(target.id);
      hostRef.current = buildHostFromWorkspace(target);
      resetIncrementalWorkspace();
      const nextTabs = target.openTabs
        .map(rel => `${IDE_PROJECT_ROOT}/${rel.replace(/^\/+/, '')}`)
        .filter(p => hostRef.current.fileExists(p));
      const fallbackFirst = hostRef.current.listFiles(IDE_PROJECT_ROOT)[0] || `${IDE_PROJECT_ROOT}/src/main.tl`;
      const nextActive = hostRef.current.fileExists(`${IDE_PROJECT_ROOT}/${target.activeFile}`)
        ? `${IDE_PROJECT_ROOT}/${target.activeFile}`
        : fallbackFirst;
      setOpenTabs(nextTabs.length > 0 ? nextTabs : [nextActive]);
      setActiveFilePath(nextActive);
      setCwd(IDE_PROJECT_ROOT);
      setDiagnostics([]);
      setExternalDiagnosticsByFile({});
      setArtifacts({});
      setTerminalEntries([makeWelcomeBanner(target.name)]);
      setFsVersion(v => v + 1);
    },
    [workspaces, activeWorkspace.id, persistCurrentHost, resetIncrementalWorkspace]
  );

  // Live debounced incremental multi-file workspace typecheck inside background Web Worker
  useEffect(() => {
    if (!workerClient) return;
    const now = Date.now();
    if (checkFirstQueuedAtRef.current === null) {
      checkFirstQueuedAtRef.current = now;
    }
    const elapsed = now - checkFirstQueuedAtRef.current;
    const delay = Math.max(0, Math.min(180, 500 - elapsed));

    if (checkTimerRef.current) {
      clearTimeout(checkTimerRef.current);
    }

    const emitPreview = workbenchTab === 'preview';
    const seq = ++checkSeqRef.current;

    checkTimerRef.current = setTimeout(() => {
      checkTimerRef.current = null;
      checkFirstQueuedAtRef.current = null;

      const needsReset = workerNeedsResetRef.current || workerClient.needsFullSync || fullInvalidationRef.current;
      const upserts: Record<string, string> = {};
      const deletes = Array.from(deletedPathsRef.current);
      if (!needsReset) {
        for (const p of dirtyPathsRef.current) {
          const content = hostRef.current.readFile(p);
          if (content !== null) {
            upserts[p] = content;
          }
        }
      }

      const fullInvalidation = fullInvalidationRef.current;
      dirtyPathsRef.current.clear();
      deletedPathsRef.current.clear();
      fullInvalidationRef.current = false;
      workerNeedsResetRef.current = false;

      workerClient
        .syncAndCheck({
          projectRoot: IDE_PROJECT_ROOT,
          cwd: IDE_PROJECT_ROOT,
          reset: needsReset,
          fullInvalidation,
          files: needsReset ? collectFullHostFiles() : undefined,
          upserts: needsReset ? undefined : upserts,
          deletes: needsReset ? undefined : deletes,
          emitPreview,
        })
        .then(res => {
          if (seq !== checkSeqRef.current) return;
          setDiagnostics(res.diagnostics);
          if (res.previewJs !== undefined) {
            setLivePreviewJs(res.previewJs);
          }
          saveCompileCacheSnapshot(activeWorkspace.id, res.cacheSnapshot);
        })
        .catch((err: any) => {
          if (seq !== checkSeqRef.current) return;
          const msg = err?.message || String(err);
          const manifestFile = hostRef.current.fileExists(`${IDE_PROJECT_ROOT}/typelang.jsonc`)
            ? `${IDE_PROJECT_ROOT}/typelang.jsonc`
            : hostRef.current.fileExists(`${IDE_PROJECT_ROOT}/typelang.toml`)
              ? `${IDE_PROJECT_ROOT}/typelang.toml`
              : `${IDE_PROJECT_ROOT}/src/main.tl`;
          const fallbackLine = typeof err?.manifestFallbackLine === 'number' ? err.manifestFallbackLine : 1;
          setDiagnostics([
            {
              filePath: manifestFile,
              diagnostic: {
                file: manifestFile,
                line: fallbackLine,
                col: 1,
                severity: 'error',
                category: 'Module Resolution',
                message: msg,
              },
            },
          ]);
          if (emitPreview) {
            setLivePreviewJs(artifacts.jsCode || '');
          }
        });
    }, delay);

    return () => {
      if (checkTimerRef.current) {
        clearTimeout(checkTimerRef.current);
        checkTimerRef.current = null;
      }
    };
  }, [workerClient, fsVersion, activeWorkspace.id, workbenchTab, collectFullHostFiles, artifacts.jsCode]);

  // Draggable vertical workbench splitter
  useEffect(() => {
    if (!isDraggingSplit) return;
    const onMove = (clientY: number) => {
      if (!centerColumnRef.current) return;
      const rect = centerColumnRef.current.getBoundingClientRect();
      const raw = rect.bottom - clientY;
      const clamped = Math.min(Math.max(140, raw), Math.max(220, rect.height - 160));
      setWorkbenchHeightPx(Math.round(clamped));
    };
    const handleMouse = (e: MouseEvent) => onMove(e.clientY);
    const handleUp = () => setIsDraggingSplit(false);
    window.addEventListener('mousemove', handleMouse);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMouse);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [isDraggingSplit]);

  const openGlobalSearch = useCallback(() => {
    setShowSidebar(true);
    setSidebarTab('search');
    setSearchFocusTrigger(n => n + 1);
  }, []);

  // Global IDE keyboard shortcuts: Ctrl/Cmd+P (Quick Open) and Ctrl/Cmd+Shift+F (Cross-File Search)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      if (!e.shiftKey && !e.altKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setShowQuickOpen(true);
      } else if (e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        openGlobalSearch();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openGlobalSearch]);

  const openFileInEditor = useCallback(
    (absPath: string, line?: number, col?: number) => {
      const norm = hostRef.current.normalize(absPath);
      if (!hostRef.current.fileExists(norm) || hostRef.current.isDirectory(norm)) return;
      setOpenTabs(prev => (prev.includes(norm) ? prev : [...prev, norm]));
      setActiveFilePath(norm);
      if (line !== undefined) {
        setRevealTarget({
          filePath: norm,
          line,
          col: col ?? 1,
          nonce: Date.now(),
        });
      }
    },
    []
  );

  const handleCloseTab = (tabPath: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setOpenTabs(prev => {
      if (prev.length <= 1) return prev;
      const next = prev.filter(p => p !== tabPath);
      if (activeFilePath === tabPath) {
        setActiveFilePath(next[next.length - 1]);
      }
      persistCurrentHost(next, activeFilePath === tabPath ? next[next.length - 1] : activeFilePath);
      return next;
    });
  };

  const handleEditorChange = (newValue: string) => {
    hostRef.current.writeFile(activeFilePath, newValue);
    markPathDirty(activeFilePath);
    setFsVersion(v => v + 1);
    schedulePersistCurrentHost();
  };

  const handleApplyQuickFix = useCallback(
    (filePath: string, fix: QuickFix) => {
      const content = hostRef.current.readFile(filePath);
      if (content === null) return;
      const lines = content.split('\n');
      const lineToOffset = (lineNum: number, colNum: number) => {
        const clampedLine = Math.max(1, Math.min(lines.length, lineNum));
        let offset = 0;
        for (let i = 0; i < clampedLine - 1; i++) offset += lines[i].length + 1;
        return offset + Math.max(0, Math.min(lines[clampedLine - 1].length, colNum - 1));
      };

      let nextContent: string;
      if (fix.editRange) {
        const start = lineToOffset(fix.editRange.startLine, fix.editRange.startCol);
        const end = lineToOffset(fix.editRange.endLine, fix.editRange.endCol);
        nextContent = content.slice(0, start) + fix.replacementText + content.slice(end);
      } else if (fix.actionKind === 'insert_import') {
        nextContent = `${fix.replacementText.replace(/\n*$/, '')}\n${content}`;
      } else if (fix.actionKind === 'add_match_arm') {
        const idx = Math.max(0, Math.min(lines.length - 1, (fix.targetLine || 1) - 1));
        lines.splice(idx + 1, 0, fix.replacementText);
        nextContent = lines.join('\n');
      } else if (fix.actionKind === 'add_let' && (fix.targetLine || 1) === 1 && !lines[0]?.startsWith('let ')) {
        nextContent = `${fix.replacementText.replace(/\n*$/, '')}\n${content}`;
      } else {
        const idx = Math.max(0, Math.min(lines.length - 1, (fix.targetLine || 1) - 1));
        lines[idx] = fix.replacementText;
        nextContent = lines.join('\n');
      }

      hostRef.current.writeFile(filePath, nextContent);
      markPathDirty(filePath);
      setFsVersion(v => v + 1);
      persistCurrentHost();
    },
    [persistCurrentHost, markPathDirty]
  );

  const handleApplyWorkspaceEdits = useCallback(
    (edits: RenameEdit[]) => {
      if (edits.length === 0) return;
      const byFile = new Map<string, RenameEdit[]>();
      for (const edit of edits) {
        const list = byFile.get(edit.filePath) || [];
        list.push(edit);
        byFile.set(edit.filePath, list);
      }

      let changed = false;
      for (const [fPath, fileEdits] of byFile.entries()) {
        const content = hostRef.current.readFile(fPath);
        if (content === null) continue;
        const lines = content.split('\n');
        const lineStarts: number[] = [0];
        for (let i = 0; i < lines.length; i++) {
          lineStarts.push(lineStarts[i] + lines[i].length + 1);
        }
        const toOffset = (ln: number, col: number) => {
          const safeLn = Math.max(1, Math.min(lines.length, ln));
          const maxCol = lines[safeLn - 1].length;
          return lineStarts[safeLn - 1] + Math.max(0, Math.min(maxCol, col - 1));
        };

        const sorted = [...fileEdits].sort((a, b) => {
          if (b.line !== a.line) return b.line - a.line;
          return b.startCol - a.startCol;
        });

        let updated = content;
        for (const e of sorted) {
          const start = toOffset(e.line, e.startCol);
          const end = toOffset(e.line, e.endCol);
          updated = updated.slice(0, start) + e.newText + updated.slice(end);
        }
        hostRef.current.writeFile(fPath, updated);
        markPathDirty(fPath);
        changed = true;
      }

      if (changed) {
        setFsVersion(v => v + 1);
        persistCurrentHost();
      }
    },
    [persistCurrentHost, markPathDirty]
  );

  const runCliCommand = useCallback(
    async (rawCmd: string) => {
      const trimmed = rawCmd.trim();
      if (!trimmed) return;

      const displayCwd = cwd === '/project' ? '~/project' : cwd.replace(/^\/project/, '~/project');
      const cmdEntryId = `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

      setTerminalEntries(prev => [
        ...prev,
        {
          id: cmdEntryId,
          kind: 'command',
          cwd: displayCwd,
          commandText: trimmed,
          lines: [],
        },
      ]);
      setIsCliBusy(true);

      try {
        const res = await executeBrowserCliCommand(trimmed, {
          host: hostRef.current,
          projectRoot: IDE_PROJECT_ROOT,
          cwd,
        });

        if (res.clearTerminal) {
          setTerminalEntries([makeWelcomeBanner(activeWorkspace.name)]);
        } else if (res.lines.length > 0) {
          setTerminalEntries(prev => [
            ...prev,
            {
              id: `out_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              kind: 'output',
              lines: res.lines,
            },
          ]);
        }

        if (res.cwd && res.cwd !== cwd) {
          setCwd(res.cwd);
        }
        if (res.diagnostics) {
          setDiagnostics(res.diagnostics);
        }
        if (res.artifacts) {
          setArtifacts(prev => ({ ...prev, ...res.artifacts }));
          if (res.artifacts.activeTarget) {
            setOutputIrMode(res.artifacts.activeTarget);
          }
        }
        if (res.fsChanged) {
          fullInvalidationRef.current = true;
          setFsVersion(v => v + 1);
          persistCurrentHost();
        }
        if (res.openFile) {
          openFileInEditor(res.openFile);
        }
        if (res.watchMode) {
          if (res.watchMode.action === 'stop') {
            setWatchConfig(null);
          } else {
            watchSkipVersionRef.current = fsVersion;
            setWatchConfig({ action: res.watchMode.action, fileArg: res.watchMode.fileArg });
          }
        }
      } finally {
        setIsCliBusy(false);
      }
    },
    [cwd, activeWorkspace.name, openFileInEditor, persistCurrentHost, fsVersion]
  );

  // Auto-recheck / auto-rerun when watch mode is active in the browser IDE
  useEffect(() => {
    if (!watchConfig) return;
    if (fsVersion === watchSkipVersionRef.current) return;
    const timer = setTimeout(() => {
      if (isCliBusy) return;
      watchSkipVersionRef.current = fsVersion;
      const target = watchConfig.fileArg ? ` ${watchConfig.fileArg}` : '';
      void runCliCommand(`typelang ${watchConfig.action}${target}`);
    }, 550);
    return () => clearTimeout(timer);
  }, [watchConfig, fsVersion, isCliBusy, runCliCommand]);

  // Header action handlers
  const handleRunProject = () => {
    setWorkbenchTab('terminal');
    void runCliCommand('typelang run --engine llvm --time');
  };

  const handleCheckProject = () => {
    setWorkbenchTab('terminal');
    void runCliCommand('typelang check');
  };

  const handleFormatWorkspace = () => {
    setWorkbenchTab('terminal');
    void runCliCommand('typelang fmt');
  };

  const handleInstallPrompt = () => {
    setPromptState({
      isOpen: true,
      title: 'Pull Git Repository or GitHub Gist',
      message:
        'Enter a public HTTPS repository or GitHub Gist specifier (for example gist.github.com/user/gist_id or github.com/org/repo@v1.0.0):',
      initialValue: '',
      placeholder: 'gist.github.com/user/gist_id',
      onConfirm: (specVal) => {
        const clean = specVal.trim();
        if (!clean) return;
        setWorkbenchTab('terminal');
        void runCliCommand(`typelang install ${clean} --vendor --verbose`);
      },
    });
  };

  const handleUpdateDependency = (target?: string) => {
    setWorkbenchTab('terminal');
    void runCliCommand(target ? `typelang update ${target} --vendor --verbose` : 'typelang update --vendor --verbose');
  };

  const handleRemoveDependency = (alias: string) => {
    setConfirmState({
      isOpen: true,
      title: `Remove dependency "${alias}"?`,
      message: 'This removes the dependency from your manifest and prunes unreachable entries from typelang.lock and ./vendor/.',
      variant: 'danger',
      onConfirm: () => {
        setWorkbenchTab('terminal');
        void runCliCommand(`typelang remove ${alias}`);
      },
    });
  };

  const handleNewProjectPrompt = () => {
    setPromptState({
      isOpen: true,
      title: 'Create Saved TypeLang Project',
      message: 'Enter a name for your new browser workspace (initialized with commented typelang.jsonc & @/* alias):',
      initialValue: 'my-typelang-app',
      placeholder: 'my-typelang-app',
      onConfirm: (name) => {
        persistCurrentHost();
        const created = createNewWorkspaceProject(name, 'jsonc');
        const nextList = [...workspaces, created];
        saveWorkspaces(nextList);
        saveActiveWorkspaceId(created.id);
        setWorkspaces(nextList);
        setActiveWorkspaceId(created.id);
        hostRef.current = buildHostFromWorkspace(created);
        resetIncrementalWorkspace();
        setOpenTabs(created.openTabs.map(p => `${IDE_PROJECT_ROOT}/${p}`));
        setActiveFilePath(`${IDE_PROJECT_ROOT}/${created.activeFile}`);
        setCwd(IDE_PROJECT_ROOT);
        setDiagnostics([]);
        setArtifacts({});
        setTerminalEntries([makeWelcomeBanner(created.name)]);
        setFsVersion(v => v + 1);
      },
    });
  };

  const handleResetStarters = () => {
    setConfirmState({
      isOpen: true,
      title: 'Reset Starter Workspaces?',
      message: 'This restores all starter workspaces to their clean defaults in localStorage.',
      variant: 'warning',
      onConfirm: () => {
        const starters = createStarterWorkspaces();
        saveWorkspaces(starters);
        saveActiveWorkspaceId(starters[0].id);
        setWorkspaces(starters);
        setActiveWorkspaceId(starters[0].id);
        hostRef.current = buildHostFromWorkspace(starters[0]);
        resetIncrementalWorkspace();
        setOpenTabs(starters[0].openTabs.map(p => `${IDE_PROJECT_ROOT}/${p}`));
        setActiveFilePath(`${IDE_PROJECT_ROOT}/${starters[0].activeFile}`);
        setCwd(IDE_PROJECT_ROOT);
        setDiagnostics([]);
        setArtifacts({});
        setTerminalEntries([makeWelcomeBanner(starters[0].name)]);
        setFsVersion(v => v + 1);
      },
    });
  };

  const handleDeleteWorkspace = () => {
    if (workspaces.length <= 1) return;
    setConfirmState({
      isOpen: true,
      title: `Delete "${activeWorkspace.name}"?`,
      message: 'This removes the workspace from local browser storage.',
      variant: 'danger',
      onConfirm: () => {
        clearCompileCacheSnapshot(activeWorkspace.id);
        const remaining = workspaces.filter(w => w.id !== activeWorkspace.id);
        saveWorkspaces(remaining);
        saveActiveWorkspaceId(remaining[0].id);
        setWorkspaces(remaining);
        setActiveWorkspaceId(remaining[0].id);
        hostRef.current = buildHostFromWorkspace(remaining[0]);
        resetIncrementalWorkspace();
        setOpenTabs(remaining[0].openTabs.map(p => `${IDE_PROJECT_ROOT}/${p}`));
        setActiveFilePath(`${IDE_PROJECT_ROOT}/${remaining[0].activeFile}`);
        setCwd(IDE_PROJECT_ROOT);
        setTerminalEntries([makeWelcomeBanner(remaining[0].name)]);
        setFsVersion(v => v + 1);
      },
    });
  };

  useEffect(() => {
    return () => {
      if (zipFeedbackTimerRef.current) {
        clearTimeout(zipFeedbackTimerRef.current);
      }
    };
  }, []);

  const handleExportProjectZip = () => {
    const { projectFiles } = extractWorkspaceAndCacheFromHost(hostRef.current);
    downloadProjectZip(activeWorkspace.name, projectFiles);
    setZipExported(true);
    if (zipFeedbackTimerRef.current) clearTimeout(zipFeedbackTimerRef.current);
    zipFeedbackTimerRef.current = setTimeout(() => {
      setZipExported(false);
      zipFeedbackTimerRef.current = null;
    }, 1800);
  };

  const handleExportProjectJson = () => {
    const { projectFiles } = extractWorkspaceAndCacheFromHost(hostRef.current);
    const payload = {
      name: activeWorkspace.name,
      exportedAt: new Date().toISOString(),
      files: projectFiles,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeWorkspace.name}.typelang-workspace.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // File Tree CRUD actions
  const handleCreateFile = (parentDir: string) => {
    setPromptState({
      isOpen: true,
      title: 'New File',
      message: `Create file under ${parentDir.replace(/^\/project/, 'project')}:`,
      initialValue: 'module.tl',
      placeholder: 'utils.tl',
      onConfirm: (rawName) => {
        const clean = rawName.trim().replace(/^\/+/, '');
        if (!clean) return;
        const abs = hostRef.current.resolvePath(parentDir, clean);
        if (!hostRef.current.fileExists(abs)) {
          hostRef.current.writeFile(
            abs,
            clean.endsWith('.tl') ? `// Module ${clean}\nexport function hello(): string {\n  "hello"\n}\n` : ''
          );
          markPathDirty(abs);
        }
        setFsVersion(v => v + 1);
        openFileInEditor(abs);
        persistCurrentHost();
      },
    });
  };

  const handleCreateFolder = (parentDir: string) => {
    setPromptState({
      isOpen: true,
      title: 'New Folder',
      message: `Create folder under ${parentDir.replace(/^\/project/, 'project')}:`,
      initialValue: 'lib',
      placeholder: 'src/lib',
      onConfirm: (rawName) => {
        const clean = rawName.trim().replace(/^\/+/, '');
        if (!clean) return;
        const abs = hostRef.current.resolvePath(parentDir, clean);
        hostRef.current.mkdir(abs);
        setFsVersion(v => v + 1);
        persistCurrentHost();
      },
    });
  };

  const handleRenamePath = (absPath: string) => {
    const oldName = absPath.split('/').pop() || '';
    const parent = hostRef.current.dirname(absPath);
    setPromptState({
      isOpen: true,
      title: 'Rename File',
      message: `Rename "${oldName}" to:`,
      initialValue: oldName,
      placeholder: oldName,
      onConfirm: (nextName) => {
        const clean = nextName.trim();
        if (!clean || clean === oldName) return;
        const nextAbs = hostRef.current.resolvePath(parent, clean);
        hostRef.current.renamePath(absPath, nextAbs);
        fullInvalidationRef.current = true;
        setOpenTabs(prev => prev.map(p => (p === absPath ? nextAbs : p)));
        if (activeFilePath === absPath) setActiveFilePath(nextAbs);
        setFsVersion(v => v + 1);
        persistCurrentHost();
      },
    });
  };

  const handleDeletePath = (absPath: string) => {
    const name = absPath.split('/').pop() || absPath;
    setConfirmState({
      isOpen: true,
      title: `Delete "${name}"?`,
      message: 'This permanently deletes the item from this workspace.',
      variant: 'danger',
      onConfirm: () => {
        hostRef.current.deleteFile(absPath, true);
        markPathDeleted(absPath);
        fullInvalidationRef.current = true;
        const remainingFiles = hostRef.current.listFiles(IDE_PROJECT_ROOT);
        setOpenTabs(prev => {
          const filtered = prev.filter(p => p !== absPath && !p.startsWith(absPath + '/'));
          if (filtered.length > 0) return filtered;
          return remainingFiles[0] ? [remainingFiles[0]] : [];
        });
        if (activeFilePath === absPath || activeFilePath.startsWith(absPath + '/')) {
          setActiveFilePath(remainingFiles[0] || `${IDE_PROJECT_ROOT}/typelang.toml`);
        }
        setFsVersion(v => v + 1);
        persistCurrentHost();
      },
    });
  };

  // Unified diagnostics list combining compiler, manifest, and Monaco language worker markers (JSON/JSONC/JS)
  const allDiagnostics: BrowserCliDiagnosticItem[] = useMemo(() => {
    const merged: BrowserCliDiagnosticItem[] = [...diagnostics];
    const seenKeys = new Set(
      diagnostics.map(d => `${d.filePath}:${d.diagnostic.line}:${d.diagnostic.col}:${d.diagnostic.message}`)
    );
    for (const [fp, items] of Object.entries(externalDiagnosticsByFile)) {
      for (const diag of items) {
        const key = `${fp}:${diag.line}:${diag.col}:${diag.message}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          merged.push({ filePath: fp, diagnostic: diag });
        }
      }
    }
    return merged;
  }, [diagnostics, externalDiagnosticsByFile]);

  // Derived metadata for badges & status bar
  const diagnosticCountsByFile = useMemo(() => {
    const map: Record<string, { errors: number; warnings: number }> = {};
    for (const item of allDiagnostics) {
      if (!map[item.filePath]) map[item.filePath] = { errors: 0, warnings: 0 };
      if (item.diagnostic.severity === 'error') map[item.filePath].errors++;
      else if (item.diagnostic.severity === 'warning') map[item.filePath].warnings++;
    }
    return map;
  }, [allDiagnostics]);

  // Pass only compiler/manifest diagnostics into Monaco 'typelang-ide' markers (Monaco owns JSON/JS markers itself)
  const activeFileDiagnostics: Diagnostic[] = useMemo(
    () => diagnostics.filter(d => d.filePath === activeFilePath).map(d => d.diagnostic),
    [diagnostics, activeFilePath]
  );

  const errorCount = useMemo(
    () => allDiagnostics.filter(d => d.diagnostic.severity === 'error').length,
    [allDiagnostics]
  );
  const warningCount = useMemo(
    () => allDiagnostics.filter(d => d.diagnostic.severity === 'warning').length,
    [allDiagnostics]
  );

  const projectMeta = useMemo(() => {
    let manifestName = 'no manifest';
    let lockedPkgCount = 0;
    try {
      const m = findManifestInHost(hostRef.current, IDE_PROJECT_ROOT);
      if (m) manifestName = m.filename;
    } catch {}
    try {
      const rawLock = hostRef.current.readFile(`${IDE_PROJECT_ROOT}/${LOCKFILE_FILENAME}`);
      if (rawLock) {
        lockedPkgCount = Object.keys(parseLockfile(rawLock).packages).length;
      }
    } catch {}
    return { manifestName, lockedPkgCount };
  }, [fsVersion, activeWorkspace.id]);

  const workspaceFiles = useMemo(
    () => hostRef.current.listFiles(IDE_PROJECT_ROOT),
    [fsVersion, activeWorkspace.id]
  );

  const activeCode = hostRef.current.readFile(activeFilePath) ?? '';
  const breadcrumbSegments = activeFilePath
    .replace(/^\/project\/?/, '')
    .split('/')
    .filter(Boolean);

  return (
    <div className="flex flex-col h-[100dvh] w-screen bg-[#0b1120] text-slate-100 overflow-hidden font-sans">
      {/* 3-Zone Header Top Bar */}
      <header className="h-12 px-3 bg-[#0b1120] border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
        {/* Zone 1: Brand & Workspace Picker */}
        <div className="flex items-center gap-2 min-w-0 shrink-0">
          <button
            type="button"
            onClick={() => setShowSidebar(s => !s)}
            className="h-8 w-8 rounded border border-slate-800 bg-[#0f172a] hover:bg-slate-800 text-slate-300 hover:text-white flex items-center justify-center transition cursor-pointer shrink-0"
            title={showSidebar ? 'Hide Explorer Sidebar' : 'Show Explorer Sidebar'}
            aria-label="Toggle File Explorer"
          >
            <PanelLeft className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onNavigateHome}
            className="flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
          >
            <div className="w-7 h-7 rounded bg-indigo-600 flex items-center justify-center">
              <Code2 className="w-4 h-4 text-white" />
            </div>
            <span className="font-semibold text-sm tracking-tight text-white" style={{ fontFamily: 'var(--font-display)' }}>
              TypeLang IDE
            </span>
          </button>

          <div className="hidden sm:flex items-center gap-1.5 ml-2 pl-2 border-l border-slate-800">
            <FolderKanban className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <select
              value={activeWorkspace.id}
              onChange={e => switchWorkspace(e.target.value)}
              aria-label="Switch IDE Workspace Project"
              className="h-7 bg-[#0f172a] border border-slate-800 rounded px-2 text-xs text-slate-200 focus:outline-none focus:border-sky-500 cursor-pointer max-w-[180px]"
            >
              {workspaces.map(w => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleNewProjectPrompt}
              className="h-7 px-2 rounded border border-slate-800 bg-[#0f172a] hover:bg-slate-800 text-slate-300 hover:text-white text-xs font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              title="New Saved Project"
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">New</span>
            </button>
          </div>
        </div>

        {/* Zone 2: Clean Single-Line Navigation */}
        <nav className="hidden md:flex items-center gap-5 text-xs font-medium shrink-0">
          <button
            type="button"
            onClick={onNavigateHome}
            className="text-slate-400 hover:text-white transition cursor-pointer whitespace-nowrap shrink-0 py-1"
          >
            Home
          </button>
          <button
            type="button"
            onClick={onNavigatePlayground}
            className="text-slate-400 hover:text-white transition cursor-pointer whitespace-nowrap shrink-0 py-1"
          >
            Playground
          </button>
          <span className="text-white font-semibold border-b-2 border-sky-400 py-1 whitespace-nowrap shrink-0">
            IDE Workspace
          </span>
          {onNavigateExtension && (
            <button
              type="button"
              onClick={onNavigateExtension}
              className="text-slate-400 hover:text-white transition cursor-pointer whitespace-nowrap shrink-0 py-1"
            >
              Extension
            </button>
          )}
          <button
            type="button"
            onClick={onOpenSpec}
            className="text-slate-400 hover:text-white transition cursor-pointer whitespace-nowrap shrink-0 py-1 flex items-center gap-1"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Language Spec</span>
          </button>
        </nav>

        {/* Zone 3: Primary CTA & Compiler Tools */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowQuickOpen(true)}
            className="hidden sm:inline-flex h-8 px-2.5 rounded border border-slate-800 bg-[#0f172a] hover:bg-slate-800 text-slate-300 text-xs font-medium items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
            title="Quick Open File (Ctrl+P / Cmd+P)"
          >
            <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span className="hidden xl:inline font-mono text-[11px] text-slate-400">Ctrl+P</span>
          </button>

          <button
            type="button"
            onClick={handleInstallPrompt}
            disabled={isCliBusy}
            className="hidden sm:inline-flex h-8 px-2.5 rounded border border-slate-800 bg-[#0f172a] hover:bg-slate-800 text-slate-200 text-xs font-medium items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
            title="Install Git repository or GitHub Gist dependency"
          >
            <PackagePlus className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span className="hidden xl:inline">Pull Git / Gist</span>
          </button>

          <button
            type="button"
            onClick={handleCheckProject}
            disabled={isCliBusy}
            className="hidden md:inline-flex h-8 px-2.5 rounded border border-slate-800 bg-[#0f172a] hover:bg-slate-800 text-slate-200 text-xs font-medium items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
            title="Run typelang check"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>Check</span>
          </button>

          <button
            type="button"
            onClick={handleFormatWorkspace}
            disabled={isCliBusy}
            className="hidden lg:inline-flex h-8 px-2.5 rounded border border-slate-800 bg-[#0f172a] hover:bg-slate-800 text-slate-300 text-xs font-medium items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
            title="Format all workspace .tl files"
          >
            <Wand2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
            <span>Format</span>
          </button>

          <button
            type="button"
            onClick={handleRunProject}
            disabled={isCliBusy}
            className="h-8 px-3 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
            title="Type-check, lower to Core/LLVM IR, and run (Ctrl+Enter)"
          >
            <Play className="w-3.5 h-3.5 fill-current shrink-0" />
            <span>Run Project</span>
          </button>
        </div>
      </header>

      {/* Main Workspace Area */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Explorer Sidebar */}
        {showSidebar && (
          <aside className="w-60 sm:w-64 shrink-0 h-full min-h-0 flex flex-col bg-[#0b1120]">
            {/* Explorer / Search / Packages Segmented Switcher */}
            <div className="h-9 px-1.5 bg-[#0b1120] border-b border-r border-slate-800 flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setSidebarTab('files')}
                className={`flex-1 h-7 rounded text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer transition ${
                  sidebarTab === 'files'
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Files className="w-3.5 h-3.5 shrink-0" />
                <span>Files</span>
              </button>
              <button
                type="button"
                onClick={openGlobalSearch}
                className={`flex-1 h-7 rounded text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer transition ${
                  sidebarTab === 'search'
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Search className="w-3.5 h-3.5 shrink-0" />
                <span>Search</span>
              </button>
              <button
                type="button"
                onClick={() => setSidebarTab('packages')}
                className={`flex-1 h-7 rounded text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer transition ${
                  sidebarTab === 'packages'
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Package className="w-3.5 h-3.5 shrink-0" />
                <span>Deps</span>
              </button>
            </div>

            <div className="flex-1 min-h-0">
              {sidebarTab === 'files' ? (
                <IdeFileTree
                  host={hostRef.current}
                  projectRoot={IDE_PROJECT_ROOT}
                  activeFile={activeFilePath}
                  diagnosticCountsByFile={diagnosticCountsByFile}
                  showCacheTree={showCacheTree}
                  onToggleCacheTree={() => setShowCacheTree(s => !s)}
                  onSelectFile={p => openFileInEditor(p)}
                  onCreateFile={handleCreateFile}
                  onCreateFolder={handleCreateFolder}
                  onRenamePath={handleRenamePath}
                  onDeletePath={handleDeletePath}
                />
              ) : sidebarTab === 'search' ? (
                <IdeSearchPanel
                  host={hostRef.current}
                  projectRoot={IDE_PROJECT_ROOT}
                  fsVersion={fsVersion}
                  focusTrigger={searchFocusTrigger}
                  onSelectMatch={(absPath, line, col) => openFileInEditor(absPath, line, col)}
                />
              ) : (
                <IdeDependenciesPanel
                  host={hostRef.current}
                  projectRoot={IDE_PROJECT_ROOT}
                  fsVersion={fsVersion}
                  isCliBusy={isCliBusy}
                  onInstallPrompt={handleInstallPrompt}
                  onUpdateDependency={handleUpdateDependency}
                  onRemoveDependency={handleRemoveDependency}
                  onOpenManifest={absPath => openFileInEditor(absPath)}
                />
              )}
            </div>

            {/* Sidebar Workspace Actions Footer */}
            <div className="p-2 border-t border-r border-slate-800 bg-[#0b1120] flex items-center justify-between gap-1 shrink-0">
              <div className="flex items-center gap-0.5 min-w-0">
                <button
                  type="button"
                  onClick={handleExportProjectZip}
                  className="h-7 px-2 rounded hover:bg-slate-800 text-slate-200 hover:text-white text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  title="Download entire project as a .zip archive"
                  aria-label="Download project as ZIP"
                >
                  {zipExported ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" />
                      <span className="text-emerald-400">Saved</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-3 h-3" />
                      <span>ZIP</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleExportProjectJson}
                  className="h-7 px-1.5 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 text-[11px] flex items-center cursor-pointer whitespace-nowrap"
                  title="Export workspace JSON"
                  aria-label="Export workspace JSON"
                >
                  <span>JSON</span>
                </button>
              </div>
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  onClick={handleResetStarters}
                  className="h-7 px-2 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 text-[11px] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  title="Restore built-in starter workspaces"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset</span>
                </button>
                {workspaces.length > 1 && (
                  <button
                    type="button"
                    onClick={handleDeleteWorkspace}
                    className="h-7 w-7 rounded hover:bg-slate-800 text-slate-500 hover:text-rose-400 flex items-center justify-center cursor-pointer"
                    title="Delete current saved workspace"
                    aria-label="Delete Workspace"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          </aside>
        )}

        {/* Center Column: Editor + Resizable Workbench */}
        <div ref={centerColumnRef} className="flex-1 min-w-0 min-h-0 flex flex-col bg-[#0f172a]">
          {/* Open File Tabs */}
          <div className="h-9 bg-[#0b1120] border-b border-slate-800 flex items-center overflow-x-auto no-scrollbar shrink-0">
            {openTabs.map(tabPath => {
              const label = tabPath.split('/').pop() || tabPath;
              const isActive = tabPath === activeFilePath;
              const fileDiags = diagnosticCountsByFile[tabPath];
              return (
                <div
                  key={tabPath}
                  onClick={() => openFileInEditor(tabPath)}
                  className={`group h-full px-3 flex items-center gap-2 border-r border-slate-800 text-xs cursor-pointer select-none whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'bg-[#0f172a] text-white border-t-2 border-t-sky-400'
                      : 'bg-[#0b1120] text-slate-400 hover:text-slate-200 hover:bg-slate-900'
                  }`}
                >
                  <span
                    className={
                      fileDiags && fileDiags.errors > 0
                        ? 'text-rose-300'
                        : fileDiags && fileDiags.warnings > 0
                          ? 'text-amber-300'
                          : ''
                    }
                  >
                    {label}
                  </span>
                  {fileDiags && fileDiags.errors > 0 && (
                    <span className="text-[10px] font-mono text-rose-400 tabular-nums">
                      {fileDiags.errors}
                    </span>
                  )}
                  {openTabs.length > 1 && (
                    <button
                      type="button"
                      onClick={e => handleCloseTab(tabPath, e)}
                      className="p-0.5 rounded hover:bg-slate-700 text-slate-500 hover:text-white cursor-pointer"
                      aria-label={`Close ${label}`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {/* Breadcrumb Strip */}
          <div className="h-7 px-3 bg-[#0f172a] border-b border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400 shrink-0">
            <div className="flex items-center gap-1 min-w-0 truncate">
              <span className="text-slate-500">{activeWorkspace.name}</span>
              {breadcrumbSegments.map((seg, i) => (
                <React.Fragment key={`${seg}_${i}`}>
                  <ChevronRight className="w-3 h-3 text-slate-600 shrink-0" />
                  <span className={i === breadcrumbSegments.length - 1 ? 'text-slate-200 font-medium' : 'text-slate-400'}>
                    {seg}
                  </span>
                </React.Fragment>
              ))}
            </div>
            <div className="hidden sm:block text-slate-500 font-mono text-[10px] whitespace-nowrap">
              {activeFilePath.includes('/vendor/') || activeFilePath.includes('/.typelang/')
                ? 'Vendored / Locked Package'
                : 'TypeLang LSP Active'}
            </div>
          </div>

          {/* Monaco Code Editor */}
          <div className="flex-1 min-h-0 relative">
            <IdeMonacoEditor
              filePath={activeFilePath}
              code={activeCode}
              asyncLspClient={workerClient}
              diagnostics={activeFileDiagnostics}
              revealTarget={revealTarget}
              onChange={handleEditorChange}
              onOpenFileAt={(targetPath, line, col) => openFileInEditor(targetPath, line, col)}
              onCursorChange={setCursorPos}
              onRunShortcut={handleRunProject}
              onSaveShortcut={() => persistCurrentHost()}
              onQuickOpenShortcut={() => setShowQuickOpen(true)}
              onGlobalSearchShortcut={openGlobalSearch}
              onApplyWorkspaceEdits={handleApplyWorkspaceEdits}
              onReferencesFound={(symbol, refs) => {
                setReferencesState({ symbol, refs });
                if (refs.some(r => r.filePath !== activeFilePath)) {
                  setWorkbenchTab('references');
                }
              }}
              onExternalDiagnosticsChange={(fp, markers) => {
                setExternalDiagnosticsByFile(prev => {
                  const prevList = prev[fp] || [];
                  if (
                    prevList.length === markers.length &&
                    prevList.every((p, i) => p.line === markers[i].line && p.col === markers[i].col && p.message === markers[i].message && p.severity === markers[i].severity)
                  ) {
                    return prev;
                  }
                  const next = { ...prev };
                  if (markers.length === 0) delete next[fp];
                  else next[fp] = markers;
                  return next;
                });
              }}
              onApplyQuickFix={handleApplyQuickFix}
            />
          </div>

          {/* Draggable Horizontal Splitter */}
          <div
            onMouseDown={() => setIsDraggingSplit(true)}
            className={`h-1.5 w-full bg-slate-900 border-t border-b border-slate-800 hover:bg-sky-500/40 cursor-row-resize shrink-0 transition-colors ${
              isDraggingSplit ? 'bg-sky-500/50' : ''
            }`}
            title="Drag to resize bottom workbench"
          />

          {/* Bottom Workbench: Terminal | Problems | Compiler IR | Preview */}
          <div
            style={{ height: `${workbenchHeightPx}px` }}
            className="shrink-0 flex flex-col bg-[#0b1120] min-h-[140px]"
          >
            {/* Workbench Tabs Header */}
            <div className="h-9 px-3 bg-[#0f172a] border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setWorkbenchTab('terminal')}
                  className={`h-7 px-2.5 rounded text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition ${
                    workbenchTab === 'terminal'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <TerminalIcon className="w-3.5 h-3.5 text-sky-400" />
                  <span>Terminal</span>
                </button>

                <button
                  type="button"
                  onClick={() => setWorkbenchTab('problems')}
                  className={`h-7 px-2.5 rounded text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition ${
                    workbenchTab === 'problems'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <AlertTriangle className={`w-3.5 h-3.5 ${errorCount > 0 ? 'text-rose-400' : 'text-slate-400'}`} />
                  <span>Problems</span>
                  {(errorCount > 0 || warningCount > 0) && (
                    <span className="font-mono text-[11px] tabular-nums text-slate-300">
                      ({errorCount + warningCount})
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setWorkbenchTab('references')}
                  className={`h-7 px-2.5 rounded text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition ${
                    workbenchTab === 'references'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <GitBranch className="w-3.5 h-3.5 text-sky-400" />
                  <span>References</span>
                  {referencesState && (
                    <span className="font-mono text-[11px] tabular-nums text-slate-300">
                      ({referencesState.refs.length})
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setWorkbenchTab('output')}
                  className={`h-7 px-2.5 rounded text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition ${
                    workbenchTab === 'output'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Cpu className="w-3.5 h-3.5 text-purple-400" />
                  <span>Compiler Output</span>
                </button>

                <button
                  type="button"
                  onClick={() => setWorkbenchTab('preview')}
                  className={`h-7 px-2.5 rounded text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition ${
                    workbenchTab === 'preview'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Live Preview</span>
                </button>
              </div>

              {watchConfig && workbenchTab === 'terminal' && (
                <button
                  type="button"
                  onClick={() => setWatchConfig(null)}
                  className="h-6 px-2 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 text-[11px] font-mono flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  <span>Stop Watch ({watchConfig.action})</span>
                </button>
              )}

              {workbenchTab === 'output' && (
                <div className="flex items-center gap-1">
                  {(['llvm', 'core', 'js'] as const).map(mode => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => {
                        setOutputIrMode(mode);
                        if ((mode === 'llvm' && !artifacts.llvmIr) || (mode === 'core' && !artifacts.coreIr) || (mode === 'js' && !artifacts.jsCode)) {
                          void runCliCommand(`typelang build --target ${mode}`);
                        }
                      }}
                      className={`h-6 px-2 rounded text-[11px] font-mono uppercase cursor-pointer whitespace-nowrap ${
                        outputIrMode === mode
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {mode === 'llvm' ? 'LLVM IR' : mode === 'core' ? 'Core IR' : 'JS'}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Active Workbench Panel Body */}
            <div className="flex-1 min-h-0 overflow-hidden">
              {workbenchTab === 'terminal' && (
                <IdeTerminal
                  entries={terminalEntries}
                  cwd={cwd}
                  host={hostRef.current}
                  isBusy={isCliBusy}
                  onExecute={runCliCommand}
                  onClear={() => setTerminalEntries([makeWelcomeBanner(activeWorkspace.name)])}
                  onOpenInstallPrompt={handleInstallPrompt}
                />
              )}

              {workbenchTab === 'problems' && (
                <div className="h-full overflow-y-auto p-3 space-y-1.5 font-mono text-xs bg-[#0b1120]">
                  {allDiagnostics.length === 0 ? (
                    <div className="flex items-center gap-2 text-emerald-400 py-4 px-2">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>No compiler errors or warnings detected in workspace.</span>
                    </div>
                  ) : (
                    allDiagnostics.map((item, idx) => {
                      const rel = item.filePath.replace(/^\/project\//, '');
                      const isErr = item.diagnostic.severity === 'error';
                      return (
                        <div
                          key={`${item.filePath}_${item.diagnostic.line}_${idx}`}
                          className="w-full text-left px-3 py-2 rounded bg-[#0f172a] hover:bg-slate-800/80 border border-slate-800 flex items-start justify-between gap-3"
                        >
                          <button
                            type="button"
                            onClick={() => openFileInEditor(item.filePath, item.diagnostic.line, item.diagnostic.col)}
                            className="min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <div className="flex items-center gap-2">
                              <span className={isErr ? 'text-rose-400 font-semibold' : 'text-amber-400 font-semibold'}>
                                {isErr ? 'ERROR' : 'WARN'}
                              </span>
                              <span className="text-sky-400">{rel}</span>
                              <span className="text-slate-500 tabular-nums">
                                :{item.diagnostic.line}:{item.diagnostic.col}
                              </span>
                            </div>
                            <div className="text-slate-200 mt-0.5 font-sans text-xs">
                              {item.diagnostic.message}
                            </div>
                          </button>
                          {item.diagnostic.quickFixes && item.diagnostic.quickFixes.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1 shrink-0 max-w-[260px] justify-end">
                              {item.diagnostic.quickFixes.slice(0, 2).map((fix, fIdx) => (
                                <button
                                  key={`${fIdx}_${fix.title}`}
                                  type="button"
                                  onClick={() => handleApplyQuickFix(item.filePath, fix)}
                                  className="px-2 py-1 rounded bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-500/40 text-indigo-300 text-[10px] font-sans whitespace-nowrap cursor-pointer"
                                  title={fix.title}
                                >
                                  {fix.title}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {workbenchTab === 'output' && (
                <div className="h-full overflow-auto p-3 bg-[#0b1120] font-mono text-xs text-slate-300">
                  {(() => {
                    const text =
                      outputIrMode === 'llvm'
                        ? artifacts.llvmIr
                        : outputIrMode === 'core'
                          ? artifacts.coreIr
                          : artifacts.jsCode;
                    if (!text) {
                      return (
                        <div className="text-slate-500 py-4">
                          Run the project or execute `typelang build --target {outputIrMode}` in Terminal to inspect compiled IR.
                        </div>
                      );
                    }
                    return <pre className="whitespace-pre leading-5">{text}</pre>;
                  })()}
                </div>
              )}

              {workbenchTab === 'references' && (
                <div className="h-full overflow-y-auto p-3 space-y-1.5 font-mono text-xs bg-[#0b1120]">
                  {!referencesState || referencesState.refs.length === 0 ? (
                    <div className="text-slate-500 py-4 px-2 font-sans text-xs">
                      Place your cursor on any symbol and press <span className="font-mono text-slate-300">Shift+F12</span> to find all references across the workspace.
                    </div>
                  ) : (
                    <>
                      <div className="px-2 pb-1 text-[11px] text-slate-400 font-sans">
                        References for <span className="font-mono text-sky-300 font-semibold">{referencesState.symbol}</span>{' '}
                        <span className="font-mono text-slate-500 tabular-nums">({referencesState.refs.length})</span>
                      </div>
                      {referencesState.refs.map((ref, idx) => {
                        const rel = ref.filePath.replace(/^\/project\//, '');
                        return (
                          <button
                            key={`${ref.filePath}:${ref.line}:${ref.startCol}:${idx}`}
                            type="button"
                            onClick={() => openFileInEditor(ref.filePath, ref.line, ref.startCol)}
                            className="w-full text-left px-3 py-1.5 rounded bg-[#0f172a] hover:bg-slate-800 border border-slate-800 flex items-center justify-between gap-3 cursor-pointer"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-sky-400 shrink-0">{rel}</span>
                              <span className="text-slate-500 tabular-nums shrink-0">:{ref.line}:{ref.startCol}</span>
                              {ref.isDeclaration && (
                                <span className="text-[10px] text-emerald-400 shrink-0">decl</span>
                              )}
                              <span className="text-slate-300 truncate">{ref.lineText}</span>
                            </div>
                          </button>
                        );
                      })}
                    </>
                  )}
                </div>
              )}

              {workbenchTab === 'preview' && (
                <div className="h-full overflow-hidden bg-slate-950">
                  <LiveAppPreview
                    jsCode={livePreviewJs}
                    isRunning={isCliBusy}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Clean Real Status Footer Strip */}
      <footer className="h-6 px-3 bg-[#0b1120] border-t border-slate-800 flex items-center justify-between gap-3 text-[11px] text-slate-400 shrink-0 tabular-nums">
        <div className="flex items-center gap-2.5 min-w-0 flex-1 overflow-hidden">
          <span className="text-slate-200 font-medium truncate shrink min-w-0">{activeWorkspace.name}</span>
          <span className="text-slate-500 truncate hidden xs:inline sm:inline">manifest: {projectMeta.manifestName}</span>
          <span className="hidden sm:inline-flex items-center gap-1 text-slate-400 shrink-0 whitespace-nowrap">
            <Lock className="w-3 h-3 text-amber-400" />
            <span>
              typelang.lock ({projectMeta.lockedPkgCount} locked)
            </span>
          </span>
        </div>

        <div className="flex items-center gap-3 shrink-0 font-mono whitespace-nowrap">
          <button
            type="button"
            onClick={() => setWorkbenchTab('problems')}
            className="flex items-center gap-2 hover:text-white cursor-pointer"
          >
            <span className={errorCount > 0 ? 'text-rose-400' : 'text-slate-400'}>
              {errorCount} errors
            </span>
            <span className={warningCount > 0 ? 'text-amber-400' : 'text-slate-500'}>
              {warningCount} warnings
            </span>
          </button>
          {cursorPos && (
            <span className="text-slate-400">
              Ln {cursorPos.line}, Col {cursorPos.col}
            </span>
          )}
        </div>
      </footer>

      {isDraggingSplit && <div className="fixed inset-0 cursor-row-resize z-50" />}

      <ConfirmationDialog
        isOpen={confirmState.isOpen}
        title={confirmState.title}
        message={confirmState.message}
        confirmLabel="Confirm"
        onConfirm={() => {
          confirmState.onConfirm();
          setConfirmState(prev => ({ ...prev, isOpen: false }));
        }}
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
        onConfirm={(val) => {
          promptState.onConfirm(val);
          setPromptState(prev => ({ ...prev, isOpen: false }));
        }}
        onCancel={() => setPromptState(prev => ({ ...prev, isOpen: false }))}
      />
      <IdeQuickOpenModal
        isOpen={showQuickOpen}
        projectRoot={IDE_PROJECT_ROOT}
        files={workspaceFiles}
        activeFile={activeFilePath}
        diagnosticCountsByFile={diagnosticCountsByFile}
        onSelect={absPath => openFileInEditor(absPath)}
        onClose={() => setShowQuickOpen(false)}
      />
    </div>
  );
};
