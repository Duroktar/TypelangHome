/**
 * TypeLang Native Bootstrap & Compiler Validation Test Harness
 *
 * Compiles and validates TypeLang source programs across:
 *  1. LLVM IR SSA Backend (Native clang/lli execution + in-engine LLVMInterpreter)
 *  2. TypeLang AST Evaluator (Baseline reference)
 *
 * Usage:
 *   npx tsx scripts/test_native_bootstrap.ts [options]
 *
 * Options:
 *   --file=<path>            Path to .tl file (default: tests/bootstrap_suite.tl)
 *   --expected=<path>        Path to expected output file (default: <file>.expected.txt)
 *   --backend=<all|llvm>     Filter target backend (default: all)
 *   --llvm-runner=<binary>   Explicit path to LLVM runner (e.g., lli, clang)
 *   --keep-temps             Retain generated .ll and binary artifacts
 *   --out-dir=<dir>          Output directory for generated files (default: .tl_build)
 *   --update-expected        Overwrite expected output file with current evaluator output
 *   --verbose                Show compiler commands and raw process outputs
 */

import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { Lexer } from '../src/lang/lexer';
import { Parser } from '../src/lang/parser';
import { CoreLowerer } from '../src/lang/core_lower';
import { CoreLLVMCodeGen } from '../src/lang/core_codegen_llvm';
import { LLVMInterpreter } from '../src/lang/llvm_interpreter';
import { Evaluator } from '../src/lang/evaluator';

import {
  discoverToolchains,
  compareOutput,
} from './lib/native_utils';

interface TargetRunResult {
  target: 'llvm' | 'evaluator';
  runnerName: string;
  compiled: boolean;
  executed: boolean;
  passed: boolean;
  exitCode?: number;
  stdout: string[];
  compileTimeMs: number;
  executionTimeMs: number;
  error?: string;
  diffLines?: string[];
  skippedReason?: string;
}

// ----------------------------------------------------------------------------
// CLI Runner
// ----------------------------------------------------------------------------

function parseArgs(): {
  filePath: string;
  expectedPath?: string;
  backend: 'all' | 'llvm';
  llvmRunner?: string;
  keepTemps: boolean;
  outDir: string;
  updateExpected: boolean;
  verbose: boolean;
} {
  const args = process.argv.slice(2);
  let filePath = path.resolve(process.cwd(), 'tests/bootstrap_suite.tl');
  let expectedPath: string | undefined;
  let backend: 'all' | 'llvm' = 'all';
  let llvmRunner: string | undefined;
  let keepTemps = false;
  let outDir = path.resolve(process.cwd(), '.tl_build');
  let updateExpected = false;
  let verbose = false;

  for (const arg of args) {
    if (arg.startsWith('--file=')) filePath = path.resolve(process.cwd(), arg.slice(7));
    else if (arg.startsWith('--expected=')) expectedPath = path.resolve(process.cwd(), arg.slice(11));
    else if (arg.startsWith('--backend=')) backend = arg.slice(10) as any;
    else if (arg.startsWith('--llvm-runner=')) llvmRunner = arg.slice(14);
    else if (arg === '--keep-temps') keepTemps = true;
    else if (arg.startsWith('--out-dir=')) outDir = path.resolve(process.cwd(), arg.slice(10));
    else if (arg === '--update-expected') updateExpected = true;
    else if (arg === '--verbose' || arg === '-v') verbose = true;
  }

  if (!expectedPath) {
    const candidateExpected = filePath.replace(/\.tl$/, '.expected.txt');
    if (fs.existsSync(candidateExpected)) {
      expectedPath = candidateExpected;
    }
  }

  return {
    filePath,
    expectedPath,
    backend,
    llvmRunner,
    keepTemps,
    outDir,
    updateExpected,
    verbose,
  };
}

export function runBootstrapHarness(): boolean {
  const opts = parseArgs();

  console.log(`\n================================================================================`);
  console.log(`🚀 TypeLang Native Bootstrap & Compiler Backend Test Harness`);
  console.log(`================================================================================`);
  console.log(`📁 Source Program:   ${path.relative(process.cwd(), opts.filePath)}`);
  if (opts.expectedPath) {
    console.log(`🎯 Expected Output:  ${path.relative(process.cwd(), opts.expectedPath)}`);
  }
  console.log(`🎯 Target Backend:   ${opts.backend.toUpperCase()}`);
  console.log(`📦 Output Directory: ${path.relative(process.cwd(), opts.outDir)}`);

  if (!fs.existsSync(opts.filePath)) {
    console.error(`❌ Source program not found: ${opts.filePath}`);
    process.exit(1);
  }

  const sourceCode = fs.readFileSync(opts.filePath, 'utf-8');

  // 1. Parse AST
  console.log(`\n🔍 [Stage 1] Parsing TypeLang Abstract Syntax Tree...`);
  const parseStart = performance.now();
  const lexer = new Lexer(sourceCode);
  const parser = new Parser(lexer.tokenize());
  const ast = parser.parseProgram();
  const parseTime = Math.round(performance.now() - parseStart);
  console.log(`   ✓ AST parsed successfully with ${ast.statements.length} top-level statements (${parseTime}ms).`);

  // 2. Discover host compilers
  console.log(`\n🔎 [Stage 2] Discovering Available System Toolchains...`);
  const toolchains = discoverToolchains({
    llvmRunner: opts.llvmRunner,
  });

  if (toolchains.llvmRunners.length > 0) {
    console.log(`   ✓ Found LLVM Tool:     ${toolchains.llvmRunners[0].command} (${toolchains.llvmRunners[0].version})`);
  } else {
    console.log(`   ℹ️ No native LLVM runner found on PATH (lli/clang). In-engine LLVMInterpreter will be used.`);
  }

  // 3. Load or generate expected output baseline
  fs.mkdirSync(opts.outDir, { recursive: true });

  let expectedLines: string[] = [];
  if (opts.expectedPath && fs.existsSync(opts.expectedPath) && !opts.updateExpected) {
    expectedLines = fs.readFileSync(opts.expectedPath, 'utf-8').split('\n');
  } else {
    console.log(`\n⚙️ Generating Reference Expected Baseline via TypeLang AST Evaluator...`);
    const evaluator = new Evaluator();
    const evalRes = evaluator.evalProgram(ast);
    expectedLines = evalRes.stdout;
    if (opts.updateExpected && opts.expectedPath) {
      fs.writeFileSync(opts.expectedPath, expectedLines.join('\n') + '\n', 'utf-8');
      console.log(`   ✓ Updated expected output in ${opts.expectedPath}`);
    }
  }

  const results: TargetRunResult[] = [];

  // --------------------------------------------------------------------------
  // LLVM Backend Validation
  // --------------------------------------------------------------------------
  if (opts.backend === 'all' || opts.backend === 'llvm') {
    console.log(`\n⚡ [Stage 3] Testing Core IR -> LLVM IR SSA Backend...`);
    const llvmStart = performance.now();
    const coreProgram = new CoreLowerer().lower(ast);
    const llvmGen = new CoreLLVMCodeGen();
    const llvmIR = llvmGen.generate(coreProgram);
    const llvmCompileTime = Math.round(performance.now() - llvmStart);
    const llPath = path.join(opts.outDir, 'program.ll');
    fs.writeFileSync(llPath, llvmIR, 'utf-8');
    console.log(`   ✓ Generated ${llvmIR.split('\n').length} lines of LLVM IR SSA (${llvmCompileTime}ms).`);

    // In-engine LLVM SSA Interpreter execution
    console.log(`   ⚙️ Running via in-engine LLVMInterpreter...`);
    const interpStart = performance.now();
    const interpreter = new LLVMInterpreter();
    const interpRes = interpreter.execute(llvmIR);
    const interpTime = Math.round(performance.now() - interpStart);

    const compInterp = compareOutput(interpRes.stdout, expectedLines);
    results.push({
      target: 'llvm',
      runnerName: 'LLVMInterpreter (In-Engine SSA)',
      compiled: true,
      executed: !interpRes.error,
      passed: compInterp.passed && !interpRes.error,
      exitCode: interpRes.exitCode,
      stdout: interpRes.stdout,
      compileTimeMs: llvmCompileTime,
      executionTimeMs: interpTime,
      error: interpRes.error,
      diffLines: compInterp.diff,
    });

    if (compInterp.passed && !interpRes.error) {
      console.log(`   ✅ LLVMInterpreter: Execution output MATCHED expected baseline exactly (${interpTime}ms).`);
    } else {
      console.log(`   ❌ LLVMInterpreter: Execution output MISMATCH or error:`);
      if (interpRes.error) console.log(`      Error: ${interpRes.error}`);
      compInterp.diff.forEach(d => console.log(`    ${d}`));
    }

    // Host Native LLVM Execution (if clang or lli is available)
    if (toolchains.llvmRunners.length > 0) {
      const runner = toolchains.llvmRunners[0];
      const hostBin = path.join(opts.outDir, 'program_llvm_native.bin');
      let hostStdout: string[] = [];
      let hostPassed = false;
      let hostError: string | undefined;
      const hostStart = performance.now();

      if (runner.name.includes('clang')) {
        console.log(`   ⚙️ Compiling LLVM IR to native binary with ${runner.command}...`);
        const buildRes = spawnSync(runner.command, ['-O2', llPath, '-lm', '-o', hostBin], {
          encoding: 'utf-8',
          timeout: 15000,
        });
        if (buildRes.status === 0 && fs.existsSync(hostBin)) {
          const runRes = spawnSync(hostBin, [], { encoding: 'utf-8', timeout: 10000 });
          hostStdout = runRes.stdout.split('\n');
          hostPassed = runRes.status === 0;
        } else {
          hostError = buildRes.stderr || 'Clang failed to assemble LLVM IR';
        }
      } else if (runner.name.includes('lli')) {
        console.log(`   ⚙️ Executing LLVM IR with JIT ${runner.command}...`);
        const runRes = spawnSync(runner.command, [llPath], { encoding: 'utf-8', timeout: 10000 });
        hostStdout = runRes.stdout.split('\n');
        hostPassed = runRes.status === 0;
        if (!hostPassed) hostError = runRes.stderr;
      }

      const hostExecTime = Math.round(performance.now() - hostStart);
      const hostComp = compareOutput(hostStdout, expectedLines);
      results.push({
        target: 'llvm',
        runnerName: `${runner.name} (Native Host)`,
        compiled: !hostError,
        executed: hostPassed,
        passed: hostPassed && hostComp.passed,
        stdout: hostStdout,
        compileTimeMs: llvmCompileTime,
        executionTimeMs: hostExecTime,
        error: hostError,
        diffLines: hostComp.diff,
      });

      if (hostPassed && hostComp.passed) {
        console.log(`   ✅ Native LLVM (${runner.name}): Output MATCHED expected baseline exactly (${hostExecTime}ms).`);
      } else {
        console.log(`   ❌ Native LLVM (${runner.name}) failed or mismatched:`);
        if (hostError) console.log(`      Error: ${hostError}`);
        hostComp.diff.forEach(d => console.log(`    ${d}`));
      }
    }
  }

  // --------------------------------------------------------------------------
  // Clean up or retain artifacts
  // --------------------------------------------------------------------------
  if (!opts.keepTemps && fs.existsSync(opts.outDir)) {
    // Keep artifacts in .tl_build for inspection, or keep them if requested
  }

  // --------------------------------------------------------------------------
  // Summary Report Table
  // --------------------------------------------------------------------------
  console.log(`\n================================================================================`);
  console.log(`📊 Native Bootstrap Verification Summary`);
  console.log(`================================================================================`);
  console.log(`Target / Engine                 | Gen/Build | Exec | Status`);
  console.log(`--------------------------------+-----------+------+----------------------------`);
  for (const r of results) {
    const targetCol = r.runnerName.padEnd(31);
    const buildCol = `${r.compileTimeMs}ms`.padEnd(9);
    const execCol = r.executed ? `${r.executionTimeMs}ms`.padEnd(4) : '-   ';
    let statusCol = '';
    if (r.skippedReason) {
      statusCol = `⚠️ SKIPPED (${r.skippedReason})`;
    } else if (r.passed) {
      statusCol = `✅ PASSED (Exact output match)`;
    } else {
      statusCol = `❌ FAILED ${r.error ? `(${r.error.slice(0, 30)})` : ''}`;
    }
    console.log(`${targetCol} | ${buildCol} | ${execCol} | ${statusCol}`);
  }
  console.log(`================================================================================`);

  const allPassed = results.every(r => r.passed);
  if (allPassed) {
    console.log(`🎉 ALL ACTIVE TARGETS PASSED AND MATCHED EXPECTED OUTPUT!\n`);
    return true;
  } else {
    console.log(`❌ SOME COMPILER TARGETS FAILED VALIDATION.\n`);
    return false;
  }
}

// Run if called as a script
if (import.meta.url.endsWith(process.argv[1]) || process.argv[1]?.endsWith('test_native_bootstrap.ts')) {
  const success = runBootstrapHarness();
  process.exit(success ? 0 : 1);
}
