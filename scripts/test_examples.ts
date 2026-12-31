import * as os from 'node:os';
import { Worker } from 'node:worker_threads';
import { EXAMPLES } from '../src/lang/examples';
import { checkSingleExampleAsync, ExampleCheckResult } from './example_worker';

export const SMOKE_EXAMPLE_IDS = new Set([
  'gadt_eval',
  'records_methods',
  'pattern_matching',
  'monads_do_where',
  '45_typechecker_stress_test',
]);

export interface ExampleSuiteOptions {
  smoke?: boolean;
  filter?: string;
  parallel?: boolean;
  verbose?: boolean;
}

export interface ExampleSuiteSummary {
  total: number;
  passed: number;
  failed: number;
  durationMs: number;
  results: ExampleCheckResult[];
  errors: string[];
}

async function runIndicesInWorkers(indices: number[]): Promise<ExampleCheckResult[]> {
  const cpuCount = Math.max(1, Math.min(4, os.cpus().length || 2));
  const workerCount = Math.min(cpuCount, indices.length);
  if (workerCount <= 1) {
    return Promise.all(indices.map(idx => checkSingleExampleAsync(EXAMPLES[idx], idx)));
  }

  const buckets: number[][] = Array.from({ length: workerCount }, () => []);
  indices.forEach((idx, pos) => {
    buckets[pos % workerCount].push(idx);
  });

  const workerUrl = new URL('./example_worker.ts', import.meta.url);
  const promises = buckets.map(bucket => {
    return new Promise<ExampleCheckResult[]>((resolve, reject) => {
      const worker = new Worker(workerUrl, {
        workerData: { indices: bucket },
        execArgv: process.execArgv.length > 0 ? process.execArgv : ['--import', 'tsx'],
      });
      worker.on('message', (data: ExampleCheckResult[]) => resolve(data));
      worker.on('error', err => reject(err));
      worker.on('exit', code => {
        if (code !== 0) {
          reject(new Error(`Example worker exited with code ${code}`));
        }
      });
    });
  });

  const chunked = await Promise.all(promises);
  return chunked.flat().sort((a, b) => a.index - b.index);
}

export async function runExampleTests(options: ExampleSuiteOptions = {}): Promise<ExampleSuiteSummary> {
  const start = performance.now();
  const filterLower = options.filter?.trim().toLowerCase();

  const selectedIndices: number[] = [];
  EXAMPLES.forEach((ex, idx) => {
    if (options.smoke && !SMOKE_EXAMPLE_IDS.has(ex.id)) return;
    if (filterLower) {
      const match =
        ex.id.toLowerCase().includes(filterLower) ||
        ex.name.toLowerCase().includes(filterLower) ||
        ex.category.toLowerCase().includes(filterLower);
      if (!match) return;
    }
    selectedIndices.push(idx);
  });

  let results: ExampleCheckResult[];
  const useParallel = options.parallel !== false && selectedIndices.length >= 10;

  if (useParallel) {
    try {
      results = await runIndicesInWorkers(selectedIndices);
    } catch {
      // Safe fallback to single-process execution if worker loader flags differ
      results = await Promise.all(selectedIndices.map(idx => checkSingleExampleAsync(EXAMPLES[idx], idx)));
    }
  } else {
    results = await Promise.all(selectedIndices.map(idx => checkSingleExampleAsync(EXAMPLES[idx], idx)));
  }

  const errors: string[] = [];
  for (const r of results) {
    if (!r.passed) {
      errors.push(`Example ${r.index + 1} (${r.name}): ${r.error}`);
    } else if (options.verbose) {
      console.log(`  ✓ Example ${r.index + 1} (${r.name}) [${r.durationMs}ms]`);
    }
  }

  const passed = results.filter(r => r.passed).length;
  const failed = results.length - passed;
  return {
    total: results.length,
    passed,
    failed,
    durationMs: Math.round(performance.now() - start),
    results,
    errors,
  };
}

if (process.argv[1]?.endsWith('test_examples.ts')) {
  const args = process.argv.slice(2);
  const smoke = args.includes('--smoke');
  const verbose = args.includes('--verbose') || args.includes('-v');
  const parallel = !args.includes('--no-parallel');
  const filterArg = args.find(a => a.startsWith('--filter='))?.slice(9);

  runExampleTests({ smoke, verbose, parallel, filter: filterArg }).then(res => {
    const consoleCount = res.results.filter(r => r.kind === 'console').length;
    const domCount = res.results.filter(r => r.kind === 'dom').length;
    const errorCount = res.results.filter(r => r.kind === 'error').length;
    if (res.failed > 0) {
      console.error(`❌ ${res.failed}/${res.total} example parity checks failed (${res.durationMs}ms):`);
      res.errors.forEach(e => console.error(`  - ${e}`));
      process.exit(1);
    }
    console.log(
      `✅ ${res.passed}/${res.total} ${smoke ? 'smoke ' : ''}examples passed (${consoleCount} console 3-way parity, ${domCount} dom codegen, ${errorCount} expected errors; ${res.durationMs}ms)`
    );
    process.exit(0);
  });
}
