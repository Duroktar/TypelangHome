// ============================================================================
// TypeLang Core Language & LLVM Backend Test Suite
// ============================================================================

import { Lexer } from '../src/lang/lexer';
import { Parser } from '../src/lang/parser';
import { CoreLowerer } from '../src/lang/core_lower';
import { coreToString } from '../src/lang/core';
import { CoreLLVMCodeGen } from '../src/lang/core_codegen_llvm';
import { CoreCCodeGen } from '../src/lang/core_codegen_c';
import { LLVMInterpreter } from '../src/lang/llvm_interpreter';
import { VirtualSystemHost } from '../src/lang/vfs';
import { ProjectWorkspace } from '../src/lang/workspace';
import { compileAndBundleWorkspace } from '../src/lang/bundler';
import { example01GadtEval } from '../src/lang/examples/01_gadt_eval';

export interface CoreSuiteOptions {
  filter?: string;
  verbose?: boolean;
}

export interface CoreSuiteResult {
  total: number;
  passed: number;
  failed: number;
  durationMs: number;
  errors: string[];
}

export function runCoreTests(options: CoreSuiteOptions = {}): CoreSuiteResult {
  const start = performance.now();
  const filterLower = options.filter?.trim().toLowerCase();
  const verbose = Boolean(options.verbose);

  const cases = [
    {
      name: 'Core basic arithmetic & function lowering',
      code: `
function add(a: number, b: number): number {
  return a + b;
}

let result = add(10.0, 32.0);
println(to_string(result));
`,
      expectedStdout: ['42'],
    },
    {
      name: 'Core Example 01 (GADT Expression Evaluator)',
      code: example01GadtEval.code,
      expectedStdout: ['21 + 21 = 42', 'If true then 100 else 0 = 100'],
    },
  ].filter(c => !filterLower || c.name.toLowerCase().includes(filterLower));

  let passed = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const tc of cases) {
    try {
      const tokens = new Lexer(tc.code).tokenize();
      const ast = new Parser(tokens).parseProgram();
      const coreProgram = new CoreLowerer().lower(ast);
      const llvmIR = new CoreLLVMCodeGen().generate(coreProgram);

      if (verbose) {
        console.log(`\n--- ${tc.name} ---`);
        console.log(coreToString(coreProgram));
      }

      const execResult = new LLVMInterpreter().execute(llvmIR);
      if (execResult.error) {
        failed++;
        errors.push(`${tc.name}: ${execResult.error}`);
        continue;
      }

      const actual = execResult.stdout.map(s => s.trim());
      if (JSON.stringify(actual) !== JSON.stringify(tc.expectedStdout)) {
        failed++;
        errors.push(
          `${tc.name}: Expected ${JSON.stringify(tc.expectedStdout)}, got ${JSON.stringify(actual)}`
        );
        continue;
      }

      passed++;
      if (verbose) {
        console.log(`✓ ${tc.name} passed (stdout: ${actual.join(' | ')})`);
      }
    } catch (err: any) {
      failed++;
      errors.push(`${tc.name}: ${err?.message || String(err)}`);
    }
  }

  // Verify Core IR preserves typed extern declarations (functions and modules)
  const externCaseName = 'Core IR preserves extern function and extern module declarations';
  const includeExternCase = !filterLower || externCaseName.toLowerCase().includes(filterLower);
  if (includeExternCase) {
    try {
      const code = `
extern function c_hypot(a: f32, b: f32): f32 as "hypotf_wrap";
extern module NativeVec {
  fn dot(x: i32, y: i32): i32 as "vec_dot";
}
let out = c_hypot(3.0, 4.0) + NativeVec.dot(1.0, 2.0);
println(to_string(out));
`;
      const tokens = new Lexer(code).tokenize();
      const ast = new Parser(tokens).parseProgram();
      const coreProgram = new CoreLowerer().lower(ast);
      const printed = coreToString(coreProgram);

      if (!coreProgram.externDecls || coreProgram.externDecls.length !== 2) {
        throw new Error(`Expected 2 externDecls, got ${coreProgram.externDecls?.length ?? 0}`);
      }
      if (!printed.includes('extern c_hypot') || !printed.includes('c:hypotf_wrap')) {
        throw new Error(`coreToString missing c_hypot extern declaration:\n${printed}`);
      }
      if (!printed.includes('extern NativeVec_dot') || !printed.includes('c:vec_dot')) {
        throw new Error(`coreToString missing NativeVec_dot extern declaration:\n${printed}`);
      }
      passed++;
      if (verbose) {
        console.log(`✓ ${externCaseName} passed`);
      }
    } catch (err: any) {
      failed++;
      errors.push(`${externCaseName}: ${err?.message || String(err)}`);
    }
  }

  // Verify multi-file bundling lowers named/wildcard submodule imports & imported extern modules
  const multiModCaseName = 'Core IR bundles imported submodules, wildcard imports, and extern modules';
  const includeMultiModCase = !filterLower || multiModCaseName.toLowerCase().includes(filterLower);
  if (includeMultiModCase) {
    try {
      const host = new VirtualSystemHost();
      host.writeFile(
        '/proj/typelang.toml',
        'name = "mod-core-test"\nversion = "0.1.0"\nentry = "src/main.tl"\n'
      );
      host.writeFile(
        '/proj/src/ffi.tl',
        `extern module NativeMath {
  fn triple(x: i32): i32 as "native_triple_i32";
}
export function triple(x: number): number {
  return NativeMath.triple(x);
}
`
      );
      host.writeFile(
        '/proj/src/pkg.tl',
        `export function pkgVersion(): number {
  return 1.0;
}
export module SubMod {
  export function bump(n: number): number {
    return n + 5.0;
  }
}
`
      );
      host.writeFile(
        '/proj/src/state.tl',
        `export let mut counter: number = 10.0;
export function resetCounter(): void {
  counter = 0.0;
}
export function readCounter(): number {
  return counter;
}
`
      );
      host.writeFile(
        '/proj/src/main.tl',
        `import { SubMod } from "./pkg"
import { * } from "./ffi"
import { resetCounter, readCounter } from "./state"

resetCounter();
let v = SubMod.bump(triple(2.0)) + readCounter();
println(to_string(v));
`
      );
      const workspace = new ProjectWorkspace(host);
      const bundled = compileAndBundleWorkspace(workspace, '/proj/src/main.tl');
      if (!bundled.linkedProgram || bundled.diagnostics.some(d => d.severity === 'error')) {
        throw new Error(
          `Expected clean multi-file bundle, got diagnostics: ${JSON.stringify(bundled.diagnostics)}`
        );
      }
      const coreProgram = new CoreLowerer().lower(bundled.linkedProgram);
      const cSource = new CoreCCodeGen().generate(coreProgram);
      if (!coreProgram.externDecls?.some(e => e.cSymbol === 'native_triple_i32')) {
        throw new Error('Core IR missing imported extern module symbol native_triple_i32');
      }
      if (!cSource.includes('extern int32_t native_triple_i32(int32_t);')) {
        throw new Error('Generated C11 missing extern declaration for imported extern module');
      }
      if (!cSource.includes('tl_g_') || !cSource.includes('_counter')) {
        throw new Error('Generated C11 missing global variable for write-only mutated module let mut');
      }
      passed++;
      if (verbose) {
        console.log(`✓ ${multiModCaseName} passed`);
      }
    } catch (err: any) {
      failed++;
      errors.push(`${multiModCaseName}: ${err?.message || String(err)}`);
    }
  }

  const nullaryGadtCaseName = 'core-nullary-gadt-in-module';
  const includeNullaryGadtCase = !filterLower || nullaryGadtCaseName.toLowerCase().includes(filterLower);
  if (includeNullaryGadtCase) {
    try {
      const host = new VirtualSystemHost();
      host.writeFile(
        '/gadt_proj/src/types.tl',
        `export type Preset =
  | RollingHills
  | Island
  | Flat;

export function presetFromIdx(idx: number): Preset {
  return switch (idx) {
    case 1: Island
    case 2: Flat
    default: RollingHills
  };
}

export function presetLabel(p: Preset): string {
  return match (p) {
    RollingHills => "Rolling Hills"
    Island => "Island"
    Flat => "Flat"
  };
}
`
      );
      host.writeFile(
        '/gadt_proj/src/main.tl',
        `import { presetFromIdx, presetLabel } from "./types"
println(presetLabel(presetFromIdx(0)));
`
      );
      const workspace = new ProjectWorkspace(host);
      const bundled = compileAndBundleWorkspace(workspace, '/gadt_proj/src/main.tl');
      if (!bundled.linkedProgram || bundled.diagnostics.some(d => d.severity === 'error')) {
        throw new Error(`Unexpected GADT bundle diagnostics: ${JSON.stringify(bundled.diagnostics)}`);
      }
      const coreProgram = new CoreLowerer().lower(bundled.linkedProgram);
      const coreText = coreToString(coreProgram);
      if (coreText.includes('_types_Island') || coreText.includes('_types_Flat') || coreText.includes('_types_RollingHills')) {
        throw new Error(`Nullary GADT constructor was wrongly mangled in Core IR:\n${coreText}`);
      }
      passed++;
      if (verbose) {
        console.log(`✓ ${nullaryGadtCaseName} passed`);
      }
    } catch (err: any) {
      failed++;
      errors.push(`${nullaryGadtCaseName}: ${err?.message || String(err)}`);
    }
  }

  const total = cases.length + (includeExternCase ? 1 : 0) + (includeMultiModCase ? 1 : 0) + (includeNullaryGadtCase ? 1 : 0);

  return {
    total,
    passed,
    failed,
    durationMs: Math.round(performance.now() - start),
    errors,
  };
}

if (process.argv[1]?.endsWith('test_core.ts')) {
  const verbose = process.argv.includes('--verbose') || process.argv.includes('-v');
  const filter = process.argv.find(a => a.startsWith('--filter='))?.slice(9);
  const res = runCoreTests({ verbose, filter });

  if (res.failed > 0) {
    console.error(`❌ ${res.failed}/${res.total} Core pipeline tests failed:`);
    res.errors.forEach(e => console.error(`  - ${e}`));
    process.exit(1);
  }
  console.log(`🎉 All ${res.passed}/${res.total} Core IR + LLVM SSA tests passed (${res.durationMs}ms)!`);
  process.exit(0);
}
