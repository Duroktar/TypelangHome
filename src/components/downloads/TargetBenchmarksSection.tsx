import React, { useEffect, useMemo, useState } from 'react';
import { Gauge, AlertCircle } from 'lucide-react';

export interface BenchmarkTargetResult {
  target: string;
  label: string;
  category: 'native' | 'wasm' | 'js' | 'interpreter';
  compileMs: number;
  runMs: number;
  minMs: number;
  maxMs: number;
  sizeBytes: number;
  runs: number;
  status: 'ok' | 'skipped' | 'error';
  note?: string;
}

export interface BenchmarkWorkload {
  id: string;
  name: string;
  description: string;
  expectedOutput: string;
  results: BenchmarkTargetResult[];
}

export interface BenchmarkReport {
  version: string;
  measuredAt: string;
  environment: {
    os: string;
    arch: string;
    cpus: number;
    node: string;
    clang: string | null;
    gcc: string | null;
  };
  workloads: BenchmarkWorkload[];
}

type MetricKey = 'runMs' | 'compileMs' | 'sizeBytes';

const BASE_URL =
  (typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.BASE_URL) ||
  '/';
const BENCHMARKS_URL = `${BASE_URL.endsWith('/') ? BASE_URL : `${BASE_URL}/`}downloads/benchmarks.json`;

const CATEGORY_BAR_CLASS: Record<BenchmarkTargetResult['category'], string> = {
  wasm: 'bg-emerald-500',
  native: 'bg-indigo-500',
  js: 'bg-sky-500',
  interpreter: 'bg-slate-500',
};

const CATEGORY_LABEL: Record<BenchmarkTargetResult['category'], string> = {
  wasm: 'WASM',
  native: 'Native',
  js: 'JS Engine',
  interpreter: 'TS Interpreter',
};

function formatMetric(value: number, metric: MetricKey): string {
  if (metric === 'sizeBytes') {
    if (value < 1024) return `${value} B`;
    return `${(value / 1024).toFixed(1)} KB`;
  }
  if (value === 0) return '0 ms';
  if (value < 1) return `${value.toFixed(2)} ms`;
  if (value < 100) return `${value.toFixed(1)} ms`;
  return `${Math.round(value)} ms`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

export const TargetBenchmarksSection: React.FC = () => {
  const [report, setReport] = useState<BenchmarkReport | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [workloadId, setWorkloadId] = useState<string>('');
  const [metric, setMetric] = useState<MetricKey>('runMs');
  const [useLogScale, setUseLogScale] = useState<boolean>(true);

  useEffect(() => {
    let active = true;
    fetch(BENCHMARKS_URL, { cache: 'no-store' })
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<BenchmarkReport>;
      })
      .then(data => {
        if (!active) return;
        setReport(data);
        if (data.workloads.length > 0) {
          setWorkloadId(data.workloads[0].id);
        }
        setLoadState('ready');
      })
      .catch(() => {
        if (!active) return;
        setLoadState('error');
      });
    return () => {
      active = false;
    };
  }, []);

  const activeWorkload = useMemo(() => {
    if (!report) return null;
    return report.workloads.find(w => w.id === workloadId) ?? report.workloads[0] ?? null;
  }, [report, workloadId]);

  const sortedResults = useMemo(() => {
    if (!activeWorkload) return [];
    return [...activeWorkload.results]
      .filter(r => r.status === 'ok')
      .sort((a, b) => a[metric] - b[metric]);
  }, [activeWorkload, metric]);

  const { fastest, barWidth } = useMemo(() => {
    if (sortedResults.length === 0) {
      return { fastest: 0, barWidth: () => 0 };
    }
    const values = sortedResults.map(r => r[metric]);
    const minVal = Math.max(0.01, Math.min(...values));
    const maxVal = Math.max(minVal, ...values);
    const logMin = Math.log10(minVal) - 0.15;
    const logMax = Math.log10(maxVal);
    const span = Math.max(0.1, logMax - logMin);

    return {
      fastest: sortedResults[0][metric],
      barWidth: (val: number) => {
        if (val <= 0) return 2;
        if (useLogScale) {
          const pct = ((Math.log10(Math.max(0.01, val)) - logMin) / span) * 100;
          return Math.max(3, Math.min(100, pct));
        }
        return Math.max(2, Math.min(100, (val / maxVal) * 100));
      },
    };
  }, [sortedResults, metric, useLogScale]);

  return (
    <section id="benchmarks" className="scroll-mt-20 mt-16 pt-12 border-t border-slate-800">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="max-w-3xl">
          <div className="flex items-center gap-2 text-emerald-400 text-xs font-semibold uppercase tracking-wider">
            <Gauge className="w-4 h-4 shrink-0" />
            <span>Measured Target Performance</span>
          </div>
          <h2 className="mt-2 text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Compilation Target Benchmarks
          </h2>
          <p className="mt-2.5 text-sm sm:text-base text-slate-400 leading-relaxed">
            Real measurements across all 7 TypeLang execution targets on {report ? report.workloads.length : 'nine'} diverse compute, memory, and algorithmic workloads.
            Every target is verified for identical stdout before timing. Lower is better.
          </p>
        </div>

        {report && (
          <p className="text-xs font-mono text-slate-400 whitespace-nowrap shrink-0">
            Measured {formatDate(report.measuredAt)}
          </p>
        )}
      </div>

      {loadState === 'loading' && (
        <div className="mt-6 rounded-xl border border-slate-800 bg-slate-900 p-6 text-sm text-slate-400 font-mono">
          Loading benchmark report…
        </div>
      )}

      {loadState === 'error' && (
        <div className="mt-6 rounded-xl border border-slate-800 bg-slate-900 p-6 flex items-center gap-3 text-sm text-slate-400">
          <AlertCircle className="w-5 h-5 text-amber-400 shrink-0" />
          <span>
            Benchmark data not found. Run{' '}
            <code className="font-mono text-slate-200">npx tsx scripts/benchmark_targets.ts</code>{' '}
            to generate fresh measurements.
          </span>
        </div>
      )}

      {loadState === 'ready' && report && activeWorkload && (
        <div className="mt-6 rounded-xl border border-slate-800 bg-slate-900 overflow-hidden">
          {/* Controls bar */}
          <div className="p-4 sm:p-5 border-b border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div
              role="tablist"
              aria-label="Benchmark Workload"
              className="flex flex-wrap gap-1.5"
            >
              {report.workloads.map(w => {
                const isSelected = w.id === activeWorkload.id;
                return (
                  <button
                    key={w.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => setWorkloadId(w.id)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      isSelected
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
                    }`}
                  >
                    {w.name}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <div
                role="tablist"
                aria-label="Benchmark Metric"
                className="inline-flex rounded-md bg-slate-950 border border-slate-800 p-0.5"
              >
                {(
                  [
                    ['runMs', 'Runtime'],
                    ['compileMs', 'Compile'],
                    ['sizeBytes', 'Size'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={metric === key}
                    onClick={() => setMetric(key)}
                    className={`px-2.5 py-1 rounded text-xs font-medium transition-colors cursor-pointer ${
                      metric === key ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                aria-pressed={useLogScale}
                onClick={() => setUseLogScale(prev => !prev)}
                className={`px-2.5 py-1.5 rounded-md text-xs font-mono border transition-colors cursor-pointer ${
                  useLogScale
                    ? 'border-indigo-500/60 bg-indigo-500/10 text-indigo-300'
                    : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-white'
                }`}
              >
                {useLogScale ? 'Log scale' : 'Linear'}
              </button>
            </div>
          </div>

          {/* Active workload header + bars */}
          <div className="p-5 sm:p-6">
            <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 mb-5">
              <div>
                <h3 className="text-base font-semibold text-white">{activeWorkload.name}</h3>
                <p className="text-xs text-slate-400 mt-0.5">{activeWorkload.description}</p>
              </div>
              <span className="text-[11px] font-mono text-slate-500 shrink-0">
                stdout: {activeWorkload.expectedOutput}
              </span>
            </div>

            <div className="space-y-3.5">
              {sortedResults.map((res, idx) => {
                const value = res[metric];
                const ratio =
                  metric === 'runMs' && fastest > 0 && value > fastest
                    ? `${(value / fastest).toFixed(1)}×`
                    : idx === 0
                      ? 'fastest'
                      : fastest > 0 && value > 0
                        ? `${(value / fastest).toFixed(1)}×`
                        : '—';
                const pct = barWidth(value);

                return (
                  <div key={res.target} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                    <div className="sm:col-span-4 min-w-0">
                      <div className="flex items-center justify-between sm:justify-start gap-2">
                        <span className="text-sm font-medium text-slate-100 truncate">
                          {res.label}
                        </span>
                        <span className="text-[10px] font-mono text-slate-500 shrink-0">
                          {CATEGORY_LABEL[res.category]}
                        </span>
                      </div>
                      {res.note && (
                        <p className="text-[11px] text-slate-500 truncate">{res.note}</p>
                      )}
                    </div>

                    <div className="sm:col-span-6 flex items-center gap-3">
                      <div className="flex-1 h-5 rounded bg-slate-950 border border-slate-800/80 overflow-hidden">
                        <div
                          className={`h-full rounded-r transition-all duration-300 ${CATEGORY_BAR_CLASS[res.category]}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>

                    <div className="sm:col-span-2 flex sm:flex-col items-baseline sm:items-end justify-between text-right font-mono tabular-nums">
                      <span className="text-xs sm:text-sm font-semibold text-white">
                        {formatMetric(value, metric)}
                      </span>
                      <span
                        className={`text-[10px] ${
                          idx === 0 ? 'text-emerald-400' : 'text-slate-500'
                        }`}
                      >
                        {ratio}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Environment footer */}
            <div className="mt-6 pt-4 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 text-[11px] font-mono text-slate-500">
              <span>
                {report.environment.os} · {report.environment.arch} · {report.environment.cpus} vCPU ·
                Node {report.environment.node}
              </span>
              <span>
                {report.environment.clang || 'Clang N/A'}
                {report.environment.gcc ? ` · ${report.environment.gcc}` : ''}
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
