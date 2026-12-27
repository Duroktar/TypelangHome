import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { Lexer } from './lexer';
import { Parser } from './parser';
import { TypeChecker } from './checker';
import { Evaluator } from './evaluator';
import { JSCodeGenerator } from './codegen_js';
import { CoreLowerer } from './core_lower';
import { CoreLLVMCodeGen } from './core_codegen_llvm';
import { LLVMInterpreter } from './llvm_interpreter';
import { validateOpaqueLLVMIR } from './llvm_validator';
import { generateWasmJsLoader } from './wasm_loader';

function normOut(lines: string[]): string {
  return lines.map(l => l.replace(/\r?\n$/, '')).filter(l => l.length > 0).join('\n');
}

function hasGcc(): boolean {
  const r = spawnSync('gcc', ['--version'], { encoding: 'utf8' });
  return r.status === 0;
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

function runEvaluator(code: string): string {
  const ast = checkAndParse(code);
  const res = new Evaluator().evalProgram(ast);
  return normOut(res.stdout);
}

function runJSNode(code: string): string {
  const ast = checkAndParse(code);
  const js = new JSCodeGenerator().generate(ast);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-net-js-'));
  try {
    const jsPath = path.join(tmp, 'prog.cjs');
    fs.writeFileSync(jsPath, js, 'utf8');
    return execFileSync(process.execPath, [jsPath], {
      encoding: 'utf8',
      env: process.env,
      timeout: 15000,
    }).trimEnd();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function compileToIR(code: string, target: 'native' | 'wasm-wasi' | 'wasm-js'): string {
  const ast = checkAndParse(code);
  const core = new CoreLowerer().lower(ast);
  const ir = new CoreLLVMCodeGen().generate(core, { target });
  const val = validateOpaqueLLVMIR(ir, { target });
  assert.equal(
    val.valid,
    true,
    `Invalid ${target} IR:\n${val.errors.map(e => `L${e.line}: ${e.message}`).join('\n')}`
  );
  return ir;
}

function runLLVMVM(ir: string): string {
  const vm = new LLVMInterpreter();
  const res = vm.execute(ir);
  assert.equal(res.error, undefined, `LLVM VM error: ${res.error}`);
  return normOut(res.stdout);
}

function runCHarness(cSource: string): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-net-c-'));
  try {
    const srcPath = path.join(tmp, 'harness.c');
    const binPath = path.join(tmp, 'harness');
    fs.writeFileSync(srcPath, cSource, 'utf8');
    const comp = spawnSync(
      'gcc',
      [
        '-std=c11',
        '-Wall',
        '-Wextra',
        '-Werror',
        '-O2',
        '-I', path.resolve('runtime'),
        srcPath,
        path.resolve('runtime/tl_llvm_runtime.c'),
        '-lm',
        '-o',
        binPath,
      ],
      { encoding: 'utf8' }
    );
    assert.equal(comp.status, 0, `gcc harness failed:\n${comp.stderr}`);
    return execFileSync(binPath, [], {
      encoding: 'utf8',
      timeout: 15000,
    }).trimEnd();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function startHttpTestServer(): Promise<{ port: number; close: () => Promise<void> }> {
  const serverScript = `
    const http = require('node:http');
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/redirect') {
        res.writeHead(302, { Location: '/hello?from=redir' });
        res.end();
        return;
      }
      if (url.pathname === '/hello') {
        res.writeHead(200, {
          'Content-Type': 'text/plain',
          'X-Test-Header': 'ok-hdr',
        });
        res.end('hello:' + (url.searchParams.get('from') || 'direct'));
        return;
      }
      if (url.pathname === '/chunked') {
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Transfer-Encoding': 'chunked' });
        res.write('chunk-');
        res.write('one-');
        res.end('two');
        return;
      }
      let body = '';
      req.on('data', (c) => { body += c.toString('utf8'); });
      req.on('end', () => {
        if (url.pathname === '/echo') {
          res.writeHead(201, {
            'Content-Type': 'application/json',
            'X-Method': req.method || '',
            'X-Custom': String(req.headers['x-custom'] || ''),
          });
          res.end(body);
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('missing');
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      process.stdout.write(String(addr.port) + '\\n');
    });
  `;

  const child = spawn(process.execPath, ['-e', serverScript], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const port = await new Promise<number>((resolve, reject) => {
    let buf = '';
    const onData = (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        child.stdout.off('data', onData);
        const p = Number(buf.slice(0, nl).trim());
        if (Number.isFinite(p) && p > 0) resolve(p);
        else reject(new Error(`Invalid server port: ${buf}`));
      }
    };
    child.stdout.on('data', onData);
    child.once('error', reject);
    child.once('exit', (code) => {
      if (!buf.includes('\n')) reject(new Error(`Server exited early with code ${code}`));
    });
  });

  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.killed) {
          resolve();
          return;
        }
        child.once('exit', () => resolve());
        child.kill('SIGTERM');
      }),
  };
}

test('Net.parseUrl, HTTP.urlEncode/urlDecode, Net.resolve, OS.sleep parity', () => {
  const program = `
let u = Net.parseUrl("http://127.0.0.1:8080/api/items?a=1&b=2");
println(String.concat("url=", String.concat(u.protocol, String.concat("|", String.concat(u.host, String.concat("|", String.concat(to_string(u.port), String.concat("|", String.concat(u.path, String.concat("|", u.query))))))))));
let u2 = Net.parseUrl("https://example.com");
println(String.concat("url2=", String.concat(u2.protocol, String.concat("|", String.concat(u2.host, String.concat("|", String.concat(to_string(u2.port), String.concat("|", u2.path))))))));
let enc = HTTP.urlEncode("hello world&x=1/2");
let dec = HTTP.urlDecode(enc);
println(String.concat("enc=", enc));
println(String.concat("dec=", dec));
let ip = Net.resolve("localhost");
println(String.concat("ip=", ip));
OS.sleep(10);
println("slept=true");
`;

  const expectedLines = [
    'url=http|127.0.0.1|8080|/api/items|a=1&b=2',
    'url2=https|example.com|443|/',
    'enc=hello%20world%26x%3D1%2F2',
    'dec=hello world&x=1/2',
    'ip=127.0.0.1',
    'slept=true',
  ];
  const expected = expectedLines.join('\n');

  assert.equal(runEvaluator(program), expected, 'TS Evaluator pure net mismatch');
  assert.equal(runJSNode(program), expected, 'JS Codegen pure net mismatch');

  const nativeIR = compileToIR(program, 'native');
  assert.equal(runLLVMVM(nativeIR), expected, 'LLVM VM pure net mismatch');
  compileToIR(program, 'wasm-wasi');
  compileToIR(program, 'wasm-js');

  if (hasGcc()) {
    const cHarness = `
#include <stdio.h>
#include "tl_llvm_runtime.h"

int main(void) {
  void* u = Net_parseUrl("http://127.0.0.1:8080/api/items?a=1&b=2");
  printf("url=%s|%s|%g|%s|%s\\n",
    (const char*)_tl_record_get(u, "protocol"),
    (const char*)_tl_record_get(u, "host"),
    _tl_unbox_double(_tl_record_get(u, "port")),
    (const char*)_tl_record_get(u, "path"),
    (const char*)_tl_record_get(u, "query"));
  void* u2 = Net_parseUrl("https://example.com");
  printf("url2=%s|%s|%g|%s\\n",
    (const char*)_tl_record_get(u2, "protocol"),
    (const char*)_tl_record_get(u2, "host"),
    _tl_unbox_double(_tl_record_get(u2, "port")),
    (const char*)_tl_record_get(u2, "path"));
  char* enc = HTTP_urlEncode("hello world&x=1/2");
  char* dec = HTTP_urlDecode(enc);
  printf("enc=%s\\n", enc);
  printf("dec=%s\\n", dec);
  printf("ip=%s\\n", Net_resolve("localhost"));
  OS_sleep(10);
  printf("slept=true\\n");
  return 0;
}
`;
    assert.equal(runCHarness(cHarness), expected, 'C11 runtime pure net mismatch');
  }
});

test('Same-process TCP loopback and HTTP server helpers parity', () => {
  const program = `
let srv = Net.listen(0);
let port = Net.localPort(srv);
println(String.concat("srvOk=", to_string(srv > 0 && port > 0)));
let cli = Net.connect("127.0.0.1", port);
let conn = Net.accept(srv);
let tOk = Net.setTimeout(cli, 2000);
let _s1 = Net.send(cli, "PING");
let got = Net.recv(conn, 64);
let _s2 = Net.send(conn, "PONG");
let reply = Net.recv(cli, 64);
Net.close(cli);
Net.close(conn);
println(String.concat("tcp=", String.concat(got, String.concat("/", String.concat(reply, String.concat("/", to_string(tOk)))))));

let c2 = Net.connect("127.0.0.1", port);
let a2 = Net.accept(srv);
let _sent = Net.send(c2, "POST /echo?n=7 HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\nX-Tag: tl\\r\\nContent-Length: 5\\r\\n\\r\\nhello");
let req = HTTP.readRequest(a2);
let hdr = Map.get(req.headers, "x-tag");
let wrote = HTTP.writeResponse(a2, 200, "world", "text/plain");
Net.close(a2);
let rawRes = Net.recvAll(c2, 4096);
Net.close(c2);
Net.close(srv);
println(String.concat("req=", String.concat(req.method, String.concat("|", String.concat(req.path, String.concat("|", String.concat(req.query, String.concat("|", String.concat(hdr, String.concat("|", req.body))))))))));
println(String.concat("wrote=", to_string(wrote)));
println(String.concat("resHas200=", to_string(String.contains(rawRes, "200 OK"))));
println(String.concat("resHasBody=", to_string(String.contains(rawRes, "\\r\\n\\r\\nworld"))));
`;

  const expected = [
    'srvOk=true',
    'tcp=PING/PONG/true',
    'req=POST|/echo|n=7|tl|hello',
    'wrote=true',
    'resHas200=true',
    'resHasBody=true',
  ].join('\n');

  assert.equal(runEvaluator(program), expected, 'TS Evaluator TCP loopback mismatch');
  assert.equal(runJSNode(program), expected, 'JS Codegen TCP loopback mismatch');

  const nativeIR = compileToIR(program, 'native');
  assert.equal(runLLVMVM(nativeIR), expected, 'LLVM VM TCP loopback mismatch');

  if (hasGcc()) {
    const cHarness = `
#include <stdio.h>
#include <string.h>
#include "tl_llvm_runtime.h"

int main(void) {
  double srv = Net_listen(0);
  double port = Net_localPort(srv);
  printf("srvOk=%s\\n", (srv > 0 && port > 0) ? "true" : "false");
  double cli = Net_connect("127.0.0.1", port);
  double conn = Net_accept(srv);
  bool tOk = Net_setTimeout(cli, 2000);
  Net_send(cli, "PING");
  char* got = Net_recv(conn, 64);
  Net_send(conn, "PONG");
  char* reply = Net_recv(cli, 64);
  Net_close(cli);
  Net_close(conn);
  printf("tcp=%s/%s/%s\\n", got, reply, tOk ? "true" : "false");

  double c2 = Net_connect("127.0.0.1", port);
  double a2 = Net_accept(srv);
  Net_send(c2, "POST /echo?n=7 HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\nX-Tag: tl\\r\\nContent-Length: 5\\r\\n\\r\\nhello");
  void* req = HTTP_readRequest(a2);
  void* hdrs = _tl_record_get(req, "headers");
  const char* hdr = (const char*)Map_get(hdrs, "x-tag");
  bool wrote = HTTP_writeResponse(a2, 200, "world", "text/plain");
  Net_close(a2);
  char* rawRes = Net_recvAll(c2, 4096);
  Net_close(c2);
  Net_close(srv);
  printf("req=%s|%s|%s|%s|%s\\n",
    (const char*)_tl_record_get(req, "method"),
    (const char*)_tl_record_get(req, "path"),
    (const char*)_tl_record_get(req, "query"),
    hdr ? hdr : "",
    (const char*)_tl_record_get(req, "body"));
  printf("wrote=%s\\n", wrote ? "true" : "false");
  printf("resHas200=%s\\n", strstr(rawRes, "200 OK") != NULL ? "true" : "false");
  printf("resHasBody=%s\\n", strstr(rawRes, "\\r\\n\\r\\nworld") != NULL ? "true" : "false");
  return 0;
}
`;
    assert.equal(runCHarness(cHarness), expected, 'C11 runtime TCP loopback mismatch');
  }
});

test('Live HTTP.get, HTTP.post, HTTP.request, chunked, and redirect parity', async () => {
  const srv = await startHttpTestServer();
  try {
    const base = `http://127.0.0.1:${srv.port}`;
    const program = `
let r1 = HTTP.get("${base}/hello");
println(String.concat("g1=", String.concat(to_string(r1.status), String.concat("|", String.concat(to_string(r1.ok), String.concat("|", String.concat(r1.body, String.concat("|", Map.get(r1.headers, "x-test-header")))))))));

let r2 = HTTP.get("${base}/redirect");
println(String.concat("redir=", String.concat(to_string(r2.status), String.concat("|", r2.body))));

let r3 = HTTP.get("${base}/chunked");
println(String.concat("chk=", String.concat(to_string(r3.status), String.concat("|", r3.body))));

let r4 = HTTP.post("${base}/echo", "payload-123");
println(String.concat("post=", String.concat(to_string(r4.status), String.concat("|", String.concat(r4.body, String.concat("|", Map.get(r4.headers, "x-method")))))));

let hdrs = Map.new();
let _h = Map.set(hdrs, "X-Custom", "custom-val");
let r5 = HTTP.request("PUT", "${base}/echo", hdrs, "put-body");
println(String.concat("req=", String.concat(to_string(r5.status), String.concat("|", String.concat(r5.body, String.concat("|", String.concat(Map.get(r5.headers, "x-method"), String.concat("|", Map.get(r5.headers, "x-custom")))))))));
`;

    const expected = [
      'g1=200|true|hello:direct|ok-hdr',
      'redir=200|hello:redir',
      'chk=200|chunk-one-two',
      'post=201|payload-123|POST',
      'req=201|put-body|PUT|custom-val',
    ].join('\n');

    assert.equal(runEvaluator(program), expected, 'TS Evaluator HTTP client mismatch');
    assert.equal(runJSNode(program), expected, 'JS Codegen HTTP client mismatch');

    const nativeIR = compileToIR(program, 'native');
    assert.equal(runLLVMVM(nativeIR), expected, 'LLVM VM HTTP client mismatch');

    if (hasGcc()) {
      const cHarness = `
#include <stdio.h>
#include "tl_llvm_runtime.h"

int main(void) {
  void* r1 = HTTP_get("${base}/hello");
  printf("g1=%g|%s|%s|%s\\n",
    _tl_unbox_double(_tl_record_get(r1, "status")),
    _tl_unbox_bool(_tl_record_get(r1, "ok")) ? "true" : "false",
    (const char*)_tl_record_get(r1, "body"),
    (const char*)Map_get(_tl_record_get(r1, "headers"), "x-test-header"));

  void* r2 = HTTP_get("${base}/redirect");
  printf("redir=%g|%s\\n",
    _tl_unbox_double(_tl_record_get(r2, "status")),
    (const char*)_tl_record_get(r2, "body"));

  void* r3 = HTTP_get("${base}/chunked");
  printf("chk=%g|%s\\n",
    _tl_unbox_double(_tl_record_get(r3, "status")),
    (const char*)_tl_record_get(r3, "body"));

  void* r4 = HTTP_post("${base}/echo", "payload-123");
  printf("post=%g|%s|%s\\n",
    _tl_unbox_double(_tl_record_get(r4, "status")),
    (const char*)_tl_record_get(r4, "body"),
    (const char*)Map_get(_tl_record_get(r4, "headers"), "x-method"));

  void* hdrs = Map_new();
  Map_set(hdrs, "X-Custom", "custom-val");
  void* r5 = HTTP_request("PUT", "${base}/echo", hdrs, "put-body");
  printf("req=%g|%s|%s|%s\\n",
    _tl_unbox_double(_tl_record_get(r5, "status")),
    (const char*)_tl_record_get(r5, "body"),
    (const char*)Map_get(_tl_record_get(r5, "headers"), "x-method"),
    (const char*)Map_get(_tl_record_get(r5, "headers"), "x-custom"));
  return 0;
}
`;
      assert.equal(runCHarness(cHarness), expected, 'C11 runtime HTTP client mismatch');
    }
  } finally {
    await srv.close();
  }
});

test('Generated WASM JS loader parses cleanly with node --check', () => {
  const loaderMjs = generateWasmJsLoader('prog.wasm');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-wasm-loader-'));
  try {
    const mjsPath = path.join(tmp, 'loader.mjs');
    fs.writeFileSync(mjsPath, loaderMjs, 'utf8');
    const res = spawnSync(process.execPath, ['--check', mjsPath], { encoding: 'utf8' });
    assert.equal(res.status, 0, `loader.mjs syntax error:\n${res.stderr}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
