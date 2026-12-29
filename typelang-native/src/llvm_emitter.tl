// ============================================================================
// typelang-native :: Direct AST -> Opaque-Pointer LLVM IR Emitter
// Compiles checked AstProgram (+ imported modules) directly to LLVM 15+ IR
// targeting runtime/tl_llvm_runtime.c across native, wasm-wasi, and wasm-js.
// ============================================================================
import String;
import Array;
import Map;
import "./ast".{ * };
import "./checker".{ CheckResult, ImportedModule };

type StrConst = {
  id: string,
  value: string,
  byteLen: number,
  escaped: string
};

type CompiledVal = {
  reg: string,
  ty: string,     // "double" | "i1" | "ptr"
  kind: string,   // "number" | "bool" | "string" | "array" | "record" | "adt" | "closure" | "any"
  terminated: boolean
};

type VarBinding = {
  slot: string,
  ty: string,
  kind: string,
  isCell: boolean
};

type FnSig = {
  sym: string,
  origName: string,
  retTy: string,
  retKind: string,
  paramTypes: string[],
  paramKinds: string[]
};

type ExtSig = {
  sym: string,
  cSymbol: string,
  retTy: string,   // "double" | "float" | "i32" | "i64" | "i1" | "ptr" | "void"
  retKind: string,
  paramTypes: string[],
  paramKinds: string[]
};

type PhiEntry = {
  reg: string,
  ty: string,
  kind: string,
  label: string,
  brIdx: number
};

type LoopCtx = {
  breakLabel: string,
  continueLabel: string
};

type EnvFrame = {
  id: number,
  parentId: number,
  vars: Map   // name -> VarBinding
};

type EmitterState = {
  target: string,
  triple: string,
  sizeType: string,
  ptrSize: number,
  strMap: Map,         // str -> StrConst
  mut strList: StrConst[],
  mut strCounter: number,
  mut regCounter: number,
  mut labelCounter: number,
  mut lambdaCounter: number,
  mut curBlock: string,
  mut usedSlots: Map,      // slotName -> boolean
  funcSigs: Map,       // llvmSym -> FnSig
  externSigs: Map,     // llvmSym -> ExtSig
  globalSyms: Map,     // varName -> { globalSym: string, kind: string }
  mut globalList: string[],
  adtCtors: Map,       // ctorName -> { tag: number, arity: number, adtName: string }
  modAliases: Map,     // modAlias -> Map(member -> llvmSym)
  mut helperDecls: string[],
  mut loopStack: LoopCtx[],
  mut curFnRetTy: string,
  mut curFnRetKind: string,
  mut capturedVars: Map,   // name -> boolean
  mut assignedVars: Map,   // name -> boolean
  fnThunks: Map,       // name -> thunkSym
  mut envFrames: EnvFrame[]
};

function makeEmitterState(target: string, triple: string): EmitterState {
  let isWasm = target == "wasm-wasi" || target == "wasm-js";
  return {
    target: target,
    triple: triple,
    sizeType: isWasm ? "i32" : "i64",
    ptrSize: isWasm ? 4 : 8,
    strMap: Map.new(),
    strList: [],
    strCounter: 0,
    regCounter: 1,
    labelCounter: 0,
    lambdaCounter: 0,
    curBlock: "entry",
    usedSlots: Map.new(),
    funcSigs: Map.new(),
    externSigs: Map.new(),
    globalSyms: Map.new(),
    globalList: [],
    adtCtors: Map.new(),
    modAliases: Map.new(),
    helperDecls: [],
    loopStack: [],
    curFnRetTy: "i32",
    curFnRetKind: "number",
    capturedVars: Map.new(),
    assignedVars: Map.new(),
    fnThunks: Map.new(),
    envFrames: [],
  };
}

function allocEnvFrame(st: EmitterState, parentId: number): number {
  let id = Array.len(st.envFrames);
  let mut frames = st.envFrames;
  frames.push({ id: id, parentId: parentId, vars: Map.new() });
  st.envFrames = frames;
  return id;
}

function cloneEnvFrame(st: EmitterState, srcId: number): number {
  let id = Array.len(st.envFrames);
  let copied = Map.new();
  let keys = Map.keys(st.envFrames[srcId].vars);
  let mut i = 0;
  while (i < Array.len(keys)) {
    let k = keys[i];
    let _s = Map.set(copied, k, Map.get(st.envFrames[srcId].vars, k));
    i = i + 1;
  }
  let mut frames = st.envFrames;
  frames.push({ id: id, parentId: st.envFrames[srcId].parentId, vars: copied });
  st.envFrames = frames;
  return id;
}

function envBind(st: EmitterState, envId: number, name: string, vb: VarBinding): void {
  let _s = Map.set(st.envFrames[envId].vars, name, vb);
}

function envFind(st: EmitterState, envId: number, name: string): VarBinding[] {
  let mut cur = envId;
  while (cur >= 0) {
    let m = st.envFrames[cur].vars;
    if (Map.has(m, name)) {
      return [Map.get(m, name)];
    }
    cur = st.envFrames[cur].parentId;
  }
  return [];
}

function nextReg(st: EmitterState): string {
  let n = st.regCounter;
  st.regCounter = n + 1;
  return "%t" + to_string(n);
}

function nextLabelId(st: EmitterState): number {
  let n = st.labelCounter;
  st.labelCounter = n + 1;
  return n;
}

function isIdentCharCode(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c == 95 || c == 46;
}

function sanitizeIdent(name: string): string {
  let n = String.len(name);
  if (n == 0) {
    return "tmp";
  }
  let mut out: string[] = [];
  let mut i = 0;
  while (i < n) {
    let ch = String.substring(name, i, i + 1);
    let c = char_code(ch, 0);
    out.push(isIdentCharCode(c) ? ch : "_");
    i = i + 1;
  }
  return Array.join(out, "");
}

function allocSlot(st: EmitterState, baseName: string, suffix: string): string {
  let clean = sanitizeIdent(baseName);
  let first = "%" + clean + "." + suffix;
  if (!Map.has(st.usedSlots, first)) {
    let _s = Map.set(st.usedSlots, first, true);
    return first;
  }
  let mut idx = 1;
  while (Map.has(st.usedSlots, "%" + clean + "." + suffix + "." + to_string(idx))) {
    idx = idx + 1;
  }
  let slot = "%" + clean + "." + suffix + "." + to_string(idx);
  let _s = Map.set(st.usedSlots, slot, true);
  return slot;
}

function formatDoubleLit(rawText: string): string {
  if (rawText == "" || rawText == "-0") {
    return "0.0";
  }
  if (String.contains(rawText, ".") || String.contains(rawText, "e") || String.contains(rawText, "E")) {
    return rawText;
  }
  return rawText + ".0";
}

function defaultLit(ty: string): string {
  if (ty == "i1") { return "0"; }
  if (ty == "ptr") { return "null"; }
  return "0.0";
}

function hexByteStr(b: number): string {
  let digits = "0123456789ABCDEF";
  let hi = (b - (b % 16)) / 16;
  let lo = b % 16;
  return "\\" + String.substring(digits, hi, hi + 1) + String.substring(digits, lo, lo + 1);
}

function getOrCreateStrConst(st: EmitterState, s: string): StrConst {
  if (Map.has(st.strMap, s)) {
    return Map.get(st.strMap, s);
  }
  let idNum = st.strCounter;
  st.strCounter = idNum + 1;
  let id = to_string(idNum);
  let n = String.len(s);
  let byteLen = n + 1;
  let mut parts: string[] = [];
  let mut offset = 0;
  while (offset < n) {
    let end = offset + 256 < n ? offset + 256 : n;
    let chunk = String.substring(s, offset, end);
    let clen = String.len(chunk);
    let mut segStart = 0;
    let mut i = 0;
    while (i < clen) {
      let c = char_code(chunk, i);
      if (c == 10 || c == 9 || c == 13 || c == 34 || c == 92 || c < 32 || c >= 127) {
        if (i > segStart) {
          parts.push(String.substring(chunk, segStart, i));
        }
        if (c == 10) { parts.push("\\0A"); }
        else if (c == 9) { parts.push("\\09"); }
        else if (c == 13) { parts.push("\\0D"); }
        else if (c == 34) { parts.push("\\22"); }
        else if (c == 92) { parts.push("\\5C"); }
        else { parts.push(hexByteStr(c)); }
        segStart = i + 1;
      }
      i = i + 1;
    }
    if (segStart < clen) {
      parts.push(String.substring(chunk, segStart, clen));
    }
    offset = end;
  }
  let sc: StrConst = { id: id, value: s, byteLen: byteLen, escaped: Array.join(parts, "") };
  let _s = Map.set(st.strMap, s, sc);
  let mut lst = st.strList;
  lst.push(sc);
  st.strList = lst;
  return sc;
}

function hashTag(name: string): number {
  let mut h = 0;
  let n = String.len(name);
  let mut i = 0;
  while (i < n) {
    h = (h * 31 + char_code(String.substring(name, i, i + 1), 0)) % 32768;
    i = i + 1;
  }
  return h % 100;
}

function mkVal(reg: string, ty: string, kind: string): CompiledVal {
  return { reg: reg, ty: ty, kind: kind, terminated: false };
}

function mkTerm(ty: string, kind: string): CompiledVal {
  return { reg: defaultLit(ty), ty: ty, kind: kind, terminated: true };
}

function emitStringPtr(st: EmitterState, strVal: string, lines: string[]): CompiledVal {
  let sc = getOrCreateStrConst(st, strVal);
  let r = nextReg(st);
  lines.push("  " + r + " = getelementptr inbounds [" + to_string(sc.byteLen) + " x i8], ptr @.str." + sc.id + ", i32 0, i32 0");
  return mkVal(r, "ptr", "string");
}

function boxValue(st: EmitterState, val: CompiledVal, lines: string[]): CompiledVal {
  if (val.ty == "ptr") {
    return val;
  }
  if (val.ty == "double") {
    let r = nextReg(st);
    lines.push("  " + r + " = call ptr @_tl_box_double(double " + val.reg + ")");
    return mkVal(r, "ptr", "any");
  }
  let r = nextReg(st);
  lines.push("  " + r + " = call ptr @_tl_box_bool(i1 " + val.reg + ")");
  return mkVal(r, "ptr", "any");
}

function ensureDouble(st: EmitterState, val: CompiledVal, lines: string[]): CompiledVal {
  if (val.ty == "double") {
    return val;
  }
  if (val.ty == "i1") {
    let r = nextReg(st);
    lines.push("  " + r + " = uitofp i1 " + val.reg + " to double");
    return mkVal(r, "double", "number");
  }
  let r = nextReg(st);
  lines.push("  " + r + " = call double @_tl_unbox_double(ptr " + val.reg + ")");
  return mkVal(r, "double", "number");
}

function ensureBool(st: EmitterState, val: CompiledVal, lines: string[]): CompiledVal {
  if (val.ty == "i1") {
    return val;
  }
  if (val.ty == "double") {
    let r = nextReg(st);
    lines.push("  " + r + " = fcmp one double " + val.reg + ", 0.0");
    return mkVal(r, "i1", "bool");
  }
  let r = nextReg(st);
  lines.push("  " + r + " = call i1 @_tl_unbox_bool(ptr " + val.reg + ")");
  return mkVal(r, "i1", "bool");
}

function ensureString(st: EmitterState, val: CompiledVal, lines: string[]): CompiledVal {
  if (val.ty == "ptr" && val.kind == "string") {
    return val;
  }
  if (val.ty == "double") {
    let r = nextReg(st);
    lines.push("  " + r + " = call ptr @to_string(double " + val.reg + ")");
    return mkVal(r, "ptr", "string");
  }
  if (val.ty == "i1") {
    let tp = nextReg(st);
    lines.push("  " + tp + " = getelementptr inbounds [5 x i8], ptr @.str_true, i32 0, i32 0");
    let fp = nextReg(st);
    lines.push("  " + fp + " = getelementptr inbounds [6 x i8], ptr @.str_false, i32 0, i32 0");
    let sel = nextReg(st);
    lines.push("  " + sel + " = select i1 " + val.reg + ", ptr " + tp + ", ptr " + fp);
    return mkVal(sel, "ptr", "string");
  }
  let r = nextReg(st);
  lines.push("  " + r + " = call ptr @_tl_any_to_string(ptr " + val.reg + ")");
  return mkVal(r, "ptr", "string");
}

function convertToType(st: EmitterState, val: CompiledVal, targetTy: string, targetKind: string, lines: string[]): CompiledVal {
  if (val.ty == targetTy) {
    let k = (targetKind != "" && targetKind != "any") ? targetKind : val.kind;
    return mkVal(val.reg, targetTy, k);
  }
  if (targetTy == "double") {
    return ensureDouble(st, val, lines);
  }
  if (targetTy == "i1") {
    return ensureBool(st, val, lines);
  }
  if (targetKind == "string") {
    return ensureString(st, val, lines);
  }
  let boxed = boxValue(st, val, lines);
  let k = (targetKind != "" && targetKind != "any") ? targetKind : boxed.kind;
  return mkVal(boxed.reg, "ptr", k);
}

function emitStringConcat(st: EmitterState, a: CompiledVal, b: CompiledVal, lines: string[]): CompiledVal {
  let s1 = ensureString(st, a, lines);
  let s2 = ensureString(st, b, lines);
  let sz = st.sizeType;
  let l1 = nextReg(st);
  lines.push("  " + l1 + " = call " + sz + " @strlen(ptr " + s1.reg + ")");
  let l2 = nextReg(st);
  lines.push("  " + l2 + " = call " + sz + " @strlen(ptr " + s2.reg + ")");
  let sum = nextReg(st);
  lines.push("  " + sum + " = add " + sz + " " + l1 + ", " + l2);
  let tot = nextReg(st);
  lines.push("  " + tot + " = add " + sz + " " + sum + ", 1");
  let buf = nextReg(st);
  lines.push("  " + buf + " = call ptr @malloc(" + sz + " " + tot + ")");
  let _c1 = nextReg(st);
  lines.push("  " + _c1 + " = call ptr @strcpy(ptr " + buf + ", ptr " + s1.reg + ")");
  let c2 = nextReg(st);
  lines.push("  " + c2 + " = call ptr @strcat(ptr " + buf + ", ptr " + s2.reg + ")");
  return mkVal(c2, "ptr", "string");
}

function emitPrint(st: EmitterState, arg: CompiledVal, hasNewline: boolean, lines: string[]): void {
  if (st.target == "wasm-js") {
    if (arg.ty == "i1") {
      lines.push("  call void @" + (hasNewline ? "_tl_println_bool" : "_tl_print_bool") + "(i1 " + arg.reg + ")");
    } else if (arg.ty == "ptr") {
      let s = arg.kind == "string" ? arg : ensureString(st, arg, lines);
      lines.push("  call void @" + (hasNewline ? "_tl_println_str" : "_tl_print_str") + "(ptr " + s.reg + ")");
    } else {
      lines.push("  call void @" + (hasNewline ? "_tl_println_num" : "_tl_print_num") + "(double " + arg.reg + ")");
    }
    return;
  }
  let pr = nextReg(st);
  if (arg.ty == "i1") {
    let tp = nextReg(st);
    lines.push("  " + tp + " = getelementptr inbounds [6 x i8], ptr @.fmt_bool_t, i32 0, i32 0");
    let fp = nextReg(st);
    lines.push("  " + fp + " = getelementptr inbounds [7 x i8], ptr @.fmt_bool_f, i32 0, i32 0");
    let sel = nextReg(st);
    lines.push("  " + sel + " = select i1 " + arg.reg + ", ptr " + tp + ", ptr " + fp);
    lines.push("  " + pr + " = call i32 (ptr, ...) @printf(ptr getelementptr inbounds ([3 x i8], ptr @.fmt_raw, i32 0, i32 0), ptr " + sel + ")");
  } else if (arg.ty == "ptr") {
    let s = arg.kind == "string" ? arg : ensureString(st, arg, lines);
    let fmt = hasNewline
      ? "getelementptr inbounds ([4 x i8], ptr @.fmt_str, i32 0, i32 0)"
      : "getelementptr inbounds ([3 x i8], ptr @.fmt_raw, i32 0, i32 0)";
    lines.push("  " + pr + " = call i32 (ptr, ...) @printf(ptr " + fmt + ", ptr " + s.reg + ")");
  } else {
    let fmt = hasNewline
      ? "getelementptr inbounds ([4 x i8], ptr @.fmt_num, i32 0, i32 0)"
      : "getelementptr inbounds ([3 x i8], ptr @.fmt_num_raw, i32 0, i32 0)";
    lines.push("  " + pr + " = call i32 (ptr, ...) @printf(ptr " + fmt + ", double " + arg.reg + ")");
  }
}

// ============================================================================
// Type Mapping (AstTypeExpr -> LLVM ABI)
// ============================================================================

function astTypeToLLVM(te: AstTypeExpr): { ty: string, kind: string } {
  return match (te) {
    TENamed(name, _args, _sp) => {
      if (name == "boolean" || name == "bool") {
        { ty: "i1", kind: "bool" }
      } else if (name == "string") {
        { ty: "ptr", kind: "string" }
      } else if (name == "number" || name == "int" || name == "float" || name == "f64" || name == "i32" || name == "void" || name == "unit" || name == "null") {
        { ty: "double", kind: "number" }
      } else if (name == "Array" || name == "list" || name == "Tuple") {
        { ty: "ptr", kind: "array" }
      } else {
        { ty: "ptr", kind: "adt" }
      }
    },
    TEArray(_el, _sp) => { ty: "ptr", kind: "array" },
    TETuple(_els, _sp) => { ty: "ptr", kind: "array" },
    TERecord(_fn, _fm, _fo, _ft, _sp) => { ty: "ptr", kind: "record" },
    TEFun(_tps, _pn, _pt, _r, _sp) => { ty: "ptr", kind: "closure" },
    TEVar(_n, _sp) => { ty: "ptr", kind: "any" },
    _ => { ty: "ptr", kind: "any" },
  };
}

function astTypeToExternLLVM(te: AstTypeExpr): { ty: string, kind: string } {
  return match (te) {
    TENamed(name, _args, _sp) => {
      if (name == "void" || name == "unit" || name == "null") { { ty: "void", kind: "number" } }
      else if (name == "boolean" || name == "bool") { { ty: "i1", kind: "bool" } }
      else if (name == "i32" || name == "int") { { ty: "i32", kind: "number" } }
      else if (name == "i64" || name == "long") { { ty: "i64", kind: "number" } }
      else if (name == "f32" || name == "float") { { ty: "float", kind: "number" } }
      else if (name == "f64" || name == "double" || name == "number") { { ty: "double", kind: "number" } }
      else if (name == "string") { { ty: "ptr", kind: "string" } }
      else if (name == "Array" || name == "list" || name == "Tuple") { { ty: "ptr", kind: "array" } }
      else { { ty: "ptr", kind: "any" } }
    },
    TEArray(_e, _s) => { ty: "ptr", kind: "array" },
    TETuple(_e, _s) => { ty: "ptr", kind: "array" },
    TEFun(_t, _p, _pt, _r, _s) => { ty: "ptr", kind: "closure" },
    _ => { ty: "ptr", kind: "any" },
  };
}

function marshalToExternArg(st: EmitterState, val: CompiledVal, targetTy: string, targetKind: string, lines: string[]): string {
  if (targetTy == "i32" || targetTy == "i64") {
    if (val.ty == "i1") {
      let r = nextReg(st);
      lines.push("  " + r + " = zext i1 " + val.reg + " to " + targetTy);
      return targetTy + " " + r;
    }
    let d = ensureDouble(st, val, lines);
    let r = nextReg(st);
    lines.push("  " + r + " = fptosi double " + d.reg + " to " + targetTy);
    return targetTy + " " + r;
  }
  if (targetTy == "float") {
    let d = ensureDouble(st, val, lines);
    let r = nextReg(st);
    lines.push("  " + r + " = fptrunc double " + d.reg + " to float");
    return "float " + r;
  }
  if (targetTy == "double") {
    let d = ensureDouble(st, val, lines);
    return "double " + d.reg;
  }
  if (targetTy == "i1") {
    let b = ensureBool(st, val, lines);
    return "i1 " + b.reg;
  }
  if (targetTy == "ptr" && targetKind == "string") {
    let s = ensureString(st, val, lines);
    return "ptr " + s.reg;
  }
  let c = convertToType(st, val, "ptr", targetKind, lines);
  return "ptr " + c.reg;
}

// ============================================================================
// Return Type Inference for Unannotated Functions (matching TS Codegen)
// ============================================================================

function inferExprLLVMInfo(st: EmitterState, expr: AstNode, localKinds: Map): { ty: string, kind: string } {
  return match (expr) {
    ELitNum(_t, _s) => { ty: "double", kind: "number" },
    ELitStr(_t, _s) => { ty: "ptr", kind: "string" },
    ELitBool(_v, _s) => { ty: "i1", kind: "bool" },
    ELitNull(_s) => { ty: "double", kind: "number" },
    ELambda(_tp, _ps, _hr, _r, _b, _s) => { ty: "ptr", kind: "closure" },
    EArray(_el, _s) => { ty: "ptr", kind: "array" },
    ETuple(_el, _s) => { ty: "ptr", kind: "array" },
    ERange(_inc, _a, _b, _s) => { ty: "ptr", kind: "array" },
    EListComp(_el, _p, _it, _hc, _co, _s) => { ty: "ptr", kind: "array" },
    ERecord(_k, _v, _m, _mt, _hs, _sp, _s) => { ty: "ptr", kind: "record" },
    EVar(nm, mp, _s) => {
      if (Array.len(mp) == 1 && mp[0] == "Math" && nm == "PI") {
        { ty: "double", kind: "number" }
      } else if (Array.len(mp) == 0 && Map.has(localKinds, nm)) {
        Map.get(localKinds, nm)
      } else if (Array.len(mp) == 0 && Map.has(st.adtCtors, nm)) {
        { ty: "ptr", kind: "adt" }
      } else if (Array.len(mp) == 0 && Map.has(st.funcSigs, nm)) {
        { ty: "ptr", kind: "closure" }
      } else {
        { ty: "ptr", kind: "any" }
      }
    },
    EUnOp(op, _a, _s) => op == "!" ? { ty: "i1", kind: "bool" } : { ty: "double", kind: "number" },
    EBinOp(op, l, r, _s) => {
      if (op == "==" || op == "!=" || op == "<" || op == "<=" || op == ">" || op == ">=" || op == "&&" || op == "||") {
        { ty: "i1", kind: "bool" }
      } else if (op == "+") {
        let li = inferExprLLVMInfo(st, l, localKinds);
        let ri = inferExprLLVMInfo(st, r, localKinds);
        (li.kind == "string" || ri.kind == "string") ? { ty: "ptr", kind: "string" } : { ty: "double", kind: "number" }
      } else {
        { ty: "double", kind: "number" }
      }
    },
    EIf(_c, tb, _he, _eb, _s) => inferExprLLVMInfo(st, tb, localKinds),
    EBlock(stmts, hasRes, resArr, _s) => {
      let mut i = 0;
      while (i < Array.len(stmts)) {
        let _d = match (stmts[i]) {
          SLet(n, _im, _ic, _ie, ha, an, init, _dc, _sp) => {
            let ti = (ha && Array.len(an) > 0) ? astTypeToLLVM(an[0]) : inferExprLLVMInfo(st, init, localKinds);
            let _s = Map.set(localKinds, n, ti);
            true
          },
          _ => true,
        };
        i = i + 1;
      }
      let hasResultExpr = hasRes && Array.len(resArr) > 0;
      hasResultExpr ? inferExprLLVMInfo(st, resArr[0], localKinds) : { ty: "double", kind: "number" }
    },
    EMatch(_sc, arms, _hr, _s) => {
      let mut i = 0;
      let mut picked = { ty: "ptr", kind: "any" };
      while (i < Array.len(arms)) {
        let armInfo = match (arms[i]) {
          NMatchArm(_p, _hg, _g, b, _sp) => inferExprLLVMInfo(st, b, localKinds),
          _ => { ty: "ptr", kind: "any" },
        };
        if (armInfo.kind != "any") {
          picked = armInfo;
          break;
        }
        i = i + 1;
      }
      picked
    },
    ECall(callee, _args, _s) => match (callee) {
      EVar(nm, mp, _sp) => {
        let flat = Array.len(mp) > 0 ? (Array.join(mp, "_") + "_" + nm) : nm;
        if (flat == "println" || flat == "print" || flat == "len" || flat == "length" || flat == "Array_len" || flat == "String_len" || flat == "char_code" || flat == "String_charCodeAt") {
          { ty: "double", kind: "number" }
        } else if (flat == "to_string" || flat == "concat" || flat == "from_char_code" || flat == "String_fromCharCode" || flat == "FS_readFile" || flat == "Array_join") {
          { ty: "ptr", kind: "string" }
        } else if (Map.has(st.funcSigs, flat)) {
          let sg: FnSig = Map.get(st.funcSigs, flat);
          { ty: sg.retTy, kind: sg.retKind }
        } else {
          { ty: "ptr", kind: "any" }
        }
      },
      _ => { ty: "ptr", kind: "any" },
    },
    _ => { ty: "ptr", kind: "any" },
  };
}

function collectReturnsInAst(st: EmitterState, node: AstNode, localKinds: Map, outRets: { ty: string, kind: string }[]): void {
  let _d = match (node) {
    ELambda(_tp, _ps, _hr, _r, _b, _s) => true,
    EReturn(hv, va, _s) => {
      if (hv && Array.len(va) > 0) {
        outRets.push(inferExprLLVMInfo(st, va[0], localKinds));
      } else {
        outRets.push({ ty: "double", kind: "number" });
      }
      true
    },
    EBlock(stmts, hasRes, resArr, _s) => {
      let mut i = 0;
      while (i < Array.len(stmts)) {
        let stNode = stmts[i];
        let _s = match (stNode) {
          SLet(n, _im, _ic, _ie, ha, an, init, _dc, _sp) => {
            collectReturnsInAst(st, init, localKinds, outRets);
            let ti = (ha && Array.len(an) > 0) ? astTypeToLLVM(an[0]) : inferExprLLVMInfo(st, init, localKinds);
            let _set = Map.set(localKinds, n, ti);
            true
          },
          _ => {
            collectReturnsInAst(st, stNode, localKinds, outRets);
            true
          },
        };
        i = i + 1;
      }
      if (hasRes && Array.len(resArr) > 0) {
        collectReturnsInAst(st, resArr[0], localKinds, outRets);
      }
      true
    },
    SExpr(ex, _s) => { collectReturnsInAst(st, ex, localKinds, outRets); true },
    EIf(_c, tb, he, eb, _s) => {
      collectReturnsInAst(st, tb, localKinds, outRets);
      if (he && Array.len(eb) > 0) {
        collectReturnsInAst(st, eb[0], localKinds, outRets);
      }
      true
    },
    EMatch(_sc, arms, _hr, _s) => {
      let mut i = 0;
      while (i < Array.len(arms)) {
        let _a = match (arms[i]) {
          NMatchArm(_p, _hg, _g, b, _sp) => { collectReturnsInAst(st, b, localKinds, outRets); true },
          _ => true,
        };
        i = i + 1;
      }
      true
    },
    ESwitch(_sc, cases, _s) => {
      let mut i = 0;
      while (i < Array.len(cases)) {
        let _c = match (cases[i]) {
          NSwitchCase(_d, _v, b, _sp) => { collectReturnsInAst(st, b, localKinds, outRets); true },
          _ => true,
        };
        i = i + 1;
      }
      true
    },
    EWhile(_c, b, _s) => { collectReturnsInAst(st, b, localKinds, outRets); true },
    EFor(_hi, _in, _hc, _co, _hu, _up, b, _s) => { collectReturnsInAst(st, b, localKinds, outRets); true },
    _ => true,
  };
}

function inferFunctionReturnLLVM(st: EmitterState, body: AstNode, localKinds: Map): { ty: string, kind: string } {
  let mut rets: { ty: string, kind: string }[] = [];
  collectReturnsInAst(st, body, localKinds, rets);
  if (Array.len(rets) > 0) {
    let first = rets[0];
    let mut sameTy = true;
    let mut sameKind = true;
    let mut i = 1;
    while (i < Array.len(rets)) {
      if (rets[i].ty != first.ty) { sameTy = false; }
      if (rets[i].kind != first.kind) { sameKind = false; }
      i = i + 1;
    }
    if (sameTy && sameKind) {
      return first;
    }
    if (sameTy) {
      return { ty: first.ty, kind: first.ty == "ptr" ? "any" : first.kind };
    }
    return { ty: "ptr", kind: "any" };
  }
  return inferExprLLVMInfo(st, body, localKinds);
}

// ============================================================================
// Capture / Free-Variable / Mutation Analysis on AST
// ============================================================================

function collectPatNames(pat: AstPat, out: Map, val: number): void {
  let _d = match (pat) {
    PVar(nm, _s) => { let _x = Map.set(out, nm, val); true },
    PRest(nm, _s) => { if (nm != "") { let _x = Map.set(out, nm, val); } true },
    PAs(inner, al, _s) => {
      let _x = Map.set(out, al, val);
      collectPatNames(inner, out, val);
      true
    },
    PCtor(_nm, args, _s) => {
      let mut i = 0;
      while (i < Array.len(args)) { collectPatNames(args[i], out, val); i = i + 1; }
      true
    },
    PTuple(els, _s) => {
      let mut i = 0;
      while (i < Array.len(els)) { collectPatNames(els[i], out, val); i = i + 1; }
      true
    },
    PRecord(_fn, spats, hr, rnm, _s) => {
      let mut i = 0;
      while (i < Array.len(spats)) { collectPatNames(spats[i], out, val); i = i + 1; }
      if (hr && rnm != "") { let _x = Map.set(out, rnm, val); }
      true
    },
    _ => true,
  };
}

function cloneNumMap(m: Map): Map {
  let out = Map.new();
  let ks = Map.keys(m);
  let mut i = 0;
  while (i < Array.len(ks)) {
    let k = ks[i];
    let _s = Map.set(out, k, Map.get(m, k));
    i = i + 1;
  }
  return out;
}

function analyzeAstCaptures(st: EmitterState, node: AstNode, lamDepth: number, boundDepth: Map): void {
  let _d = match (node) {
    EVar(nm, mp, _s) => {
      if (Array.len(mp) == 0 && lamDepth > 0 && Map.has(boundDepth, nm)) {
        let dd: number = Map.get(boundDepth, nm);
        if (dd < lamDepth) {
          let _s = Map.set(st.capturedVars, nm, true);
        }
      }
      true
    },
    EAssign(target, _op, rhs, _s) => {
      let _t = match (target) {
        EVar(nm, mp, _sp) => {
          if (Array.len(mp) == 0) {
            let _a = Map.set(st.assignedVars, nm, true);
            if (lamDepth > 0 && Map.has(boundDepth, nm)) {
              let dd: number = Map.get(boundDepth, nm);
              if (dd < lamDepth) {
                let _c = Map.set(st.capturedVars, nm, true);
              }
            }
          }
          true
        },
        _ => {
          analyzeAstCaptures(st, target, lamDepth, boundDepth);
          true
        },
      };
      analyzeAstCaptures(st, rhs, lamDepth, boundDepth);
      true
    },
    ELambda(_tp, params, _hr, _r, body, _s) => {
      let nextBound = cloneNumMap(boundDepth);
      let mut i = 0;
      while (i < Array.len(params)) {
        let _s = Map.set(nextBound, params[i].name, lamDepth + 1);
        i = i + 1;
      }
      analyzeAstCaptures(st, body, lamDepth + 1, nextBound);
      true
    },
    EBlock(stmts, hr, resArr, _s) => {
      let nextBound = cloneNumMap(boundDepth);
      let mut i = 0;
      while (i < Array.len(stmts)) {
        let s = stmts[i];
        let _b = match (s) {
          SLet(nm, isM, _ic, _ie, _ha, _an, init, _dc, _sp) => {
            analyzeAstCaptures(st, init, lamDepth, nextBound);
            let _sb = Map.set(nextBound, nm, lamDepth);
            if (isM) { let _sa = Map.set(st.assignedVars, nm, true); }
            true
          },
          _ => {
            analyzeAstCaptures(st, s, lamDepth, nextBound);
            true
          },
        };
        i = i + 1;
      }
      if (hr && Array.len(resArr) > 0) {
        analyzeAstCaptures(st, resArr[0], lamDepth, nextBound);
      }
      true
    },
    SExpr(ex, _s) => { analyzeAstCaptures(st, ex, lamDepth, boundDepth); true },
    SLet(nm, isM, _ic, _ie, _ha, _an, init, _dc, _sp) => {
      analyzeAstCaptures(st, init, lamDepth, boundDepth);
      let _sb = Map.set(boundDepth, nm, lamDepth);
      if (isM) { let _sa = Map.set(st.assignedVars, nm, true); }
      true
    },
    EBinOp(_op, l, r, _s) => {
      analyzeAstCaptures(st, l, lamDepth, boundDepth);
      analyzeAstCaptures(st, r, lamDepth, boundDepth);
      true
    },
    EUnOp(_op, a, _s) => { analyzeAstCaptures(st, a, lamDepth, boundDepth); true },
    ECall(c, args, _s) => {
      analyzeAstCaptures(st, c, lamDepth, boundDepth);
      let mut i = 0;
      while (i < Array.len(args)) { analyzeAstCaptures(st, args[i], lamDepth, boundDepth); i = i + 1; }
      true
    },
    EMethodCall(o, _m, args, _s) => {
      analyzeAstCaptures(st, o, lamDepth, boundDepth);
      let mut i = 0;
      while (i < Array.len(args)) { analyzeAstCaptures(st, args[i], lamDepth, boundDepth); i = i + 1; }
      true
    },
    EMember(o, _p, _s) => { analyzeAstCaptures(st, o, lamDepth, boundDepth); true },
    EIndex(o, idx, _s) => {
      analyzeAstCaptures(st, o, lamDepth, boundDepth);
      analyzeAstCaptures(st, idx, lamDepth, boundDepth);
      true
    },
    EArray(els, _s) => {
      let mut i = 0;
      while (i < Array.len(els)) { analyzeAstCaptures(st, els[i], lamDepth, boundDepth); i = i + 1; }
      true
    },
    ETuple(els, _s) => {
      let mut i = 0;
      while (i < Array.len(els)) { analyzeAstCaptures(st, els[i], lamDepth, boundDepth); i = i + 1; }
      true
    },
    ERecord(_k, vals, _m, meths, hs, spArr, _s) => {
      if (hs && Array.len(spArr) > 0) { analyzeAstCaptures(st, spArr[0], lamDepth, boundDepth); }
      let mut i = 0;
      while (i < Array.len(vals)) { analyzeAstCaptures(st, vals[i], lamDepth, boundDepth); i = i + 1; }
      let mut j = 0;
      while (j < Array.len(meths)) {
        let _mm = match (meths[j]) {
          NMethodDef(_mn, selfP, mps, _hr, _r, mb, _sp) => {
            let nb = cloneNumMap(boundDepth);
            let _ss = Map.set(nb, selfP, lamDepth + 1);
            let mut k = 0;
            while (k < Array.len(mps)) { let _s = Map.set(nb, mps[k].name, lamDepth + 1); k = k + 1; }
            analyzeAstCaptures(st, mb, lamDepth + 1, nb);
            true
          },
          _ => true,
        };
        j = j + 1;
      }
      true
    },
    EIf(c, tb, he, eb, _s) => {
      analyzeAstCaptures(st, c, lamDepth, boundDepth);
      analyzeAstCaptures(st, tb, lamDepth, boundDepth);
      if (he && Array.len(eb) > 0) { analyzeAstCaptures(st, eb[0], lamDepth, boundDepth); }
      true
    },
    EWhile(c, b, _s) => {
      analyzeAstCaptures(st, c, lamDepth, boundDepth);
      analyzeAstCaptures(st, b, lamDepth, boundDepth);
      true
    },
    EFor(hi, inArr, hc, coArr, hu, upArr, b, _s) => {
      let nb = cloneNumMap(boundDepth);
      if (hi && Array.len(inArr) > 0) { analyzeAstCaptures(st, inArr[0], lamDepth, nb); }
      if (hc && Array.len(coArr) > 0) { analyzeAstCaptures(st, coArr[0], lamDepth, nb); }
      if (hu && Array.len(upArr) > 0) { analyzeAstCaptures(st, upArr[0], lamDepth, nb); }
      analyzeAstCaptures(st, b, lamDepth, nb);
      true
    },
    EMatch(sc, arms, _hr, _s) => {
      analyzeAstCaptures(st, sc, lamDepth, boundDepth);
      let mut i = 0;
      while (i < Array.len(arms)) {
        let _a = match (arms[i]) {
          NMatchArm(p, hg, ga, b, _sp) => {
            let nb = cloneNumMap(boundDepth);
            collectPatNames(p, nb, lamDepth);
            if (hg && Array.len(ga) > 0) { analyzeAstCaptures(st, ga[0], lamDepth, nb); }
            analyzeAstCaptures(st, b, lamDepth, nb);
            true
          },
          _ => true,
        };
        i = i + 1;
      }
      true
    },
    ESwitch(sc, cases, _s) => {
      analyzeAstCaptures(st, sc, lamDepth, boundDepth);
      let mut i = 0;
      while (i < Array.len(cases)) {
        let _c = match (cases[i]) {
          NSwitchCase(_d, vals, b, _sp) => {
            let mut j = 0;
            while (j < Array.len(vals)) { analyzeAstCaptures(st, vals[j], lamDepth, boundDepth); j = j + 1; }
            analyzeAstCaptures(st, b, lamDepth, boundDepth);
            true
          },
          _ => true,
        };
        i = i + 1;
      }
      true
    },
    EReturn(hv, va, _s) => {
      if (hv && Array.len(va) > 0) { analyzeAstCaptures(st, va[0], lamDepth, boundDepth); }
      true
    },
    EListComp(el, param, it, hc, co, _s) => {
      analyzeAstCaptures(st, it, lamDepth, boundDepth);
      let nb = cloneNumMap(boundDepth);
      let _s = Map.set(nb, param, lamDepth);
      if (hc && Array.len(co) > 0) { analyzeAstCaptures(st, co[0], lamDepth, nb); }
      analyzeAstCaptures(st, el, lamDepth, nb);
      true
    },
    ERange(_inc, sE, eE, _s) => {
      analyzeAstCaptures(st, sE, lamDepth, boundDepth);
      analyzeAstCaptures(st, eE, lamDepth, boundDepth);
      true
    },
    EWhere(b, decls, _s) => {
      let nb = cloneNumMap(boundDepth);
      let mut i = 0;
      while (i < Array.len(decls)) { analyzeAstCaptures(st, decls[i], lamDepth, nb); i = i + 1; }
      analyzeAstCaptures(st, b, lamDepth, nb);
      true
    },
    EDo(_hm, _mn, steps, _s) => {
      let nb = cloneNumMap(boundDepth);
      let mut i = 0;
      while (i < Array.len(steps)) {
        let _ds = match (steps[i]) {
          NDoStep(k, nm, _im, _ha, _an, pts, _ip, ex, _sp) => {
            analyzeAstCaptures(st, ex, lamDepth, nb);
            if (k == "do_let" && nm != "") { let _s = Map.set(nb, nm, lamDepth); }
            if (k == "do_bind" && Array.len(pts) > 0) { collectPatNames(pts[0], nb, lamDepth); }
            true
          },
          _ => true,
        };
        i = i + 1;
      }
      true
    },
    _ => true,
  };
}

function collectFreeVarsAst(node: AstNode, bound: Map, out: Map): void {
  let _d = match (node) {
    EVar(nm, mp, _s) => {
      if (Array.len(mp) == 0 && !Map.has(bound, nm)) {
        let _s = Map.set(out, nm, true);
      }
      true
    },
    EAssign(target, _op, rhs, _s) => {
      let _t = match (target) {
        EVar(nm, mp, _sp) => {
          if (Array.len(mp) == 0 && !Map.has(bound, nm)) { let _s = Map.set(out, nm, true); }
          true
        },
        _ => { collectFreeVarsAst(target, bound, out); true },
      };
      collectFreeVarsAst(rhs, bound, out);
      true
    },
    ELambda(_tp, params, _hr, _r, body, _s) => {
      let nb = cloneNumMap(bound);
      let mut i = 0;
      while (i < Array.len(params)) { let _s = Map.set(nb, params[i].name, 1); i = i + 1; }
      collectFreeVarsAst(body, nb, out);
      true
    },
    EBlock(stmts, hr, resArr, _s) => {
      let nb = cloneNumMap(bound);
      let mut i = 0;
      while (i < Array.len(stmts)) {
        let s = stmts[i];
        let _b = match (s) {
          SLet(nm, _im, _ic, _ie, _ha, _an, init, _dc, _sp) => {
            collectFreeVarsAst(init, nb, out);
            let _sb = Map.set(nb, nm, 1);
            true
          },
          SFn(nm, _ie, _ip, _tp, _ps, _ri, _r, _bd, _w, _dc, _sp) => {
            let _sb = Map.set(nb, nm, 1);
            true
          },
          _ => { collectFreeVarsAst(s, nb, out); true },
        };
        i = i + 1;
      }
      if (hr && Array.len(resArr) > 0) { collectFreeVarsAst(resArr[0], nb, out); }
      true
    },
    SExpr(ex, _s) => { collectFreeVarsAst(ex, bound, out); true },
    EBinOp(_op, l, r, _s) => { collectFreeVarsAst(l, bound, out); collectFreeVarsAst(r, bound, out); true },
    EUnOp(_op, a, _s) => { collectFreeVarsAst(a, bound, out); true },
    ECall(c, args, _s) => {
      collectFreeVarsAst(c, bound, out);
      let mut i = 0;
      while (i < Array.len(args)) { collectFreeVarsAst(args[i], bound, out); i = i + 1; }
      true
    },
    EMethodCall(o, _m, args, _s) => {
      collectFreeVarsAst(o, bound, out);
      let mut i = 0;
      while (i < Array.len(args)) { collectFreeVarsAst(args[i], bound, out); i = i + 1; }
      true
    },
    EMember(o, _p, _s) => { collectFreeVarsAst(o, bound, out); true },
    EIndex(o, idx, _s) => { collectFreeVarsAst(o, bound, out); collectFreeVarsAst(idx, bound, out); true },
    EArray(els, _s) => {
      let mut i = 0;
      while (i < Array.len(els)) { collectFreeVarsAst(els[i], bound, out); i = i + 1; }
      true
    },
    ETuple(els, _s) => {
      let mut i = 0;
      while (i < Array.len(els)) { collectFreeVarsAst(els[i], bound, out); i = i + 1; }
      true
    },
    ERecord(_k, vals, _m, meths, hs, spArr, _s) => {
      if (hs && Array.len(spArr) > 0) { collectFreeVarsAst(spArr[0], bound, out); }
      let mut i = 0;
      while (i < Array.len(vals)) { collectFreeVarsAst(vals[i], bound, out); i = i + 1; }
      let mut j = 0;
      while (j < Array.len(meths)) {
        let _mm = match (meths[j]) {
          NMethodDef(_mn, selfP, mps, _hr, _r, mb, _sp) => {
            let nb = cloneNumMap(bound);
            let _ss = Map.set(nb, selfP, 1);
            let mut k = 0;
            while (k < Array.len(mps)) { let _s = Map.set(nb, mps[k].name, 1); k = k + 1; }
            collectFreeVarsAst(mb, nb, out);
            true
          },
          _ => true,
        };
        j = j + 1;
      }
      true
    },
    EIf(c, tb, he, eb, _s) => {
      collectFreeVarsAst(c, bound, out);
      collectFreeVarsAst(tb, bound, out);
      if (he && Array.len(eb) > 0) { collectFreeVarsAst(eb[0], bound, out); }
      true
    },
    EWhile(c, b, _s) => { collectFreeVarsAst(c, bound, out); collectFreeVarsAst(b, bound, out); true },
    EFor(hi, inArr, hc, coArr, hu, upArr, b, _s) => {
      let nb = cloneNumMap(bound);
      if (hi && Array.len(inArr) > 0) {
        let _fi = match (inArr[0]) {
          SLet(nm, _im, _ic, _ie, _ha, _an, iv, _dc, _sp) => {
            collectFreeVarsAst(iv, nb, out);
            let _s = Map.set(nb, nm, 1);
            true
          },
          _ => { collectFreeVarsAst(inArr[0], nb, out); true },
        };
      }
      if (hc && Array.len(coArr) > 0) { collectFreeVarsAst(coArr[0], nb, out); }
      if (hu && Array.len(upArr) > 0) { collectFreeVarsAst(upArr[0], nb, out); }
      collectFreeVarsAst(b, nb, out);
      true
    },
    EMatch(sc, arms, _hr, _s) => {
      collectFreeVarsAst(sc, bound, out);
      let mut i = 0;
      while (i < Array.len(arms)) {
        let _a = match (arms[i]) {
          NMatchArm(p, hg, ga, b, _sp) => {
            let nb = cloneNumMap(bound);
            collectPatNames(p, nb, 1);
            if (hg && Array.len(ga) > 0) { collectFreeVarsAst(ga[0], nb, out); }
            collectFreeVarsAst(b, nb, out);
            true
          },
          _ => true,
        };
        i = i + 1;
      }
      true
    },
    ESwitch(sc, cases, _s) => {
      collectFreeVarsAst(sc, bound, out);
      let mut i = 0;
      while (i < Array.len(cases)) {
        let _c = match (cases[i]) {
          NSwitchCase(_d, vals, b, _sp) => {
            let mut j = 0;
            while (j < Array.len(vals)) { collectFreeVarsAst(vals[j], bound, out); j = j + 1; }
            collectFreeVarsAst(b, bound, out);
            true
          },
          _ => true,
        };
        i = i + 1;
      }
      true
    },
    EReturn(hv, va, _s) => {
      if (hv && Array.len(va) > 0) { collectFreeVarsAst(va[0], bound, out); }
      true
    },
    EListComp(el, param, it, hc, co, _s) => {
      collectFreeVarsAst(it, bound, out);
      let nb = cloneNumMap(bound);
      let _s = Map.set(nb, param, 1);
      if (hc && Array.len(co) > 0) { collectFreeVarsAst(co[0], nb, out); }
      collectFreeVarsAst(el, nb, out);
      true
    },
    ERange(_inc, sE, eE, _s) => {
      collectFreeVarsAst(sE, bound, out);
      collectFreeVarsAst(eE, bound, out);
      true
    },
    EWhere(b, decls, _s) => {
      let nb = cloneNumMap(bound);
      let mut i = 0;
      while (i < Array.len(decls)) {
        let _wd = match (decls[i]) {
          SLet(nm, _im, _ic, _ie, _ha, _an, iv, _dc, _sp) => {
            collectFreeVarsAst(iv, nb, out);
            let _s = Map.set(nb, nm, 1);
            true
          },
          SFn(nm, _ie, _ip, _tp, _ps, _ri, _r, _bd, _w, _dc, _sp) => {
            let _s = Map.set(nb, nm, 1);
            true
          },
          _ => true,
        };
        i = i + 1;
      }
      collectFreeVarsAst(b, nb, out);
      true
    },
    _ => true,
  };
}

// ============================================================================
// Phi Entry Normalization & Thunks
// ============================================================================

function spliceLines(lines: string[], idx: number, extra: string[]): string[] {
  if (Array.len(extra) == 0) {
    return lines;
  }
  let head = Array.slice(lines, 0, idx);
  let tail = Array.slice(lines, idx, Array.len(lines));
  return Array.concat(head, Array.concat(extra, tail));
}

function normalizePhiEntries(
  st: EmitterState,
  entries: PhiEntry[],
  lines: string[]
): { mergeTy: string, mergeKind: string, pairs: { reg: string, label: string }[], updatedLines: string[] } {
  let n = Array.len(entries);
  let mut realCount = n;
  if (n > 1 && entries[n - 1].reg == "0.0" && entries[0].ty != "double") {
    realCount = n - 1;
  }
  let mut mergeTy = entries[0].ty;
  let mut mergeKind = entries[0].kind;
  let mut i = 1;
  while (i < realCount) {
    if (entries[i].ty != mergeTy) {
      mergeTy = "ptr";
      mergeKind = "any";
    } else if (entries[i].kind != mergeKind) {
      mergeKind = entries[i].ty == "ptr" ? "any" : mergeKind;
    }
    i = i + 1;
  }

  let mut curLines = lines;
  let mut outRegs: string[] = [];
  let mut oi = 0;
  while (oi < n) {
    outRegs.push(entries[oi].reg);
    oi = oi + 1;
  }

  // Splice from highest brIdx down to lowest so earlier indices stay valid
  let mut idxs: number[] = [];
  let mut k = 0;
  while (k < n) { idxs.push(k); k = k + 1; }
  // Simple selection sort descending by brIdx
  let mut a = 0;
  while (a < n) {
    let mut best = a;
    let mut b = a + 1;
    while (b < n) {
      if (entries[idxs[b]].brIdx > entries[idxs[best]].brIdx) {
        best = b;
      }
      b = b + 1;
    }
    let tmp = idxs[a];
    idxs[a] = idxs[best];
    idxs[best] = tmp;
    a = a + 1;
  }

  let mut p = 0;
  while (p < n) {
    let idx = idxs[p];
    let ent = entries[idx];
    if (ent.ty != mergeTy) {
      if (ent.reg == "0.0" && String.contains(ent.label, "default")) {
        outRegs[idx] = defaultLit(mergeTy);
      } else {
        let mut extra: string[] = [];
        let conv = convertToType(st, mkVal(ent.reg, ent.ty, ent.kind), mergeTy, mergeKind, extra);
        if (Array.len(extra) > 0) {
          curLines = spliceLines(curLines, ent.brIdx, extra);
        }
        outRegs[idx] = conv.reg;
      }
    }
    p = p + 1;
  }

  let mut pairs: { reg: string, label: string }[] = [];
  let mut pi = 0;
  while (pi < n) {
    pairs.push({ reg: outRegs[pi], label: entries[pi].label });
    pi = pi + 1;
  }
  return { mergeTy: mergeTy, mergeKind: mergeKind, pairs: pairs, updatedLines: curLines };
}

function getOrEmitFnThunk(st: EmitterState, fnSym: string): string {
  if (Map.has(st.fnThunks, fnSym)) {
    return Map.get(st.fnThunks, fnSym);
  }
  if (!Map.has(st.funcSigs, fnSym)) {
    return fnSym;
  }
  let sig: FnSig = Map.get(st.funcSigs, fnSym);
  let mut allPtr = sig.retTy == "ptr";
  let mut ci = 0;
  while (ci < Array.len(sig.paramTypes)) {
    if (sig.paramTypes[ci] != "ptr") { allPtr = false; }
    ci = ci + 1;
  }
  if (allPtr) {
    return fnSym;
  }

  let thunkName = ".thunk." + sanitizeIdent(fnSym);
  let _st = Map.set(st.fnThunks, fnSym, thunkName);

  let savedReg = st.regCounter;
  st.regCounter = 1;
  let mut tLines: string[] = [];
  let mut paramDecls: string[] = [];
  let mut i = 0;
  while (i < Array.len(sig.paramTypes)) {
    paramDecls.push("ptr %raw." + to_string(i));
    i = i + 1;
  }
  tLines.push("define internal ptr @" + thunkName + "(" + Array.join(paramDecls, ", ") + ") {");
  tLines.push("entry:");
  let mut callArgs: string[] = [];
  let mut j = 0;
  while (j < Array.len(sig.paramTypes)) {
    let conv = convertToType(st, mkVal("%raw." + to_string(j), "ptr", "any"), sig.paramTypes[j], sig.paramKinds[j], tLines);
    callArgs.push(sig.paramTypes[j] + " " + conv.reg);
    j = j + 1;
  }
  let resR = nextReg(st);
  tLines.push("  " + resR + " = call " + sig.retTy + " @" + fnSym + "(" + Array.join(callArgs, ", ") + ")");
  let boxed = boxValue(st, mkVal(resR, sig.retTy, sig.retKind), tLines);
  tLines.push("  ret ptr " + boxed.reg);
  tLines.push("}");

  let mut hd = st.helperDecls;
  hd.push(Array.join(tLines, "\n"));
  hd.push("");
  st.helperDecls = hd;
  st.regCounter = savedReg;
  return thunkName;
}

function getOrEmitExternThunk(st: EmitterState, extSym: string): string {
  let key = "__extern:" + extSym;
  if (Map.has(st.fnThunks, key)) {
    return Map.get(st.fnThunks, key);
  }
  let sig: ExtSig = Map.get(st.externSigs, extSym);
  let thunkName = ".extern_thunk." + sanitizeIdent(extSym);
  let _st = Map.set(st.fnThunks, key, thunkName);

  let savedReg = st.regCounter;
  st.regCounter = 1;
  let mut tLines: string[] = [];
  let mut paramDecls: string[] = [];
  let mut i = 0;
  while (i < Array.len(sig.paramTypes)) {
    paramDecls.push("ptr %raw." + to_string(i));
    i = i + 1;
  }
  tLines.push("define internal ptr @" + thunkName + "(" + Array.join(paramDecls, ", ") + ") {");
  tLines.push("entry:");
  let mut callArgs: string[] = [];
  let mut j = 0;
  while (j < Array.len(sig.paramTypes)) {
    callArgs.push(marshalToExternArg(st, mkVal("%raw." + to_string(j), "ptr", "any"), sig.paramTypes[j], sig.paramKinds[j], tLines));
    j = j + 1;
  }
  if (sig.retTy == "void") {
    tLines.push("  call void @" + sig.cSymbol + "(" + Array.join(callArgs, ", ") + ")");
    tLines.push("  ret ptr null");
  } else {
    let resR = nextReg(st);
    tLines.push("  " + resR + " = call " + sig.retTy + " @" + sig.cSymbol + "(" + Array.join(callArgs, ", ") + ")");
    let mut v = mkVal(resR, sig.retTy, sig.retKind);
    if (sig.retTy == "i32" || sig.retTy == "i64") {
      let dr = nextReg(st);
      tLines.push("  " + dr + " = sitofp " + sig.retTy + " " + resR + " to double");
      v = mkVal(dr, "double", "number");
    } else if (sig.retTy == "float") {
      let dr = nextReg(st);
      tLines.push("  " + dr + " = fpext float " + resR + " to double");
      v = mkVal(dr, "double", "number");
    }
    let boxed = boxValue(st, v, tLines);
    tLines.push("  ret ptr " + boxed.reg);
  }
  tLines.push("}");

  let mut hd = st.helperDecls;
  hd.push(Array.join(tLines, "\n"));
  hd.push("");
  st.helperDecls = hd;
  st.regCounter = savedReg;
  return thunkName;
}

function emitArgvBuffer(st: EmitterState, boxedArgs: CompiledVal[], lines: string[]): string {
  let n = Array.len(boxedArgs);
  if (n == 0) {
    return "null";
  }
  let argvPtr = nextReg(st);
  lines.push("  " + argvPtr + " = alloca [" + to_string(n) + " x ptr]");
  let mut i = 0;
  while (i < n) {
    let slot = nextReg(st);
    lines.push("  " + slot + " = getelementptr inbounds [" + to_string(n) + " x ptr], ptr " + argvPtr + ", i32 0, i32 " + to_string(i));
    lines.push("  store ptr " + boxedArgs[i].reg + ", ptr " + slot);
    i = i + 1;
  }
  return argvPtr;
}

// ============================================================================
// Pattern Matching Compilation
// ============================================================================

function getCtorMeta(st: EmitterState, name: string): { tag: number, arity: number, isBuiltinStd: boolean, builtinFn: string } {
  if (name == "Some" || name == "Option_Some") { return { tag: 0, arity: 1, isBuiltinStd: true, builtinFn: "Option_Some" }; }
  if (name == "None" || name == "Option_None") { return { tag: 1, arity: 0, isBuiltinStd: true, builtinFn: "Option_None" }; }
  if (name == "Ok" || name == "Result_Ok") { return { tag: 0, arity: 1, isBuiltinStd: true, builtinFn: "Result_Ok" }; }
  if (name == "Err" || name == "Result_Err") { return { tag: 1, arity: 1, isBuiltinStd: true, builtinFn: "Result_Err" }; }
  if (name == "Left" || name == "Either_Left") { return { tag: 0, arity: 1, isBuiltinStd: true, builtinFn: "Either_Left" }; }
  if (name == "Right" || name == "Either_Right") { return { tag: 1, arity: 1, isBuiltinStd: true, builtinFn: "Either_Right" }; }
  if (Map.has(st.adtCtors, name)) {
    let info: { tag: number, arity: number, adtName: string } = Map.get(st.adtCtors, name);
    return { tag: info.tag, arity: info.arity, isBuiltinStd: false, builtinFn: "" };
  }
  return { tag: hashTag(name), arity: 0, isBuiltinStd: false, builtinFn: "" };
}

function isWildOrVarPat(pat: AstPat): boolean {
  return match (pat) {
    PWild(_s) => true,
    PVar(_n, _s) => true,
    _ => false,
  };
}

function isCtorOrCtorAsPat(pat: AstPat): boolean {
  return match (pat) {
    PCtor(_n, _a, _s) => true,
    PAs(inner, _al, _s) => isCtorOrCtorAsPat(inner),
    _ => false,
  };
}

function extractCtorName(pat: AstPat): string {
  return match (pat) {
    PCtor(nm, _a, _s) => nm,
    PAs(inner, _al, _s) => extractCtorName(inner),
    _ => "",
  };
}

function isNumLitPat(pat: AstPat): boolean {
  return match (pat) {
    PLit(lk, _t, _s) => lk == "number",
    _ => false,
  };
}

function emitPatternMatch(
  st: EmitterState,
  val: CompiledVal,
  pat: AstPat,
  armEnvId: number,
  failLabel: string,
  lines: string[],
  checkTopCtorTag: boolean
): void {
  let _done = match (pat) {
    PWild(_s) => true,
    PRest(nm, _s) => {
      if (nm != "") {
        let slot = allocSlot(st, nm, "var");
        lines.push("  " + slot + " = alloca " + val.ty);
        lines.push("  store " + val.ty + " " + val.reg + ", ptr " + slot);
        envBind(st, armEnvId, nm, { slot: slot, ty: val.ty, kind: val.kind, isCell: false });
      }
      true
    },
    PVar(nm, _s) => {
      let slot = allocSlot(st, nm, "var");
      lines.push("  " + slot + " = alloca " + val.ty);
      lines.push("  store " + val.ty + " " + val.reg + ", ptr " + slot);
      envBind(st, armEnvId, nm, { slot: slot, ty: val.ty, kind: val.kind, isCell: false });
      true
    },
    PAs(inner, alias, _s) => {
      let slot = allocSlot(st, alias, "var");
      lines.push("  " + slot + " = alloca " + val.ty);
      lines.push("  store " + val.ty + " " + val.reg + ", ptr " + slot);
      envBind(st, armEnvId, alias, { slot: slot, ty: val.ty, kind: val.kind, isCell: false });
      emitPatternMatch(st, val, inner, armEnvId, failLabel, lines, checkTopCtorTag);
      true
    },
    PLit(lk, text, _s) => {
      let litVal = lk == "number"
        ? mkVal(formatDoubleLit(text), "double", "number")
        : lk == "boolean"
        ? mkVal(text == "true" ? "1" : "0", "i1", "bool")
        : lk == "string"
        ? emitStringPtr(st, text, lines)
        : mkVal("0.0", "double", "number");
      let lb = boxValue(st, val, lines);
      let rb = boxValue(st, litVal, lines);
      let cmp = nextReg(st);
      lines.push("  " + cmp + " = call i1 @_tl_eq_any(ptr " + lb.reg + ", ptr " + rb.reg + ")");
      let okLabel = "pat.ok." + to_string(nextLabelId(st));
      lines.push("  br i1 " + cmp + ", label %" + okLabel + ", label %" + failLabel);
      lines.push(okLabel + ":");
      st.curBlock = okLabel;
      true
    },
    PTuple(elems, _s) => {
      let dataField = nextReg(st);
      lines.push("  " + dataField + " = getelementptr inbounds %struct.Array, ptr " + val.reg + ", i32 0, i32 1");
      let dataPtr = nextReg(st);
      lines.push("  " + dataPtr + " = load ptr, ptr " + dataField);
      let mut j = 0;
      while (j < Array.len(elems)) {
        let subP = elems[j];
        let isW = match (subP) { PWild(_sw) => true, _ => false };
        if (!isW) {
          let elPtr = nextReg(st);
          lines.push("  " + elPtr + " = getelementptr inbounds ptr, ptr " + dataPtr + ", " + st.sizeType + " " + to_string(j));
          let elVal = nextReg(st);
          lines.push("  " + elVal + " = load ptr, ptr " + elPtr);
          emitPatternMatch(st, mkVal(elVal, "ptr", "any"), subP, armEnvId, failLabel, lines, true);
        }
        j = j + 1;
      }
      true
    },
    PRecord(fNames, subPats, _hr, _rn, _s) => {
      let scrutPtr = boxValue(st, val, lines);
      let mut j = 0;
      while (j < Array.len(fNames)) {
        let keyPtr = emitStringPtr(st, fNames[j], lines);
        let fReg = nextReg(st);
        lines.push("  " + fReg + " = call ptr @_tl_record_get(ptr " + scrutPtr.reg + ", ptr " + keyPtr.reg + ")");
        let subP = j < Array.len(subPats) ? subPats[j] : PVar(fNames[j], emptySpan());
        emitPatternMatch(st, mkVal(fReg, "ptr", "any"), subP, armEnvId, failLabel, lines, true);
        j = j + 1;
      }
      true
    },
    PCtor(name, args, _s) => {
      let meta = getCtorMeta(st, name);
      if (checkTopCtorTag) {
        let tf = nextReg(st);
        lines.push("  " + tf + " = getelementptr inbounds %struct.GADTValue, ptr " + val.reg + ", i32 0, i32 0");
        let tr = nextReg(st);
        lines.push("  " + tr + " = load i32, ptr " + tf);
        let ok = nextReg(st);
        lines.push("  " + ok + " = icmp eq i32 " + tr + ", " + to_string(meta.tag));
        let okLabel = "pat.ctor." + to_string(nextLabelId(st));
        lines.push("  br i1 " + ok + ", label %" + okLabel + ", label %" + failLabel);
        lines.push(okLabel + ":");
        st.curBlock = okLabel;
      }
      if (Array.len(args) > 0) {
        let mut payloadRaw = "";
        if (meta.isBuiltinStd) {
          payloadRaw = nextReg(st);
          lines.push("  " + payloadRaw + " = call ptr @_tl_adt_field(ptr " + val.reg + ", i32 0)");
        } else {
          let pf = nextReg(st);
          lines.push("  " + pf + " = getelementptr inbounds %struct.GADTValue, ptr " + val.reg + ", i32 0, i32 1");
          payloadRaw = nextReg(st);
          lines.push("  " + payloadRaw + " = load ptr, ptr " + pf);
        }
        if (Array.len(args) == 1) {
          let subP = args[0];
          let isW = match (subP) { PWild(_sw) => true, _ => false };
          if (!isW) {
            emitPatternMatch(st, mkVal(payloadRaw, "ptr", "any"), subP, armEnvId, failLabel, lines, true);
          }
        } else {
          let mut j = 0;
          while (j < Array.len(args)) {
            let subP = args[j];
            let isW = match (subP) { PWild(_sw) => true, _ => false };
            if (!isW) {
              let ep = nextReg(st);
              lines.push("  " + ep + " = getelementptr inbounds ptr, ptr " + payloadRaw + ", " + st.sizeType + " " + to_string(j));
              let er = nextReg(st);
              lines.push("  " + er + " = load ptr, ptr " + ep);
              emitPatternMatch(st, mkVal(er, "ptr", "any"), subP, armEnvId, failLabel, lines, true);
            }
            j = j + 1;
          }
        }
      }
      true
    },
  };
}

// ============================================================================
// Mutating LineBuffer Helpers + Expression & Control-Flow Compiler
// ============================================================================

type LineBuf = {
  mut lines: string[]
};

function emitCtorValue(st: EmitterState, ctorName: string, argNodes: AstNode[], envId: number, buf: LineBuf): CompiledVal {
  let meta = getCtorMeta(st, ctorName);
  if (meta.isBuiltinStd) {
    if (meta.arity == 0) {
      let r = nextReg(st);
      buf.lines.push("  " + r + " = call ptr @" + meta.builtinFn + "()");
      return mkVal(r, "ptr", "adt");
    }
    let a0 = Array.len(argNodes) > 0
      ? compileExpr(st, argNodes[0], envId, buf)
      : mkVal("null", "ptr", "any");
    if (a0.terminated) { return a0; }
    let boxed = boxValue(st, a0, buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @" + meta.builtinFn + "(ptr " + boxed.reg + ")");
    return mkVal(r, "ptr", "adt");
  }

  let mut cArgs: CompiledVal[] = [];
  let mut i = 0;
  while (i < Array.len(argNodes)) {
    let r = compileExpr(st, argNodes[i], envId, buf);
    if (r.terminated) { return r; }
    cArgs.push(boxValue(st, r, buf.lines));
    i = i + 1;
  }

  let memR = nextReg(st);
  buf.lines.push("  " + memR + " = call ptr @malloc(" + st.sizeType + " 16) ; ctor:" + ctorName);
  let tagP = nextReg(st);
  buf.lines.push("  " + tagP + " = getelementptr inbounds %struct.GADTValue, ptr " + memR + ", i32 0, i32 0");
  buf.lines.push("  store i32 " + to_string(meta.tag) + ", ptr " + tagP);
  let payP = nextReg(st);
  buf.lines.push("  " + payP + " = getelementptr inbounds %struct.GADTValue, ptr " + memR + ", i32 0, i32 1");

  let n = Array.len(cArgs);
  if (n == 0) {
    buf.lines.push("  store ptr null, ptr " + payP);
  } else if (n == 1) {
    buf.lines.push("  store ptr " + cArgs[0].reg + ", ptr " + payP);
  } else {
    let arrSize = n * st.ptrSize;
    let pMem = nextReg(st);
    buf.lines.push("  " + pMem + " = call ptr @malloc(" + st.sizeType + " " + to_string(arrSize) + ")");
    let mut j = 0;
    while (j < n) {
      let slot = nextReg(st);
      buf.lines.push("  " + slot + " = getelementptr inbounds ptr, ptr " + pMem + ", " + st.sizeType + " " + to_string(j));
      buf.lines.push("  store ptr " + cArgs[j].reg + ", ptr " + slot);
      j = j + 1;
    }
    buf.lines.push("  store ptr " + pMem + ", ptr " + payP);
  }
  return mkVal(memR, "ptr", "adt");
}

function compileLambdaExpr(
  st: EmitterState,
  selfParam: string,
  params: AstParam[],
  body: AstNode,
  outerEnvId: number,
  buf: LineBuf
): CompiledVal {
  let mut effParams: AstParam[] = [];
  if (selfParam != "") {
    effParams.push({ name: selfParam, hasType: false, isOptional: false, ty: TENamed("any", [], emptySpan()), span: emptySpan() });
  }
  let mut pi = 0;
  while (pi < Array.len(params)) {
    effParams.push(params[pi]);
    pi = pi + 1;
  }

  let boundMap = Map.new();
  let mut bi = 0;
  while (bi < Array.len(effParams)) {
    let _s = Map.set(boundMap, effParams[bi].name, 1);
    bi = bi + 1;
  }
  let rawFree = Map.new();
  collectFreeVarsAst(body, boundMap, rawFree);
  let rawKeys = Map.keys(rawFree);
  let mut freeVars: string[] = [];
  let mut fi = 0;
  while (fi < Array.len(rawKeys)) {
    let k = rawKeys[fi];
    if (Array.len(envFind(st, outerEnvId, k)) > 0) {
      freeVars.push(k);
    }
    fi = fi + 1;
  }

  let lamId = st.lambdaCounter;
  st.lambdaCounter = lamId + 1;
  let lamName = ".lambda_" + to_string(lamId);

  let savedReg = st.regCounter;
  let savedBlock = st.curBlock;
  let savedSlots = st.usedSlots;
  let savedRetTy = st.curFnRetTy;
  let savedRetKind = st.curFnRetKind;
  let savedLoops = st.loopStack;

  st.regCounter = 1;
  st.curBlock = "entry";
  st.usedSlots = Map.new();
  st.curFnRetTy = "ptr";
  st.curFnRetKind = "any";
  st.loopStack = [];

  let lamEnvId = allocEnvFrame(st, -1);
  let lbuf: LineBuf = { lines: [] };
  let mut pDecls: string[] = ["ptr %__env"];
  let mut i = 0;
  while (i < Array.len(effParams)) {
    pDecls.push("ptr %arg." + sanitizeIdent(effParams[i].name));
    i = i + 1;
  }
  lbuf.lines.push("define internal ptr @" + lamName + "(" + Array.join(pDecls, ", ") + ") {");
  lbuf.lines.push("entry:");

  let mut j = 0;
  while (j < Array.len(effParams)) {
    let ep = effParams[j];
    let pInfo = ep.hasType ? astTypeToLLVM(ep.ty) : { ty: "ptr", kind: "any" };
    let argReg = "%arg." + sanitizeIdent(ep.name);
    let needsCell = Map.has(st.capturedVars, ep.name) && Map.has(st.assignedVars, ep.name);
    if (needsCell) {
      let cell = nextReg(st);
      lbuf.lines.push("  " + cell + " = call ptr @_tl_cell_new(ptr " + argReg + ")");
      let addrSlot = allocSlot(st, ep.name, "addr");
      lbuf.lines.push("  " + addrSlot + " = alloca ptr");
      lbuf.lines.push("  store ptr " + cell + ", ptr " + addrSlot);
      envBind(st, lamEnvId, ep.name, { slot: addrSlot, ty: pInfo.ty, kind: pInfo.kind, isCell: true });
    } else {
      let conv = convertToType(st, mkVal(argReg, "ptr", "any"), pInfo.ty, pInfo.kind, lbuf.lines);
      let addrSlot = allocSlot(st, ep.name, "addr");
      lbuf.lines.push("  " + addrSlot + " = alloca " + pInfo.ty);
      lbuf.lines.push("  store " + pInfo.ty + " " + conv.reg + ", ptr " + addrSlot);
      envBind(st, lamEnvId, ep.name, { slot: addrSlot, ty: pInfo.ty, kind: pInfo.kind, isCell: false });
    }
    j = j + 1;
  }

  let mut ci = 0;
  while (ci < Array.len(freeVars)) {
    let capName = freeVars[ci];
    let outerB = envFind(st, outerEnvId, capName)[0];
    let capRaw = nextReg(st);
    lbuf.lines.push("  " + capRaw + " = call ptr @_tl_env_get(ptr %__env, i32 " + to_string(ci) + ")");
    if (outerB.isCell) {
      let slot = allocSlot(st, capName, "var");
      lbuf.lines.push("  " + slot + " = alloca ptr");
      lbuf.lines.push("  store ptr " + capRaw + ", ptr " + slot);
      envBind(st, lamEnvId, capName, { slot: slot, ty: outerB.ty, kind: outerB.kind, isCell: true });
    } else {
      let conv = convertToType(st, mkVal(capRaw, "ptr", "any"), outerB.ty, outerB.kind, lbuf.lines);
      let slot = allocSlot(st, capName, "var");
      lbuf.lines.push("  " + slot + " = alloca " + outerB.ty);
      lbuf.lines.push("  store " + outerB.ty + " " + conv.reg + ", ptr " + slot);
      envBind(st, lamEnvId, capName, { slot: slot, ty: outerB.ty, kind: outerB.kind, isCell: false });
    }
    ci = ci + 1;
  }

  let bodyRes = compileExpr(st, body, lamEnvId, lbuf);
  if (!bodyRes.terminated) {
    let retConv = boxValue(st, bodyRes, lbuf.lines);
    lbuf.lines.push("  ret ptr " + retConv.reg);
  }
  lbuf.lines.push("}");

  let mut hd = st.helperDecls;
  hd.push(Array.join(lbuf.lines, "\n"));
  hd.push("");
  st.helperDecls = hd;

  st.regCounter = savedReg;
  st.curBlock = savedBlock;
  st.usedSlots = savedSlots;
  st.curFnRetTy = savedRetTy;
  st.curFnRetKind = savedRetKind;
  st.loopStack = savedLoops;

  // Pack environment in caller
  let mut envReg = "null";
  if (Array.len(freeVars) > 0) {
    envReg = nextReg(st);
    buf.lines.push("  " + envReg + " = call ptr @_tl_env_alloc(i32 " + to_string(Array.len(freeVars)) + ")");
    let mut k = 0;
    while (k < Array.len(freeVars)) {
      let capName = freeVars[k];
      let b = envFind(st, outerEnvId, capName)[0];
      if (b.isCell) {
        let cellP = nextReg(st);
        buf.lines.push("  " + cellP + " = load ptr, ptr " + b.slot);
        buf.lines.push("  call void @_tl_env_set(ptr " + envReg + ", i32 " + to_string(k) + ", ptr " + cellP + ")");
      } else {
        let loaded = nextReg(st);
        buf.lines.push("  " + loaded + " = load " + b.ty + ", ptr " + b.slot);
        let boxed = boxValue(st, mkVal(loaded, b.ty, b.kind), buf.lines);
        buf.lines.push("  call void @_tl_env_set(ptr " + envReg + ", i32 " + to_string(k) + ", ptr " + boxed.reg + ")");
      }
      k = k + 1;
    }
  }

  let closR = nextReg(st);
  buf.lines.push("  " + closR + " = call ptr @_tl_make_closure(ptr @" + lamName + ", ptr " + envReg + ")");
  return mkVal(closR, "ptr", "closure");
}

function compileNamedCall(st: EmitterState, rawName: string, args: AstNode[], envId: number, buf: LineBuf): CompiledVal {
  // Normalize dotted stdlib names like Option.Some -> Option_Some, Array.len -> Array_len
  let name = String.replaceAll(rawName, ".", "_");

  if (name == "println" || name == "print") {
    let hasNl = name == "println";
    if (Array.len(args) > 0) {
      let argRes = compileExpr(st, args[0], envId, buf);
      if (argRes.terminated) { return argRes; }
      emitPrint(st, argRes, hasNl, buf.lines);
    }
    return mkVal("0.0", "double", "number");
  }

  // User-defined top-level / module function call
  if (Map.has(st.funcSigs, name)) {
    let sig: FnSig = Map.get(st.funcSigs, name);
    let mut argList: string[] = [];
    let mut i = 0;
    while (i < Array.len(sig.paramTypes)) {
      let pTy = sig.paramTypes[i];
      let pKind = sig.paramKinds[i];
      let aVal = i < Array.len(args)
        ? compileExpr(st, args[i], envId, buf)
        : mkVal(defaultLit(pTy), pTy, pKind);
      if (aVal.terminated) { return aVal; }
      let conv = convertToType(st, aVal, pTy, pKind, buf.lines);
      argList.push(pTy + " " + conv.reg);
      i = i + 1;
    }
    let cr = nextReg(st);
    buf.lines.push("  " + cr + " = call " + sig.retTy + " @" + sig.sym + "(" + Array.join(argList, ", ") + ")");
    return mkVal(cr, sig.retTy, sig.retKind);
  }

  if (name == "to_string" && Array.len(args) > 0) {
    let ar = compileExpr(st, args[0], envId, buf);
    if (ar.terminated) { return ar; }
    return ensureString(st, ar, buf.lines);
  }

  if (name == "concat" && Array.len(args) >= 2) {
    let a0 = compileExpr(st, args[0], envId, buf);
    if (a0.terminated) { return a0; }
    let a1 = compileExpr(st, args[1], envId, buf);
    if (a1.terminated) { return a1; }
    return emitStringConcat(st, a0, a1, buf.lines);
  }

  // Math intrinsics
  if ((name == "Math_sqrt" || name == "sqrt") && Array.len(args) >= 1) {
    let d = ensureDouble(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @llvm.sqrt.f64(double " + d.reg + ")");
    return mkVal(r, "double", "number");
  }
  if ((name == "Math_floor" || name == "floor") && Array.len(args) >= 1) {
    let d = ensureDouble(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @llvm.floor.f64(double " + d.reg + ")");
    return mkVal(r, "double", "number");
  }
  if ((name == "Math_ceil" || name == "ceil") && Array.len(args) >= 1) {
    let d = ensureDouble(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @llvm.ceil.f64(double " + d.reg + ")");
    return mkVal(r, "double", "number");
  }
  if ((name == "Math_abs" || name == "abs" || name == "fabs") && Array.len(args) >= 1) {
    let d = ensureDouble(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @llvm.fabs.f64(double " + d.reg + ")");
    return mkVal(r, "double", "number");
  }
  if ((name == "Math_sin" || name == "sin") && Array.len(args) >= 1) {
    let d = ensureDouble(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @llvm.sin.f64(double " + d.reg + ")");
    return mkVal(r, "double", "number");
  }
  if ((name == "Math_cos" || name == "cos") && Array.len(args) >= 1) {
    let d = ensureDouble(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @llvm.cos.f64(double " + d.reg + ")");
    return mkVal(r, "double", "number");
  }
  if ((name == "Math_round" || name == "round") && Array.len(args) >= 1) {
    let d = ensureDouble(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @llvm.round.f64(double " + d.reg + ")");
    return mkVal(r, "double", "number");
  }
  if ((name == "Math_pow" || name == "pow") && Array.len(args) >= 2) {
    let a0 = ensureDouble(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = ensureDouble(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @llvm.pow.f64(double " + a0.reg + ", double " + a1.reg + ")");
    return mkVal(r, "double", "number");
  }
  if ((name == "Math_min" || name == "min" || name == "Math_max" || name == "max" || name == "Math_atan2" || name == "atan2") && Array.len(args) >= 2) {
    let canon = String.startsWith(name, "Math_") ? name : ("Math_" + name);
    let a0 = ensureDouble(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = ensureDouble(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @" + canon + "(double " + a0.reg + ", double " + a1.reg + ")");
    return mkVal(r, "double", "number");
  }
  if ((name == "Math_log" || name == "log") && Array.len(args) >= 1) {
    let a0 = ensureDouble(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @Math_log(double " + a0.reg + ")");
    return mkVal(r, "double", "number");
  }
  if (name == "Math_random" || name == "random") {
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @Math_random()");
    return mkVal(r, "double", "number");
  }
  if ((name == "Math_bitwise_and" || name == "Math_bitwise_or" || name == "Math_bitwise_xor" || name == "Math_bitwise_shl" || name == "Math_bitwise_shr") && Array.len(args) >= 2) {
    let a0 = ensureDouble(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = ensureDouble(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @" + name + "(double " + a0.reg + ", double " + a1.reg + ")");
    return mkVal(r, "double", "number");
  }
  if (name == "Math_bitwise_not" && Array.len(args) >= 1) {
    let a0 = ensureDouble(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @Math_bitwise_not(double " + a0.reg + ")");
    return mkVal(r, "double", "number");
  }

  // Length & Parsing
  if ((name == "len" || name == "length" || name == "Array_len" || name == "Array_length" || name == "String_len") && Array.len(args) >= 1) {
    let ar = compileExpr(st, args[0], envId, buf);
    if (ar.terminated) { return ar; }
    let boxed = boxValue(st, ar, buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @len(ptr " + boxed.reg + ")");
    return mkVal(r, "double", "number");
  }
  if ((name == "parse_int" || name == "String_parseInt") && Array.len(args) >= 1) {
    let ar = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @parse_int(ptr " + ar.reg + ")");
    return mkVal(r, "double", "number");
  }
  if ((name == "parse_float" || name == "String_parseFloat") && Array.len(args) >= 1) {
    let ar = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @parse_float(ptr " + ar.reg + ")");
    return mkVal(r, "double", "number");
  }
  if (name == "time_now" || name == "Date_now") {
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @time_now()");
    return mkVal(r, "double", "number");
  }

  // Array stdlib helpers
  if ((name == "map" || name == "filter" || name == "flatMap" || name == "Array_map" || name == "Array_filter" || name == "Array_flatMap") && Array.len(args) >= 2) {
    let a0 = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = boxValue(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @" + name + "(ptr " + a0.reg + ", ptr " + a1.reg + ")");
    return mkVal(r, "ptr", "array");
  }
  if (name == "Array_reduce" && Array.len(args) >= 3) {
    let a0 = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = boxValue(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let a2 = boxValue(st, compileExpr(st, args[2], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @Array_reduce(ptr " + a0.reg + ", ptr " + a1.reg + ", ptr " + a2.reg + ")");
    return mkVal(r, "ptr", "any");
  }
  if (name == "Array_push" && Array.len(args) >= 2) {
    let a0 = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = boxValue(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @Array_push(ptr " + a0.reg + ", ptr " + a1.reg + ")");
    return mkVal(r, "ptr", "array");
  }
  if (name == "Array_pop" && Array.len(args) >= 1) {
    let a0 = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @Array_pop(ptr " + a0.reg + ")");
    return mkVal(r, "ptr", "any");
  }
  if (name == "Array_concat" && Array.len(args) >= 2) {
    let a0 = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = boxValue(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @Array_concat(ptr " + a0.reg + ", ptr " + a1.reg + ")");
    return mkVal(r, "ptr", "array");
  }
  if ((name == "Array_slice" || name == "slice") && Array.len(args) >= 2) {
    let a0 = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let sD = ensureDouble(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let mut eReg = "";
    if (Array.len(args) >= 3) {
      eReg = ensureDouble(st, compileExpr(st, args[2], envId, buf), buf.lines).reg;
    } else {
      eReg = nextReg(st);
      buf.lines.push("  " + eReg + " = call double @len(ptr " + a0.reg + ")");
    }
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @Array_slice(ptr " + a0.reg + ", double " + sD.reg + ", double " + eReg + ")");
    return mkVal(r, "ptr", "array");
  }
  if (name == "Array_join" && Array.len(args) >= 1) {
    let a0 = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let delim = Array.len(args) >= 2
      ? ensureString(st, compileExpr(st, args[1], envId, buf), buf.lines)
      : emitStringPtr(st, "", buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @Array_join(ptr " + a0.reg + ", ptr " + delim.reg + ")");
    return mkVal(r, "ptr", "string");
  }
  if ((name == "Array_reverse" || name == "Array_sort") && Array.len(args) >= 1) {
    let a0 = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @" + name + "(ptr " + a0.reg + ")");
    return mkVal(r, "ptr", "array");
  }
  if (name == "Array_includes" && Array.len(args) >= 2) {
    let a0 = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = boxValue(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call i1 @Array_includes(ptr " + a0.reg + ", ptr " + a1.reg + ")");
    return mkVal(r, "i1", "bool");
  }
  if (name == "Array_indexOf" && Array.len(args) >= 2) {
    let a0 = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = boxValue(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @Array_indexOf(ptr " + a0.reg + ", ptr " + a1.reg + ")");
    return mkVal(r, "double", "number");
  }
  if (name == "Array_find" && Array.len(args) >= 2) {
    let a0 = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = boxValue(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @Array_find(ptr " + a0.reg + ", ptr " + a1.reg + ")");
    return mkVal(r, "ptr", "any");
  }
  if ((name == "Array_some" || name == "Array_every") && Array.len(args) >= 2) {
    let a0 = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = boxValue(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call i1 @" + name + "(ptr " + a0.reg + ", ptr " + a1.reg + ")");
    return mkVal(r, "i1", "bool");
  }
  if (name == "Array_range" && Array.len(args) >= 2) {
    let a0 = ensureDouble(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = ensureDouble(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @Array_range(double " + a0.reg + ", double " + a1.reg + ")");
    return mkVal(r, "ptr", "array");
  }

  // String stdlib helpers
  if (name == "String_concat" && Array.len(args) >= 2) {
    let a0 = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = ensureString(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @String_concat(ptr " + a0.reg + ", ptr " + a1.reg + ")");
    return mkVal(r, "ptr", "string");
  }
  if ((name == "String_trim" || name == "String_toUpperCase" || name == "String_toUpper" || name == "String_toLowerCase" || name == "String_toLower") && Array.len(args) >= 1) {
    let a0 = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let sym = name == "String_toUpper" ? "String_toUpperCase" : (name == "String_toLower" ? "String_toLowerCase" : name);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @" + sym + "(ptr " + a0.reg + ")");
    return mkVal(r, "ptr", "string");
  }
  if (name == "String_split" && Array.len(args) >= 2) {
    let a0 = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = ensureString(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @String_split(ptr " + a0.reg + ", ptr " + a1.reg + ")");
    return mkVal(r, "ptr", "array");
  }
  if ((name == "String_slice" || name == "String_substring") && Array.len(args) >= 2) {
    let a0 = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let sD = ensureDouble(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let mut eReg = "";
    if (Array.len(args) >= 3) {
      eReg = ensureDouble(st, compileExpr(st, args[2], envId, buf), buf.lines).reg;
    } else {
      eReg = nextReg(st);
      buf.lines.push("  " + eReg + " = call double @len(ptr " + a0.reg + ")");
    }
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @" + name + "(ptr " + a0.reg + ", double " + sD.reg + ", double " + eReg + ")");
    return mkVal(r, "ptr", "string");
  }
  if ((name == "String_contains" || name == "String_startsWith" || name == "String_endsWith") && Array.len(args) >= 2) {
    let a0 = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = ensureString(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call i1 @" + name + "(ptr " + a0.reg + ", ptr " + a1.reg + ")");
    return mkVal(r, "i1", "bool");
  }
  if ((name == "String_indexOf" || name == "String_lastIndexOf") && Array.len(args) >= 2) {
    let a0 = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = ensureString(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @" + name + "(ptr " + a0.reg + ", ptr " + a1.reg + ")");
    return mkVal(r, "double", "number");
  }
  if ((name == "String_replace" || name == "String_replaceAll") && Array.len(args) >= 3) {
    let a0 = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = ensureString(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let a2 = ensureString(st, compileExpr(st, args[2], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @" + name + "(ptr " + a0.reg + ", ptr " + a1.reg + ", ptr " + a2.reg + ")");
    return mkVal(r, "ptr", "string");
  }
  if (name == "String_repeat" && Array.len(args) >= 2) {
    let a0 = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = ensureDouble(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @String_repeat(ptr " + a0.reg + ", double " + a1.reg + ")");
    return mkVal(r, "ptr", "string");
  }
  if ((name == "String_padStart" || name == "String_padEnd") && Array.len(args) >= 2) {
    let a0 = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let a1 = ensureDouble(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let pad = Array.len(args) >= 3
      ? ensureString(st, compileExpr(st, args[2], envId, buf), buf.lines)
      : emitStringPtr(st, " ", buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @" + name + "(ptr " + a0.reg + ", double " + a1.reg + ", ptr " + pad.reg + ")");
    return mkVal(r, "ptr", "string");
  }
  if (name == "String_isEmpty" && Array.len(args) >= 1) {
    let a0 = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call i1 @String_isEmpty(ptr " + a0.reg + ")");
    return mkVal(r, "i1", "bool");
  }
  if ((name == "String_charCodeAt" || name == "char_code") && Array.len(args) >= 1) {
    let s = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let idx = Array.len(args) >= 2
      ? ensureDouble(st, compileExpr(st, args[1], envId, buf), buf.lines)
      : mkVal("0.0", "double", "number");
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @String_charCodeAt(ptr " + s.reg + ", double " + idx.reg + ")");
    return mkVal(r, "double", "number");
  }
  if ((name == "String_fromCharCode" || name == "from_char_code") && Array.len(args) >= 1) {
    let c = ensureDouble(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @String_fromCharCode(double " + c.reg + ")");
    return mkVal(r, "ptr", "string");
  }

  // Map / Set / JSON
  if (name == "Map_new") {
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @Map_new()");
    return mkVal(r, "ptr", "any");
  }
  if (name == "Map_set" && Array.len(args) >= 3) {
    let m = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let k = ensureString(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let v = boxValue(st, compileExpr(st, args[2], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @Map_set(ptr " + m.reg + ", ptr " + k.reg + ", ptr " + v.reg + ")");
    return mkVal(r, "ptr", "any");
  }
  if (name == "Map_get" && Array.len(args) >= 2) {
    let m = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let k = ensureString(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @Map_get(ptr " + m.reg + ", ptr " + k.reg + ")");
    return mkVal(r, "ptr", "any");
  }
  if ((name == "Map_has" || name == "Map_delete") && Array.len(args) >= 2) {
    let m = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let k = ensureString(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call i1 @" + name + "(ptr " + m.reg + ", ptr " + k.reg + ")");
    return mkVal(r, "i1", "bool");
  }
  if ((name == "Map_keys" || name == "Map_values" || name == "Map_entries") && Array.len(args) >= 1) {
    let m = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @" + name + "(ptr " + m.reg + ")");
    return mkVal(r, "ptr", "array");
  }
  if (name == "Map_size" && Array.len(args) >= 1) {
    let m = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @Map_size(ptr " + m.reg + ")");
    return mkVal(r, "double", "number");
  }
  if (name == "Map_clear" && Array.len(args) >= 1) {
    let m = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    buf.lines.push("  call void @Map_clear(ptr " + m.reg + ")");
    return mkVal("0.0", "double", "number");
  }

  if (name == "Set_new") {
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @Set_new()");
    return mkVal(r, "ptr", "any");
  }
  if (name == "Set_add" && Array.len(args) >= 2) {
    let s = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let v = boxValue(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @Set_add(ptr " + s.reg + ", ptr " + v.reg + ")");
    return mkVal(r, "ptr", "any");
  }
  if ((name == "Set_has" || name == "Set_delete") && Array.len(args) >= 2) {
    let s = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let v = boxValue(st, compileExpr(st, args[1], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call i1 @" + name + "(ptr " + s.reg + ", ptr " + v.reg + ")");
    return mkVal(r, "i1", "bool");
  }
  if (name == "Set_values" && Array.len(args) >= 1) {
    let s = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @Set_values(ptr " + s.reg + ")");
    return mkVal(r, "ptr", "array");
  }
  if (name == "Set_size" && Array.len(args) >= 1) {
    let s = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @Set_size(ptr " + s.reg + ")");
    return mkVal(r, "double", "number");
  }
  if (name == "Set_clear" && Array.len(args) >= 1) {
    let s = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    buf.lines.push("  call void @Set_clear(ptr " + s.reg + ")");
    return mkVal("0.0", "double", "number");
  }

  if (name == "JSON_parse" && Array.len(args) >= 1) {
    let s = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @JSON_parse(ptr " + s.reg + ")");
    return mkVal(r, "ptr", "any");
  }
  if (name == "JSON_stringify" && Array.len(args) >= 1) {
    let v = boxValue(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @JSON_stringify(ptr " + v.reg + ")");
    return mkVal(r, "ptr", "string");
  }

  // OS / FS / IO / Arena
  if (name == "OS_args" || name == "args") {
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @OS_args()");
    return mkVal(r, "ptr", "array");
  }
  if (name == "OS_argCount" || name == "arg_count") {
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call double @OS_argCount()");
    return mkVal(r, "double", "number");
  }
  if (name == "OS_env" && Array.len(args) >= 1) {
    let k = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @OS_env(ptr " + k.reg + ")");
    return mkVal(r, "ptr", "string");
  }
  if ((name == "OS_exit" || name == "exit") && Array.len(args) >= 1) {
    let c = ensureDouble(st, compileExpr(st, args[0], envId, buf), buf.lines);
    buf.lines.push("  call void @OS_exit(double " + c.reg + ")");
    return mkVal("0.0", "double", "number");
  }
  if (name == "OS_sleep" && Array.len(args) >= 1) {
    let ms = ensureDouble(st, compileExpr(st, args[0], envId, buf), buf.lines);
    buf.lines.push("  call void @OS_sleep(double " + ms.reg + ")");
    return mkVal("0.0", "double", "number");
  }
  if ((name == "FS_readFile" || name == "read_file") && Array.len(args) >= 1) {
    let p = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @FS_readFile(ptr " + p.reg + ")");
    return mkVal(r, "ptr", "string");
  }
  if ((name == "FS_writeFile" || name == "write_file") && Array.len(args) >= 2) {
    let p = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let c = ensureString(st, compileExpr(st, args[1], envId, buf), buf.lines);
    buf.lines.push("  call void @FS_writeFile(ptr " + p.reg + ", ptr " + c.reg + ")");
    return mkVal("0.0", "double", "number");
  }
  if ((name == "FS_exists" || name == "FS_mkdir" || name == "FS_remove") && Array.len(args) >= 1) {
    let p = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call i1 @" + name + "(ptr " + p.reg + ")");
    return mkVal(r, "i1", "bool");
  }
  if (name == "FS_readDir" && Array.len(args) >= 1) {
    let p = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @FS_readDir(ptr " + p.reg + ")");
    return mkVal(r, "ptr", "array");
  }
  if ((name == "IO_eprintln" || name == "eprintln") && Array.len(args) >= 1) {
    let m = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    buf.lines.push("  call void @IO_eprintln(ptr " + m.reg + ")");
    return mkVal("0.0", "double", "number");
  }
  if (name == "IO_readLine" || name == "IO_readAll") {
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @" + name + "()");
    return mkVal(r, "ptr", "string");
  }
  if (name == "IO_prompt" && Array.len(args) >= 1) {
    let m = ensureString(st, compileExpr(st, args[0], envId, buf), buf.lines);
    let r = nextReg(st);
    buf.lines.push("  " + r + " = call ptr @IO_prompt(ptr " + m.reg + ")");
    return mkVal(r, "ptr", "string");
  }
  if (name == "tl_frame_begin" || name == "tl_frame_end") {
    buf.lines.push("  call void @" + name + "()");
    return mkVal("0.0", "double", "number");
  }

  // User-declared extern C functions
  if (Map.has(st.externSigs, name)) {
    let sig: ExtSig = Map.get(st.externSigs, name);
    let mut argList: string[] = [];
    let mut i = 0;
    while (i < Array.len(sig.paramTypes)) {
      let tTy = sig.paramTypes[i];
      let tKind = sig.paramKinds[i];
      let aVal = i < Array.len(args)
        ? compileExpr(st, args[i], envId, buf)
        : mkVal(tTy == "ptr" ? "null" : (tTy == "i1" ? "0" : "0.0"), tTy == "ptr" ? "ptr" : (tTy == "i1" ? "i1" : "double"), tKind);
      if (aVal.terminated) { return aVal; }
      argList.push(marshalToExternArg(st, aVal, tTy, tKind, buf.lines));
      i = i + 1;
    }
    if (sig.retTy == "void") {
      buf.lines.push("  call void @" + sig.cSymbol + "(" + Array.join(argList, ", ") + ")");
      return mkVal("0.0", "double", "number");
    }
    let cr = nextReg(st);
    buf.lines.push("  " + cr + " = call " + sig.retTy + " @" + sig.cSymbol + "(" + Array.join(argList, ", ") + ")");
    if (sig.retTy == "i32" || sig.retTy == "i64") {
      let dr = nextReg(st);
      buf.lines.push("  " + dr + " = sitofp " + sig.retTy + " " + cr + " to double");
      return mkVal(dr, "double", "number");
    }
    if (sig.retTy == "float") {
      let dr = nextReg(st);
      buf.lines.push("  " + dr + " = fpext float " + cr + " to double");
      return mkVal(dr, "double", "number");
    }
    return mkVal(cr, sig.retTy, sig.retKind);
  }

  // ADT Constructor call
  let baseName = rawName;
  if (Map.has(st.adtCtors, baseName) || baseName == "Some" || baseName == "None" || baseName == "Ok" || baseName == "Err" || baseName == "Left" || baseName == "Right" || name == "Option_Some" || name == "Option_None" || name == "Result_Ok" || name == "Result_Err" || name == "Either_Left" || name == "Either_Right") {
    return emitCtorValue(st, Map.has(st.adtCtors, baseName) ? baseName : name, args, envId, buf);
  }

  // Builtin Option / Result / Either higher-order helpers
  let mut boxedArgs: string[] = [];
  let mut bi = 0;
  while (bi < Array.len(args)) {
    let av = compileExpr(st, args[bi], envId, buf);
    if (av.terminated) { return av; }
    let bx = boxValue(st, av, buf.lines);
    boxedArgs.push("ptr " + bx.reg);
    bi = bi + 1;
  }
  let cr = nextReg(st);
  buf.lines.push("  " + cr + " = call ptr @" + name + "(" + Array.join(boxedArgs, ", ") + ")");
  return mkVal(cr, "ptr", "any");
}

function resolveStaticModuleCallee(st: EmitterState, obj: AstNode, method: string): string {
  return match (obj) {
    EVar(nm, mp, _sp) => {
      let full = Array.len(mp) > 0 ? (Array.join(mp, ".") + "." + nm) : nm;
      if (full == "Math" || full == "String" || full == "Array" || full == "Map" || full == "Set" || full == "JSON" || full == "OS" || full == "FS" || full == "IO" || full == "Option" || full == "Result" || full == "Either" || Map.has(st.modAliases, full)) {
        full + "_" + method
      } else {
        ""
      }
    },
    _ => "",
  };
}

function compileExpr(st: EmitterState, expr: AstNode, envId: number, buf: LineBuf): CompiledVal {
  return match (expr) {
    ELitNum(txt, _s) => mkVal(formatDoubleLit(txt), "double", "number"),
    ELitBool(v, _s) => mkVal(v ? "1" : "0", "i1", "bool"),
    ELitStr(txt, _s) => emitStringPtr(st, txt, buf.lines),
    ELitNull(_s) => mkVal("0.0", "double", "number"),
    EErr(_m, _s) => mkVal("0.0", "double", "number"),
    EHole(_n, _s) => mkVal("0.0", "double", "number"),

    EVar(name, modPath, _s) => {
      if (Array.len(modPath) > 0) {
        let joined = Array.join(modPath, "_") + "_" + name;
        if (joined == "Math_PI") {
          return mkVal("3.141592653589793", "double", "number");
        }
        if (Map.has(st.adtCtors, name) && !Map.has(st.funcSigs, joined)) {
          return emitCtorValue(st, name, [], envId, buf);
        }
        if (joined == "Option_None") {
          return emitCtorValue(st, "Option_None", [], envId, buf);
        }
        if (Map.has(st.globalSyms, joined)) {
          let gb: { globalSym: string, kind: string } = Map.get(st.globalSyms, joined);
          let r = nextReg(st);
          buf.lines.push("  " + r + " = load ptr, ptr " + gb.globalSym);
          return mkVal(r, "ptr", gb.kind);
        }
        if (Map.has(st.funcSigs, joined)) {
          let ts = getOrEmitFnThunk(st, joined);
          let cr = nextReg(st);
          buf.lines.push("  " + cr + " = call ptr @_tl_make_fn_ref(ptr @" + ts + ")");
          return mkVal(cr, "ptr", "closure");
        }
        if (Map.has(st.externSigs, joined)) {
          let ts = getOrEmitExternThunk(st, joined);
          let cr = nextReg(st);
          buf.lines.push("  " + cr + " = call ptr @_tl_make_fn_ref(ptr @" + ts + ")");
          return mkVal(cr, "ptr", "closure");
        }
      }

      let localFound = envFind(st, envId, name);
      if (Array.len(localFound) > 0) {
        let b = localFound[0];
        if (b.isCell) {
          let cellR = nextReg(st);
          buf.lines.push("  " + cellR + " = load ptr, ptr " + b.slot);
          let rawR = nextReg(st);
          buf.lines.push("  " + rawR + " = call ptr @_tl_cell_get(ptr " + cellR + ")");
          return convertToType(st, mkVal(rawR, "ptr", "any"), b.ty, b.kind, buf.lines);
        }
        let r = nextReg(st);
        buf.lines.push("  " + r + " = load " + b.ty + ", ptr " + b.slot);
        return mkVal(r, b.ty, b.kind);
      }

      if (name == "Math_PI") {
        return mkVal("3.141592653589793", "double", "number");
      }
      if (Map.has(st.globalSyms, name)) {
        let gb: { globalSym: string, kind: string } = Map.get(st.globalSyms, name);
        let r = nextReg(st);
        buf.lines.push("  " + r + " = load ptr, ptr " + gb.globalSym);
        return mkVal(r, "ptr", gb.kind);
      }
      if (name == "None" || name == "Option_None" || Map.has(st.adtCtors, name)) {
        return emitCtorValue(st, name, [], envId, buf);
      }
      if (Map.has(st.funcSigs, name)) {
        let ts = getOrEmitFnThunk(st, name);
        let cr = nextReg(st);
        buf.lines.push("  " + cr + " = call ptr @_tl_make_fn_ref(ptr @" + ts + ")");
        return mkVal(cr, "ptr", "closure");
      }
      if (Map.has(st.externSigs, name)) {
        let ts = getOrEmitExternThunk(st, name);
        let cr = nextReg(st);
        buf.lines.push("  " + cr + " = call ptr @_tl_make_fn_ref(ptr @" + ts + ")");
        return mkVal(cr, "ptr", "closure");
      }
      return mkVal("0.0", "double", "number");
    },

    ELambda(_tps, params, _hr, _ra, body, _s) => compileLambdaExpr(st, "", params, body, envId, buf),

    EArray(elems, _s) => {
      let mut boxed: CompiledVal[] = [];
      let mut i = 0;
      while (i < Array.len(elems)) {
        let r = compileExpr(st, elems[i], envId, buf);
        if (r.terminated) { return r; }
        boxed.push(boxValue(st, r, buf.lines));
        i = i + 1;
      }
      let sz = st.sizeType;
      let arrMem = nextReg(st);
      buf.lines.push("  " + arrMem + " = call ptr @malloc(" + sz + " 16)");
      let lenPtr = nextReg(st);
      buf.lines.push("  " + lenPtr + " = getelementptr inbounds %struct.Array, ptr " + arrMem + ", i32 0, i32 0");
      buf.lines.push("  store i32 " + to_string(Array.len(boxed)) + ", ptr " + lenPtr);
      let capElems = Array.len(boxed) > 0 ? Array.len(boxed) : 1;
      let rawData = nextReg(st);
      buf.lines.push("  " + rawData + " = call ptr @malloc(" + sz + " " + to_string(capElems * st.ptrSize) + ")");
      let dataF = nextReg(st);
      buf.lines.push("  " + dataF + " = getelementptr inbounds %struct.Array, ptr " + arrMem + ", i32 0, i32 1");
      buf.lines.push("  store ptr " + rawData + ", ptr " + dataF);
      let mut j = 0;
      while (j < Array.len(boxed)) {
        let slot = nextReg(st);
        buf.lines.push("  " + slot + " = getelementptr inbounds ptr, ptr " + rawData + ", " + sz + " " + to_string(j));
        buf.lines.push("  store ptr " + boxed[j].reg + ", ptr " + slot);
        j = j + 1;
      }
      buf.lines.push("  call void @_tl_array_register(ptr " + arrMem + ")");
      return mkVal(arrMem, "ptr", "array");
    },

    ETuple(elems, _s) => {
      let mut boxed: CompiledVal[] = [];
      let mut i = 0;
      while (i < Array.len(elems)) {
        let r = compileExpr(st, elems[i], envId, buf);
        if (r.terminated) { return r; }
        boxed.push(boxValue(st, r, buf.lines));
        i = i + 1;
      }
      let sz = st.sizeType;
      let arrMem = nextReg(st);
      buf.lines.push("  " + arrMem + " = call ptr @malloc(" + sz + " 16)");
      let lenPtr = nextReg(st);
      buf.lines.push("  " + lenPtr + " = getelementptr inbounds %struct.Array, ptr " + arrMem + ", i32 0, i32 0");
      buf.lines.push("  store i32 " + to_string(Array.len(boxed)) + ", ptr " + lenPtr);
      let capElems = Array.len(boxed) > 0 ? Array.len(boxed) : 1;
      let rawData = nextReg(st);
      buf.lines.push("  " + rawData + " = call ptr @malloc(" + sz + " " + to_string(capElems * st.ptrSize) + ")");
      let dataF = nextReg(st);
      buf.lines.push("  " + dataF + " = getelementptr inbounds %struct.Array, ptr " + arrMem + ", i32 0, i32 1");
      buf.lines.push("  store ptr " + rawData + ", ptr " + dataF);
      let mut j = 0;
      while (j < Array.len(boxed)) {
        let slot = nextReg(st);
        buf.lines.push("  " + slot + " = getelementptr inbounds ptr, ptr " + rawData + ", " + sz + " " + to_string(j));
        buf.lines.push("  store ptr " + boxed[j].reg + ", ptr " + slot);
        j = j + 1;
      }
      buf.lines.push("  call void @_tl_array_register(ptr " + arrMem + ")");
      return mkVal(arrMem, "ptr", "array");
    },

    ERecord(keys, vals, _im, methods, hasSpread, spreadArr, _s) => {
      let recMem = nextReg(st);
      buf.lines.push("  " + recMem + " = call ptr @_tl_record_new()");
      if (hasSpread && Array.len(spreadArr) > 0) {
        let baseV = compileExpr(st, spreadArr[0], envId, buf);
        if (baseV.terminated) { return baseV; }
        let baseBox = boxValue(st, baseV, buf.lines);
        buf.lines.push("  call void @_tl_record_copy(ptr " + recMem + ", ptr " + baseBox.reg + ")");
      }
      let mut i = 0;
      while (i < Array.len(keys)) {
        let kPtr = emitStringPtr(st, keys[i], buf.lines);
        let vR = compileExpr(st, vals[i], envId, buf);
        if (vR.terminated) { return vR; }
        let vBox = boxValue(st, vR, buf.lines);
        buf.lines.push("  call void @_tl_record_set(ptr " + recMem + ", ptr " + kPtr.reg + ", ptr " + vBox.reg + ")");
        i = i + 1;
      }
      let mut mi = 0;
      while (mi < Array.len(methods)) {
        let _mm = match (methods[mi]) {
          NMethodDef(mname, selfP, mps, _hr, _r, mb, _sp) => {
            let clos = compileLambdaExpr(st, selfP, mps, mb, envId, buf);
            let methClos = nextReg(st);
            buf.lines.push("  " + methClos + " = call ptr @_tl_mark_method(ptr " + clos.reg + ")");
            let kPtr = emitStringPtr(st, mname, buf.lines);
            buf.lines.push("  call void @_tl_record_set(ptr " + recMem + ", ptr " + kPtr.reg + ", ptr " + methClos + ")");
            true
          },
          _ => true,
        };
        mi = mi + 1;
      }
      return mkVal(recMem, "ptr", "record");
    },

    EUnOp(op, arg, _s) => {
      if (op == "-") {
        let a = ensureDouble(st, compileExpr(st, arg, envId, buf), buf.lines);
        let r = nextReg(st);
        buf.lines.push("  " + r + " = fneg double " + a.reg);
        return mkVal(r, "double", "number");
      }
      if (op == "!") {
        let a = ensureBool(st, compileExpr(st, arg, envId, buf), buf.lines);
        let r = nextReg(st);
        buf.lines.push("  " + r + " = xor i1 " + a.reg + ", 1");
        return mkVal(r, "i1", "bool");
      }
      return compileExpr(st, arg, envId, buf);
    },

    EBinOp(op, lhs, rhs, _s) => {
      if (op == "&&" || op == "||") {
        let lRaw = compileExpr(st, lhs, envId, buf);
        if (lRaw.terminated) { return lRaw; }
        let lBool = ensureBool(st, lRaw, buf.lines);
        let lEnd = st.curBlock;
        let id = nextLabelId(st);
        let rhsLbl = "sc.rhs." + to_string(id);
        let mergeLbl = "sc.merge." + to_string(id);
        let shortV = op == "&&" ? "0" : "1";
        if (op == "&&") {
          buf.lines.push("  br i1 " + lBool.reg + ", label %" + rhsLbl + ", label %" + mergeLbl);
        } else {
          buf.lines.push("  br i1 " + lBool.reg + ", label %" + mergeLbl + ", label %" + rhsLbl);
        }
        buf.lines.push(rhsLbl + ":");
        st.curBlock = rhsLbl;
        let rRaw = compileExpr(st, rhs, envId, buf);
        if (rRaw.terminated) {
          buf.lines.push(mergeLbl + ":");
          st.curBlock = mergeLbl;
          return mkVal(shortV, "i1", "bool");
        }
        let rBool = ensureBool(st, rRaw, buf.lines);
        let rEnd = st.curBlock;
        buf.lines.push("  br label %" + mergeLbl);
        buf.lines.push(mergeLbl + ":");
        st.curBlock = mergeLbl;
        let phiR = nextReg(st);
        buf.lines.push("  " + phiR + " = phi i1 [ " + shortV + ", %" + lEnd + " ], [ " + rBool.reg + ", %" + rEnd + " ]");
        return mkVal(phiR, "i1", "bool");
      }

      let left = compileExpr(st, lhs, envId, buf);
      if (left.terminated) { return left; }
      let right = compileExpr(st, rhs, envId, buf);
      if (right.terminated) { return right; }

      if (op == "+" || op == "-" || op == "*" || op == "/" || op == "%") {
        if (op == "+" && (left.kind == "string" || right.kind == "string")) {
          return emitStringConcat(st, left, right, buf.lines);
        }
        if (op == "+" && left.ty == "ptr" && right.ty == "ptr" && (left.kind == "any" || right.kind == "any")) {
          let r = nextReg(st);
          buf.lines.push("  " + r + " = call ptr @_tl_add_any(ptr " + left.reg + ", ptr " + right.reg + ")");
          return mkVal(r, "ptr", "any");
        }
        let ln = ensureDouble(st, left, buf.lines);
        let rn = ensureDouble(st, right, buf.lines);
        let lop = op == "+" ? "fadd" : (op == "-" ? "fsub" : (op == "*" ? "fmul" : (op == "/" ? "fdiv" : "frem")));
        let r = nextReg(st);
        buf.lines.push("  " + r + " = " + lop + " double " + ln.reg + ", " + rn.reg);
        return mkVal(r, "double", "number");
      }

      if ((op == "==" || op == "!=") && (left.ty == "ptr" || right.ty == "ptr")) {
        let lb = boxValue(st, left, buf.lines);
        let rb = boxValue(st, right, buf.lines);
        let eqR = nextReg(st);
        buf.lines.push("  " + eqR + " = call i1 @_tl_eq_any(ptr " + lb.reg + ", ptr " + rb.reg + ")");
        if (op == "!=") {
          let neR = nextReg(st);
          buf.lines.push("  " + neR + " = xor i1 " + eqR + ", 1");
          return mkVal(neR, "i1", "bool");
        }
        return mkVal(eqR, "i1", "bool");
      }
      if ((op == "==" || op == "!=") && left.ty == "i1" && right.ty == "i1") {
        let r = nextReg(st);
        buf.lines.push("  " + r + " = icmp " + (op == "==" ? "eq" : "ne") + " i1 " + left.reg + ", " + right.reg);
        return mkVal(r, "i1", "bool");
      }

      let ln = ensureDouble(st, left, buf.lines);
      let rn = ensureDouble(st, right, buf.lines);
      let pred = op == "<" ? "olt" : (op == "<=" ? "ole" : (op == ">" ? "ogt" : (op == ">=" ? "oge" : (op == "==" ? "oeq" : "one"))));
      let cmpR = nextReg(st);
      buf.lines.push("  " + cmpR + " = fcmp " + pred + " double " + ln.reg + ", " + rn.reg);
      return mkVal(cmpR, "i1", "bool");
    },

    EAssign(target, op, rhs, _s) => {
      return match (target) {
        EVar(tname, _mp, _sp) => {
          let mut rhsVal = compileExpr(st, rhs, envId, buf);
          if (rhsVal.terminated) { return rhsVal; }
          let lf = envFind(st, envId, tname);
          if (Array.len(lf) > 0) {
            let b = lf[0];
            if (op != "=") {
              let mut curVal = mkVal("0.0", b.ty, b.kind);
              if (b.isCell) {
                let cr = nextReg(st);
                buf.lines.push("  " + cr + " = load ptr, ptr " + b.slot);
                let rr = nextReg(st);
                buf.lines.push("  " + rr + " = call ptr @_tl_cell_get(ptr " + cr + ")");
                curVal = convertToType(st, mkVal(rr, "ptr", "any"), b.ty, b.kind, buf.lines);
              } else {
                let lr = nextReg(st);
                buf.lines.push("  " + lr + " = load " + b.ty + ", ptr " + b.slot);
                curVal = mkVal(lr, b.ty, b.kind);
              }
              let aop = String.substring(op, 0, String.len(op) - 1);
              if (aop == "+" && (curVal.kind == "string" || rhsVal.kind == "string")) {
                rhsVal = emitStringConcat(st, curVal, rhsVal, buf.lines);
              } else if (aop == "+" && curVal.ty == "ptr" && rhsVal.ty == "ptr" && curVal.kind == "any") {
                let ar = nextReg(st);
                buf.lines.push("  " + ar + " = call ptr @_tl_add_any(ptr " + curVal.reg + ", ptr " + rhsVal.reg + ")");
                rhsVal = mkVal(ar, "ptr", "any");
              } else {
                let cd = ensureDouble(st, curVal, buf.lines);
                let rd = ensureDouble(st, rhsVal, buf.lines);
                let lop = aop == "+" ? "fadd" : (aop == "-" ? "fsub" : (aop == "*" ? "fmul" : (aop == "/" ? "fdiv" : "frem")));
                let rr2 = nextReg(st);
                buf.lines.push("  " + rr2 + " = " + lop + " double " + cd.reg + ", " + rd.reg);
                rhsVal = mkVal(rr2, "double", "number");
              }
            }
            let conv = convertToType(st, rhsVal, b.ty, b.kind, buf.lines);
            if (b.isCell) {
              let bx = boxValue(st, conv, buf.lines);
              let cr = nextReg(st);
              buf.lines.push("  " + cr + " = load ptr, ptr " + b.slot);
              buf.lines.push("  call void @_tl_cell_set(ptr " + cr + ", ptr " + bx.reg + ")");
            } else {
              buf.lines.push("  store " + b.ty + " " + conv.reg + ", ptr " + b.slot);
            }
            return conv;
          }
          if (Map.has(st.globalSyms, tname)) {
            let gb: { globalSym: string, kind: string } = Map.get(st.globalSyms, tname);
            if (op != "=") {
              let curR = nextReg(st);
              buf.lines.push("  " + curR + " = load ptr, ptr " + gb.globalSym);
              let curV = mkVal(curR, "ptr", gb.kind);
              let aop = String.substring(op, 0, String.len(op) - 1);
              if (aop == "+") {
                let rb = boxValue(st, rhsVal, buf.lines);
                let ar = nextReg(st);
                buf.lines.push("  " + ar + " = call ptr @_tl_add_any(ptr " + curR + ", ptr " + rb.reg + ")");
                rhsVal = mkVal(ar, "ptr", "any");
              } else {
                let cd = ensureDouble(st, curV, buf.lines);
                let rd = ensureDouble(st, rhsVal, buf.lines);
                let lop = aop == "-" ? "fsub" : (aop == "*" ? "fmul" : (aop == "/" ? "fdiv" : "frem"));
                let rr2 = nextReg(st);
                buf.lines.push("  " + rr2 + " = " + lop + " double " + cd.reg + ", " + rd.reg);
                rhsVal = mkVal(rr2, "double", "number");
              }
            }
            let bx = boxValue(st, rhsVal, buf.lines);
            buf.lines.push("  store ptr " + bx.reg + ", ptr " + gb.globalSym);
            return rhsVal;
          }
          rhsVal
        },
        EMember(obj, prop, _sp) => {
          let objV = compileExpr(st, obj, envId, buf);
          if (objV.terminated) { return objV; }
          let objBox = boxValue(st, objV, buf.lines);
          let keyPtr = emitStringPtr(st, prop, buf.lines);
          let mut rhsVal = compileExpr(st, rhs, envId, buf);
          if (rhsVal.terminated) { return rhsVal; }
          if (op != "=") {
            let curR = nextReg(st);
            buf.lines.push("  " + curR + " = call ptr @_tl_record_get(ptr " + objBox.reg + ", ptr " + keyPtr.reg + ")");
            let aop = String.substring(op, 0, String.len(op) - 1);
            if (aop == "+") {
              let rb = boxValue(st, rhsVal, buf.lines);
              let nr = nextReg(st);
              buf.lines.push("  " + nr + " = call ptr @_tl_add_any(ptr " + curR + ", ptr " + rb.reg + ")");
              rhsVal = mkVal(nr, "ptr", "any");
            } else {
              let cd = ensureDouble(st, mkVal(curR, "ptr", "any"), buf.lines);
              let rd = ensureDouble(st, rhsVal, buf.lines);
              let lop = aop == "-" ? "fsub" : (aop == "*" ? "fmul" : (aop == "/" ? "fdiv" : "frem"));
              let nr = nextReg(st);
              buf.lines.push("  " + nr + " = " + lop + " double " + cd.reg + ", " + rd.reg);
              rhsVal = mkVal(nr, "double", "number");
            }
          }
          let bx = boxValue(st, rhsVal, buf.lines);
          buf.lines.push("  call void @_tl_record_set(ptr " + objBox.reg + ", ptr " + keyPtr.reg + ", ptr " + bx.reg + ")");
          rhsVal
        },
        EIndex(obj, idx, _sp) => {
          let objV = compileExpr(st, obj, envId, buf);
          if (objV.terminated) { return objV; }
          let idxV = compileExpr(st, idx, envId, buf);
          if (idxV.terminated) { return idxV; }
          let mut rhsVal = compileExpr(st, rhs, envId, buf);
          if (rhsVal.terminated) { return rhsVal; }
          let tBox = boxValue(st, objV, buf.lines);
          let iBox = boxValue(st, idxV, buf.lines);
          if (op != "=") {
            let curR = nextReg(st);
            buf.lines.push("  " + curR + " = call ptr @_tl_index_get(ptr " + tBox.reg + ", ptr " + iBox.reg + ")");
            let aop = String.substring(op, 0, String.len(op) - 1);
            if (aop == "+") {
              let rb = boxValue(st, rhsVal, buf.lines);
              let nr = nextReg(st);
              buf.lines.push("  " + nr + " = call ptr @_tl_add_any(ptr " + curR + ", ptr " + rb.reg + ")");
              rhsVal = mkVal(nr, "ptr", "any");
            } else {
              let cd = ensureDouble(st, mkVal(curR, "ptr", "any"), buf.lines);
              let rd = ensureDouble(st, rhsVal, buf.lines);
              let lop = aop == "-" ? "fsub" : (aop == "*" ? "fmul" : (aop == "/" ? "fdiv" : "frem"));
              let nr = nextReg(st);
              buf.lines.push("  " + nr + " = " + lop + " double " + cd.reg + ", " + rd.reg);
              rhsVal = mkVal(nr, "double", "number");
            }
          }
          let bx = boxValue(st, rhsVal, buf.lines);
          buf.lines.push("  call void @_tl_index_set(ptr " + tBox.reg + ", ptr " + iBox.reg + ", ptr " + bx.reg + ")");
          rhsVal
        },
        _ => compileExpr(st, rhs, envId, buf),
      };
    },

    ECall(callee, args, _s) => match (callee) {
      EVar(cname, modPath, _sp) => {
        if (Array.len(modPath) == 0 && Array.len(envFind(st, envId, cname)) == 0 && !Map.has(st.globalSyms, cname)) {
          compileNamedCall(st, cname, args, envId, buf)
        } else if (Array.len(modPath) > 0) {
          let full = Array.join(modPath, "_") + "_" + cname;
          compileNamedCall(st, full, args, envId, buf)
        } else {
          let closRes = compileExpr(st, callee, envId, buf);
          if (closRes.terminated) { return closRes; }
          let mut bArgs: CompiledVal[] = [];
          let mut i = 0;
          while (i < Array.len(args)) {
            let av = compileExpr(st, args[i], envId, buf);
            if (av.terminated) { return av; }
            bArgs.push(boxValue(st, av, buf.lines));
            i = i + 1;
          }
          let argvP = emitArgvBuffer(st, bArgs, buf.lines);
          let cr = nextReg(st);
          buf.lines.push("  " + cr + " = call ptr @_tl_call_closure_argv(ptr " + closRes.reg + ", i32 " + to_string(Array.len(bArgs)) + ", ptr " + argvP + ")");
          mkVal(cr, "ptr", "any")
        }
      },
      _ => {
        let closRes = compileExpr(st, callee, envId, buf);
        if (closRes.terminated) { return closRes; }
        let mut bArgs: CompiledVal[] = [];
        let mut i = 0;
        while (i < Array.len(args)) {
          let av = compileExpr(st, args[i], envId, buf);
          if (av.terminated) { return av; }
          bArgs.push(boxValue(st, av, buf.lines));
          i = i + 1;
        }
        let argvP = emitArgvBuffer(st, bArgs, buf.lines);
        let cr = nextReg(st);
        buf.lines.push("  " + cr + " = call ptr @_tl_call_closure_argv(ptr " + closRes.reg + ", i32 " + to_string(Array.len(bArgs)) + ", ptr " + argvP + ")");
        mkVal(cr, "ptr", "any")
      },
    },

    EMethodCall(obj, method, args, _s) => {
      let staticMod = resolveStaticModuleCallee(st, obj, method);
      if (staticMod != "") {
        return compileNamedCall(st, staticMod, args, envId, buf);
      }
      let objRes = compileExpr(st, obj, envId, buf);
      if (objRes.terminated) { return objRes; }
      let objBox = boxValue(st, objRes, buf.lines);
      if (method == "push" && Array.len(args) == 1) {
        let valRes = compileExpr(st, args[0], envId, buf);
        if (valRes.terminated) { return valRes; }
        let valBox = boxValue(st, valRes, buf.lines);
        let pr = nextReg(st);
        buf.lines.push("  " + pr + " = call ptr @_tl_array_push(ptr " + objBox.reg + ", ptr " + valBox.reg + ")");
        return mkVal(pr, "ptr", "any");
      }
      let methPtr = emitStringPtr(st, method, buf.lines);
      let mut callArgs: CompiledVal[] = [];
      let mut i = 0;
      while (i < Array.len(args)) {
        let av = compileExpr(st, args[i], envId, buf);
        if (av.terminated) { return av; }
        callArgs.push(boxValue(st, av, buf.lines));
        i = i + 1;
      }
      let argvP = emitArgvBuffer(st, callArgs, buf.lines);
      let cr = nextReg(st);
      buf.lines.push("  " + cr + " = call ptr @_tl_call_member_argv(ptr " + objBox.reg + ", ptr " + methPtr.reg + ", i32 " + to_string(Array.len(callArgs)) + ", ptr " + argvP + ")");
      return mkVal(cr, "ptr", "any");
    },

    EMember(obj, prop, _s) => {
      let staticMod = resolveStaticModuleCallee(st, obj, prop);
      if (staticMod == "Math_PI") {
        return mkVal("3.141592653589793", "double", "number");
      }
      if (staticMod != "" && Map.has(st.funcSigs, staticMod)) {
        let ts = getOrEmitFnThunk(st, staticMod);
        let cr = nextReg(st);
        buf.lines.push("  " + cr + " = call ptr @_tl_make_fn_ref(ptr @" + ts + ")");
        return mkVal(cr, "ptr", "closure");
      }
      let objRes = compileExpr(st, obj, envId, buf);
      if (objRes.terminated) { return objRes; }
      let objBox = boxValue(st, objRes, buf.lines);
      if (prop == "length" && objRes.kind == "array") {
        let lr = nextReg(st);
        buf.lines.push("  " + lr + " = call double @len(ptr " + objBox.reg + ")");
        return mkVal(lr, "double", "number");
      }
      let keyPtr = emitStringPtr(st, prop, buf.lines);
      let rr = nextReg(st);
      buf.lines.push("  " + rr + " = call ptr @_tl_record_get(ptr " + objBox.reg + ", ptr " + keyPtr.reg + ")");
      return mkVal(rr, "ptr", "any");
    },

    EIndex(obj, idx, _s) => {
      let objRes = compileExpr(st, obj, envId, buf);
      if (objRes.terminated) { return objRes; }
      let idxRes = compileExpr(st, idx, envId, buf);
      if (idxRes.terminated) { return idxRes; }
      let tBox = boxValue(st, objRes, buf.lines);
      let iBox = boxValue(st, idxRes, buf.lines);
      let rr = nextReg(st);
      buf.lines.push("  " + rr + " = call ptr @_tl_index_get(ptr " + tBox.reg + ", ptr " + iBox.reg + ")");
      return mkVal(rr, "ptr", objRes.kind == "string" ? "string" : "any");
    },

    ERange(inclusive, sExpr, eExpr, _s) => {
      let sV = ensureDouble(st, compileExpr(st, sExpr, envId, buf), buf.lines);
      let eV = ensureDouble(st, compileExpr(st, eExpr, envId, buf), buf.lines);
      let rr = nextReg(st);
      buf.lines.push("  " + rr + " = call ptr @_tl_range(double " + sV.reg + ", double " + eV.reg + ", i1 " + (inclusive ? "1" : "0") + ")");
      return mkVal(rr, "ptr", "array");
    },

    EListComp(elExpr, param, iterExpr, hasCond, condArr, _s) => {
      let iterRes = boxValue(st, compileExpr(st, iterExpr, envId, buf), buf.lines);
      // Allocate empty result array
      let outArr = nextReg(st);
      buf.lines.push("  " + outArr + " = call ptr @malloc(" + st.sizeType + " 16)");
      let lp = nextReg(st);
      buf.lines.push("  " + lp + " = getelementptr inbounds %struct.Array, ptr " + outArr + ", i32 0, i32 0");
      buf.lines.push("  store i32 0, ptr " + lp);
      let rd = nextReg(st);
      buf.lines.push("  " + rd + " = call ptr @malloc(" + st.sizeType + " " + to_string(st.ptrSize) + ")");
      let df = nextReg(st);
      buf.lines.push("  " + df + " = getelementptr inbounds %struct.Array, ptr " + outArr + ", i32 0, i32 1");
      buf.lines.push("  store ptr " + rd + ", ptr " + df);
      buf.lines.push("  call void @_tl_array_register(ptr " + outArr + ")");

      let iterLen = nextReg(st);
      buf.lines.push("  " + iterLen + " = call double @len(ptr " + iterRes.reg + ")");
      let idxSlot = allocSlot(st, "lc_i", "var");
      buf.lines.push("  " + idxSlot + " = alloca double");
      buf.lines.push("  store double 0.0, ptr " + idxSlot);
      let outSlot = allocSlot(st, "lc_out", "var");
      buf.lines.push("  " + outSlot + " = alloca ptr");
      buf.lines.push("  store ptr " + outArr + ", ptr " + outSlot);

      let id = nextLabelId(st);
      let condLbl = "lc.cond." + to_string(id);
      let bodyLbl = "lc.body." + to_string(id);
      let stepLbl = "lc.step." + to_string(id);
      let doneLbl = "lc.done." + to_string(id);
      buf.lines.push("  br label %" + condLbl);

      buf.lines.push(condLbl + ":");
      st.curBlock = condLbl;
      let curIdx = nextReg(st);
      buf.lines.push("  " + curIdx + " = load double, ptr " + idxSlot);
      let cmp = nextReg(st);
      buf.lines.push("  " + cmp + " = fcmp olt double " + curIdx + ", " + iterLen);
      buf.lines.push("  br i1 " + cmp + ", label %" + bodyLbl + ", label %" + doneLbl);

      buf.lines.push(bodyLbl + ":");
      st.curBlock = bodyLbl;
      let iBox = boxValue(st, mkVal(curIdx, "double", "number"), buf.lines);
      let itemVal = nextReg(st);
      buf.lines.push("  " + itemVal + " = call ptr @_tl_index_get(ptr " + iterRes.reg + ", ptr " + iBox.reg + ")");
      let subEnv = cloneEnvFrame(st, envId);
      let itemSlot = allocSlot(st, param, "var");
      buf.lines.push("  " + itemSlot + " = alloca ptr");
      buf.lines.push("  store ptr " + itemVal + ", ptr " + itemSlot);
      envBind(st, subEnv, param, { slot: itemSlot, ty: "ptr", kind: "any", isCell: false });

      if (hasCond && Array.len(condArr) > 0) {
        let condV = ensureBool(st, compileExpr(st, condArr[0], subEnv, buf), buf.lines);
        let pushLbl = "lc.push." + to_string(id);
        buf.lines.push("  br i1 " + condV.reg + ", label %" + pushLbl + ", label %" + stepLbl);
        buf.lines.push(pushLbl + ":");
        st.curBlock = pushLbl;
      }
      let elV = compileExpr(st, elExpr, subEnv, buf);
      let elBox = boxValue(st, elV, buf.lines);
      let curOut = nextReg(st);
      buf.lines.push("  " + curOut + " = load ptr, ptr " + outSlot);
      let nextOut = nextReg(st);
      buf.lines.push("  " + nextOut + " = call ptr @_tl_array_push(ptr " + curOut + ", ptr " + elBox.reg + ")");
      buf.lines.push("  store ptr " + nextOut + ", ptr " + outSlot);
      buf.lines.push("  br label %" + stepLbl);

      buf.lines.push(stepLbl + ":");
      st.curBlock = stepLbl;
      let incR = nextReg(st);
      buf.lines.push("  " + incR + " = fadd double " + curIdx + ", 1.0");
      buf.lines.push("  store double " + incR + ", ptr " + idxSlot);
      buf.lines.push("  br label %" + condLbl);

      buf.lines.push(doneLbl + ":");
      st.curBlock = doneLbl;
      let finalOut = nextReg(st);
      buf.lines.push("  " + finalOut + " = load ptr, ptr " + outSlot);
      return mkVal(finalOut, "ptr", "array");
    },

    EBlock(stmts, hasRes, resArr, _s) => {
      let bEnv = cloneEnvFrame(st, envId);
      let mut i = 0;
      while (i < Array.len(stmts)) {
        let sv = compileStmt(st, stmts[i], bEnv, buf, false);
        if (sv.terminated) {
          return sv;
        }
        i = i + 1;
      }
      if (hasRes && Array.len(resArr) > 0) {
        return compileExpr(st, resArr[0], bEnv, buf);
      }
      return mkVal("0.0", "double", "number");
    },

    EWhere(body, decls, _s) => {
      let wEnv = cloneEnvFrame(st, envId);
      let mut i = 0;
      while (i < Array.len(decls)) {
        let sv = compileStmt(st, decls[i], wEnv, buf, false);
        if (sv.terminated) { return sv; }
        i = i + 1;
      }
      return compileExpr(st, body, wEnv, buf);
    },

    EDo(_hm, _mn, steps, _s) => {
      let dEnv = cloneEnvFrame(st, envId);
      let mut last = mkVal("0.0", "double", "number");
      let mut i = 0;
      while (i < Array.len(steps)) {
        let stp = steps[i];
        let br = match (stp) {
          NDoStep(kind, nm, isM, _ha, _an, patArr, _ip, ex, _sp) => {
            if (kind == "do_let") {
              let v = compileExpr(st, ex, dEnv, buf);
              if (v.terminated) { return v; }
              let slot = allocSlot(st, nm, "var");
              buf.lines.push("  " + slot + " = alloca " + v.ty);
              buf.lines.push("  store " + v.ty + " " + v.reg + ", ptr " + slot);
              envBind(st, dEnv, nm, { slot: slot, ty: v.ty, kind: v.kind, isCell: false });
              let _im = isM;
              mkVal("0.0", "double", "number")
            } else if (kind == "do_bind") {
              let mv = compileExpr(st, ex, dEnv, buf);
              if (mv.terminated) { return mv; }
              let inner = nextReg(st);
              buf.lines.push("  " + inner + " = call ptr @_tl_adt_field(ptr " + mv.reg + ", i32 0)");
              if (Array.len(patArr) > 0) {
                emitPatternMatch(st, mkVal(inner, "ptr", "any"), patArr[0], dEnv, st.curBlock, buf.lines, true);
              }
              mkVal(inner, "ptr", "any")
            } else {
              let v = compileExpr(st, ex, dEnv, buf);
              if (v.terminated) { return v; }
              v
            }
          },
          _ => mkVal("0.0", "double", "number"),
        };
        last = br;
        i = i + 1;
      }
      return last;
    },

    EReturn(hasVal, valArr, _s) => {
      let val = (hasVal && Array.len(valArr) > 0)
        ? compileExpr(st, valArr[0], envId, buf)
        : mkVal("0.0", "double", "number");
      if (val.terminated) { return val; }
      if (st.curFnRetTy == "i32") {
        buf.lines.push("  ret i32 0");
        return mkTerm("double", "number");
      }
      let conv = convertToType(st, val, st.curFnRetTy, st.curFnRetKind, buf.lines);
      buf.lines.push("  ret " + st.curFnRetTy + " " + conv.reg);
      return mkTerm(st.curFnRetTy, st.curFnRetKind);
    },

    EBreak(_s) => {
      let n = Array.len(st.loopStack);
      if (n > 0) {
        buf.lines.push("  br label %" + st.loopStack[n - 1].breakLabel);
        return mkTerm("double", "number");
      }
      return mkVal("0.0", "double", "number");
    },

    EContinue(_s) => {
      let n = Array.len(st.loopStack);
      if (n > 0) {
        buf.lines.push("  br label %" + st.loopStack[n - 1].continueLabel);
        return mkTerm("double", "number");
      }
      return mkVal("0.0", "double", "number");
    },

    EIf(cond, thenBr, hasElse, elseArr, _s) => {
      let condRaw = compileExpr(st, cond, envId, buf);
      if (condRaw.terminated) { return condRaw; }
      let cBool = ensureBool(st, condRaw, buf.lines);

      let id = nextLabelId(st);
      let thenLbl = "then." + to_string(id);
      let elseLbl = "else." + to_string(id);
      let mergeLbl = "merge." + to_string(id);

      buf.lines.push("  br i1 " + cBool.reg + ", label %" + thenLbl + ", label %" + elseLbl);

      buf.lines.push(thenLbl + ":");
      st.curBlock = thenLbl;
      let thenEnv = cloneEnvFrame(st, envId);
      let thenRes = compileExpr(st, thenBr, thenEnv, buf);
      let thenEnd = st.curBlock;
      let thenBrIdx = Array.len(buf.lines);
      if (!thenRes.terminated) {
        buf.lines.push("  br label %" + mergeLbl);
      }

      buf.lines.push(elseLbl + ":");
      st.curBlock = elseLbl;
      let mut elseRes = mkVal(defaultLit(thenRes.ty), thenRes.ty, thenRes.kind);
      if (hasElse && Array.len(elseArr) > 0) {
        let elseEnv = cloneEnvFrame(st, envId);
        elseRes = compileExpr(st, elseArr[0], elseEnv, buf);
      }
      let elseEnd = st.curBlock;
      let elseBrIdx = Array.len(buf.lines);
      if (!elseRes.terminated) {
        buf.lines.push("  br label %" + mergeLbl);
      }

      if (thenRes.terminated && elseRes.terminated) {
        let rt = st.curFnRetTy == "i32" ? "double" : st.curFnRetTy;
        return mkTerm(rt, st.curFnRetKind);
      }

      let mut mergeTy = thenRes.terminated ? elseRes.ty : thenRes.ty;
      let mut mergeKind = thenRes.terminated ? elseRes.kind : thenRes.kind;
      let mut finalThenReg = thenRes.reg;
      let mut finalElseReg = elseRes.reg;

      if (!thenRes.terminated && !elseRes.terminated && thenRes.ty != elseRes.ty) {
        mergeTy = "ptr";
        mergeKind = "any";
        let norm = normalizePhiEntries(
          st,
          [
            { reg: thenRes.reg, ty: thenRes.ty, kind: thenRes.kind, label: thenEnd, brIdx: thenBrIdx },
            { reg: elseRes.reg, ty: elseRes.ty, kind: elseRes.kind, label: elseEnd, brIdx: elseBrIdx },
          ],
          buf.lines
        );
        buf.lines = norm.updatedLines;
        mergeTy = norm.mergeTy;
        mergeKind = norm.mergeKind;
        finalThenReg = norm.pairs[0].reg;
        finalElseReg = norm.pairs[1].reg;
      }

      buf.lines.push(mergeLbl + ":");
      st.curBlock = mergeLbl;

      if (thenRes.terminated) {
        return mkVal(finalElseReg, mergeTy, mergeKind);
      }
      if (elseRes.terminated) {
        return mkVal(finalThenReg, mergeTy, mergeKind);
      }
      let phiR = nextReg(st);
      buf.lines.push("  " + phiR + " = phi " + mergeTy + " [ " + finalThenReg + ", %" + thenEnd + " ], [ " + finalElseReg + ", %" + elseEnd + " ]");
      return mkVal(phiR, mergeTy, mergeKind);
    },

    EWhile(cond, body, _s) => {
      let id = nextLabelId(st);
      let condLbl = "while.cond." + to_string(id);
      let bodyLbl = "while.body." + to_string(id);
      let mergeLbl = "while.merge." + to_string(id);

      buf.lines.push("  br label %" + condLbl);
      buf.lines.push(condLbl + ":");
      st.curBlock = condLbl;
      let cRaw = compileExpr(st, cond, envId, buf);
      let cBool = ensureBool(st, cRaw, buf.lines);
      buf.lines.push("  br i1 " + cBool.reg + ", label %" + bodyLbl + ", label %" + mergeLbl);

      buf.lines.push(bodyLbl + ":");
      st.curBlock = bodyLbl;
      let mut ls = st.loopStack;
      ls.push({ breakLabel: mergeLbl, continueLabel: condLbl });
      st.loopStack = ls;
      let bEnv = cloneEnvFrame(st, envId);
      let bodyRes = compileExpr(st, body, bEnv, buf);
      st.loopStack = Array.slice(st.loopStack, 0, Array.len(st.loopStack) - 1);
      if (!bodyRes.terminated) {
        buf.lines.push("  br label %" + condLbl);
      }

      buf.lines.push(mergeLbl + ":");
      st.curBlock = mergeLbl;
      return mkVal("0.0", "double", "number");
    },

    EFor(hasInit, initArr, hasCond, condArr, hasUpd, updArr, body, _s) => {
      let fEnv = cloneEnvFrame(st, envId);
      if (hasInit && Array.len(initArr) > 0) {
        let iv = compileStmt(st, initArr[0], fEnv, buf, false);
        if (iv.terminated) { return iv; }
      }
      let id = nextLabelId(st);
      let condLbl = "for.cond." + to_string(id);
      let bodyLbl = "for.body." + to_string(id);
      let stepLbl = "for.step." + to_string(id);
      let mergeLbl = "for.merge." + to_string(id);

      buf.lines.push("  br label %" + condLbl);
      buf.lines.push(condLbl + ":");
      st.curBlock = condLbl;
      let cBool = (hasCond && Array.len(condArr) > 0)
        ? ensureBool(st, compileExpr(st, condArr[0], fEnv, buf), buf.lines)
        : mkVal("1", "i1", "bool");
      buf.lines.push("  br i1 " + cBool.reg + ", label %" + bodyLbl + ", label %" + mergeLbl);

      buf.lines.push(bodyLbl + ":");
      st.curBlock = bodyLbl;
      let mut ls = st.loopStack;
      ls.push({ breakLabel: mergeLbl, continueLabel: stepLbl });
      st.loopStack = ls;
      let bEnv = cloneEnvFrame(st, fEnv);
      let bodyRes = compileExpr(st, body, bEnv, buf);
      st.loopStack = Array.slice(st.loopStack, 0, Array.len(st.loopStack) - 1);
      if (!bodyRes.terminated) {
        buf.lines.push("  br label %" + stepLbl);
      }

      buf.lines.push(stepLbl + ":");
      st.curBlock = stepLbl;
      if (hasUpd && Array.len(updArr) > 0) {
        let ur = compileExpr(st, updArr[0], fEnv, buf);
        if (!ur.terminated) {
          buf.lines.push("  br label %" + condLbl);
        }
      } else {
        buf.lines.push("  br label %" + condLbl);
      }

      buf.lines.push(mergeLbl + ":");
      st.curBlock = mergeLbl;
      return mkVal("0.0", "double", "number");
    },

    ESwitch(scrut, cases, _s) => {
      let disc = compileExpr(st, scrut, envId, buf);
      if (disc.terminated) { return disc; }
      let id = nextLabelId(st);
      let mergeLbl = "switch.merge." + to_string(id);
      let defaultLbl = "switch.default." + to_string(id);

      let mut clauses: { vals: AstNode[], body: AstNode }[] = [];
      let mut defBody: AstNode[] = [];
      let mut ci = 0;
      while (ci < Array.len(cases)) {
        let _dc = match (cases[ci]) {
          NSwitchCase(isDef, vals, body, _sp) => {
            if (isDef) { defBody = [body]; }
            else { clauses.push({ vals: vals, body: body }); }
            true
          },
          _ => true,
        };
        ci = ci + 1;
      }

      let firstCond = Array.len(clauses) > 0 ? ("switch.cond." + to_string(id) + "_0_0") : defaultLbl;
      buf.lines.push("  br label %" + firstCond);

      let mut cIdx = 0;
      while (cIdx < Array.len(clauses)) {
        let cl = clauses[cIdx];
        let caseLbl = "switch.case." + to_string(id) + "_" + to_string(cIdx);
        let nextClauseCond = cIdx + 1 < Array.len(clauses) ? ("switch.cond." + to_string(id) + "_" + to_string(cIdx + 1) + "_0") : defaultLbl;
        let mut vIdx = 0;
        while (vIdx < Array.len(cl.vals)) {
          let condLbl = "switch.cond." + to_string(id) + "_" + to_string(cIdx) + "_" + to_string(vIdx);
          let nextCondLbl = vIdx + 1 < Array.len(cl.vals) ? ("switch.cond." + to_string(id) + "_" + to_string(cIdx) + "_" + to_string(vIdx + 1)) : nextClauseCond;
          buf.lines.push(condLbl + ":");
          st.curBlock = condLbl;
          let cv = compileExpr(st, cl.vals[vIdx], envId, buf);
          let mut eqR = "";
          if (disc.ty == "ptr" || cv.ty == "ptr") {
            let lb = boxValue(st, disc, buf.lines);
            let rb = boxValue(st, cv, buf.lines);
            eqR = nextReg(st);
            buf.lines.push("  " + eqR + " = call i1 @_tl_eq_any(ptr " + lb.reg + ", ptr " + rb.reg + ")");
          } else {
            let ld = ensureDouble(st, disc, buf.lines);
            let rd = ensureDouble(st, cv, buf.lines);
            eqR = nextReg(st);
            buf.lines.push("  " + eqR + " = fcmp oeq double " + ld.reg + ", " + rd.reg);
          }
          buf.lines.push("  br i1 " + eqR + ", label %" + caseLbl + ", label %" + nextCondLbl);
          vIdx = vIdx + 1;
        }
        cIdx = cIdx + 1;
      }

      let mut phiInfos: PhiEntry[] = [];
      let mut bIdx = 0;
      while (bIdx < Array.len(clauses)) {
        let caseLbl = "switch.case." + to_string(id) + "_" + to_string(bIdx);
        let fallLbl = bIdx + 1 < Array.len(clauses) ? ("switch.case." + to_string(id) + "_" + to_string(bIdx + 1)) : defaultLbl;
        buf.lines.push(caseLbl + ":");
        st.curBlock = caseLbl;
        let mut ls = st.loopStack;
        ls.push({ breakLabel: mergeLbl, continueLabel: fallLbl });
        st.loopStack = ls;
        let bodyR = compileExpr(st, clauses[bIdx].body, cloneEnvFrame(st, envId), buf);
        st.loopStack = Array.slice(st.loopStack, 0, Array.len(st.loopStack) - 1);
        let endLbl = st.curBlock;
        let brIdx = Array.len(buf.lines);
        if (!bodyR.terminated) {
          buf.lines.push("  br label %" + mergeLbl);
          phiInfos.push({ reg: bodyR.reg, ty: bodyR.ty, kind: bodyR.kind, label: endLbl, brIdx: brIdx });
        }
        bIdx = bIdx + 1;
      }

      buf.lines.push(defaultLbl + ":");
      st.curBlock = defaultLbl;
      let mut ls = st.loopStack;
      ls.push({ breakLabel: mergeLbl, continueLabel: mergeLbl });
      st.loopStack = ls;
      let defRes = Array.len(defBody) > 0
        ? compileExpr(st, defBody[0], cloneEnvFrame(st, envId), buf)
        : mkVal("0.0", "double", "number");
      st.loopStack = Array.slice(st.loopStack, 0, Array.len(st.loopStack) - 1);
      let defEnd = st.curBlock;
      let defBrIdx = Array.len(buf.lines);
      if (!defRes.terminated) {
        buf.lines.push("  br label %" + mergeLbl);
        phiInfos.push({ reg: defRes.reg, ty: defRes.ty, kind: defRes.kind, label: defEnd, brIdx: defBrIdx });
      }

      if (Array.len(phiInfos) == 0) {
        let rt = st.curFnRetTy == "i32" ? "double" : st.curFnRetTy;
        return mkTerm(rt, st.curFnRetKind);
      }

      let norm = normalizePhiEntries(st, phiInfos, buf.lines);
      buf.lines = norm.updatedLines;
      buf.lines.push(mergeLbl + ":");
      st.curBlock = mergeLbl;
      let phiR = nextReg(st);
      let mut phiArgs: string[] = [];
      let mut pk = 0;
      while (pk < Array.len(norm.pairs)) {
        phiArgs.push("[ " + norm.pairs[pk].reg + ", %" + norm.pairs[pk].label + " ]");
        pk = pk + 1;
      }
      buf.lines.push("  " + phiR + " = phi " + norm.mergeTy + " " + Array.join(phiArgs, ", "));
      return mkVal(phiR, norm.mergeTy, norm.mergeKind);
    },

    EMatch(scrut, arms, _hr, _s) => {
      let scrutRes = compileExpr(st, scrut, envId, buf);
      if (scrutRes.terminated) { return scrutRes; }

      let id = nextLabelId(st);
      let mergeLbl = "match.merge." + to_string(id);
      let defaultLbl = "match.default." + to_string(id);

      let mut armData: { pat: AstPat, hasGuard: boolean, guard: AstNode[], body: AstNode }[] = [];
      let mut ai = 0;
      while (ai < Array.len(arms)) {
        let _ad = match (arms[ai]) {
          NMatchArm(pat, hg, g, b, _sp) => { armData.push({ pat: pat, hasGuard: hg, guard: g, body: b }); true },
          _ => true,
        };
        ai = ai + 1;
      }

      let nArms = Array.len(armData);
      let mut firstWildIdx = -1;
      let mut wi = 0;
      while (wi < nArms) {
        if (isWildOrVarPat(armData[wi].pat)) {
          firstWildIdx = wi;
          break;
        }
        wi = wi + 1;
      }
      let mut hasCtorAfterWild = false;
      if (firstWildIdx >= 0) {
        let mut k = firstWildIdx + 1;
        while (k < nArms) {
          if (isCtorOrCtorAsPat(armData[k].pat)) { hasCtorAfterWild = true; }
          k = k + 1;
        }
      }
      let mut hasAnyCtor = false;
      let mut ci = 0;
      while (ci < nArms) {
        if (isCtorOrCtorAsPat(armData[ci].pat)) { hasAnyCtor = true; }
        ci = ci + 1;
      }
      let useTagSwitch = hasAnyCtor && !hasCtorAfterWild;

      let mut phiInfos: PhiEntry[] = [];

      if (useTagSwitch) {
        let tagP = nextReg(st);
        buf.lines.push("  " + tagP + " = getelementptr inbounds %struct.GADTValue, ptr " + scrutRes.reg + ", i32 0, i32 0");
        let tagR = nextReg(st);
        buf.lines.push("  " + tagR + " = load i32, ptr " + tagP);

        let tagToArms = Map.new();
        let mut tagKeys: string[] = [];
        let mut fallbackArms: number[] = [];
        let mut k = 0;
        while (k < nArms) {
          let p = armData[k].pat;
          if (isWildOrVarPat(p)) {
            fallbackArms.push(k);
          } else {
            let cname = extractCtorName(p);
            let tId = getCtorMeta(st, cname).tag;
            let tKey = to_string(tId);
            if (!Map.has(tagToArms, tKey)) {
              let emptyList: number[] = [];
              let _s = Map.set(tagToArms, tKey, emptyList);
              tagKeys.push(tKey);
            }
            let mut list: number[] = Map.get(tagToArms, tKey);
            list.push(k);
            let _s2 = Map.set(tagToArms, tKey, list);
          }
          k = k + 1;
        }

        let firstFbLbl = Array.len(fallbackArms) > 0 ? ("match.arm" + to_string(fallbackArms[0]) + "_" + to_string(id)) : defaultLbl;
        let mut switchCases: string[] = [];
        let mut tki = 0;
        while (tki < Array.len(tagKeys)) {
          let tk = tagKeys[tki];
          let lst: number[] = Map.get(tagToArms, tk);
          switchCases.push("i32 " + tk + ", label %match.arm" + to_string(lst[0]) + "_" + to_string(id));
          tki = tki + 1;
        }
        buf.lines.push("  switch i32 " + tagR + ", label %" + firstFbLbl + " [ " + Array.join(switchCases, " ") + " ]");

        let mut i = 0;
        while (i < nArms) {
          let arm = armData[i];
          let armLbl = "match.arm" + to_string(i) + "_" + to_string(id);
          buf.lines.push(armLbl + ":");
          st.curBlock = armLbl;

          let mut nextOnFail = firstFbLbl;
          if (isWildOrVarPat(arm.pat)) {
            let mut posFb = -1;
            let mut fbi = 0;
            while (fbi < Array.len(fallbackArms)) {
              if (fallbackArms[fbi] == i) { posFb = fbi; break; }
              fbi = fbi + 1;
            }
            nextOnFail = (posFb >= 0 && posFb + 1 < Array.len(fallbackArms))
              ? ("match.arm" + to_string(fallbackArms[posFb + 1]) + "_" + to_string(id))
              : defaultLbl;
          } else {
            let cname = extractCtorName(arm.pat);
            let tk = to_string(getCtorMeta(st, cname).tag);
            let sameTag: number[] = Map.has(tagToArms, tk) ? Map.get(tagToArms, tk) : [];
            let mut posT = -1;
            let mut sti = 0;
            while (sti < Array.len(sameTag)) {
              if (sameTag[sti] == i) { posT = sti; break; }
              sti = sti + 1;
            }
            if (posT >= 0 && posT + 1 < Array.len(sameTag)) {
              nextOnFail = "match.arm" + to_string(sameTag[posT + 1]) + "_" + to_string(id);
            }
          }

          let armEnv = cloneEnvFrame(st, envId);
          emitPatternMatch(st, scrutRes, arm.pat, armEnv, nextOnFail, buf.lines, false);

          if (arm.hasGuard && Array.len(arm.guard) > 0) {
            let gRaw = compileExpr(st, arm.guard[0], armEnv, buf);
            let gBool = ensureBool(st, gRaw, buf.lines);
            let gpLbl = "match.guard_pass_" + to_string(id) + "_" + to_string(i);
            buf.lines.push("  br i1 " + gBool.reg + ", label %" + gpLbl + ", label %" + nextOnFail);
            buf.lines.push(gpLbl + ":");
            st.curBlock = gpLbl;
          }

          let armRes = compileExpr(st, arm.body, armEnv, buf);
          let endLbl = st.curBlock;
          let brIdx = Array.len(buf.lines);
          if (!armRes.terminated) {
            buf.lines.push("  br label %" + mergeLbl);
            phiInfos.push({ reg: armRes.reg, ty: armRes.ty, kind: armRes.kind, label: endLbl, brIdx: brIdx });
          }
          i = i + 1;
        }

        if (Array.len(fallbackArms) == 0) {
          buf.lines.push(defaultLbl + ":");
          st.curBlock = defaultLbl;
          let defBr = Array.len(buf.lines);
          buf.lines.push("  br label %" + mergeLbl);
          phiInfos.push({ reg: "0.0", ty: "double", kind: "number", label: defaultLbl, brIdx: defBr });
        }
      } else {
        // Sequential chain for literals / tuples / records / mixed
        let mut curCheckLbl = "match.check" + to_string(id) + "_0";
        buf.lines.push("  br label %" + curCheckLbl);

        let mut i = 0;
        while (i < nArms) {
          let arm = armData[i];
          let armLbl = "match.arm" + to_string(i) + "_" + to_string(id);
          let nextCheckLbl = i + 1 < nArms ? ("match.check" + to_string(id) + "_" + to_string(i + 1)) : defaultLbl;

          buf.lines.push(curCheckLbl + ":");
          st.curBlock = curCheckLbl;
          buf.lines.push("  br label %" + armLbl);

          buf.lines.push(armLbl + ":");
          st.curBlock = armLbl;
          let armEnv = cloneEnvFrame(st, envId);
          emitPatternMatch(st, scrutRes, arm.pat, armEnv, nextCheckLbl, buf.lines, true);

          if (arm.hasGuard && Array.len(arm.guard) > 0) {
            let gRaw = compileExpr(st, arm.guard[0], armEnv, buf);
            let gBool = ensureBool(st, gRaw, buf.lines);
            let gpLbl = "match.guard_pass_" + to_string(id) + "_" + to_string(i);
            buf.lines.push("  br i1 " + gBool.reg + ", label %" + gpLbl + ", label %" + nextCheckLbl);
            buf.lines.push(gpLbl + ":");
            st.curBlock = gpLbl;
          }

          let armRes = compileExpr(st, arm.body, armEnv, buf);
          let endLbl = st.curBlock;
          let brIdx = Array.len(buf.lines);
          if (!armRes.terminated) {
            buf.lines.push("  br label %" + mergeLbl);
            phiInfos.push({ reg: armRes.reg, ty: armRes.ty, kind: armRes.kind, label: endLbl, brIdx: brIdx });
          }

          curCheckLbl = nextCheckLbl;
          i = i + 1;
        }

        buf.lines.push(defaultLbl + ":");
        st.curBlock = defaultLbl;
        let defBr = Array.len(buf.lines);
        buf.lines.push("  br label %" + mergeLbl);
        phiInfos.push({ reg: "0.0", ty: "double", kind: "number", label: defaultLbl, brIdx: defBr });
      }

      if (Array.len(phiInfos) == 0) {
        let rt = st.curFnRetTy == "i32" ? "double" : st.curFnRetTy;
        return mkTerm(rt, st.curFnRetKind);
      }

      let norm = normalizePhiEntries(st, phiInfos, buf.lines);
      buf.lines = norm.updatedLines;
      buf.lines.push(mergeLbl + ":");
      st.curBlock = mergeLbl;
      let phiR = nextReg(st);
      let mut phiArgs: string[] = [];
      let mut pk = 0;
      while (pk < Array.len(norm.pairs)) {
        phiArgs.push("[ " + norm.pairs[pk].reg + ", %" + norm.pairs[pk].label + " ]");
        pk = pk + 1;
      }
      buf.lines.push("  " + phiR + " = phi " + norm.mergeTy + " " + Array.join(phiArgs, ", "));
      return mkVal(phiR, norm.mergeTy, norm.mergeKind);
    },

    _ => mkVal("0.0", "double", "number"),
  };
}

function compileStmt(st: EmitterState, stmt: AstNode, envId: number, buf: LineBuf, isTopLevel: boolean): CompiledVal {
  return match (stmt) {
    SEmpty(_sp) => mkVal("0.0", "double", "number"),
    STypeAlias(_n, _ie, _tp, _t, _d, _sp) => mkVal("0.0", "double", "number"),
    SGadt(_n, _ie, _tp, _v, _d, _sp) => mkVal("0.0", "double", "number"),
    SExternFn(_n, _mn, _js, _tp, _ps, _hr, _r, _ie, _d, _sp) => mkVal("0.0", "double", "number"),
    SExternType(_n, _tp, _t, _ie, _d, _sp) => mkVal("0.0", "double", "number"),
    SExternVal(_n, _mn, _js, _an, _ie, _d, _sp) => mkVal("0.0", "double", "number"),
    SExternModule(_mn, _b, _ie, _d, _sp) => mkVal("0.0", "double", "number"),
    SImport(_pp, _al, _is, _sp2, _sa, _iw, _ie, _sp) => mkVal("0.0", "double", "number"),
    SFn(_n, _ie, _ip, _tp, _ps, _ri, _r, _b, _w, _d, _sp) => mkVal("0.0", "double", "number"),

    SModule(modName, _ie, body, _d, _sp) => {
      let mut i = 0;
      while (i < Array.len(body)) {
        let s = body[i];
        let r = match (s) {
          SLet(vname, _im, _ic, _ie2, _ha, _an, init, _dc, _sp2) => {
            let full = modName + "_" + vname;
            let iv = compileExpr(st, init, envId, buf);
            if (iv.terminated) { return iv; }
            if (Map.has(st.globalSyms, full)) {
              let gb: { globalSym: string, kind: string } = Map.get(st.globalSyms, full);
              let bx = boxValue(st, iv, buf.lines);
              buf.lines.push("  store ptr " + bx.reg + ", ptr " + gb.globalSym);
            }
            mkVal("0.0", "double", "number")
          },
          SExpr(ex, _sp2) => compileExpr(st, ex, envId, buf),
          _ => mkVal("0.0", "double", "number"),
        };
        if (r.terminated) { return r; }
        i = i + 1;
      }
      mkVal("0.0", "double", "number")
    },

    SLet(name, isMut, _ic, _ie, hasAnnot, annotArr, init, _dc, _sp) => {
      let valRes = compileExpr(st, init, envId, buf);
      if (valRes.terminated) { return valRes; }
      if (isTopLevel && Map.has(st.globalSyms, name)) {
        let gb: { globalSym: string, kind: string } = Map.get(st.globalSyms, name);
        let bx = boxValue(st, valRes, buf.lines);
        buf.lines.push("  store ptr " + bx.reg + ", ptr " + gb.globalSym);
        return mkVal("0.0", "double", "number");
      }
      let ann = (hasAnnot && Array.len(annotArr) > 0) ? [astTypeToLLVM(annotArr[0])] : [];
      let slotTy = Array.len(ann) > 0 ? ann[0].ty : valRes.ty;
      let slotKind = Array.len(ann) > 0 ? ann[0].kind : valRes.kind;
      let finalV = convertToType(st, valRes, slotTy, slotKind, buf.lines);
      let needsCell = Map.has(st.capturedVars, name) && (isMut || Map.has(st.assignedVars, name));
      if (needsCell) {
        let bx = boxValue(st, finalV, buf.lines);
        let cell = nextReg(st);
        buf.lines.push("  " + cell + " = call ptr @_tl_cell_new(ptr " + bx.reg + ")");
        let slot = allocSlot(st, name, "var");
        buf.lines.push("  " + slot + " = alloca ptr");
        buf.lines.push("  store ptr " + cell + ", ptr " + slot);
        envBind(st, envId, name, { slot: slot, ty: slotTy, kind: slotKind, isCell: true });
      } else {
        let slot = allocSlot(st, name, "var");
        buf.lines.push("  " + slot + " = alloca " + slotTy);
        buf.lines.push("  store " + slotTy + " " + finalV.reg + ", ptr " + slot);
        envBind(st, envId, name, { slot: slot, ty: slotTy, kind: slotKind, isCell: false });
      }
      mkVal("0.0", "double", "number")
    },

    SExpr(ex, _sp) => compileExpr(st, ex, envId, buf),
    _ => mkVal("0.0", "double", "number"),
  };
}

// ============================================================================
// Function Compilation & Alloca Hoisting
// ============================================================================

function isSimpleStaticAllocaLine(line: string): boolean {
  return String.contains(line, " = alloca ");
}

function isBlockLabelLine(line: string): boolean {
  let tr = String.trim(line);
  return String.endsWith(tr, ":") && !String.startsWith(tr, ";") && !String.contains(tr, " ");
}

function hoistAllocasInLines(lines: string[]): string[] {
  let mut out: string[] = [];
  let mut i = 0;
  let n = Array.len(lines);
  while (i < n) {
    let line = lines[i];
    if (String.startsWith(line, "define ") && String.endsWith(String.trim(line), "{")) {
      let mut fnLines: string[] = [line];
      i = i + 1;
      while (i < n && lines[i] != "}") {
        fnLines.push(lines[i]);
        i = i + 1;
      }
      if (i < n) {
        fnLines.push(lines[i]);
        i = i + 1;
      }
      let mut entryIdx = -1;
      let mut fi = 0;
      while (fi < Array.len(fnLines)) {
        if (fnLines[fi] == "entry:") {
          entryIdx = fi;
          break;
        }
        fi = fi + 1;
      }
      if (entryIdx >= 0) {
        let mut hoisted: string[] = [];
        let mut body: string[] = [];
        let mut j = 0;
        while (j < Array.len(fnLines)) {
          let fl = fnLines[j];
          if (isSimpleStaticAllocaLine(fl)) {
            hoisted.push(fl);
          } else {
            body.push(fl);
          }
          j = j + 1;
        }
        let mut newEntry = -1;
        let mut k = 0;
        while (k < Array.len(body)) {
          if (body[k] == "entry:") { newEntry = k; break; }
          k = k + 1;
        }
        let mut b1 = 0;
        while (b1 <= newEntry) { out.push(body[b1]); b1 = b1 + 1; }
        let mut h1 = 0;
        while (h1 < Array.len(hoisted)) { out.push(hoisted[h1]); h1 = h1 + 1; }
        let mut b2 = newEntry + 1;
        while (b2 < Array.len(body)) { out.push(body[b2]); b2 = b2 + 1; }
      } else {
        let mut x = 0;
        while (x < Array.len(fnLines)) { out.push(fnLines[x]); x = x + 1; }
      }
    } else {
      out.push(line);
      i = i + 1;
    }
  }
  return out;
}

function compileFnDecl(st: EmitterState, sym: string, params: AstParam[], body: AstNode, whereDecls: AstNode[]): string {
  let sig: FnSig = Map.get(st.funcSigs, sym);
  st.regCounter = 1;
  st.curBlock = "entry";
  st.usedSlots = Map.new();
  st.loopStack = [];
  st.curFnRetTy = sig.retTy;
  st.curFnRetKind = sig.retKind;
  st.capturedVars = Map.new();
  st.assignedVars = Map.new();

  let initBound = Map.new();
  let mut bi = 0;
  while (bi < Array.len(params)) {
    let _s = Map.set(initBound, params[bi].name, 0);
    bi = bi + 1;
  }
  let mut wi = 0;
  while (wi < Array.len(whereDecls)) {
    analyzeAstCaptures(st, whereDecls[wi], 0, initBound);
    wi = wi + 1;
  }
  analyzeAstCaptures(st, body, 0, initBound);

  let fnEnv = allocEnvFrame(st, -1);
  let buf: LineBuf = { lines: [] };
  let mut pDefs: string[] = [];
  let mut i = 0;
  while (i < Array.len(params)) {
    pDefs.push(sig.paramTypes[i] + " %arg." + sanitizeIdent(params[i].name));
    i = i + 1;
  }
  buf.lines.push("define " + sig.retTy + " @" + sym + "(" + Array.join(pDefs, ", ") + ") {");
  buf.lines.push("entry:");

  let mut j = 0;
  while (j < Array.len(params)) {
    let pn = params[j].name;
    let pTy = sig.paramTypes[j];
    let pKind = sig.paramKinds[j];
    let argReg = "%arg." + sanitizeIdent(pn);
    let needsCell = Map.has(st.capturedVars, pn) && Map.has(st.assignedVars, pn);
    if (needsCell) {
      let bx = boxValue(st, mkVal(argReg, pTy, pKind), buf.lines);
      let cell = nextReg(st);
      buf.lines.push("  " + cell + " = call ptr @_tl_cell_new(ptr " + bx.reg + ")");
      let addrSlot = allocSlot(st, pn, "addr");
      buf.lines.push("  " + addrSlot + " = alloca ptr");
      buf.lines.push("  store ptr " + cell + ", ptr " + addrSlot);
      envBind(st, fnEnv, pn, { slot: addrSlot, ty: pTy, kind: pKind, isCell: true });
    } else {
      let addrSlot = allocSlot(st, pn, "addr");
      buf.lines.push("  " + addrSlot + " = alloca " + pTy);
      buf.lines.push("  store " + pTy + " " + argReg + ", ptr " + addrSlot);
      envBind(st, fnEnv, pn, { slot: addrSlot, ty: pTy, kind: pKind, isCell: false });
    }
    j = j + 1;
  }

  let mut wj = 0;
  while (wj < Array.len(whereDecls)) {
    let _wr = compileStmt(st, whereDecls[wj], fnEnv, buf, false);
    wj = wj + 1;
  }

  let res = compileExpr(st, body, fnEnv, buf);
  if (!res.terminated) {
    let conv = convertToType(st, res, sig.retTy, sig.retKind, buf.lines);
    buf.lines.push("  ret " + sig.retTy + " " + conv.reg);
  }
  buf.lines.push("}");
  return Array.join(buf.lines, "\n");
}

// ============================================================================
// Declaration Registration & Top-Level Entry Assembly
// ============================================================================

function registerStmtDecls(st: EmitterState, stmt: AstNode, prefix: string): void {
  let _d = match (stmt) {
    SGadt(_n, _ie, _tp, variants, _dc, _sp) => {
      let mut vi = 0;
      while (vi < Array.len(variants)) {
        let v = variants[vi];
        let _s = Map.set(st.adtCtors, v.name, { tag: vi, arity: Array.len(v.paramNames), adtName: _n });
        if (prefix != "") {
          let _s2 = Map.set(st.adtCtors, prefix + v.name, { tag: vi, arity: Array.len(v.paramNames), adtName: _n });
        }
        vi = vi + 1;
      }
      true
    },
    SLet(name, _im, _ic, _ie, ha, an, _init, _dc, _sp) => {
      let symKey = prefix + name;
      if (!Map.has(st.globalSyms, symKey)) {
        let gSym = "@_tl_glob_" + sanitizeIdent(symKey);
        let k = (ha && Array.len(an) > 0) ? astTypeToLLVM(an[0]).kind : "any";
        let _sg = Map.set(st.globalSyms, symKey, { globalSym: gSym, kind: k });
        let mut gl = st.globalList;
        gl.push(gSym);
        st.globalList = gl;
      }
      true
    },
    SExternFn(name, _mn, js, _tp, params, hr, ra, _ie, _dc, _sp) => {
      let symKey = prefix + name;
      let mut pTys: string[] = [];
      let mut pKinds: string[] = [];
      let mut i = 0;
      while (i < Array.len(params)) {
        let ei = astTypeToExternLLVM(params[i].ty);
        pTys.push(ei.ty);
        pKinds.push(ei.kind);
        i = i + 1;
      }
      let retInfo = (hr && Array.len(ra) > 0) ? astTypeToExternLLVM(ra[0]) : { ty: "void", kind: "number" };
      let _se = Map.set(st.externSigs, symKey, {
        sym: symKey,
        cSymbol: js != "" ? js : symKey,
        retTy: retInfo.ty,
        retKind: retInfo.kind,
        paramTypes: pTys,
        paramKinds: pKinds,
      });
      true
    },
    SExternModule(modName, body, _ie, _dc, _sp) => {
      let mut i = 0;
      while (i < Array.len(body)) {
        registerStmtDecls(st, body[i], prefix + modName + "_");
        i = i + 1;
      }
      true
    },
    SModule(modName, _ie, body, _dc, _sp) => {
      let mut i = 0;
      while (i < Array.len(body)) {
        registerStmtDecls(st, body[i], prefix + modName + "_");
        i = i + 1;
      }
      true
    },
    SFn(name, _ie, _ip, _tp, params, retInf, retArr, body, _w, _dc, _sp) => {
      let sym = sanitizeIdent(prefix + name);
      let mut pTys: string[] = [];
      let mut pKinds: string[] = [];
      let localKinds = Map.new();
      let mut i = 0;
      while (i < Array.len(params)) {
        let p = params[i];
        let pi = p.hasType ? astTypeToLLVM(p.ty) : { ty: "ptr", kind: "any" };
        pTys.push(pi.ty);
        pKinds.push(pi.kind);
        let _lk = Map.set(localKinds, p.name, pi);
        i = i + 1;
      }
      let retInfo = (!retInf && Array.len(retArr) > 0)
        ? astTypeToLLVM(retArr[0])
        : inferFunctionReturnLLVM(st, body, localKinds);
      let _sf = Map.set(st.funcSigs, sym, {
        sym: sym,
        origName: name,
        retTy: retInfo.ty,
        retKind: retInfo.kind,
        paramTypes: pTys,
        paramKinds: pKinds,
      });
      true
    },
    _ => true,
  };
}

function compileStmtFns(st: EmitterState, stmt: AstNode, prefix: string, outFnTexts: string[]): void {
  let _d = match (stmt) {
    SFn(name, _ie, _ip, _tp, params, _ri, _r, body, whereDecls, _dc, _sp) => {
      let sym = sanitizeIdent(prefix + name);
      outFnTexts.push(compileFnDecl(st, sym, params, body, whereDecls));
      outFnTexts.push("");
      true
    },
    SModule(modName, _ie, body, _dc, _sp) => {
      let mut i = 0;
      while (i < Array.len(body)) {
        compileStmtFns(st, body[i], prefix + modName + "_", outFnTexts);
        i = i + 1;
      }
      true
    },
    _ => true,
  };
}

function buildBuiltinDecls(st: EmitterState): string[] {
  let sz = st.sizeType;
  let mut raw: string[] = [];
  if (st.target == "wasm-js") {
    raw.push("declare void @_tl_print_str(ptr)");
    raw.push("declare void @_tl_println_str(ptr)");
    raw.push("declare void @_tl_print_num(double)");
    raw.push("declare void @_tl_println_num(double)");
    raw.push("declare void @_tl_print_bool(i1)");
    raw.push("declare void @_tl_println_bool(i1)");
  } else {
    raw.push("declare i32 @printf(ptr, ...)");
    raw.push("declare i32 @puts(ptr)");
    raw.push("declare void @tl_set_args(i32, ptr)");
  }

  let fixed = [
    "declare ptr @malloc(" + sz + ")",
    "declare void @free(ptr)",
    "declare " + sz + " @strlen(ptr)",
    "declare ptr @strcpy(ptr, ptr)",
    "declare ptr @strcat(ptr, ptr)",
    "declare i32 @strcmp(ptr, ptr)",
    "declare ptr @to_string(double)",
    "declare ptr @concat(ptr, ptr)",
    "declare double @llvm.sqrt.f64(double)",
    "declare double @llvm.floor.f64(double)",
    "declare double @llvm.ceil.f64(double)",
    "declare double @llvm.fabs.f64(double)",
    "declare double @llvm.pow.f64(double, double)",
    "declare double @llvm.sin.f64(double)",
    "declare double @llvm.cos.f64(double)",
    "declare double @llvm.round.f64(double)",
    "declare double @Math_min(double, double)",
    "declare double @Math_max(double, double)",
    "declare double @Math_atan2(double, double)",
    "declare double @Math_log(double)",
    "declare double @Math_random()",
    "declare double @Math_sqrt(double)",
    "declare double @Math_pow(double, double)",
    "declare double @Math_abs(double)",
    "declare double @Math_floor(double)",
    "declare double @Math_ceil(double)",
    "declare double @Math_sin(double)",
    "declare double @Math_cos(double)",
    "declare double @Math_round(double)",
    "declare double @Math_bitwise_and(double, double)",
    "declare double @Math_bitwise_or(double, double)",
    "declare double @Math_bitwise_xor(double, double)",
    "declare double @Math_bitwise_not(double)",
    "declare double @Math_bitwise_shl(double, double)",
    "declare double @Math_bitwise_shr(double, double)",
    "declare double @parse_int(ptr)",
    "declare double @parse_float(ptr)",
    "declare double @time_now()",
    "declare double @len(ptr)",
    "declare ptr @_tl_bool_to_string(i1)",
    "declare ptr @_tl_any_to_string(ptr)",
    "declare ptr @_tl_box_double(double)",
    "declare ptr @_tl_box_bool(i1)",
    "declare double @_tl_unbox_double(ptr)",
    "declare i1 @_tl_unbox_bool(ptr)",
    "declare i1 @_tl_eq_any(ptr, ptr)",
    "declare ptr @_tl_record_new()",
    "declare void @_tl_record_set(ptr, ptr, ptr)",
    "declare void @_tl_record_copy(ptr, ptr)",
    "declare ptr @_tl_record_get(ptr, ptr)",
    "declare ptr @_tl_env_alloc(i32)",
    "declare void @_tl_env_set(ptr, i32, ptr)",
    "declare ptr @_tl_env_get(ptr, i32)",
    "declare ptr @_tl_cell_new(ptr)",
    "declare ptr @_tl_cell_get(ptr)",
    "declare void @_tl_cell_set(ptr, ptr)",
    "declare ptr @_tl_make_closure(ptr, ptr)",
    "declare ptr @_tl_make_fn_ref(ptr)",
    "declare ptr @_tl_mark_method(ptr)",
    "declare ptr @_tl_call_closure_argv(ptr, i32, ptr)",
    "declare ptr @_tl_call_member_argv(ptr, ptr, i32, ptr)",
    "declare ptr @_tl_range(double, double, i1)",
    "declare ptr @map(ptr, ptr)",
    "declare ptr @filter(ptr, ptr)",
    "declare ptr @flatMap(ptr, ptr)",
    "declare ptr @Array_map(ptr, ptr)",
    "declare ptr @Array_filter(ptr, ptr)",
    "declare ptr @Array_reduce(ptr, ptr, ptr)",
    "declare ptr @Array_push(ptr, ptr)",
    "declare ptr @Array_pop(ptr)",
    "declare ptr @Array_slice(ptr, double, double)",
    "declare ptr @Array_concat(ptr, ptr)",
    "declare ptr @Array_join(ptr, ptr)",
    "declare ptr @Array_reverse(ptr)",
    "declare i1 @Array_includes(ptr, ptr)",
    "declare double @Array_indexOf(ptr, ptr)",
    "declare ptr @Array_find(ptr, ptr)",
    "declare i1 @Array_some(ptr, ptr)",
    "declare i1 @Array_every(ptr, ptr)",
    "declare ptr @Array_flatMap(ptr, ptr)",
    "declare ptr @Array_sort(ptr)",
    "declare ptr @Array_range(double, double)",
    "declare ptr @String_concat(ptr, ptr)",
    "declare ptr @String_trim(ptr)",
    "declare ptr @String_toUpperCase(ptr)",
    "declare ptr @String_toLowerCase(ptr)",
    "declare ptr @String_split(ptr, ptr)",
    "declare ptr @String_slice(ptr, double, double)",
    "declare ptr @String_substring(ptr, double, double)",
    "declare i1 @String_contains(ptr, ptr)",
    "declare i1 @String_startsWith(ptr, ptr)",
    "declare i1 @String_endsWith(ptr, ptr)",
    "declare double @String_indexOf(ptr, ptr)",
    "declare ptr @String_replace(ptr, ptr, ptr)",
    "declare ptr @String_repeat(ptr, double)",
    "declare ptr @String_padStart(ptr, double, ptr)",
    "declare ptr @String_padEnd(ptr, double, ptr)",
    "declare double @String_lastIndexOf(ptr, ptr)",
    "declare ptr @String_replaceAll(ptr, ptr, ptr)",
    "declare i1 @String_isEmpty(ptr)",
    "declare double @String_charCodeAt(ptr, double)",
    "declare ptr @String_fromCharCode(double)",
    "declare ptr @Map_new()",
    "declare ptr @Map_set(ptr, ptr, ptr)",
    "declare ptr @Map_get(ptr, ptr)",
    "declare i1 @Map_has(ptr, ptr)",
    "declare i1 @Map_delete(ptr, ptr)",
    "declare ptr @Map_keys(ptr)",
    "declare ptr @Map_values(ptr)",
    "declare ptr @Map_entries(ptr)",
    "declare double @Map_size(ptr)",
    "declare void @Map_clear(ptr)",
    "declare ptr @Set_new()",
    "declare ptr @Set_add(ptr, ptr)",
    "declare i1 @Set_has(ptr, ptr)",
    "declare i1 @Set_delete(ptr, ptr)",
    "declare ptr @Set_values(ptr)",
    "declare double @Set_size(ptr)",
    "declare void @Set_clear(ptr)",
    "declare ptr @JSON_parse(ptr)",
    "declare ptr @JSON_stringify(ptr)",
    "declare void @tl_frame_begin()",
    "declare void @tl_frame_end()",
    "declare ptr @OS_args()",
    "declare double @OS_argCount()",
    "declare ptr @OS_env(ptr)",
    "declare void @OS_exit(double)",
    "declare void @OS_sleep(double)",
    "declare ptr @FS_readFile(ptr)",
    "declare void @FS_writeFile(ptr, ptr)",
    "declare i1 @FS_exists(ptr)",
    "declare ptr @FS_readDir(ptr)",
    "declare i1 @FS_mkdir(ptr)",
    "declare i1 @FS_remove(ptr)",
    "declare void @IO_eprintln(ptr)",
    "declare ptr @IO_readLine()",
    "declare ptr @IO_prompt(ptr)",
    "declare ptr @IO_readAll()",
    "declare void @_tl_array_register(ptr)",
    "declare ptr @_tl_array_push(ptr, ptr)",
    "declare ptr @_tl_index_get(ptr, ptr)",
    "declare void @_tl_index_set(ptr, ptr, ptr)",
    "declare ptr @_tl_adt_field(ptr, i32)",
    "declare ptr @_tl_add_any(ptr, ptr)",
    "declare ptr @Option_Some(ptr)",
    "declare ptr @Option_None()",
    "declare i1 @Option_isSome(ptr)",
    "declare i1 @Option_isNone(ptr)",
    "declare ptr @Option_getOrElse(ptr, ptr)",
    "declare ptr @Option_map(ptr, ptr)",
    "declare ptr @Option_flatMap(ptr, ptr)",
    "declare ptr @Result_Ok(ptr)",
    "declare ptr @Result_Err(ptr)",
    "declare i1 @Result_isOk(ptr)",
    "declare i1 @Result_isErr(ptr)",
    "declare ptr @Result_getOrElse(ptr, ptr)",
    "declare ptr @Result_map(ptr, ptr)",
    "declare ptr @Result_flatMap(ptr, ptr)",
    "declare ptr @Either_Left(ptr)",
    "declare ptr @Either_Right(ptr)",
    "declare ptr @Either_map(ptr, ptr)",
    "declare ptr @Either_flatMap(ptr, ptr)"
  ];

  let mut combined = Array.concat(raw, fixed);
  let mut filtered: string[] = [];
  let mut i = 0;
  while (i < Array.len(combined)) {
    let line = combined[i];
    let atPos = String.indexOf(line, "@");
    let lpPos = String.indexOf(line, "(");
    let mut keep = true;
    if (atPos >= 0 && lpPos > atPos) {
      let sym = String.substring(line, atPos + 1, lpPos);
      if (Map.has(st.funcSigs, sym)) {
        keep = false;
      }
    }
    if (keep) {
      filtered.push(line);
    }
    i = i + 1;
  }
  return filtered;
}

export function emitLLVMIR(
  prog: AstProgram,
  checkRes: CheckResult,
  target: string,
  triple: string
): string {
  let prof = target == "" ? "native" : target;
  let st = makeEmitterState(prof, triple);

  // Register ADT constructor metadata from CheckResult
  let ctorKeys = Map.keys(checkRes.ctorTags);
  let mut cki = 0;
  while (cki < Array.len(ctorKeys)) {
    let ck = ctorKeys[cki];
    let t: number = Map.get(checkRes.ctorTags, ck);
    let a: number = Map.has(checkRes.ctorArities, ck) ? Map.get(checkRes.ctorArities, ck) : 0;
    let an: string = Map.has(checkRes.ctorAdt, ck) ? Map.get(checkRes.ctorAdt, ck) : "";
    let _s = Map.set(st.adtCtors, ck, { tag: t, arity: a, adtName: an });
    cki = cki + 1;
  }

  // Register declarations across imported modules + main program (forward references)
  let mut imi = 0;
  while (imi < Array.len(checkRes.importedModules)) {
    let im: ImportedModule = checkRes.importedModules[imi];
    let mut si = 0;
    while (si < Array.len(im.program.statements)) {
      registerStmtDecls(st, im.program.statements[si], "");
      si = si + 1;
    }
    imi = imi + 1;
  }
  let mut mi = 0;
  while (mi < Array.len(prog.statements)) {
    registerStmtDecls(st, prog.statements[mi], "");
    mi = mi + 1;
  }

  // Compile all functions across imported modules + main program
  let mut funcTexts: string[] = [];
  let mut imj = 0;
  while (imj < Array.len(checkRes.importedModules)) {
    let im: ImportedModule = checkRes.importedModules[imj];
    let mut si = 0;
    while (si < Array.len(im.program.statements)) {
      compileStmtFns(st, im.program.statements[si], "", funcTexts);
      si = si + 1;
    }
    imj = imj + 1;
  }
  let mut mj = 0;
  while (mj < Array.len(prog.statements)) {
    compileStmtFns(st, prog.statements[mj], "", funcTexts);
    mj = mj + 1;
  }

  // Compile @main entry function
  st.regCounter = 1;
  st.curBlock = "entry";
  st.usedSlots = Map.new();
  st.curFnRetTy = "i32";
  st.curFnRetKind = "number";
  st.loopStack = [];
  st.capturedVars = Map.new();
  st.assignedVars = Map.new();

  let mainBound = Map.new();
  let mut aci = 0;
  while (aci < Array.len(prog.statements)) {
    analyzeAstCaptures(st, prog.statements[aci], 0, mainBound);
    aci = aci + 1;
  }

  let mainEnv = allocEnvFrame(st, -1);
  let mainBuf: LineBuf = { lines: [] };
  if (prof == "wasm-js") {
    mainBuf.lines.push("define i32 @main() {");
    mainBuf.lines.push("entry:");
  } else {
    mainBuf.lines.push("define i32 @main(i32 %argc, ptr %argv) {");
    mainBuf.lines.push("entry:");
    mainBuf.lines.push("  call void @tl_set_args(i32 %argc, ptr %argv)");
  }

  // Execute top-level statements from imported modules first, then main program
  let mut lastVal = mkVal("0.0", "double", "number");
  let mut imk = 0;
  while (imk < Array.len(checkRes.importedModules)) {
    let im: ImportedModule = checkRes.importedModules[imk];
    let mut si = 0;
    while (si < Array.len(im.program.statements)) {
      let sv = compileStmt(st, im.program.statements[si], mainEnv, mainBuf, true);
      if (sv.terminated) { lastVal = sv; break; }
      si = si + 1;
    }
    imk = imk + 1;
  }

  let mut mk = 0;
  while (mk < Array.len(prog.statements) && !lastVal.terminated) {
    let stNode = prog.statements[mk];
    let sv = compileStmt(st, stNode, mainEnv, mainBuf, true);
    lastVal = sv;
    mk = mk + 1;
  }

  if (!lastVal.terminated) {
    mainBuf.lines.push("  ret i32 0");
  }
  mainBuf.lines.push("}");

  if (prof == "wasm-wasi") {
    mainBuf.lines.push("");
    mainBuf.lines.push("define i32 @__main_argc_argv(i32 %argc, ptr %argv) {");
    mainBuf.lines.push("entry:");
    mainBuf.lines.push("  %res = call i32 @main(i32 %argc, ptr %argv)");
    mainBuf.lines.push("  ret i32 %res");
    mainBuf.lines.push("}");
  }
  funcTexts.push(Array.join(mainBuf.lines, "\n"));

  // Assemble header + declarations + constants + globals + functions
  let mut header: string[] = [
    "; ============================================================================",
    "; typelang-native :: LLVM IR Output (Opaque-Pointer SSA)",
    "; Target Profile: " + prof + " (size_t=" + st.sizeType + ", ptr=" + to_string(st.ptrSize) + "B)",
    "; ============================================================================",
    "; ModuleID = 'typelang_native'"
  ];

  if (prof == "wasm-wasi" || prof == "wasm-js") {
    header.push("target datalayout = \"e-m:e-p:32:32-p10:8:8-p20:8:8-i64:64-f128:64-n32:64-S128-ni:1:10:20\"");
  }
  if (triple != "") {
    header.push("target triple = \"" + triple + "\"");
  } else if (prof == "wasm-wasi") {
    header.push("target triple = \"wasm32-wasip1\"");
  } else if (prof == "wasm-js") {
    header.push("target triple = \"wasm32-unknown-unknown\"");
  }

  header.push("");
  header.push("%struct.GADTValue = type { i32, ptr }");
  header.push("%struct.Array = type { i32, ptr }");
  header.push("%struct.Record = type { i32, ptr, ptr }");
  header.push("%struct.Closure = type { ptr, ptr }");
  header.push("");

  let bDecls = buildBuiltinDecls(st);
  let mut bdi = 0;
  while (bdi < Array.len(bDecls)) {
    header.push(bDecls[bdi]);
    bdi = bdi + 1;
  }

  header.push("");
  header.push("@.fmt_num = private unnamed_addr constant [4 x i8] c\"%g\\0A\\00\"");
  header.push("@.fmt_num_raw = private unnamed_addr constant [3 x i8] c\"%g\\00\"");
  header.push("@.fmt_str = private unnamed_addr constant [4 x i8] c\"%s\\0A\\00\"");
  header.push("@.fmt_raw = private unnamed_addr constant [3 x i8] c\"%s\\00\"");
  header.push("@.fmt_bool_t = private unnamed_addr constant [6 x i8] c\"true\\0A\\00\"");
  header.push("@.fmt_bool_f = private unnamed_addr constant [7 x i8] c\"false\\0A\\00\"");
  header.push("@.str_true = private unnamed_addr constant [5 x i8] c\"true\\00\"");
  header.push("@.str_false = private unnamed_addr constant [6 x i8] c\"false\\00\"");
  header.push("");

  let mut gi = 0;
  while (gi < Array.len(st.globalList)) {
    header.push(st.globalList[gi] + " = internal global ptr null");
    gi = gi + 1;
  }
  if (Array.len(st.globalList) > 0) {
    header.push("");
  }

  let mut sci = 0;
  while (sci < Array.len(st.strList)) {
    let sc = st.strList[sci];
    header.push("@.str." + sc.id + " = private unnamed_addr constant [" + to_string(sc.byteLen) + " x i8] c\"" + sc.escaped + "\\00\"");
    sci = sci + 1;
  }
  if (Array.len(st.strList) > 0) {
    header.push("");
  }

  // Emit user extern C FFI declarations
  let extKeys = Map.keys(st.externSigs);
  let mut eki = 0;
  while (eki < Array.len(extKeys)) {
    let es: ExtSig = Map.get(st.externSigs, extKeys[eki]);
    header.push("declare " + es.retTy + " @" + es.cSymbol + "(" + Array.join(es.paramTypes, ", ") + ")");
    eki = eki + 1;
  }
  if (Array.len(extKeys) > 0) {
    header.push("");
  }

  let mut rawBodyLines: string[] = [];
  let mut hi = 0;
  while (hi < Array.len(st.helperDecls)) {
    let segs = String.split(st.helperDecls[hi], "\n");
    let mut sgi = 0;
    while (sgi < Array.len(segs)) { rawBodyLines.push(segs[sgi]); sgi = sgi + 1; }
    hi = hi + 1;
  }
  let mut fti = 0;
  while (fti < Array.len(funcTexts)) {
    let segs = String.split(funcTexts[fti], "\n");
    let mut sgi = 0;
    while (sgi < Array.len(segs)) { rawBodyLines.push(segs[sgi]); sgi = sgi + 1; }
    fti = fti + 1;
  }

  let hoistedBody = hoistAllocasInLines(rawBodyLines);
  return Array.join(Array.concat(header, hoistedBody), "\n") + "\n";
}
