import React, { useState, useRef, useEffect } from 'react';
import { Terminal as TerminalIcon, Trash2, Loader2, Play, ShieldCheck, PackagePlus, Sparkles } from 'lucide-react';
import {
  TerminalLine,
  CliTone,
  completeBrowserCliInput,
} from '../../lang/browser_cli';
import { VirtualSystemHost } from '../../lang/vfs';

export interface TerminalEntry {
  id: string;
  kind: 'banner' | 'command' | 'output';
  cwd?: string;
  commandText?: string;
  lines: TerminalLine[];
}

interface IdeTerminalProps {
  entries: TerminalEntry[];
  cwd: string;
  host: VirtualSystemHost;
  isBusy: boolean;
  onExecute: (cmd: string) => Promise<void> | void;
  onClear: () => void;
  onOpenInstallPrompt?: () => void;
}

const TONE_CLASS_MAP: Record<CliTone, string> = {
  default: 'text-slate-200',
  dim: 'text-slate-500',
  accent: 'text-sky-400',
  success: 'text-emerald-400',
  warn: 'text-amber-400',
  error: 'text-rose-400',
  info: 'text-indigo-300',
  magenta: 'text-purple-400',
  code: 'text-slate-300',
};

export const IdeTerminal: React.FC<IdeTerminalProps> = ({
  entries,
  cwd,
  host,
  isBusy,
  onExecute,
  onClear,
  onOpenInstallPrompt,
}) => {
  const [input, setInput] = useState('');
  const [history, setHistory] = useState<string[]>([
    'typelang check',
    'typelang run --engine llvm --time',
    'typelang verify',
  ]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
  const [completions, setCompletions] = useState<string[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [entries, isBusy]);

  const submitCommand = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || isBusy) return;
    setInput('');
    setCompletions([]);
    setHistoryIdx(-1);
    setHistory(prev => {
      const next = prev.filter(item => item !== trimmed);
      return [...next.slice(-39), trimmed];
    });
    await onExecute(trimmed);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void submitCommand(input);
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (history.length === 0) return;
      const nextIdx = historyIdx === -1 ? history.length - 1 : Math.max(0, historyIdx - 1);
      setHistoryIdx(nextIdx);
      setInput(history[nextIdx] || '');
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIdx === -1) return;
      if (historyIdx >= history.length - 1) {
        setHistoryIdx(-1);
        setInput('');
      } else {
        const nextIdx = historyIdx + 1;
        setHistoryIdx(nextIdx);
        setInput(history[nextIdx] || '');
      }
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      const candidates = completeBrowserCliInput(input, host, cwd);
      if (candidates.length === 1) {
        const match = candidates[0];
        const parts = input.split(/\s+/);
        if (/\s$/.test(input)) {
          setInput(`${input}${match}`);
        } else {
          parts[parts.length - 1] = match;
          setInput(parts.join(' '));
        }
        setCompletions([]);
      } else if (candidates.length > 1) {
        // Complete common prefix if any
        const prefix = candidates.reduce((acc, cur) => {
          let i = 0;
          while (i < acc.length && i < cur.length && acc[i] === cur[i]) i++;
          return acc.slice(0, i);
        }, candidates[0]);
        const parts = input.split(/\s+/);
        const lastTok = /\s$/.test(input) ? '' : (parts[parts.length - 1] || '');
        if (prefix.length > lastTok.length) {
          if (/\s$/.test(input)) {
            setInput(`${input}${prefix}`);
          } else {
            parts[parts.length - 1] = prefix;
            setInput(parts.join(' '));
          }
        }
        setCompletions(candidates.slice(0, 10));
      } else {
        setCompletions([]);
      }
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      onClear();
      return;
    }

    if (completions.length > 0) {
      setCompletions([]);
    }
  };

  const displayCwd = cwd === '/project' ? '~/project' : cwd.replace(/^\/project/, '~/project');

  return (
    <div
      className="flex flex-col h-full bg-[#0b1120] text-slate-200 font-mono text-xs select-text"
      onClick={() => inputRef.current?.focus()}
    >
      {/* Terminal Quick Toolbar */}
      <div
        className="h-9 px-3 bg-[#0f172a] border-b border-slate-800 flex items-center justify-between gap-2 shrink-0"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 min-w-0">
          <TerminalIcon className="w-3.5 h-3.5 text-sky-400 shrink-0" />
          <span className="text-[11px] font-sans font-semibold text-slate-300 whitespace-nowrap">
            TypeLang Shell
          </span>
          <span className="hidden sm:inline text-[11px] text-slate-500 truncate">
            {displayCwd}
          </span>
        </div>

        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar shrink-0">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void submitCommand('typelang check')}
            className="h-6 px-2 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-sans font-medium flex items-center gap-1 transition cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <ShieldCheck className="w-3 h-3 text-emerald-400" />
            <span>check</span>
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void submitCommand('typelang run --engine llvm --time')}
            className="h-6 px-2 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-sans font-medium flex items-center gap-1 transition cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Play className="w-3 h-3 text-sky-400" />
            <span>run</span>
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void submitCommand('typelang verify')}
            className="h-6 px-2 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-sans font-medium flex items-center gap-1 transition cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Sparkles className="w-3 h-3 text-indigo-400" />
            <span>verify</span>
          </button>
          {onOpenInstallPrompt && (
            <button
              type="button"
              disabled={isBusy}
              onClick={onOpenInstallPrompt}
              className="h-6 px-2 rounded bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 text-[11px] font-sans font-medium flex items-center gap-1 transition cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
              title="Install a public Git repository or GitHub Gist"
            >
              <PackagePlus className="w-3 h-3 text-sky-400" />
              <span>install git/gist</span>
            </button>
          )}
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void submitCommand('typelang fmt --check')}
            className="hidden md:inline-flex h-6 px-2 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 text-[11px] font-sans font-medium items-center transition cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            fmt --check
          </button>
          <button
            type="button"
            onClick={onClear}
            className="h-6 w-6 rounded bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-200 border border-slate-700 flex items-center justify-center transition cursor-pointer shrink-0"
            title="Clear Terminal (Ctrl+L)"
            aria-label="Clear Terminal"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Scrollback Log */}
      <div
        ref={scrollRef}
        className="flex-1 min-h-0 overflow-y-auto px-3 py-2.5 space-y-2 leading-5 tabular-nums"
      >
        {entries.map(entry => (
          <div key={entry.id} className="space-y-0.5">
            {entry.kind === 'command' && (
              <div className="flex items-baseline gap-1.5 flex-wrap">
                <span className="text-emerald-400 font-semibold">{entry.cwd || displayCwd}</span>
                <span className="text-slate-500">$</span>
                <span className="text-white font-medium break-all">{entry.commandText}</span>
              </div>
            )}
            {entry.lines.map((ln, idx) => (
              <div key={idx} className="whitespace-pre-wrap break-words min-h-[18px]">
                {ln.segments.map((seg, sIdx) => (
                  <span
                    key={sIdx}
                    className={`${TONE_CLASS_MAP[seg.tone || 'default']} ${seg.bold ? 'font-semibold' : ''}`}
                  >
                    {seg.text}
                  </span>
                ))}
              </div>
            ))}
          </div>
        ))}

        {isBusy && (
          <div className="flex items-center gap-2 text-sky-400 py-1">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>Running CLI command...</span>
          </div>
        )}
      </div>

      {/* Tab Completion Hint Strip */}
      {completions.length > 0 && (
        <div className="px-3 py-1 bg-[#0f172a] border-t border-slate-800 flex items-center gap-3 overflow-x-auto no-scrollbar text-[11px] text-slate-400 shrink-0">
          <span className="text-slate-500 shrink-0">Completions:</span>
          {completions.map(item => (
            <button
              key={item}
              type="button"
              onClick={e => {
                e.stopPropagation();
                const parts = input.split(/\s+/);
                if (/\s$/.test(input)) setInput(`${input}${item}`);
                else {
                  parts[parts.length - 1] = item;
                  setInput(parts.join(' '));
                }
                setCompletions([]);
                inputRef.current?.focus();
              }}
              className="text-sky-400 hover:text-sky-300 cursor-pointer whitespace-nowrap"
            >
              {item}
            </button>
          ))}
        </div>
      )}

      {/* Command Prompt Input */}
      <div className="px-3 py-2 bg-[#0f172a] border-t border-slate-800 flex items-center gap-2 shrink-0">
        <span className="text-emerald-400 font-semibold whitespace-nowrap shrink-0">{displayCwd}</span>
        <span className="text-slate-500 shrink-0">$</span>
        <input
          ref={inputRef}
          type="text"
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={isBusy}
          placeholder="Type a CLI command (e.g. typelang check, install gist.github.com/user/id, ls, help)..."
          aria-label="TypeLang CLI terminal input"
          className="flex-1 min-w-0 bg-transparent text-slate-100 placeholder-slate-600 focus:outline-none text-xs font-mono"
          spellCheck={false}
          autoComplete="off"
        />
      </div>
    </div>
  );
};
