import React, { useState, useMemo } from 'react';
import {
  ChevronRight,
  ChevronDown,
  Folder,
  FolderOpen,
  FileCode2,
  FileJson,
  FileText,
  Lock,
  Plus,
  FolderPlus,
  Edit3,
  Trash2,
} from 'lucide-react';
import { VirtualSystemHost } from '../../lang/vfs';

interface IdeFileTreeProps {
  host: VirtualSystemHost;
  projectRoot: string;
  activeFile: string;
  diagnosticCountsByFile: Record<string, { errors: number; warnings: number }>;
  showCacheTree: boolean;
  onToggleCacheTree: () => void;
  onSelectFile: (absPath: string) => void;
  onCreateFile: (parentDir: string) => void;
  onCreateFolder: (parentDir: string) => void;
  onRenamePath: (absPath: string) => void;
  onDeletePath: (absPath: string) => void;
}

interface TreeNode {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  children?: TreeNode[];
}

function buildTree(host: VirtualSystemHost, dirPath: string): TreeNode[] {
  const entries = host.listDir(dirPath);
  return entries.map(entry => {
    if (entry.kind === 'dir') {
      return {
        name: entry.name,
        path: entry.path,
        kind: 'dir',
        children: buildTree(host, entry.path),
      };
    }
    return {
      name: entry.name,
      path: entry.path,
      kind: 'file',
    };
  });
}

function getFileIcon(name: string) {
  const lower = name.toLowerCase();
  if (lower === 'typelang.lock') return <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />;
  if (lower.endsWith('.jsonc') || lower.endsWith('.json')) {
    return <FileJson className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
  }
  if (lower.endsWith('.tl') || lower.endsWith('.typelang')) {
    return <FileCode2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />;
  }
  return <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />;
}

export const IdeFileTree: React.FC<IdeFileTreeProps> = ({
  host,
  projectRoot,
  activeFile,
  diagnosticCountsByFile,
  showCacheTree,
  onToggleCacheTree,
  onSelectFile,
  onCreateFile,
  onCreateFolder,
  onRenamePath,
  onDeletePath,
}) => {
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(
    () =>
      new Set([
        projectRoot,
        `${projectRoot}/src`,
        `${projectRoot}/src/crypto`,
        `${projectRoot}/src/math`,
        `${projectRoot}/vendor`,
        '/.typelang',
        '/.typelang/cache',
        '/.typelang/cache/git',
      ])
  );

  const projectTree = useMemo(() => buildTree(host, projectRoot), [host, projectRoot]);
  const cacheTree = useMemo(
    () => (showCacheTree && host.isDirectory('/.typelang/cache/git') ? buildTree(host, '/.typelang/cache/git') : []),
    [host, showCacheTree]
  );

  const toggleDir = (dirPath: string) => {
    setExpandedDirs(prev => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const renderNodes = (nodes: TreeNode[], depth: number, readOnlySubtree = false): React.ReactNode => {
    return nodes.map(node => {
      const isExpanded = expandedDirs.has(node.path);
      const isSelected = activeFile === node.path;
      const diagSummary = diagnosticCountsByFile[node.path];
      const padLeft = 10 + depth * 12;

      if (node.kind === 'dir') {
        return (
          <div key={node.path}>
            <div
              onClick={() => toggleDir(node.path)}
              style={{ paddingLeft: `${padLeft}px` }}
              className="group flex items-center justify-between pr-2 h-7 text-xs text-slate-300 hover:bg-slate-800/70 hover:text-white cursor-pointer select-none"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                {isExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                )}
                {isExpanded ? (
                  <FolderOpen className="w-3.5 h-3.5 text-sky-400/90 shrink-0" />
                ) : (
                  <Folder className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                )}
                <span className="truncate font-medium">{node.name}</span>
              </div>

              {!readOnlySubtree && (
                <div
                  className="hidden group-hover:flex items-center gap-0.5 shrink-0"
                  onClick={e => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => onCreateFile(node.path)}
                    className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-white cursor-pointer"
                    title="New File Inside Folder"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeletePath(node.path)}
                    className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-rose-400 cursor-pointer"
                    title="Delete Folder"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              )}
            </div>
            {isExpanded && node.children && renderNodes(node.children, depth + 1, readOnlySubtree)}
          </div>
        );
      }

      return (
        <div
          key={node.path}
          onClick={() => onSelectFile(node.path)}
          style={{ paddingLeft: `${padLeft + 14}px` }}
          className={`group flex items-center justify-between pr-2 h-7 text-xs cursor-pointer select-none ${
            isSelected
              ? 'bg-sky-500/15 text-white font-medium'
              : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            {getFileIcon(node.name)}
            <span
              className={`truncate ${
                diagSummary && diagSummary.errors > 0
                  ? 'text-rose-300'
                  : diagSummary && diagSummary.warnings > 0
                    ? 'text-amber-300'
                    : ''
              }`}
            >
              {node.name}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {diagSummary && diagSummary.errors > 0 && (
              <span className="text-[10px] font-mono font-semibold text-rose-400 tabular-nums">
                {diagSummary.errors}
              </span>
            )}
            {!readOnlySubtree && (
              <div
                className="hidden group-hover:flex items-center gap-0.5"
                onClick={e => e.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={() => onRenamePath(node.path)}
                  className="p-0.5 rounded hover:bg-slate-700 text-slate-400 hover:text-white cursor-pointer"
                  title="Rename File"
                >
                  <Edit3 className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => onDeletePath(node.path)}
                  className="p-0.5 rounded hover:bg-slate-700 text-slate-400 hover:text-rose-400 cursor-pointer"
                  title="Delete File"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>
        </div>
      );
    });
  };

  return (
    <div className="flex flex-col h-full bg-[#0b1120] border-r border-slate-800 select-none">
      {/* Explorer Header */}
      <div className="h-9 px-3 border-b border-slate-800 flex items-center justify-between shrink-0">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Explorer
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onCreateFile(projectRoot)}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white transition cursor-pointer"
            title="New File in Workspace"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onCreateFolder(projectRoot)}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white transition cursor-pointer"
            title="New Folder"
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Scrollable File Tree */}
      <div className="flex-1 min-h-0 overflow-y-auto py-1">
        {renderNodes(projectTree, 0)}

        {/* Global Cache Section */}
        <div className="mt-2 pt-2 border-t border-slate-800/80">
          <button
            type="button"
            onClick={onToggleCacheTree}
            className="w-full px-3 h-7 flex items-center justify-between text-[11px] text-slate-400 hover:text-slate-200 hover:bg-slate-800/40 cursor-pointer"
          >
            <span className="flex items-center gap-1.5 font-medium uppercase tracking-wider">
              {showCacheTree ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              <span>Global Git Cache</span>
            </span>
          </button>
          {showCacheTree && (
            <div className="pb-2">
              {cacheTree.length > 0 ? (
                renderNodes(cacheTree, 1, true)
              ) : (
                <div className="px-4 py-1.5 text-[11px] text-slate-500">
                  No cached packages yet.
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
