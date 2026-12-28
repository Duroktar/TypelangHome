import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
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
import { CoopHostRuntime } from './runtime_adapter';
import { generateWasmJsLoader } from './wasm_loader';

function normOut(lines: string[]): string {
  return lines.map(l => l.replace(/\r?\n$/, '')).filter(l => l.length > 0).join('\n');
}

function checkAndParse(code: string) {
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
  return ast;
}

function hasGcc(): boolean {
  return spawnSync('gcc', ['--version'], { encoding: 'utf8' }).status === 0;
}

const CONCURRENCY_HTTP_PROGRAM = `
import HTTP
import Async
import Thread
import Channel
import Sync
import String
import Array

let hits = Sync.newAtomic(0)
let logCh = Channel.unbounded()
let baseBox = Sync.newMutex("")

let srv = HTTP.serveAsync(0, (req: HttpRequest) => {
  let n = Sync.add(hits, 1)
  let _sent = Channel.send(logCh, req.path)
  if (req.path == "/quote") {
    HTTP.json(200, "{\\"quote\\":\\"concurrent\\"}")
  } else if (req.path == "/aggregate") {
    let baseUrl = Sync.get(baseBox)
    let up = Async.await(HTTP.fetch(String.concat(baseUrl, "/quote")))
    HTTP.json(200, String.concat("{\\"n\\":", String.concat(to_string(n), String.concat(",\\"up\\":", String.concat(up.body, "}")))))
  } else {
    HTTP.text(200, String.concat("ok:", to_string(n)))
  }
})

let port = HTTP.serverPort(srv)
let baseUrl = String.concat("http://127.0.0.1:", to_string(port))
Sync.set(baseBox, baseUrl)

let responses = Async.await(Async.all([
  HTTP.fetch(String.concat(baseUrl, "/ping")),
  HTTP.fetch(String.concat(baseUrl, "/aggregate"))
]))

let worker = Thread.spawn(() => {
  let _w = Channel.send(logCh, "/worker")
  40 + 2
})
let workerVal = match (Thread.join(worker)) {
  Ok(v) => v
  Err(_) => -1
}

Channel.close(logCh)
println(String.concat("portOk=", to_string(port > 0)))
println(String.concat("respCount=", to_string(Array.len(responses))))
println(String.concat("r0Ok=", to_string(responses[0].status == 200 && String.startsWith(responses[0].body, "ok:"))))
println(String.concat("r1HasQuote=", to_string(String.contains(responses[1].body, "concurrent"))))
println(String.concat("hits=", to_string(Sync.load(hits))))
println(String.concat("worker=", to_string(workerVal)))
println(String.concat("chLen=", to_string(Channel.len(logCh))))
HTTP.stopServer(srv)
`;

const EXPECTED_CONCURRENCY_OUTPUT = [
  'portOk=true',
  'respCount=2',
  'r0Ok=true',
  'r1HasQuote=true',
  'hits=3',
  'worker=42',
  'chLen=4',
].join('\n');

test('Concurrent HTTP.serveAsync + Async.all + Thread + Channel + Sync parity across Evaluator, Browser JS, Node JS, LLVM VM, and Native C11', async () => {
  const ast = checkAndParse(CONCURRENCY_HTTP_PROGRAM);

  // 1. Evaluator
  const evalRes = new Evaluator().evalProgram(ast);
  assert.equal(normOut(evalRes.stdout), EXPECTED_CONCURRENCY_OUTPUT, 'Evaluator parity mismatch');

  // 2. Browser JS Sandbox (async virtual loopback runtime)
  const browserJS = new JSCodeGenerator().generate(ast, { target: 'browser', includePrelude: true });
  const browserRes = await JSSandbox.executeAsync(browserJS);
  assert.equal(browserRes.error, null, `Browser JS runtime error: ${browserRes.error}`);
  assert.equal(normOut(browserRes.stdout), EXPECTED_CONCURRENCY_OUTPUT, 'Browser JS parity mismatch');

  // 3. Node.js target (real node:http server + async fetch + channel + sync)
  const nodeJS = new JSCodeGenerator().generate(ast, { target: 'node', includePrelude: true });
  const tmpNode = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-conc-node-'));
  try {
    const jsPath = path.join(tmpNode, 'app.cjs');
    fs.writeFileSync(jsPath, nodeJS, 'utf8');
    const nodeOut = execFileSync(process.execPath, [jsPath], { encoding: 'utf8', timeout: 15000 }).trimEnd();
    assert.equal(nodeOut, EXPECTED_CONCURRENCY_OUTPUT, 'Node.js parity mismatch');
  } finally {
    fs.rmSync(tmpNode, { recursive: true, force: true });
  }

  // 4. LLVM IR validation (native, wasm-wasi, wasm-js) + LLVM SSA VM execution
  const core = new CoreLowerer().lower(ast);
  const nativeIR = new CoreLLVMCodeGen().generate(core, { target: 'native' });
  const wasmWasiIR = new CoreLLVMCodeGen().generate(core, { target: 'wasm-wasi' });
  const wasmJsIR = new CoreLLVMCodeGen().generate(core, { target: 'wasm-js' });
  assert.equal(validateOpaqueLLVMIR(nativeIR, { target: 'native' }).valid, true);
  assert.equal(validateOpaqueLLVMIR(wasmWasiIR, { target: 'wasm-wasi' }).valid, true);
  assert.equal(validateOpaqueLLVMIR(wasmJsIR, { target: 'wasm-js' }).valid, true);

  const vmRes = new LLVMInterpreter().execute(nativeIR);
  assert.equal(vmRes.error, undefined, `LLVM VM error: ${vmRes.error}`);
  assert.equal(normOut(vmRes.stdout), EXPECTED_CONCURRENCY_OUTPUT, 'LLVM VM parity mismatch');

  // 5. Native C11 compiled binary with pthreads + live POSIX sockets
  if (hasGcc()) {
    const tmpC = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-conc-c-'));
    try {
      const cSrc = new CoreCCodeGen().generate(core);
      const cPath = path.join(tmpC, 'prog.c');
      const binPath = path.join(tmpC, 'prog');
      fs.writeFileSync(cPath, cSrc, 'utf8');
      const cc = spawnSync(
        'gcc',
        [
          '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
          `-I${path.resolve('runtime')}`,
          cPath,
          path.resolve('runtime/tl_llvm_runtime.c'),
          '-lm', '-lpthread',
          '-o', binPath,
        ],
        { encoding: 'utf8' }
      );
      assert.equal(cc.status, 0, `gcc native C11 compile failed:\n${cc.stderr}`);
      const cOut = execFileSync(binPath, [], { encoding: 'utf8', timeout: 15000 }).trimEnd();
      assert.equal(cOut, EXPECTED_CONCURRENCY_OUTPUT, 'Native C11 parity mismatch');
    } finally {
      fs.rmSync(tmpC, { recursive: true, force: true });
    }
  }
});

test('Pluggable JS & Host runtime swap overrides Thread.cpuCount and HTTP.fetch', async () => {
  const code = `
import Thread
import HTTP
import Async
import String

println(String.concat("cpus=", to_string(Thread.cpuCount())))
let r = Async.await(HTTP.fetch("https://mock.runtime/hello"))
println(String.concat("body=", r.body))
`;
  const ast = checkAndParse(code);

  const customRuntime = new CoopHostRuntime(undefined, 'mock-test-runtime');
  customRuntime.thread.cpuCount = () => 99;
  customRuntime.http.fetch = (url: string) =>
    customRuntime.async.resolve({
      status: 200,
      ok: true,
      body: `mocked:${url}`,
      headers: new Map(),
      error: '',
    });

  // Evaluator with custom TLHostRuntime
  const evalRes = new Evaluator({ runtime: customRuntime }).evalProgram(ast);
  assert.equal(normOut(evalRes.stdout), 'cpus=99\nbody=mocked:https://mock.runtime/hello');

  // LLVM VM with custom TLHostRuntime
  const ir = new CoreLLVMCodeGen().generate(new CoreLowerer().lower(ast));
  const vmRes = new LLVMInterpreter().execute(ir, { runtime: customRuntime });
  assert.equal(normOut(vmRes.stdout), 'cpus=99\nbody=mocked:https://mock.runtime/hello');

  // Browser JS Sandbox with custom pluggable runtime
  const js = new JSCodeGenerator().generate(ast, { target: 'browser', includePrelude: true });
  const jsRes = await JSSandbox.executeAsync(js, null, { runtime: customRuntime });
  assert.equal(jsRes.error, null, `JS sandbox pluggable runtime error: ${jsRes.error}`);
  assert.equal(normOut(jsRes.stdout), 'cpus=99\nbody=mocked:https://mock.runtime/hello');
});

test('Generated WASM loader includes pluggable runtime & HTTP virtual loopback hooks', () => {
  const mjs = generateWasmJsLoader('app.wasm');
  assert.equal(mjs.includes('options.runtime'), true);
  assert.equal(mjs.includes('_tl_host_http_serve_register'), true);
  assert.equal(mjs.includes('_tl_host_thread_cpu_count'), true);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-wasm-conc-'));
  try {
    const p = path.join(tmp, 'loader.mjs');
    fs.writeFileSync(p, mjs, 'utf8');
    const chk = spawnSync(process.execPath, ['--check', p], { encoding: 'utf8' });
    assert.equal(chk.status, 0, chk.stderr);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
