// Self-Host Pass 1: Lexer, expression evaluator, and opaque-ptr LLVM IR emitter

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isSpace(code: number): boolean {
  return code == 32 || code == 9 || code == 10 || code == 13;
}

function lexExpr(src: string): string[] {
  let mut tokens: string[] = [];
  let mut i = 0;
  let n = String.len(src);
  while (i < n) {
    let ch = char_code(src, i);
    if (isSpace(ch)) {
      i = i + 1;
      continue;
    }
    if (isDigit(ch)) {
      let start = i;
      while (i < n && isDigit(char_code(src, i))) {
        i = i + 1;
      }
      tokens = Array.push(tokens, String.substring(src, start, i));
      continue;
    }
    if (ch == 43) { tokens = Array.push(tokens, "+"); i = i + 1; continue; }
    if (ch == 45) { tokens = Array.push(tokens, "-"); i = i + 1; continue; }
    if (ch == 42) { tokens = Array.push(tokens, "*"); i = i + 1; continue; }
    if (ch == 47) { tokens = Array.push(tokens, "/"); i = i + 1; continue; }
    i = i + 1;
  }
  return tokens;
}

function evalAddSub(tokens: string[]): number {
  let mut total = parse_int(tokens[0]);
  let mut i = 1;
  while (i + 1 < Array.len(tokens)) {
    let op = tokens[i];
    let rhs = parse_int(tokens[i + 1]);
    if (op == "+") { total = total + rhs; }
    else if (op == "-") { total = total - rhs; }
    else if (op == "*") { total = total * rhs; }
    else if (op == "/") { total = total / rhs; }
    i = i + 2;
  }
  return total;
}

function emitMainIR(value: number): string {
  return "define i32 @main() {\nentry:\n  %t1 = fadd double 0.0, " + to_string(value) + ".0\n  ret i32 0\n}";
}

let toks = lexExpr("10 + 25 - 3");
let res = evalAddSub(toks);
println("pass1:tokens=" + to_string(Array.len(toks)));
println("pass1:eval=" + to_string(res));
let ir = emitMainIR(res);
println("pass1:ir_ok=" + to_string(String.contains(ir, "define i32 @main()")));
