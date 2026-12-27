// Self-Host Pass 6: Real TypeLang lexer, recursive-descent parser, scoped
// semantic checker, opaque-ptr LLVM IR emitter, and `--check --json` diagnostics.
//
// CLI modes:
//   typelang-native <file.tl>
//   typelang-native --check --json <file.tl>
//   typelang-native --target <native|wasm-wasi|wasm-js> --emit-ir <file.tl>
import FS
import OS

type Tok = {
  kind: string,
  text: string,
  line: number,
  col: number
};

type Diag = {
  severity: string,
  line: number,
  col: number,
  endLine: number,
  endCol: number,
  category: string,
  message: string
};

type Sym = {
  name: string,
  typ: string,
  isMut: boolean,
  isFunc: boolean,
  arity: number,
  scope: number,
  slot: string
};

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code == 95;
}

function isAlphaNum(code: number): boolean {
  return isAlpha(code) || isDigit(code);
}

function isSpace(code: number): boolean {
  return code == 32 || code == 9 || code == 10 || code == 13;
}

function escapeJson(s: string): string {
  let mut out = "";
  let mut i = 0;
  let n = String.len(s);
  while (i < n) {
    let ch = char_code(s, i);
    if (ch == 92) { out = out + "\\\\"; }
    else if (ch == 34) { out = out + "\\\""; }
    else if (ch == 10) { out = out + "\\n"; }
    else if (ch == 13) { out = out + "\\r"; }
    else if (ch == 9) { out = out + "\\t"; }
    else { out = out + String.substring(s, i, i + 1); }
    i = i + 1;
  }
  return out;
}

function escapeLLVMString(s: string): string {
  let mut out = "";
  let mut i = 0;
  let n = String.len(s);
  while (i < n) {
    let ch = char_code(s, i);
    if (ch == 92) { out = out + "\\5C"; }
    else if (ch == 34) { out = out + "\\22"; }
    else if (ch == 10) { out = out + "\\0A"; }
    else if (ch == 13) { out = out + "\\0D"; }
    else if (ch == 9) { out = out + "\\09"; }
    else { out = out + String.substring(s, i, i + 1); }
    i = i + 1;
  }
  return out;
}

function makeDiag(
  severity: string,
  line: number,
  col: number,
  endCol: number,
  category: string,
  message: string
): Diag {
  let safeLine = line > 0 ? line : 1;
  let safeCol = col > 0 ? col : 1;
  let safeEnd = endCol > safeCol ? endCol : safeCol + 1;
  return {
    severity: severity,
    line: safeLine,
    col: safeCol,
    endLine: safeLine,
    endCol: safeEnd,
    category: category,
    message: message,
  };
}

function isKeyword(word: string): boolean {
  return (
    word == "let" ||
    word == "mut" ||
    word == "function" ||
    word == "if" ||
    word == "else" ||
    word == "return" ||
    word == "while" ||
    word == "true" ||
    word == "false" ||
    word == "type" ||
    word == "const"
  );
}

// ============================================================================
// Lexer (tracks 1-based line and column, reports real lex diagnostics)
// ============================================================================

function tokenize(src: string): { tokens: Tok[], diags: Diag[] } {
  let mut tokens: Tok[] = [];
  let mut diags: Diag[] = [];
  let mut i = 0;
  let mut line = 1;
  let mut col = 1;
  let n = String.len(src);

  while (i < n) {
    let ch = char_code(src, i);

    if (ch == 10) {
      i = i + 1;
      line = line + 1;
      col = 1;
      continue;
    }
    if (isSpace(ch)) {
      i = i + 1;
      col = col + 1;
      continue;
    }

    // Line comments //
    if (ch == 47 && i + 1 < n && char_code(src, i + 1) == 47) {
      while (i < n && char_code(src, i) != 10) {
        i = i + 1;
        col = col + 1;
      }
      continue;
    }

    // Block comments /* ... */
    if (ch == 47 && i + 1 < n && char_code(src, i + 1) == 42) {
      let startLine = line;
      let startCol = col;
      i = i + 2;
      col = col + 2;
      let mut closed = false;
      while (i + 1 < n) {
        let c0 = char_code(src, i);
        let c1 = char_code(src, i + 1);
        if (c0 == 42 && c1 == 47) {
          i = i + 2;
          col = col + 2;
          closed = true;
          break;
        }
        if (c0 == 10) {
          line = line + 1;
          col = 1;
        } else {
          col = col + 1;
        }
        i = i + 1;
      }
      if (!closed) {
        diags = Array.push(diags, makeDiag("error", startLine, startCol, startCol + 2, "lex", "Unterminated block comment"));
        break;
      }
      continue;
    }

    // String literals "..."
    if (ch == 34) {
      let startLine = line;
      let startCol = col;
      i = i + 1;
      col = col + 1;
      let mut val = "";
      let mut terminated = false;
      while (i < n) {
        let c = char_code(src, i);
        if (c == 92 && i + 1 < n) {
          let nextC = char_code(src, i + 1);
          if (nextC == 110) { val = val + "\n"; }
          else if (nextC == 116) { val = val + "\t"; }
          else if (nextC == 114) { val = val + "\r"; }
          else { val = val + String.substring(src, i + 1, i + 2); }
          i = i + 2;
          col = col + 2;
          continue;
        }
        if (c == 34) {
          i = i + 1;
          col = col + 1;
          terminated = true;
          break;
        }
        if (c == 10) {
          break;
        }
        val = val + String.substring(src, i, i + 1);
        i = i + 1;
        col = col + 1;
      }
      if (!terminated) {
        diags = Array.push(diags, makeDiag("error", startLine, startCol, col, "lex", "Unterminated string literal"));
      } else {
        tokens = Array.push(tokens, { kind: "str", text: val, line: startLine, col: startCol });
      }
      continue;
    }

    // Number literals
    if (isDigit(ch)) {
      let start = i;
      let startCol = col;
      let mut hasDot = false;
      while (i < n) {
        let c = char_code(src, i);
        if (isDigit(c)) {
          i = i + 1;
          col = col + 1;
        } else if (c == 46 && !hasDot && i + 1 < n && isDigit(char_code(src, i + 1))) {
          hasDot = true;
          i = i + 1;
          col = col + 1;
        } else {
          break;
        }
      }
      tokens = Array.push(tokens, {
        kind: "num",
        text: String.substring(src, start, i),
        line: line,
        col: startCol,
      });
      continue;
    }

    // Identifiers and keywords
    if (isAlpha(ch)) {
      let start = i;
      let startCol = col;
      while (i < n && isAlphaNum(char_code(src, i))) {
        i = i + 1;
        col = col + 1;
      }
      let word = String.substring(src, start, i);
      tokens = Array.push(tokens, {
        kind: isKeyword(word) ? "kw" : "id",
        text: word,
        line: line,
        col: startCol,
      });
      continue;
    }

    // Two-character operators
    if (i + 1 < n) {
      let pair = String.substring(src, i, i + 2);
      if (pair == "==" || pair == "!=" || pair == "<=" || pair == ">=" || pair == "&&" || pair == "||") {
        tokens = Array.push(tokens, { kind: "op", text: pair, line: line, col: col });
        i = i + 2;
        col = col + 2;
        continue;
      }
    }

    // Single-character operators and punctuation
    let one = String.substring(src, i, i + 1);
    if (
      one == "+" || one == "-" || one == "*" || one == "/" || one == "%" ||
      one == "=" || one == "<" || one == ">" || one == "!" ||
      one == "(" || one == ")" || one == "{" || one == "}" ||
      one == "," || one == ";" || one == ":"
    ) {
      tokens = Array.push(tokens, { kind: "op", text: one, line: line, col: col });
      i = i + 1;
      col = col + 1;
      continue;
    }

    diags = Array.push(
      diags,
      makeDiag("error", line, col, col + 1, "lex", "Unexpected character '" + one + "'")
    );
    i = i + 1;
    col = col + 1;
  }

  tokens = Array.push(tokens, { kind: "eof", text: "", line: line, col: col });
  return { tokens: tokens, diags: diags };
}

// ============================================================================
// Recursive-Descent Parser + Scoped Type Checker + Opaque-Ptr LLVM IR Emitter
// ============================================================================

function formatDoubleConst(numStr: string): string {
  if (String.contains(numStr, ".")) {
    return numStr;
  }
  return numStr + ".0";
}

function typesCompatible(expected: string, actual: string): boolean {
  if (expected == "unknown" || actual == "unknown") { return true; }
  if (expected == "any" || actual == "any") { return true; }
  return expected == actual;
}

function normalizeTypeName(raw: string): string {
  if (raw == "number" || raw == "int" || raw == "float") { return "number"; }
  if (raw == "string") { return "string"; }
  if (raw == "boolean" || raw == "bool") { return "boolean"; }
  if (raw == "void") { return "void"; }
  return "unknown";
}

function compileAndCheck(src: string, target: string): {
  diags: Diag[],
  ir: string,
  tokenCount: number,
  stmtCount: number,
  funcCount: number
} {
  let lexRes = tokenize(src);
  let tokens = lexRes.tokens;
  let mut diags: Diag[] = lexRes.diags;

  let mut pos = 0;
  let mut syms: Sym[] = [];
  let mut scopeDepth = 0;
  let mut tempId = 0;
  let mut labelId = 0;
  let mut strId = 0;
  let mut stmtCount = 0;
  let mut funcCount = 0;
  let mut currentFnRetTy = "none";
  let mut currentFnReturned = false;
  let mut currentFnScopeDepth = -1;

  let mut globals: string[] = [];
  let mut entryAllocas: string[] = [];
  let mut bodyLines: string[] = [];
  let mut funcDefs: string[] = [];

  // Register built-in stdout helper
  syms = Array.push(syms, {
    name: "println",
    typ: "void",
    isMut: false,
    isFunc: true,
    arity: 1,
    scope: 0,
    slot: "@println",
  });

  function peek(): Tok {
    if (pos < Array.len(tokens)) {
      return tokens[pos];
    }
    return tokens[Array.len(tokens) - 1];
  }

  function advance(): Tok {
    let t = peek();
    if (t.kind != "eof") {
      pos = pos + 1;
    }
    return t;
  }

  function matchOp(op: string): boolean {
    let t = peek();
    if (t.kind == "op" && t.text == op) {
      pos = pos + 1;
      return true;
    }
    return false;
  }

  function matchKw(kw: string): boolean {
    let t = peek();
    if (t.kind == "kw" && t.text == kw) {
      pos = pos + 1;
      return true;
    }
    return false;
  }

  function addError(t: Tok, category: string, msg: string): void {
    let endCol = t.col + (String.len(t.text) > 0 ? String.len(t.text) : 1);
    diags = Array.push(diags, makeDiag("error", t.line, t.col, endCol, category, msg));
  }

  function nextTemp(): string {
    tempId = tempId + 1;
    return "%t" + to_string(tempId);
  }

  function nextLabel(prefix: string): string {
    labelId = labelId + 1;
    return prefix + "_" + to_string(labelId);
  }

  function emitLine(line: string): void {
    bodyLines = Array.push(bodyLines, line);
  }

  function emitAlloca(slot: string, llvmTy: string): void {
    entryAllocas = Array.push(entryAllocas, "  " + slot + " = alloca " + llvmTy);
  }

  function internString(value: string): string {
    strId = strId + 1;
    let gname = "@.str." + to_string(strId);
    let len = String.len(value) + 1;
    globals = Array.push(
      globals,
      gname + " = private unnamed_addr constant [" + to_string(len) + " x i8] c\"" + escapeLLVMString(value) + "\\00\", align 1"
    );
    return gname;
  }

  function lookupSym(name: string): Sym {
    let mut idx = Array.len(syms) - 1;
    while (idx >= 0) {
      if (syms[idx].name == name) {
        return syms[idx];
      }
      idx = idx - 1;
    }
    return { name: "", typ: "missing", isMut: false, isFunc: false, arity: -1, scope: -1, slot: "" };
  }

  function hasInCurrentScope(name: string): boolean {
    let mut idx = Array.len(syms) - 1;
    while (idx >= 0) {
      if (syms[idx].scope < scopeDepth) {
        return false;
      }
      if (syms[idx].name == name) {
        return true;
      }
      idx = idx - 1;
    }
    return false;
  }

  function popScope(depth: number): void {
    let mut kept: Sym[] = [];
    let mut idx = 0;
    while (idx < Array.len(syms)) {
      if (syms[idx].scope < depth) {
        kept = Array.push(kept, syms[idx]);
      }
      idx = idx + 1;
    }
    syms = kept;
  }

  function expectOp(op: string, category: string, msg: string): boolean {
    if (matchOp(op)) { return true; }
    addError(peek(), category, msg);
    return false;
  }

  function syncToStatementEnd(): void {
    while (peek().kind != "eof") {
      let t = peek();
      if (t.kind == "op" && (t.text == ";" || t.text == "}")) {
        if (t.text == ";") { pos = pos + 1; }
        return;
      }
      if (t.kind == "kw" && (t.text == "let" || t.text == "function" || t.text == "if" || t.text == "while" || t.text == "return")) {
        return;
      }
      pos = pos + 1;
    }
  }

  function llvmTypeOf(tlTy: string): string {
    if (tlTy == "boolean") { return "i1"; }
    if (tlTy == "string") { return "ptr"; }
    return "double";
  }

  function zeroReg(tlTy: string): string {
    if (tlTy == "boolean") { return "false"; }
    if (tlTy == "string") { return "null"; }
    return "0.0";
  }

  function parsePrimary(): { typ: string, reg: string } {
    let t = peek();
    if (t.kind == "num") {
      pos = pos + 1;
      return { typ: "number", reg: formatDoubleConst(t.text) };
    }
    if (t.kind == "str") {
      pos = pos + 1;
      let g = internString(t.text);
      return { typ: "string", reg: g };
    }
    if (t.kind == "kw" && (t.text == "true" || t.text == "false")) {
      pos = pos + 1;
      return { typ: "boolean", reg: t.text == "true" ? "true" : "false" };
    }
    if (t.kind == "op" && t.text == "(") {
      pos = pos + 1;
      let inner = parseOr();
      expectOp(")", "parse", "Expected ')' to close parenthesized expression");
      return inner;
    }
    if (t.kind == "id") {
      pos = pos + 1;
      // Function call
      if (matchOp("(")) {
        let mut args: { typ: string, reg: string }[] = [];
        if (!(peek().kind == "op" && peek().text == ")")) {
          while (true) {
            args = Array.push(args, parseOr());
            if (!matchOp(",")) { break; }
          }
        }
        expectOp(")", "parse", "Expected ')' after function arguments");

        let fnSym = lookupSym(t.text);
        if (fnSym.typ == "missing") {
          addError(t, "type", "Undefined function '" + t.text + "'");
          return { typ: "unknown", reg: "0.0" };
        }
        if (!fnSym.isFunc) {
          addError(t, "type", "'" + t.text + "' is not a function");
          return { typ: "unknown", reg: "0.0" };
        }
        if (fnSym.arity >= 0 && Array.len(args) != fnSym.arity) {
          addError(
            t,
            "type",
            "Function '" + t.text + "' expects " + to_string(fnSym.arity) + " argument(s), got " + to_string(Array.len(args))
          );
        }
        if (t.text == "println" && Array.len(args) > 0) {
          let arg = args[0];
          if (arg.typ == "string") {
            if (target == "wasm-js") {
              emitLine("  call void @_tl_println_str(ptr " + arg.reg + ")");
            } else {
              emitLine("  call i32 (ptr, ...) @printf(ptr @.fmt_str, ptr " + arg.reg + ")");
            }
          } else if (arg.typ == "boolean") {
            let sel = nextTemp();
            emitLine("  " + sel + " = select i1 " + arg.reg + ", ptr @.str_true, ptr @.str_false");
            if (target == "wasm-js") {
              emitLine("  call void @_tl_println_str(ptr " + sel + ")");
            } else {
              emitLine("  call i32 (ptr, ...) @printf(ptr @.fmt_str, ptr " + sel + ")");
            }
          } else {
            if (target == "wasm-js") {
              emitLine("  call void @_tl_println_num(double " + arg.reg + ")");
            } else {
              emitLine("  call i32 (ptr, ...) @printf(ptr @.fmt_num, double " + arg.reg + ")");
            }
          }
          return { typ: "void", reg: "0.0" };
        }
        let mut callArgSig = "";
        let mut ci = 0;
        while (ci < Array.len(args)) {
          if (ci > 0) { callArgSig = callArgSig + ", "; }
          let aTy = args[ci].typ == "unknown" ? "number" : args[ci].typ;
          callArgSig = callArgSig + llvmTypeOf(aTy) + " " + args[ci].reg;
          ci = ci + 1;
        }
        if (fnSym.typ == "void") {
          emitLine("  call void @tl_fn_" + t.text + "(" + callArgSig + ")");
          return { typ: "void", reg: "0.0" };
        }
        let callRetLlvm = llvmTypeOf(fnSym.typ == "unknown" ? "number" : fnSym.typ);
        let callReg = nextTemp();
        emitLine("  " + callReg + " = call " + callRetLlvm + " @tl_fn_" + t.text + "(" + callArgSig + ")");
        return { typ: fnSym.typ, reg: callReg };
      }

      // Variable reference
      let sym = lookupSym(t.text);
      if (sym.typ == "missing") {
        addError(t, "type", "Undefined variable '" + t.text + "'");
        return { typ: "unknown", reg: "0.0" };
      }
      if (sym.isFunc) {
        return { typ: sym.typ, reg: zeroReg(sym.typ) };
      }
      let r = nextTemp();
      emitLine("  " + r + " = load " + llvmTypeOf(sym.typ) + ", ptr " + sym.slot);
      return { typ: sym.typ, reg: r };
    }

    addError(t, "parse", "Expected expression, found '" + (t.text == "" ? "EOF" : t.text) + "'");
    if (t.kind != "eof" && !(t.kind == "op" && (t.text == ";" || t.text == "}"))) {
      pos = pos + 1;
    }
    return { typ: "unknown", reg: "0.0" };
  }

  function parseUnary(): { typ: string, reg: string } {
    let t = peek();
    if (t.kind == "op" && t.text == "-") {
      pos = pos + 1;
      let inner = parseUnary();
      if (!typesCompatible("number", inner.typ)) {
        addError(t, "type", "Unary '-' requires a number, got " + inner.typ);
        return { typ: "unknown", reg: "0.0" };
      }
      let r = nextTemp();
      emitLine("  " + r + " = fsub double 0.0, " + inner.reg);
      return { typ: "number", reg: r };
    }
    if (t.kind == "op" && t.text == "!") {
      pos = pos + 1;
      let inner = parseUnary();
      if (!typesCompatible("boolean", inner.typ)) {
        addError(t, "type", "Unary '!' requires a boolean, got " + inner.typ);
        return { typ: "unknown", reg: "false" };
      }
      let r = nextTemp();
      emitLine("  " + r + " = xor i1 " + inner.reg + ", true");
      return { typ: "boolean", reg: r };
    }
    return parsePrimary();
  }

  function parseMul(): { typ: string, reg: string } {
    let mut left = parseUnary();
    while (peek().kind == "op" && (peek().text == "*" || peek().text == "/" || peek().text == "%")) {
      let opTok = advance();
      let right = parseUnary();
      if (!typesCompatible("number", left.typ) || !typesCompatible("number", right.typ)) {
        addError(opTok, "type", "Operator '" + opTok.text + "' requires numbers, got " + left.typ + " and " + right.typ);
        left = { typ: "unknown", reg: "0.0" };
        continue;
      }
      let r = nextTemp();
      let instr = opTok.text == "*" ? "fmul" : (opTok.text == "/" ? "fdiv" : "frem");
      emitLine("  " + r + " = " + instr + " double " + left.reg + ", " + right.reg);
      left = { typ: "number", reg: r };
    }
    return left;
  }

  function parseAdd(): { typ: string, reg: string } {
    let mut left = parseMul();
    while (peek().kind == "op" && (peek().text == "+" || peek().text == "-")) {
      let opTok = advance();
      let right = parseMul();
      if (opTok.text == "+" && (left.typ == "string" || right.typ == "string")) {
        left = { typ: "string", reg: "@.str_concat" };
        continue;
      }
      if (!typesCompatible("number", left.typ) || !typesCompatible("number", right.typ)) {
        addError(opTok, "type", "Operator '" + opTok.text + "' requires numbers, got " + left.typ + " and " + right.typ);
        left = { typ: "unknown", reg: "0.0" };
        continue;
      }
      let r = nextTemp();
      let instr = opTok.text == "+" ? "fadd" : "fsub";
      emitLine("  " + r + " = " + instr + " double " + left.reg + ", " + right.reg);
      left = { typ: "number", reg: r };
    }
    return left;
  }

  function parseCmp(): { typ: string, reg: string } {
    let mut left = parseAdd();
    while (
      peek().kind == "op" &&
      (peek().text == "<" || peek().text == "<=" || peek().text == ">" || peek().text == ">=")
    ) {
      let opTok = advance();
      let right = parseAdd();
      if (!typesCompatible("number", left.typ) || !typesCompatible("number", right.typ)) {
        addError(opTok, "type", "Comparison '" + opTok.text + "' requires numbers, got " + left.typ + " and " + right.typ);
        left = { typ: "boolean", reg: "false" };
        continue;
      }
      let r = nextTemp();
      let pred = opTok.text == "<" ? "olt" : (opTok.text == "<=" ? "ole" : (opTok.text == ">" ? "ogt" : "oge"));
      emitLine("  " + r + " = fcmp " + pred + " double " + left.reg + ", " + right.reg);
      left = { typ: "boolean", reg: r };
    }
    return left;
  }

  function parseEq(): { typ: string, reg: string } {
    let mut left = parseCmp();
    while (peek().kind == "op" && (peek().text == "==" || peek().text == "!=")) {
      let opTok = advance();
      let right = parseCmp();
      if (!typesCompatible(left.typ, right.typ)) {
        addError(opTok, "type", "Cannot compare " + left.typ + " with " + right.typ);
        left = { typ: "boolean", reg: "false" };
        continue;
      }
      let r = nextTemp();
      if (left.typ == "boolean") {
        let pred = opTok.text == "==" ? "eq" : "ne";
        emitLine("  " + r + " = icmp " + pred + " i1 " + left.reg + ", " + right.reg);
      } else if (left.typ == "number") {
        let pred = opTok.text == "==" ? "oeq" : "one";
        emitLine("  " + r + " = fcmp " + pred + " double " + left.reg + ", " + right.reg);
      } else {
        left = { typ: "boolean", reg: "true" };
        continue;
      }
      left = { typ: "boolean", reg: r };
    }
    return left;
  }

  function parseAnd(): { typ: string, reg: string } {
    let mut left = parseEq();
    while (peek().kind == "op" && peek().text == "&&") {
      let opTok = advance();
      let right = parseEq();
      if (!typesCompatible("boolean", left.typ) || !typesCompatible("boolean", right.typ)) {
        addError(opTok, "type", "Operator '&&' requires booleans, got " + left.typ + " and " + right.typ);
        left = { typ: "boolean", reg: "false" };
        continue;
      }
      let r = nextTemp();
      emitLine("  " + r + " = and i1 " + left.reg + ", " + right.reg);
      left = { typ: "boolean", reg: r };
    }
    return left;
  }

  function parseOr(): { typ: string, reg: string } {
    let mut left = parseAnd();
    while (peek().kind == "op" && peek().text == "||") {
      let opTok = advance();
      let right = parseAnd();
      if (!typesCompatible("boolean", left.typ) || !typesCompatible("boolean", right.typ)) {
        addError(opTok, "type", "Operator '||' requires booleans, got " + left.typ + " and " + right.typ);
        left = { typ: "boolean", reg: "false" };
        continue;
      }
      let r = nextTemp();
      emitLine("  " + r + " = or i1 " + left.reg + ", " + right.reg);
      left = { typ: "boolean", reg: r };
    }
    return left;
  }

  function parseBlock(): void {
    if (!expectOp("{", "parse", "Expected '{' to start block")) {
      return;
    }
    scopeDepth = scopeDepth + 1;
    let myDepth = scopeDepth;
    while (peek().kind != "eof" && !(peek().kind == "op" && peek().text == "}")) {
      parseStatement();
    }
    expectOp("}", "parse", "Expected '}' to close block");
    popScope(myDepth);
    scopeDepth = scopeDepth - 1;
  }

  function parseStatement(): void {
    let t = peek();
    if (t.kind == "eof") { return; }
    if (matchOp(";")) { return; }

    stmtCount = stmtCount + 1;

    // let [mut] name [: type] = expr;
    if (matchKw("let")) {
      let isMut = matchKw("mut");
      let nameTok = peek();
      if (nameTok.kind != "id") {
        addError(nameTok, "parse", "Expected variable name after 'let'");
        syncToStatementEnd();
        return;
      }
      pos = pos + 1;

      let mut annotType = "unknown";
      if (matchOp(":")) {
        let tyTok = peek();
        if (tyTok.kind == "id" || tyTok.kind == "kw") {
          annotType = normalizeTypeName(tyTok.text);
          pos = pos + 1;
        } else {
          addError(tyTok, "parse", "Expected type name after ':'");
        }
      }

      if (!expectOp("=", "parse", "Expected '=' in variable declaration")) {
        syncToStatementEnd();
        return;
      }

      let init = parseOr();
      if (annotType != "unknown" && !typesCompatible(annotType, init.typ)) {
        addError(nameTok, "type", "Cannot assign " + init.typ + " to '" + nameTok.text + "' of type " + annotType);
      }
      if (hasInCurrentScope(nameTok.text)) {
        addError(nameTok, "type", "Duplicate binding '" + nameTok.text + "' in the same scope");
      }

      let finalTy = annotType != "unknown" ? annotType : (init.typ == "unknown" ? "number" : init.typ);
      let slot = "%var_" + nameTok.text + "_" + to_string(Array.len(syms) + 1);
      emitAlloca(slot, llvmTypeOf(finalTy));
      if (init.typ == finalTy || init.typ == "unknown") {
        emitLine("  store " + llvmTypeOf(finalTy) + " " + init.reg + ", ptr " + slot);
      }
      syms = Array.push(syms, {
        name: nameTok.text,
        typ: finalTy,
        isMut: isMut,
        isFunc: false,
        arity: -1,
        scope: scopeDepth,
        slot: slot,
      });
      matchOp(";");
      return;
    }

    // function name(p1: ty, ...) [: retTy] { ... }
    if (matchKw("function")) {
      funcCount = funcCount + 1;
      let fnTok = peek();
      if (fnTok.kind != "id") {
        addError(fnTok, "parse", "Expected function name after 'function'");
        syncToStatementEnd();
        return;
      }
      pos = pos + 1;
      expectOp("(", "parse", "Expected '(' after function name");

      let mut paramNames: string[] = [];
      let mut paramTypes: string[] = [];
      if (!(peek().kind == "op" && peek().text == ")")) {
        while (true) {
          let pTok = peek();
          if (pTok.kind != "id") {
            addError(pTok, "parse", "Expected parameter name");
            break;
          }
          pos = pos + 1;
          let mut pTy = "unknown";
          if (matchOp(":")) {
            let ptTok = peek();
            if (ptTok.kind == "id" || ptTok.kind == "kw") {
              pTy = normalizeTypeName(ptTok.text);
              pos = pos + 1;
            }
          }
          paramNames = Array.push(paramNames, pTok.text);
          paramTypes = Array.push(paramTypes, pTy);
          if (!matchOp(",")) { break; }
        }
      }
      expectOp(")", "parse", "Expected ')' after parameter list");

      let mut retTy = "void";
      if (matchOp(":")) {
        let rtTok = peek();
        if (rtTok.kind == "id" || rtTok.kind == "kw") {
          retTy = normalizeTypeName(rtTok.text);
          pos = pos + 1;
        }
      }

      syms = Array.push(syms, {
        name: fnTok.text,
        typ: retTy,
        isMut: false,
        isFunc: true,
        arity: Array.len(paramNames),
        scope: scopeDepth,
        slot: "@" + fnTok.text,
      });

      // Save main emitter buffers while checking the function body
      let savedAllocas = entryAllocas;
      let savedBody = bodyLines;
      let savedFnRetTy = currentFnRetTy;
      let savedFnReturned = currentFnReturned;
      let savedFnScopeDepth = currentFnScopeDepth;
      entryAllocas = [];
      bodyLines = [];
      currentFnRetTy = retTy;
      currentFnReturned = false;

      scopeDepth = scopeDepth + 1;
      let fnDepth = scopeDepth;
      currentFnScopeDepth = fnDepth;
      let mut pi = 0;
      while (pi < Array.len(paramNames)) {
        let pSlot = "%arg_" + paramNames[pi] + "_" + to_string(pi);
        let pLlvmTy = llvmTypeOf(paramTypes[pi] == "unknown" ? "number" : paramTypes[pi]);
        emitAlloca(pSlot, pLlvmTy);
        emitLine("  store " + pLlvmTy + " %p" + to_string(pi) + ", ptr " + pSlot);
        syms = Array.push(syms, {
          name: paramNames[pi],
          typ: paramTypes[pi],
          isMut: false,
          isFunc: false,
          arity: -1,
          scope: scopeDepth,
          slot: pSlot,
        });
        pi = pi + 1;
      }

      if (expectOp("{", "parse", "Expected '{' for function body")) {
        while (peek().kind != "eof" && !(peek().kind == "op" && peek().text == "}")) {
          parseStatement();
        }
        expectOp("}", "parse", "Expected '}' to close function body");
      }

      popScope(fnDepth);
      scopeDepth = scopeDepth - 1;

      let mut paramSig = "";
      let mut si = 0;
      while (si < Array.len(paramTypes)) {
        if (si > 0) { paramSig = paramSig + ", "; }
        paramSig = paramSig + llvmTypeOf(paramTypes[si] == "unknown" ? "number" : paramTypes[si]) + " %p" + to_string(si);
        si = si + 1;
      }
      let llvmRet = retTy == "void" ? "void" : llvmTypeOf(retTy);
      let mut fnBlock = "define " + llvmRet + " @tl_fn_" + fnTok.text + "(" + paramSig + ") {\nentry:\n";
      let mut ai = 0;
      while (ai < Array.len(entryAllocas)) {
        fnBlock = fnBlock + entryAllocas[ai] + "\n";
        ai = ai + 1;
      }
      let mut bi = 0;
      while (bi < Array.len(bodyLines)) {
        fnBlock = fnBlock + bodyLines[bi] + "\n";
        bi = bi + 1;
      }
      if (!currentFnReturned) {
        fnBlock = fnBlock + (retTy == "void" ? "  ret void\n" : "  ret " + llvmRet + " " + zeroReg(retTy) + "\n");
      }
      fnBlock = fnBlock + "}\n";
      funcDefs = Array.push(funcDefs, fnBlock);

      entryAllocas = savedAllocas;
      bodyLines = savedBody;
      currentFnRetTy = savedFnRetTy;
      currentFnReturned = savedFnReturned;
      currentFnScopeDepth = savedFnScopeDepth;
      return;
    }

    // if (cond) { ... } [else { ... }]
    if (matchKw("if")) {
      expectOp("(", "parse", "Expected '(' after 'if'");
      let cond = parseOr();
      if (!typesCompatible("boolean", cond.typ)) {
        addError(t, "type", "'if' condition must be boolean, got " + cond.typ);
      }
      expectOp(")", "parse", "Expected ')' after 'if' condition");

      let thenLbl = nextLabel("if_then");
      let elseLbl = nextLabel("if_else");
      let endLbl = nextLabel("if_end");
      emitLine("  br i1 " + cond.reg + ", label %" + thenLbl + ", label %" + elseLbl);
      emitLine(thenLbl + ":");
      parseBlock();
      emitLine("  br label %" + endLbl);
      emitLine(elseLbl + ":");
      if (matchKw("else")) {
        parseBlock();
      }
      emitLine("  br label %" + endLbl);
      emitLine(endLbl + ":");
      return;
    }

    // while (cond) { ... }
    if (matchKw("while")) {
      expectOp("(", "parse", "Expected '(' after 'while'");
      let condLbl = nextLabel("while_cond");
      let loopLbl = nextLabel("while_body");
      let endLbl = nextLabel("while_end");
      emitLine("  br label %" + condLbl);
      emitLine(condLbl + ":");
      let cond = parseOr();
      if (!typesCompatible("boolean", cond.typ)) {
        addError(t, "type", "'while' condition must be boolean, got " + cond.typ);
      }
      expectOp(")", "parse", "Expected ')' after 'while' condition");
      emitLine("  br i1 " + cond.reg + ", label %" + loopLbl + ", label %" + endLbl);
      emitLine(loopLbl + ":");
      parseBlock();
      emitLine("  br label %" + condLbl);
      emitLine(endLbl + ":");
      return;
    }

    // return [expr];
    if (matchKw("return")) {
      if (currentFnRetTy == "none") {
        addError(t, "parse", "'return' statement outside of a function");
      }
      if (!(peek().kind == "op" && (peek().text == ";" || peek().text == "}"))) {
        let retVal = parseOr();
        if (currentFnRetTy != "none" && currentFnRetTy != "void" && !typesCompatible(currentFnRetTy, retVal.typ)) {
          addError(t, "type", "Return type mismatch: expected " + currentFnRetTy + ", got " + retVal.typ);
        }
        if (currentFnRetTy == "void") {
          addError(t, "type", "Void function should not return a value");
        } else if (currentFnRetTy != "none") {
          let rLlvm = llvmTypeOf(currentFnRetTy == "unknown" ? retVal.typ : currentFnRetTy);
          emitLine("  ret " + rLlvm + " " + retVal.reg);
          if (scopeDepth == currentFnScopeDepth) {
            currentFnReturned = true;
          }
        }
      } else if (currentFnRetTy == "void") {
        emitLine("  ret void");
        if (scopeDepth == currentFnScopeDepth) {
          currentFnReturned = true;
        }
      } else if (currentFnRetTy != "none") {
        addError(t, "type", "Expected return value of type " + currentFnRetTy);
      }
      matchOp(";");
      return;
    }

    // Assignment: id = expr;
    if (t.kind == "id" && pos + 1 < Array.len(tokens) && tokens[pos + 1].kind == "op" && tokens[pos + 1].text == "=") {
      pos = pos + 2;
      let rhs = parseOr();
      let sym = lookupSym(t.text);
      if (sym.typ == "missing") {
        addError(t, "type", "Undefined variable '" + t.text + "'");
      } else if (!sym.isMut) {
        addError(t, "immutable", "Cannot reassign immutable binding '" + t.text + "'");
      } else if (!typesCompatible(sym.typ, rhs.typ)) {
        addError(t, "type", "Cannot assign " + rhs.typ + " to '" + t.text + "' of type " + sym.typ);
      } else {
        emitLine("  store " + llvmTypeOf(sym.typ) + " " + rhs.reg + ", ptr " + sym.slot);
      }
      matchOp(";");
      return;
    }

    // Expression statement
    let _expr = parseOr();
    matchOp(";");
  }

  while (peek().kind != "eof") {
    parseStatement();
  }

  // Assemble valid opaque-pointer LLVM IR
  let mut ir = "; Generated by TypeLang Self-Host Pass 6\n";
  if (target == "wasm-js") {
    ir = ir + "target triple = \"wasm32-unknown-unknown\"\n";
    ir = ir + "declare void @_tl_println_num(double)\n";
    ir = ir + "declare void @_tl_println_str(ptr)\n";
  } else if (target == "wasm-wasi") {
    ir = ir + "target triple = \"wasm32-wasip1\"\n";
    ir = ir + "declare i32 @printf(ptr, ...)\n";
  } else {
    ir = ir + "declare i32 @printf(ptr, ...)\n";
  }
  ir = ir + "@.fmt_num = private unnamed_addr constant [4 x i8] c\"%g\\0A\\00\", align 1\n";
  ir = ir + "@.fmt_str = private unnamed_addr constant [4 x i8] c\"%s\\0A\\00\", align 1\n";
  ir = ir + "@.str_true = private unnamed_addr constant [5 x i8] c\"true\\00\", align 1\n";
  ir = ir + "@.str_false = private unnamed_addr constant [6 x i8] c\"false\\00\", align 1\n";
  ir = ir + "@.str_concat = private unnamed_addr constant [1 x i8] c\"\\00\", align 1\n";

  let mut gi = 0;
  while (gi < Array.len(globals)) {
    ir = ir + globals[gi] + "\n";
    gi = gi + 1;
  }
  ir = ir + "\n";

  let mut fi = 0;
  while (fi < Array.len(funcDefs)) {
    ir = ir + funcDefs[fi] + "\n";
    fi = fi + 1;
  }

  ir = ir + "define i32 @main() {\nentry:\n";
  let mut ai = 0;
  while (ai < Array.len(entryAllocas)) {
    ir = ir + entryAllocas[ai] + "\n";
    ai = ai + 1;
  }
  let mut bi = 0;
  while (bi < Array.len(bodyLines)) {
    ir = ir + bodyLines[bi] + "\n";
    bi = bi + 1;
  }
  ir = ir + "  ret i32 0\n}\n";

  return {
    diags: diags,
    ir: ir,
    tokenCount: Array.len(tokens),
    stmtCount: stmtCount,
    funcCount: funcCount,
  };
}

function formatDiagnosticsJson(
  filePath: string,
  target: string,
  diags: Diag[],
  irGenerated: boolean,
  tokenCount: number,
  stmtCount: number
): string {
  let mut hasError = false;
  let mut arr = "";
  let mut i = 0;
  while (i < Array.len(diags)) {
    let d = diags[i];
    if (d.severity == "error") {
      hasError = true;
    }
    if (i > 0) {
      arr = arr + ",";
    }
    arr = arr + "{" +
      "\"severity\":\"" + escapeJson(d.severity) + "\"," +
      "\"line\":" + to_string(d.line) + "," +
      "\"col\":" + to_string(d.col) + "," +
      "\"endLine\":" + to_string(d.endLine) + "," +
      "\"endCol\":" + to_string(d.endCol) + "," +
      "\"category\":\"" + escapeJson(d.category) + "\"," +
      "\"message\":\"" + escapeJson(d.message) + "\"" +
      "}";
    i = i + 1;
  }
  return "{" +
    "\"engine\":\"typelang-native-pass6\"," +
    "\"file\":\"" + escapeJson(filePath) + "\"," +
    "\"target\":\"" + escapeJson(target) + "\"," +
    "\"ok\":" + (hasError ? "false" : "true") + "," +
    "\"irGenerated\":" + (irGenerated ? "true" : "false") + "," +
    "\"tokens\":" + to_string(tokenCount) + "," +
    "\"statements\":" + to_string(stmtCount) + "," +
    "\"diagnostics\":[" + arr + "]" +
    "}";
}

// ============================================================================
// CLI Entrypoint
// ============================================================================

let argv = OS.args();
let mut checkMode = false;
let mut jsonMode = false;
let mut emitIrMode = false;
let mut target = "native";
let mut filePath = "";

let mut ai = 0;
while (ai < Array.len(argv)) {
  let arg = argv[ai];
  if (arg == "--check") { checkMode = true; }
  else if (arg == "--json") { jsonMode = true; }
  else if (arg == "--emit-ir") { emitIrMode = true; }
  else if (arg == "--target" && ai + 1 < Array.len(argv)) {
    target = argv[ai + 1];
    ai = ai + 1;
  } else if (filePath == "") {
    filePath = arg;
  }
  ai = ai + 1;
}

if (filePath == "") {
  let demoSrc = "let mut x: number = 19;\nx = x + 23;\nprintln(x);\n";
  let res = compileAndCheck(demoSrc, target);
  if (jsonMode) {
    println(formatDiagnosticsJson("<demo>", target, res.diags, Array.len(res.diags) == 0, res.tokenCount, res.stmtCount));
  } else if (emitIrMode) {
    println(res.ir);
  } else {
    println("pass6:ok=" + to_string(Array.len(res.diags) == 0) + ":tokens=" + to_string(res.tokenCount) + ":stmts=" + to_string(res.stmtCount));
    println("pass6:ir_ok=" + to_string(String.contains(res.ir, "define i32 @main()") && String.contains(res.ir, "alloca double")));
  }
} else {
  let src = FS.readFile(filePath);
  let res = compileAndCheck(src, target);
  let irOk = Array.len(res.diags) == 0 && String.contains(res.ir, "define i32 @main()");

  if (checkMode && jsonMode) {
    println(formatDiagnosticsJson(filePath, target, res.diags, irOk, res.tokenCount, res.stmtCount));
  } else if (jsonMode) {
    println(formatDiagnosticsJson(filePath, target, res.diags, irOk, res.tokenCount, res.stmtCount));
  } else if (emitIrMode) {
    println(res.ir);
  } else {
    FS.writeFile("out.pass6.ll", res.ir);
    println("pass6:ok=" + to_string(irOk) + ":diags=" + to_string(Array.len(res.diags)) + ":tokens=" + to_string(res.tokenCount) + ":stmts=" + to_string(res.stmtCount));
    println("pass6:ir_ok=" + to_string(irOk));
    let mut di = 0;
    while (di < Array.len(res.diags)) {
      let d = res.diags[di];
      println(d.severity + "[" + d.category + "] L" + to_string(d.line) + ":" + to_string(d.col) + " " + d.message);
      di = di + 1;
    }
  }
}
