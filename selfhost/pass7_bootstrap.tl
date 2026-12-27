// Self-Host Pass 7: Complete Standalone Bootstrap Compiler
// Lexer, Recursive-Descent Parser, Scoped Type Checker, Unboxed Number[] & Flat
// Record LLVM IR Emitter, LSP JSON Diagnostics, and Self-Bootstrap Verifier.
//
// CLI modes:
//   typelang-bootstrap --version
//   typelang-bootstrap <file.tl> [-o <out.ll>]
//   typelang-bootstrap --check --json <file.tl>
//   typelang-bootstrap --target <native|wasm-wasi|wasm-js> --emit-ir <file.tl> [-o <out.ll>]
//   typelang-bootstrap --bootstrap [<selfhost/pass7_bootstrap.tl>] [-o <out.ll>]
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
  isGlobal: boolean,
  arity: number,
  scope: number,
  slot: string
};

type TypeField = {
  typeName: string,
  fieldName: string,
  fieldType: string,
  slotIdx: number
};

type FnParam = {
  fnName: string,
  paramIdx: number,
  paramType: string
};

type ValRes = {
  typ: string,
  reg: string
};

// ============================================================================
// Global Compiler State (allows mutual recursion & direct self-hosting)
// ============================================================================

let mut gTarget: string = "native";
let mut gTokens: Tok[] = [];
let mut gDiags: Diag[] = [];
let mut gPos: number = 0;

let mut gSyms: Sym[] = [];
let mut gTypeNames: string[] = [];
let mut gTypeFields: TypeField[] = [];
let mut gFnParams: FnParam[] = [];

let mut gScopeDepth: number = 0;
let mut gTempId: number = 0;
let mut gLabelId: number = 0;
let mut gStrId: number = 0;
let mut gAllocaId: number = 0;
let mut gStmtCount: number = 0;
let mut gFuncCount: number = 0;

let mut gCurrentFnRetTy: string = "none";
let mut gCurrentFnScopeDepth: number = -1;
let mut gCurrentBlock: string = "entry";
let mut gBlockTerminated: boolean = false;
let mut gExpectedHint: string = "unknown";

let mut gLoopCondStack: string[] = [];
let mut gLoopEndStack: string[] = [];

let mut gGlobals: string[] = [];
let mut gEntryAllocas: string[] = [];
let mut gBodyLines: string[] = [];
let mut gFuncDefs: string[] = [];

// ============================================================================
// Character & String Helpers
// ============================================================================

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
    word == "break" ||
    word == "continue" ||
    word == "true" ||
    word == "false" ||
    word == "type" ||
    word == "const" ||
    word == "null"
  );
}

// ============================================================================
// Lexer (1-based line/column tracking)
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

    // Numbers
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
      if (
        pair == "==" || pair == "!=" || pair == "<=" || pair == ">=" ||
        pair == "&&" || pair == "||" || pair == "+=" || pair == "-=" || pair == "*=" || pair == "/="
      ) {
        tokens = Array.push(tokens, { kind: "op", text: pair, line: line, col: col });
        i = i + 2;
        col = col + 2;
        continue;
      }
    }

    // Single-character operators and delimiters
    let one = String.substring(src, i, i + 1);
    if (
      one == "+" || one == "-" || one == "*" || one == "/" || one == "%" ||
      one == "=" || one == "<" || one == ">" || one == "!" ||
      one == "(" || one == ")" || one == "{" || one == "}" ||
      one == "[" || one == "]" || one == "." || one == "?" ||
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
// Type, Symbol & Emitter Utilities
// ============================================================================

function formatDoubleConst(numStr: string): string {
  if (String.contains(numStr, ".")) {
    return numStr;
  }
  return numStr + ".0";
}

function isArrayType(ty: string): boolean {
  let n = String.len(ty);
  return n > 2 && String.substring(ty, n - 2, n) == "[]";
}

function arrayElementType(ty: string): string {
  let n = String.len(ty);
  if (n > 2 && String.substring(ty, n - 2, n) == "[]") {
    return String.substring(ty, 0, n - 2);
  }
  return "any";
}

function isKnownRecordType(ty: string): boolean {
  if (ty == "record") { return true; }
  let mut i = 0;
  while (i < Array.len(gTypeNames)) {
    if (gTypeNames[i] == ty) { return true; }
    i = i + 1;
  }
  return false;
}

function typesCompatible(expected: string, actual: string): boolean {
  if (expected == "unknown" || actual == "unknown") { return true; }
  if (expected == "any" || actual == "any") { return true; }
  if (expected == actual) { return true; }
  if (isArrayType(expected) && actual == "any[]") { return true; }
  if (expected == "any[]" && isArrayType(actual)) { return true; }
  if (isKnownRecordType(expected) && isKnownRecordType(actual)) { return true; }
  return false;
}

function normalizeScalarType(raw: string): string {
  if (raw == "number" || raw == "int" || raw == "float") { return "number"; }
  if (raw == "string") { return "string"; }
  if (raw == "boolean" || raw == "bool") { return "boolean"; }
  if (raw == "void") { return "void"; }
  if (raw == "any") { return "any"; }
  let mut i = 0;
  while (i < Array.len(gTypeNames)) {
    if (gTypeNames[i] == raw) { return raw; }
    i = i + 1;
  }
  return "record";
}

function llvmTypeOf(tlTy: string): string {
  if (tlTy == "boolean") { return "i1"; }
  if (tlTy == "string" || tlTy == "any" || isArrayType(tlTy) || isKnownRecordType(tlTy)) { return "ptr"; }
  if (tlTy == "number") { return "double"; }
  return "double";
}

function zeroReg(tlTy: string): string {
  if (tlTy == "boolean") { return "false"; }
  let lt = llvmTypeOf(tlTy);
  if (lt == "ptr") { return "null"; }
  return "0.0";
}

function peekAt(offset: number): Tok {
  let idx = gPos + offset;
  if (idx >= 0 && idx < Array.len(gTokens)) {
    return gTokens[idx];
  }
  return gTokens[Array.len(gTokens) - 1];
}

function peek(): Tok {
  return peekAt(0);
}

function advance(): Tok {
  let t = peek();
  if (t.kind != "eof") {
    gPos = gPos + 1;
  }
  return t;
}

function matchOp(op: string): boolean {
  let t = peek();
  if (t.kind == "op" && t.text == op) {
    gPos = gPos + 1;
    return true;
  }
  return false;
}

function matchKw(kw: string): boolean {
  let t = peek();
  if (t.kind == "kw" && t.text == kw) {
    gPos = gPos + 1;
    return true;
  }
  return false;
}

function addError(t: Tok, category: string, msg: string): void {
  let endCol = t.col + (String.len(t.text) > 0 ? String.len(t.text) : 1);
  gDiags = Array.push(gDiags, makeDiag("error", t.line, t.col, endCol, category, msg));
}

function expectOp(op: string, category: string, msg: string): boolean {
  if (matchOp(op)) { return true; }
  addError(peek(), category, msg);
  return false;
}

function nextTemp(): string {
  gTempId = gTempId + 1;
  return "%t" + to_string(gTempId);
}

function nextLabel(prefix: string): string {
  gLabelId = gLabelId + 1;
  return prefix + "_" + to_string(gLabelId);
}

function emitLine(line: string): void {
  if (!gBlockTerminated) {
    gBodyLines = Array.push(gBodyLines, line);
  }
}

function emitTerminator(line: string): void {
  if (!gBlockTerminated) {
    gBodyLines = Array.push(gBodyLines, line);
    gBlockTerminated = true;
  }
}

function emitLabel(lbl: string): void {
  gBodyLines = Array.push(gBodyLines, lbl + ":");
  gCurrentBlock = lbl;
  gBlockTerminated = false;
}

function emitAlloca(slot: string, llvmTy: string): void {
  gEntryAllocas = Array.push(gEntryAllocas, "  " + slot + " = alloca " + llvmTy);
}

function emitGlobalVar(slot: string, llvmTy: string, initVal: string): void {
  gGlobals = Array.push(gGlobals, slot + " = internal global " + llvmTy + " " + initVal);
}

function internString(value: string): string {
  gStrId = gStrId + 1;
  let gname = "@.str." + to_string(gStrId);
  let len = String.len(value) + 1;
  gGlobals = Array.push(
    gGlobals,
    gname + " = private unnamed_addr constant [" + to_string(len) + " x i8] c\"" + escapeLLVMString(value) + "\\00\", align 1"
  );
  return gname;
}

function lookupSym(name: string): Sym {
  let mut idx = Array.len(gSyms) - 1;
  while (idx >= 0) {
    if (gSyms[idx].name == name) {
      return gSyms[idx];
    }
    idx = idx - 1;
  }
  return { name: "", typ: "missing", isMut: false, isFunc: false, isGlobal: false, arity: -1, scope: -1, slot: "" };
}

function hasInCurrentScope(name: string): boolean {
  let mut idx = Array.len(gSyms) - 1;
  while (idx >= 0) {
    if (gSyms[idx].scope < gScopeDepth) {
      return false;
    }
    if (gSyms[idx].name == name) {
      return true;
    }
    idx = idx - 1;
  }
  return false;
}

function popScope(depth: number): void {
  let mut kept: Sym[] = [];
  let mut idx = 0;
  while (idx < Array.len(gSyms)) {
    if (gSyms[idx].scope < depth) {
      kept = Array.push(kept, gSyms[idx]);
    }
    idx = idx + 1;
  }
  gSyms = kept;
}

function lookupRecordField(typeName: string, fieldName: string): TypeField {
  let mut i = 0;
  while (i < Array.len(gTypeFields)) {
    let tf = gTypeFields[i];
    if (tf.typeName == typeName && tf.fieldName == fieldName) {
      return tf;
    }
    i = i + 1;
  }
  return { typeName: "", fieldName: "", fieldType: "unknown", slotIdx: -1 };
}

function lookupFnParamType(fnName: string, idx: number): string {
  let mut i = 0;
  while (i < Array.len(gFnParams)) {
    if (gFnParams[i].fnName == fnName && gFnParams[i].paramIdx == idx) {
      return gFnParams[i].paramType;
    }
    i = i + 1;
  }
  return "unknown";
}

function boxValue(v: ValRes): string {
  let lt = llvmTypeOf(v.typ);
  if (lt == "ptr") {
    return v.reg;
  }
  let r = nextTemp();
  if (lt == "i1") {
    emitLine("  " + r + " = call ptr @_tl_box_bool(i1 " + v.reg + ")");
  } else {
    emitLine("  " + r + " = call ptr @_tl_box_double(double " + v.reg + ")");
  }
  return r;
}

function unboxToType(ptrReg: string, targetTy: string): ValRes {
  let lt = llvmTypeOf(targetTy);
  if (lt == "ptr") {
    return { typ: targetTy, reg: ptrReg };
  }
  let r = nextTemp();
  if (lt == "i1") {
    emitLine("  " + r + " = call i1 @_tl_unbox_bool(ptr " + ptrReg + ")");
    return { typ: "boolean", reg: r };
  }
  emitLine("  " + r + " = call double @_tl_unbox_double(ptr " + ptrReg + ")");
  return { typ: "number", reg: r };
}

function coerceValue(v: ValRes, targetTy: string): ValRes {
  if (targetTy == "unknown" || targetTy == v.typ) {
    return v;
  }
  let curLt = llvmTypeOf(v.typ);
  let dstLt = llvmTypeOf(targetTy);
  if (curLt == dstLt) {
    return { typ: targetTy, reg: v.reg };
  }
  if (dstLt == "ptr") {
    return { typ: targetTy, reg: boxValue(v) };
  }
  if (curLt == "ptr") {
    return unboxToType(v.reg, targetTy);
  }
  return v;
}

function toStringReg(v: ValRes): string {
  if (v.typ == "string") {
    return v.reg;
  }
  if (v.typ == "boolean") {
    let r = nextTemp();
    emitLine("  " + r + " = call ptr @_tl_bool_to_string(i1 " + v.reg + ")");
    return r;
  }
  if (llvmTypeOf(v.typ) == "double") {
    let r = nextTemp();
    emitLine("  " + r + " = call ptr @to_string(double " + v.reg + ")");
    return r;
  }
  let r = nextTemp();
  emitLine("  " + r + " = call ptr @_tl_any_to_string(ptr " + v.reg + ")");
  return r;
}

function syncToStatementEnd(): void {
  while (peek().kind != "eof") {
    let t = peek();
    if (t.kind == "op" && (t.text == ";" || t.text == "}")) {
      if (t.text == ";") { gPos = gPos + 1; }
      return;
    }
    if (t.kind == "kw" && (t.text == "let" || t.text == "function" || t.text == "if" || t.text == "while" || t.text == "return" || t.text == "type")) {
      return;
    }
    gPos = gPos + 1;
  }
}

// Parse type annotation syntax without advancing into value expressions
function parseTypeAnnotation(): string {
  let t = peek();
  if (t.kind == "op" && t.text == "{") {
    let mut depth = 1;
    gPos = gPos + 1;
    while (peek().kind != "eof" && depth > 0) {
      let cur = advance();
      if (cur.kind == "op" && cur.text == "{") { depth = depth + 1; }
      else if (cur.kind == "op" && cur.text == "}") { depth = depth - 1; }
    }
    let mut baseRec = "record";
    while (matchOp("[")) {
      matchOp("]");
      baseRec = baseRec + "[]";
    }
    return baseRec;
  }
  if (t.kind == "id" || t.kind == "kw") {
    let mut base = normalizeScalarType(t.text);
    gPos = gPos + 1;
    while (matchOp("[")) {
      matchOp("]");
      base = base + "[]";
    }
    return base;
  }
  addError(t, "parse", "Expected type name");
  return "unknown";
}

function parseTypeAnnotationAt(idxRef: number): { typ: string, nextIdx: number } {
  let mut idx = idxRef;
  if (idx >= Array.len(gTokens)) { return { typ: "unknown", nextIdx: idx }; }
  let t = gTokens[idx];
  if (t.kind == "op" && t.text == "{") {
    let mut depth = 1;
    idx = idx + 1;
    while (idx < Array.len(gTokens) && depth > 0) {
      let cur = gTokens[idx];
      idx = idx + 1;
      if (cur.kind == "op" && cur.text == "{") { depth = depth + 1; }
      else if (cur.kind == "op" && cur.text == "}") { depth = depth - 1; }
    }
    let mut baseRec = "record";
    while (idx + 1 < Array.len(gTokens) && gTokens[idx].kind == "op" && gTokens[idx].text == "[" && gTokens[idx + 1].text == "]") {
      idx = idx + 2;
      baseRec = baseRec + "[]";
    }
    return { typ: baseRec, nextIdx: idx };
  }
  if (t.kind == "id" || t.kind == "kw") {
    let mut base = normalizeScalarType(t.text);
    idx = idx + 1;
    while (idx + 1 < Array.len(gTokens) && gTokens[idx].kind == "op" && gTokens[idx].text == "[" && gTokens[idx + 1].text == "]") {
      idx = idx + 2;
      base = base + "[]";
    }
    return { typ: base, nextIdx: idx };
  }
  return { typ: "unknown", nextIdx: idx };
}

// ============================================================================
// Pre-Scan Top-Level Type Aliases & Function Signatures (enables recursion)
// ============================================================================

function preScanTopLevelDeclarations(): void {
  let mut idx = 0;
  let mut braceDepth = 0;
  let total = Array.len(gTokens);

  while (idx < total) {
    let t = gTokens[idx];
    if (t.kind == "op" && t.text == "{") {
      braceDepth = braceDepth + 1;
      idx = idx + 1;
      continue;
    }
    if (t.kind == "op" && t.text == "}") {
      if (braceDepth > 0) { braceDepth = braceDepth - 1; }
      idx = idx + 1;
      continue;
    }

    if (braceDepth == 0 && t.kind == "kw" && t.text == "type") {
      idx = idx + 1;
      if (idx < total && gTokens[idx].kind == "id") {
        let typeName = gTokens[idx].text;
        gTypeNames = Array.push(gTypeNames, typeName);
        idx = idx + 1;
        if (idx < total && gTokens[idx].kind == "op" && gTokens[idx].text == "=") {
          idx = idx + 1;
          if (idx < total && gTokens[idx].kind == "op" && gTokens[idx].text == "{") {
            idx = idx + 1;
            let mut slot = 0;
            while (idx < total && !(gTokens[idx].kind == "op" && gTokens[idx].text == "}")) {
              if (gTokens[idx].kind == "kw" && gTokens[idx].text == "mut") {
                idx = idx + 1;
              }
              if (idx < total && gTokens[idx].kind == "id") {
                let fname = gTokens[idx].text;
                idx = idx + 1;
                let mut fty = "any";
                if (idx < total && gTokens[idx].kind == "op" && gTokens[idx].text == ":") {
                  idx = idx + 1;
                  let parsed = parseTypeAnnotationAt(idx);
                  fty = parsed.typ;
                  idx = parsed.nextIdx;
                }
                gTypeFields = Array.push(gTypeFields, {
                  typeName: typeName,
                  fieldName: fname,
                  fieldType: fty,
                  slotIdx: slot,
                });
                slot = slot + 1;
                if (idx < total && gTokens[idx].kind == "op" && gTokens[idx].text == ",") {
                  idx = idx + 1;
                }
              } else {
                idx = idx + 1;
              }
            }
          }
        }
      }
      continue;
    }

    if (braceDepth == 0 && t.kind == "kw" && t.text == "function") {
      idx = idx + 1;
      if (idx < total && gTokens[idx].kind == "id") {
        let fnName = gTokens[idx].text;
        idx = idx + 1;
        let mut arity = 0;
        if (idx < total && gTokens[idx].kind == "op" && gTokens[idx].text == "(") {
          idx = idx + 1;
          while (idx < total && !(gTokens[idx].kind == "op" && gTokens[idx].text == ")")) {
            if (gTokens[idx].kind == "id") {
              idx = idx + 1;
              let mut pty = "unknown";
              if (idx < total && gTokens[idx].kind == "op" && gTokens[idx].text == ":") {
                idx = idx + 1;
                let parsedP = parseTypeAnnotationAt(idx);
                pty = parsedP.typ;
                idx = parsedP.nextIdx;
              }
              gFnParams = Array.push(gFnParams, {
                fnName: fnName,
                paramIdx: arity,
                paramType: pty,
              });
              arity = arity + 1;
              if (idx < total && gTokens[idx].kind == "op" && gTokens[idx].text == ",") {
                idx = idx + 1;
              }
            } else {
              idx = idx + 1;
            }
          }
          if (idx < total && gTokens[idx].kind == "op" && gTokens[idx].text == ")") {
            idx = idx + 1;
          }
        }
        let mut retTy = "void";
        if (idx < total && gTokens[idx].kind == "op" && gTokens[idx].text == ":") {
          idx = idx + 1;
          let parsedR = parseTypeAnnotationAt(idx);
          retTy = parsedR.typ;
          idx = parsedR.nextIdx;
        }
        gSyms = Array.push(gSyms, {
          name: fnName,
          typ: retTy,
          isMut: false,
          isFunc: true,
          isGlobal: true,
          arity: arity,
          scope: 0,
          slot: "@" + fnName,
        });
      }
      continue;
    }

    idx = idx + 1;
  }
}

// ============================================================================
// Expression Parser & IR Emitter (with ternary, postfix, arrays, records)
// ============================================================================

function parseBuiltinModuleCall(modName: string, methodName: string, args: ValRes[]): ValRes {
  if (modName == "String" && methodName == "len" && Array.len(args) >= 1) {
    let r = nextTemp();
    emitLine("  " + r + " = call double @len(ptr " + args[0].reg + ")");
    return { typ: "number", reg: r };
  }
  if (modName == "String" && methodName == "substring" && Array.len(args) >= 3) {
    let r = nextTemp();
    emitLine("  " + r + " = call ptr @String_substring(ptr " + args[0].reg + ", double " + args[1].reg + ", double " + args[2].reg + ")");
    return { typ: "string", reg: r };
  }
  if (modName == "String" && methodName == "contains" && Array.len(args) >= 2) {
    let r = nextTemp();
    emitLine("  " + r + " = call i1 @String_contains(ptr " + args[0].reg + ", ptr " + args[1].reg + ")");
    return { typ: "boolean", reg: r };
  }
  if (modName == "Array" && methodName == "len" && Array.len(args) >= 1) {
    let r = nextTemp();
    emitLine("  " + r + " = call double @len(ptr " + args[0].reg + ")");
    return { typ: "number", reg: r };
  }
  if (modName == "Array" && methodName == "push" && Array.len(args) >= 2) {
    let arrTy = args[0].typ;
    if (arrTy == "number[]") {
      let r = nextTemp();
      let d = coerceValue(args[1], "number");
      emitLine("  " + r + " = call ptr @_tl_num_array_push(ptr " + args[0].reg + ", double " + d.reg + ")");
      return { typ: "number[]", reg: r };
    }
    let elemPtr = boxValue(args[1]);
    let r = nextTemp();
    emitLine("  " + r + " = call ptr @_tl_array_push(ptr " + args[0].reg + ", ptr " + elemPtr + ")");
    return { typ: arrTy, reg: r };
  }
  if (modName == "FS" && methodName == "readFile" && Array.len(args) >= 1) {
    let r = nextTemp();
    emitLine("  " + r + " = call ptr @FS_readFile(ptr " + args[0].reg + ")");
    return { typ: "string", reg: r };
  }
  if (modName == "FS" && methodName == "writeFile" && Array.len(args) >= 2) {
    emitLine("  call void @FS_writeFile(ptr " + args[0].reg + ", ptr " + args[1].reg + ")");
    return { typ: "void", reg: "0.0" };
  }
  if (modName == "OS" && methodName == "args") {
    let r = nextTemp();
    emitLine("  " + r + " = call ptr @OS_args()");
    return { typ: "string[]", reg: r };
  }
  if (modName == "OS" && methodName == "exit" && Array.len(args) >= 1) {
    emitLine("  call void @OS_exit(double " + args[0].reg + ")");
    return { typ: "void", reg: "0.0" };
  }
  return { typ: "unknown", reg: "0.0" };
}

function emitPrint(arg: ValRes): void {
  if (arg.typ == "boolean") {
    let sel = nextTemp();
    emitLine("  " + sel + " = select i1 " + arg.reg + ", ptr @.str_true, ptr @.str_false");
    if (gTarget == "wasm-js") {
      emitLine("  call void @_tl_println_str(ptr " + sel + ")");
    } else {
      emitLine("  call i32 (ptr, ...) @printf(ptr @.fmt_str, ptr " + sel + ")");
    }
    return;
  }
  if (arg.typ == "string") {
    if (gTarget == "wasm-js") {
      emitLine("  call void @_tl_println_str(ptr " + arg.reg + ")");
    } else {
      emitLine("  call i32 (ptr, ...) @printf(ptr @.fmt_str, ptr " + arg.reg + ")");
    }
    return;
  }
  if (llvmTypeOf(arg.typ) == "ptr") {
    let strPtr = nextTemp();
    emitLine("  " + strPtr + " = call ptr @_tl_any_to_string(ptr " + arg.reg + ")");
    if (gTarget == "wasm-js") {
      emitLine("  call void @_tl_println_str(ptr " + strPtr + ")");
    } else {
      emitLine("  call i32 (ptr, ...) @printf(ptr @.fmt_str, ptr " + strPtr + ")");
    }
    return;
  }
  if (gTarget == "wasm-js") {
    emitLine("  call void @_tl_println_num(double " + arg.reg + ")");
  } else {
    emitLine("  call i32 (ptr, ...) @printf(ptr @.fmt_num, double " + arg.reg + ")");
  }
}

function parseArrayLiteral(expectedHint: string): ValRes {
  expectOp("[", "parse", "Expected '['");
  let mut elems: ValRes[] = [];
  if (!(peek().kind == "op" && peek().text == "]")) {
    while (true) {
      elems = Array.push(elems, parseTernary("unknown"));
      if (!matchOp(",")) { break; }
      if (peek().kind == "op" && peek().text == "]") { break; }
    }
  }
  expectOp("]", "parse", "Expected ']' to close array literal");

  let count = Array.len(elems);
  let mut isNumArr = expectedHint == "number[]";
  if (!isNumArr && count > 0 && expectedHint == "unknown") {
    let mut allNums = true;
    let mut i = 0;
    while (i < count) {
      if (elems[i].typ != "number") {
        allNums = false;
        break;
      }
      i = i + 1;
    }
    isNumArr = allNums;
  }

  if (isNumArr) {
    let reg = nextTemp();
    if (count == 0) {
      emitLine("  " + reg + " = call ptr @_tl_num_array_empty()");
    } else {
      let mut argStr = "i32 " + to_string(count);
      let mut i = 0;
      while (i < count) {
        let d = coerceValue(elems[i], "number");
        argStr = argStr + ", double " + d.reg;
        i = i + 1;
      }
      emitLine("  " + reg + " = call ptr (i32, ...) @_tl_num_array_new(" + argStr + ")");
    }
    return { typ: "number[]", reg: reg };
  }

  let mut argStr = "i32 " + to_string(count);
  let mut i = 0;
  let elemTy = count > 0 ? elems[0].typ : "any";
  while (i < count) {
    argStr = argStr + ", ptr " + boxValue(elems[i]);
    i = i + 1;
  }
  let arrReg = nextTemp();
  emitLine("  " + arrReg + " = call ptr (i32, ...) @_tl_array_new(" + argStr + ")");
  let resTy = expectedHint != "unknown" ? expectedHint : (elemTy + "[]");
  return { typ: resTy, reg: arrReg };
}

function parseRecordLiteral(expectedHint: string): ValRes {
  expectOp("{", "parse", "Expected '{'");
  let mut keys: string[] = [];
  let mut vals: string[] = [];
  if (!(peek().kind == "op" && peek().text == "}")) {
    while (true) {
      let kTok = peek();
      if (kTok.kind != "id" && kTok.kind != "str") {
        addError(kTok, "parse", "Expected field name in record literal");
        break;
      }
      gPos = gPos + 1;
      expectOp(":", "parse", "Expected ':' after field name");
      let valRes = parseTernary("unknown");
      let boxed = boxValue(valRes);
      keys = Array.push(keys, kTok.text);
      vals = Array.push(vals, boxed);
      if (!matchOp(",")) { break; }
      if (peek().kind == "op" && peek().text == "}") { break; }
    }
  }
  expectOp("}", "parse", "Expected '}' to close record literal");

  let count = Array.len(keys);
  let recReg = nextTemp();
  if (count == 0) {
    emitLine("  " + recReg + " = call ptr @_tl_record_new()");
  } else {
    let mut argStr = "i32 " + to_string(count);
    let mut i = 0;
    while (i < count) {
      let kGlob = internString(keys[i]);
      argStr = argStr + ", ptr " + kGlob + ", ptr " + vals[i];
      i = i + 1;
    }
    emitLine("  " + recReg + " = call ptr (i32, ...) @_tl_record_new_static(" + argStr + ")");
  }
  let resTy = expectedHint != "unknown" ? expectedHint : "record";
  return { typ: resTy, reg: recReg };
}

function parsePrimary(expectedHint: string): ValRes {
  let t = peek();
  if (t.kind == "num") {
    gPos = gPos + 1;
    return { typ: "number", reg: formatDoubleConst(t.text) };
  }
  if (t.kind == "str") {
    gPos = gPos + 1;
    return { typ: "string", reg: internString(t.text) };
  }
  if (t.kind == "kw" && (t.text == "true" || t.text == "false")) {
    gPos = gPos + 1;
    return { typ: "boolean", reg: t.text == "true" ? "true" : "false" };
  }
  if (t.kind == "kw" && t.text == "null") {
    gPos = gPos + 1;
    return { typ: "any", reg: "null" };
  }
  if (t.kind == "op" && t.text == "[") {
    return parseArrayLiteral(expectedHint);
  }
  if (t.kind == "op" && t.text == "{") {
    return parseRecordLiteral(expectedHint);
  }
  if (t.kind == "op" && t.text == "(") {
    gPos = gPos + 1;
    let inner = parseTernary(expectedHint);
    expectOp(")", "parse", "Expected ')' to close parenthesized expression");
    return inner;
  }

  if (t.kind == "id") {
    // Module-qualified static helper call: String.*, Array.*, FS.*, OS.*
    if (
      (t.text == "String" || t.text == "Array" || t.text == "FS" || t.text == "OS") &&
      peekAt(1).kind == "op" && peekAt(1).text == "." &&
      peekAt(2).kind == "id" &&
      peekAt(3).kind == "op" && peekAt(3).text == "("
    ) {
      let modName = t.text;
      let methodName = peekAt(2).text;
      gPos = gPos + 4;
      let mut args: ValRes[] = [];
      if (!(peek().kind == "op" && peek().text == ")")) {
        while (true) {
          args = Array.push(args, parseTernary("unknown"));
          if (!matchOp(",")) { break; }
        }
      }
      expectOp(")", "parse", "Expected ')' after " + modName + "." + methodName + " arguments");
      return parseBuiltinModuleCall(modName, methodName, args);
    }

    gPos = gPos + 1;

    // Function call
    if (matchOp("(")) {
      let mut args: ValRes[] = [];
      if (!(peek().kind == "op" && peek().text == ")")) {
        let mut argIdx = 0;
        while (true) {
          let paramHint = lookupFnParamType(t.text, argIdx);
          args = Array.push(args, parseTernary(paramHint));
          argIdx = argIdx + 1;
          if (!matchOp(",")) { break; }
        }
      }
      expectOp(")", "parse", "Expected ')' after function arguments");

      if (t.text == "println" && Array.len(args) >= 1) {
        emitPrint(args[0]);
        return { typ: "void", reg: "0.0" };
      }
      if (t.text == "to_string" && Array.len(args) >= 1) {
        return { typ: "string", reg: toStringReg(args[0]) };
      }
      if (t.text == "char_code" && Array.len(args) >= 2) {
        let r = nextTemp();
        emitLine("  " + r + " = call double @String_charCodeAt(ptr " + args[0].reg + ", double " + args[1].reg + ")");
        return { typ: "number", reg: r };
      }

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

      let mut callArgSig = "";
      let mut ci = 0;
      while (ci < Array.len(args)) {
        if (ci > 0) { callArgSig = callArgSig + ", "; }
        let pTy = lookupFnParamType(t.text, ci);
        let targetParamTy = pTy == "unknown" ? args[ci].typ : pTy;
        let coerced = coerceValue(args[ci], targetParamTy);
        let aTy = targetParamTy == "unknown" ? "number" : targetParamTy;
        callArgSig = callArgSig + llvmTypeOf(aTy) + " " + coerced.reg;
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
    gPos = gPos + 1;
  }
  return { typ: "unknown", reg: "0.0" };
}

function parsePostfix(expectedHint: string): ValRes {
  let mut cur = parsePrimary(expectedHint);
  while (true) {
    if (matchOp(".")) {
      let fTok = peek();
      if (fTok.kind != "id") {
        addError(fTok, "parse", "Expected field or property name after '.'");
        return cur;
      }
      gPos = gPos + 1;

      if ((fTok.text == "length" || fTok.text == "len") && (isArrayType(cur.typ) || cur.typ == "string")) {
        let r = nextTemp();
        emitLine("  " + r + " = call double @len(ptr " + cur.reg + ")");
        cur = { typ: "number", reg: r };
        continue;
      }

      if (fTok.text == "push" && isArrayType(cur.typ) && matchOp("(")) {
        let elemVal = parseTernary("unknown");
        expectOp(")", "parse", "Expected ')' after push argument");
        if (cur.typ == "number[]") {
          let d = coerceValue(elemVal, "number");
          let r = nextTemp();
          emitLine("  " + r + " = call ptr @_tl_num_array_push(ptr " + cur.reg + ", double " + d.reg + ")");
          cur = { typ: "number[]", reg: r };
        } else {
          let b = boxValue(elemVal);
          let r = nextTemp();
          emitLine("  " + r + " = call ptr @_tl_array_push(ptr " + cur.reg + ", ptr " + b + ")");
          cur = { typ: cur.typ, reg: r };
        }
        continue;
      }

      let keyGlob = internString(fTok.text);
      let tf = lookupRecordField(cur.typ, fTok.text);
      let rawPtr = nextTemp();
      if (tf.slotIdx >= 0) {
        emitLine("  " + rawPtr + " = call ptr @_tl_record_get_slot(ptr " + cur.reg + ", i32 " + to_string(tf.slotIdx) + ", ptr " + keyGlob + ")");
        if (tf.fieldType != "unknown" && tf.fieldType != "any") {
          cur = unboxToType(rawPtr, tf.fieldType);
        } else {
          cur = { typ: "any", reg: rawPtr };
        }
      } else {
        emitLine("  " + rawPtr + " = call ptr @_tl_record_get(ptr " + cur.reg + ", ptr " + keyGlob + ")");
        cur = { typ: "any", reg: rawPtr };
      }
      continue;
    }

    if (matchOp("[")) {
      let idx = parseTernary("number");
      expectOp("]", "parse", "Expected ']' after index");
      if (cur.typ == "number[]") {
        let dIdx = coerceValue(idx, "number");
        let r = nextTemp();
        emitLine("  " + r + " = call double @_tl_num_array_get(ptr " + cur.reg + ", double " + dIdx.reg + ")");
        cur = { typ: "number", reg: r };
      } else {
        let idxBox = boxValue(idx);
        let rawPtr = nextTemp();
        emitLine("  " + rawPtr + " = call ptr @_tl_index_get(ptr " + cur.reg + ", ptr " + idxBox + ")");
        if (isArrayType(cur.typ)) {
          let elemTy = arrayElementType(cur.typ);
          cur = unboxToType(rawPtr, elemTy);
        } else if (cur.typ == "string") {
          cur = { typ: "string", reg: rawPtr };
        } else {
          cur = { typ: "any", reg: rawPtr };
        }
      }
      continue;
    }

    break;
  }
  return cur;
}

function parseUnary(): ValRes {
  let t = peek();
  if (t.kind == "op" && t.text == "-") {
    gPos = gPos + 1;
    gExpectedHint = "unknown";
    let inner = parseUnary();
    if (!typesCompatible("number", inner.typ)) {
      addError(t, "type", "Unary '-' requires a number, got " + inner.typ);
      return { typ: "unknown", reg: "0.0" };
    }
    let numVal = coerceValue(inner, "number");
    let r = nextTemp();
    emitLine("  " + r + " = fsub double 0.0, " + numVal.reg);
    return { typ: "number", reg: r };
  }
  if (t.kind == "op" && t.text == "!") {
    gPos = gPos + 1;
    gExpectedHint = "unknown";
    let inner = parseUnary();
    if (!typesCompatible("boolean", inner.typ)) {
      addError(t, "type", "Unary '!' requires a boolean, got " + inner.typ);
      return { typ: "unknown", reg: "false" };
    }
    let bVal = coerceValue(inner, "boolean");
    let r = nextTemp();
    emitLine("  " + r + " = xor i1 " + bVal.reg + ", true");
    return { typ: "boolean", reg: r };
  }
  let hint = gExpectedHint;
  gExpectedHint = "unknown";
  return parsePostfix(hint);
}

function parseMul(): ValRes {
  let mut left = parseUnary();
  while (peek().kind == "op" && (peek().text == "*" || peek().text == "/" || peek().text == "%")) {
    let opTok = advance();
    let right = parseUnary();
    if (!typesCompatible("number", left.typ) || !typesCompatible("number", right.typ)) {
      addError(opTok, "type", "Operator '" + opTok.text + "' requires numbers, got " + left.typ + " and " + right.typ);
      left = { typ: "unknown", reg: "0.0" };
      continue;
    }
    let lNum = coerceValue(left, "number");
    let rNum = coerceValue(right, "number");
    let r = nextTemp();
    let instr = opTok.text == "*" ? "fmul" : (opTok.text == "/" ? "fdiv" : "frem");
    emitLine("  " + r + " = " + instr + " double " + lNum.reg + ", " + rNum.reg);
    left = { typ: "number", reg: r };
  }
  return left;
}

function parseAdd(): ValRes {
  let mut left = parseMul();
  while (peek().kind == "op" && (peek().text == "+" || peek().text == "-")) {
    let opTok = advance();
    let right = parseMul();
    if (opTok.text == "+" && (left.typ == "string" || right.typ == "string")) {
      let lStr = toStringReg(left);
      let rStr = toStringReg(right);
      let cReg = nextTemp();
      emitLine("  " + cReg + " = call ptr @String_concat(ptr " + lStr + ", ptr " + rStr + ")");
      left = { typ: "string", reg: cReg };
      continue;
    }
    if (!typesCompatible("number", left.typ) || !typesCompatible("number", right.typ)) {
      addError(opTok, "type", "Operator '" + opTok.text + "' requires numbers, got " + left.typ + " and " + right.typ);
      left = { typ: "unknown", reg: "0.0" };
      continue;
    }
    let lNum = coerceValue(left, "number");
    let rNum = coerceValue(right, "number");
    let r = nextTemp();
    let instr = opTok.text == "+" ? "fadd" : "fsub";
    emitLine("  " + r + " = " + instr + " double " + lNum.reg + ", " + rNum.reg);
    left = { typ: "number", reg: r };
  }
  return left;
}

function parseCmp(): ValRes {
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
    let lNum = coerceValue(left, "number");
    let rNum = coerceValue(right, "number");
    let r = nextTemp();
    let pred = opTok.text == "<" ? "olt" : (opTok.text == "<=" ? "ole" : (opTok.text == ">" ? "ogt" : "oge"));
    emitLine("  " + r + " = fcmp " + pred + " double " + lNum.reg + ", " + rNum.reg);
    left = { typ: "boolean", reg: r };
  }
  return left;
}

function parseEq(): ValRes {
  let mut left = parseCmp();
  while (peek().kind == "op" && (peek().text == "==" || peek().text == "!=")) {
    let opTok = advance();
    let right = parseCmp();
    if (!typesCompatible(left.typ, right.typ)) {
      addError(opTok, "type", "Cannot compare " + left.typ + " with " + right.typ);
      left = { typ: "boolean", reg: "false" };
      continue;
    }
    if (left.typ == "boolean" && right.typ == "boolean") {
      let r = nextTemp();
      let pred = opTok.text == "==" ? "eq" : "ne";
      emitLine("  " + r + " = icmp " + pred + " i1 " + left.reg + ", " + right.reg);
      left = { typ: "boolean", reg: r };
    } else if (llvmTypeOf(left.typ) == "double" && llvmTypeOf(right.typ) == "double") {
      let r = nextTemp();
      let pred = opTok.text == "==" ? "oeq" : "one";
      emitLine("  " + r + " = fcmp " + pred + " double " + left.reg + ", " + right.reg);
      left = { typ: "boolean", reg: r };
    } else {
      let lPtr = boxValue(left);
      let rPtr = boxValue(right);
      let eqReg = nextTemp();
      emitLine("  " + eqReg + " = call i1 @_tl_eq_any(ptr " + lPtr + ", ptr " + rPtr + ")");
      if (opTok.text == "!=") {
        let neReg = nextTemp();
        emitLine("  " + neReg + " = xor i1 " + eqReg + ", true");
        left = { typ: "boolean", reg: neReg };
      } else {
        left = { typ: "boolean", reg: eqReg };
      }
    }
  }
  return left;
}

function parseAnd(): ValRes {
  let mut left = parseEq();
  while (peek().kind == "op" && peek().text == "&&") {
    let opTok = advance();
    if (!typesCompatible("boolean", left.typ)) {
      addError(opTok, "type", "Operator '&&' requires booleans, got " + left.typ);
    }
    let lBool = coerceValue(left, "boolean");
    let startBlk = gCurrentBlock;
    let rhsLbl = nextLabel("and_rhs");
    let doneLbl = nextLabel("and_done");
    emitTerminator("  br i1 " + lBool.reg + ", label %" + rhsLbl + ", label %" + doneLbl);
    emitLabel(rhsLbl);
    let right = parseEq();
    if (!typesCompatible("boolean", right.typ)) {
      addError(opTok, "type", "Operator '&&' requires booleans, got " + right.typ);
    }
    let rBool = coerceValue(right, "boolean");
    let rhsEndBlk = gCurrentBlock;
    emitTerminator("  br label %" + doneLbl);
    emitLabel(doneLbl);
    let phiReg = nextTemp();
    emitLine("  " + phiReg + " = phi i1 [ false, %" + startBlk + " ], [ " + rBool.reg + ", %" + rhsEndBlk + " ]");
    left = { typ: "boolean", reg: phiReg };
  }
  return left;
}

function parseOr(): ValRes {
  let mut left = parseAnd();
  while (peek().kind == "op" && peek().text == "||") {
    let opTok = advance();
    if (!typesCompatible("boolean", left.typ)) {
      addError(opTok, "type", "Operator '||' requires booleans, got " + left.typ);
    }
    let lBool = coerceValue(left, "boolean");
    let startBlk = gCurrentBlock;
    let rhsLbl = nextLabel("or_rhs");
    let doneLbl = nextLabel("or_done");
    emitTerminator("  br i1 " + lBool.reg + ", label %" + doneLbl + ", label %" + rhsLbl);
    emitLabel(rhsLbl);
    let right = parseAnd();
    if (!typesCompatible("boolean", right.typ)) {
      addError(opTok, "type", "Operator '||' requires booleans, got " + right.typ);
    }
    let rBool = coerceValue(right, "boolean");
    let rhsEndBlk = gCurrentBlock;
    emitTerminator("  br label %" + doneLbl);
    emitLabel(doneLbl);
    let phiReg = nextTemp();
    emitLine("  " + phiReg + " = phi i1 [ true, %" + startBlk + " ], [ " + rBool.reg + ", %" + rhsEndBlk + " ]");
    left = { typ: "boolean", reg: phiReg };
  }
  return left;
}

function parseTernary(expectedHint: string): ValRes {
  let prevHint = gExpectedHint;
  gExpectedHint = expectedHint;
  let cond = parseOr();
  gExpectedHint = prevHint;
  if (!matchOp("?")) {
    if (expectedHint != "unknown" && isArrayType(expectedHint) && cond.typ == "any[]") {
      return { typ: expectedHint, reg: cond.reg };
    }
    return cond;
  }
  let cBool = coerceValue(cond, "boolean");
  let thenLbl = nextLabel("tern_then");
  let elseLbl = nextLabel("tern_else");
  let mergeLbl = nextLabel("tern_merge");
  emitTerminator("  br i1 " + cBool.reg + ", label %" + thenLbl + ", label %" + elseLbl);

  emitLabel(thenLbl);
  let thenVal = parseTernary(expectedHint);
  let thenEndBlk = gCurrentBlock;
  expectOp(":", "parse", "Expected ':' in ternary expression");

  let mut elseBranchLinesIdx = Array.len(gBodyLines);
  emitTerminator("  br label %" + mergeLbl);

  emitLabel(elseLbl);
  let elseVal = parseTernary(expectedHint);
  let resTy = thenVal.typ != "unknown" ? thenVal.typ : elseVal.typ;
  let elseCoerced = coerceValue(elseVal, resTy);
  let elseEndBlk = gCurrentBlock;
  emitTerminator("  br label %" + mergeLbl);

  emitLabel(mergeLbl);
  let finalLlvm = llvmTypeOf(resTy);
  if (llvmTypeOf(thenVal.typ) != finalLlvm) {
    let coercedThen = coerceValue(thenVal, resTy);
    let phiReg = nextTemp();
    emitLine("  " + phiReg + " = phi " + finalLlvm + " [ " + coercedThen.reg + ", %" + thenEndBlk + " ], [ " + elseCoerced.reg + ", %" + elseEndBlk + " ]");
    let _unused = elseBranchLinesIdx;
    return { typ: resTy, reg: phiReg };
  }
  let phiReg = nextTemp();
  emitLine("  " + phiReg + " = phi " + finalLlvm + " [ " + thenVal.reg + ", %" + thenEndBlk + " ], [ " + elseCoerced.reg + ", %" + elseEndBlk + " ]");
  return { typ: resTy, reg: phiReg };
}

// ============================================================================
// Statement Parser & IR Emitter
// ============================================================================

function parseBlock(): void {
  if (!expectOp("{", "parse", "Expected '{' to start block")) {
    return;
  }
  gScopeDepth = gScopeDepth + 1;
  let myDepth = gScopeDepth;
  while (peek().kind != "eof" && !(peek().kind == "op" && peek().text == "}")) {
    parseStatement();
  }
  expectOp("}", "parse", "Expected '}' to close block");
  popScope(myDepth);
  gScopeDepth = gScopeDepth - 1;
}

function parseStatement(): void {
  let t = peek();
  if (t.kind == "eof") { return; }
  if (matchOp(";")) { return; }

  gStmtCount = gStmtCount + 1;

  // type Name = { ... };
  if (matchKw("type")) {
    while (peek().kind != "eof" && !(peek().kind == "op" && peek().text == ";") && !(peek().kind == "op" && peek().text == "}")) {
      gPos = gPos + 1;
    }
    if (matchOp("}")) {
      matchOp(";");
    } else {
      matchOp(";");
    }
    return;
  }

  // let [mut] name [: Type] = expr;  OR  const name [: Type] = expr;
  if (matchKw("let") || matchKw("const")) {
    let isConst = t.text == "const";
    let isMut = !isConst && matchKw("mut");
    let nameTok = peek();
    if (nameTok.kind != "id") {
      addError(nameTok, "parse", "Expected variable name after 'let'");
      syncToStatementEnd();
      return;
    }
    gPos = gPos + 1;

    let mut annotType = "unknown";
    if (matchOp(":")) {
      annotType = parseTypeAnnotation();
    }

    if (!expectOp("=", "parse", "Expected '=' in variable declaration")) {
      syncToStatementEnd();
      return;
    }

    let init = parseTernary(annotType);
    if (annotType != "unknown" && !typesCompatible(annotType, init.typ)) {
      addError(nameTok, "type", "Cannot assign " + init.typ + " to '" + nameTok.text + "' of type " + annotType);
    }
    if (hasInCurrentScope(nameTok.text)) {
      addError(nameTok, "type", "Duplicate binding '" + nameTok.text + "' in the same scope");
    }

    let finalTy = annotType != "unknown" ? annotType : (init.typ == "unknown" ? "number" : init.typ);
    let llvmTy = llvmTypeOf(finalTy);
    let coercedInit = coerceValue(init, finalTy);
    gAllocaId = gAllocaId + 1;
    let isGlobal = gScopeDepth == 0 && gCurrentFnRetTy == "none";
    let slot = isGlobal
      ? "@tl_g_" + nameTok.text + "_" + to_string(gAllocaId)
      : "%var_" + nameTok.text + "_" + to_string(gAllocaId);

    if (isGlobal) {
      emitGlobalVar(slot, llvmTy, zeroReg(finalTy));
    } else {
      emitAlloca(slot, llvmTy);
    }
    if (typesCompatible(finalTy, init.typ)) {
      emitLine("  store " + llvmTy + " " + coercedInit.reg + ", ptr " + slot);
    }

    gSyms = Array.push(gSyms, {
      name: nameTok.text,
      typ: finalTy,
      isMut: isMut,
      isFunc: false,
      isGlobal: isGlobal,
      arity: -1,
      scope: gScopeDepth,
      slot: slot,
    });
    matchOp(";");
    return;
  }

  // function name(p1: ty, ...) [: retTy] { ... }
  if (matchKw("function")) {
    gFuncCount = gFuncCount + 1;
    let fnTok = peek();
    if (fnTok.kind != "id") {
      addError(fnTok, "parse", "Expected function name after 'function'");
      syncToStatementEnd();
      return;
    }
    gPos = gPos + 1;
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
        gPos = gPos + 1;
        let mut pTy = "unknown";
        if (matchOp(":")) {
          pTy = parseTypeAnnotation();
        }
        paramNames = Array.push(paramNames, pTok.text);
        paramTypes = Array.push(paramTypes, pTy);
        if (!matchOp(",")) { break; }
      }
    }
    expectOp(")", "parse", "Expected ')' after parameter list");

    let mut retTy = "void";
    if (matchOp(":")) {
      retTy = parseTypeAnnotation();
    }

    if (gScopeDepth > 0 || lookupSym(fnTok.text).typ == "missing") {
      gSyms = Array.push(gSyms, {
        name: fnTok.text,
        typ: retTy,
        isMut: false,
        isFunc: true,
        isGlobal: gScopeDepth == 0,
        arity: Array.len(paramNames),
        scope: gScopeDepth,
        slot: "@" + fnTok.text,
      });
    }

    let savedAllocas = gEntryAllocas;
    let savedBody = gBodyLines;
    let savedFnRetTy = gCurrentFnRetTy;
    let savedFnScopeDepth = gCurrentFnScopeDepth;
    let savedBlock = gCurrentBlock;
    let savedTerm = gBlockTerminated;

    gEntryAllocas = [];
    gBodyLines = [];
    gCurrentFnRetTy = retTy;
    gCurrentBlock = "entry";
    gBlockTerminated = false;

    gScopeDepth = gScopeDepth + 1;
    let fnDepth = gScopeDepth;
    gCurrentFnScopeDepth = fnDepth;

    let mut pi = 0;
    while (pi < Array.len(paramNames)) {
      let effParamTy = paramTypes[pi] == "unknown" ? "number" : paramTypes[pi];
      let pSlot = "%arg_" + paramNames[pi] + "_" + to_string(pi);
      let pLlvmTy = llvmTypeOf(effParamTy);
      emitAlloca(pSlot, pLlvmTy);
      emitLine("  store " + pLlvmTy + " %p" + to_string(pi) + ", ptr " + pSlot);
      gSyms = Array.push(gSyms, {
        name: paramNames[pi],
        typ: effParamTy,
        isMut: false,
        isFunc: false,
        isGlobal: false,
        arity: -1,
        scope: gScopeDepth,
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
    gScopeDepth = gScopeDepth - 1;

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
    while (ai < Array.len(gEntryAllocas)) {
      fnBlock = fnBlock + gEntryAllocas[ai] + "\n";
      ai = ai + 1;
    }
    let mut bi = 0;
    while (bi < Array.len(gBodyLines)) {
      fnBlock = fnBlock + gBodyLines[bi] + "\n";
      bi = bi + 1;
    }
    if (!gBlockTerminated) {
      fnBlock = fnBlock + (retTy == "void" ? "  ret void\n" : "  ret " + llvmRet + " " + zeroReg(retTy) + "\n");
    }
    fnBlock = fnBlock + "}\n";
    gFuncDefs = Array.push(gFuncDefs, fnBlock);

    gEntryAllocas = savedAllocas;
    gBodyLines = savedBody;
    gCurrentFnRetTy = savedFnRetTy;
    gCurrentFnScopeDepth = savedFnScopeDepth;
    gCurrentBlock = savedBlock;
    gBlockTerminated = savedTerm;
    return;
  }

  // if (cond) { ... } [else if/else ...]
  if (matchKw("if")) {
    expectOp("(", "parse", "Expected '(' after 'if'");
    let cond = parseTernary("boolean");
    if (!typesCompatible("boolean", cond.typ)) {
      addError(t, "type", "'if' condition must be boolean, got " + cond.typ);
    }
    expectOp(")", "parse", "Expected ')' after 'if' condition");

    let cBool = coerceValue(cond, "boolean");
    let thenLbl = nextLabel("if_then");
    let elseLbl = nextLabel("if_else");
    let endLbl = nextLabel("if_end");
    emitTerminator("  br i1 " + cBool.reg + ", label %" + thenLbl + ", label %" + elseLbl);

    emitLabel(thenLbl);
    parseBlock();
    emitTerminator("  br label %" + endLbl);

    emitLabel(elseLbl);
    if (matchKw("else")) {
      if (peek().kind == "kw" && peek().text == "if") {
        parseStatement();
      } else {
        parseBlock();
      }
    }
    emitTerminator("  br label %" + endLbl);

    emitLabel(endLbl);
    return;
  }

  // while (cond) { ... }
  if (matchKw("while")) {
    expectOp("(", "parse", "Expected '(' after 'while'");
    let condLbl = nextLabel("while_cond");
    let loopLbl = nextLabel("while_body");
    let endLbl = nextLabel("while_end");

    emitTerminator("  br label %" + condLbl);
    emitLabel(condLbl);
    let cond = parseTernary("boolean");
    if (!typesCompatible("boolean", cond.typ)) {
      addError(t, "type", "'while' condition must be boolean, got " + cond.typ);
    }
    expectOp(")", "parse", "Expected ')' after 'while' condition");

    let cBool = coerceValue(cond, "boolean");
    emitTerminator("  br i1 " + cBool.reg + ", label %" + loopLbl + ", label %" + endLbl);

    gLoopCondStack = Array.push(gLoopCondStack, condLbl);
    gLoopEndStack = Array.push(gLoopEndStack, endLbl);

    emitLabel(loopLbl);
    parseBlock();
    emitTerminator("  br label %" + condLbl);

    // Pop loop stacks
    let mut newCond: string[] = [];
    let mut newEnd: string[] = [];
    let mut li = 0;
    while (li < Array.len(gLoopCondStack) - 1) {
      newCond = Array.push(newCond, gLoopCondStack[li]);
      newEnd = Array.push(newEnd, gLoopEndStack[li]);
      li = li + 1;
    }
    gLoopCondStack = newCond;
    gLoopEndStack = newEnd;

    emitLabel(endLbl);
    return;
  }

  // break; / continue;
  if (matchKw("break")) {
    let nLoops = Array.len(gLoopEndStack);
    if (nLoops > 0) {
      emitTerminator("  br label %" + gLoopEndStack[nLoops - 1]);
    } else {
      addError(t, "parse", "'break' outside of loop");
    }
    matchOp(";");
    return;
  }
  if (matchKw("continue")) {
    let nLoops = Array.len(gLoopCondStack);
    if (nLoops > 0) {
      emitTerminator("  br label %" + gLoopCondStack[nLoops - 1]);
    } else {
      addError(t, "parse", "'continue' outside of loop");
    }
    matchOp(";");
    return;
  }

  // return [expr];
  if (matchKw("return")) {
    if (gCurrentFnRetTy == "none") {
      addError(t, "parse", "'return' statement outside of a function");
    }
    if (!(peek().kind == "op" && (peek().text == ";" || peek().text == "}"))) {
      let retVal = parseTernary(gCurrentFnRetTy);
      if (gCurrentFnRetTy != "none" && gCurrentFnRetTy != "void" && !typesCompatible(gCurrentFnRetTy, retVal.typ)) {
        addError(t, "type", "Return type mismatch: expected " + gCurrentFnRetTy + ", got " + retVal.typ);
      }
      if (gCurrentFnRetTy == "void") {
        addError(t, "type", "Void function should not return a value");
      } else if (gCurrentFnRetTy != "none") {
        let coercedRet = coerceValue(retVal, gCurrentFnRetTy);
        let rLlvm = llvmTypeOf(gCurrentFnRetTy == "unknown" ? retVal.typ : gCurrentFnRetTy);
        emitTerminator("  ret " + rLlvm + " " + coercedRet.reg);
      }
    } else if (gCurrentFnRetTy == "void") {
      emitTerminator("  ret void");
    } else if (gCurrentFnRetTy != "none") {
      addError(t, "type", "Expected return value of type " + gCurrentFnRetTy);
    }
    matchOp(";");
    return;
  }

  // Direct variable assignment: id (=|+=|-=|*=|/=) expr;
  if (
    t.kind == "id" &&
    peekAt(1).kind == "op" &&
    (peekAt(1).text == "=" || peekAt(1).text == "+=" || peekAt(1).text == "-=" || peekAt(1).text == "*=" || peekAt(1).text == "/=")
  ) {
    let opText = peekAt(1).text;
    gPos = gPos + 2;
    let sym = lookupSym(t.text);
    let rhs = parseTernary(sym.typ == "missing" ? "unknown" : sym.typ);
    if (sym.typ == "missing") {
      addError(t, "type", "Undefined variable '" + t.text + "'");
    } else if (!sym.isMut) {
      addError(t, "immutable", "Cannot reassign immutable binding '" + t.text + "'");
    } else if (opText == "=") {
      if (!typesCompatible(sym.typ, rhs.typ)) {
        addError(t, "type", "Cannot assign " + rhs.typ + " to '" + t.text + "' of type " + sym.typ);
      } else {
        let cRhs = coerceValue(rhs, sym.typ);
        emitLine("  store " + llvmTypeOf(sym.typ) + " " + cRhs.reg + ", ptr " + sym.slot);
      }
    } else {
      let curReg = nextTemp();
      emitLine("  " + curReg + " = load " + llvmTypeOf(sym.typ) + ", ptr " + sym.slot);
      if (opText == "+=" && sym.typ == "string") {
        let rStr = toStringReg(rhs);
        let cat = nextTemp();
        emitLine("  " + cat + " = call ptr @String_concat(ptr " + curReg + ", ptr " + rStr + ")");
        emitLine("  store ptr " + cat + ", ptr " + sym.slot);
      } else {
        let rNum = coerceValue(rhs, "number");
        let res = nextTemp();
        let instr = opText == "+=" ? "fadd" : (opText == "-=" ? "fsub" : (opText == "*=" ? "fmul" : "fdiv"));
        emitLine("  " + res + " = " + instr + " double " + curReg + ", " + rNum.reg);
        emitLine("  store double " + res + ", ptr " + sym.slot);
      }
    }
    matchOp(";");
    return;
  }

  // Indexed assignment: id[idx] (=|+=|-=) expr;
  if (t.kind == "id" && peekAt(1).kind == "op" && peekAt(1).text == "[") {
    let savedPos = gPos;
    let sym = lookupSym(t.text);
    gPos = gPos + 2;
    let idxExpr = parseTernary("number");
    if (matchOp("]") && peek().kind == "op" && (peek().text == "=" || peek().text == "+=" || peek().text == "-=")) {
      let opTok = advance();
      let rhs = parseTernary("unknown");
      if (sym.typ != "missing") {
        let arrReg = nextTemp();
        emitLine("  " + arrReg + " = load ptr, ptr " + sym.slot);
        if (sym.typ == "number[]") {
          let dIdx = coerceValue(idxExpr, "number");
          let mut dVal = coerceValue(rhs, "number").reg;
          if (opTok.text != "=") {
            let curD = nextTemp();
            emitLine("  " + curD + " = call double @_tl_num_array_get(ptr " + arrReg + ", double " + dIdx.reg + ")");
            let nextD = nextTemp();
            emitLine("  " + nextD + " = " + (opTok.text == "+=" ? "fadd" : "fsub") + " double " + curD + ", " + dVal);
            dVal = nextD;
          }
          emitLine("  call void @_tl_num_array_set(ptr " + arrReg + ", double " + dIdx.reg + ", double " + dVal + ")");
        } else {
          let idxBox = boxValue(idxExpr);
          let valBox = boxValue(rhs);
          emitLine("  call void @_tl_index_set(ptr " + arrReg + ", ptr " + idxBox + ", ptr " + valBox + ")");
        }
      }
      matchOp(";");
      return;
    }
    // Not an indexed assignment: rewind and parse as expression
    gPos = savedPos;
  }

  // Field assignment: id.field (=|+=|-=) expr;
  if (
    t.kind == "id" &&
    peekAt(1).kind == "op" && peekAt(1).text == "." &&
    peekAt(2).kind == "id" &&
    peekAt(3).kind == "op" && (peekAt(3).text == "=" || peekAt(3).text == "+=" || peekAt(3).text == "-=")
  ) {
    let fName = peekAt(2).text;
    let opText = peekAt(3).text;
    gPos = gPos + 4;
    let rhs = parseTernary("unknown");
    let sym = lookupSym(t.text);
    if (sym.typ != "missing") {
      let recReg = nextTemp();
      emitLine("  " + recReg + " = load ptr, ptr " + sym.slot);
      let keyGlob = internString(fName);
      let tf = lookupRecordField(sym.typ, fName);
      let mut storePtr = boxValue(rhs);
      if (opText != "=") {
        let curPtr = nextTemp();
        if (tf.slotIdx >= 0) {
          emitLine("  " + curPtr + " = call ptr @_tl_record_get_slot(ptr " + recReg + ", i32 " + to_string(tf.slotIdx) + ", ptr " + keyGlob + ")");
        } else {
          emitLine("  " + curPtr + " = call ptr @_tl_record_get(ptr " + recReg + ", ptr " + keyGlob + ")");
        }
        let curNum = unboxToType(curPtr, "number");
        let rNum = coerceValue(rhs, "number");
        let resD = nextTemp();
        emitLine("  " + resD + " = " + (opText == "+=" ? "fadd" : "fsub") + " double " + curNum.reg + ", " + rNum.reg);
        storePtr = boxValue({ typ: "number", reg: resD });
      }
      if (tf.slotIdx >= 0) {
        emitLine("  call void @_tl_record_set_slot(ptr " + recReg + ", i32 " + to_string(tf.slotIdx) + ", ptr " + keyGlob + ", ptr " + storePtr + ")");
      } else {
        emitLine("  call void @_tl_record_set(ptr " + recReg + ", ptr " + keyGlob + ", ptr " + storePtr + ")");
      }
    }
    matchOp(";");
    return;
  }

  // Expression statement
  let _expr = parseTernary("unknown");
  matchOp(";");
}

// ============================================================================
// Compiler Driver & Assembler
// ============================================================================

function compileSource(src: string, target: string): {
  diags: Diag[],
  ir: string,
  tokenCount: number,
  stmtCount: number,
  funcCount: number
} {
  gTarget = target;
  let lexRes = tokenize(src);
  gTokens = lexRes.tokens;
  gDiags = lexRes.diags;
  gPos = 0;

  gSyms = [];
  gTypeNames = [];
  gTypeFields = [];
  gFnParams = [];
  gScopeDepth = 0;
  gTempId = 0;
  gLabelId = 0;
  gStrId = 0;
  gAllocaId = 0;
  gStmtCount = 0;
  gFuncCount = 0;
  gCurrentFnRetTy = "none";
  gCurrentFnScopeDepth = -1;
  gCurrentBlock = "entry";
  gBlockTerminated = false;
  gLoopCondStack = [];
  gLoopEndStack = [];

  gGlobals = [];
  gEntryAllocas = [];
  gBodyLines = [];
  gFuncDefs = [];

  // Register built-ins
  gSyms = Array.push(gSyms, { name: "println", typ: "void", isMut: false, isFunc: true, isGlobal: true, arity: 1, scope: 0, slot: "@println" });
  gSyms = Array.push(gSyms, { name: "to_string", typ: "string", isMut: false, isFunc: true, isGlobal: true, arity: 1, scope: 0, slot: "@to_string" });
  gSyms = Array.push(gSyms, { name: "char_code", typ: "number", isMut: false, isFunc: true, isGlobal: true, arity: 2, scope: 0, slot: "@String_charCodeAt" });

  preScanTopLevelDeclarations();

  while (peek().kind != "eof") {
    parseStatement();
  }

  let mut ir = "; Generated by TypeLang Self-Host Pass 7 Bootstrap Compiler\n";
  if (target == "wasm-js") {
    ir = ir + "target datalayout = \"e-m:e-p:32:32-p10:8:8-p20:8:8-i64:64-n32:64-S128-ni:1:10:20\"\n";
    ir = ir + "target triple = \"wasm32-unknown-unknown\"\n";
    ir = ir + "declare ptr @malloc(i32)\n";
    ir = ir + "declare i32 @strlen(ptr)\n";
    ir = ir + "declare void @_tl_println_num(double)\n";
    ir = ir + "declare void @_tl_println_str(ptr)\n";
  } else if (target == "wasm-wasi") {
    ir = ir + "target datalayout = \"e-m:e-p:32:32-p10:8:8-p20:8:8-i64:64-n32:64-S128-ni:1:10:20\"\n";
    ir = ir + "target triple = \"wasm32-wasip1\"\n";
    ir = ir + "declare ptr @malloc(i32)\n";
    ir = ir + "declare i32 @strlen(ptr)\n";
    ir = ir + "declare i32 @printf(ptr, ...)\n";
    ir = ir + "declare void @tl_set_args(i32, ptr)\n";
  } else {
    ir = ir + "declare i32 @printf(ptr, ...)\n";
    ir = ir + "declare void @tl_set_args(i32, ptr)\n";
  }

  ir = ir + "declare ptr @_tl_box_double(double)\n";
  ir = ir + "declare ptr @_tl_box_bool(i1)\n";
  ir = ir + "declare double @_tl_unbox_double(ptr)\n";
  ir = ir + "declare i1 @_tl_unbox_bool(ptr)\n";
  ir = ir + "declare i1 @_tl_eq_any(ptr, ptr)\n";
  ir = ir + "declare ptr @_tl_bool_to_string(i1)\n";
  ir = ir + "declare ptr @_tl_any_to_string(ptr)\n";
  ir = ir + "declare ptr @to_string(double)\n";
  ir = ir + "declare double @len(ptr)\n";
  ir = ir + "declare ptr @String_concat(ptr, ptr)\n";
  ir = ir + "declare ptr @String_substring(ptr, double, double)\n";
  ir = ir + "declare i1 @String_contains(ptr, ptr)\n";
  ir = ir + "declare double @String_charCodeAt(ptr, double)\n";
  ir = ir + "declare ptr @_tl_array_new(i32, ...)\n";
  ir = ir + "declare ptr @_tl_array_push(ptr, ptr)\n";
  ir = ir + "declare ptr @_tl_index_get(ptr, ptr)\n";
  ir = ir + "declare void @_tl_index_set(ptr, ptr, ptr)\n";
  ir = ir + "declare ptr @_tl_num_array_empty()\n";
  ir = ir + "declare ptr @_tl_num_array_new(i32, ...)\n";
  ir = ir + "declare ptr @_tl_num_array_push(ptr, double)\n";
  ir = ir + "declare double @_tl_num_array_get(ptr, double)\n";
  ir = ir + "declare void @_tl_num_array_set(ptr, double, double)\n";
  ir = ir + "declare ptr @_tl_record_new()\n";
  ir = ir + "declare ptr @_tl_record_new_static(i32, ...)\n";
  ir = ir + "declare void @_tl_record_set(ptr, ptr, ptr)\n";
  ir = ir + "declare void @_tl_record_set_slot(ptr, i32, ptr, ptr)\n";
  ir = ir + "declare ptr @_tl_record_get(ptr, ptr)\n";
  ir = ir + "declare ptr @_tl_record_get_slot(ptr, i32, ptr)\n";
  ir = ir + "declare ptr @FS_readFile(ptr)\n";
  ir = ir + "declare void @FS_writeFile(ptr, ptr)\n";
  ir = ir + "declare ptr @OS_args()\n";
  ir = ir + "declare void @OS_exit(double)\n";

  ir = ir + "@.fmt_num = private unnamed_addr constant [4 x i8] c\"%g\\0A\\00\", align 1\n";
  ir = ir + "@.fmt_str = private unnamed_addr constant [4 x i8] c\"%s\\0A\\00\", align 1\n";
  ir = ir + "@.str_true = private unnamed_addr constant [5 x i8] c\"true\\00\", align 1\n";
  ir = ir + "@.str_false = private unnamed_addr constant [6 x i8] c\"false\\00\", align 1\n";

  let mut gi = 0;
  while (gi < Array.len(gGlobals)) {
    ir = ir + gGlobals[gi] + "\n";
    gi = gi + 1;
  }
  ir = ir + "\n";

  let mut fi = 0;
  while (fi < Array.len(gFuncDefs)) {
    ir = ir + gFuncDefs[fi] + "\n";
    fi = fi + 1;
  }

  if (target == "wasm-js") {
    ir = ir + "define i32 @main() {\nentry:\n";
  } else {
    ir = ir + "define i32 @main(i32 %argc, ptr %argv) {\nentry:\n  call void @tl_set_args(i32 %argc, ptr %argv)\n";
  }
  let mut ai = 0;
  while (ai < Array.len(gEntryAllocas)) {
    ir = ir + gEntryAllocas[ai] + "\n";
    ai = ai + 1;
  }
  let mut bi = 0;
  while (bi < Array.len(gBodyLines)) {
    ir = ir + gBodyLines[bi] + "\n";
    bi = bi + 1;
  }
  if (!gBlockTerminated) {
    ir = ir + "  ret i32 0\n";
  }
  ir = ir + "}\n";

  return {
    diags: gDiags,
    ir: ir,
    tokenCount: Array.len(gTokens),
    stmtCount: gStmtCount,
    funcCount: gFuncCount,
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
    "\"engine\":\"typelang-native-pass7\"," +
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
let mut bootstrapMode = false;
let mut versionMode = false;
let mut target = "native";
let mut filePath = "";
let mut outPath = "";

let mut ai = 0;
while (ai < Array.len(argv)) {
  let arg = argv[ai];
  if (arg == "--version" || arg == "-v") { versionMode = true; }
  else if (arg == "--check") { checkMode = true; }
  else if (arg == "--json") { jsonMode = true; }
  else if (arg == "--emit-ir") { emitIrMode = true; }
  else if (arg == "--bootstrap") { bootstrapMode = true; }
  else if (arg == "--target" && ai + 1 < Array.len(argv)) {
    target = argv[ai + 1];
    ai = ai + 1;
  } else if (arg == "-o" && ai + 1 < Array.len(argv)) {
    outPath = argv[ai + 1];
    ai = ai + 1;
  } else if (filePath == "") {
    filePath = arg;
  }
  ai = ai + 1;
}

if (versionMode) {
  println("typelang-bootstrap 0.7.0 (self-hosted pass7)");
} else if (bootstrapMode) {
  let targetSrcPath = filePath == "" ? "selfhost/pass7_bootstrap.tl" : filePath;
  let selfSrc = FS.readFile(targetSrcPath);
  let res = compileSource(selfSrc, target);
  let cleanOk = Array.len(res.diags) == 0 && String.contains(res.ir, "define i32 @main(") && String.contains(res.ir, "@tl_fn_compileSource");
  if (outPath != "") {
    FS.writeFile(outPath, res.ir);
  }
  if (emitIrMode) {
    println(res.ir);
  } else if (jsonMode) {
    println(formatDiagnosticsJson(targetSrcPath, target, res.diags, cleanOk, res.tokenCount, res.stmtCount));
  } else {
    println(
      "pass7:bootstrap=" + to_string(cleanOk) +
      ":tokens=" + to_string(res.tokenCount) +
      ":funcs=" + to_string(res.funcCount) +
      ":stmts=" + to_string(res.stmtCount) +
      ":ir_bytes=" + to_string(String.len(res.ir))
    );
    let mut di = 0;
    while (di < Array.len(res.diags)) {
      let d = res.diags[di];
      println(d.severity + "[" + d.category + "] L" + to_string(d.line) + ":" + to_string(d.col) + " " + d.message);
      di = di + 1;
    }
  }
} else if (filePath == "") {
  let demoSrc = "let mut arr: number[] = [19, 23];\nprintln(arr[0] + arr[1]);\n";
  let res = compileSource(demoSrc, target);
  if (jsonMode) {
    println(formatDiagnosticsJson("<demo>", target, res.diags, Array.len(res.diags) == 0, res.tokenCount, res.stmtCount));
  } else if (emitIrMode) {
    println(res.ir);
  } else {
    println("pass7:ok=" + to_string(Array.len(res.diags) == 0) + ":tokens=" + to_string(res.tokenCount) + ":stmts=" + to_string(res.stmtCount));
    println("pass7:ir_ok=" + to_string(String.contains(res.ir, "define i32 @main(") && String.contains(res.ir, "_tl_num_array_new")));
  }
} else {
  let src = FS.readFile(filePath);
  let res = compileSource(src, target);
  let irOk = Array.len(res.diags) == 0 && String.contains(res.ir, "define i32 @main(");

  if (outPath != "" && emitIrMode) {
    FS.writeFile(outPath, res.ir);
  }

  if (checkMode && jsonMode) {
    println(formatDiagnosticsJson(filePath, target, res.diags, irOk, res.tokenCount, res.stmtCount));
  } else if (jsonMode) {
    println(formatDiagnosticsJson(filePath, target, res.diags, irOk, res.tokenCount, res.stmtCount));
  } else if (emitIrMode) {
    if (outPath == "") {
      println(res.ir);
    }
  } else {
    let dest = outPath != "" ? outPath : "out.pass7.ll";
    FS.writeFile(dest, res.ir);
    println("pass7:ok=" + to_string(irOk) + ":diags=" + to_string(Array.len(res.diags)) + ":tokens=" + to_string(res.tokenCount) + ":stmts=" + to_string(res.stmtCount));
    println("pass7:ir_ok=" + to_string(irOk));
    let mut di = 0;
    while (di < Array.len(res.diags)) {
      let d = res.diags[di];
      println(d.severity + "[" + d.category + "] L" + to_string(d.line) + ":" + to_string(d.col) + " " + d.message);
      di = di + 1;
    }
  }
}
