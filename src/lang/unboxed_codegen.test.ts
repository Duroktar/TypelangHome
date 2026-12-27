import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';

import { Lexer } from './lexer';
import { Parser } from './parser';
import { TypeChecker } from './checker';
import { CoreLowerer } from './core_lower';
import { CoreLLVMCodeGen } from './core_codegen_llvm';
import { LLVMInterpreter } from './llvm_interpreter';

function compileToLLVM(source: string): string {
  const tokens = new Lexer(source).tokenize();
  const ast = new Parser(tokens).parseProgram();
  const checker = new TypeChecker();
  checker.checkProgram(ast);
  const core = new CoreLowerer().lower(ast);
  return new CoreLLVMCodeGen().generate(core);
}

function runLLVMInterpreter(ir: string): string[] {
  const vm = new LLVMInterpreter();
  const res = vm.execute(ir);
  return res.stdout
    .map(s => s.trim())
    .filter(Boolean);
}

function findClang(): string {
  const homeClang = path.join(os.homedir(), '.local', 'bin', 'clang');
  if (fs.existsSync(homeClang)) return homeClang;
  return 'clang';
}

function runNativeClang(ir: string): string[] {
  const clang = findClang();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-unboxed-test-'));
  try {
    const llPath = path.join(tmpDir, 'prog.ll');
    const binPath = path.join(tmpDir, 'prog');
    const rtPath = path.resolve(process.cwd(), 'runtime', 'tl_llvm_runtime.c');
    fs.writeFileSync(llPath, ir, 'utf-8');
    execFileSync(clang, ['-O2', '-x', 'ir', llPath, '-x', 'c', rtPath, '-lm', '-o', binPath], {
      stdio: 'pipe',
      timeout: 15000,
    });
    const stdout = execFileSync(binPath, [], { encoding: 'utf-8', timeout: 5000 });
    return stdout
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('unboxed number[] emits contiguous double* loads/stores and matches native output', () => {
  const source = `
    let mut arr: number[] = [];
    arr.push(1.5);
    arr.push(2.5);
    arr.push(4.0);
    arr[1] = 10.25;
    arr[2] += 6.0;
    let mut sum = 0.0;
    let mut i = 0;
    while i < arr.length {
      sum += arr[i];
      i += 1;
    }
    println(arr.length);
    println(sum);
    println(arr[0]);
    println(arr[1]);
    println(arr[2]);
    println(arr[99]);
  `;

  const ir = compileToLLVM(source);
  assert.match(ir, /call ptr @_tl_num_array_empty\(\)/);
  assert.match(ir, /call ptr @_tl_num_array_push\(/);
  assert.match(ir, /getelementptr inbounds double, ptr/);
  assert.match(ir, /load double, ptr/);
  assert.match(ir, /store double/);

  const vmOut = runLLVMInterpreter(ir);
  const nativeOut = runNativeClang(ir);
  assert.deepEqual(vmOut, ['3', '21.75', '1.5', '10.25', '10', '0']);
  assert.deepEqual(nativeOut, vmOut);
});

test('typed number[] literal uses _tl_num_array_new while untyped literal preserves %struct.Array', () => {
  const typedSource = `
    let scores: number[] = [10.0, 20.0, 30.0];
    let total = scores[0] + scores[1] + scores[2];
    println(total);
  `;
  const typedIR = compileToLLVM(typedSource);
  assert.match(typedIR, /_tl_num_array_new/);
  assert.match(typedIR, /getelementptr inbounds double, ptr/);
  assert.deepEqual(runNativeClang(typedIR), ['60']);
  assert.deepEqual(runLLVMInterpreter(typedIR), ['60']);

  const untypedSource = `
    let nums = [10.0, 20.0, 30.0];
    println(nums[0] + nums[2]);
  `;
  const untypedIR = compileToLLVM(untypedSource);
  assert.match(untypedIR, /getelementptr inbounds %struct\.Array, ptr/);
  assert.match(untypedIR, /getelementptr inbounds ptr, ptr/);
  assert.deepEqual(runLLVMInterpreter(untypedIR), ['40']);
});

test('flat record slot layout emits _tl_record_new_static, _tl_record_get_slot, _tl_record_set_slot', () => {
  const source = `
    type Vec2 = { mut x: number, mut y: number };
    function dot(a: Vec2, b: Vec2): number {
      return a.x * b.x + a.y * b.y;
    }
    let mut v: Vec2 = { x: 3.0, y: 4.0 };
    v.x += 2.0;
    v.y = v.y * 2.0;
    let u: Vec2 = { x: 1.5, y: 0.5 };
    println(v.x);
    println(v.y);
    println(dot(v, u));
  `;

  const ir = compileToLLVM(source);
  assert.match(ir, /_tl_record_new_static/);
  assert.match(ir, /_tl_record_get_slot/);
  assert.match(ir, /_tl_record_set_slot/);

  const vmOut = runLLVMInterpreter(ir);
  const nativeOut = runNativeClang(ir);
  assert.deepEqual(vmOut, ['5', '8', '11.5']);
  assert.deepEqual(nativeOut, vmOut);
});
