import React, { useState, useEffect, useMemo } from 'react';
import {
  CheckCircle2,
  XCircle,
  MinusCircle,
  RotateCw,
  Search,
  ExternalLink,
  ChevronDown,
  ChevronRight,
  Info,
} from 'lucide-react';
import { EXAMPLES, ExampleProgram } from '../lang/examples';
import {
  verifyProgramParity,
  verifyExampleParity,
  ParityReport,
  BackendExecutionReport,
} from '../lang/parity';

interface ParityPanelProps {
  code: string;
  onSelectExample?: (ex: ExampleProgram) => void;
  onLoadCodeIntoEditor?: (code: string, name: string) => void;
}

type ParitySubView = 'current' | 'matrix';
type MatrixFilter = 'all' | 'console' | 'dom' | 'mismatches';

function BackendStatusBadge({ label, report }: { label: string; report: BackendExecutionReport }) {
  if (report.status === 'pass') {
    return (
      <span className="inline-flex items-center gap-1 text-emerald-400 font-medium whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>{label} Passed</span>
      </span>
    );
  }
  if (report.status === 'skipped') {
    return (
      <span className="inline-flex items-center gap-1 text-slate-400 whitespace-nowrap">
        <MinusCircle className="w-3.5 h-3.5 shrink-0" />
        <span>{label} Skipped</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-rose-400 font-medium whitespace-nowrap">
      <XCircle className="w-3.5 h-3.5 shrink-0" />
      <span>{label} Failed</span>
    </span>
  );
}

function formatCompactBackend(label: string, report: BackendExecutionReport): string {
  if (report.status === 'pass') return `${label}: ok`;
  if (report.status === 'skipped') return `${label}: skip`;
  return `${label}: fail`;
}

export const ParityPanel: React.FC<ParityPanelProps> = ({
  code,
  onSelectExample,
  onLoadCodeIntoEditor,
}) => {
  const [subView, setSubView] = useState<ParitySubView>('current');
  const [currentReport, setCurrentReport] = useState<ParityReport | null>(null);
  const [isRunningCurrent, setIsRunningCurrent] = useState<boolean>(false);

  const [matrixReports, setMatrixReports] = useState<Array<{ example: ExampleProgram; report: ParityReport }>>([]);
  const [isRunningMatrix, setIsRunningMatrix] = useState<boolean>(false);
  const [matrixProgress, setMatrixProgress] = useState<number>(0);
  const [matrixFilter, setMatrixFilter] = useState<MatrixFilter>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [expandedExampleId, setExpandedExampleId] = useState<string | null>(null);

  const runCurrentVerification = () => {
    setIsRunningCurrent(true);
    setTimeout(() => {
      const report = verifyProgramParity(code || '', {
        id: 'editor',
        name: 'Current Program',
      });
      setCurrentReport(report);
      setIsRunningCurrent(false);
    }, 20);
  };

  useEffect(() => {
    if (subView === 'current') {
      const timer = setTimeout(() => {
        runCurrentVerification();
      }, 120);
      return () => clearTimeout(timer);
    }
  }, [code, subView]);

  const runExamplesMatrix = () => {
    if (isRunningMatrix) return;
    setIsRunningMatrix(true);
    setMatrixProgress(0);
    setMatrixReports([]);

    const batchSize = 5;
    let index = 0;
    const accumulated: Array<{ example: ExampleProgram; report: ParityReport }> = [];

    const step = () => {
      const end = Math.min(index + batchSize, EXAMPLES.length);
      for (let i = index; i < end; i++) {
        const example = EXAMPLES[i];
        const report = verifyExampleParity(example);
        accumulated.push({ example, report });
      }
      index = end;
      setMatrixReports([...accumulated]);
      setMatrixProgress(index);

      if (index < EXAMPLES.length) {
        setTimeout(step, 10);
      } else {
        setIsRunningMatrix(false);
      }
    };

    setTimeout(step, 10);
  };

  useEffect(() => {
    if (subView === 'matrix' && matrixReports.length === 0 && !isRunningMatrix) {
      runExamplesMatrix();
    }
  }, [subView]);

  const filteredMatrix = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return matrixReports.filter(({ example, report }) => {
      if (matrixFilter === 'console' && report.kind !== 'console') return false;
      if (matrixFilter === 'dom' && report.kind !== 'dom') return false;
      if (matrixFilter === 'mismatches' && report.passed) return false;
      if (q) {
        const match =
          example.id.toLowerCase().includes(q) ||
          example.name.toLowerCase().includes(q) ||
          example.category.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [matrixReports, matrixFilter, searchQuery]);

  const matrixStats = useMemo(() => {
    const total = matrixReports.length;
    const passed = matrixReports.filter(m => m.report.passed).length;
    const consoleCount = matrixReports.filter(m => m.report.kind === 'console').length;
    const domCount = matrixReports.filter(m => m.report.kind === 'dom').length;
    const mismatchCount = total - passed;
    return { total, passed, consoleCount, domCount, mismatchCount };
  }, [matrixReports]);

  const handleOpenExample = (ex: ExampleProgram) => {
    if (onSelectExample) {
      onSelectExample(ex);
    } else if (onLoadCodeIntoEditor) {
      const text =
        ex.files && ex.files.length > 0
          ? ex.files.map(f => `// File: ${f.name}\n${f.content}`).join('\n\n')
          : ex.code || '';
      onLoadCodeIntoEditor(text, ex.name);
    }
  };

  const renderBackendColumn = (
    title: string,
    rep: BackendExecutionReport,
    mismatchLine?: number
  ) => (
    <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 flex flex-col min-w-0">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800 text-xs">
        <span className="font-semibold text-slate-200">{title}</span>
        <span className="font-mono tabular-nums text-slate-400 text-[11px]">
          {rep.durationMs.toFixed(1)} ms
        </span>
      </div>

      <div className="flex items-center justify-between gap-2 py-2 text-xs">
        <BackendStatusBadge label="" report={rep} />
        <span className="text-[11px] font-mono tabular-nums text-slate-400">
          {rep.lines.length} line{rep.lines.length === 1 ? '' : 's'}
        </span>
      </div>

      {rep.status === 'skipped' && rep.skipReason && (
        <div className="text-xs text-slate-400 bg-slate-900 border border-slate-800 rounded p-2.5">
          {rep.skipReason}
        </div>
      )}

      {rep.error && (
        <div className="text-xs text-rose-300 bg-rose-950/30 border border-rose-800/50 rounded p-2.5 font-mono break-words mb-2">
          {rep.error}
        </div>
      )}

      {rep.lines.length > 0 ? (
        <div className="bg-slate-900 border border-slate-800 rounded p-2 font-mono text-[11px] overflow-x-auto max-h-72 space-y-0.5 select-text">
          {rep.lines.map((line, i) => {
            const isMismatch = mismatchLine !== undefined && i === mismatchLine;
            return (
              <div
                key={i}
                className={`flex items-baseline gap-2 px-1.5 py-0.5 rounded ${
                  isMismatch ? 'bg-rose-950/60 text-rose-200' : 'text-slate-200'
                }`}
              >
                <span className="text-slate-500 tabular-nums select-none w-5 text-right shrink-0">
                  {i + 1}
                </span>
                <span className="whitespace-pre">{line === '' ? ' ' : line}</span>
              </div>
            );
          })}
        </div>
      ) : (
        rep.status !== 'skipped' &&
        !rep.error && (
          <div className="text-xs text-slate-500 italic py-4 text-center">
            No stdout produced.
          </div>
        )
      )}
    </div>
  );

  return (
    <div className="space-y-4 font-sans text-xs text-slate-200">
      {/* Header & Mode Switcher */}
      <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">
            Backend Parity Verifier
          </h2>
          <p className="text-slate-400 text-xs mt-0.5">
            Compares Evaluator, JavaScript, and LLVM SSA execution outputs line by line.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex items-center p-1 bg-slate-900 border border-slate-800 rounded-lg">
            <button
              onClick={() => setSubView('current')}
              className={`px-3 min-h-[44px] sm:min-h-[32px] py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                subView === 'current'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Current Program
            </button>
            <button
              onClick={() => setSubView('matrix')}
              className={`px-3 min-h-[44px] sm:min-h-[32px] py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                subView === 'matrix'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Examples Matrix ({EXAMPLES.length})
            </button>
          </div>
        </div>
      </div>

      {/* View 1: Current Program 3-Way Verification */}
      {subView === 'current' && (
        <div className="space-y-4">
          <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            {currentReport ? (
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs">
                  {currentReport.passed ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-400 font-semibold">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>All Checked Backends Agree</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-rose-400 font-semibold">
                      <XCircle className="w-4 h-4 shrink-0" />
                      <span>Parity Mismatch Detected</span>
                    </span>
                  )}
                </div>
                <div className="flex items-center flex-wrap gap-2 text-xs text-slate-400 font-mono tabular-nums">
                  <span>Mode: {currentReport.kind}</span>
                  <span aria-hidden="true">·</span>
                  <span>{currentReport.diagnosticsCount} diagnostic{currentReport.diagnosticsCount === 1 ? '' : 's'}</span>
                  <span aria-hidden="true">·</span>
                  <span>Total {currentReport.durationMs.toFixed(1)} ms</span>
                </div>
              </div>
            ) : (
              <span className="text-xs text-slate-400">Ready to verify current editor buffer.</span>
            )}

            <button
              onClick={runCurrentVerification}
              disabled={isRunningCurrent}
              className="inline-flex items-center justify-center gap-1.5 px-4 min-h-[44px] sm:min-h-[36px] py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RotateCw className={`w-3.5 h-3.5 ${isRunningCurrent ? 'animate-spin' : ''}`} />
              <span>{isRunningCurrent ? 'Verifying...' : 'Verify Current Code'}</span>
            </button>
          </div>

          {currentReport?.kind === 'dom' && (
            <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 text-xs text-slate-300 flex items-start gap-2.5">
              <Info className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
              <div>
                Browser DOM or Canvas APIs detected. JS Web codegen and Core-to-LLVM IR lowering are structurally verified; console VM stdout execution is skipped for interactive UI programs.
              </div>
            </div>
          )}

          {currentReport?.kind === 'error' && (
            <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 text-xs text-slate-300 flex items-start gap-2.5">
              <Info className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                This program is classified as an intentional compile-time diagnostic check. Backend runtime execution is skipped.
              </div>
            </div>
          )}

          {currentReport?.diff && (
            <div className="bg-rose-950/30 border border-rose-800/60 rounded-lg p-3 sm:p-4 space-y-2 text-xs">
              <div className="font-semibold text-rose-300">
                Mismatch: {currentReport.diff.mismatchKind}
              </div>
              <p className="text-rose-200 font-mono text-[11px]">{currentReport.diff.message}</p>
              {currentReport.diff.lineIndex !== undefined && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 font-mono text-[11px]">
                  <div className="text-slate-300">
                    Evaluator: {JSON.stringify(currentReport.diff.evaluator)}
                  </div>
                  <div className="text-slate-300">
                    JS: {JSON.stringify(currentReport.diff.js)}
                  </div>
                  <div className="text-slate-300">
                    LLVM: {JSON.stringify(currentReport.diff.llvm)}
                  </div>
                </div>
              )}
            </div>
          )}

          {currentReport && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
              {renderBackendColumn('Evaluator (Interpreter)', currentReport.evaluator, currentReport.diff?.lineIndex)}
              {renderBackendColumn('JavaScript Backend', currentReport.js, currentReport.diff?.lineIndex)}
              {renderBackendColumn('Core IR to LLVM VM', currentReport.llvm, currentReport.diff?.lineIndex)}
            </div>
          )}
        </div>
      )}

      {/* View 2: Full Examples Verification Matrix */}
      {subView === 'matrix' && (
        <div className="space-y-3">
          <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 sm:p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="Filter examples by id, name, or category..."
                  className="w-full min-h-[44px] sm:min-h-[36px] pl-9 pr-3 py-1.5 bg-slate-900 border border-slate-800 rounded-lg text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <button
                onClick={runExamplesMatrix}
                disabled={isRunningMatrix}
                className="inline-flex items-center justify-center gap-1.5 px-4 min-h-[44px] sm:min-h-[36px] py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RotateCw className={`w-3.5 h-3.5 ${isRunningMatrix ? 'animate-spin' : ''}`} />
                <span>
                  {isRunningMatrix
                    ? `Checking ${matrixProgress}/${EXAMPLES.length}...`
                    : `Run All ${EXAMPLES.length} Checks`}
                </span>
              </button>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-slate-800">
              <div className="inline-flex items-center flex-wrap gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
                {(
                  [
                    ['all', `All (${matrixStats.total})`],
                    ['console', `Console (${matrixStats.consoleCount})`],
                    ['dom', `DOM (${matrixStats.domCount})`],
                    ['mismatches', `Mismatches (${matrixStats.mismatchCount})`],
                  ] as Array<[MatrixFilter, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => setMatrixFilter(key)}
                    className={`px-2.5 min-h-[40px] sm:min-h-[28px] py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      matrixFilter === key
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="text-xs text-slate-400 font-mono tabular-nums">
                {matrixStats.passed}/{matrixStats.total} passed
                <span aria-hidden="true"> · </span>
                {matrixStats.mismatchCount} mismatch{matrixStats.mismatchCount === 1 ? '' : 'es'}
              </div>
            </div>
          </div>

          {/* Examples Rows */}
          <div className="bg-slate-950 border border-slate-800 rounded-lg divide-y divide-slate-800 overflow-hidden">
            {filteredMatrix.length === 0 ? (
              <div className="p-8 text-center text-slate-400 text-xs">
                {isRunningMatrix
                  ? 'Running verification sweep across built-in examples...'
                  : matrixFilter === 'mismatches' && matrixStats.mismatchCount === 0
                  ? 'Zero parity mismatches found across all checked examples.'
                  : 'No examples match the current search and filter.'}
              </div>
            ) : (
              filteredMatrix.map(({ example, report }) => {
                const isExpanded = expandedExampleId === example.id;
                return (
                  <div key={example.id} className="text-xs">
                    <div
                      onClick={() => setExpandedExampleId(isExpanded ? null : example.id)}
                      className="px-3 sm:px-4 py-2.5 min-h-[44px] flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-slate-900/70 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {report.passed ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                        ) : (
                          <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="font-medium text-slate-100 truncate">
                            {example.name}
                          </div>
                          <div className="text-[11px] text-slate-400 flex items-center flex-wrap gap-1.5 font-mono">
                            <span>{example.category}</span>
                            <span aria-hidden="true">·</span>
                            <span>{report.kind}</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0 font-mono text-[11px] tabular-nums">
                        <span className="text-slate-300">
                          {formatCompactBackend('EV', report.evaluator)}
                          {' · '}
                          {formatCompactBackend('JS', report.js)}
                          {' · '}
                          {formatCompactBackend('LLVM', report.llvm)}
                        </span>
                        <span className="text-slate-400 w-16 text-right">
                          {report.durationMs.toFixed(1)} ms
                        </span>
                        {isExpanded ? (
                          <ChevronDown className="w-4 h-4 text-slate-400" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-slate-400" />
                        )}
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="px-3 sm:px-4 py-3 bg-slate-900/60 border-t border-slate-800 space-y-2.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="text-[11px] text-slate-400 font-mono">
                            id: {example.id} · diagnostics: {report.diagnosticsCount}
                          </div>
                          {(onSelectExample || onLoadCodeIntoEditor) && (
                            <button
                              onClick={e => {
                                e.stopPropagation();
                                handleOpenExample(example);
                              }}
                              className="inline-flex items-center gap-1.5 px-3 min-h-[36px] py-1 text-xs font-medium rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors cursor-pointer"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              <span>Load in Editor</span>
                            </button>
                          )}
                        </div>

                        {report.diff && (
                          <div className="p-2.5 rounded bg-rose-950/40 border border-rose-800/50 text-rose-200 font-mono text-[11px]">
                            {report.diff.message}
                          </div>
                        )}

                        {report.kind === 'console' && report.llvm.lines.length > 0 && (
                          <pre className="bg-slate-950 border border-slate-800 rounded p-2.5 text-[11px] font-mono text-slate-300 overflow-x-auto max-h-40 whitespace-pre">
                            {report.llvm.lines.join('\n')}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
