import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { WASI } from 'wasi';
import { execFileSync, spawnSync } from 'child_process';
import { Lexer } from '../src/lang/lexer';
import { Parser } from '../src/lang/parser';
import { TypeChecker } from '../src/lang/checker';
import { Evaluator } from '../src/lang/evaluator';
import { JSCodeGenerator } from '../src/lang/codegen_js';
import { JSSandbox } from '../src/lang/js_runtime';
import { CoreLowerer } from '../src/lang/core_lower';
import { CoreLLVMCodeGen, LLVMTargetProfile } from '../src/lang/core_codegen_llvm';
import { LLVMInterpreter } from '../src/lang/llvm_interpreter';
import { validateOpaqueLLVMIR } from '../src/lang/llvm_validator';
import { parseNativeDiagnosticsOutput, computeImmutableToMutFix } from '../src/lsp/src/engine';

interface PassSpec {
  file: string;
  expectedSubstrings: string[];
  args?: string[];
  files?: Record<string, string>;
}

const PASSES: PassSpec[] = [
  {
    file: 'selfhost/pass0_driver.tl',
    args: ['input.tl'],
    files: { 'input.tl': '19 + 23' },
    expectedSubstrings: ['pass0:argc=1', 'pass0:first=49:char=A', 'pass0:done'],
  },
  {
    file: 'selfhost/pass1_expr_compiler.tl',
    expectedSubstrings: ['pass1:tokens=5', 'pass1:eval=32', 'pass1:ir_ok=true'],
  },
  {
    file: 'selfhost/pass2_data_closures.tl',
    expectedSubstrings: ['pass2:counter=11,12', 'pass2:fact=120', 'pass2:rec=tl:3', 'pass2:arr=24'],
  },
  {
    file: 'selfhost/pass3_adt_match.tl',
    expectedSubstrings: ['pass3:eval=19', 'pass3:switch=one:many', 'pass3:comp=14'],
  },
  {
    file: 'selfhost/pass4_typechecker.tl',
    expectedSubstrings: ['pass4:t1=number:t2=error:t3=boolean'],
  },
  {
    file: 'selfhost/pass5_pipeline.tl',
    args: ['input.tl'],
    files: { 'input.tl': '19 + 23' },
    expectedSubstrings: ['pass5:native_ok=true', 'pass5:wasi_ok=true', 'pass5:wasmjs_ok=true'],
  },
  {
    file: 'selfhost/pass6_compiler.tl',
    args: ['input.tl'],
    files: { 'input.tl': 'let mut x: number = 19;\nx = x + 23;\nprintln(x);\n' },
    expectedSubstrings: ['pass6:ok=true', 'pass6:ir_ok=true'],
  },
  {
    file: 'selfhost/pass7_bootstrap.tl',
    args: ['input.tl'],
    files: { 'input.tl': 'let mut arr: number[] = [19, 23];\nprintln(arr[0] + arr[1]);\n' },
    expectedSubstrings: ['pass7:ok=true', 'pass7:ir_ok=true'],
  },
  {
    file: 'selfhost/pass8_bootstrap.tl',
    args: ['input.tl'],
    files: { 'input.tl': 'let mut arr: number[] = [19, 23];\nprintln(arr[0] + arr[1]);\n' },
    expectedSubstrings: ['pass8:ok=true', 'pass8:ir_ok=true'],
  },
];

const TARGETS: LLVMTargetProfile[] = ['native', 'wasm-wasi', 'wasm-js'];

function detectClang(): string | null {
  const candidates = [
    'clang',
    path.join(os.homedir(), '.local', 'bin', 'clang'),
    '/usr/bin/clang',
    '/usr/local/bin/clang',
  ];
  for (const c of candidates) {
    const res = spawnSync(c, ['--version'], { encoding: 'utf8', timeout: 3000 });
    if (res.status === 0) return c;
  }
  return null;
}

function testCliWasmEmit(): void {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-wasm-cli-'));
  try {
    const srcFile = path.join(tmpDir, 'hello.tl');
    fs.writeFileSync(srcFile, 'println(19 + 23);\n', 'utf8');

    const cliEntry = path.resolve('src/cli/index.ts');

    // 1. wasm-wasi --emit-ir
    const wasiIrOut = path.join(tmpDir, 'hello_wasi.ll');
    execFileSync(
      'npx',
      ['tsx', cliEntry, 'build', srcFile, '--target', 'wasm-wasi', '--emit-ir', '-o', wasiIrOut],
      { stdio: 'pipe', encoding: 'utf8' }
    );
    if (!fs.existsSync(wasiIrOut)) {
      throw new Error('CLI did not write wasm-wasi .ll output');
    }
    const wasiIR = fs.readFileSync(wasiIrOut, 'utf8');
    const wasiVal = validateOpaqueLLVMIR(wasiIR, { target: 'wasm-wasi' });
    if (!wasiVal.valid) {
      throw new Error(`CLI wasm-wasi IR invalid: ${wasiVal.errors.map(e => `L${e.line}: ${e.message}`).join('; ')}`);
    }

    // 2. wasm-js --emit-ir (should emit .ll and companion .mjs loader)
    const jsIrOut = path.join(tmpDir, 'hello_js.ll');
    execFileSync(
      'npx',
      ['tsx', cliEntry, 'build', srcFile, '--target', 'wasm-js', '--emit-ir', '-o', jsIrOut],
      { stdio: 'pipe', encoding: 'utf8' }
    );
    if (!fs.existsSync(jsIrOut)) {
      throw new Error('CLI did not write wasm-js .ll output');
    }
    const jsIR = fs.readFileSync(jsIrOut, 'utf8');
    const jsVal = validateOpaqueLLVMIR(jsIR, { target: 'wasm-js' });
    if (!jsVal.valid) {
      throw new Error(`CLI wasm-js IR invalid: ${jsVal.errors.map(e => `L${e.line}: ${e.message}`).join('; ')}`);
    }
    const loaderPath = path.join(tmpDir, 'hello_js.mjs');
    if (!fs.existsSync(loaderPath)) {
      throw new Error(`CLI did not write companion wasm-js loader: ${loaderPath}`);
    }
    const loaderCode = fs.readFileSync(loaderPath, 'utf8');
    if (!loaderCode.includes('_tl_host_println_num')) {
      throw new Error('Companion wasm-js loader is missing expected host import bindings');
    }

    // 3. When clang is absent, building wasm-wasi without --emit-ir must fail cleanly (no silent gcc fallback)
    const clang = detectClang();
    if (!clang) {
      const wasmBinOut = path.join(tmpDir, 'hello.wasm');
      const res = spawnSync(
        'npx',
        ['tsx', cliEntry, 'build', srcFile, '--target', 'wasm-wasi', '-o', wasmBinOut],
        { encoding: 'utf8' }
      );
      const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
      if (res.status === 0) {
        throw new Error('Expected non-zero exit when clang is missing for wasm-wasi binary build');
      }
      if (!/clang/i.test(combined)) {
        throw new Error(`Expected clear clang guidance in error output, got: ${combined}`);
      }
      console.log('CLI: Verified clean non-zero error with clang command when clang is missing (no silent gcc fallback).');
    }

    console.log('CLI: Verified --target wasm-wasi --emit-ir and --target wasm-js --emit-ir (+ .mjs loader).');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function verifyRealToolchains(clangPath: string, failures: string[]): Promise<void> {
  console.log(`\n=== Real Binary Compilation & Execution (${clangPath}) ===\n`);
  const cliEntry = path.resolve('src/cli/index.ts');
  const buildTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-real-selfhost-'));

  try {
    for (const pass of PASSES) {
      const label = path.basename(pass.file);
      const base = label.replace(/\.tl$/, '');

      // 1. Native ELF binary via CLI (`--target native`)
      const nativeBin = path.join(buildTmp, `${base}_native`);
      const nativeBuild = spawnSync(
        'npx',
        ['tsx', cliEntry, 'build', path.resolve(pass.file), '--target', 'native', '--no-cache', '-o', nativeBin],
        { encoding: 'utf8' }
      );
      if (nativeBuild.status !== 0 || !fs.existsSync(nativeBin)) {
        failures.push(`[${label}:real:native:build] ${nativeBuild.stderr || nativeBuild.stdout}`);
        console.log(`FAIL ${label} (real native build)`);
      } else {
        const runTmp = fs.mkdtempSync(path.join(buildTmp, `run-native-${base}-`));
        if (pass.files) {
          for (const [k, v] of Object.entries(pass.files)) {
            fs.writeFileSync(path.join(runTmp, k), v, 'utf8');
          }
        }
        const runRes = spawnSync(nativeBin, pass.args ?? [], { cwd: runTmp, encoding: 'utf8', timeout: 10000 });
        const stdout = runRes.stdout || '';
        if (runRes.status !== 0) {
          failures.push(`[${label}:real:native:run] exit=${runRes.status} signal=${runRes.signal} stderr=${runRes.stderr || ''}`);
        } else {
          for (const expected of pass.expectedSubstrings) {
            if (!stdout.includes(expected)) {
              failures.push(`[${label}:real:native:run] missing ${JSON.stringify(expected)} in ${JSON.stringify(stdout)}`);
            }
          }
        }
      }

      // 2. WASI CLI `.wasm` binary via CLI (`--target wasm-wasi`) + Node WASI
      const wasiOut = path.join(buildTmp, `${base}_wasi.wasm`);
      const wasiBuild = spawnSync(
        'npx',
        ['tsx', cliEntry, 'build', path.resolve(pass.file), '--target', 'wasm-wasi', '--no-cache', '-o', wasiOut],
        { encoding: 'utf8' }
      );
      if (wasiBuild.status !== 0 || !fs.existsSync(wasiOut)) {
        failures.push(`[${label}:real:wasm-wasi:build] ${wasiBuild.stderr || wasiBuild.stdout}`);
        console.log(`FAIL ${label} (real wasm-wasi build)`);
      } else {
        const runTmp = fs.mkdtempSync(path.join(buildTmp, `run-wasi-${base}-`));
        if (pass.files) {
          for (const [k, v] of Object.entries(pass.files)) {
            fs.writeFileSync(path.join(runTmp, k), v, 'utf8');
          }
        }
        const outLog = path.join(runTmp, '__wasi_stdout.txt');
        const errLog = path.join(runTmp, '__wasi_stderr.txt');
        const outFd = fs.openSync(outLog, 'w');
        const errFd = fs.openSync(errLog, 'w');
        try {
          const wasi = new WASI({
            version: 'preview1',
            args: [wasiOut, ...(pass.args ?? [])],
            preopens: { '.': runTmp },
            stdout: outFd,
            stderr: errFd,
          });
          const wasmBytes = fs.readFileSync(wasiOut);
          const wasmMod = await WebAssembly.compile(wasmBytes);
          const instance = await WebAssembly.instantiate(wasmMod, wasi.getImportObject() as any);
          wasi.start(instance);
        } catch (err: any) {
          failures.push(`[${label}:real:wasm-wasi:run] ${err?.message || String(err)}`);
        } finally {
          fs.closeSync(outFd);
          fs.closeSync(errFd);
        }
        const wasiStdout = fs.existsSync(outLog) ? fs.readFileSync(outLog, 'utf8') : '';
        for (const expected of pass.expectedSubstrings) {
          if (!wasiStdout.includes(expected)) {
            failures.push(`[${label}:real:wasm-wasi:run] missing ${JSON.stringify(expected)} in ${JSON.stringify(wasiStdout)}`);
          }
        }
      }

      // 3. JS-hosted freestanding `.wasm` + `.mjs` loader via CLI (`--target wasm-js`)
      const jsWasmOut = path.join(buildTmp, `${base}_js.wasm`);
      const jsLoaderOut = path.join(buildTmp, `${base}_js.mjs`);
      const jsBuild = spawnSync(
        'npx',
        ['tsx', cliEntry, 'build', path.resolve(pass.file), '--target', 'wasm-js', '--no-cache', '-o', jsWasmOut],
        { encoding: 'utf8' }
      );
      if (jsBuild.status !== 0 || !fs.existsSync(jsWasmOut) || !fs.existsSync(jsLoaderOut)) {
        failures.push(`[${label}:real:wasm-js:build] ${jsBuild.stderr || jsBuild.stdout}`);
        console.log(`FAIL ${label} (real wasm-js build)`);
      } else {
        let jsWasmStdout = '';
        try {
          const mod = await import(pathToFileURL(jsLoaderOut).href);
          const wasmBytes = fs.readFileSync(jsWasmOut);
          const code = await mod.runMain(wasmBytes, {
            args: pass.args ?? [],
            files: pass.files ? { ...pass.files } : {},
            onPrint: (text: string) => {
              jsWasmStdout += text;
            },
            onError: (_text: string) => {},
          });
          if (code !== 0) {
            failures.push(`[${label}:real:wasm-js:run] non-zero exit=${code}`);
          }
        } catch (err: any) {
          failures.push(`[${label}:real:wasm-js:run] ${err?.message || String(err)}`);
        }
        for (const expected of pass.expectedSubstrings) {
          if (!jsWasmStdout.includes(expected)) {
            failures.push(`[${label}:real:wasm-js:run] missing ${JSON.stringify(expected)} in ${JSON.stringify(jsWasmStdout)}`);
          }
        }
      }

      console.log(`PASS ${label} (real binaries: native ELF + wasm-wasi + wasm-js)`);
    }

    // Extra runtime parity test across native / wasm-wasi / wasm-js for IEEE-754 formatting, Math_*, string/dynamic indexing & +
    const rtSrc = path.join(buildTmp, 'runtime_parity.tl');
    fs.writeFileSync(
      rtSrc,
      [
        'let empty = "";',
        'let single = "A";',
        'let words = ["Pro", "duction"];',
        'let rec = { a: "Type", b: "Lang" };',
        'let s019 = to_string(0.19);',
        'let s0125 = to_string(0.125);',
        'let pf = to_string(parse_float("1.5e2"));',
        'let mlog = to_string(Math.round(Math.log(1.0)));',
        'let mpow = to_string(Math.pow(2.0, -2.0));',
        'let mcos = to_string(Math.round(Math.cos(0.0)));',
        'let msin = to_string(Math.round(Math.sin(0.0)));',
        'let matan = to_string(Math.round(Math.atan2(1.0, 0.0) * 100.0));',
        'println("rt:" + s019 + ":" + s0125 + ":" + pf + ":" + mlog + ":" + mpow + ":" + mcos + ":" + msin + ":" + matan);',
        'println("idx:" + ("TypeLang"[4]) + ":" + words[0][1] + ":" + (words[0] + words[1]) + ":" + (rec.a + rec.b) + ":" + to_string(empty == "") + ":" + to_string(single == "A"));',
      ].join('\n'),
      'utf8'
    );
    const rtExpected = ['rt:0.19:0.125:150:0:0.25:1:0:157', 'idx:L:r:Production:TypeLang:true:true'];

    const rtNat = path.join(buildTmp, 'rt_native');
    const rtWasi = path.join(buildTmp, 'rt_wasi.wasm');
    const rtJs = path.join(buildTmp, 'rt_js.wasm');
    const rtJsLoader = path.join(buildTmp, 'rt_js.mjs');

    const bNat = spawnSync('npx', ['tsx', cliEntry, 'build', rtSrc, '--target', 'native', '--no-cache', '-o', rtNat], { encoding: 'utf8' });
    const bWasi = spawnSync('npx', ['tsx', cliEntry, 'build', rtSrc, '--target', 'wasm-wasi', '--no-cache', '-o', rtWasi], { encoding: 'utf8' });
    const bJs = spawnSync('npx', ['tsx', cliEntry, 'build', rtSrc, '--target', 'wasm-js', '--no-cache', '-o', rtJs], { encoding: 'utf8' });

    if (bNat.status !== 0 || bWasi.status !== 0 || bJs.status !== 0) {
      failures.push(
        `[runtime_parity:build] native=${bNat.status} wasi=${bWasi.status} wasm-js=${bJs.status} :: ${bNat.stderr || bWasi.stderr || bJs.stderr}`
      );
    } else {
      const rNat = spawnSync(rtNat, [], { encoding: 'utf8', timeout: 10000 });
      const natOut = rNat.stdout || '';

      const wasiOutLog = path.join(buildTmp, '__rt_wasi_stdout.txt');
      const wasiErrLog = path.join(buildTmp, '__rt_wasi_stderr.txt');
      const outFd = fs.openSync(wasiOutLog, 'w');
      const errFd = fs.openSync(wasiErrLog, 'w');
      try {
        const wasi = new WASI({ version: 'preview1', args: [rtWasi], stdout: outFd, stderr: errFd });
        const wasiMod = await WebAssembly.compile(fs.readFileSync(rtWasi));
        const wasiInst = await WebAssembly.instantiate(wasiMod, wasi.getImportObject() as any);
        wasi.start(wasiInst);
      } finally {
        fs.closeSync(outFd);
        fs.closeSync(errFd);
      }
      const wasiOut = fs.readFileSync(wasiOutLog, 'utf8');

      let jsOut = '';
      const mod = await import(pathToFileURL(rtJsLoader).href);
      await mod.runMain(fs.readFileSync(rtJs), {
        onPrint: (t: string) => { jsOut += t; },
        onError: () => {},
      });

      for (const [labelTarget, outText] of [['native', natOut], ['wasm-wasi', wasiOut], ['wasm-js', jsOut]] as const) {
        for (const sub of rtExpected) {
          if (!outText.includes(sub)) {
            failures.push(`[runtime_parity:${labelTarget}] missing ${JSON.stringify(sub)} in ${JSON.stringify(outText)}`);
          }
        }
      }
      console.log('PASS runtime_parity (real binaries: IEEE-754 to_string + Math + parse_float + dynamic indexing/+)');
    }
  } finally {
    fs.rmSync(buildTmp, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const failures: string[] = [];
  const vm = new LLVMInterpreter();
  const clangPath = detectClang();

  console.log('=== Staged Self-Hosting Compiler Pass Verification ===\n');
  console.log(`Toolchain probe: clang = ${clangPath ?? 'NOT INSTALLED (using opaque-ptr validator + LLVMInterpreter VM)'}\n`);

  for (const pass of PASSES) {
    const label = path.basename(pass.file);
    try {
      const code = fs.readFileSync(pass.file, 'utf8');
      const tokens = new Lexer(code).tokenize();
      const ast = new Parser(tokens).parseProgram();

      // 1. Type check
      const checker = new TypeChecker();
      checker.checkProgram(ast);
      const checkErrors = checker.diagnostics.filter(d => d.severity === 'error');
      if (checkErrors.length > 0) {
        failures.push(`[${label}:check] ${checkErrors.map(e => `L${e.line ?? '?'}: ${e.message}`).join('; ')}`);
        console.log(`FAIL ${label} (typecheck)`);
        continue;
      }

      // 2. Host Evaluator (set up virtual files & argv for pass0/pass5 if needed)
      const evalTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-eval-'));
      const origCwd = process.cwd();
      let evalStdout = '';
      try {
        if (pass.files) {
          for (const [k, v] of Object.entries(pass.files)) {
            fs.writeFileSync(path.join(evalTmp, k), v, 'utf8');
          }
        }
        process.chdir(evalTmp);
        const origArgv = process.argv.slice();
        process.argv = ['node', pass.file, ...(pass.args ?? [])];
        try {
          const ev = new Evaluator();
          const evRes = ev.evalProgram(ast);
          evalStdout = evRes.stdout.join('\n');
        } finally {
          process.argv = origArgv;
        }
      } finally {
        process.chdir(origCwd);
        fs.rmSync(evalTmp, { recursive: true, force: true });
      }
      for (const expected of pass.expectedSubstrings) {
        if (!evalStdout.includes(expected)) {
          failures.push(`[${label}:eval] missing ${JSON.stringify(expected)} in ${JSON.stringify(evalStdout)}`);
        }
      }

      // 3. JS Codegen + sandbox execution (skip host FS/argv assertions for pass0/pass5 if sandbox mocks fs)
      const jsCode = new JSCodeGenerator().generate(ast);
      if (!pass.files && !pass.args) {
        const jsOut = JSSandbox.execute(jsCode);
        if (jsOut.error) {
          failures.push(`[${label}:js] runtime error: ${jsOut.error}`);
        }
        const jsStdout = jsOut.stdout.join('\n');
        for (const expected of pass.expectedSubstrings) {
          if (!jsStdout.includes(expected)) {
            failures.push(`[${label}:js] missing ${JSON.stringify(expected)} in ${JSON.stringify(jsStdout)}`);
          }
        }
      } else {
        if (!jsCode || jsCode.length === 0) {
          failures.push(`[${label}:js] empty JS output`);
        }
      }

      // 4. Core IR -> opaque-ptr LLVM IR for all 3 targets + structural validation
      const core = new CoreLowerer().lower(ast);
      const irByTarget: Partial<Record<LLVMTargetProfile, string>> = {};
      for (const target of TARGETS) {
        const ir = new CoreLLVMCodeGen().generate(core, { target });
        irByTarget[target] = ir;
        const val = validateOpaqueLLVMIR(ir, { target });
        if (!val.valid) {
          failures.push(`[${label}:ir:${target}] ${val.errors.map(e => `L${e.line}: ${e.message}`).join('; ')}`);
        }
      }

      // 5. Execute native and wasm-js IR in LLVMInterpreter VM with virtual args/files
      for (const vmTarget of ['native', 'wasm-js'] as LLVMTargetProfile[]) {
        const ir = irByTarget[vmTarget]!;
        const vmRes = vm.execute(ir, {
          args: pass.args ?? [],
          files: pass.files ? { ...pass.files } : {},
        });
        const vmStdout = vmRes.stdout.join('\n');
        if (vmRes.exitCode !== 0) {
          failures.push(`[${label}:vm:${vmTarget}] non-zero exitCode=${vmRes.exitCode} stderr=${(vmRes.stderr ?? []).join('\n')}`);
        }
        for (const expected of pass.expectedSubstrings) {
          if (!vmStdout.includes(expected)) {
            failures.push(`[${label}:vm:${vmTarget}] missing ${JSON.stringify(expected)} in ${JSON.stringify(vmStdout)}`);
          }
        }
      }

      console.log(`PASS ${label} (check + eval + js + ir[3] + vm[native,wasm-js])`);
    } catch (err: any) {
      failures.push(`[${label}:exception] ${err?.stack || err?.message || String(err)}`);
      console.log(`FAIL ${label} (exception: ${err?.message})`);
    }
  }

  console.log('');
  try {
    testCliWasmEmit();
  } catch (err: any) {
    failures.push(`[cli:wasm] ${err?.message || String(err)}`);
  }

  if (clangPath) {
    await verifyRealToolchains(clangPath, failures);
  } else {
    console.log('\nNote: native/wasm32 binary linking via clang was skipped because clang is not installed in this container.');
  }

  try {
    testPass6EndToEnd();
  } catch (err: any) {
    failures.push(`[pass6:e2e] ${err?.stack || err?.message || String(err)}`);
  }

  try {
    testPass7Bootstrap(clangPath);
  } catch (err: any) {
    failures.push(`[pass7:bootstrap] ${err?.stack || err?.message || String(err)}`);
  }

  try {
    testPass8Bootstrap(clangPath);
  } catch (err: any) {
    failures.push(`[pass8:bootstrap] ${err?.stack || err?.message || String(err)}`);
  }

  if (failures.length > 0) {
    console.error(`\nFailures (${failures.length}):`);
    for (const f of failures) {
      console.error(`  - ${f}`);
    }
    process.exit(1);
  }
  console.log(`\nPASS: All ${PASSES.length} self-hosting passes, Pass 6/Pass 7/Pass 8 diagnostics/IR checks, Pass 7/Pass 8 self-bootstrap checks, and CLI WASM checks succeeded!`);
}

function testPass6EndToEnd(): void {
  const code = fs.readFileSync('selfhost/pass6_compiler.tl', 'utf8');
  const ast = new Parser(new Lexer(code).tokenize()).parseProgram();
  const vm = new LLVMInterpreter();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-pass6-e2e-'));

  const runPass6 = (args: string[]): string => {
    const orig = process.argv.slice();
    process.argv = ['node', 'selfhost/pass6_compiler.tl', ...args];
    try {
      return new Evaluator().evalProgram(ast).stdout.join('\n');
    } finally {
      process.argv = orig;
    }
  };

  try {
    // 1. Clean program -> valid JSON diagnostics + valid runnable LLVM IR
    const okFile = path.join(tmp, 'ok.tl');
    const okSrc = [
      'function add(a: number, b: number): number {',
      '  return a + b;',
      '}',
      'let mut total: number = add(19, 23);',
      'let mut i: number = 0;',
      'while (i < 3) {',
      '  total = total + i;',
      '  i = i + 1;',
      '}',
      'println(total);',
      'println("ok");',
    ].join('\n');
    fs.writeFileSync(okFile, okSrc, 'utf8');

    const okJson = parseNativeDiagnosticsOutput(runPass6(['--check', '--json', okFile]), '', 0);
    if (!okJson.structured || !okJson.ok || okJson.diagnostics.length !== 0) {
      throw new Error(`Expected clean Pass 6 JSON diagnostics, got: ${JSON.stringify(okJson)}`);
    }

    const emittedIR = runPass6(['--target', 'native', '--emit-ir', okFile]);
    const irVal = validateOpaqueLLVMIR(emittedIR, { target: 'native' });
    if (!irVal.valid) {
      throw new Error(`Pass 6 emitted invalid opaque-ptr IR: ${irVal.errors.map(e => `L${e.line}: ${e.message}`).join('; ')}`);
    }
    const vmRes = vm.execute(emittedIR);
    if (vmRes.exitCode !== 0 || vmRes.stdout.join('\n').trim() !== '45\nok') {
      throw new Error(`Pass 6 emitted IR produced wrong stdout: exit=${vmRes.exitCode} stdout=${JSON.stringify(vmRes.stdout)}`);
    }

    // 2. Semantic + immutable errors -> LSP parser + Quick Fix helper compatibility
    const errFile = path.join(tmp, 'err.tl');
    const errSrc = [
      'let count: number = 1;',
      'count = 2;',
      'let bad: number = "oops";',
      'function f(a: number): number { return "wrong"; }',
      'f(1, 2);',
      'println(missingSym);',
    ].join('\n');
    fs.writeFileSync(errFile, errSrc, 'utf8');

    const errParsed = parseNativeDiagnosticsOutput(runPass6(['--check', '--json', errFile]), '', 0);
    if (!errParsed.structured || errParsed.ok) {
      throw new Error(`Expected failing Pass 6 JSON diagnostics, got: ${JSON.stringify(errParsed)}`);
    }
    const msgs = errParsed.diagnostics.map(d => d.message).join(' | ');
    for (const expected of [
      "Cannot reassign immutable binding 'count'",
      "Cannot assign string to 'bad' of type number",
      'Return type mismatch: expected number, got string',
      "Function 'f' expects 1 argument(s), got 2",
      "Undefined variable 'missingSym'",
    ]) {
      if (!msgs.includes(expected)) {
        throw new Error(`Pass 6 missing diagnostic ${JSON.stringify(expected)} in ${JSON.stringify(msgs)}`);
      }
    }
    const immutDiag = errParsed.diagnostics.find(d => d.category === 'immutable');
    const fix = immutDiag ? computeImmutableToMutFix(errSrc, immutDiag.message, immutDiag.line) : null;
    if (!fix || fix.replacementText !== 'let mut count: number = 1;') {
      throw new Error(`Expected immutable->mut quick fix, got: ${JSON.stringify(fix)}`);
    }

    // 3. Lex error (unterminated string + unexpected char)
    const lexFile = path.join(tmp, 'lex.tl');
    fs.writeFileSync(lexFile, 'let s = "unterminated\nlet @ = 1;\n', 'utf8');
    const lexParsed = parseNativeDiagnosticsOutput(runPass6(['--check', '--json', lexFile]), '', 0);
    const lexCats = lexParsed.diagnostics.filter(d => d.category === 'lex');
    if (lexCats.length < 2) {
      throw new Error(`Expected at least 2 lex diagnostics, got: ${JSON.stringify(lexParsed.diagnostics)}`);
    }

    console.log('PASS pass6_compiler.tl (end-to-end JSON diagnostics, quick-fix contract, lex/parse/type errors, and emitted LLVM IR VM execution)');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function testPass7Bootstrap(clangPath: string | null): void {
  const code = fs.readFileSync('selfhost/pass7_bootstrap.tl', 'utf8');
  const ast = new Parser(new Lexer(code).tokenize()).parseProgram();
  const vm = new LLVMInterpreter();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-pass7-boot-'));

  const runPass7Eval = (args: string[]): string => {
    const orig = process.argv.slice();
    process.argv = ['node', 'selfhost/pass7_bootstrap.tl', ...args];
    try {
      return new Evaluator().evalProgram(ast).stdout.join('\n');
    } finally {
      process.argv = orig;
    }
  };

  try {
    const verOut = runPass7Eval(['--version']).trim();
    if (!verOut.includes('typelang-bootstrap')) {
      throw new Error(`Unexpected Pass 7 --version output: ${JSON.stringify(verOut)}`);
    }

    // 1. Sample program with unboxed number[], flat records, and recursion
    const sampleFile = path.join(tmp, 'sample.tl');
    const sampleSrc = [
      'type Vec2 = { mut x: number, mut y: number };',
      'function fib(n: number): number {',
      '  if (n <= 1) { return n; }',
      '  return fib(n - 1) + fib(n - 2);',
      '}',
      'let mut nums: number[] = [];',
      'nums.push(10);',
      'nums.push(20);',
      'nums.push(12);',
      'nums[1] += 5;',
      'let mut v: Vec2 = { x: 3, y: 4 };',
      'v.x += 2;',
      'println(nums[0] + nums[1] + nums[2]);',
      'println(v.x * v.y);',
      'println(fib(7));',
    ].join('\n');
    fs.writeFileSync(sampleFile, sampleSrc, 'utf8');

    const okJson = parseNativeDiagnosticsOutput(runPass7Eval(['--check', '--json', sampleFile]), '', 0);
    if (!okJson.structured || !okJson.ok || okJson.diagnostics.length !== 0) {
      throw new Error(`Expected clean Pass 7 JSON diagnostics, got: ${JSON.stringify(okJson)}`);
    }

    for (const target of TARGETS) {
      const ir = runPass7Eval(['--target', target, '--emit-ir', sampleFile]);
      const v = validateOpaqueLLVMIR(ir, { target });
      if (!v.valid) {
        throw new Error(`Pass 7 emitted invalid ${target} IR: ${v.errors.map(e => `L${e.line}: ${e.message}`).join('; ')}`);
      }
      if (target === 'native') {
        const vmRes = vm.execute(ir);
        if (vmRes.exitCode !== 0 || vmRes.stdout.join('\n').trim() !== '47\n20\n13') {
          throw new Error(`Pass 7 native IR VM output mismatch: exit=${vmRes.exitCode} stdout=${JSON.stringify(vmRes.stdout)}`);
        }
      }
    }

    // 2. Semantic + immutable diagnostics contract
    const errFile = path.join(tmp, 'err.tl');
    const errSrc = [
      'let count: number = 1;',
      'count = 2;',
      'let bad: number = "oops";',
      'function f(a: number): number { return "wrong"; }',
      'f(1, 2);',
      'println(missingSym);',
    ].join('\n');
    fs.writeFileSync(errFile, errSrc, 'utf8');

    const errParsed = parseNativeDiagnosticsOutput(runPass7Eval(['--check', '--json', errFile]), '', 0);
    if (!errParsed.structured || errParsed.ok) {
      throw new Error(`Expected failing Pass 7 JSON diagnostics, got: ${JSON.stringify(errParsed)}`);
    }
    const msgs = errParsed.diagnostics.map(d => d.message).join(' | ');
    for (const expected of [
      "Cannot reassign immutable binding 'count'",
      "Cannot assign string to 'bad' of type number",
      'Return type mismatch: expected number, got string',
      "Function 'f' expects 1 argument(s), got 2",
      "Undefined variable 'missingSym'",
    ]) {
      if (!msgs.includes(expected)) {
        throw new Error(`Pass 7 missing diagnostic ${JSON.stringify(expected)} in ${JSON.stringify(msgs)}`);
      }
    }

    // 3. True native self-bootstrap fixed-point check: Stage1 -> Stage2 IR -> Stage2 ELF -> Stage3 IR
    if (clangPath) {
      const cliEntry = path.resolve('src/cli/index.ts');
      const stage1Bin = path.join(tmp, 'pass7_stage1');
      const stage2LL = path.join(tmp, 'stage2.ll');
      const stage2Bin = path.join(tmp, 'pass7_stage2');
      const stage3LL = path.join(tmp, 'stage3.ll');
      const rtC = path.resolve('runtime/tl_llvm_runtime.c');
      const envWithClang = {
        ...process.env,
        PATH: `${path.dirname(clangPath)}${path.delimiter}${process.env.PATH || ''}`,
      };

      execFileSync(
        'npx',
        ['tsx', cliEntry, 'build', path.resolve('selfhost/pass7_bootstrap.tl'), '--target', 'native', '--cc', clangPath, '--no-cache', '-o', stage1Bin],
        { env: envWithClang, stdio: 'pipe' }
      );
      const boot1 = execFileSync(stage1Bin, ['--bootstrap', path.resolve('selfhost/pass7_bootstrap.tl'), '-o', stage2LL], {
        encoding: 'utf8',
      });
      if (!boot1.includes('pass7:bootstrap=true')) {
        throw new Error(`Stage 1 bootstrap failed: ${boot1}`);
      }
      const ir2 = fs.readFileSync(stage2LL, 'utf8');
      const val2 = validateOpaqueLLVMIR(ir2, { target: 'native' });
      if (!val2.valid) {
        throw new Error(`Stage 2 IR invalid: ${val2.errors.map(e => `L${e.line}: ${e.message}`).join('; ')}`);
      }

      execFileSync(clangPath, ['-O1', '-x', 'ir', stage2LL, '-x', 'c', rtC, '-lm', '-o', stage2Bin], {
        env: envWithClang,
        stdio: 'pipe',
      });
      const boot2 = execFileSync(stage2Bin, ['--bootstrap', path.resolve('selfhost/pass7_bootstrap.tl'), '-o', stage3LL], {
        encoding: 'utf8',
      });
      if (!boot2.includes('pass7:bootstrap=true')) {
        throw new Error(`Stage 2 bootstrap failed: ${boot2}`);
      }
      const ir3 = fs.readFileSync(stage3LL, 'utf8');
      if (ir2 !== ir3) {
        throw new Error(`Pass 7 fixed-point mismatch: stage2=${ir2.length} bytes vs stage3=${ir3.length} bytes`);
      }

      // Execute Stage 2 compiler on sample.tl -> Clang native binary
      const sampleLL = path.join(tmp, 'sample.ll');
      const sampleBin = path.join(tmp, 'sample_bin');
      execFileSync(stage2Bin, ['--target', 'native', '--emit-ir', sampleFile, '-o', sampleLL], { stdio: 'pipe' });
      execFileSync(clangPath, ['-O2', '-x', 'ir', sampleLL, '-x', 'c', rtC, '-lm', '-o', sampleBin], {
        env: envWithClang,
        stdio: 'pipe',
      });
      const sampleOut = execFileSync(sampleBin, [], { encoding: 'utf8' }).trim();
      if (sampleOut !== '47\n20\n13') {
        throw new Error(`Stage 2 compiled sample produced wrong output: ${JSON.stringify(sampleOut)}`);
      }

      console.log(`PASS pass7_bootstrap.tl (self-hosted fixed point stage2 === stage3, ${ir2.length} bytes, native sample exec OK)`);
    } else {
      console.log('PASS pass7_bootstrap.tl (eval + JSON diagnostics + 3-target IR validation; native fixed-point skipped without clang)');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function testPass8Bootstrap(clangPath: string | null): void {
  const code = fs.readFileSync('selfhost/pass8_bootstrap.tl', 'utf8');
  const ast = new Parser(new Lexer(code).tokenize()).parseProgram();
  const vm = new LLVMInterpreter();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-pass8-boot-'));

  const runPass8Eval = (args: string[]): string => {
    const orig = process.argv.slice();
    process.argv = ['node', 'selfhost/pass8_bootstrap.tl', ...args];
    try {
      return new Evaluator().evalProgram(ast).stdout.join('\n');
    } finally {
      process.argv = orig;
    }
  };

  try {
    const verOut = runPass8Eval(['--version']).trim();
    if (!verOut.includes('typelang-bootstrap') || !verOut.includes('pass8')) {
      throw new Error(`Unexpected Pass 8 --version output: ${JSON.stringify(verOut)}`);
    }

    // 1. Imports, unannotated return inference, String/Array/Math/Option/Result builtins, number[] & flat records
    const sampleFile = path.join(tmp, 'sample8.tl');
    const sampleSrc = [
      'import IO;',
      'import Option;',
      'import Result;',
      'import String;',
      'import Array;',
      'import Math;',
      'type Vec2 = { mut x: number, mut y: number };',
      'function add(a: number, b: number) {',
      '  return a + b;',
      '}',
      'function greet(name: string) {',
      '  return "hi:" + String.toUpperCase(String.trim(name));',
      '}',
      'function noop() {',
      '  let _z = 1;',
      '}',
      'let mut nums: number[] = [];',
      'nums.push(10);',
      'nums.push(20);',
      'nums.push(12);',
      'nums[1] += 5;',
      'let mut v: Vec2 = { x: 3, y: 4 };',
      'v.x += 2;',
      'let mut words: string[] = [];',
      'words.push("a");',
      'words.push("b");',
      'words.push("c");',
      'let opt = Option.Some(9);',
      'let res = Result.Ok("ok");',
      'let _n = Option.None();',
      'noop();',
      'println(nums[0] + nums[1] + nums[2]);',
      'println(v.x * v.y);',
      'println(add(6, 7));',
      'println(greet("  tl  "));',
      'println(Array.join(words, "-"));',
      'println(String.replaceAll("a.b.c", ".", "-"));',
      'println(Math.max(3, 8));',
      'println(Option.isSome(opt));',
      'println(Result.isOk(res));',
    ].join('\n');
    fs.writeFileSync(sampleFile, sampleSrc, 'utf8');

    const okJson = parseNativeDiagnosticsOutput(runPass8Eval(['--check', '--json', sampleFile]), '', 0);
    if (!okJson.structured || !okJson.ok || okJson.diagnostics.length !== 0) {
      throw new Error(`Expected clean Pass 8 JSON diagnostics, got: ${JSON.stringify(okJson)}`);
    }

    for (const target of TARGETS) {
      const ir = runPass8Eval(['--target', target, '--emit-ir', sampleFile]);
      const v = validateOpaqueLLVMIR(ir, { target });
      if (!v.valid) {
        throw new Error(`Pass 8 emitted invalid ${target} IR: ${v.errors.map(e => `L${e.line}: ${e.message}`).join('; ')}`);
      }
      if (target === 'native') {
        const vmRes = vm.execute(ir);
        const expected = ['47', '20', '13', 'hi:TL', 'a-b-c', 'a-b-c', '8', 'true', 'true'].join('\n');
        if (vmRes.exitCode !== 0 || vmRes.stdout.join('\n').trim() !== expected) {
          throw new Error(`Pass 8 native IR VM output mismatch: exit=${vmRes.exitCode} stdout=${JSON.stringify(vmRes.stdout)} expected=${JSON.stringify(expected)}`);
        }
      }
    }

    // 2. extern module & extern function declarations + IR emit
    const extFile = path.join(tmp, 'ext.tl');
    const extSrc = [
      'extern module NativeLib {',
      '  function nl_add(a: number, b: number): number;',
      '}',
      'extern function ext_log(msg: string): void;',
      'let sum = NativeLib.nl_add(19, 23);',
      'ext_log("done");',
      'println(sum);',
    ].join('\n');
    fs.writeFileSync(extFile, extSrc, 'utf8');
    const extJson = parseNativeDiagnosticsOutput(runPass8Eval(['--check', '--json', extFile]), '', 0);
    if (!extJson.structured || !extJson.ok || extJson.diagnostics.length !== 0) {
      throw new Error(`Expected clean Pass 8 extern diagnostics, got: ${JSON.stringify(extJson)}`);
    }
    const extIR = runPass8Eval(['--target', 'native', '--emit-ir', extFile]);
    const extVal = validateOpaqueLLVMIR(extIR, { target: 'native' });
    if (!extVal.valid) {
      throw new Error(`Pass 8 extern IR invalid: ${extVal.errors.map(e => `L${e.line}: ${e.message}`).join('; ')}`);
    }
    if (!extIR.includes('declare double @nl_add(double, double)') || !extIR.includes('declare void @ext_log(ptr)')) {
      throw new Error(`Pass 8 extern IR missing expected declarations:\n${extIR.slice(0, 4000)}`);
    }

    // 3. Semantic + immutable + explicit void diagnostics contract
    const errFile = path.join(tmp, 'err8.tl');
    const errSrc = [
      'let count: number = 1;',
      'count = 2;',
      'let bad: number = "oops";',
      'function f(a: number): number { return "wrong"; }',
      'function g(): void { return 1; }',
      'f(1, 2);',
      'println(missingSym);',
    ].join('\n');
    fs.writeFileSync(errFile, errSrc, 'utf8');

    const errParsed = parseNativeDiagnosticsOutput(runPass8Eval(['--check', '--json', errFile]), '', 0);
    if (!errParsed.structured || errParsed.ok) {
      throw new Error(`Expected failing Pass 8 JSON diagnostics, got: ${JSON.stringify(errParsed)}`);
    }
    const msgs = errParsed.diagnostics.map(d => d.message).join(' | ');
    for (const expected of [
      "Cannot reassign immutable binding 'count'",
      "Cannot assign string to 'bad' of type number",
      'Return type mismatch: expected number, got string',
      'Void function should not return a value',
      "Function 'f' expects 1 argument(s), got 2",
      "Undefined variable 'missingSym'",
    ]) {
      if (!msgs.includes(expected)) {
        throw new Error(`Pass 8 missing diagnostic ${JSON.stringify(expected)} in ${JSON.stringify(msgs)}`);
      }
    }

    // 4. Compile Pass 7 with Pass 8 -> 0 diagnostics & valid IR
    const p7Json = parseNativeDiagnosticsOutput(
      runPass8Eval(['--check', '--json', path.resolve('selfhost/pass7_bootstrap.tl')]),
      '',
      0
    );
    if (!p7Json.structured || !p7Json.ok || p7Json.diagnostics.length !== 0) {
      throw new Error(`Expected Pass 8 to check pass7_bootstrap.tl with 0 diagnostics, got: ${JSON.stringify(p7Json)}`);
    }

    // 5. Self-compile Pass 8 -> 0 diagnostics & valid opaque-ptr IR across all 3 targets
    const selfLL = path.join(tmp, 'pass8_self.ll');
    const selfBootOut = runPass8Eval(['--bootstrap', path.resolve('selfhost/pass8_bootstrap.tl'), '-o', selfLL]);
    if (!selfBootOut.includes('pass8:bootstrap=true')) {
      throw new Error(`Pass 8 eval self-bootstrap failed: ${selfBootOut}`);
    }
    const selfIR = fs.readFileSync(selfLL, 'utf8');
    const selfVal = validateOpaqueLLVMIR(selfIR, { target: 'native' });
    if (!selfVal.valid) {
      throw new Error(`Pass 8 self-compiled IR invalid: ${selfVal.errors.map(e => `L${e.line}: ${e.message}`).join('; ')}`);
    }
    if (!selfIR.includes('declare ptr @Array_join(ptr, ptr)') || !selfIR.includes('declare ptr @IO_readLine()') || !selfIR.includes('declare ptr @Option_Some(ptr)')) {
      throw new Error('Pass 8 self-compiled IR is missing new runtime declarations');
    }

    // 6. True native self-bootstrap fixed-point check when clang is installed
    if (clangPath) {
      const cliEntry = path.resolve('src/cli/index.ts');
      const stage1Bin = path.join(tmp, 'pass8_stage1');
      const stage2LL = path.join(tmp, 'stage2.ll');
      const stage2Bin = path.join(tmp, 'pass8_stage2');
      const stage3LL = path.join(tmp, 'stage3.ll');
      const rtC = path.resolve('runtime/tl_llvm_runtime.c');
      const envWithClang = {
        ...process.env,
        PATH: `${path.dirname(clangPath)}${path.delimiter}${process.env.PATH || ''}`,
      };

      execFileSync(
        'npx',
        ['tsx', cliEntry, 'build', path.resolve('selfhost/pass8_bootstrap.tl'), '--target', 'native', '--cc', clangPath, '--no-cache', '-o', stage1Bin],
        { env: envWithClang, stdio: 'pipe' }
      );
      const boot1 = execFileSync(stage1Bin, ['--bootstrap', path.resolve('selfhost/pass8_bootstrap.tl'), '-o', stage2LL], {
        encoding: 'utf8',
      });
      if (!boot1.includes('pass8:bootstrap=true')) {
        throw new Error(`Pass 8 Stage 1 bootstrap failed: ${boot1}`);
      }
      const ir2 = fs.readFileSync(stage2LL, 'utf8');
      const val2 = validateOpaqueLLVMIR(ir2, { target: 'native' });
      if (!val2.valid) {
        throw new Error(`Pass 8 Stage 2 IR invalid: ${val2.errors.map(e => `L${e.line}: ${e.message}`).join('; ')}`);
      }

      execFileSync(clangPath, ['-O1', '-x', 'ir', stage2LL, '-x', 'c', rtC, '-lm', '-o', stage2Bin], {
        env: envWithClang,
        stdio: 'pipe',
      });
      const boot2 = execFileSync(stage2Bin, ['--bootstrap', path.resolve('selfhost/pass8_bootstrap.tl'), '-o', stage3LL], {
        encoding: 'utf8',
      });
      if (!boot2.includes('pass8:bootstrap=true')) {
        throw new Error(`Pass 8 Stage 2 bootstrap failed: ${boot2}`);
      }
      const ir3 = fs.readFileSync(stage3LL, 'utf8');
      if (ir2 !== ir3) {
        throw new Error(`Pass 8 fixed-point mismatch: stage2=${ir2.length} bytes vs stage3=${ir3.length} bytes`);
      }

      console.log(`PASS pass8_bootstrap.tl (self-hosted fixed point stage2 === stage3, ${ir2.length} bytes)`);
    } else {
      console.log(`PASS pass8_bootstrap.tl (eval + imports/extern/inference/stdlib + JSON diagnostics + 3-target IR + pass7/self bootstrap ${selfIR.length} bytes; native clang fixed-point skipped without clang)`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main();
