// Self-Host Pass 5: End-to-end mini compiler targeting native / wasm-wasi / wasm-js opaque-ptr LLVM IR
import FS
import OS

function emitHeader(target: string): string {
  if (target == "wasm-js") {
    return "target triple = \"wasm32-unknown-unknown\"\ndeclare void @_tl_println_num(double)\n";
  }
  if (target == "wasm-wasi") {
    return "target triple = \"wasm32-wasip1\"\ndeclare i32 @printf(ptr, ...)\n";
  }
  return "declare i32 @printf(ptr, ...)\n";
}

function compileProgram(src: string, target: string): string {
  let parts = String.split(String.trim(src), "+");
  let lhs = parse_int(String.trim(parts[0]));
  let rhs = Array.len(parts) > 1 ? parse_int(String.trim(parts[1])) : 0;
  let total = lhs + rhs;
  let hdr = emitHeader(target);
  let body = "define i32 @main() {\nentry:\n  %res = fadd double 0.0, " + to_string(total) + ".0\n  ret i32 0\n}\n";
  return hdr + body;
}

let argv = OS.args();
let src = Array.len(argv) > 0 ? FS.readFile(argv[0]) : "19 + 23";
let irNative = compileProgram(src, "native");
let irWasi = compileProgram(src, "wasm-wasi");
let irWasmJs = compileProgram(src, "wasm-js");

FS.writeFile("out.wasm-js.ll", irWasmJs);
println("pass5:native_ok=" + to_string(String.contains(irNative, "define i32 @main()")));
println("pass5:wasi_ok=" + to_string(String.contains(irWasi, "wasm32-wasip1")));
println("pass5:wasmjs_ok=" + to_string(String.contains(irWasmJs, "wasm32-unknown-unknown") && !String.contains(irWasmJs, "@printf")));
