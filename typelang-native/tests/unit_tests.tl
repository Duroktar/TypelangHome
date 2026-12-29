// ============================================================================
// typelang-native :: Standalone Self-Hosted Unit Test Suite
// Tests lexer, parser, checker (positive & negative diagnostics), and LLVM IR.
// ============================================================================
import String;
import Array;
import OS;
import "../src/types".{ Tok, Diag, TLType, typeToString, escapeJsonStr, mkPrimType, mkArrayType, mkFunType };
import "../src/ast".{ AstNode, AstProgram };
import "../src/lexer".{ tokenizeSource };
import "../src/parser".{ parseTokens };
import "../src/checker".{ checkProgram };
import "../src/llvm_emitter".{ emitLLVMIR };

type SuiteStats = {
  mut passed: number,
  mut failed: number
};

function ok(stats: SuiteStats, cond: boolean, name: string): void {
  if (cond) {
    stats.passed = stats.passed + 1;
    println("  [PASS] " + name);
  } else {
    stats.failed = stats.failed + 1;
    println("  [FAIL] " + name);
  }
}

function compileCheck(src: string): { lexDiags: Diag[], parseDiags: Diag[], checkDiags: Diag[], allDiags: Diag[], prog: AstProgram, ir: string } {
  let lexRes = tokenizeSource(src);
  let parseRes = parseTokens(lexRes.tokens);
  let chkRes = checkProgram(parseRes.program, "/virtual/test_unit.tl");
  let allDiags = Array.concat(lexRes.diags, Array.concat(parseRes.diags, chkRes.diags));
  let mut errCount = 0;
  let mut i = 0;
  while (i < Array.len(allDiags)) {
    if (allDiags[i].severity == "error") {
      errCount = errCount + 1;
    }
    i = i + 1;
  }
  let ir = errCount == 0 ? emitLLVMIR(parseRes.program, chkRes, "native", "") : "";
  return {
    lexDiags: lexRes.diags,
    parseDiags: parseRes.diags,
    checkDiags: chkRes.diags,
    allDiags: allDiags,
    prog: parseRes.program,
    ir: ir,
  };
}

function hasError(diags: Diag[]): boolean {
  let mut i = 0;
  while (i < Array.len(diags)) {
    if (diags[i].severity == "error") {
      return true;
    }
    i = i + 1;
  }
  return false;
}

function hasDiagCategory(diags: Diag[], substr: string): boolean {
  let mut i = 0;
  while (i < Array.len(diags)) {
    if (String.contains(diags[i].category, substr) || String.contains(diags[i].message, substr)) {
      return true;
    }
    i = i + 1;
  }
  return false;
}

function runLexerTests(stats: SuiteStats): void {
  println("== Lexer Unit Tests ==");

  let lr1 = tokenizeSource("let x = 42 + 3.14; // line\nlet s = \"hi\\n\";");
  ok(stats, !hasError(lr1.diags), "valid literals and line comment produce no errors");
  ok(stats, Array.len(lr1.tokens) >= 12, "tokenized expected stream length");
  ok(stats, lr1.tokens[0].kind == "KEYWORD" && lr1.tokens[0].text == "let", "keyword token recognized");
  ok(stats, lr1.tokens[5].kind == "NUMBER" && lr1.tokens[5].text == "3.14", "float token recognized");

  let lr2 = tokenizeSource("/// doc line\nfunction f(a: number): number => a;");
  ok(stats, !hasError(lr2.diags), "doc comment and arrow function lex cleanly");
  ok(stats, Array.len(lr2.tokens) > 0 && lr2.tokens[0].docComment != "", "doc comment attached to following token");

  let lr3 = tokenizeSource("/* block comment */ 1 ..= 5 |> f");
  ok(stats, !hasError(lr3.diags), "block comment + range + pipe operators");
  ok(stats, lr3.tokens[1].text == "..=" && lr3.tokens[3].text == "|>", "multi-char operators ..= and |> recognized");

  let lrBad = tokenizeSource("let s = \"unterminated");
  ok(stats, hasError(lrBad.diags), "unterminated string literal emits lex error");
}

function runParserTests(stats: SuiteStats): void {
  println("== Parser Unit Tests ==");

  let src = "import Array;\n"
    + "type Box<T> = | Boxed(val: T) | Empty;\n"
    + "type User = { name: string, mut score: number };\n"
    + "function sumPair(a: number, b: number): number { return a + b; }\n"
    + "let xs = [x * 2 for x in 1..=4 if x > 1];\n"
    + "let lbl = switch (xs[0]) { case 4: \"four\" default: \"other\" };\n";
  let lr = tokenizeSource(src);
  let pr = parseTokens(lr.tokens);
  ok(stats, !hasError(lr.diags) && !hasError(pr.diags), "full construct program parses without errors");
  ok(stats, Array.len(pr.program.statements) == 6, "parsed 6 top-level statements");

  let badSrc = "function broken(x: number { return x; }";
  let badPr = parseTokens(tokenizeSource(badSrc).tokens);
  ok(stats, hasError(badPr.diags), "missing closing paren triggers syntax diagnostic");

  let typeFmt = typeToString(mkFunType(["x"], [mkArrayType(mkPrimType("number"))], mkPrimType("string")));
  ok(stats, String.contains(typeFmt, "number[]") && String.contains(typeFmt, "string"), "typeToString formats function and array types");
  ok(stats, escapeJsonStr("a\"b\nc") == "a\\\"b\\nc", "escapeJsonStr escapes quotes and newlines");
}

function runCheckerPositiveTests(stats: SuiteStats): void {
  println("== Checker Positive Parity Tests ==");

  let genSrc = "function id<T>(x: T): T { return x; }\n"
    + "let a = id(42);\n"
    + "let b = id(\"ok\");\n"
    + "println(to_string(a) + b);\n";
  ok(stats, !hasError(compileCheck(genSrc).allDiags), "polymorphic generic id<T> instantiates across number and string");

  let gadtSrc = "type Expr<A> =\n"
    + "  | NumLit(n: number): Expr<number>\n"
    + "  | BoolLit(b: boolean): Expr<boolean>\n"
    + "  | Add(l: Expr<number>, r: Expr<number>): Expr<number>;\n"
    + "function evalE(e: Expr<number>): number {\n"
    + "  return match (e) {\n"
    + "    NumLit(n) => n,\n"
    + "    Add(l, r) => evalE(l) + evalE(r),\n"
    + "    _ => 0,\n"
    + "  };\n"
    + "}\n"
    + "println(evalE(Add(NumLit(2), NumLit(3))));\n";
  ok(stats, !hasError(compileCheck(gadtSrc).allDiags), "GADT declaration and pattern match typecheck cleanly");

  let retInfSrc = "function absVal(x: number) {\n"
    + "  if (x < 0) { return -x; }\n"
    + "  return x;\n"
    + "}\n"
    + "let v = absVal(-9) + 1;\n";
  ok(stats, !hasError(compileCheck(retInfSrc).allDiags), "unannotated return inference infers number");

  let recSrc = "type Counter = { mut val: number, step: number };\n"
    + "let c: Counter = { val: 0, step: 2 };\n"
    + "c.val = c.val + c.step;\n";
  ok(stats, !hasError(compileCheck(recSrc).allDiags), "mutable record field update checks cleanly");

  let doWhereSrc = "import Option;\n"
    + "let res = do {\n"
    + "  x <- Some(10);\n"
    + "  y <- Some(20);\n"
    + "  Some(x + y)\n"
    + "};\n"
    + "let w = (a + b) where {\n"
    + "  let a = 3;\n"
    + "  let b = 4;\n"
    + "};\n";
  ok(stats, !hasError(compileCheck(doWhereSrc).allDiags), "do-notation and where-bindings check cleanly");
}

function runCheckerNegativeTests(stats: SuiteStats): void {
  println("== Checker Negative Diagnostic Tests ==");

  let c1 = compileCheck("let x: number = \"hello\";");
  ok(stats, hasError(c1.allDiags), "type mismatch string vs number rejected");

  let c2 = compileCheck("function f(a: number, b: number): number { return a + b; }\nlet r = f(1);");
  ok(stats, hasError(c2.allDiags), "function arity mismatch rejected");

  let c3 = compileCheck("let imm = 10;\nimm = 20;");
  ok(stats, hasError(c3.allDiags) && hasDiagCategory(c3.allDiags, "Immutability"), "immutable variable reassignment rejected");

  let c4 = compileCheck("type Pt = { x: number, y: number };\nlet p: Pt = { x: 1, y: 2 };\np.x = 5;");
  ok(stats, hasError(c4.allDiags) && hasDiagCategory(c4.allDiags, "Immutability"), "immutable record field mutation rejected");

  let c5 = compileCheck("type Color = | Red | Green | Blue;\nfunction code(c: Color): number { return match (c) { Red => 1, Green => 2 }; }");
  ok(stats, hasError(c5.allDiags) && hasDiagCategory(c5.allDiags, "Pattern Match"), "non-exhaustive match missing Blue rejected");

  let c6 = compileCheck("println(notDefinedAnywhere);");
  ok(stats, hasError(c6.allDiags) && hasDiagCategory(c6.allDiags, "Undefined"), "undefined identifier rejected");

  let c7 = compileCheck("let s = FS.readFile(\"/tmp/x\");");
  ok(stats, hasError(c7.allDiags) && hasDiagCategory(c7.allDiags, "Module Import"), "missing stdlib FS import detected");

  let c8 = compileCheck("return 42;");
  ok(stats, hasError(c8.allDiags) && hasDiagCategory(c8.allDiags, "return"), "top-level return outside function rejected");
}

function runLlvmEmitterTests(stats: SuiteStats): void {
  println("== LLVM IR Emitter Tests ==");

  let src = "import Array;\n"
    + "import Map;\n"
    + "type Opt = | SomeV(v: number) | NoneV;\n"
    + "function makeMul(k: number): (number) => number { return (x: number) => x * k; }\n"
    + "let mulFn = makeMul(3);\n"
    + "let v = SomeV(mulFn(7));\n"
    + "let out = match (v) { SomeV(n) => n, NoneV => 0 };\n"
    + "let arr = [1, 2, out];\n"
    + "let m = Map.new();\n"
    + "let _s = Map.set(m, \"k\", Array.len(arr));\n"
    + "println(out);\n";

  let res = compileCheck(src);
  ok(stats, !hasError(res.allDiags), "full LLVM test program passes checking");
  ok(stats, String.contains(res.ir, "define i32 @main("), "emitted IR contains @main entry");
  ok(stats, String.contains(res.ir, "%struct.GADTValue"), "emitted IR defines %struct.GADTValue");
  ok(stats, String.contains(res.ir, "%struct.Closure"), "emitted IR defines %struct.Closure");
  ok(stats, String.contains(res.ir, ".lambda_"), "emitted IR lowers closure to helper .lambda_");
  ok(stats, String.contains(res.ir, "; ctor:SomeV"), "emitted IR allocates ADT constructor SomeV");

  let lrW = tokenizeSource("println(123);");
  let prW = parseTokens(lrW.tokens);
  let ckW = checkProgram(prW.program, "/virtual/wasm.tl");
  let wasiIr = emitLLVMIR(prW.program, ckW, "wasm-wasi", "");
  let jsIr = emitLLVMIR(prW.program, ckW, "wasm-js", "");
  ok(stats, String.contains(wasiIr, "wasm32-wasip1"), "wasm-wasi triple emitted");
  ok(stats, String.contains(jsIr, "wasm32-unknown-unknown") && String.contains(jsIr, "@_tl_println_num"), "wasm-js triple and host println emitted");
}

function runSuite(): void {
  let stats: SuiteStats = { passed: 0, failed: 0 };
  runLexerTests(stats);
  runParserTests(stats);
  runCheckerPositiveTests(stats);
  runCheckerNegativeTests(stats);
  runLlvmEmitterTests(stats);
  println("");
  println("typelang-native unit tests: " + to_string(stats.passed) + " passed, " + to_string(stats.failed) + " failed");
  if (stats.failed > 0) {
    OS.exit(1);
  }
}

runSuite();
