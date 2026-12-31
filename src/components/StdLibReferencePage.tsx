import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Copy,
  Check,
  Play,
  BookOpen,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Menu,
  X,
  Link2
} from 'lucide-react';
import {
  STDLIB_MODULES,
  GLOBAL_PRELUDE_INTRINSICS,
  type StdLibModuleDoc,
  type StdLibFunctionDoc
} from '../lang/stdlibDocs';
import {
  isPreludeStdlibModule,
  PRELUDE_STDLIB_MODULES,
  PRELUDE_STDLIB_TYPES,
  PRELUDE_STDLIB_CTORS,
  EXPLICIT_STDLIB_TYPES,
  EXPLICIT_STDLIB_CTORS
} from '../lang/stdlibRegistry';
import { TYPELANG_VERSION } from '../lang/version';

export interface StdLibReferencePageProps {
  onNavigateHome: () => void;
  onNavigatePlayground: () => void;
  onNavigateIde?: () => void;
  onNavigateDownloads?: () => void;
  onNavigateExtension?: () => void;
  onOpenSpec?: () => void;
  onLoadCodeInPlayground: (code: string, filename?: string) => void;
}

type CategoryKey = StdLibModuleDoc['category'];
type ScopeFilter = 'all' | 'prelude' | 'explicit';

const CATEGORY_ORDER: CategoryKey[] = ['Core', 'Monad', 'Algebraic', 'Runtime', 'Concurrency'];

const CATEGORY_DESCRIPTIONS: Record<CategoryKey, string> = {
  Core: 'Collections, strings, math, and JSON primitives.',
  Monad: 'Composable abstractions for optionality, errors, effects, and state.',
  Algebraic: 'Foundational type-class records and algebraic laws.',
  Runtime: 'Filesystem, OS, networking, HTTP, paths, encoding, URLs, time, and UI.',
  Concurrency: 'Async futures, threads, channels, and synchronization primitives.'
};

function parseStdLibHash(): { moduleId: string | null; fnName: string | null } {
  if (typeof window === 'undefined') return { moduleId: null, fnName: null };
  const raw = window.location.hash.replace(/^#/, '');
  if (!raw.startsWith('stdlib')) return { moduleId: null, fnName: null };
  const parts = raw.split('/').slice(1);
  if (parts.length === 0 || !parts[0]) return { moduleId: null, fnName: null };
  const moduleId = decodeURIComponent(parts[0]);
  const fnName = parts[1] ? decodeURIComponent(parts[1]) : null;
  return { moduleId, fnName };
}

function buildPlaygroundSnippet(mod: StdLibModuleDoc, fnDoc: StdLibFunctionDoc): string {
  const needsImport = !isPreludeStdlibModule(mod.name);
  const example = fnDoc.example.trim();
  if (!needsImport) return example;
  const alreadyImports = new RegExp(`^\\s*import\\s+${mod.name}\\b`, 'm').test(example);
  if (alreadyImports) return example;
  return `import ${mod.name}\n\n${example}`;
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export const StdLibReferencePage: React.FC<StdLibReferencePageProps> = ({
  onNavigateHome,
  onNavigatePlayground,
  onNavigateIde,
  onNavigateDownloads,
  onNavigateExtension,
  onOpenSpec,
  onLoadCodeInPlayground
}) => {
  const [selectedModuleId, setSelectedModuleId] = useState<string | null>(() => {
    const parsed = parseStdLibHash();
    if (!parsed.moduleId) return null;
    const match = STDLIB_MODULES.find(
      m => m.id.toLowerCase() === parsed.moduleId!.toLowerCase() || m.name.toLowerCase() === parsed.moduleId!.toLowerCase()
    );
    return match ? match.id : null;
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('all');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [openImplKey, setOpenImplKey] = useState<string | null>(null);
  const [implTab, setImplTab] = useState<'typelang' | 'js'>('typelang');
  const [moduleSourceTab, setModuleSourceTab] = useState<'typelang' | 'js'>('typelang');
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const mainScrollRef = useRef<HTMLDivElement>(null);

  const totalFunctions = useMemo(
    () => STDLIB_MODULES.reduce((sum, mod) => sum + mod.functions.length, 0),
    []
  );
  const preludeCount = PRELUDE_STDLIB_MODULES.length;
  const explicitCount = STDLIB_MODULES.filter(m => !isPreludeStdlibModule(m.name)).length;

  const selectedModule = useMemo(
    () => (selectedModuleId ? STDLIB_MODULES.find(m => m.id === selectedModuleId) ?? null : null),
    [selectedModuleId]
  );

  // Keyboard shortcut: "/" focuses search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;
      if (e.key === '/' && !isTyping) {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape' && document.activeElement === searchInputRef.current) {
        searchInputRef.current?.blur();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Scroll to deep-linked function if present
  useEffect(() => {
    const parsed = parseStdLibHash();
    if (!parsed.fnName || !selectedModule) return;
    const timer = window.setTimeout(() => {
      const el = document.getElementById(`fn-${selectedModule.id}-${parsed.fnName}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [selectedModule]);

  // Sync URL hash with selected module
  const selectModule = (moduleId: string | null, fnName?: string) => {
    setSelectedModuleId(moduleId);
    setOpenImplKey(null);
    setIsMobileSidebarOpen(false);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('view', 'stdlib');
      if (!moduleId) {
        url.hash = '#stdlib';
      } else if (fnName) {
        url.hash = `#stdlib/${encodeURIComponent(moduleId)}/${encodeURIComponent(fnName)}`;
      } else {
        url.hash = `#stdlib/${encodeURIComponent(moduleId)}`;
      }
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
    if (!fnName) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      mainScrollRef.current?.scrollTo({ top: 0 });
    } else {
      window.setTimeout(() => {
        const el = document.getElementById(`fn-${moduleId}-${fnName}`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 40);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    const ok = await copyToClipboard(text);
    if (!ok) return;
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey(prev => (prev === key ? null : prev));
    }, 1600);
  };

  const filteredSidebarModules = useMemo(() => {
    return STDLIB_MODULES.filter(mod => {
      const isPrelude = isPreludeStdlibModule(mod.name);
      if (scopeFilter === 'prelude' && !isPrelude) return false;
      if (scopeFilter === 'explicit' && isPrelude) return false;
      return true;
    });
  }, [scopeFilter]);

  const groupedSidebarModules = useMemo(() => {
    return CATEGORY_ORDER.map(cat => ({
      category: cat,
      modules: filteredSidebarModules
        .filter(m => m.category === cat)
        .sort((a, b) => a.name.localeCompare(b.name))
    })).filter(group => group.modules.length > 0);
  }, [filteredSidebarModules]);

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return null;

    const moduleMatches: StdLibModuleDoc[] = [];
    const fnMatches: Array<{ mod: StdLibModuleDoc; fn: StdLibFunctionDoc }> = [];
    const intrinsicMatches =
      scopeFilter === 'explicit'
        ? []
        : GLOBAL_PRELUDE_INTRINSICS.filter(
            item =>
              item.name.toLowerCase().includes(q) ||
              item.signature.toLowerCase().includes(q) ||
              item.description.toLowerCase().includes(q)
          );

    for (const mod of filteredSidebarModules) {
      const modHit =
        mod.name.toLowerCase().includes(q) ||
        mod.tagline.toLowerCase().includes(q) ||
        mod.description.toLowerCase().includes(q) ||
        mod.category.toLowerCase().includes(q);
      if (modHit) moduleMatches.push(mod);

      for (const fn of mod.functions) {
        if (
          fn.name.toLowerCase().includes(q) ||
          fn.signature.toLowerCase().includes(q) ||
          fn.description.toLowerCase().includes(q)
        ) {
          fnMatches.push({ mod, fn });
        }
      }
    }

    return { moduleMatches, fnMatches, intrinsicMatches };
  }, [searchQuery, filteredSidebarModules, scopeFilter]);

  const orderedModulesForPager = useMemo(() => {
    return CATEGORY_ORDER.flatMap(cat =>
      STDLIB_MODULES.filter(m => m.category === cat).sort((a, b) => a.name.localeCompare(b.name))
    );
  }, []);

  const currentIdx = selectedModule
    ? orderedModulesForPager.findIndex(m => m.id === selectedModule.id)
    : -1;
  const prevModule = currentIdx > 0 ? orderedModulesForPager[currentIdx - 1] : null;
  const nextModule =
    currentIdx >= 0 && currentIdx < orderedModulesForPager.length - 1
      ? orderedModulesForPager[currentIdx + 1]
      : null;

  const sidebarContent = (
    <div className="flex flex-col h-full">
      <div className="p-4 border-b border-slate-800/80 space-y-3">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search modules & APIs"
            aria-label="Search standard library"
            className="w-full pl-8 pr-8 py-2 bg-slate-900 border border-slate-800 rounded-lg text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition-colors"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            <kbd className="hidden sm:inline-block absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-mono text-slate-500 border border-slate-700/80 rounded px-1 py-0.5 leading-none pointer-events-none">
              /
            </kbd>
          )}
        </div>

        <div className="flex items-center gap-1 bg-slate-900/90 p-1 rounded-lg border border-slate-800/80">
          {([
            { id: 'all', label: 'All' },
            { id: 'prelude', label: 'Prelude' },
            { id: 'explicit', label: 'Explicit' }
          ] as Array<{ id: ScopeFilter; label: string }>).map(tab => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setScopeFilter(tab.id)}
              className={`flex-1 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                scopeFilter === tab.id
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <nav
        aria-label="Standard Library Modules"
        className="flex-1 overflow-y-auto px-3 py-4 space-y-5"
      >
        <div>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              selectModule(null);
            }}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-sm transition-colors cursor-pointer text-left ${
              !selectedModule && !searchQuery
                ? 'bg-indigo-500/15 text-indigo-300 font-semibold'
                : 'text-slate-300 hover:text-white hover:bg-slate-900'
            }`}
          >
            <span>Overview &amp; Prelude</span>
            <span className="font-mono tabular-nums text-[11px] text-slate-500">
              {GLOBAL_PRELUDE_INTRINSICS.length}
            </span>
          </button>
        </div>

        {groupedSidebarModules.map(({ category, modules }) => (
          <div key={category}>
            <div className="px-2.5 mb-1.5 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <span>{category}</span>
              <span className="font-mono tabular-nums font-normal">{modules.length}</span>
            </div>
            <ul className="space-y-0.5">
              {modules.map(mod => {
                const isActive = selectedModule?.id === mod.id && !searchQuery;
                return (
                  <li key={mod.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        selectModule(mod.id);
                      }}
                      className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-sm transition-colors cursor-pointer text-left ${
                        isActive
                          ? 'bg-indigo-500/15 text-indigo-300 font-semibold'
                          : 'text-slate-400 hover:text-white hover:bg-slate-900'
                      }`}
                    >
                      <span className="truncate font-mono text-[13px]">{mod.name}</span>
                      <span className="font-mono tabular-nums text-[11px] text-slate-500 ml-2 shrink-0">
                        {mod.functions.length}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans flex flex-col selection:bg-indigo-500 selection:text-white">
      {/* Three-Zone Top Bar */}
      <header className="sticky top-0 z-40 h-16 bg-slate-950/95 border-b border-slate-800/80 backdrop-blur-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-full flex items-center justify-between gap-6">
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setIsMobileSidebarOpen(v => !v)}
              aria-label="Toggle module navigation"
              className="lg:hidden p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-900 cursor-pointer"
            >
              {isMobileSidebarOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
            <button
              type="button"
              onClick={onNavigateHome}
              className="text-lg font-bold tracking-tight text-white hover:text-indigo-300 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
            >
              TypeLang
            </button>
          </div>

          <nav
            aria-label="Primary Navigation"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400"
          >
            <button
              type="button"
              onClick={onNavigateHome}
              className="hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
            >
              Home
            </button>
            <span
              aria-current="page"
              className="text-white font-semibold border-b-2 border-indigo-400 py-1 whitespace-nowrap shrink-0"
            >
              Stdlib
            </span>
            {onNavigateIde && (
              <button
                type="button"
                onClick={onNavigateIde}
                className="hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
              >
                IDE
              </button>
            )}
            {onNavigateDownloads && (
              <button
                type="button"
                onClick={onNavigateDownloads}
                className="hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
              >
                Downloads
              </button>
            )}
            {onNavigateExtension && (
              <button
                type="button"
                onClick={onNavigateExtension}
                className="hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
              >
                Extension
              </button>
            )}
          </nav>

          <button
            type="button"
            onClick={onNavigatePlayground}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
          >
            <Play className="w-3.5 h-3.5 fill-current shrink-0" />
            <span>Open Playground</span>
          </button>
        </div>
      </header>

      {/* Mobile Sidebar Overlay */}
      {isMobileSidebarOpen && (
        <div className="fixed inset-0 z-30 lg:hidden flex pt-16">
          <div className="w-72 max-w-[85vw] bg-slate-950 border-r border-slate-800 h-full shadow-2xl">
            {sidebarContent}
          </div>
          <div
            className="flex-1 bg-slate-950/70 backdrop-blur-xs"
            onClick={() => setIsMobileSidebarOpen(false)}
          />
        </div>
      )}

      {/* Body Layout */}
      <div className="flex-1 max-w-7xl w-full mx-auto flex">
        {/* Desktop Left Sidebar */}
        <aside className="hidden lg:block w-68 shrink-0 border-r border-slate-800/80 sticky top-16 h-[calc(100vh-4rem)]">
          {sidebarContent}
        </aside>

        {/* Main Content */}
        <main
          ref={mainScrollRef}
          className="flex-1 min-w-0 px-5 sm:px-8 lg:px-12 py-10 lg:py-12"
        >
          <div className="max-w-4xl">
            {/* Search Results View */}
            {searchResults ? (
              <div className="space-y-10">
                <header className="pb-6 border-b border-slate-800">
                  <div className="flex items-center justify-between gap-4">
                    <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
                      Search results
                    </h1>
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="text-xs font-medium text-indigo-400 hover:text-indigo-300 cursor-pointer whitespace-nowrap"
                    >
                      Clear search
                    </button>
                  </div>
                  <p className="mt-2 text-sm text-slate-400">
                    Showing matches for{' '}
                    <span className="font-mono text-slate-200">"{searchQuery.trim()}"</span>
                    {' · '}
                    <span className="font-mono tabular-nums text-slate-300">
                      {searchResults.moduleMatches.length}
                    </span>{' '}
                    modules
                    {' · '}
                    <span className="font-mono tabular-nums text-slate-300">
                      {searchResults.fnMatches.length + searchResults.intrinsicMatches.length}
                    </span>{' '}
                    functions
                  </p>
                </header>

                {searchResults.moduleMatches.length === 0 &&
                searchResults.fnMatches.length === 0 &&
                searchResults.intrinsicMatches.length === 0 ? (
                  <div className="py-12 border border-slate-800 rounded-xl text-center">
                    <p className="text-sm text-slate-300">
                      No modules or functions matched "{searchQuery.trim()}".
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setScopeFilter('all');
                      }}
                      className="mt-4 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-sm text-white cursor-pointer transition-colors"
                    >
                      Reset filters
                    </button>
                  </div>
                ) : (
                  <>
                    {searchResults.moduleMatches.length > 0 && (
                      <section className="space-y-3">
                        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                          Modules
                        </h2>
                        <div className="divide-y divide-slate-800/80 border-t border-b border-slate-800/80">
                          {searchResults.moduleMatches.map(mod => {
                            const isPrelude = isPreludeStdlibModule(mod.name);
                            return (
                              <button
                                key={mod.id}
                                type="button"
                                onClick={() => {
                                  setSearchQuery('');
                                  selectModule(mod.id);
                                }}
                                className="w-full py-3.5 flex items-start justify-between gap-4 text-left hover:bg-slate-900/50 px-2 -mx-2 rounded-lg transition-colors cursor-pointer"
                              >
                                <div>
                                  <div className="flex items-center gap-2 text-sm">
                                    <span className="font-mono font-semibold text-white">
                                      {mod.name}
                                    </span>
                                    <span className="text-xs text-slate-500">
                                      {mod.category} · {isPrelude ? 'Prelude' : 'Explicit import'}
                                    </span>
                                  </div>
                                  <p className="text-sm text-slate-400 mt-0.5">{mod.tagline}</p>
                                </div>
                                <span className="font-mono tabular-nums text-xs text-slate-500 shrink-0 mt-1">
                                  {mod.functions.length} fns
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </section>
                    )}

                    {searchResults.intrinsicMatches.length > 0 && (
                      <section className="space-y-3">
                        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                          Global Prelude Intrinsics
                        </h2>
                        <div className="divide-y divide-slate-800/80 border-t border-b border-slate-800/80">
                          {searchResults.intrinsicMatches.map(item => (
                            <div
                              key={item.name}
                              className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                            >
                              <div className="min-w-0">
                                <div className="font-mono text-sm text-indigo-300 truncate">
                                  {item.signature}
                                </div>
                                <p className="text-sm text-slate-400 mt-0.5">{item.description}</p>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  onLoadCodeInPlayground(item.example, `${item.name}.tl`)
                                }
                                className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-400 hover:text-indigo-300 cursor-pointer whitespace-nowrap shrink-0"
                              >
                                <Play className="w-3 h-3" />
                                <span>Try</span>
                              </button>
                            </div>
                          ))}
                        </div>
                      </section>
                    )}

                    {searchResults.fnMatches.length > 0 && (
                      <section className="space-y-3">
                        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                          Functions &amp; Values
                        </h2>
                        <div className="divide-y divide-slate-800/80 border-t border-b border-slate-800/80">
                          {searchResults.fnMatches.map(({ mod, fn }) => (
                            <button
                              key={`${mod.id}.${fn.name}`}
                              type="button"
                              onClick={() => {
                                setSearchQuery('');
                                selectModule(mod.id, fn.name);
                              }}
                              className="w-full py-3.5 flex items-start justify-between gap-4 text-left hover:bg-slate-900/50 px-2 -mx-2 rounded-lg transition-colors cursor-pointer"
                            >
                              <div className="min-w-0">
                                <div className="font-mono text-sm text-slate-200 break-all">
                                  <span className="text-indigo-300 font-semibold">{mod.name}</span>
                                  <span className="text-slate-500">.</span>
                                  {fn.signature}
                                </div>
                                <p className="text-sm text-slate-400 mt-0.5">{fn.description}</p>
                              </div>
                              <span className="text-xs text-slate-500 shrink-0 mt-1">
                                {mod.category}
                              </span>
                            </button>
                          ))}
                        </div>
                      </section>
                    )}
                  </>
                )}
              </div>
            ) : selectedModule ? (
              /* Module Detail View */
              <ModuleDetailView
                mod={selectedModule}
                prevModule={prevModule}
                nextModule={nextModule}
                copiedKey={copiedKey}
                openImplKey={openImplKey}
                implTab={implTab}
                moduleSourceTab={moduleSourceTab}
                onBackToOverview={() => selectModule(null)}
                onSelectModule={(id, fnName) => selectModule(id, fnName)}
                onCopy={handleCopy}
                onToggleImpl={key => setOpenImplKey(prev => (prev === key ? null : key))}
                onSetImplTab={setImplTab}
                onSetModuleSourceTab={setModuleSourceTab}
                onLoadCode={onLoadCodeInPlayground}
              />
            ) : (
              /* Overview & Prelude View */
              <div className="space-y-14">
                <header className="pb-8 border-b border-slate-800">
                  <div className="text-xs font-medium text-indigo-400 mb-3">
                    TypeLang v{TYPELANG_VERSION} · Standard Library Reference
                  </div>
                  <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-white">
                    Standard Library
                  </h1>
                  <p className="mt-3 text-base text-slate-400 leading-relaxed max-w-2xl">
                    Complete API reference for every module, built-in type, constructor, and global
                    intrinsic across the TypeLang interpreter, JS/Node, LLVM, C11, and WASM backends.
                  </p>
                  <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-400">
                    <span>
                      <strong className="font-mono tabular-nums text-white">
                        {STDLIB_MODULES.length}
                      </strong>{' '}
                      modules
                    </span>
                    <span className="text-slate-700">·</span>
                    <span>
                      <strong className="font-mono tabular-nums text-white">
                        {totalFunctions}
                      </strong>{' '}
                      documented APIs
                    </span>
                    <span className="text-slate-700">·</span>
                    <span>
                      <strong className="font-mono tabular-nums text-white">
                        {preludeCount}
                      </strong>{' '}
                      global prelude modules
                    </span>
                    <span className="text-slate-700">·</span>
                    <span>
                      <strong className="font-mono tabular-nums text-white">
                        {explicitCount}
                      </strong>{' '}
                      explicit-import modules
                    </span>
                  </div>
                </header>

                {/* Import Syntax */}
                <section className="space-y-4">
                  <h2 className="text-xl font-semibold text-white tracking-tight">
                    Importing modules
                  </h2>
                  <p className="text-sm text-slate-400 leading-relaxed">
                    Prelude modules (<span className="font-mono text-slate-200">Array</span>,{' '}
                    <span className="font-mono text-slate-200">String</span>,{' '}
                    <span className="font-mono text-slate-200">Map</span>,{' '}
                    <span className="font-mono text-slate-200">Set</span>) and the{' '}
                    <span className="font-mono text-slate-200">Option</span> /{' '}
                    <span className="font-mono text-slate-200">Result</span> types and constructors
                    are available in every file without an import. All other modules require an
                    explicit import statement.
                  </p>
                  <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
                    <div className="px-4 py-2 border-b border-slate-800 flex items-center justify-between text-xs text-slate-400">
                      <span className="font-mono">imports.tl</span>
                      <button
                        type="button"
                        onClick={() =>
                          handleCopy(
                            'import-syntax',
                            `import Path\nimport URL as U\nimport Time.{ now, formatIso }\nimport Option.{ * }`
                          )
                        }
                        className="inline-flex items-center gap-1.5 hover:text-white transition-colors cursor-pointer"
                      >
                        {copiedKey === 'import-syntax' ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="p-4 text-[13px] font-mono leading-relaxed text-slate-200 overflow-x-auto">
{`import Path                         // Qualified access: Path.join(a, b)
import URL as U                     // Aliased module: U.parse(raw)
import Time.{ now, formatIso }      // Named imports into local scope
import Option.{ * }                 // Wildcard import into local scope`}
                    </pre>
                  </div>
                </section>

                {/* Built-in Types & Constructors */}
                <section className="space-y-4">
                  <h2 className="text-xl font-semibold text-white tracking-tight">
                    Built-in types &amp; constructors
                  </h2>
                  <div className="overflow-x-auto border border-slate-800 rounded-xl">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-slate-900/70 text-xs uppercase tracking-wider text-slate-500 border-b border-slate-800">
                        <tr>
                          <th className="py-2.5 px-4 font-semibold">Symbol</th>
                          <th className="py-2.5 px-4 font-semibold">Kind</th>
                          <th className="py-2.5 px-4 font-semibold">Scope / Owner</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/80">
                        {Array.from(PRELUDE_STDLIB_TYPES).map(t => (
                          <tr key={`pt-${t}`}>
                            <td className="py-2.5 px-4 font-mono text-indigo-300">{t}</td>
                            <td className="py-2.5 px-4 text-slate-400">Type</td>
                            <td className="py-2.5 px-4 text-slate-300">Global prelude</td>
                          </tr>
                        ))}
                        {Array.from(PRELUDE_STDLIB_CTORS).map(c => (
                          <tr key={`pc-${c}`}>
                            <td className="py-2.5 px-4 font-mono text-amber-200">{c}</td>
                            <td className="py-2.5 px-4 text-slate-400">Constructor</td>
                            <td className="py-2.5 px-4 text-slate-300">Global prelude</td>
                          </tr>
                        ))}
                        {Array.from(EXPLICIT_STDLIB_CTORS.entries()).map(([c, owner]) => (
                          <tr key={`ec-${c}`}>
                            <td className="py-2.5 px-4 font-mono text-amber-200">{c}</td>
                            <td className="py-2.5 px-4 text-slate-400">Constructor</td>
                            <td className="py-2.5 px-4">
                              <button
                                type="button"
                                onClick={() => selectModule(owner)}
                                className="font-mono text-slate-300 hover:text-indigo-300 underline decoration-slate-700 hover:decoration-indigo-400 cursor-pointer"
                              >
                                import {owner}
                              </button>
                            </td>
                          </tr>
                        ))}
                        {Array.from(EXPLICIT_STDLIB_TYPES.entries()).map(([t, owner]) => (
                          <tr key={`et-${t}`}>
                            <td className="py-2.5 px-4 font-mono text-indigo-300">{t}</td>
                            <td className="py-2.5 px-4 text-slate-400">Type</td>
                            <td className="py-2.5 px-4">
                              <button
                                type="button"
                                onClick={() => selectModule(owner)}
                                className="font-mono text-slate-300 hover:text-indigo-300 underline decoration-slate-700 hover:decoration-indigo-400 cursor-pointer"
                              >
                                import {owner}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                {/* Global Prelude Intrinsics */}
                <section className="space-y-4">
                  <h2 className="text-xl font-semibold text-white tracking-tight">
                    Global prelude functions
                  </h2>
                  <p className="text-sm text-slate-400">
                    Functions available directly in global scope without importing a module. Legacy
                    snake_case helpers remain supported, though their module equivalents are
                    recommended for new code.
                  </p>
                  <div className="divide-y divide-slate-800/80 border-t border-b border-slate-800/80">
                    {GLOBAL_PRELUDE_INTRINSICS.map(item => (
                      <div
                        key={item.name}
                        className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                            <code className="font-mono text-sm text-indigo-300">
                              {item.signature}
                            </code>
                            <span className="text-xs text-slate-500">{item.scope}</span>
                          </div>
                          <p className="text-sm text-slate-400">{item.description}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onLoadCodeInPlayground(item.example, `${item.name}.tl`)}
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-indigo-300 cursor-pointer whitespace-nowrap shrink-0 mt-0.5"
                        >
                          <Play className="w-3 h-3" />
                          <span>Try</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </section>

                {/* Categorized Module Directory */}
                <section className="space-y-10">
                  <h2 className="text-xl font-semibold text-white tracking-tight">
                    All modules
                  </h2>
                  {CATEGORY_ORDER.map(cat => {
                    const mods = STDLIB_MODULES.filter(m => m.category === cat).sort((a, b) =>
                      a.name.localeCompare(b.name)
                    );
                    return (
                      <div key={cat} className="space-y-3">
                        <div className="flex items-baseline justify-between gap-4 pb-2 border-b border-slate-800">
                          <div>
                            <h3 className="text-base font-semibold text-white">{cat}</h3>
                            <p className="text-xs text-slate-500 mt-0.5">
                              {CATEGORY_DESCRIPTIONS[cat]}
                            </p>
                          </div>
                          <span className="font-mono tabular-nums text-xs text-slate-500 shrink-0">
                            {mods.length} modules
                          </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-1">
                          {mods.map(mod => {
                            const isPrelude = isPreludeStdlibModule(mod.name);
                            return (
                              <button
                                key={mod.id}
                                type="button"
                                onClick={() => selectModule(mod.id)}
                                className="group py-3 border-b border-slate-800/60 flex items-start justify-between gap-3 text-left cursor-pointer hover:border-slate-700 transition-colors"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-baseline gap-2">
                                    <span className="font-mono text-sm font-semibold text-white group-hover:text-indigo-300 transition-colors">
                                      {mod.name}
                                    </span>
                                    <span className="text-[11px] text-slate-500">
                                      {isPrelude ? 'Prelude' : 'Import'}
                                    </span>
                                  </div>
                                  <p className="text-xs text-slate-400 mt-0.5 line-clamp-1">
                                    {mod.tagline}
                                  </p>
                                </div>
                                <span className="font-mono tabular-nums text-xs text-slate-500 shrink-0 mt-0.5">
                                  {mod.functions.length}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </section>
              </div>
            )}

            {/* Footer */}
            <footer className="mt-16 pt-8 border-t border-slate-800/80 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-slate-500">
              <span>TypeLang v{TYPELANG_VERSION} Standard Library Reference</span>
              <div className="flex items-center gap-5">
                {onOpenSpec && (
                  <button
                    type="button"
                    onClick={onOpenSpec}
                    className="inline-flex items-center gap-1.5 hover:text-slate-200 transition-colors cursor-pointer"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>Language Spec</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onNavigatePlayground}
                  className="text-indigo-400 hover:text-indigo-300 font-medium cursor-pointer"
                >
                  Open Playground →
                </button>
              </div>
            </footer>
          </div>
        </main>
      </div>
    </div>
  );
};

interface ModuleDetailViewProps {
  mod: StdLibModuleDoc;
  prevModule: StdLibModuleDoc | null;
  nextModule: StdLibModuleDoc | null;
  copiedKey: string | null;
  openImplKey: string | null;
  implTab: 'typelang' | 'js';
  moduleSourceTab: 'typelang' | 'js';
  onBackToOverview: () => void;
  onSelectModule: (id: string, fnName?: string) => void;
  onCopy: (key: string, text: string) => void;
  onToggleImpl: (key: string) => void;
  onSetImplTab: (tab: 'typelang' | 'js') => void;
  onSetModuleSourceTab: (tab: 'typelang' | 'js') => void;
  onLoadCode: (code: string, filename?: string) => void;
}

const ModuleDetailView: React.FC<ModuleDetailViewProps> = ({
  mod,
  prevModule,
  nextModule,
  copiedKey,
  openImplKey,
  implTab,
  moduleSourceTab,
  onBackToOverview,
  onSelectModule,
  onCopy,
  onToggleImpl,
  onSetImplTab,
  onSetModuleSourceTab,
  onLoadCode
}) => {
  const isPrelude = isPreludeStdlibModule(mod.name);
  const importLine = `import ${mod.name}`;
  const laws = mod.lawsDoc
    ? Object.entries(mod.lawsDoc).filter(([, value]) => Boolean(value))
    : [];

  return (
    <article className="space-y-12">
      {/* Header */}
      <header className="pb-8 border-b border-slate-800 space-y-4">
        <button
          type="button"
          onClick={onBackToOverview}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Standard Library</span>
        </button>

        <div>
          <h1 className="text-3xl sm:text-4xl font-bold font-mono tracking-tight text-white">
            {mod.name}
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-slate-400">
            <span>{mod.category}</span>
            <span className="text-slate-700">·</span>
            <span>{isPrelude ? 'Global prelude' : 'Explicit import required'}</span>
            <span className="text-slate-700">·</span>
            <span className="font-mono tabular-nums">
              {mod.functions.length} {mod.functions.length === 1 ? 'member' : 'members'}
            </span>
          </div>
          <p className="mt-4 text-base text-slate-300 leading-relaxed max-w-2xl">
            {mod.description}
          </p>
          {mod.name === 'Semigroup' && (
            <p className="mt-2 text-xs text-slate-500">
              Also exported under the alias <code className="font-mono text-slate-300">SemiGroup</code>.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          {isPrelude ? (
            <span className="text-xs text-slate-400 font-mono">
              Available globally — no import statement needed
            </span>
          ) : (
            <div className="inline-flex items-center gap-3 bg-slate-900 border border-slate-800 rounded-lg px-3.5 py-2">
              <code className="font-mono text-sm text-indigo-300">{importLine}</code>
              <button
                type="button"
                onClick={() => onCopy(`import-${mod.id}`, importLine)}
                aria-label={`Copy ${importLine}`}
                className="text-slate-500 hover:text-white transition-colors cursor-pointer"
              >
                {copiedKey === `import-${mod.id}` ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Type Definition */}
      {mod.typeDefinition && (
        <section className="space-y-3">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Type Signature
          </h2>
          <pre className="p-4 bg-slate-900 border border-slate-800 rounded-xl font-mono text-[13px] leading-relaxed text-slate-200 overflow-x-auto">
            {mod.typeDefinition}
          </pre>
        </section>
      )}

      {/* Algebraic / Monad Laws */}
      {laws.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Laws
          </h2>
          <div className="overflow-x-auto border border-slate-800 rounded-xl">
            <table className="w-full text-left text-sm">
              <tbody className="divide-y divide-slate-800/80">
                {laws.map(([label, law]) => (
                  <tr key={label}>
                    <td className="py-2.5 px-4 text-xs text-slate-400 capitalize whitespace-nowrap w-40">
                      {label.replace(/([A-Z])/g, ' $1').trim()}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[13px] text-slate-200">{law}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Do-Notation Snippet */}
      {mod.doNotationSnippet && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              do-notation example
            </h2>
            <button
              type="button"
              onClick={() => onLoadCode(mod.doNotationSnippet!, `${mod.id.toLowerCase()}_do.tl`)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-400 hover:text-indigo-300 cursor-pointer"
            >
              <Play className="w-3 h-3" />
              <span>Run in Playground</span>
            </button>
          </div>
          <pre className="p-4 bg-slate-900 border border-slate-800 rounded-xl font-mono text-[13px] leading-relaxed text-slate-200 overflow-x-auto">
            {mod.doNotationSnippet}
          </pre>
        </section>
      )}

      {/* Function Index */}
      {mod.functions.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Index
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-1.5 border-t border-b border-slate-800/80 py-4">
            {mod.functions.map(fn => (
              <a
                key={fn.name}
                href={`#stdlib/${encodeURIComponent(mod.id)}/${encodeURIComponent(fn.name)}`}
                onClick={e => {
                  e.preventDefault();
                  onSelectModule(mod.id, fn.name);
                }}
                className="font-mono text-[13px] text-slate-300 hover:text-indigo-300 truncate transition-colors"
              >
                {fn.name}
              </a>
            ))}
          </div>
        </section>
      )}

      {/* Function Reference */}
      <section className="space-y-2">
        <h2 className="text-xl font-semibold text-white tracking-tight mb-4">
          API Reference
        </h2>
        <div className="divide-y divide-slate-800/80 border-t border-slate-800/80">
          {mod.functions.map(fn => {
            const implKey = `${mod.id}.${fn.name}`;
            const isImplOpen = openImplKey === implKey;
            const snippet = buildPlaygroundSnippet(mod, fn);
            const deepLink = `${window.location.origin}${window.location.pathname}?view=stdlib#stdlib/${encodeURIComponent(mod.id)}/${encodeURIComponent(fn.name)}`;

            return (
              <div
                key={fn.name}
                id={`fn-${mod.id}-${fn.name}`}
                className="py-8 scroll-mt-24 space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-lg font-semibold font-mono text-white">
                        {fn.name}
                      </h3>
                      <button
                        type="button"
                        onClick={() => onCopy(`link-${implKey}`, deepLink)}
                        title="Copy link to function"
                        aria-label={`Copy link to ${mod.name}.${fn.name}`}
                        className="text-slate-600 hover:text-slate-300 transition-colors cursor-pointer"
                      >
                        {copiedKey === `link-${implKey}` ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Link2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                    <code className="block mt-1.5 font-mono text-[13px] text-indigo-300 break-all">
                      {fn.signature}
                    </code>
                  </div>

                  <button
                    type="button"
                    onClick={() => onLoadCode(snippet, `${mod.id.toLowerCase()}_${fn.name}.tl`)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs font-medium text-slate-200 hover:text-white transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    <Play className="w-3 h-3 text-indigo-400" />
                    <span>Run in Playground</span>
                  </button>
                </div>

                <p className="text-sm text-slate-400 leading-relaxed max-w-2xl">
                  {fn.description}
                </p>

                {fn.example && (
                  <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
                    <div className="px-3.5 py-1.5 border-b border-slate-800/80 flex items-center justify-between text-[11px] text-slate-500">
                      <span className="font-mono">Example</span>
                      <button
                        type="button"
                        onClick={() => onCopy(`ex-${implKey}`, snippet)}
                        className="inline-flex items-center gap-1 hover:text-slate-200 transition-colors cursor-pointer"
                      >
                        {copiedKey === `ex-${implKey}` ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-400" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="p-3.5 font-mono text-[13px] leading-relaxed text-slate-200 overflow-x-auto">
                      {fn.example}
                    </pre>
                  </div>
                )}

                <div>
                  <button
                    type="button"
                    onClick={() => onToggleImpl(implKey)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-200 transition-colors cursor-pointer"
                  >
                    {isImplOpen ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                    <span>Implementation details</span>
                  </button>

                  {isImplOpen && (
                    <div className="mt-2.5 bg-slate-900/70 border border-slate-800 rounded-xl overflow-hidden">
                      <div className="px-3 py-1.5 border-b border-slate-800 flex items-center gap-4 text-xs">
                        <button
                          type="button"
                          onClick={() => onSetImplTab('typelang')}
                          className={`cursor-pointer py-0.5 transition-colors ${
                            implTab === 'typelang'
                              ? 'text-white font-semibold border-b border-indigo-400'
                              : 'text-slate-500 hover:text-slate-300'
                          }`}
                        >
                          TypeLang
                        </button>
                        <button
                          type="button"
                          onClick={() => onSetImplTab('js')}
                          className={`cursor-pointer py-0.5 transition-colors ${
                            implTab === 'js'
                              ? 'text-white font-semibold border-b border-indigo-400'
                              : 'text-slate-500 hover:text-slate-300'
                          }`}
                        >
                          JS Runtime
                        </button>
                      </div>
                      <pre className="p-3.5 font-mono text-xs leading-relaxed text-slate-300 overflow-x-auto">
                        {implTab === 'typelang' ? fn.typeLangImpl : fn.jsImpl}
                      </pre>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Full Module Source */}
      <section className="space-y-3 pt-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-xl font-semibold text-white tracking-tight">
            Module source
          </h2>
          <div className="flex items-center gap-4 text-xs">
            <button
              type="button"
              onClick={() => onSetModuleSourceTab('typelang')}
              className={`cursor-pointer pb-1 transition-colors ${
                moduleSourceTab === 'typelang'
                  ? 'text-white font-semibold border-b-2 border-indigo-400'
                  : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              TypeLang
            </button>
            <button
              type="button"
              onClick={() => onSetModuleSourceTab('js')}
              className={`cursor-pointer pb-1 transition-colors ${
                moduleSourceTab === 'js'
                  ? 'text-white font-semibold border-b-2 border-indigo-400'
                  : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              JS Runtime
            </button>
          </div>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
          <div className="px-4 py-2 border-b border-slate-800 flex items-center justify-between text-xs text-slate-500">
            <span className="font-mono">
              {moduleSourceTab === 'typelang'
                ? `${mod.name.toLowerCase()}.tl`
                : `${mod.name.toLowerCase()}.runtime.js`}
            </span>
            <button
              type="button"
              onClick={() =>
                onCopy(
                  `src-${mod.id}-${moduleSourceTab}`,
                  moduleSourceTab === 'typelang' ? mod.typeLangSource : mod.jsSource
                )
              }
              className="inline-flex items-center gap-1.5 hover:text-white transition-colors cursor-pointer"
            >
              {copiedKey === `src-${mod.id}-${moduleSourceTab}` ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
          <pre className="p-4 font-mono text-xs leading-relaxed text-slate-300 overflow-x-auto max-h-[28rem]">
            {moduleSourceTab === 'typelang' ? mod.typeLangSource : mod.jsSource}
          </pre>
        </div>
      </section>

      {/* Prev / Next Module Pager */}
      <nav
        aria-label="Module pagination"
        className="pt-8 border-t border-slate-800 grid grid-cols-2 gap-4"
      >
        <div>
          {prevModule && (
            <button
              type="button"
              onClick={() => onSelectModule(prevModule.id)}
              className="group text-left cursor-pointer"
            >
              <span className="text-xs text-slate-500 flex items-center gap-1">
                <ArrowLeft className="w-3 h-3" />
                Previous
              </span>
              <span className="block mt-0.5 font-mono text-sm text-slate-200 group-hover:text-indigo-300 transition-colors">
                {prevModule.name}
              </span>
            </button>
          )}
        </div>
        <div className="text-right">
          {nextModule && (
            <button
              type="button"
              onClick={() => onSelectModule(nextModule.id)}
              className="group text-right inline-block cursor-pointer"
            >
              <span className="text-xs text-slate-500 inline-flex items-center gap-1">
                Next
                <ArrowRight className="w-3 h-3" />
              </span>
              <span className="block mt-0.5 font-mono text-sm text-slate-200 group-hover:text-indigo-300 transition-colors">
                {nextModule.name}
              </span>
            </button>
          )}
        </div>
      </nav>
    </article>
  );
};
