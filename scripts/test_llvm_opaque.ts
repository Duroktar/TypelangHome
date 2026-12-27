import { Lexer } from '../src/lang/lexer';
import { Parser } from '../src/lang/parser';
import { CoreLowerer } from '../src/lang/core_lower';
import { CoreLLVMCodeGen, LLVMTargetProfile } from '../src/lang/core_codegen_llvm';
import { LLVMInterpreter } from '../src/lang/llvm_interpreter';
import { validateOpaqueLLVMIR } from '../src/lang/llvm_validator';
import { llvmTestCases } from '../src/lang/tests_llvm';
import { CODEGEN_TEST_CASES } from '../src/lang/tests_codegen';
import { EXAMPLES } from '../src/lang/examples';

const TARGETS: LLVMTargetProfile[] = ['native', 'wasm-wasi', 'wasm-js'];

function compileToLLVM(code: string, target: LLVMTargetProfile): string {
  const tokens = new Lexer(code).tokenize();
  const ast = new Parser(tokens).parseProgram();
  const core = new CoreLowerer().lower(ast);
  return new CoreLLVMCodeGen().generate(core, { target });
}

function isDomOrInteractive(code: string): boolean {
  return /\b(DOM|Canvas|document|window|requestAnimationFrame|Audio|WebGL|fetch|http)\b/.test(code);
}

function main() {
  let validated = 0;
  let vmParityChecks = 0;
  const failures: string[] = [];

  console.log('=== Opaque-ptr LLVM IR Validation (native / wasm-wasi / wasm-js) ===\n');

  // 1. LLVM unit test cases
  for (const tc of llvmTestCases) {
    for (const target of TARGETS) {
      try {
        const ir = compileToLLVM(tc.code, target);
        const res = validateOpaqueLLVMIR(ir, { target });
        if (!res.valid) {
          failures.push(`[llvm-unit:${tc.name}:${target}] ${res.errors.map(e => `L${e.line}: ${e.message}`).join('; ')}`);
        }
        validated++;
      } catch (err: any) {
        failures.push(`[llvm-unit:${tc.name}:${target}] Exception: ${err.message}`);
      }
    }
  }
  console.log(`Validated ${llvmTestCases.length} llvmTestCases x ${TARGETS.length} targets.`);

  // 2. Codegen test cases + native vs wasm-js VM parity
  const vm = new LLVMInterpreter();
  for (const tc of CODEGEN_TEST_CASES) {
    let nativeIR = '';
    let wasmJsIR = '';
    for (const target of TARGETS) {
      try {
        const ir = compileToLLVM(tc.code, target);
        const res = validateOpaqueLLVMIR(ir, { target });
        if (!res.valid) {
          failures.push(`[codegen:${tc.id}:${target}] ${res.errors.map(e => `L${e.line}: ${e.message}`).join('; ')}`);
        }
        if (target === 'native') nativeIR = ir;
        if (target === 'wasm-js') wasmJsIR = ir;
        validated++;
      } catch (err: any) {
        failures.push(`[codegen:${tc.id}:${target}] Exception: ${err.message}`);
      }
    }

    if (tc.expectedLLVM?.execute && nativeIR && wasmJsIR && !isDomOrInteractive(tc.code)) {
      try {
        const nativeOut = vm.execute(nativeIR);
        const wasmOut = vm.execute(wasmJsIR);
        const nativeStdout = nativeOut.stdout.join('\n').trim();
        const wasmStdout = wasmOut.stdout.join('\n').trim();
        if (nativeOut.exitCode !== wasmOut.exitCode) {
          failures.push(`[vm-parity:${tc.id}] exitCode mismatch: native=${nativeOut.exitCode} wasm-js=${wasmOut.exitCode}`);
        } else if (nativeStdout !== wasmStdout) {
          failures.push(`[vm-parity:${tc.id}] stdout mismatch:\n  native:  ${JSON.stringify(nativeStdout)}\n  wasm-js: ${JSON.stringify(wasmStdout)}`);
        } else {
          vmParityChecks++;
        }
      } catch (err: any) {
        failures.push(`[vm-parity:${tc.id}] VM error: ${err.message}`);
      }
    }
  }
  console.log(`Validated ${CODEGEN_TEST_CASES.length} CODEGEN_TEST_CASES x ${TARGETS.length} targets (${vmParityChecks} native/wasm-js VM parity checks passed).`);

  // 3. All canonical examples (IR structural validation for all 3 targets)
  let nonDomExamples = 0;
  for (const ex of EXAMPLES) {
    // Examples 34/45 showcase deliberate errors; example 51 uses virtual manifest package linking
    if (
      ex.id === 'ariadne_diagnostics_showcase' ||
      ex.id === '45_typechecker_stress_test' ||
      ex.id === 'manifest_aliases_and_gist'
    ) {
      continue;
    }
    const tlFiles = ex.files ? ex.files.filter(f => f.name.endsWith('.tl')) : [];
    const code =
      tlFiles.length > 0
        ? tlFiles.map(f => `// File: ${f.name}\n${f.content}`).join('\n\n')
        : (ex.code || '');
    const isDom = isDomOrInteractive(code) || /\b(setTimeout|clearTimeout|setInterval|clearInterval)\b/.test(code);
    if (!isDom) nonDomExamples++;
    const allowedExternalSymbols = isDom
      ? [
          'DOM_h',
          'DOM_getElementById',
          'DOM_mount',
          'DOM_setText',
          'DOM_startMusic',
          'DOM_stopMusic',
          'DOM_playCustomTone',
          'DOM_playNoise',
          'DOM_playRamp',
          'DOM_playSequence',
          'DOM_playTone',
          'DOM_confetti',
          'requestAnimationFrame',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ]
      : [];
    for (const target of TARGETS) {
      try {
        const ir = compileToLLVM(code, target);
        const res = validateOpaqueLLVMIR(ir, { target, allowedExternalSymbols });
        if (!res.valid) {
          failures.push(`[example:${ex.id}:${target}] ${res.errors.slice(0, 5).map(e => `L${e.line}: ${e.message}`).join('; ')}`);
        }
        validated++;
      } catch (err: any) {
        failures.push(`[example:${ex.id}:${target}] Exception: ${err.message}`);
      }
    }
  }
  console.log(`Validated ${EXAMPLES.length} canonical examples (${nonDomExamples} non-DOM) x ${TARGETS.length} targets.`);

  console.log(`\nTotal IR validations: ${validated}, VM parity checks: ${vmParityChecks}, failures: ${failures.length}`);
  if (failures.length > 0) {
    console.error('\nFailures:');
    for (const f of failures.slice(0, 40)) {
      console.error(`  - ${f}`);
    }
    if (failures.length > 40) {
      console.error(`  ... and ${failures.length - 40} more`);
    }
    process.exit(1);
  }
  console.log('\nPASS: All opaque-ptr LLVM IR validations and VM parity checks succeeded.');
}

main();
