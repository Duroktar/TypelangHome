// ============================================================================
// TypeLang Unified Test Runner & Profiler
// ============================================================================
// Usage:
//   tsx scripts/test_runner.ts [options]
//
// Presets:
//   (default)        Fast tier: unit, llvm-unit, core
//   --smoke          Fast tier + 5-example smoke check
//   --all            Full sweep: unit-full, llvm-unit, core, cli, codegen, examples
//
// Options:
//   --suite=<list>   Comma-separated suites:
//                    unit, unit-full, llvm-unit, core, cli, codegen, smoke, examples
//   --filter=<str>   Case-insensitive substring filter applied across supported suites
//   --bail           Stop executing remaining suites after the first failure
//   --no-parallel    Disable worker-thread parallelization in full example sweep
//   --verbose, -v    Show per-test passing logs and diagnostics
//   --help, -h       Display usage information

import { runCompilerTestSuite } from '../src/lang/tests';
import { runModuleSystemTests } from '../src/lang/tests_modules';
import { runDebuggerTests } from '../src/lang/tests_debugger';
import { runLLVMUnitTests } from '../src/lang/tests_llvm';
import { runCodegenTestSuite } from '../src/lang/tests_codegen';
import { runCoreTests } from './test_core';
import { runCliTests } from './test_cli';
import { runExampleTests } from './test_examples';
import { sharedNetBridge } from '../src/lang/net_bridge';

export type SuiteName =
  | 'unit'
  | 'unit-full'
  | 'modules'
  | 'debugger'
  | 'llvm-unit'
  | 'core'
  | 'cli'
  | 'codegen'
  | 'smoke'
  | 'examples';

export interface UnifiedRunOptions {
  suites?: SuiteName[];
  all?: boolean;
  smoke?: boolean;
  filter?: string;
  bail?: boolean;
  parallel?: boolean;
  verbose?: boolean;
}

export interface SuiteExecutionRecord {
  suite: SuiteName;
  total: number;
  passed: number;
  failed: number;
  durationMs: number;
  notes?: string;
  errors: string[];
}

const VALID_SUITES = new Set<SuiteName>([
  'unit',
  'unit-full',
  'modules',
  'debugger',
  'llvm-unit',
  'core',
  'cli',
  'codegen',
  'smoke',
  'examples',
]);

function printHelp(): void {
  console.log(`TypeLang Unified Test Runner

Usage:
  tsx scripts/test_runner.ts [options]

Presets:
  (default)        Fast core tier (unit + llvm-unit + core)
  --smoke          Fast core tier + 5 curated smoke examples
  --all            Full verification sweep (unit-full, llvm-unit, core, cli, codegen, examples)

Options:
  --suite=<list>   Comma-separated list of suites:
                   unit, unit-full, llvm-unit, core, cli, codegen, smoke, examples
  --filter=<str>   Filter tests matching substring
  --bail           Abort remaining suites on first failure
  --no-parallel    Run examples sequentially instead of worker pool
  --verbose, -v    Print detailed per-test output
  --help, -h       Show this help
`);
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export async function runTestSuites(options: UnifiedRunOptions = {}): Promise<{
  passed: boolean;
  totalDurationMs: number;
  records: SuiteExecutionRecord[];
}> {
  const totalStart = performance.now();
  const filter = options.filter;
  const verbose = Boolean(options.verbose);
  const parallel = options.parallel !== false;

  let suites: SuiteName[];
  if (options.suites && options.suites.length > 0) {
    suites = options.suites;
  } else if (options.all) {
    suites = ['unit-full', 'modules', 'debugger', 'llvm-unit', 'core', 'cli', 'codegen', 'examples'];
  } else if (options.smoke) {
    suites = ['unit', 'modules', 'debugger', 'llvm-unit', 'core', 'smoke'];
  } else {
    suites = ['unit', 'modules', 'debugger', 'llvm-unit', 'core'];
  }

  const records: SuiteExecutionRecord[] = [];
  let aborted = false;

  const useRealSleep = process.env.TYPELANG_REAL_SLEEP === '1';
  const prevGlobalMock = (globalThis as any).__tlMockSleep;
  if (!useRealSleep) {
    (globalThis as any).__tlMockSleep = true;
    sharedNetBridge.setSleepOverride(() => {});
  }

  try {
  for (const suite of suites) {
    if (aborted) break;
    const t0 = performance.now();
    let rec: SuiteExecutionRecord;

    switch (suite) {
      case 'unit':
      case 'unit-full': {
        const mode = suite === 'unit-full' ? 'full' : 'fast';
        const results = runCompilerTestSuite({ mode, filter });
        const failedResults = results.filter(r => !r.passed);
        rec = {
          suite,
          total: results.length,
          passed: results.length - failedResults.length,
          failed: failedResults.length,
          durationMs: Math.round(performance.now() - t0),
          notes: mode === 'fast' ? 'fast mode' : '7-stage full check',
          errors: failedResults.map(f => `[${f.test.id}] ${f.test.name}: ${f.errorMessage}`),
        };
        break;
      }

      case 'modules': {
        const res = runModuleSystemTests({ filter, verbose });
        rec = {
          suite,
          total: res.total,
          passed: res.passed,
          failed: res.failed,
          durationMs: Math.round(performance.now() - t0),
          errors: res.errors,
        };
        break;
      }

      case 'debugger': {
        const res = runDebuggerTests({ filter, verbose });
        rec = {
          suite,
          total: res.total,
          passed: res.passed,
          failed: res.failed,
          durationMs: Math.round(performance.now() - t0),
          errors: res.errors,
        };
        break;
      }

      case 'llvm-unit': {
        const res = runLLVMUnitTests({ filter });
        rec = {
          suite,
          total: res.total,
          passed: res.passed,
          failed: res.failed,
          durationMs: Math.round(performance.now() - t0),
          errors: res.errors,
        };
        break;
      }

      case 'core': {
        const res = runCoreTests({ filter, verbose });
        rec = {
          suite,
          total: res.total,
          passed: res.passed,
          failed: res.failed,
          durationMs: res.durationMs,
          errors: res.errors,
        };
        break;
      }

      case 'cli': {
        const res = await runCliTests({ filter, verbose });
        rec = {
          suite,
          total: res.total,
          passed: res.passed,
          failed: res.failed,
          durationMs: res.durationMs,
          errors: res.errors,
        };
        break;
      }

      case 'codegen': {
        const res = runCodegenTestSuite({ filter, verbose });
        rec = {
          suite,
          total: res.total,
          passed: res.passed,
          failed: res.failed,
          durationMs: res.durationMs,
          notes: 'LLVM IR',
          errors: res.errors,
        };
        break;
      }

      case 'smoke':
      case 'examples': {
        const smoke = suite === 'smoke';
        const res = await runExampleTests({ smoke, filter, parallel, verbose });
        rec = {
          suite,
          total: res.total,
          passed: res.passed,
          failed: res.failed,
          durationMs: res.durationMs,
          notes: smoke ? '5 curated smoke' : parallel ? 'parallel single-pass' : 'sequential single-pass',
          errors: res.errors,
        };
        break;
      }
    }

    records.push(rec);

    if (rec.failed > 0) {
      console.log(`❌ [${rec.suite}] ${rec.passed}/${rec.total} passed (${formatMs(rec.durationMs)})`);
      for (const err of rec.errors.slice(0, verbose ? rec.errors.length : 10)) {
        console.log(`   - ${err}`);
      }
      if (!verbose && rec.errors.length > 10) {
        console.log(`   ... and ${rec.errors.length - 10} more error(s) (re-run with --verbose)`);
      }
      if (options.bail) {
        aborted = true;
      }
    } else {
      const noteStr = rec.notes ? ` (${rec.notes})` : '';
      console.log(`✅ [${rec.suite}] ${rec.passed}/${rec.total} passed in ${formatMs(rec.durationMs)}${noteStr}`);
    }
  }
  } finally {
    if (!useRealSleep) {
      sharedNetBridge.setSleepOverride(null);
      if (prevGlobalMock === undefined) {
        delete (globalThis as any).__tlMockSleep;
      } else {
        (globalThis as any).__tlMockSleep = prevGlobalMock;
      }
    }
  }

  const totalDurationMs = Math.round(performance.now() - totalStart);
  const allPassed = records.every(r => r.failed === 0);

  if (records.length > 1) {
    console.log('\nSuite Summary:');
    console.log('Suite       | Passed | Duration | Notes');
    console.log('------------+--------+----------+-----------------------');
    for (const r of records) {
      const sCol = r.suite.padEnd(11);
      const pCol = `${r.passed}/${r.total}`.padEnd(6);
      const dCol = formatMs(r.durationMs).padEnd(8);
      console.log(`${sCol} | ${pCol} | ${dCol} | ${r.failed === 0 ? (r.notes || 'OK') : `FAILED (${r.failed})`}`);
    }
    console.log(`Total time: ${formatMs(totalDurationMs)}`);
  }

  return { passed: allPassed, totalDurationMs, records };
}

export function parseRunnerArgs(argv: string[]): UnifiedRunOptions & { help?: boolean } {
  const opts: UnifiedRunOptions & { help?: boolean } = {};
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--all') opts.all = true;
    else if (arg === '--smoke') opts.smoke = true;
    else if (arg === '--bail') opts.bail = true;
    else if (arg === '--no-parallel') opts.parallel = false;
    else if (arg === '--verbose' || arg === '-v') opts.verbose = true;
    else if (arg.startsWith('--filter=')) opts.filter = arg.slice(9);
    else if (arg.startsWith('--suite=')) {
      const raw = arg
        .slice(8)
        .split(',')
        .map(s => s.trim())
        .filter(Boolean) as SuiteName[];
      for (const s of raw) {
        if (!VALID_SUITES.has(s)) {
          throw new Error(`Unknown test suite "${s}". Valid suites: ${Array.from(VALID_SUITES).join(', ')}`);
        }
      }
      opts.suites = raw;
    }
  }
  return opts;
}

if (process.argv[1]?.endsWith('test_runner.ts')) {
  let parsed: UnifiedRunOptions & { help?: boolean };
  try {
    parsed = parseRunnerArgs(process.argv.slice(2));
  } catch (err: any) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }

  if (parsed.help) {
    printHelp();
    process.exit(0);
  }

  runTestSuites(parsed)
    .then(res => {
      process.exit(res.passed ? 0 : 1);
    })
    .catch(err => {
      console.error('Fatal test runner error:', err);
      process.exit(1);
    });
}
