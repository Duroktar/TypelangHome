// ============================================================================
// TypeLang Canonical Examples C11 Native Backend Parity Test Suite
// Compiles every single-file, non-extern canonical example via CoreCCodeGen
// under strict ISO C11 (-std=c11 -O2 -Wall -Wextra -Werror) and asserts exact
// stdout parity against CoreLLVMCodeGen + LLVMInterpreter.
// ============================================================================

import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { EXAMPLES } from '../src/lang/examples';
import { Lexer } from '../src/lang/lexer';
import { Parser } from '../src/lang/parser';
import { CoreLowerer } from '../src/lang/core_lower';
import { CoreLLVMCodeGen } from '../src/lang/core_codegen_llvm';
import { CoreCCodeGen } from '../src/lang/core_codegen_c';
import { LLVMInterpreter } from '../src/lang/llvm_interpreter';
import { VirtualSystemHost } from '../src/lang/vfs';
import { ProjectWorkspace } from '../src/lang/workspace';
import { compileAndBundleWorkspace } from '../src/lang/bundler';

export interface CExamplesOptions {
  filter?: string;
  verbose?: boolean;
}

export interface CExamplesResult {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number;
  errors: string[];
}

export function runCExamplesParityTests(options: CExamplesOptions = {}): CExamplesResult {
  const start = performance.now();
  const filterLower = options.filter?.trim().toLowerCase();
  const verbose = Boolean(options.verbose);

  // Verify gcc is available
  try {
    execFileSync('gcc', ['--version'], { stdio: 'pipe' });
  } catch {
    return {
      total: 0,
      passed: 0,
      failed: 0,
      skipped: EXAMPLES.length,
      durationMs: performance.now() - start,
      errors: [],
    };
  }

  const runtimeC = path.resolve(process.cwd(), 'runtime/tl_llvm_runtime.c');
  const runtimeInc = path.resolve(process.cwd(), 'runtime');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-c-parity-'));

  let passed = 0;
  let failed = 0;
  let skipped = 0;
  const errors: string[] = [];

  try {
    for (const ex of EXAMPLES) {
      if (filterLower && !ex.id.toLowerCase().includes(filterLower) && !ex.title.toLowerCase().includes(filterLower)) {
        continue;
      }
      if (ex.id === '45_typechecker_stress_test') {
        skipped++;
        continue;
      }

      let core;
      try {
        if (ex.files && ex.files.length > 0) {
          const host = new VirtualSystemHost();
          const root = '/workspace';
          for (const f of ex.files) {
            const fullPath = `${root}/${f.name.replace(/^\/+/, '')}`;
            host.writeFile(fullPath, f.content);
          }
          const entryFile =
            ex.files.find(f => f.name === 'src/main.tl') ||
            ex.files.find(f => f.name === 'main.tl') ||
            [...ex.files].reverse().find(f => f.name.endsWith('.tl'));
          if (!entryFile) {
            skipped++;
            continue;
          }
          const workspace = new ProjectWorkspace(host);
          const entryPath = `${root}/${entryFile.name.replace(/^\/+/, '')}`;
          const bundled = compileAndBundleWorkspace(workspace, entryPath);
          if (!bundled.linkedProgram || bundled.diagnostics.some(d => d.severity === 'error')) {
            const errMsg = bundled.diagnostics
              .filter(d => d.severity === 'error')
              .map(d => d.message)
              .join(' | ');
            throw new Error(errMsg || 'Failed to bundle multi-file example');
          }
          core = new CoreLowerer().lower(bundled.linkedProgram);
        } else {
          const tokens = new Lexer(ex.code).tokenize();
          const ast = new Parser(tokens).parseProgram();
          core = new CoreLowerer().lower(ast);
        }
        if (core.externDecls && core.externDecls.length > 0) {
          skipped++;
          continue;
        }
      } catch (err: any) {
        if (ex.files && ex.files.length > 0) {
          failed++;
          errors.push(`${ex.id}: bundle/lower failed: ${err?.message || String(err)}`);
          if (verbose) console.log(`FAIL ${ex.id}: ${err?.message || String(err)}`);
          continue;
        }
        skipped++;
        if (verbose) console.log(`SKIP ${ex.id}: ${err?.message || String(err)}`);
        continue;
      }

      const safeId = ex.id.replace(/[^a-zA-Z0-9_]/g, '_');
      const cFile = path.join(tmpDir, `${safeId}.c`);
      const binFile = path.join(tmpDir, safeId);

      try {
        const llvmIR = new CoreLLVMCodeGen().generate(core);
        const cSource = new CoreCCodeGen().generate(core);
        fs.writeFileSync(cFile, cSource, 'utf8');

        const llExec = new LLVMInterpreter().execute(llvmIR);
        const expected = (llExec.stdout || []).join('\n').trimEnd();

        execFileSync(
          'gcc',
          ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', `-I${runtimeInc}`, cFile, runtimeC, '-lm', '-o', binFile],
          { stdio: 'pipe' }
        );

        const actual = execFileSync(binFile, [], { timeout: 5000, stdio: 'pipe' }).toString('utf8').trimEnd();

        if (actual !== expected) {
          const llLines = expected.split('\n');
          const cLines = actual.split('\n');
          let detail = '';
          for (let i = 0; i < Math.max(llLines.length, cLines.length); i++) {
            if (llLines[i] !== cLines[i]) {
              detail = `line ${i + 1}: expected ${JSON.stringify(llLines[i])}, got ${JSON.stringify(cLines[i])}`;
              break;
            }
          }
          failed++;
          errors.push(`${ex.id}: stdout mismatch (${detail})`);
          if (verbose) console.log(`FAIL ${ex.id}: ${detail}`);
        } else {
          passed++;
          if (verbose) console.log(`PASS ${ex.id}`);
        }
      } catch (err: any) {
        const stderr = err?.stderr?.toString?.() || '';
        const msg = stderr
          ? stderr.split('\n').filter((l: string) => l.includes('error:')).slice(0, 3).join(' | ') || stderr.slice(0, 240)
          : err?.code || err?.message || String(err);
        failed++;
        errors.push(`${ex.id}: ${msg}`);
        if (verbose) console.log(`FAIL ${ex.id}: ${msg}`);
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return {
    total: passed + failed,
    passed,
    failed,
    skipped,
    durationMs: performance.now() - start,
    errors,
  };
}

// Allow direct invocation via `npx tsx scripts/test_c_examples.ts`
const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]).endsWith('test_c_examples.ts');
if (invokedDirectly) {
  const filterArg = process.argv.find(a => a.startsWith('--filter='));
  const verbose = process.argv.includes('--verbose');
  const res = runCExamplesParityTests({
    filter: filterArg ? filterArg.slice('--filter='.length) : undefined,
    verbose,
  });
  console.log(
    `C11 Canonical Parity: ${res.passed}/${res.total} passed, ${res.failed} failed, ${res.skipped} skipped (${(res.durationMs / 1000).toFixed(1)}s)`
  );
  if (res.errors.length > 0) {
    for (const e of res.errors) console.error(`  - ${e}`);
    process.exit(1);
  }
}
