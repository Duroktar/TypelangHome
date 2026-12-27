import React, { useState, useEffect, useRef, useMemo } from 'react';
import { ChevronDown, ChevronRight, FileCode, Search, X } from 'lucide-react';
import { VirtualSystemHost } from '../../lang/vfs';

interface SearchMatch {
  line: number;
  col: number;
  matchLength: number;
  lineText: string;
}

interface FileSearchGroup {
  absPath: string;
  relPath: string;
  matches: SearchMatch[];
}

interface IdeSearchPanelProps {
  host: VirtualSystemHost;
  projectRoot: string;
  fsVersion: number;
  focusTrigger: number;
  onSelectMatch: (absPath: string, line: number, col: number) => void;
}

const MAX_TOTAL_MATCHES = 400;

function escapeRegexLiteral(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const IdeSearchPanel: React.FC<IdeSearchPanelProps> = ({
  host,
  projectRoot,
  fsVersion,
  focusTrigger,
  onSelectMatch,
}) => {
  const [query, setQuery] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [includeVendor, setIncludeVendor] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (focusTrigger > 0) {
      const timer = setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 15);
      return () => clearTimeout(timer);
    }
  }, [focusTrigger]);

  const { groups, totalMatches, truncated, regexError } = useMemo(() => {
    const trimmed = query;
    if (!trimmed) {
      return { groups: [] as FileSearchGroup[], totalMatches: 0, truncated: false, regexError: null as string | null };
    }

    let regex: RegExp;
    try {
      let source = useRegex ? trimmed : escapeRegexLiteral(trimmed);
      if (wholeWord) {
        source = `\\b(?:${source})\\b`;
      }
      regex = new RegExp(source, matchCase ? 'g' : 'gi');
    } catch (err: any) {
      return {
        groups: [] as FileSearchGroup[],
        totalMatches: 0,
        truncated: false,
        regexError: err?.message || 'Invalid regular expression',
      };
    }

    const prefix = projectRoot.endsWith('/') ? projectRoot : `${projectRoot}/`;
    const allFiles = host
      .listFiles(projectRoot)
      .filter(f => !f.includes('/.typelang/'))
      .filter(f => includeVendor || !f.includes('/vendor/'))
      .sort((a, b) => a.localeCompare(b));

    const resultGroups: FileSearchGroup[] = [];
    let count = 0;
    let isTruncated = false;

    for (const absPath of allFiles) {
      if (count >= MAX_TOTAL_MATCHES) {
        isTruncated = true;
        break;
      }
      const content = host.readFile(absPath);
      if (!content) continue;
      const lines = content.split('\n');
      const fileMatches: SearchMatch[] = [];

      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i];
        regex.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = regex.exec(lineText)) !== null) {
          if (m[0].length === 0) {
            regex.lastIndex++;
            continue;
          }
          fileMatches.push({
            line: i + 1,
            col: m.index + 1,
            matchLength: m[0].length,
            lineText,
          });
          count++;
          if (count >= MAX_TOTAL_MATCHES) {
            isTruncated = true;
            break;
          }
        }
        if (isTruncated) break;
      }

      if (fileMatches.length > 0) {
        resultGroups.push({
          absPath,
          relPath: absPath.startsWith(prefix) ? absPath.slice(prefix.length) : absPath,
          matches: fileMatches,
        });
      }
    }

    return { groups: resultGroups, totalMatches: count, truncated: isTruncated, regexError: null };
  }, [host, projectRoot, fsVersion, query, matchCase, wholeWord, useRegex, includeVendor]);

  const toggleCollapse = (absPath: string) => {
    setCollapsed(prev => ({ ...prev, [absPath]: !prev[absPath] }));
  };

  const renderHighlightedLine = (m: SearchMatch) => {
    const startIdx = Math.max(0, m.col - 1);
    const endIdx = Math.min(m.lineText.length, startIdx + m.matchLength);
    // Keep snippet centered around match when line is long
    const viewStart = startIdx > 28 ? startIdx - 18 : 0;
    const viewEnd = Math.min(m.lineText.length, Math.max(endIdx + 36, viewStart + 80));
    const prefix = (viewStart > 0 ? '…' : '') + m.lineText.slice(viewStart, startIdx);
    const hit = m.lineText.slice(startIdx, endIdx);
    const suffix = m.lineText.slice(endIdx, viewEnd) + (viewEnd < m.lineText.length ? '…' : '');
    return (
      <span className="truncate font-mono text-[11px]">
        <span className="text-slate-400">{prefix}</span>
        <span className="bg-sky-500/30 text-sky-200 rounded-[2px] px-0.5">{hit}</span>
        <span className="text-slate-400">{suffix}</span>
      </span>
    );
  };

  return (
    <div className="h-full flex flex-col bg-[#0b1120] border-r border-slate-800 select-none">
      {/* Search Controls */}
      <div className="p-2.5 border-b border-slate-800 space-y-2 shrink-0">
        <div className="flex items-center gap-1 bg-[#0f172a] border border-slate-800 focus-within:border-sky-500 rounded px-2 h-8">
          <Search className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search across files..."
            className="flex-1 min-w-0 bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none font-mono"
            spellCheck={false}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="p-0.5 text-slate-500 hover:text-slate-200 cursor-pointer"
              aria-label="Clear search query"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-1">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setMatchCase(v => !v)}
              title="Match Case"
              className={`h-6 px-1.5 rounded text-[11px] font-mono border cursor-pointer ${
                matchCase
                  ? 'bg-sky-500/20 border-sky-500/50 text-sky-300'
                  : 'bg-[#0f172a] border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              Aa
            </button>
            <button
              type="button"
              onClick={() => setWholeWord(v => !v)}
              title="Match Whole Word"
              className={`h-6 px-1.5 rounded text-[11px] font-mono border cursor-pointer ${
                wholeWord
                  ? 'bg-sky-500/20 border-sky-500/50 text-sky-300'
                  : 'bg-[#0f172a] border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              ab
            </button>
            <button
              type="button"
              onClick={() => setUseRegex(v => !v)}
              title="Use Regular Expression"
              className={`h-6 px-1.5 rounded text-[11px] font-mono border cursor-pointer ${
                useRegex
                  ? 'bg-sky-500/20 border-sky-500/50 text-sky-300'
                  : 'bg-[#0f172a] border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              .*
            </button>
          </div>
          <button
            type="button"
            onClick={() => setIncludeVendor(v => !v)}
            title="Include vendored dependencies in search"
            className={`h-6 px-1.5 rounded text-[10px] font-mono border cursor-pointer ${
              includeVendor
                ? 'bg-indigo-500/20 border-indigo-500/50 text-indigo-300'
                : 'bg-[#0f172a] border-slate-800 text-slate-500 hover:text-slate-300'
            }`}
          >
            vendor/
          </button>
        </div>

        {regexError ? (
          <div className="text-[11px] text-rose-400 font-mono truncate" title={regexError}>
            {regexError}
          </div>
        ) : query ? (
          <div className="text-[10px] font-mono text-slate-500 tabular-nums">
            {totalMatches}
            {truncated ? '+' : ''} result{totalMatches === 1 ? '' : 's'} in {groups.length} file{groups.length === 1 ? '' : 's'}
          </div>
        ) : null}
      </div>

      {/* Results List */}
      <div className="flex-1 overflow-y-auto py-1">
        {!query ? (
          <div className="px-3 py-4 text-xs text-slate-500">
            Search symbols, imports, or literals across workspace files. Press <span className="font-mono text-slate-400">Ctrl+Shift+F</span> anytime.
          </div>
        ) : groups.length === 0 && !regexError ? (
          <div className="px-3 py-4 text-xs text-slate-500 font-mono">
            No results found for "{query}".
          </div>
        ) : (
          groups.map(group => {
            const isClosed = Boolean(collapsed[group.absPath]);
            return (
              <div key={group.absPath} className="mb-1">
                <button
                  type="button"
                  onClick={() => toggleCollapse(group.absPath)}
                  className="w-full px-2 py-1 flex items-center justify-between gap-2 hover:bg-slate-800/70 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-1 min-w-0">
                    {isClosed ? (
                      <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    )}
                    <FileCode className="w-3 h-3 text-sky-400 shrink-0" />
                    <span className="text-xs text-slate-200 truncate">{group.relPath}</span>
                  </div>
                  <span className="text-[10px] font-mono text-slate-500 tabular-nums shrink-0">
                    {group.matches.length}
                  </span>
                </button>
                {!isClosed && (
                  <div className="pl-5 pr-1 space-y-0.5">
                    {group.matches.map((m, idx) => (
                      <button
                        key={`${group.absPath}:${m.line}:${m.col}:${idx}`}
                        type="button"
                        onClick={() => onSelectMatch(group.absPath, m.line, m.col)}
                        className="w-full px-1.5 py-0.5 rounded hover:bg-slate-800 text-left flex items-center gap-2 cursor-pointer"
                      >
                        <span className="text-[10px] font-mono text-slate-500 tabular-nums w-7 shrink-0 text-right">
                          {m.line}
                        </span>
                        {renderHighlightedLine(m)}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
