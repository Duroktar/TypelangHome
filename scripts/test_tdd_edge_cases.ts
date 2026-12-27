/**
 * TDD Edge-Case & Cross-Backend Parity Suite
 * Verifies subtle compiler/runtime edge cases across:
 *   1. Host Evaluator
 *   2. JS Codegen (sandbox)
 *   3. Core IR -> Opaque-ptr LLVM IR validator + LLVMInterpreter VM
 *   4. Real Clang binaries: native ELF, wasm32-wasip1 (node:wasi), wasm32-unknown-unknown (companion .mjs loader)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { WASI } from 'node:wasi';
import { Lexer } from '../src/lang/lexer';
import { Parser } from '../src/lang/parser';
import { TypeChecker } from '../src/lang/checker';
import { Evaluator } from '../src/lang/evaluator';
import { JSCodeGenerator } from '../src/lang/codegen_js';
import { JSSandbox } from '../src/lang/js_runtime';
import { CoreLowerer } from '../src/lang/core_lower';
import { CoreLLVMCodeGen, type LLVMTargetProfile } from '../src/lang/core_codegen_llvm';
import { LLVMInterpreter } from '../src/lang/llvm_interpreter';
import { validateOpaqueLLVMIR } from '../src/lang/llvm_validator';

interface EdgeCase {
  name: string;
  code: string;
  expectedLines: string[];
  /** Optional alternate expected lines for JS/Eval when JS spec differs from C99/LLVM (e.g. Math.round ties). */
  expectedLinesEvalJS?: string[];
  skipEvaluator?: boolean;
  skipJS?: boolean;
  skipVM?: boolean;
  skipRealBinaries?: boolean;
}

const CASES: EdgeCase[] = [
  {
    name: 'short_circuit_logic',
    code: `
      let mut hits = 0;
      function bump(): boolean {
        hits = hits + 1;
        return true;
      }
      let a = false && bump();
      let b = true || bump();
      let c = true && bump();
      let d = false || bump();
      let arr = [10, 20];
      let i = 5;
      let oob = i < Array.len(arr) && arr[i] == 10;
      let denom = 0;
      let safeDiv = denom != 0 && (10 / denom) > 2;
      let shortOr = denom == 0 || (10 / denom) > 2;
      println("sc:" + to_string(a) + ":" + to_string(b) + ":" + to_string(c) + ":" + to_string(d) + ":" + to_string(hits) + ":" + to_string(oob) + ":" + to_string(safeDiv) + ":" + to_string(shortOr));
    `,
    expectedLines: ['sc:false:true:true:true:2:false:false:true'],
  },
  {
    name: 'high_arity_closures_and_fnrefs',
    code: `
      function sum7(a: number, b: number, c: number, d: number, e: number, f: number, g: number): number {
        return a + b + c + d + e + f + g;
      }
      function sum8(a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number): number {
        return a + b + c + d + e + f + g + h;
      }
      function call7(f: (number, number, number, number, number, number, number) => number): number {
        return f(1, 2, 3, 4, 5, 6, 7);
      }
      function call8(f: (number, number, number, number, number, number, number, number) => number): number {
        return f(1, 2, 3, 4, 5, 6, 7, 8);
      }
      let base = 100;
      let clos5 = (a: number, b: number, c: number, d: number, e: number) => base + a + b + c + d + e;
      let clos7 = (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => base + a + b + c + d + e + f + g;
      let r5 = clos5(1, 2, 3, 4, 5);
      let r7 = clos7(1, 2, 3, 4, 5, 6, 7);
      let f7 = call7(sum7);
      let f8 = call8(sum8);
      println("arity:" + to_string(r5) + ":" + to_string(r7) + ":" + to_string(f7) + ":" + to_string(f8));
    `,
    expectedLines: ['arity:115:128:28:36'],
  },
  {
    name: 'compound_assign_strings_and_dynamic',
    code: `
      let rec = { mut name: "Type", mut count: 10, mut label: "v" };
      rec.name += "Lang";
      rec.count += 5;
      rec.label += "2";
      let words = ["hello", "world"];
      words[0] += "!";
      let nums = [1, 4];
      nums[0] += 9;
      nums[1] -= 1;
      nums[1] *= 3;
      println("cmp:" + rec.name + ":" + to_string(rec.count) + ":" + rec.label + ":" + words[0] + ":" + to_string(nums[0]) + ":" + to_string(nums[1]));
    `,
    expectedLines: ['cmp:TypeLang:15:v2:hello!:10:9'],
  },
  {
    name: 'nested_frames_and_wasm_heap_growth',
    code: `
      tl_frame_begin();
      let outerArr = [1, 2, 3];
      tl_frame_begin();
      let mut i = 0;
      let mut tmpSum = 0;
      while (i < 600) {
        let box = [i, i + 1, i + 2];
        tmpSum = tmpSum + box[0];
        i = i + 1;
      }
      tl_frame_end();
      let mut j = 0;
      let mut persist = [0, 0];
      while (j < 2600) {
        persist = [j, j + 1];
        j = j + 1;
      }
      let checkOuter = outerArr[0] + outerArr[1] + outerArr[2];
      let checkLast = persist[0] + persist[1];
      let outLine = "heap:" + to_string(tmpSum) + ":" + to_string(checkOuter) + ":" + to_string(checkLast);
      println(outLine);
      tl_frame_end();
    `,
    expectedLines: ['heap:179700:6:5199'],
    skipEvaluator: true,
    skipJS: true,
    skipVM: true,
  },
  {
    name: 'match_float_negative_guards_order',
    code: `
      type BoxOpt = BSome(val: number) | BNone;
      function matchFloat(x: number): string {
        return match (x) {
          1.5 => "one_half",
          1.9 => "one_nine",
          1 => "one",
          -1 => "neg_one",
          _ => "other"
        };
      }
      function matchBig(x: number): string {
        return match (x) {
          3000000000 => "three_b",
          4000000000 => "four_b",
          _ => "small"
        };
      }
      function matchGuardedNum(x: number, flag: boolean): string {
        return match (x) {
          1 if flag => "one_flagged",
          1 => "one_plain",
          _ => "other"
        };
      }
      function matchGuardedFallback(o: BoxOpt): string {
        return match (o) {
          BSome(n) if n > 10 => "big",
          other if false => "never",
          _ => "fallback"
        };
      }
      function matchWildFirst(x: number): string {
        return match (x) {
          _ => "wild",
          1 => "one"
        };
      }
      let mf = matchFloat(1.5) + "," + matchFloat(1.9) + "," + matchFloat(1) + "," + matchFloat(-1) + "," + matchFloat(1.2);
      let mb = matchBig(3000000000) + "," + matchBig(4000000000) + "," + matchBig(5);
      let mg = matchGuardedNum(1, true) + "," + matchGuardedNum(1, false) + "," + matchGuardedFallback(BSome(5)) + "," + matchGuardedFallback(BSome(20));
      let mw = matchWildFirst(1);
      println("m1:" + mf);
      println("m2:" + mb);
      println("m3:" + mg + ":" + mw);
    `,
    expectedLines: [
      'm1:one_half,one_nine,one,neg_one,other',
      'm2:three_b,four_b,small',
      'm3:one_flagged,one_plain,fallback,big:wild',
    ],
  },
  {
    name: 'switch_strings_floats_fallthrough',
    code: `
      function swStr(s: string): number {
        switch (s) {
          case "a", "b": { return 1; }
          case "c": { return 2; }
          default: { return 9; }
        }
      }
      function swNum(n: number): string {
        switch (n) {
          case 1.5: { return "half"; }
          case -1: { return "neg"; }
          case 2: {
            let mut acc = "two";
            continue;
          }
          case 3: { return "two_or_three"; }
          default: { return "def"; }
        }
      }
      println("sw:" + to_string(swStr("b")) + ":" + to_string(swStr("z")) + ":" + swNum(1.5) + ":" + swNum(-1) + ":" + swNum(2) + ":" + swNum(9));
    `,
    expectedLines: ['sw:1:9:half:neg:two_or_three:def'],
  },
  {
    name: 'stdlib_math_string_array_parity',
    code: `
      let m1 = -7 % 3;
      let m2 = 7.5 % 2;
      let negHalf = parse_float("-0.5");
      let posHalf = parse_float("0.5");
      let negOneHalf = parse_float("-1.5");
      let r1 = Math.round(negHalf);
      let r2 = Math.round(posHalf);
      let r3 = Math.round(negOneHalf);
      let f1 = Math.floor(-1.2);
      let c1 = Math.ceil(-1.2);
      let sq = Math.sqrt(9.0);
      let sl1 = "abcdef".slice(-3, -1);
      let sl2 = "abcdef".slice(2);
      let sp1 = "a,b,".split(",");
      let sp2 = "abc".split("");
      let rp1 = "banana".replace("a", "o");
      let ar = [10, 20, 30, 40].slice(-2);
      println("math:" + to_string(m1) + ":" + to_string(m2) + ":" + to_string(r1) + ":" + to_string(r2) + ":" + to_string(r3) + ":" + to_string(f1) + ":" + to_string(c1) + ":" + to_string(sq));
      println("str:" + sl1 + ":" + sl2 + ":" + to_string(Array.len(sp1)) + ":" + sp1[2] + ":" + to_string(Array.len(sp2)) + ":" + sp2[1] + ":" + rp1 + ":" + to_string(Array.len(ar)) + ":" + to_string(ar[0]));
    `,
    // C99 round() / LLVM @llvm.round.f64 ties away from zero (-0.5 -> -1, -1.5 -> -2).
    // JS/Eval Math.round() ties toward +Infinity (-0.5 -> 0, -1.5 -> -1).
    expectedLines: [
      'math:-1:1.5:-1:1:-2:-2:-1:3',
      'str:de:cdef:3::3:b:bonana:2:30',
    ],
    expectedLinesEvalJS: [
      'math:-1:1.5:0:1:-1:-2:-1:3',
      'str:de:cdef:3::3:b:bonana:2:30',
    ],
  },
  {
    name: 'closures_mutable_capture_and_recursion',
    code: `
      let mut total = 0;
      let addTo = (x: number) => {
        total = total + x;
        return total;
      };
      let a = addTo(5);
      let b = addTo(10);
      function fact(n: number): number {
        if (n <= 1) { return 1; }
        return n * fact(n - 1);
      }
      println("cl:" + to_string(a) + ":" + to_string(b) + ":" + to_string(total) + ":" + to_string(fact(5)));
    `,
    expectedLines: ['cl:5:15:15:120'],
  },
];

function findClang(): string | null {
  const candidates = [
    path.join(os.homedir(), '.local/bin/clang'),
    '/usr/bin/clang',
    'clang',
  ];
  for (const c of candidates) {
    const res = spawnSync(c, ['--version'], { encoding: 'utf8' });
    if (res.status === 0) return c;
  }
  return null;
}

async function main(): Promise<void> {
  const failures: string[] = [];
  const vm = new LLVMInterpreter();
  const clangPath = findClang();
  const cliEntry = path.resolve('src/cli/index.ts');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typelang-tdd-'));

  console.log('=== TypeLang TDD Edge-Case Suite ===\n');
  console.log(`clang: ${clangPath ?? 'NOT FOUND'}\n`);

  try {
    for (const tc of CASES) {
      let caseFailed = false;
      const fail = (stage: string, msg: string) => {
        caseFailed = true;
        failures.push(`[${tc.name}:${stage}] ${msg}`);
      };

      let ast;
      try {
        const tokens = new Lexer(tc.code).tokenize();
        ast = new Parser(tokens).parseProgram();
      } catch (e: any) {
        fail('parse', e?.message || String(e));
        console.log(`FAIL ${tc.name} (parse)`);
        continue;
      }

      const checker = new TypeChecker();
      checker.checkProgram(ast);
      const checkErrs = checker.diagnostics.filter(d => d.severity === 'error');
      if (checkErrs.length > 0) {
        fail('check', checkErrs.map(e => `L${e.line ?? '?'}: ${e.message}`).join('; '));
      }

      // 1. Evaluator
      if (!tc.skipEvaluator) {
        try {
          const ev = new Evaluator();
          const res = ev.evalProgram(ast);
          const out = res.stdout.join('\n');
          for (const exp of tc.expectedLinesEvalJS ?? tc.expectedLines) {
            if (!out.includes(exp)) fail('eval', `missing ${JSON.stringify(exp)} in ${JSON.stringify(out)}`);
          }
        } catch (e: any) {
          fail('eval', e?.message || String(e));
        }
      }

      // 2. JS Codegen
      if (!tc.skipJS) {
        try {
          const js = new JSCodeGenerator().generate(ast);
          const jsRes = JSSandbox.execute(js);
          if (jsRes.error) fail('js', jsRes.error);
          const out = jsRes.stdout.join('\n');
          for (const exp of tc.expectedLinesEvalJS ?? tc.expectedLines) {
            if (!out.includes(exp)) fail('js', `missing ${JSON.stringify(exp)} in ${JSON.stringify(out)}`);
          }
        } catch (e: any) {
          fail('js', e?.message || String(e));
        }
      }

      // 3. Core -> LLVM IR (all 3 targets) + validation + VM
      let core;
      try {
        core = new CoreLowerer().lower(ast);
      } catch (e: any) {
        fail('core', e?.message || String(e));
        console.log(`FAIL ${tc.name} (core)`);
        continue;
      }

      let nativeIR = '';
      for (const target of ['native', 'wasm-wasi', 'wasm-js'] as LLVMTargetProfile[]) {
        try {
          const ir = new CoreLLVMCodeGen().generate(core, { target });
          if (target === 'native') nativeIR = ir;
          const v = validateOpaqueLLVMIR(ir, { target });
          if (!v.valid) {
            fail(`ir:${target}`, v.errors.map(er => `L${er.line}: ${er.message}`).join('; '));
          }
        } catch (e: any) {
          fail(`ir:${target}`, e?.message || String(e));
        }
      }

      if (!tc.skipVM && nativeIR) {
        try {
          const vmRes = vm.execute(nativeIR);
          if (vmRes.error || vmRes.exitCode !== 0) {
            fail('vm', vmRes.error || `VM exitCode=${vmRes.exitCode}`);
          } else {
            const out = vmRes.stdout.join('\n');
            for (const exp of tc.expectedLines) {
              if (!out.includes(exp)) fail('vm', `missing ${JSON.stringify(exp)} in ${JSON.stringify(out)}`);
            }
          }
        } catch (e: any) {
          fail('vm', e?.message || String(e));
        }
      }

      // 4. Real clang binaries (native ELF, wasm-wasi, wasm-js)
      if (!tc.skipRealBinaries && clangPath) {
        const srcPath = path.join(tmpDir, `${tc.name}.tl`);
        fs.writeFileSync(srcPath, tc.code, 'utf8');

        const natOutPath = path.join(tmpDir, `${tc.name}_native`);
        const wasiOutPath = path.join(tmpDir, `${tc.name}_wasi.wasm`);
        const jsWasmPath = path.join(tmpDir, `${tc.name}_js.wasm`);
        const jsLoaderPath = path.join(tmpDir, `${tc.name}_js.mjs`);

        const bNat = spawnSync('npx', ['tsx', cliEntry, 'build', srcPath, '--target', 'native', '--no-cache', '-o', natOutPath], { encoding: 'utf8' });
        if (bNat.status !== 0) {
          fail('native:build', (bNat.stderr || bNat.stdout).trim());
        } else {
          const rNat = spawnSync(natOutPath, [], { encoding: 'utf8', timeout: 5000 });
          if (rNat.status !== 0) {
            fail('native:run', `exit=${rNat.status} signal=${rNat.signal} stderr=${rNat.stderr}`);
          } else {
            const out = rNat.stdout || '';
            for (const exp of tc.expectedLines) {
              if (!out.includes(exp)) fail('native:run', `missing ${JSON.stringify(exp)} in ${JSON.stringify(out)}`);
            }
          }
        }

        const bWasi = spawnSync('npx', ['tsx', cliEntry, 'build', srcPath, '--target', 'wasm-wasi', '--no-cache', '-o', wasiOutPath], { encoding: 'utf8' });
        if (bWasi.status !== 0) {
          fail('wasi:build', (bWasi.stderr || bWasi.stdout).trim());
        } else {
          const outLog = path.join(tmpDir, `${tc.name}_wasi.out`);
          const errLog = path.join(tmpDir, `${tc.name}_wasi.err`);
          const outFd = fs.openSync(outLog, 'w');
          const errFd = fs.openSync(errLog, 'w');
          try {
            const wasi = new WASI({ version: 'preview1', args: [wasiOutPath], stdout: outFd, stderr: errFd });
            const wasiMod = await WebAssembly.compile(fs.readFileSync(wasiOutPath));
            const wasiInst = await WebAssembly.instantiate(wasiMod, wasi.getImportObject() as any);
            wasi.start(wasiInst);
          } catch (e: any) {
            fail('wasi:run', e?.message || String(e));
          } finally {
            fs.closeSync(outFd);
            fs.closeSync(errFd);
          }
          const out = fs.readFileSync(outLog, 'utf8');
          for (const exp of tc.expectedLines) {
            if (!out.includes(exp)) fail('wasi:run', `missing ${JSON.stringify(exp)} in ${JSON.stringify(out)}`);
          }
        }

        const bJs = spawnSync('npx', ['tsx', cliEntry, 'build', srcPath, '--target', 'wasm-js', '--no-cache', '-o', jsWasmPath], { encoding: 'utf8' });
        if (bJs.status !== 0) {
          fail('wasm-js:build', (bJs.stderr || bJs.stdout).trim());
        } else {
          let out = '';
          try {
            const mod = await import(pathToFileURL(jsLoaderPath).href);
            const code = await mod.runMain(fs.readFileSync(jsWasmPath), {
              onPrint: (t: string) => { out += t; },
              onError: (t: string) => { out += `[ERR:${t}]`; },
            });
            if (code !== 0) fail('wasm-js:run', `exit=${code} out=${JSON.stringify(out)}`);
          } catch (e: any) {
            fail('wasm-js:run', e?.message || String(e));
          }
          for (const exp of tc.expectedLines) {
            if (!out.includes(exp)) fail('wasm-js:run', `missing ${JSON.stringify(exp)} in ${JSON.stringify(out)}`);
          }
        }
      }

      console.log(caseFailed ? `FAIL ${tc.name}` : `PASS ${tc.name}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nFailures: ${failures.length}`);
  if (failures.length > 0) {
    for (const f of failures) console.error('  ' + f);
    process.exit(1);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
