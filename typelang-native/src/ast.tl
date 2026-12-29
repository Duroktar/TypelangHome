// ============================================================================
// typelang-native :: Explicit Abstract Syntax Tree (AST)
// Algebraic AST representation decoupled from parsing, checking, and codegen.
// ============================================================================

export type AstSpan = {
  line: number,
  col: number,
  endLine: number,
  endCol: number
};

export function emptySpan(): AstSpan {
  return { line: 1, col: 1, endLine: 1, endCol: 1 };
}

export function mkSpan(line: number, col: number, endLine: number, endCol: number): AstSpan {
  return { line: line, col: col, endLine: endLine, endCol: endCol };
}

export type AstTypeExpr =
  | TENamed(name: string, args: AstTypeExpr[], span: AstSpan)
  | TEVar(name: string, span: AstSpan)
  | TEArray(elem: AstTypeExpr, span: AstSpan)
  | TETuple(elems: AstTypeExpr[], span: AstSpan)
  | TERecord(fieldNames: string[], fieldMut: boolean[], fieldOpt: boolean[], fieldTypes: AstTypeExpr[], span: AstSpan)
  | TEFun(typeParams: string[], paramNames: string[], paramTypes: AstTypeExpr[], ret: AstTypeExpr, span: AstSpan)
  | TEHktApp(target: AstTypeExpr, args: AstTypeExpr[], span: AstSpan)
  | TETypeLambda(params: string[], body: AstTypeExpr, span: AstSpan);

export type AstParam = {
  name: string,
  hasType: boolean,
  isOptional: boolean,
  ty: AstTypeExpr,
  span: AstSpan
};

export type AstVariant = {
  name: string,
  typeParams: string[],
  paramNames: string[],
  paramTypes: AstTypeExpr[],
  hasExplicitReturn: boolean,
  returnType: AstTypeExpr,
  docComment: string,
  span: AstSpan
};

export type AstPat =
  | PWild(span: AstSpan)
  | PVar(name: string, span: AstSpan)
  | PLit(litKind: string, text: string, span: AstSpan)
  | PCtor(name: string, args: AstPat[], span: AstSpan)
  | PTuple(elems: AstPat[], span: AstSpan)
  | PRecord(fieldNames: string[], subPats: AstPat[], hasRest: boolean, restName: string, span: AstSpan)
  | PAs(inner: AstPat, aliasName: string, span: AstSpan)
  | PRest(name: string, span: AstSpan);

export type AstNode =
  // Sub-clauses
  | NMatchArm(pat: AstPat, hasGuard: boolean, guard: AstNode[], body: AstNode, span: AstSpan)
  | NSwitchCase(isDefault: boolean, vals: AstNode[], body: AstNode, span: AstSpan)
  | NDoStep(kind: string, name: string, isMut: boolean, hasAnnot: boolean, annot: AstTypeExpr[], pat: AstPat[], isPure: boolean, expr: AstNode, span: AstSpan)
  | NMethodDef(name: string, selfParam: string, params: AstParam[], hasRet: boolean, ret: AstTypeExpr[], body: AstNode, span: AstSpan)
  // Expressions
  | ELitNum(text: string, span: AstSpan)
  | ELitStr(text: string, span: AstSpan)
  | ELitBool(val: boolean, span: AstSpan)
  | ELitNull(span: AstSpan)
  | EHole(name: string, span: AstSpan)
  | EVar(name: string, modPath: string[], span: AstSpan)
  | EBinOp(op: string, lhs: AstNode, rhs: AstNode, span: AstSpan)
  | EUnOp(op: string, arg: AstNode, span: AstSpan)
  | EAssign(target: AstNode, op: string, rhs: AstNode, span: AstSpan)
  | EIf(cond: AstNode, thenBr: AstNode, hasElse: boolean, elseBr: AstNode[], span: AstSpan)
  | EFor(hasInit: boolean, init: AstNode[], hasCond: boolean, cond: AstNode[], hasUpdate: boolean, update: AstNode[], body: AstNode, span: AstSpan)
  | EWhile(cond: AstNode, body: AstNode, span: AstSpan)
  | ESwitch(scrutinee: AstNode, cases: AstNode[], span: AstSpan)
  | EBreak(span: AstSpan)
  | EContinue(span: AstSpan)
  | EReturn(hasVal: boolean, val: AstNode[], span: AstSpan)
  | ECall(callee: AstNode, args: AstNode[], span: AstSpan)
  | EMethodCall(obj: AstNode, method: string, args: AstNode[], span: AstSpan)
  | EMember(obj: AstNode, prop: string, span: AstSpan)
  | EIndex(obj: AstNode, idx: AstNode, span: AstSpan)
  | EArray(elems: AstNode[], span: AstSpan)
  | ERecord(keys: string[], vals: AstNode[], isMuts: boolean[], methods: AstNode[], hasSpread: boolean, spread: AstNode[], span: AstSpan)
  | ETuple(elems: AstNode[], span: AstSpan)
  | EListComp(element: AstNode, param: string, iterable: AstNode, hasCond: boolean, cond: AstNode[], span: AstSpan)
  | ELambda(typeParams: string[], params: AstParam[], hasRet: boolean, ret: AstTypeExpr[], body: AstNode, span: AstSpan)
  | EBlock(stmts: AstNode[], hasResult: boolean, result: AstNode[], span: AstSpan)
  | EMatch(scrutinee: AstNode, arms: AstNode[], hasRest: boolean, span: AstSpan)
  | EDo(hasMonad: boolean, monad: AstNode[], steps: AstNode[], span: AstSpan)
  | EWhere(body: AstNode, decls: AstNode[], span: AstSpan)
  | ERange(inclusive: boolean, start: AstNode, end: AstNode, span: AstSpan)
  | EErr(msg: string, span: AstSpan)
  // Statements
  | SLet(name: string, isMut: boolean, isConst: boolean, isExported: boolean, hasAnnot: boolean, annot: AstTypeExpr[], init: AstNode, docComment: string, span: AstSpan)
  | SFn(name: string, isExported: boolean, isPure: boolean, typeParams: string[], params: AstParam[], retInferred: boolean, ret: AstTypeExpr[], body: AstNode, whereDecls: AstNode[], docComment: string, span: AstSpan)
  | STypeAlias(name: string, isExported: boolean, typeParams: string[], target: AstTypeExpr, docComment: string, span: AstSpan)
  | SGadt(name: string, isExported: boolean, typeParams: string[], variants: AstVariant[], docComment: string, span: AstSpan)
  | SModule(name: string, isExported: boolean, body: AstNode[], docComment: string, span: AstSpan)
  | SImport(pathParts: string[], alias: string, isSelective: boolean, specs: string[], specAliases: string[], isWildcard: boolean, isExported: boolean, span: AstSpan)
  | SExternModule(modName: string, body: AstNode[], isExported: boolean, docComment: string, span: AstSpan)
  | SExternFn(name: string, modName: string, jsSym: string, typeParams: string[], params: AstParam[], hasRet: boolean, ret: AstTypeExpr[], isExported: boolean, docComment: string, span: AstSpan)
  | SExternType(name: string, typeParams: string[], target: AstTypeExpr, isExported: boolean, docComment: string, span: AstSpan)
  | SExternVal(name: string, modName: string, jsSym: string, annot: AstTypeExpr, isExported: boolean, docComment: string, span: AstSpan)
  | SExpr(expr: AstNode, span: AstSpan)
  | SEmpty(span: AstSpan);

export type AstProgram = {
  statements: AstNode[],
  tokenCount: number
};

export function nodeSpan(n: AstNode): AstSpan {
  return match (n) {
    NMatchArm(_p, _hg, _g, _b, s) => s,
    NSwitchCase(_d, _v, _b, s) => s,
    NDoStep(_k, _nm, _im, _ha, _an, _pt, _ip, _e, s) => s,
    NMethodDef(_n, _sp, _ps, _hr, _r, _b, s) => s,
    ELitNum(_t, s) => s,
    ELitStr(_t, s) => s,
    ELitBool(_v, s) => s,
    ELitNull(s) => s,
    EHole(_n, s) => s,
    EVar(_nm, _mp, s) => s,
    EBinOp(_op, _l, _r, s) => s,
    EUnOp(_op, _a, s) => s,
    EAssign(_t, _op, _r, s) => s,
    EIf(_c, _t, _he, _eb, s) => s,
    EFor(_hi, _in, _hc, _co, _hu, _up, _b, s) => s,
    EWhile(_c, _b, s) => s,
    ESwitch(_sc, _cs, s) => s,
    EBreak(s) => s,
    EContinue(s) => s,
    EReturn(_hv, _v, s) => s,
    ECall(_fn, _a, s) => s,
    EMethodCall(_o, _m, _a, s) => s,
    EMember(_o, _p, s) => s,
    EIndex(_o, _i, s) => s,
    EArray(_el, s) => s,
    ERecord(_k, _v, _m, _mt, _hs, _sp, s) => s,
    ETuple(_el, s) => s,
    EListComp(_el, _p, _it, _hc, _co, s) => s,
    ELambda(_tp, _ps, _hr, _r, _b, s) => s,
    EBlock(_st, _hr, _re, s) => s,
    EMatch(_sc, _ar, _hsr, s) => s,
    EDo(_hm, _mn, _st, s) => s,
    EWhere(_b, _d, s) => s,
    ERange(_inc, _st, _en, s) => s,
    EErr(_m, s) => s,
    SLet(_n, _im, _ic, _ie, _ha, _an, _in, _dc, s) => s,
    SFn(_n, _ie, _ip, _tp, _ps, _ri, _r, _b, _w, _dc, s) => s,
    STypeAlias(_n, _ie, _tp, _t, _dc, s) => s,
    SGadt(_n, _ie, _tp, _v, _dc, s) => s,
    SModule(_n, _ie, _b, _dc, s) => s,
    SImport(_pp, _al, _is, _sp, _sa, _iw, _ie, s) => s,
    SExternModule(_mn, _b, _ie, _dc, s) => s,
    SExternFn(_n, _mn, _js, _tp, _ps, _hr, _r, _ie, _dc, s) => s,
    SExternType(_n, _tp, _t, _ie, _dc, s) => s,
    SExternVal(_n, _mn, _js, _an, _ie, _dc, s) => s,
    SExpr(_e, s) => s,
    SEmpty(s) => s,
  };
}
