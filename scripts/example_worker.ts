import { parentPort, workerData } from 'node:worker_threads';
import { EXAMPLES, ExampleProgram, ExampleVerificationKind } from '../src/lang/examples';
import { verifyExampleParity, getExampleSourceCode, normalizeStdoutChunks } from '../src/lang/parity';
import { Lexer } from '../src/lang/lexer';
import { Parser } from '../src/lang/parser';
import { JSCodeGenerator } from '../src/lang/codegen_js';
import { JSSandbox } from '../src/lang/js_runtime';
import { sharedNetBridge } from '../src/lang/net_bridge';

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

export async function checkSingleExampleAsync(ex: ExampleProgram, index: number): Promise<ExampleCheckResult> {
  const base = checkSingleExample(ex, index);
  if (base.passed || base.kind !== 'console') return base;
  const source = getExampleSourceCode(ex);
  if (!/\b(Async|Thread|Channel)\./.test(source)) return base;

  const start = performance.now();
  try {
    const syncReport = verifyExampleParity(ex);
    if (syncReport.evaluator.status === 'fail' || syncReport.llvm.status === 'fail') {
      return base;
    }
    const ast = new Parser(new Lexer(source).tokenize()).parseProgram();
    const jsCode = new JSCodeGenerator().generate(ast, { target: 'node', includePrelude: true });
    const jsRes = await JSSandbox.executeAsync(jsCode);
    if (jsRes.error) {
      return { ...base, error: jsRes.error };
    }
    const jsLines = normalizeStdoutChunks(jsRes.stdout || [], '');
    const expected = ex.expectedStdout;
    if (expected) {
      const maxLen = Math.max(expected.length, jsLines.length);
      for (let i = 0; i < maxLen; i++) {
        if (expected[i] !== jsLines[i]) {
          return {
            ...base,
            error: `JS (async) diverged from expected output at line ${i + 1}: expected ${JSON.stringify(expected[i] ?? '<EOF>')}, got ${JSON.stringify(jsLines[i] ?? '<EOF>')}`,
          };
        }
      }
    }
    return {
      ...base,
      passed: true,
      error: undefined,
      durationMs: base.durationMs + Math.round(performance.now() - start),
    };
  } catch (err: any) {
    return { ...base, error: err?.message || String(err) };
  }
}

if (parentPort && workerData && Array.isArray(workerData.indices)) {
  if (process.env.TYPELANG_REAL_SLEEP !== '1') {
    (globalThis as any).__tlMockSleep = true;
    sharedNetBridge.setSleepOverride(() => {});
  }
  const indices: number[] = workerData.indices;
  Promise.all(indices.map(idx => checkSingleExampleAsync(EXAMPLES[idx], idx))).then(results => {
    parentPort!.postMessage(results);
  });
}
