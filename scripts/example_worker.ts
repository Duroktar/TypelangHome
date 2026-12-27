import { parentPort, workerData } from 'node:worker_threads';
import { EXAMPLES, ExampleProgram, ExampleVerificationKind } from '../src/lang/examples';
import { verifyExampleParity } from '../src/lang/parity';

export interface ExampleCheckResult {
  index: number;
  id: string;
  name: string;
  kind: ExampleVerificationKind;
  passed: boolean;
  typecheckPassed: boolean;
  llvmPassed: boolean;
  diagnosticsCount: number;
  exitCode?: number;
  error?: string;
  durationMs: number;
}

export function checkSingleExample(ex: ExampleProgram, index: number): ExampleCheckResult {
  const start = performance.now();
  try {
    const report = verifyExampleParity(ex);
    const typecheckPassed =
      report.kind === 'error'
        ? report.passed
        : !report.diff ||
          (report.diff.mismatchKind !== 'parse-error' && report.diff.mismatchKind !== 'type-error');
    const llvmPassed = report.llvm.status !== 'fail';
    const error =
      report.diff?.message ||
      report.llvm.error ||
      report.js.error ||
      report.evaluator.error;

    return {
      index,
      id: ex.id,
      name: ex.name,
      kind: report.kind,
      passed: report.passed,
      typecheckPassed,
      llvmPassed,
      diagnosticsCount: report.diagnosticsCount,
      exitCode: report.llvm.exitCode,
      error: report.passed ? undefined : error || 'Verification failed',
      durationMs: Math.round(performance.now() - start),
    };
  } catch (err: any) {
    return {
      index,
      id: ex.id,
      name: ex.name,
      kind: ex.verificationKind ?? (ex.expectsErrors ? 'error' : 'console'),
      passed: false,
      typecheckPassed: false,
      llvmPassed: false,
      diagnosticsCount: 0,
      error: err?.message || String(err),
      durationMs: Math.round(performance.now() - start),
    };
  }
}

if (parentPort && workerData && Array.isArray(workerData.indices)) {
  const indices: number[] = workerData.indices;
  const results = indices.map(idx => checkSingleExample(EXAMPLES[idx], idx));
  parentPort.postMessage(results);
}
