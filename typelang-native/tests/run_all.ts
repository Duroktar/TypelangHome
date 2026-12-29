// ============================================================================
// typelang-native :: Unified Test, Differential Parity & Benchmark Suite
// Runs standalone without modifying any file in the canonical TS project.
// Usage: npx tsx typelang-native/tests/run_all.ts
// ============================================================================

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { performance } from 'perf_hooks';
import { spawnSync } from 'child_process';

import { Lexer } from '../../src/lang/lexer';
import { Parser } from '../../src/lang/parser';
import { CoreLowerer } from '../../src/lang/core_lower';
import { CoreLLVMCodeGen } from '../../src/lang/core_codegen_llvm';
import { compileCliProject } from '../../src/cli/project';

import { example01GadtEval } from '../../src/lang/examples/01_gadt_eval';
import { example04RecordsMethods } from '../../src/lang/examples/04_records_methods';
import { example05NestedModules } from '../../src/lang/examples/05_nested_modules';
import { example06PatternMatching } from '../../src/lang/examples/06_pattern_matching';
import { example29LoopControlPrimeLab } from '../../src/lang/examples/29_loop_control_prime_lab';
import { example33SwitchAndListComp } from '../../src/lang/examples/33_switch_and_list_comp';
import { example53PureSwitchLoopsRanges } from '../../src/lang/examples/53_pure_switch_loops_ranges';
import { example54CoreIrLlvmParity } from '../../src/lang/examples/54_core_ir_llvm_parity';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');
const NATIVE_SRC = path.join(ROOT, 'typelang-native', 'src');
const RUNTIME_C = path.join(ROOT, 'runtime', 'tl_llvm_runtime.c');
const RUNTIME_INC = path.join(ROOT, 'runtime');
const TS_CLI = path.join(ROOT, 'src', 'cli', 'index.ts');

function findClang(): string {
  const candidates = [
    process.env.TL_CC,
    path.join(os.homedir(), '.local', 'bin', 'clang'),
    'clang',
    '/usr/bin/clang',
    '/usr/local/bin/clang',
  ].filter((x): x is string => Boolean(x));

  for (const cc of candidates) {
    const res = spawnSync(cc, ['--version'], { encoding: 'utf8', timeout: 5000 });
    if (res.status === 0) return cc;
  }
  throw new Error('Could not find clang binary (checked TL_CC, ~/.local/bin/clang, clang)');
}

function runCmd(cmd: string, args: string[], cwd = ROOT): { status: number; stdout: string; stderr: string; ms: number } {
  const t0 = performance.now();
  const res = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 60000, maxBuffer: 64 * 1024 * 1024 });
  const ms = performance.now() - t0;
  return {
    status: res.status ?? 1,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    ms,
  };
}

function median(nums: number[]): number {
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

interface NativeJsonReport {
  engine: string;
  file: string;
  target: string;
  ok: boolean;
  irGenerated: boolean;
  tokens: number;
  statements: number;
  diagnostics: Array<{ severity: string; line: number; col: number; category: string; message: string }>;
}

function checkWithTs(filePath: string): { ok: boolean; errors: string[]; ms: number } {
  const t0 = performance.now();
  const proj = compileCliProject(ROOT, filePath, { useCache: false });
  const ms = performance.now() - t0;
  const errs = proj.diagnostics.filter(d => d.severity === 'error').map(d => `${d.category || 'Error'}: ${d.message}`);
  return { ok: errs.length === 0, errors: errs, ms };
}

function compileAndRunTs(filePath: string, cc: string, workDir: string, tag: string): { ok: boolean; stdout: string; err?: string } {
  const proj = compileCliProject(ROOT, filePath, { useCache: false });
  const errs = proj.diagnostics.filter(d => d.severity === 'error');
  if (errs.length > 0 || !proj.linkedProgram) {
    return { ok: false, stdout: '', err: `TS check failed: ${errs.map(e => e.message).join('; ')}` };
  }
  const core = new CoreLowerer().lower(proj.linkedProgram);
  const ir = new CoreLLVMCodeGen().generate(core, { target: 'native' });
  const llPath = path.join(workDir, `${tag}_ts.ll`);
  const binPath = path.join(workDir, `${tag}_ts`);
  fs.writeFileSync(llPath, ir, 'utf8');
  const ccRes = runCmd(cc, ['-O1', '-Wno-override-module', llPath, RUNTIME_C, `-I${RUNTIME_INC}`, '-lm', '-lpthread', '-o', binPath]);
  if (ccRes.status !== 0) {
    return { ok: false, stdout: '', err: `TS clang link failed: ${ccRes.stderr}` };
  }
  const execRes = runCmd(binPath, []);
  if (execRes.status !== 0) {
    return { ok: false, stdout: execRes.stdout, err: `TS runtime exit ${execRes.status}: ${execRes.stderr}` };
  }
  return { ok: true, stdout: execRes.stdout };
}

function checkWithNative(tlcBin: string, filePath: string): { ok: boolean; report?: NativeJsonReport; rawErr?: string; ms: number } {
  const res = runCmd(tlcBin, [filePath, '--check', '--json']);
  try {
    const rep = JSON.parse(res.stdout.trim()) as NativeJsonReport;
    return { ok: rep.ok, report: rep, ms: res.ms };
  } catch {
    return { ok: false, rawErr: `status=${res.status} stdout=${res.stdout} stderr=${res.stderr}`, ms: res.ms };
  }
}

function compileAndRunNative(tlcBin: string, filePath: string, cc: string, workDir: string, tag: string): { ok: boolean; stdout: string; err?: string } {
  const llPath = path.join(workDir, `${tag}_native.ll`);
  const binPath = path.join(workDir, `${tag}_native`);
  const emitRes = runCmd(tlcBin, [filePath, '--emit-ir', '--json', '-o', llPath]);
  let rep: NativeJsonReport | undefined;
  try {
    rep = JSON.parse(emitRes.stdout.trim()) as NativeJsonReport;
  } catch {
    // fallback if plain error
  }
  if (emitRes.status !== 0 || (rep && !rep.ok) || !fs.existsSync(llPath)) {
    const msg = rep ? rep.diagnostics.map(d => `${d.line}:${d.col} ${d.message}`).join('; ') : `${emitRes.stdout} ${emitRes.stderr}`;
    return { ok: false, stdout: '', err: `Native compile failed: ${msg}` };
  }
  const ccRes = runCmd(cc, ['-O1', '-Wno-override-module', llPath, RUNTIME_C, `-I${RUNTIME_INC}`, '-lm', '-lpthread', '-o', binPath]);
  if (ccRes.status !== 0) {
    return { ok: false, stdout: '', err: `Native clang link failed: ${ccRes.stderr}` };
  }
  const execRes = runCmd(binPath, []);
  if (execRes.status !== 0) {
    return { ok: false, stdout: execRes.stdout, err: `Native runtime exit ${execRes.status}: ${execRes.stderr}` };
  }
  return { ok: true, stdout: execRes.stdout };
}

interface DiffCase {
  name: string;
  code: string;
  files?: Record<string, string>;
  expectError?: boolean;
}

const STANDALONE_DIFF_CASES: DiffCase[] = [
  {
    name: 'arith_closures_mutable_cells',
    code: `
import Array;
function makeCounter(start: number): () => number {
  let mut c = start;
  return () => {
    c = c + 1;
    return c;
  };
}
let inc = makeCounter(10);
println(inc());
println(inc());
println(inc());
`,
  },
  {
    name: 'adt_recursive_eval',
    code: `
type Expr =
  | Lit(n: number)
  | Add(l: Expr, r: Expr)
  | Mul(l: Expr, r: Expr);

function evalExpr(e: Expr): number {
  return match (e) {
    Lit(n) => n,
    Add(l, r) => evalExpr(l) + evalExpr(r),
    Mul(l, r) => evalExpr(l) * evalExpr(r),
  };
}
let t = Add(Lit(5), Mul(Lit(6), Lit(7)));
println("res=" + to_string(evalExpr(t)));
`,
  },
  {
    name: 'generics_and_unannotated_return',
    code: `
function id<T>(x: T): T { return x; }
function absV(n: number) {
  if (n < 0) { return -n; }
  return n;
}
println(to_string(id(99)) + ":" + id("abc") + ":" + to_string(absV(-15)));
`,
  },
  {
    name: 'records_spread_and_mutation',
    code: `
type State = { label: string, mut count: number };
let s: State = { label: "ok", count: 2 };
s.count = s.count * 5;
let s2 = { ...s, label: "done" };
println(s2.label + "=" + to_string(s2.count));
`,
  },
  {
    name: 'arrays_maps_loops_switch',
    code: `
import Array;
import Map;
let xs = [x * 3 for x in 1..=5 if x % 2 != 0];
let m = Map.new();
let _a = Map.set(m, "sum", xs[0] + xs[1] + xs[2]);
let mut acc = 0;
for (let mut i = 0; i < Array.len(xs); i += 1) {
  acc = acc + xs[i];
}
let tag = switch (acc) {
  case 27: "twenty-seven"
  default: "other"
};
println(tag + ":" + to_string(Map.get(m, "sum")));
`,
  },
  {
    name: 'option_result_match_guards',
    code: `
import Option;
import Result;

function classify(x: Option<number>): string {
  return match (x) {
    Some(n) if n > 10 => "big:" + to_string(n),
    Some(n) => "small:" + to_string(n),
    None => "none",
  };
}
function safeDiv(a: number, b: number): Result<number, string> {
  if (b == 0) { return Err("div0"); }
  return Ok(a / b);
}
println(classify(Some(25)) + "|" + classify(Some(3)) + "|" + classify(None()));
let r = match (safeDiv(20, 4)) { Ok(v) => to_string(v), Err(e) => e };
println("div=" + r);
`,
  },
  {
    name: 'where_bindings_and_break_continue',
    code: `
let total = (a * b + c) where {
  let a = 4;
  let b = 5;
  let c = 2;
};
let mut s = 0;
let mut i = 0;
while (i < 10) {
  i = i + 1;
  if (i % 2 == 0) { continue; }
  if (i > 7) { break; }
  s = s + i;
}
println(to_string(total) + "," + to_string(s));
`,
  },
  {
    name: 'relative_multi_file_imports',
    files: {
      'math_helper.tl': `
export function square(n: number): number {
  return n * n;
}
function hiddenSecret(): number {
  return 999;
}
`,
    },
    code: `
import "./math_helper".{ square };
println("sq=" + to_string(square(9)));
`,
  },
];

const NEGATIVE_DIFF_CASES: DiffCase[] = [
  {
    name: 'neg_syntax_error',
    expectError: true,
    code: `function broken(a: number { return a; }`,
  },
  {
    name: 'neg_type_mismatch',
    expectError: true,
    code: `let n: number = "not_a_number";`,
  },
  {
    name: 'neg_arity_mismatch',
    expectError: true,
    code: `function add2(a: number, b: number): number { return a + b; }\nlet x = add2(1);`,
  },
  {
    name: 'neg_immutability_var',
    expectError: true,
    code: `let a = 1;\na = 2;`,
  },
  {
    name: 'neg_immutability_record_field',
    expectError: true,
    code: `type Pt = { x: number, y: number };\nlet p: Pt = { x: 1, y: 2 };\np.x = 9;`,
  },
  {
    name: 'neg_non_exhaustive_match',
    expectError: true,
    code: `type Tri = | A | B | C;\nfunction f(t: Tri): number { return match (t) { A => 1, B => 2 }; }`,
  },
  {
    name: 'neg_undefined_symbol',
    expectError: true,
    code: `println(doesNotExist);`,
  },
  {
    name: 'neg_missing_stdlib_import',
    expectError: true,
    code: `let s = FS.readFile("/tmp/none");`,
  },
  {
    name: 'neg_return_outside_function',
    expectError: true,
    code: `return 123;`,
  },
  {
    name: 'neg_module_privacy_violation',
    expectError: true,
    code: `module SecretMod {\n  function hidden(): number { return 7; }\n}\nprintln(SecretMod.hidden());`,
  },
];

function extractExampleCases(): DiffCase[] {
  const raw = [
    { name: 'ex01_gadt_eval', ex: example01GadtEval },
    { name: 'ex04_records_methods', ex: example04RecordsMethods },
    { name: 'ex05_nested_modules', ex: example05NestedModules },
    { name: 'ex06_pattern_matching', ex: example06PatternMatching },
    { name: 'ex29_loop_control_prime_lab', ex: example29LoopControlPrimeLab },
    { name: 'ex33_switch_and_list_comp', ex: example33SwitchAndListComp },
    { name: 'ex53_pure_switch_loops_ranges', ex: example53PureSwitchLoopsRanges },
    { name: 'ex54_core_ir_llvm_parity', ex: example54CoreIrLlvmParity },
  ];
  return raw.map(item => {
    let code = item.ex.code.trim();
    const modMatch = code.match(/module\s+([A-Za-z0-9_]+)\s*\{[\s\S]*export\s+function\s+run\s*\(/);
    if (modMatch && !new RegExp(`${modMatch[1]}\\.run\\(`).test(code)) {
      code += `\n${modMatch[1]}.run();\n`;
    }
    return { name: item.name, code };
  });
}

async function main() {
  const cc = findClang();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-native-suite-'));
  let failures = 0;

  const assertPass = (cond: boolean, label: string, detail = '') => {
    if (cond) {
      console.log(`  [PASS] ${label}`);
    } else {
      failures++;
      console.error(`  [FAIL] ${label}${detail ? ` :: ${detail}` : ''}`);
    }
  };

  try {
    console.log(`Using clang: ${cc}`);
    console.log(`Temp workspace: ${workDir}\n`);

    // ------------------------------------------------------------------------
    // 1. Build & Run Pure TypeLang Unit Tests
    // ------------------------------------------------------------------------
    console.log('=== [1/4] Building & Running Standalone Native Unit Tests ===');
    const unitBin = path.join(workDir, 'tlc-unit-tests');
    const buildUnits = runCmd('npx', ['tsx', TS_CLI, 'build', path.join(ROOT, 'typelang-native/tests/unit_tests.tl'), '--target', 'native', '--cc', cc, '-o', unitBin]);
    assertPass(buildUnits.status === 0, `Build unit_tests.tl (${(buildUnits.ms / 1000).toFixed(2)}s)`, buildUnits.stderr);
    if (buildUnits.status === 0) {
      const runUnits = runCmd(unitBin, []);
      process.stdout.write(runUnits.stdout);
      assertPass(runUnits.status === 0, 'Standalone TypeLang unit test binary exited 0', runUnits.stderr);
    }

    // ------------------------------------------------------------------------
    // 2. Build Native Compiler Binary & Stage-2 Self-Host Verification
    // ------------------------------------------------------------------------
    console.log('\n=== [2/4] Building Native Compiler Binary & Stage-2 Self-Host ===');
    const tlcNative = path.join(workDir, 'tlc-native');
    const buildCompiler = runCmd('npx', ['tsx', TS_CLI, 'build', path.join(NATIVE_SRC, 'main.tl'), '--target', 'native', '--cc', cc, '-o', tlcNative]);
    assertPass(buildCompiler.status === 0, `Build typelang-native/src/main.tl -> ELF (${(buildCompiler.ms / 1000).toFixed(2)}s)`, buildCompiler.stderr);

    if (buildCompiler.status !== 0) {
      throw new Error('Aborting because tlc-native build failed');
    }

    for (const f of ['types.tl', 'ast.tl', 'lexer.tl', 'parser.tl', 'checker.tl', 'llvm_emitter.tl', 'main.tl']) {
      const chk = checkWithNative(tlcNative, path.join(NATIVE_SRC, f));
      assertPass(chk.ok, `Self-check typelang-native/src/${f} (${chk.ms.toFixed(1)}ms)`, chk.rawErr || chk.report?.diagnostics.map(d => `${d.line}:${d.col} ${d.message}`).join('; '));
    }

    // Stage 2 self-compilation
    const stage2Ll = path.join(workDir, 'tlc_stage2.ll');
    const stage2Bin = path.join(workDir, 'tlc-stage2');
    const s2Emit = runCmd(tlcNative, [path.join(NATIVE_SRC, 'main.tl'), '--emit-ir', '-o', stage2Ll]);
    assertPass(s2Emit.status === 0 && fs.existsSync(stage2Ll), `Stage-2 emit LLVM IR of main.tl (${s2Emit.ms.toFixed(1)}ms)`, s2Emit.stderr);
    if (s2Emit.status === 0) {
      const s2Link = runCmd(cc, ['-O1', '-Wno-override-module', stage2Ll, RUNTIME_C, `-I${RUNTIME_INC}`, '-lm', '-lpthread', '-o', stage2Bin]);
      assertPass(s2Link.status === 0, `Stage-2 clang compile & link (${s2Link.ms.toFixed(1)}ms)`, s2Link.stderr);
      if (s2Link.status === 0) {
        const s2Chk = checkWithNative(stage2Bin, path.join(NATIVE_SRC, 'types.tl'));
        assertPass(s2Chk.ok, `Stage-2 compiler self-checks types.tl (${s2Chk.ms.toFixed(1)}ms)`, s2Chk.rawErr);
      }
    }

    // ------------------------------------------------------------------------
    // 3. Differential Parity Suite (TS Compiler vs typelang-native)
    // ------------------------------------------------------------------------
    console.log('\n=== [3/4] Differential Parity Suite (TypeScript vs typelang-native) ===');
    const diffDir = path.join(workDir, 'diff');
    fs.mkdirSync(diffDir, { recursive: true });

    const allPositiveCases = [...STANDALONE_DIFF_CASES, ...extractExampleCases()];
    for (const tc of allPositiveCases) {
      const caseDir = path.join(diffDir, tc.name);
      fs.mkdirSync(caseDir, { recursive: true });
      if (tc.files) {
        for (const [rel, content] of Object.entries(tc.files)) {
          fs.writeFileSync(path.join(caseDir, rel), content, 'utf8');
        }
      }
      const entryFile = path.join(caseDir, 'main.tl');
      fs.writeFileSync(entryFile, tc.code, 'utf8');

      const tsRes = compileAndRunTs(entryFile, cc, caseDir, 'prog');
      const natRes = compileAndRunNative(tlcNative, entryFile, cc, caseDir, 'prog');

      if (!tsRes.ok) {
        assertPass(false, `diff:${tc.name} (TS baseline failed)`, tsRes.err);
      } else if (!natRes.ok) {
        assertPass(false, `diff:${tc.name} (native failed)`, natRes.err);
      } else {
        const sameOut = tsRes.stdout === natRes.stdout;
        assertPass(
          sameOut,
          `diff:${tc.name} check+compile+stdout parity`,
          sameOut ? '' : `TS=${JSON.stringify(tsRes.stdout)} != Native=${JSON.stringify(natRes.stdout)}`
        );
      }
    }

    for (const tc of NEGATIVE_DIFF_CASES) {
      const caseDir = path.join(diffDir, tc.name);
      fs.mkdirSync(caseDir, { recursive: true });
      const entryFile = path.join(caseDir, 'main.tl');
      fs.writeFileSync(entryFile, tc.code, 'utf8');

      const tsChk = checkWithTs(entryFile);
      const natChk = checkWithNative(tlcNative, entryFile);
      const bothReject = !tsChk.ok && !natChk.ok;
      assertPass(
        bothReject,
        `neg:${tc.name} both TS & native reject`,
        bothReject ? '' : `ts.ok=${tsChk.ok} nat.ok=${natChk.ok} (${natChk.rawErr || ''})`
      );
    }

    // ------------------------------------------------------------------------
    // 4. Compiler Performance Benchmarks (typelang-native ELF vs TS)
    // ------------------------------------------------------------------------
    console.log('\n=== [4/4] Compiler Benchmarks (typelang-native ELF vs TypeScript) ===');
    const smallFile = path.join(diffDir, 'adt_recursive_eval', 'main.tl');
    const medFile = path.join(diffDir, 'ex54_core_ir_llvm_parity', 'main.tl');
    const parserFile = path.join(NATIVE_SRC, 'parser.tl');
    const checkerFile = path.join(NATIVE_SRC, 'checker.tl');

    const workloads = [
      { label: 'small (adt_recursive_eval, ~18 lines)', file: smallFile, iters: 7 },
      { label: 'medium (ex54_core_ir_llvm_parity, ~140 lines)', file: medFile, iters: 7 },
      { label: 'large (parser.tl, 1,771 lines)', file: parserFile, iters: 5 },
      { label: 'xlarge (checker.tl + 5 imports, 2,672 lines)', file: checkerFile, iters: 5 },
    ];

    const warmTsCheck = (f: string) => {
      const t0 = performance.now();
      compileCliProject(ROOT, f, { useCache: false });
      return performance.now() - t0;
    };
    const warmTsFull = (f: string) => {
      const t0 = performance.now();
      const proj = compileCliProject(ROOT, f, { useCache: false });
      if (proj.linkedProgram) {
        const core = new CoreLowerer().lower(proj.linkedProgram);
        new CoreLLVMCodeGen().generate(core, { target: 'native' });
      }
      return performance.now() - t0;
    };

    // Warm up V8 JIT for warm TS measurements
    warmTsFull(smallFile);
    warmTsFull(parserFile);

    console.log('\n  Check-only latency (median ms):');
    console.log('  -------------------------------------------------------------------------------');
    console.log('  Workload                                      | Native ELF | TS Warm | TS Cold CLI');
    console.log('  -------------------------------------------------------------------------------');
    for (const w of workloads) {
      const natTimes: number[] = [];
      const tsWarmTimes: number[] = [];
      for (let i = 0; i < w.iters; i++) {
        natTimes.push(runCmd(tlcNative, [w.file, '--check']).ms);
        tsWarmTimes.push(warmTsCheck(w.file));
      }
      // 1-2 cold CLI runs (since tsx startup is ~400-800ms per process)
      const tsColdTimes: number[] = [];
      for (let i = 0; i < 2; i++) {
        tsColdTimes.push(runCmd('npx', ['tsx', TS_CLI, 'check', '--no-cache', w.file]).ms);
      }
      const nMed = median(natTimes);
      const wMed = median(tsWarmTimes);
      const cMed = median(tsColdTimes);
      const col1 = w.label.padEnd(46);
      console.log(`  ${col1}| ${nMed.toFixed(1).padStart(7)} ms | ${wMed.toFixed(1).padStart(5)} ms | ${cMed.toFixed(1).padStart(8)} ms`);
    }

    console.log('\n  Full Check + LLVM IR emission latency (median ms):');
    console.log('  -------------------------------------------------------------------------------');
    console.log('  Workload                                      | Native ELF | TS Warm Full');
    console.log('  -------------------------------------------------------------------------------');
    const irTmp = path.join(workDir, 'bench_out.ll');
    for (const w of workloads) {
      const natTimes: number[] = [];
      const tsFullTimes: number[] = [];
      for (let i = 0; i < w.iters; i++) {
        natTimes.push(runCmd(tlcNative, [w.file, '--emit-ir', '-o', irTmp]).ms);
        tsFullTimes.push(warmTsFull(w.file));
      }
      const nMed = median(natTimes);
      const fMed = median(tsFullTimes);
      const col1 = w.label.padEnd(46);
      console.log(`  ${col1}| ${nMed.toFixed(1).padStart(7)} ms | ${fMed.toFixed(1).padStart(9)} ms`);
    }
    console.log('  -------------------------------------------------------------------------------\n');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }

  console.log(`\nSummary: ${failures === 0 ? 'ALL SUITES PASSED' : `${failures} FAILURE(S)`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
