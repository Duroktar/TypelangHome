import React, { useState, useEffect } from 'react';
import { Play, Square, Sparkles, BookOpen, Share2, Download, Code2, Check, ChevronDown, Wand2, Boxes, FileCode, Cpu, RefreshCw } from 'lucide-react';
import { EXAMPLES, ExampleProgram } from '../lang/examples';
import { taskManager, TaskItem } from '../lang/taskManager';

interface HeaderProps {
  currentExampleId: string;
  onSelectExample: (ex: ExampleProgram) => void;
  onRun: () => void;
  onStop?: () => void;
  isExecuting: boolean;
  isRunning?: boolean;
  onOpenSpec: () => void;
  onOpenStdLib?: () => void;
  onOpenLLVMStudio?: () => void;
  onOpenVSCodeModal?: () => void;
  onOpenExtension?: () => void;
  onOpenTaskManager?: () => void;
  onFormat: () => void;
  onShare: () => void;
  onNew: () => void;
  onSave: () => void;
  onLoad: (file: File) => void;
  onTogglePreview: () => void;
  isPreviewOpen: boolean;
  copied: boolean;
  onBackToLanding?: () => void;
  onOpenIde?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  currentExampleId,
  onSelectExample,
  onRun,
  onStop,
  isExecuting,
  isRunning = false,
  onOpenSpec,
  onOpenStdLib,
  onOpenLLVMStudio,
  onOpenVSCodeModal,
  onOpenExtension,
  onOpenTaskManager,
  onFormat,
  onShare,
  onNew,
  onSave,
  onLoad,
  onTogglePreview,
  isPreviewOpen,
  copied,
  onBackToLanding,
  onOpenIde
}) => {
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [isProjectMenuOpen, setIsProjectMenuOpen] = React.useState(false);
  const [activeTaskCount, setActiveTaskCount] = useState<number>(0);

  useEffect(() => {
    const unsubscribe = taskManager.subscribe((tasks) => {
      setActiveTaskCount(tasks.filter(t => t.status === 'running').length);
    });
    return unsubscribe;
  }, []);

  const activeExample = EXAMPLES.find(ex => ex.id === currentExampleId);

  return (
    <header className="relative bg-slate-900 border-b border-slate-800 px-2 sm:px-3 h-12 text-slate-200 flex items-center justify-between gap-1.5 sm:gap-2 shadow-md z-50 w-full max-w-full shrink-0">
      {/* Brand */}
      <div className="flex items-center space-x-1.5 sm:space-x-2 shrink-0">
        {onBackToLanding && (
          <button
            onClick={onBackToLanding}
            className="h-9 w-9 sm:w-auto sm:h-8 sm:px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition text-xs font-bold flex items-center justify-center space-x-1 border border-slate-700 cursor-pointer whitespace-nowrap shrink-0"
            title="Return to Landing Page"
            aria-label="Return to Landing Page"
          >
            <span>←</span>
            <span className="hidden sm:inline">Home</span>
          </button>
        )}
        <div className="w-7 h-7 sm:w-8 sm:h-8 bg-gradient-to-br from-indigo-600 to-purple-700 rounded-lg sm:rounded-xl flex items-center justify-center shadow-lg shadow-indigo-500/20 shrink-0">
          <Code2 className="w-4 h-4 text-white" />
        </div>
        <h1 className="hidden sm:block text-sm font-black tracking-tight text-white uppercase italic whitespace-nowrap">
          TypeLang
        </h1>
      </div>

      {/* Center Section: Examples & Project Menu */}
      <div className="flex items-center space-x-1 sm:space-x-1.5 flex-1 min-w-0 max-w-md lg:max-w-lg">
        <div className="relative shrink-0">
          <button
            onClick={() => setIsProjectMenuOpen(!isProjectMenuOpen)}
            className="flex items-center justify-center space-x-1 px-2 sm:px-2.5 h-9 sm:h-8 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg border border-slate-700 transition-all text-xs font-bold uppercase tracking-wider cursor-pointer whitespace-nowrap"
            title="Project Menu & Tools"
            aria-label="Project Menu & Tools"
          >
            <Sparkles className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
            <span className="hidden md:inline text-[11px]">Project</span>
            <ChevronDown className={`w-3 h-3 text-slate-400 transition-transform ${isProjectMenuOpen ? 'rotate-180' : ''}`} />
          </button>

          {isProjectMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-10"
                onClick={() => setIsProjectMenuOpen(false)}
              />
              <div className="absolute top-full left-0 mt-1.5 w-56 bg-slate-900 border border-slate-800 rounded-xl shadow-2xl z-20 overflow-hidden">
                <button
                  onClick={() => { onNew(); setIsProjectMenuOpen(false); }}
                  className="w-full flex items-center space-x-3 px-3.5 py-2.5 hover:bg-slate-800 text-slate-300 hover:text-white transition-colors text-xs font-semibold cursor-pointer"
                >
                  <Sparkles className="w-4 h-4 text-indigo-400" />
                  <span>New Project</span>
                </button>
                <button
                  onClick={() => { onSave(); setIsProjectMenuOpen(false); }}
                  className="w-full flex items-center space-x-3 px-3.5 py-2.5 hover:bg-slate-800 text-slate-300 hover:text-white transition-colors text-xs font-semibold border-t border-slate-800/50 cursor-pointer"
                >
                  <Download className="w-4 h-4 text-emerald-400" />
                  <span>Export File (.tl.json)</span>
                </button>
                <button
                  onClick={() => { fileInputRef.current?.click(); setIsProjectMenuOpen(false); }}
                  className="w-full flex items-center space-x-3 px-3.5 py-2.5 hover:bg-slate-800 text-slate-300 hover:text-white transition-colors text-xs font-semibold border-t border-slate-800/50 cursor-pointer"
                >
                  <Download className="w-4 h-4 text-amber-400 rotate-180" />
                  <span>Import File (.tl / .json)</span>
                </button>
                <button
                  onClick={() => { onShare(); setIsProjectMenuOpen(false); }}
                  className="w-full sm:hidden flex items-center space-x-3 px-3.5 py-2.5 hover:bg-slate-800 text-slate-300 hover:text-white transition-colors text-xs font-semibold border-t border-slate-800/50 cursor-pointer"
                >
                  {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Share2 className="w-4 h-4 text-slate-400" />}
                  <span>{copied ? 'Copied Code' : 'Copy Code'}</span>
                </button>
                {onOpenExtension && (
                  <button
                    onClick={() => { onOpenExtension(); setIsProjectMenuOpen(false); }}
                    className="w-full flex items-center space-x-3 px-3.5 py-2.5 hover:bg-slate-800 text-indigo-300 hover:text-white transition-colors text-xs font-semibold border-t border-slate-800/50 cursor-pointer"
                    title="Download the packaged VS Code extension (.vsix)"
                  >
                    <Download className="w-4 h-4 text-indigo-400" />
                    <span>VS Code Extension (.vsix)</span>
                  </button>
                )}
                <button
                  onClick={() => { onOpenVSCodeModal?.(); setIsProjectMenuOpen(false); }}
                  className="w-full flex items-center space-x-3 px-3.5 py-2.5 hover:bg-slate-800 text-sky-300 hover:text-white transition-colors text-xs font-semibold border-t border-slate-800/50 cursor-pointer"
                  title="Export typelang.tmLanguage.json for VS Code"
                >
                  <FileCode className="w-4 h-4 text-sky-400" />
                  <span>VS Code Syntax (.json)</span>
                </button>
                {onOpenLLVMStudio && (
                  <button
                    onClick={() => { onOpenLLVMStudio(); setIsProjectMenuOpen(false); }}
                    className="w-full flex items-center space-x-3 px-3.5 py-2.5 hover:bg-slate-800 text-purple-300 hover:text-white transition-colors text-xs font-semibold border-t border-slate-800/50 cursor-pointer"
                  >
                    <Boxes className="w-4 h-4 text-purple-400" />
                    <span>LLVM & Core Studio</span>
                  </button>
                )}
                {onOpenTaskManager && (
                  <button
                    onClick={() => { onOpenTaskManager(); setIsProjectMenuOpen(false); }}
                    className="w-full sm:hidden flex items-center justify-between px-3.5 py-2.5 hover:bg-slate-800 text-slate-300 hover:text-white transition-colors text-xs font-semibold border-t border-slate-800/50 cursor-pointer"
                  >
                    <span className="flex items-center space-x-3">
                      <Cpu className="w-4 h-4 text-indigo-400" />
                      <span>Worker Tasks</span>
                    </span>
                    {activeTaskCount > 0 && (
                      <span className="text-[10px] font-mono text-indigo-300 tabular-nums">{activeTaskCount}</span>
                    )}
                  </button>
                )}
                <div className="border-t border-slate-800/50 p-1.5 bg-slate-950/50 space-y-1">
                  {onOpenStdLib && (
                    <button
                      onClick={() => { onOpenStdLib(); setIsProjectMenuOpen(false); }}
                      className="w-full flex items-center space-x-2.5 px-3 py-2 hover:bg-slate-800 text-emerald-300 hover:text-white rounded-lg transition-colors text-[10px] font-bold uppercase tracking-widest cursor-pointer"
                    >
                      <BookOpen className="w-3.5 h-3.5 text-emerald-400" />
                      <span>StdLib Explorer</span>
                    </button>
                  )}
                  <button
                    onClick={() => { onFormat(); setIsProjectMenuOpen(false); }}
                    className="w-full flex items-center space-x-2.5 px-3 py-2 hover:bg-slate-800 text-slate-400 hover:text-white rounded-lg transition-colors text-[10px] font-bold uppercase tracking-widest cursor-pointer"
                  >
                    <Wand2 className="w-3.5 h-3.5 text-indigo-400" />
                    <span>Auto-Format</span>
                  </button>
                  <button
                    onClick={() => { onOpenSpec(); setIsProjectMenuOpen(false); }}
                    className="w-full flex items-center space-x-2.5 px-3 py-2 hover:bg-slate-800 text-slate-400 hover:text-white rounded-lg transition-colors text-[10px] font-bold uppercase tracking-widest cursor-pointer"
                  >
                    <BookOpen className="w-3.5 h-3.5 text-amber-400" />
                    <span>Language Spec</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </div>

        <select
          value={currentExampleId || ''}
          onChange={e => {
            const ex = EXAMPLES.find(ex => ex.id === e.target.value);
            if (ex) onSelectExample(ex);
          }}
          className="flex-1 min-w-0 w-full bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium h-9 sm:h-8 py-1 px-2 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500 cursor-pointer truncate"
          title={activeExample ? `${activeExample.name}: ${activeExample.description}` : 'Load Example Program'}
          aria-label="Load Example Program"
        >
          <option value="">Load Example...</option>
          {EXAMPLES.map(ex => (
            <option key={ex.id} value={ex.id}>
              {ex.name}
            </option>
          ))}
        </select>

        <input
          type="file"
          ref={fileInputRef}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onLoad(file);
          }}
          className="hidden"
          accept=".json,.tl"
        />
      </div>

      {/* Action Controls */}
      <div className="flex items-center space-x-1 sm:space-x-1.5 shrink-0">
        {onOpenTaskManager && (
          <button
            onClick={onOpenTaskManager}
            className={`hidden sm:flex relative items-center justify-center space-x-1 h-8 px-2.5 rounded-lg border transition-all cursor-pointer text-xs font-semibold whitespace-nowrap shrink-0 ${
              activeTaskCount > 0
                ? 'bg-indigo-950/60 border-indigo-500/50 text-indigo-300'
                : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700 hover:text-white'
            }`}
            title="Open Web Worker Task Manager"
          >
            {activeTaskCount > 0 ? (
              <RefreshCw className="w-3.5 h-3.5 text-indigo-400 animate-spin shrink-0" />
            ) : (
              <Cpu className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
            )}
            <span className="hidden md:inline text-[11px]">Tasks</span>
            {activeTaskCount > 0 && (
              <span className="ml-1 text-[10px] font-mono font-bold text-indigo-200 tabular-nums">
                {activeTaskCount}
              </span>
            )}
          </button>
        )}

        {onOpenIde && (
          <button
            onClick={onOpenIde}
            className="hidden sm:flex items-center justify-center space-x-1 px-2.5 h-8 rounded-lg border border-sky-500/30 bg-sky-950/40 hover:bg-sky-900/60 text-sky-300 hover:text-white transition-all cursor-pointer text-xs font-semibold whitespace-nowrap shrink-0"
            title="Switch to Full TypeLang IDE Workspace"
          >
            <FileCode className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span className="hidden lg:inline text-[11px]">IDE Workspace</span>
          </button>
        )}

        {onOpenLLVMStudio && (
          <button
            onClick={onOpenLLVMStudio}
            className="hidden sm:flex items-center justify-center space-x-1 px-2.5 h-8 rounded-lg border border-purple-500/30 bg-purple-950/40 hover:bg-purple-900/60 text-purple-300 hover:text-white transition-all cursor-pointer text-xs font-semibold whitespace-nowrap shrink-0"
            title="Open LLVM & Core Studio"
          >
            <Boxes className="w-3.5 h-3.5 text-purple-400 shrink-0" />
            <span className="hidden lg:inline text-[11px]">LLVM Studio</span>
          </button>
        )}

        <button
          onClick={onTogglePreview}
          className={`hidden md:flex items-center justify-center space-x-1 h-8 px-2.5 rounded-lg border transition-all cursor-pointer whitespace-nowrap shrink-0 text-xs font-semibold ${
            isPreviewOpen
              ? 'bg-emerald-600 border-emerald-500 text-white shadow-lg shadow-emerald-600/20'
              : 'bg-slate-800 border-slate-700 text-slate-300 hover:text-white hover:bg-slate-700'
          }`}
          title={isPreviewOpen ? 'Close Live App Preview' : 'Open Live App Preview'}
        >
          <Play className="w-3.5 h-3.5" />
          <span className="hidden xl:inline text-[11px]">Preview</span>
        </button>

        <button
          onClick={onRun}
          disabled={isExecuting}
          className="flex items-center justify-center space-x-1 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white font-bold text-xs px-3 sm:px-3.5 h-9 sm:h-8 rounded-lg shadow-md shadow-indigo-600/20 transition-all cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          title="Run Code (Ctrl+Enter)"
        >
          <Play className="w-3.5 h-3.5 fill-current shrink-0" />
          <span className="uppercase tracking-wider text-[11px]">{isExecuting ? '...' : 'Run'}</span>
        </button>

        <button
          onClick={onStop}
          className={`flex items-center justify-center space-x-1 font-bold text-xs px-2.5 sm:px-3 h-9 sm:h-8 rounded-lg transition-all cursor-pointer whitespace-nowrap shrink-0 ${
            isRunning || isExecuting
              ? 'bg-rose-600 hover:bg-rose-500 text-white shadow-md shadow-rose-600/30 border border-rose-500'
              : 'bg-slate-800 hover:bg-rose-950/60 hover:text-rose-300 hover:border-rose-500/50 text-slate-400 border border-slate-700'
          }`}
          title="Stop Execution & Terminate All Running Code/Audio (Escape)"
          aria-label="Stop Execution"
        >
          <Square className="w-3.5 h-3.5 fill-current shrink-0 text-rose-400" />
          <span className="hidden sm:inline uppercase tracking-wider text-[11px]">Stop</span>
        </button>

        <button
          onClick={onShare}
          className="hidden sm:flex w-8 h-8 items-center justify-center bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg border border-slate-700 transition-colors cursor-pointer shrink-0"
          title="Copy Code"
          aria-label="Copy Code"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Share2 className="w-3.5 h-3.5" />}
        </button>
      </div>
    </header>
  );
};
