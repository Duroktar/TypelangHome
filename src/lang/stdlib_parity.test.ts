import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { WASI } from 'node:wasi';
import { Lexer } from './lexer';
import { Parser } from './parser';
import { TypeChecker } from './checker';
import { Evaluator } from './evaluator';
import { JSCodeGenerator } from './codegen_js';
import { JSSandbox } from './js_runtime';
import { CoreLowerer } from './core_lower';
import { CoreLLVMCodeGen } from './core_codegen_llvm';
import { CoreCCodeGen } from './core_codegen_c';
import { LLVMInterpreter } from './llvm_interpreter';
import { validateOpaqueLLVMIR } from './llvm_validator';
import { generateWasmJsLoader } from './wasm_loader';

const HOME = os.homedir();
const LOCAL_BIN = path.join(HOME, '.local', 'bin');
const WASI_SDK_CLANG = path.join(HOME, '.local', 'wasi-sdk', 'bin', 'clang');
const CLANG_ENV = {
  ...process.env,
  PATH: `${LOCAL_BIN}:${process.env.PATH || ''}`,
};

function findClang(): string | null {
  for (const c of ['clang', path.join(LOCAL_BIN, 'clang'), '/usr/bin/clang']) {
    const r = spawnSync(c, ['--version'], { env: CLANG_ENV, encoding: 'utf8' });
    if (r.status === 0) return c;
  }
  return null;
}

function findGcc(): string | null {
  for (const c of ['gcc', '/usr/bin/gcc', 'cc']) {
    const r = spawnSync(c, ['--version'], { encoding: 'utf8' });
    if (r.status === 0) return c;
  }
  return null;
}

function findWasiClang(): { cmd: string; sysrootArgs: string[] } | null {
  if (fs.existsSync(WASI_SDK_CLANG)) {
    return { cmd: WASI_SDK_CLANG, sysrootArgs: [] };
  }
  return null;
}

function normOut(lines: string[]): string {
  return lines.map(l => l.replace(/\r?\n$/, '')).filter(l => l.length > 0).join('\n');
}

function runEvaluator(code: string): string {
  const tokens = new Lexer(code).tokenize();
  const ast = new Parser(tokens).parseProgram();
  const checker = new TypeChecker();
  checker.checkProgram(ast);
  const errors = checker.diagnostics.filter(d => d.severity === 'error');
  assert.equal(
    errors.length,
    0,
    `TypeChecker errors:\n${errors.map(e => `L${e.line ?? '?'}: ${e.message}`).join('\n')}`
  );
  const res = new Evaluator().evalProgram(ast);
  return normOut(res.stdout);
}

function runJSCodegen(code: string): string {
  const tokens = new Lexer(code).tokenize();
  const ast = new Parser(tokens).parseProgram();
  const checker = new TypeChecker();
  checker.checkProgram(ast);
  const js = new JSCodeGenerator().generate(ast);
  const res = JSSandbox.execute(js);
  assert.ok(!res.error, `JS codegen error: ${res.error}\n${js.slice(0, 600)}`);
  return normOut(res.stdout);
}

function runJSNode(code: string): string {
  const tokens = new Lexer(code).tokenize();
  const ast = new Parser(tokens).parseProgram();
  const checker = new TypeChecker();
  checker.checkProgram(ast);
  const js = new JSCodeGenerator().generate(ast);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-stdlib-js-'));
  try {
    const jsPath = path.join(tmp, 'prog.cjs');
    fs.writeFileSync(jsPath, js, 'utf8');
    return execFileSync(process.execPath, [jsPath], { encoding: 'utf8', env: process.env }).trimEnd();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runCCodegen(code: string): string {
  const gcc = findGcc();
  assert.ok(gcc, 'gcc not available');
  const tokens = new Lexer(code).tokenize();
  const ast = new Parser(tokens).parseProgram();
  const checker = new TypeChecker();
  checker.checkProgram(ast);
  const core = new CoreLowerer().lower(ast);
  const cSrc = new CoreCCodeGen().generate(core);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-stdlib-c-'));
  try {
    const cPath = path.join(tmp, 'prog.c');
    const binPath = path.join(tmp, 'prog');
    fs.writeFileSync(cPath, cSrc, 'utf8');
    const res = spawnSync(
      gcc,
      [
        '-std=c11',
        '-O2',
        '-Wall',
        '-Wextra',
        '-Werror',
        `-I${path.resolve('runtime')}`,
        cPath,
        path.resolve('runtime/tl_llvm_runtime.c'),
        '-lm',
        '-pthread',
        '-o',
        binPath,
      ],
      { encoding: 'utf8' }
    );
    assert.equal(res.status, 0, `C11 compile failed:\n${res.stderr}\n${cSrc.slice(0, 800)}`);
    const raw = execFileSync(binPath, [], { encoding: 'utf8', env: process.env });
    return normOut(raw.split('\n'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function compileToIR(code: string, target: 'native' | 'wasm-wasi' | 'wasm-js'): { ir: string; loaderMjs?: string } {
  const tokens = new Lexer(code).tokenize();
  const ast = new Parser(tokens).parseProgram();
  const checker = new TypeChecker();
  checker.checkProgram(ast);
  const core = new CoreLowerer().lower(ast);
  const ir = new CoreLLVMCodeGen().generate(core, { target });
  const val = validateOpaqueLLVMIR(ir, { target });
  assert.equal(
    val.valid,
    true,
    `Invalid ${target} IR:\n${val.errors.map(e => `L${e.line}: ${e.message}`).join('\n')}`
  );
  const loaderMjs = target === 'wasm-js' ? generateWasmJsLoader('prog.wasm') : undefined;
  return { ir, loaderMjs };
}

function runLLVMVM(ir: string): string {
  const vm = new LLVMInterpreter();
  const res = vm.execute(ir);
  assert.equal(res.error, undefined, `LLVM VM error: ${res.error}`);
  return normOut(res.stdout);
}

function runNativeELF(ir: string): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-stdlib-native-'));
  try {
    const llPath = path.join(tmp, 'prog.ll');
    const binPath = path.join(tmp, 'prog');
    fs.writeFileSync(llPath, ir, 'utf8');
    const clang = findClang();
    assert.ok(clang, 'clang not available');
    const res = spawnSync(
      clang,
      ['-O1', '-Wno-override-module', llPath, path.resolve('runtime/tl_llvm_runtime.c'), '-lm', '-pthread', '-o', binPath],
      { env: CLANG_ENV, encoding: 'utf8' }
    );
    assert.equal(res.status, 0, `native clang failed:\n${res.stderr}`);
    return execFileSync(binPath, [], { encoding: 'utf8', env: process.env }).trimEnd();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runWasi(ir: string): string {
  const wasiClang = findWasiClang();
  assert.ok(wasiClang, 'WASI SDK clang not available');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-stdlib-wasi-'));
  try {
    const llPath = path.join(tmp, 'prog.ll');
    const wasmPath = path.join(tmp, 'prog.wasm');
    const outPath = path.join(tmp, 'stdout.txt');
    fs.writeFileSync(llPath, ir, 'utf8');
    const res = spawnSync(
      wasiClang.cmd,
      [
        '--target=wasm32-wasip1',
        '-O1',
        '-Wno-override-module',
        ...wasiClang.sysrootArgs,
        llPath,
        path.resolve('runtime/tl_llvm_runtime.c'),
        '-lm',
        '-o',
        wasmPath,
      ],
      { env: CLANG_ENV, encoding: 'utf8' }
    );
    assert.equal(res.status, 0, `wasi clang failed:\n${res.stderr}`);
    const fdOut = fs.openSync(outPath, 'w');
    try {
      const wasi = new WASI({
        version: 'preview1',
        args: ['prog.wasm'],
        env: { ...process.env },
        preopens: { '/tmp': '/tmp' },
        stdout: fdOut,
      });
      const mod = new WebAssembly.Module(fs.readFileSync(wasmPath));
      const inst = new WebAssembly.Instance(mod, wasi.getImportObject() as WebAssembly.Imports);
      wasi.start(inst);
    } finally {
      fs.closeSync(fdOut);
    }
    return fs.readFileSync(outPath, 'utf8').trimEnd();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function runWasmJs(ir: string, loaderMjs: string): Promise<string> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-stdlib-wasmjs-'));
  try {
    const llPath = path.join(tmp, 'prog.ll');
    const wasmPath = path.join(tmp, 'prog.wasm');
    const mjsPath = path.join(tmp, 'loader.mjs');
    fs.writeFileSync(llPath, ir, 'utf8');
    fs.writeFileSync(mjsPath, loaderMjs, 'utf8');
    const clang = findClang();
    assert.ok(clang, 'clang not available');
    const res = spawnSync(
      clang,
      [
        '--target=wasm32-unknown-unknown',
        '-O1',
        '-Wno-override-module',
        '-ffreestanding',
        '-nostdlib',
        '-Wl,--no-entry',
        '-Wl,--export-all',
        '-Wl,--allow-undefined',
        llPath,
        path.resolve('runtime/tl_wasm_freestanding.c'),
        '-o',
        wasmPath,
      ],
      { env: CLANG_ENV, encoding: 'utf8' }
    );
    assert.equal(res.status, 0, `wasm-js clang failed:\n${res.stderr}`);
    const mod = await import(pathToFileURL(mjsPath).href);
    const wasmBytes = fs.readFileSync(wasmPath);
    let out = '';
    const exitCode = await mod.runMain(wasmBytes, {
      args: [],
      files: {},
      onPrint: (text: string) => { out += text; },
      onError: () => {},
    });
    assert.equal(exitCode, 0, `wasm-js exited with code ${exitCode}`);
    return out.trimEnd();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const CORE_STDLIB_PROGRAM = `
import Option
import Result
import Either
import JSON
import Path
import Base64
import URL
import Time

// 1. Option / Result / Either parity
let o1 = Option.fold(Option.Some(10), 0, (x: number) => x * 3);
let o2 = Option.fold(Option.None, 7, (x: number) => x * 3);
let r1 = Option.toResult(Option.Some(42), "missing");
let r2 = Result.fold(r1, (e: string) => 0, (v: number) => v + 1);
let o3 = Result.toOption(Result.Err("boom"));
let o4 = Option.fold(o3, -1, (v: number) => v);
let e1 = Either.fold(Either.Left("err"), (l: string) => String.concat("L:", l), (r: number) => "R");
let e2 = Either.fold(Either.swap(Either.Left(5)), (l: number) => "L", (r: number) => String.concat("R:", to_string(r)));
println(String.concat("opt=", String.concat(to_string(o1), String.concat(",", to_string(o2)))));
println(String.concat("res=", String.concat(to_string(r2), String.concat(",", to_string(o4)))));
println(String.concat("either=", String.concat(e1, String.concat(",", e2))));

// 2. String additions
println(String.concat("rep=", String.repeat("ab", 3)));
println(String.concat("ps=", String.padStart("7", 4, "0")));
println(String.concat("pe=", String.padEnd("hi", 5, ".")));
println(String.concat("li=", to_string(String.lastIndexOf("ababa", "ba"))));
println(String.concat("ra=", String.replaceAll("a-b-c", "-", "_")));
println(String.concat("emp=", String.concat(to_string(String.isEmpty("")), String.concat(",", to_string(String.isEmpty("x"))))));

// 3. Array additions (including unboxed number[])
let nums: number[] = [30, 10, 20];
let sorted = Array.sort(nums);
let rev = Array.reverse(sorted);
let rng = Array.range(1, 5);
println(String.concat("sort=", Array.join(sorted, ",")));
println(String.concat("rev=", Array.join(rev, ",")));
println(String.concat("rng=", Array.join(rng, ",")));
println(String.concat("inc=", String.concat(to_string(Array.includes(nums, 10)), String.concat(",", to_string(Array.includes(nums, 99))))));
println(String.concat("idx=", to_string(Array.indexOf(nums, 20))));
println(String.concat("find=", to_string(Array.find(sorted, (x: number) => x > 15))));
println(String.concat("some=", String.concat(to_string(Array.some(sorted, (x: number) => x > 25)), String.concat(",", to_string(Array.every(sorted, (x: number) => x >= 10))))));
let fm = Array.flatMap([1, 2, 3], (x: number) => [x, x * 10]);
println(String.concat("fm=", Array.join(fm, ",")));

// 4. Map
let m = Map.new();
let _m1 = Map.set(m, "a", 1);
let _m2 = Map.set(m, "b", 2);
let _m3 = Map.set(m, "c", 3);
println(String.concat("msz=", to_string(Map.size(m))));
println(String.concat("mget=", to_string(Map.get(m, "b"))));
println(String.concat("mhas=", String.concat(to_string(Map.has(m, "a")), String.concat(",", to_string(Map.has(m, "z"))))));
let _md = Map.delete(m, "b");
println(String.concat("mkeys=", Array.join(Map.keys(m), ",")));
println(String.concat("mvals=", Array.join(Map.values(m), ",")));
println(String.concat("mjson=", JSON.stringify(m)));
Map.clear(m);
println(String.concat("mclr=", to_string(Map.size(m))));

// 5. Set
let s = Set.new();
let _s1 = Set.add(s, "x");
let _s2 = Set.add(s, "y");
let _s3 = Set.add(s, "x");
println(String.concat("ssz=", to_string(Set.size(s))));
println(String.concat("shas=", String.concat(to_string(Set.has(s, "y")), String.concat(",", to_string(Set.has(s, "z"))))));
let _sd = Set.delete(s, "x");
println(String.concat("svals=", Array.join(Set.values(s), ",")));
Set.clear(s);
println(String.concat("sclr=", to_string(Set.size(s))));

// 6. JSON parse + stringify
let parsed = JSON.parse("{\\"k\\":\\"v\\",\\"n\\":42,\\"ok\\":true,\\"arr\\":[1,2]}");
println(String.concat("jp=", String.concat(parsed.k, String.concat(",", String.concat(to_string(parsed.n), String.concat(",", to_string(parsed.ok)))))));
println(String.concat("js=", JSON.stringify(parsed)));

// 7. Path
println(String.concat("psep=", Path.sep));
println(String.concat("pj=", Path.join("src", "./main.tl")));
println(String.concat("pja=", Path.joinAll(["src", "lang", "..", "cli"])));
println(String.concat("pnorm=", Path.normalize("a/b/../c//d")));
println(String.concat("pdir=", Path.dirname("/app/src/main.tl")));
println(String.concat("pbase=", Path.basename("/app/src/main.tl")));
println(String.concat("pext=", Path.extname("archive.tar.gz")));
println(String.concat("pstem=", Path.stem("/app/src/main.tl")));
println(String.concat("pwext=", Path.withExt("src/main.tl", ".js")));
println(String.concat("pabs=", String.concat(to_string(Path.isAbsolute("/usr/bin")), String.concat(",", to_string(Path.isAbsolute("rel/file"))))));
println(String.concat("psplit=", Array.join(Path.split("src\\\\lang/./lexer.ts"), "|")));

// 8. Base64
println(String.concat("b64e=", Base64.encode("Hello TypeLang!")));
println(String.concat("b64d=", Base64.decode("SGVsbG8gVHlwZUxhbmch")));
println(String.concat("b64eu=", Base64.encodeUrl("a+b/c?")));
println(String.concat("b64du=", Base64.decodeUrl("YStiL2M_")));
println(String.concat("b64u8=", Base64.decode(Base64.encode("café 🚀"))));
println(String.concat("b64ok=", String.concat(to_string(Base64.isValid("SGVsbG8=")), String.concat(",", to_string(Base64.isValid("!!!bad"))))));

// 9. URL
let u = URL.parse("https://Example.COM:443/docs/intro?page=2&q=hello+world#sec1");
println(String.concat("up=", String.concat(u.protocol, String.concat("|", String.concat(u.host, String.concat("|", String.concat(u.hostname, String.concat("|", u.port))))))));
println(String.concat("upo=", String.concat(u.pathname, String.concat("|", String.concat(u.search, String.concat("|", String.concat(u.hash, String.concat("|", u.origin))))))));
println(String.concat("ufmt=", URL.format(u)));
println(String.concat("uenc=", URL.encode("a b+c")));
println(String.concat("udec=", URL.decode("a%20b%2Bc")));
println(String.concat("ugp=", URL.getParam(u.search, "q")));
println(String.concat("uhp=", String.concat(to_string(URL.hasParam(u.search, "page")), String.concat(",", to_string(URL.hasParam(u.search, "missing"))))));
let qp = URL.parseQuery("?x=1&y=two%20words");
println(String.concat("uqp=", String.concat(Map.get(qp, "y"), String.concat("|", URL.buildQuery(qp)))));
println(String.concat("uval=", String.concat(to_string(URL.isValid("https://typelang.dev/api")), String.concat(",", to_string(URL.isValid("not a url"))))));

// 10. Time
let t0 = Time.fromParts(2026, 6, 15, 14, 30, 45);
println(String.concat("tparts=", String.concat(to_string(Time.year(t0)), String.concat("-", String.concat(to_string(Time.month(t0)), String.concat("-", String.concat(to_string(Time.day(t0)), String.concat(" ", String.concat(to_string(Time.hours(t0)), String.concat(":", String.concat(to_string(Time.minutes(t0)), String.concat(":", String.concat(to_string(Time.seconds(t0)), String.concat(" w", to_string(Time.weekday(t0))))))))))))))));
println(String.concat("tiso=", Time.formatIso(t0)));
println(String.concat("tparse1=", Time.formatIso(Time.parseIso("2026-06-15T14:30:45.250Z"))));
println(String.concat("tparse2=", Time.formatIso(Time.parseIso("2026-06-15T14:30:45+02:00"))));
let t1 = Time.addDays(Time.addHours(Time.addMinutes(Time.addSeconds(t0, 15), 2), 1), 3);
println(String.concat("tadd=", Time.formatIso(t1)));
println(String.concat("tdiff=", to_string(Time.diffMs(Time.addDays(t0, 2), t0))));
println(String.concat("tnow=", to_string(Time.now() > 0 && Time.nowSeconds() > 0)));
`;

test('stdlib/*.tl source files exist and parse cleanly', () => {
  const expected = [
    'option.tl', 'result.tl', 'either.tl', 'array.tl', 'string.tl',
    'map.tl', 'set.tl', 'json.tl', 'fs.tl', 'os.tl', 'net.tl', 'http.tl',
    'path.tl', 'base64.tl', 'url.tl', 'time.tl',
  ];
  for (const f of expected) {
    const full = path.resolve('stdlib', f);
    assert.equal(fs.existsSync(full), true, `Missing stdlib/${f}`);
    const src = fs.readFileSync(full, 'utf8');
    let ast;
    try {
      const tokens = new Lexer(src).tokenize();
      ast = new Parser(tokens).parseProgram();
    } catch (e: any) {
      throw new Error(`Failed parsing stdlib/${f}: ${e?.message || e}`);
    }
    assert.ok(ast.statements.length > 0, `stdlib/${f} parsed to empty AST`);
  }
});

test('stdlib parity across TS evaluator, JS codegen, LLVM VM, C11 GCC, Native ELF, wasm-wasi, and wasm-js', async () => {
  const expectedLines = [
    'opt=30,7',
    'res=43,-1',
    'either=L:err,R:5',
    'rep=ababab',
    'ps=0007',
    'pe=hi...',
    'li=3',
    'ra=a_b_c',
    'emp=true,false',
    'sort=10,20,30',
    'rev=30,20,10',
    'rng=1,2,3,4',
    'inc=true,false',
    'idx=2',
    'find=20',
    'some=true,true',
    'fm=1,10,2,20,3,30',
    'msz=3',
    'mget=2',
    'mhas=true,false',
    'mkeys=a,c',
    'mvals=1,3',
    'mjson={"a":1,"c":3}',
    'mclr=0',
    'ssz=2',
    'shas=true,false',
    'svals=y',
    'sclr=0',
    'jp=v,42,true',
    'js={"k":"v","n":42,"ok":true,"arr":[1,2]}',
    'psep=/',
    'pj=src/main.tl',
    'pja=src/cli',
    'pnorm=a/c/d',
    'pdir=/app/src',
    'pbase=main.tl',
    'pext=.gz',
    'pstem=main',
    'pwext=src/main.js',
    'pabs=true,false',
    'psplit=src|lang|lexer.ts',
    'b64e=SGVsbG8gVHlwZUxhbmch',
    'b64d=Hello TypeLang!',
    'b64eu=YStiL2M_',
    'b64du=a+b/c?',
    'b64u8=café 🚀',
    'b64ok=true,false',
    'up=https:|example.com|example.com|',
    'upo=/docs/intro|?page=2&q=hello+world|#sec1|https://example.com',
    'ufmt=https://example.com/docs/intro?page=2&q=hello+world#sec1',
    'uenc=a%20b%2Bc',
    'udec=a b+c',
    'ugp=hello world',
    'uhp=true,false',
    'uqp=two words|x=1&y=two%20words',
    'uval=true,false',
    'tparts=2026-6-15 14:30:45 w1',
    'tiso=2026-06-15T14:30:45.000Z',
    'tparse1=2026-06-15T14:30:45.250Z',
    'tparse2=2026-06-15T12:30:45.000Z',
    'tadd=2026-06-18T15:33:00.000Z',
    'tdiff=172800000',
    'tnow=true',
  ];
  const expected = expectedLines.join('\n');

  const evalOut = runEvaluator(CORE_STDLIB_PROGRAM);
  assert.equal(evalOut, expected, 'TS Evaluator mismatch');

  const jsOut = runJSCodegen(CORE_STDLIB_PROGRAM);
  assert.equal(jsOut, expected, 'JS Codegen mismatch');

  const nativeIR = compileToIR(CORE_STDLIB_PROGRAM, 'native');
  const vmOut = runLLVMVM(nativeIR.ir);
  assert.equal(vmOut, expected, 'LLVM SSA VM mismatch');

  if (findGcc() !== null) {
    const cOut = runCCodegen(CORE_STDLIB_PROGRAM);
    assert.equal(cOut, expected, 'C11 GCC mismatch');
  }

  const hasClang = findClang() !== null;
  const hasWasi = findWasiClang() !== null;

  if (hasClang) {
    const nativeOut = runNativeELF(nativeIR.ir);
    assert.equal(nativeOut, expected, 'Native ELF mismatch');
  }

  const wasiIR = compileToIR(CORE_STDLIB_PROGRAM, 'wasm-wasi');
  if (hasWasi) {
    const wasiOut = runWasi(wasiIR.ir);
    assert.equal(wasiOut, expected, 'wasm-wasi mismatch');
  }

  const wasmJsIR = compileToIR(CORE_STDLIB_PROGRAM, 'wasm-js');
  if (hasClang) {
    const wasmJsOut = await runWasmJs(wasmJsIR.ir, wasmJsIR.loaderMjs!);
    assert.equal(wasmJsOut, expected, 'wasm-js mismatch');
  }
});

test('FS and OS stdlib parity across TS evaluator, JS codegen, LLVM VM, C11 GCC, Native ELF, and wasm-wasi', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-fs-parity-'));
  const subDir = path.join(tmpDir, 'sub');
  const filePath = path.join(subDir, 'hello.txt');
  const prevEnv = process.env.TL_STDLIB_TEST_VAL;
  process.env.TL_STDLIB_TEST_VAL = 'parity_ok';

  try {
    const program = `
import OS
import FS

let envVal = OS.env("TL_STDLIB_TEST_VAL");
println(String.concat("env=", envVal));
let mkOk = FS.mkdir("${subDir.replace(/\\/g, '\\\\')}");
FS.writeFile("${filePath.replace(/\\/g, '\\\\')}", "hello-fs");
let ex1 = FS.exists("${filePath.replace(/\\/g, '\\\\')}");
let content = FS.readFile("${filePath.replace(/\\/g, '\\\\')}");
let entries = FS.readDir("${subDir.replace(/\\/g, '\\\\')}");
let rmOk = FS.remove("${filePath.replace(/\\/g, '\\\\')}");
let ex2 = FS.exists("${filePath.replace(/\\/g, '\\\\')}");
println(String.concat("mk=", to_string(mkOk)));
println(String.concat("ex1=", to_string(ex1)));
println(String.concat("content=", content));
println(String.concat("dir=", Array.join(entries, ",")));
println(String.concat("rm=", to_string(rmOk)));
println(String.concat("ex2=", to_string(ex2)));
`;
    const expected = [
      'env=parity_ok',
      'mk=true',
      'ex1=true',
      'content=hello-fs',
      'dir=hello.txt',
      'rm=true',
      'ex2=false',
    ].join('\n');

    assert.equal(runEvaluator(program), expected, 'TS Evaluator FS/OS mismatch');
    assert.equal(runJSNode(program), expected, 'JS Codegen (Node) FS/OS mismatch');

    if (findGcc() !== null) {
      assert.equal(runCCodegen(program), expected, 'C11 GCC FS/OS mismatch');
      fs.rmSync(subDir, { recursive: true, force: true });
    }

    const nativeIR = compileToIR(program, 'native');
    if (findClang()) {
      assert.equal(runNativeELF(nativeIR.ir), expected, 'Native ELF FS/OS mismatch');
      fs.rmSync(subDir, { recursive: true, force: true });
    }

    const wasiIR = compileToIR(program, 'wasm-wasi');
    if (findWasiClang()) {
      assert.equal(runWasi(wasiIR.ir), expected, 'wasm-wasi FS/OS mismatch');
    }
  } finally {
    if (prevEnv === undefined) delete process.env.TL_STDLIB_TEST_VAL;
    else process.env.TL_STDLIB_TEST_VAL = prevEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
