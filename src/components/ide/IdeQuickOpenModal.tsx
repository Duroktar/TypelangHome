import React, { useState, useEffect, useRef, useMemo } from 'react';
import { FileCode, Search, X } from 'lucide-react';

interface IdeQuickOpenModalProps {
  isOpen: boolean;
  projectRoot: string;
  files: string[];
  activeFile: string;
  diagnosticCountsByFile: Record<string, { errors: number; warnings: number }>;
  onSelect: (absPath: string) => void;
  onClose: () => void;
}

function fuzzyScore(query: string, relPath: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const target = relPath.toLowerCase();
  const slashIdx = target.lastIndexOf('/');
  const baseName = slashIdx >= 0 ? target.slice(slashIdx + 1) : target;

  if (baseName === q) return 1000;
  if (baseName.startsWith(q)) return 800 - baseName.length;
  const baseIdx = baseName.indexOf(q);
  if (baseIdx >= 0) return 600 - baseIdx - baseName.length * 0.1;
  const pathIdx = target.indexOf(q);
  if (pathIdx >= 0) return 400 - pathIdx * 0.5 - target.length * 0.1;

  // Subsequence match
  let qi = 0;
  let score = 100;
  let lastMatch = -1;
  for (let ti = 0; ti < target.length && qi < q.length; ti++) {
    if (target[ti] === q[qi]) {
      if (lastMatch === ti - 1) score += 8;
      if (ti === 0 || target[ti - 1] === '/' || target[ti - 1] === '_' || target[ti - 1] === '-') {
        score += 10;
      }
      lastMatch = ti;
      qi++;
    }
  }
  if (qi < q.length) return -1;
  return score - target.length * 0.1;
}

export const IdeQuickOpenModal: React.FC<IdeQuickOpenModalProps> = ({
  isOpen,
  projectRoot,
  files,
  activeFile,
  diagnosticCountsByFile,
  onSelect,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setQuery('');
    setSelectedIndex(0);
    const timer = setTimeout(() => inputRef.current?.focus(), 10);
    return () => clearTimeout(timer);
  }, [isOpen]);

  const ranked = useMemo(() => {
    const prefix = projectRoot.endsWith('/') ? projectRoot : `${projectRoot}/`;
    const items = files
      .filter(f => !f.includes('/.typelang/'))
      .map(absPath => {
        const rel = absPath.startsWith(prefix) ? absPath.slice(prefix.length) : absPath;
        const slashIdx = rel.lastIndexOf('/');
        const baseName = slashIdx >= 0 ? rel.slice(slashIdx + 1) : rel;
        const dirPath = slashIdx >= 0 ? rel.slice(0, slashIdx) : '';
        const score = query.trim()
          ? fuzzyScore(query.trim(), rel)
          : absPath === activeFile
            ? 2
            : 1;
        return { absPath, rel, baseName, dirPath, score };
      })
      .filter(item => item.score >= 0);

    items.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.rel.localeCompare(b.rel);
    });
    return items.slice(0, 60);
  }, [files, projectRoot, query, activeFile]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!isOpen || !listRef.current) return;
    const row = listRef.current.querySelector<HTMLButtonElement>(`[data-idx="${selectedIndex}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, isOpen]);

  if (!isOpen) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex(i => (ranked.length === 0 ? 0 : (i + 1) % ranked.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex(i => (ranked.length === 0 ? 0 : (i - 1 + ranked.length) % ranked.length));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = ranked[selectedIndex];
      if (target) {
        onSelect(target.absPath);
        onClose();
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-20 px-4 bg-slate-950/75"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Quick Open File"
    >
      <div className="w-full max-w-lg rounded-md bg-[#0f172a] border border-slate-700 shadow-2xl overflow-hidden flex flex-col max-h-[65vh]">
        <div className="flex items-center gap-2 px-3 py-2.5 border-b border-slate-800 bg-[#0b1120]">
          <Search className="w-4 h-4 text-sky-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Type file name to open (e.g. main.tl, math, typelang.jsonc)..."
            className="flex-1 bg-transparent text-sm text-slate-100 placeholder-slate-500 focus:outline-none font-mono"
            spellCheck={false}
          />
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 cursor-pointer"
            aria-label="Close Quick Open"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div ref={listRef} className="flex-1 overflow-y-auto py-1">
          {ranked.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-slate-500 font-mono">
              No workspace files match "{query}".
            </div>
          ) : (
            ranked.map((item, idx) => {
              const isSelected = idx === selectedIndex;
              const counts = diagnosticCountsByFile[item.absPath];
              return (
                <button
                  key={item.absPath}
                  data-idx={idx}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => {
                    onSelect(item.absPath);
                    onClose();
                  }}
                  className={`w-full px-3 py-2 text-left flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                    isSelected ? 'bg-slate-800 text-white' : 'text-slate-300 hover:bg-slate-800/60'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <FileCode
                      className={`w-3.5 h-3.5 shrink-0 ${
                        item.baseName.endsWith('.tl') ? 'text-sky-400' : 'text-slate-400'
                      }`}
                    />
                    <span className="text-xs font-medium truncate">{item.baseName}</span>
                    {item.dirPath && (
                      <span className="text-[11px] font-mono text-slate-500 truncate">
                        {item.dirPath}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono tabular-nums">
                    {counts && counts.errors > 0 && (
                      <span className="text-rose-400">{counts.errors}E</span>
                    )}
                    {counts && counts.warnings > 0 && (
                      <span className="text-amber-400">{counts.warnings}W</span>
                    )}
                    {item.absPath === activeFile && (
                      <span className="text-slate-500 text-[10px]">open</span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="px-3 py-1.5 border-t border-slate-800 bg-[#0b1120] flex items-center justify-between text-[10px] font-mono text-slate-500">
          <span>↑↓ Navigate · Enter Open · Esc Close</span>
          <span className="tabular-nums">{ranked.length} files</span>
        </div>
      </div>
    </div>
  );
};
