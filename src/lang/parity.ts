import { Lexer } from './lexer';
import { Parser } from './parser';
import { TypeChecker } from './checker';
import { Evaluator } from './evaluator';
import { JSCodeGenerator } from './codegen_js';
import { JSSandbox } from './js_runtime';
import { CoreLowerer } from './core_lower';
import { CoreLLVMCodeGen } from './core_codegen_llvm';
import { LLVMInterpreter } from './llvm_interpreter';
import { Program } from './ast';
import { Diagnostic } from './types';
import { ExampleProgram, ExampleVerificationKind } from './examples/types';
import { VirtualSystemHost } from './vfs';
import { ProjectWorkspace } from './workspace';
import { compileAndBundleWorkspace } from './bundler';
import { findManifestInHost, MANIFEST_FILENAMES } from './manifest';

export type ParityStatus = 'pass' | 'fail' | 'skipped';

export interface BackendExecutionReport {
  status: ParityStatus;
  lines: string[];
  durationMs: number;
  exitCode?: number;
  error?: string;
  skipReason?: string;
}

export interface StdoutDiff {
  mismatchKind:
    | 'parse-error'
    | 'type-error'
    | 'ir-error'
    | 'runtime-error'
    | 'empty-output'
    | 'expected-mismatch'
    | 'backend-mismatch';
  lineIndex?: number;
  expected?: string;
  evaluator?: string;
  js?: string;
  llvm?: string;
  message: string;
}

export interface ParityReport {
  id: string;
  name: string;
  category?: string;
  kind: ExampleVerificationKind;
  passed: boolean;
  durationMs: number;
  diagnosticsCount: number;
  evaluator: BackendExecutionReport;
  js: BackendExecutionReport;
  llvm: BackendExecutionReport;
  expectedStdout?: string[];
  expectedSubstrings?: string[];
  diff?: StdoutDiff;
}

export interface VerifyParityOptions {
  id?: string;
  name?: string;
  category?: string;
  kind?: ExampleVerificationKind;
  expectsErrors?: boolean;
  expectedStdout?: string[];
  expectedSubstrings?: string[];
  jsTarget?: 'node' | 'browser';
  allowEmptyStdout?: boolean;
}

const DOM_SIGNATURES = [
  'document.',
  'window.',
  'getContext',
  'DOM.',
  'Raylib.',
  'ImGui.',
  'Canvas.',
  'requestAnimationFrame',
  'alert(',
  'VDom',
  'WebAudio',
];

export function classifyProgram(sourceCode: string, meta?: { category?: string; expectsErrors?: boolean; verificationKind?: ExampleVerificationKind }): ExampleVerificationKind {
  if (meta?.verificationKind) return meta.verificationKind;
  if (meta?.expectsErrors) return 'error';
  const cat = meta?.category || '';
  if (cat.includes('DOM') || cat.includes('Web') || cat.includes('Games')) {
    return 'dom';
  }
  if (DOM_SIGNATURES.some(sig => sourceCode.includes(sig))) {
    return 'dom';
  }
  return 'console';
}

export function getExampleSourceCode(ex: ExampleProgram): string {
  if (ex.files && ex.files.length > 0) {
    return ex.files.map(f => `// File: ${f.name}\n${f.content}`).join('\n\n');
  }
  return ex.code || '';
}

export function normalizeStdoutChunks(chunks: string[], joiner: '' | '\n'): string[] {
  const joined = chunks.join(joiner).replace(/\r\n/g, '\n');
  const lines = joined.split('\n');
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function linesEqual(a: string[], b: string[]): number {
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i++) {
    if (a[i] !== b[i]) return i;
  }
  return -1;
}

export function verifyProgramParity(sourceCode: string, options: VerifyParityOptions = {}): ParityReport {
  const totalStart = performance.now();
  const id = options.id || 'custom';
  const name = options.name || 'Current Program';
  const kind = classifyProgram(sourceCode, {
    category: options.category,
    expectsErrors: options.expectsErrors,
    verificationKind: options.kind,
  });

  const skippedReport = (reason: string): BackendExecutionReport => ({
    status: 'skipped',
    lines: [],
    durationMs: 0,
    skipReason: reason,
  });

  let ast: ReturnType<Parser['parseProgram']>;
  let tokens: ReturnType<Lexer['tokenize']>;
  try {
    tokens = new Lexer(sourceCode).tokenize();
    const parser = new Parser(tokens);
    try {
      ast = parser.parseProgram();
    } catch (e: any) {
      const curTok = tokens[(parser as any).pos];
      const locInfo = curTok
        ? ` at line ${curTok.loc.line}, col ${curTok.loc.col}, token '${curTok.value}'`
        : '';
      const msg = `Parse failed: ${e.message}${locInfo}`;
      return {
        id,
        name,
        category: options.category,
        kind,
        passed: false,
        durationMs: Math.round(performance.now() - totalStart),
        diagnosticsCount: 1,
        evaluator: { status: 'fail', lines: [], durationMs: 0, error: msg },
        js: { status: 'fail', lines: [], durationMs: 0, error: msg },
        llvm: { status: 'fail', lines: [], durationMs: 0, error: msg },
        diff: { mismatchKind: 'parse-error', message: msg },
      };
    }
  } catch (lexErr: any) {
    const msg = `Lex failed: ${lexErr?.message || String(lexErr)}`;
    return {
      id,
      name,
      category: options.category,
      kind,
      passed: false,
      durationMs: Math.round(performance.now() - totalStart),
      diagnosticsCount: 1,
      evaluator: { status: 'fail', lines: [], durationMs: 0, error: msg },
      js: { status: 'fail', lines: [], durationMs: 0, error: msg },
      llvm: { status: 'fail', lines: [], durationMs: 0, error: msg },
      diff: { mismatchKind: 'parse-error', message: msg },
    };
  }

  const checker = new TypeChecker();
  checker.checkProgram(ast);
  const errorDiags = checker.diagnostics.filter(d => d.severity === 'error');

  return verifyCheckedAstParity(ast, errorDiags, checker.diagnostics.length, sourceCode, options, totalStart);
}

export function verifyCheckedAstParity(
  ast: Program | null,
  errorDiags: Diagnostic[],
  totalDiagnosticsCount: number,
  sourceCode: string,
  options: VerifyParityOptions = {},
  totalStart: number = performance.now()
): ParityReport {
  const id = options.id || 'custom';
  const name = options.name || 'Current Program';
  const kind = classifyProgram(sourceCode, {
    category: options.category,
    expectsErrors: options.expectsErrors,
    verificationKind: options.kind,
  });

  const skippedReport = (reason: string): BackendExecutionReport => ({
    status: 'skipped',
    lines: [],
    durationMs: 0,
    skipReason: reason,
  });

  if (kind === 'error') {
    const ok = errorDiags.length > 0 || totalDiagnosticsCount > 0;
    return {
      id,
      name,
      category: options.category,
      kind,
      passed: ok,
      durationMs: Math.round(performance.now() - totalStart),
      diagnosticsCount: totalDiagnosticsCount,
      evaluator: skippedReport('Expected compile-time diagnostics'),
      js: skippedReport('Expected compile-time diagnostics'),
      llvm: skippedReport('Expected compile-time diagnostics'),
      diff: ok
        ? undefined
        : { mismatchKind: 'type-error', message: 'Expected type errors, but none were reported.' },
    };
  }

  if (errorDiags.length > 0 || !ast) {
    const firstErrors = errorDiags
      .slice(0, 3)
      .map(d => (d.file ? `${d.file}:${d.line}: ${d.message}` : `Line ${d.line}: ${d.message}`))
      .join('; ');
    const msg = errorDiags.length > 0 ? `Type errors (${errorDiags.length}): ${firstErrors}` : 'Compilation produced no AST.';
    return {
      id,
      name,
      category: options.category,
      kind,
      passed: false,
      durationMs: Math.round(performance.now() - totalStart),
      diagnosticsCount: errorDiags.length || 1,
      evaluator: { status: 'fail', lines: [], durationMs: 0, error: msg },
      js: { status: 'fail', lines: [], durationMs: 0, error: msg },
      llvm: { status: 'fail', lines: [], durationMs: 0, error: msg },
      diff: { mismatchKind: 'type-error', message: msg },
    };
  }

  // DOM/Canvas programs: verify JS codegen & Core->LLVM IR structural generation cleanly without failing console VM
  if (kind === 'dom') {
    const jsStart = performance.now();
    let jsReport: BackendExecutionReport;
    try {
      const jsCode = new JSCodeGenerator().generate(ast, { target: 'browser', includePrelude: true });
      if (!jsCode || jsCode.trim().length === 0) {
        jsReport = { status: 'fail', lines: [], durationMs: Math.round(performance.now() - jsStart), error: 'Empty JS output' };
      } else {
        jsReport = { status: 'skipped', lines: [], durationMs: Math.round(performance.now() - jsStart), skipReason: 'Browser DOM / Canvas target compiled' };
      }
    } catch (e: any) {
      jsReport = { status: 'fail', lines: [], durationMs: Math.round(performance.now() - jsStart), error: e?.message || String(e) };
    }

    const llvmStart = performance.now();
    let llvmReport: BackendExecutionReport;
    try {
      const coreProgram = new CoreLowerer().lower(ast);
      const llvmIR = new CoreLLVMCodeGen().generate(coreProgram);
      if (!llvmIR || !llvmIR.includes('define i32 @main(')) {
        llvmReport = { status: 'fail', lines: [], durationMs: Math.round(performance.now() - llvmStart), error: 'Invalid or empty LLVM IR' };
      } else {
        llvmReport = { status: 'skipped', lines: [], durationMs: Math.round(performance.now() - llvmStart), skipReason: 'DOM/Canvas APIs skipped in LLVM console VM' };
      }
    } catch (e: any) {
      llvmReport = { status: 'fail', lines: [], durationMs: Math.round(performance.now() - llvmStart), error: e?.message || String(e) };
    }

    const passed = jsReport.status !== 'fail' && llvmReport.status !== 'fail';
    const failError = jsReport.error || llvmReport.error;
    return {
      id,
      name,
      category: options.category,
      kind,
      passed,
      durationMs: Math.round(performance.now() - totalStart),
      diagnosticsCount: totalDiagnosticsCount,
      evaluator: skippedReport('DOM/Canvas program'),
      js: jsReport,
      llvm: llvmReport,
      diff: passed ? undefined : { mismatchKind: 'ir-error', message: failError || 'Codegen structural check failed' },
    };
  }

  // Console mode: Strict 3-way execution & stdout parity (Evaluator vs JS vs LLVM)
  // 1. Evaluator
  const evStart = performance.now();
  let evReport: BackendExecutionReport;
  try {
    const ev = new Evaluator().evalProgram(ast);
    const evLines = normalizeStdoutChunks(ev.stdout, '');
    evReport = {
      status: 'pass',
      lines: evLines,
      durationMs: Math.round((performance.now() - evStart) * 100) / 100,
    };
  } catch (e: any) {
    evReport = {
      status: 'fail',
      lines: [],
      durationMs: Math.round((performance.now() - evStart) * 100) / 100,
      error: e?.message || String(e),
    };
  }

  // 2. JavaScript Backend
  const jsStart = performance.now();
  let jsReport: BackendExecutionReport;
  try {
    const jsCode = new JSCodeGenerator().generate(ast, {
      target: options.jsTarget ?? 'node',
      includePrelude: true,
    });
    if (!jsCode || jsCode.trim().length === 0) {
      throw new Error('Generated empty JavaScript output');
    }
    const jsRes = JSSandbox.execute(jsCode);
    const jsLines = normalizeStdoutChunks(jsRes.stdout || [], '');
    if (jsRes.error) {
      jsReport = {
        status: 'fail',
        lines: jsLines,
        durationMs: Math.round((performance.now() - jsStart) * 100) / 100,
        error: jsRes.error,
      };
    } else {
      jsReport = {
        status: 'pass',
        lines: jsLines,
        durationMs: Math.round((performance.now() - jsStart) * 100) / 100,
      };
    }
  } catch (e: any) {
    jsReport = {
      status: 'fail',
      lines: [],
      durationMs: Math.round((performance.now() - jsStart) * 100) / 100,
      error: e?.message || String(e),
    };
  }

  // 3. Core IR -> LLVM SSA IR -> LLVM VM
  const llvmStart = performance.now();
  let llvmReport: BackendExecutionReport;
  try {
    const coreProgram = new CoreLowerer().lower(ast);
    const llvmIR = new CoreLLVMCodeGen().generate(coreProgram);
    if (!llvmIR || llvmIR.trim().length === 0 || !llvmIR.includes('define i32 @main(')) {
      throw new Error('Generated empty or invalid LLVM IR');
    }
    const vmRes = new LLVMInterpreter().execute(llvmIR);
    const llvmLines = normalizeStdoutChunks(vmRes.stdout || [], '\n');
    if (vmRes.error) {
      llvmReport = {
        status: 'fail',
        lines: llvmLines,
        durationMs: Math.round((performance.now() - llvmStart) * 100) / 100,
        exitCode: vmRes.exitCode,
        error: vmRes.error,
      };
    } else {
      llvmReport = {
        status: 'pass',
        lines: llvmLines,
        durationMs: Math.round((performance.now() - llvmStart) * 100) / 100,
        exitCode: vmRes.exitCode,
      };
    }
  } catch (e: any) {
    llvmReport = {
      status: 'fail',
      lines: [],
      durationMs: Math.round((performance.now() - llvmStart) * 100) / 100,
      error: e?.message || String(e),
    };
  }

  const expectedStdout = options.expectedStdout;
  const expectedSubstrings = options.expectedSubstrings;
  let diff: StdoutDiff | undefined;

  if (evReport.error || jsReport.error || llvmReport.error) {
    const errParts = [
      evReport.error ? `Evaluator: ${evReport.error}` : null,
      jsReport.error ? `JS: ${jsReport.error}` : null,
      llvmReport.error ? `LLVM: ${llvmReport.error}` : null,
    ].filter(Boolean);
    diff = {
      mismatchKind: 'runtime-error',
      message: errParts.join(' | '),
    };
  } else {
    const hasPrintCall = /\bprintln?\s*\(/.test(sourceCode);
    const expectNonEmpty =
      !options.allowEmptyStdout &&
      ((expectedStdout && expectedStdout.length > 0) ||
        (expectedSubstrings && expectedSubstrings.length > 0) ||
        hasPrintCall);

    if (expectNonEmpty) {
      const emptyBackends: string[] = [];
      if (evReport.lines.length === 0) emptyBackends.push('Evaluator');
      if (jsReport.lines.length === 0) emptyBackends.push('JS');
      if (llvmReport.lines.length === 0) emptyBackends.push('LLVM');
      if (emptyBackends.length > 0) {
        if (jsReport.lines.length === 0) jsReport.status = 'fail';
        if (llvmReport.lines.length === 0) llvmReport.status = 'fail';
        if (evReport.lines.length === 0) evReport.status = 'fail';
        diff = {
          mismatchKind: 'empty-output',
          message: `Expected non-empty stdout, but ${emptyBackends.join(', ')} produced no output.`,
        };
      }
    }

    // Check explicit expected stdout lines
    if (!diff && expectedStdout) {
      const backends: Array<['Evaluator' | 'JS' | 'LLVM', BackendExecutionReport]> = [
        ['Evaluator', evReport],
        ['JS', jsReport],
        ['LLVM', llvmReport],
      ];
      for (const [label, rep] of backends) {
        const idx = linesEqual(expectedStdout, rep.lines);
        if (idx !== -1) {
          rep.status = 'fail';
          diff = {
            mismatchKind: 'expected-mismatch',
            lineIndex: idx,
            expected: expectedStdout[idx] ?? '<EOF>',
            evaluator: evReport.lines[idx] ?? '<EOF>',
            js: jsReport.lines[idx] ?? '<EOF>',
            llvm: llvmReport.lines[idx] ?? '<EOF>',
            message: `${label} diverged from expected output at line ${idx + 1}: expected ${JSON.stringify(expectedStdout[idx] ?? '<EOF>')}, got ${JSON.stringify(rep.lines[idx] ?? '<EOF>')}`,
          };
          break;
        }
      }
    }

    // Check required substrings
    if (!diff && expectedSubstrings && expectedSubstrings.length > 0) {
      const backends: Array<['Evaluator' | 'JS' | 'LLVM', BackendExecutionReport]> = [
        ['Evaluator', evReport],
        ['JS', jsReport],
        ['LLVM', llvmReport],
      ];
      for (const sub of expectedSubstrings) {
        for (const [label, rep] of backends) {
          const full = rep.lines.join('\n');
          if (!full.includes(sub)) {
            rep.status = 'fail';
            diff = {
              mismatchKind: 'expected-mismatch',
              expected: sub,
              message: `${label} stdout missing expected substring ${JSON.stringify(sub)}.`,
            };
            break;
          }
        }
        if (diff) break;
      }
    }

    // Strict 3-way parity check: Evaluator === JS === LLVM
    if (!diff) {
      const jsDiffIdx = linesEqual(evReport.lines, jsReport.lines);
      const llvmDiffIdx = linesEqual(evReport.lines, llvmReport.lines);
      if (jsDiffIdx !== -1 || llvmDiffIdx !== -1) {
        if (jsDiffIdx !== -1) jsReport.status = 'fail';
        if (llvmDiffIdx !== -1) llvmReport.status = 'fail';
        const idx =
          jsDiffIdx !== -1 && llvmDiffIdx !== -1
            ? Math.min(jsDiffIdx, llvmDiffIdx)
            : jsDiffIdx !== -1
            ? jsDiffIdx
            : llvmDiffIdx;
        const mismatchBackends = [
          jsDiffIdx !== -1 ? 'JS' : null,
          llvmDiffIdx !== -1 ? 'LLVM' : null,
        ].filter(Boolean);
        diff = {
          mismatchKind: 'backend-mismatch',
          lineIndex: idx,
          evaluator: evReport.lines[idx] ?? '<EOF>',
          js: jsReport.lines[idx] ?? '<EOF>',
          llvm: llvmReport.lines[idx] ?? '<EOF>',
          message: `${mismatchBackends.join(' & ')} diverged from Evaluator at line ${idx + 1}`,
        };
      }
    }
  }

  const passed = !diff && evReport.status === 'pass' && jsReport.status === 'pass' && llvmReport.status === 'pass';
  return {
    id,
    name,
    category: options.category,
    kind,
    passed,
    durationMs: Math.round((performance.now() - totalStart) * 100) / 100,
    diagnosticsCount: totalDiagnosticsCount,
    evaluator: evReport,
    js: jsReport,
    llvm: llvmReport,
    expectedStdout,
    expectedSubstrings,
    diff,
  };
}

export function verifyExampleParity(ex: ExampleProgram): ParityReport {
  if (ex.files && ex.files.length > 0) {
    const usesWorkspaceProject = ex.files.some(
      f =>
        f.name.includes('/') ||
        (MANIFEST_FILENAMES as readonly string[]).includes(f.name) ||
        f.name === 'typelang.lock' ||
        /import\s+[^;\n]*["'](\.\.?\/|@\/|github\.com|gist\.github\.com|https?:\/\/)/.test(f.content)
    );

    if (usesWorkspaceProject) {
      const totalStart = performance.now();
      const host = new VirtualSystemHost({}, null);
      for (const f of ex.files) {
        const cleanName = f.name.replace(/^\/+/, '');
        host.writeFile(`/project/${cleanName}`, f.content);
      }

      let entryPath = '/project/src/main.tl';
      try {
        const manifestRes = findManifestInHost(host, '/project');
        if (manifestRes?.manifest.entry) {
          entryPath = host.resolvePath(manifestRes.rootDir, manifestRes.manifest.entry);
        } else if (!host.fileExists(entryPath)) {
          const fallback = ex.files.find(f => f.name.endsWith('main.tl')) || ex.files.find(f => f.name.endsWith('.tl'));
          if (fallback) entryPath = host.resolvePath('/project', fallback.name.replace(/^\/+/, ''));
        }
      } catch {
        // Let ProjectWorkspace surface manifest error cleanly
        if (!host.fileExists(entryPath)) {
          const fallback = ex.files.find(f => f.name.endsWith('main.tl')) || ex.files.find(f => f.name.endsWith('.tl'));
          if (fallback) entryPath = host.resolvePath('/project', fallback.name.replace(/^\/+/, ''));
        }
      }

      const workspace = new ProjectWorkspace(host);
      const bundled = compileAndBundleWorkspace(workspace, entryPath);
      const errorDiags = bundled.diagnostics.filter(d => d.severity === 'error');
      const allSource = ex.files.filter(f => f.name.endsWith('.tl') || f.name.endsWith('.typelang')).map(f => f.content).join('\n');

      return verifyCheckedAstParity(
        bundled.linkedProgram,
        errorDiags,
        bundled.diagnostics.length,
        allSource,
        {
          id: ex.id,
          name: ex.name,
          category: ex.category,
          kind: ex.verificationKind,
          expectsErrors: ex.expectsErrors,
          expectedStdout: ex.expectedStdout,
          expectedSubstrings: ex.expectedSubstrings,
        },
        totalStart
      );
    }
  }

  const sourceCode = getExampleSourceCode(ex);
  return verifyProgramParity(sourceCode, {
    id: ex.id,
    name: ex.name,
    category: ex.category,
    kind: ex.verificationKind,
    expectsErrors: ex.expectsErrors,
    expectedStdout: ex.expectedStdout,
    expectedSubstrings: ex.expectedSubstrings,
  });
}
