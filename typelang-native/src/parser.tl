// ============================================================================
// typelang-native :: Recursive-Descent Parser (1:1 parity with src/lang/parser.ts)
// ============================================================================
import String;
import Array;
import "./types".{ Tok, Diag, mkDiag };
import "./ast".{ * };

export type ParseResult = {
  program: AstProgram,
  diags: Diag[]
};

type ParseState = {
  tokens: Tok[],
  count: number,
  mut pos: number,
  mut diags: Diag[],
  mut failed: boolean
};

function makeState(tokens: Tok[]): ParseState {
  return {
    tokens: tokens,
    count: Array.len(tokens),
    pos: 0,
    diags: [],
    failed: false,
  };
}

function peekTok(st: ParseState): Tok {
  if (st.pos < st.count) {
    return st.tokens[st.pos];
  }
  return st.tokens[st.count - 1];
}

function prevTok(st: ParseState): Tok {
  if (st.pos > 0) {
    return st.tokens[st.pos - 1];
  }
  return st.tokens[0];
}

function tokSpan(t: Tok): AstSpan {
  return mkSpan(t.line, t.col, t.endLine, t.endCol);
}

function isAtEnd(st: ParseState): boolean {
  return peekTok(st).kind == "EOF";
}

function checkKind(st: ParseState, kind: string): boolean {
  if (isAtEnd(st)) {
    return false;
  }
  return peekTok(st).kind == kind;
}

function checkTok(st: ParseState, kind: string, text: string): boolean {
  if (isAtEnd(st)) {
    return false;
  }
  let t = peekTok(st);
  return t.kind == kind && t.text == text;
}

function checkKw(st: ParseState, kw: string): boolean {
  return checkTok(st, "KEYWORD", kw);
}

function checkSym(st: ParseState, sym: string): boolean {
  return checkTok(st, "SYMBOL", sym);
}

function advanceTok(st: ParseState): Tok {
  if (!isAtEnd(st)) {
    st.pos = st.pos + 1;
  }
  return prevTok(st);
}

function matchTok(st: ParseState, kind: string, text: string): boolean {
  if (checkTok(st, kind, text)) {
    let _t = advanceTok(st);
    return true;
  }
  return false;
}

function matchKw(st: ParseState, kw: string): boolean {
  return matchTok(st, "KEYWORD", kw);
}

function matchSym(st: ParseState, sym: string): boolean {
  return matchTok(st, "SYMBOL", sym);
}

function lookaheadText(st: ParseState, offset: number): string {
  if (st.pos + offset < st.count) {
    return st.tokens[st.pos + offset].text;
  }
  return "";
}

function lookaheadKind(st: ParseState, offset: number): string {
  if (st.pos + offset < st.count) {
    return st.tokens[st.pos + offset].kind;
  }
  return "EOF";
}

function reportErr(st: ParseState, tok: Tok, msg: string): void {
  if (!st.failed) {
    let mut d = st.diags;
    d.push(mkDiag("error", tok.line, tok.col, tok.endLine, tok.endCol, "parse", msg));
    st.diags = d;
    st.failed = true;
  }
}

function expectTok(st: ParseState, kind: string, text: string, msg: string): Tok {
  if (checkTok(st, kind, text)) {
    return advanceTok(st);
  }
  let tok = peekTok(st);
  reportErr(st, tok, msg);
  return tok;
}

function expectIdentOrKw(st: ParseState, msg: string): string {
  let tok = peekTok(st);
  if (tok.kind == "IDENT" || tok.kind == "KEYWORD") {
    let _t = advanceTok(st);
    return tok.text;
  }
  reportErr(st, tok, msg);
  return "";
}

function isUpperStart(s: string): boolean {
  if (String.len(s) == 0) {
    return false;
  }
  let c = char_code(s, 0);
  return c >= 65 && c <= 90;
}

function isLowerOrUnderStart(s: string): boolean {
  if (String.len(s) == 0) {
    return false;
  }
  let c = char_code(s, 0);
  return c == 95 || (c >= 97 && c <= 122);
}

function isBaseTypeName(s: string): boolean {
  return s == "number" || s == "boolean" || s == "string" || s == "void";
}

function isStmtKw(s: string): boolean {
  return (
    s == "let" || s == "function" || s == "type" || s == "module" ||
    s == "import" || s == "export" || s == "extern" || s == "return"
  );
}

function synchronize(st: ParseState): void {
  st.failed = false;
  if (isAtEnd(st)) {
    return;
  }
  let _t = advanceTok(st);
  while (!isAtEnd(st)) {
    let p = prevTok(st);
    if (p.kind == "SYMBOL" && p.text == ";") {
      return;
    }
    let pk = peekTok(st);
    if (pk.kind == "KEYWORD") {
      let v = pk.text;
      if (
        v == "let" || v == "function" || v == "type" || v == "module" ||
        v == "import" || v == "export" || v == "match" || v == "if" ||
        v == "for" || v == "while" || v == "return"
      ) {
        return;
      }
    }
    let _a = advanceTok(st);
  }
}

// ============================================================================
// Type Params & Types
// ============================================================================

function parseSingleTypeParam(st: ParseState): string {
  let name = expectIdentOrKw(st, "Expected type parameter name");
  if (matchSym(st, "<")) {
    let mut innerParts: string[] = [];
    if (!checkSym(st, ">")) {
      let mut cont = true;
      while (cont && !isAtEnd(st)) {
        if (checkKind(st, "IDENT") || checkKind(st, "KEYWORD")) {
          let itok = advanceTok(st);
          if (itok.text == "_" || itok.text == "*") {
            innerParts.push("_");
          } else {
            let mut iname = itok.text;
            if (matchSym(st, "<")) {
              let _u = expectTok(st, "IDENT", "_", "Expected '_'");
              let _g = expectTok(st, "SYMBOL", ">", "Expected '>'");
              iname = iname + "<_>";
            }
            innerParts.push(iname);
          }
        } else if (matchSym(st, "*")) {
          innerParts.push("_");
        } else {
          break;
        }
        cont = matchSym(st, ",");
      }
    }
    let _gt = expectTok(st, "SYMBOL", ">", "Expected '>' after higher-order type parameter arguments");
    return name + "<" + Array.join(innerParts, ", ") + ">";
  }
  if (matchSym(st, ":")) {
    // Skip/consume kind annotation syntax (e.g. * -> *)
    let _k = parseKindDiscard(st);
    return name;
  }
  return name;
}

function parseKindDiscard(st: ParseState): boolean {
  if (matchSym(st, "(")) {
    let _inner = parseKindDiscard(st);
    let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after kind in parentheses");
  } else if (matchSym(st, "*")) {
    let _ok = true;
  } else if (checkKind(st, "IDENT") && (peekTok(st).text == "Type" || peekTok(st).text == "*")) {
    let _t = advanceTok(st);
  }
  if (matchSym(st, "->") || matchSym(st, "=>")) {
    return parseKindDiscard(st);
  }
  return true;
}

function parseTypeParams(st: ParseState): string[] {
  let mut tps: string[] = [];
  if (!matchSym(st, "<")) {
    return tps;
  }
  if (checkSym(st, ">")) {
    let _gt = advanceTok(st);
    return tps;
  }
  let mut cont = true;
  while (cont && !isAtEnd(st) && !st.failed) {
    tps.push(parseSingleTypeParam(st));
    cont = matchSym(st, ",");
  }
  let _gt = expectTok(st, "SYMBOL", ">", "Expected '>' after type parameters");
  return tps;
}

function parseFunctionTypeParams(st: ParseState): AstParam[] {
  let mut params: AstParam[] = [];
  if (checkSym(st, ")")) {
    return params;
  }
  let mut cont = true;
  while (cont && !isAtEnd(st) && !st.failed) {
    let ptok = peekTok(st);
    if ((checkKind(st, "IDENT") || checkKind(st, "KEYWORD")) && lookaheadText(st, 1) == ":") {
      let pname = advanceTok(st).text;
      let _col = expectTok(st, "SYMBOL", ":", "Expected ':' after parameter name");
      let pty = parseTypeExpr(st);
      params.push({ name: pname, hasType: true, isOptional: false, ty: pty, span: tokSpan(ptok) });
    } else {
      let pty = parseTypeExpr(st);
      params.push({ name: "", hasType: true, isOptional: false, ty: pty, span: tokSpan(ptok) });
    }
    cont = matchSym(st, ",");
  }
  return params;
}

function parsePrimaryType(st: ParseState): AstTypeExpr {
  let tok = peekTok(st);
  let sp = tokSpan(tok);

  if (matchSym(st, "(")) {
    let inner = parseTypeExpr(st);
    let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after parenthesized type");
    return inner;
  }

  if (matchSym(st, "[")) {
    let mut elems: AstTypeExpr[] = [];
    if (!checkSym(st, "]")) {
      let mut cont = true;
      while (cont && !isAtEnd(st) && !st.failed) {
        elems.push(parseTypeExpr(st));
        cont = matchSym(st, ",");
      }
    }
    let _rb = expectTok(st, "SYMBOL", "]", "Expected ']' at end of tuple type");
    return TETuple(elems, sp);
  }

  if (matchSym(st, "{")) {
    let mut fNames: string[] = [];
    let mut fMuts: boolean[] = [];
    let mut fOpts: boolean[] = [];
    let mut fTypes: AstTypeExpr[] = [];
    if (!checkSym(st, "}")) {
      let mut cont = true;
      while (cont && !isAtEnd(st) && !st.failed) {
        if (checkSym(st, "}")) {
          break;
        }
        let isMut = matchKw(st, "mut");
        let fname = expectIdentOrKw(st, "Expected record field name");
        let isOpt = matchSym(st, "?");
        let _col = expectTok(st, "SYMBOL", ":", "Expected ':' after record field name");
        let fty = parseTypeExpr(st);
        fNames.push(fname);
        fMuts.push(isMut);
        fOpts.push(isOpt);
        fTypes.push(fty);
        if (matchSym(st, ",")) {
          cont = !checkSym(st, "}");
        } else {
          cont = checkKind(st, "IDENT") || checkKind(st, "KEYWORD");
        }
      }
    }
    let _rc = expectTok(st, "SYMBOL", "}", "Expected '}' at end of record type");
    return TERecord(fNames, fMuts, fOpts, fTypes, sp);
  }

  if (matchTok(st, "IDENT", "_") || matchSym(st, "*")) {
    return TEVar("_", sp);
  }

  if (checkKind(st, "IDENT") || checkKind(st, "KEYWORD")) {
    let name = advanceTok(st).text;
    if (isBaseTypeName(name)) {
      return TENamed(name, [], sp);
    }
    if (matchSym(st, "<")) {
      let mut args: AstTypeExpr[] = [];
      if (!checkSym(st, ">")) {
        let mut cont = true;
        while (cont && !isAtEnd(st) && !st.failed) {
          args.push(parseTypeExpr(st));
          cont = matchSym(st, ",");
        }
      }
      let _gt = expectTok(st, "SYMBOL", ">", "Expected '>' after type arguments");
      return TENamed(name, args, sp);
    }
    if (isLowerOrUnderStart(name)) {
      return TEVar(name, sp);
    }
    return TENamed(name, [], sp);
  }

  reportErr(st, tok, "Unexpected token '" + tok.text + "' in type signature at line " + to_string(tok.line) + ", col " + to_string(tok.col));
  return TENamed("any", [], sp);
}

function parseTypeExpr(st: ParseState): AstTypeExpr {
  let tok = peekTok(st);
  let sp = tokSpan(tok);

  if (checkSym(st, "<")) {
    let tps = parseTypeParams(st);
    if (matchSym(st, "=>")) {
      let body = parseTypeExpr(st);
      return TETypeLambda(tps, body, sp);
    }
    let _lp = expectTok(st, "SYMBOL", "(", "Expected '(' for function type parameters");
    let params = parseFunctionTypeParams(st);
    let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after function type parameters");
    let _arr = expectTok(st, "SYMBOL", "=>", "Expected '=>' for function return type");
    let ret = parseTypeExpr(st);
    let mut pNames: string[] = [];
    let mut pTypes: AstTypeExpr[] = [];
    let mut i = 0;
    while (i < Array.len(params)) {
      pNames.push(params[i].name);
      pTypes.push(params[i].ty);
      i = i + 1;
    }
    return TEFun(tps, pNames, pTypes, ret, sp);
  }

  // Try function type (A, B) => C with full position/error rollback
  if (checkSym(st, "(")) {
    let savedPos = st.pos;
    let savedDiagCount = Array.len(st.diags);
    let savedFailed = st.failed;
    let _lp = advanceTok(st);
    let params = parseFunctionTypeParams(st);
    if (!st.failed && matchSym(st, ")") && matchSym(st, "=>")) {
      let ret = parseTypeExpr(st);
      let mut pNames: string[] = [];
      let mut pTypes: AstTypeExpr[] = [];
      let mut i = 0;
      while (i < Array.len(params)) {
        pNames.push(params[i].name);
        pTypes.push(params[i].ty);
        i = i + 1;
      }
      return TEFun([], pNames, pTypes, ret, sp);
    }
    // Backtrack
    st.pos = savedPos;
    st.failed = savedFailed;
    if (Array.len(st.diags) > savedDiagCount) {
      st.diags = Array.slice(st.diags, 0, savedDiagCount);
    }
  }

  let mut target = parsePrimaryType(st);

  while (matchSym(st, "<")) {
    let mut args: AstTypeExpr[] = [];
    if (!checkSym(st, ">")) {
      let mut cont = true;
      while (cont && !isAtEnd(st) && !st.failed) {
        args.push(parseTypeExpr(st));
        cont = matchSym(st, ",");
      }
    }
    let _gt = expectTok(st, "SYMBOL", ">", "Expected '>' after type arguments");
    target = TEHktApp(target, args, sp);
  }

  while (checkSym(st, "[") && lookaheadText(st, 1) == "]") {
    let _lb = advanceTok(st);
    let _rb = advanceTok(st);
    target = TEArray(target, sp);
  }

  return target;
}

// ============================================================================
// Pattern Parser
// ============================================================================

function parsePattern(st: ParseState): AstPat {
  let tok = peekTok(st);
  let sp = tokSpan(tok);

  if (matchTok(st, "IDENT", "_")) {
    return PWild(sp);
  }
  if (matchSym(st, "-") && checkKind(st, "NUMBER")) {
    let nt = advanceTok(st);
    return PLit("num", "-" + nt.text, sp);
  }
  if (checkKind(st, "NUMBER")) {
    let nt = advanceTok(st);
    return PLit("num", nt.text, sp);
  }
  if (checkKind(st, "STRING")) {
    let strTok = advanceTok(st);
    return PLit("str", strTok.text, sp);
  }
  if (checkKind(st, "BOOLEAN")) {
    let bt = advanceTok(st);
    return PLit("bool", bt.text, sp);
  }

  if (matchSym(st, "{")) {
    let mut fNames: string[] = [];
    let mut subPats: AstPat[] = [];
    let mut hasRest = false;
    let mut restName = "";
    if (!checkSym(st, "}")) {
      let mut cont = true;
      while (cont && !isAtEnd(st) && !st.failed) {
        if (matchSym(st, "...")) {
          hasRest = true;
          if (checkKind(st, "IDENT")) {
            restName = advanceTok(st).text;
          }
          let _c = matchSym(st, ",");
          break;
        }
        let fnTok = peekTok(st);
        let fname = expectTok(st, "IDENT", fnTok.text, "Expected record field pattern name").text;
        fNames.push(fname);
        if (matchSym(st, ":")) {
          subPats.push(parsePattern(st));
        } else {
          subPats.push(PVar(fname, tokSpan(fnTok)));
        }
        cont = matchSym(st, ",");
      }
    }
    let _rc = expectTok(st, "SYMBOL", "}", "Expected '}' after record pattern");
    return PRecord(fNames, subPats, hasRest, restName, sp);
  }

  if (matchSym(st, "[")) {
    let mut elems: AstPat[] = [];
    if (!checkSym(st, "]")) {
      let mut cont = true;
      while (cont && !isAtEnd(st) && !st.failed) {
        elems.push(parsePattern(st));
        cont = matchSym(st, ",");
      }
    }
    let _rb = expectTok(st, "SYMBOL", "]", "Expected ']' after tuple pattern");
    return PTuple(elems, sp);
  }

  if (checkKind(st, "IDENT") || checkKw(st, "self")) {
    let name = advanceTok(st).text;
    if (isUpperStart(name)) {
      let mut args: AstPat[] = [];
      if (matchSym(st, "(")) {
        if (!checkSym(st, ")")) {
          let mut cont = true;
          while (cont && !isAtEnd(st) && !st.failed) {
            args.push(parsePattern(st));
            cont = matchSym(st, ",");
          }
        }
        let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after constructor pattern arguments");
      }
      return PCtor(name, args, sp);
    }
    return PVar(name, sp);
  }

  reportErr(st, tok, "Unexpected token '" + tok.text + "' in pattern at line " + to_string(tok.line) + ", col " + to_string(tok.col));
  let _skip = advanceTok(st);
  return PWild(sp);
}

// ============================================================================
// Expressions & Statements (mutually recursive via parseStatement / parseExpr)
// ============================================================================

function isDoBindAhead(st: ParseState): boolean {
  let mut i = st.pos;
  let mut parenD = 0;
  let mut braceD = 0;
  let mut brackD = 0;
  while (i < st.count) {
    let t = st.tokens[i];
    if (t.kind == "EOF") {
      break;
    }
    if (t.kind == "SYMBOL") {
      if (t.text == "(") { parenD = parenD + 1; }
      else if (t.text == ")") { parenD = parenD - 1; }
      else if (t.text == "{") { braceD = braceD + 1; }
      else if (t.text == "}") {
        if (braceD == 0) { break; }
        braceD = braceD - 1;
      }
      else if (t.text == "[") { brackD = brackD + 1; }
      else if (t.text == "]") { brackD = brackD - 1; }
      else if (t.text == ";" && parenD == 0 && braceD == 0 && brackD == 0) { break; }
      else if (t.text == "<-" && parenD == 0 && braceD == 0 && brackD == 0) {
        return true;
      }
    }
    i = i + 1;
  }
  return false;
}

function isRecordLiteralStart(st: ParseState): boolean {
  if (st.pos + 1 >= st.count) {
    return false;
  }
  let next = st.tokens[st.pos + 1];
  if (next.text == "mut" || next.text == "..." || next.text == "}") {
    return true;
  }
  if ((next.kind == "IDENT" || next.kind == "KEYWORD") && st.pos + 2 < st.count) {
    let next2 = st.tokens[st.pos + 2];
    if (next2.text == ":" || next2.text == ",") {
      return true;
    }
    if (next2.text == "(" && st.pos + 3 < st.count && st.tokens[st.pos + 3].text == "self") {
      return true;
    }
  }
  return false;
}

function parseLambdaParams(st: ParseState): AstParam[] {
  let mut params: AstParam[] = [];
  if (checkSym(st, ")")) {
    return params;
  }
  let mut cont = true;
  while (cont && !isAtEnd(st) && !st.failed) {
    let ptok = peekTok(st);
    let pname = expectIdentOrKw(st, "Expected parameter name");
    if (matchSym(st, ":")) {
      let pty = parseTypeExpr(st);
      params.push({ name: pname, hasType: true, isOptional: false, ty: pty, span: tokSpan(ptok) });
    } else {
      params.push({ name: pname, hasType: false, isOptional: false, ty: TENamed("any", [], tokSpan(ptok)), span: tokSpan(ptok) });
    }
    cont = matchSym(st, ",");
  }
  return params;
}

function parseBlockBody(st: ParseState, startSpan: AstSpan): AstNode {
  let mut stmts: AstNode[] = [];
  let mut hasResult = false;
  let mut resArr: AstNode[] = [];

  while (!checkSym(st, "}") && !isAtEnd(st)) {
    if (
      checkKw(st, "let") || checkKw(st, "function") || checkKw(st, "type") ||
      checkKw(st, "import") || checkKw(st, "module") || checkKw(st, "extern") ||
      checkKw(st, "export")
    ) {
      let s = parseStatement(st);
      stmts.push(s);
    } else {
      let expr = parseExpr(st);
      let sp = nodeSpan(expr);
      if (matchSym(st, ";")) {
        stmts.push(SExpr(expr, sp));
      } else if (checkSym(st, "}")) {
        hasResult = true;
        resArr = [expr];
      } else {
        stmts.push(SExpr(expr, sp));
      }
    }
    if (st.failed) {
      synchronize(st);
    }
  }

  let _rc = expectTok(st, "SYMBOL", "}", "Expected '}' at end of block");
  return EBlock(stmts, hasResult, resArr, startSpan);
}

function parseDoItem(st: ParseState): AstNode {
  let tok = peekTok(st);
  let sp = tokSpan(tok);

  if (matchKw(st, "let")) {
    let isMut = matchKw(st, "mut");
    let vname = expectTok(st, "IDENT", peekTok(st).text, "Expected variable name").text;
    let mut hasAnnot = false;
    let mut annot: AstTypeExpr[] = [];
    if (matchSym(st, ":")) {
      hasAnnot = true;
      annot = [parseTypeExpr(st)];
    }
    let _eq = expectTok(st, "SYMBOL", "=", "Expected '=' in let declaration");
    let init = parseExpr(st);
    let _semi = matchSym(st, ";");
    return NDoStep("do_let", vname, isMut, hasAnnot, annot, [], false, init, sp);
  }

  if (isDoBindAhead(st)) {
    let pat = parsePattern(st);
    let _arr = expectTok(st, "SYMBOL", "<-", "Expected '<-' in monadic bind");
    let expr = parseExpr(st);
    let _semi = matchSym(st, ";");
    return NDoStep("do_bind", "", false, false, [], [pat], false, expr, sp);
  }

  if (matchKw(st, "pure")) {
    let expr = parseExpr(st);
    let _semi = matchSym(st, ";");
    return NDoStep("do_return", "", false, false, [], [], true, expr, sp);
  }

  if (matchKw(st, "return")) {
    let expr = parseExpr(st);
    let _semi = matchSym(st, ";");
    return NDoStep("do_return", "", false, false, [], [], false, expr, sp);
  }

  let expr = parseExpr(st);
  let _semi = matchSym(st, ";");
  return NDoStep("do_expr", "", false, false, [], [], false, expr, sp);
}

function parseRecordExpression(st: ParseState): AstNode {
  let tok = expectTok(st, "SYMBOL", "{", "Expected '{'");
  let sp = tokSpan(tok);
  let mut hasSpread = false;
  let mut spreadArr: AstNode[] = [];
  let mut keys: string[] = [];
  let mut vals: AstNode[] = [];
  let mut isMuts: boolean[] = [];
  let mut methods: AstNode[] = [];

  if (!checkSym(st, "}")) {
    if (matchSym(st, "...")) {
      hasSpread = true;
      spreadArr = [parseExpr(st)];
      let _cm = matchSym(st, ",");
    }

    while (!checkSym(st, "}") && !isAtEnd(st) && !st.failed) {
      let ftok = peekTok(st);
      let isMut = matchKw(st, "mut");
      let fname = expectIdentOrKw(st, "Expected field name");

      if (matchSym(st, "(")) {
        let selfParam = expectIdentOrKw(st, "Expected 'self' param name");
        let mut params: AstParam[] = [];
        if (matchSym(st, ",")) {
          let mut cont = true;
          while (cont && !isAtEnd(st) && !st.failed) {
            let ptok = peekTok(st);
            let pn = expectIdentOrKw(st, "Expected parameter name");
            if (matchSym(st, ":")) {
              let pt = parseTypeExpr(st);
              params.push({ name: pn, hasType: true, isOptional: false, ty: pt, span: tokSpan(ptok) });
            } else {
              params.push({ name: pn, hasType: false, isOptional: false, ty: TENamed("any", [], tokSpan(ptok)), span: tokSpan(ptok) });
            }
            cont = matchSym(st, ",");
          }
        }
        let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after method parameters");
        let mut hasRet = false;
        let mut retArr: AstTypeExpr[] = [];
        if (matchSym(st, ":")) {
          hasRet = true;
          retArr = [parseTypeExpr(st)];
        }
        let lbr = expectTok(st, "SYMBOL", "{", "Expected '{' for method body");
        let mbody = parseBlockBody(st, tokSpan(lbr));
        methods.push(NMethodDef(fname, selfParam, params, hasRet, retArr, mbody, tokSpan(ftok)));
      } else {
        keys.push(fname);
        isMuts.push(isMut);
        if (matchSym(st, ":")) {
          vals.push(parseExpr(st));
        } else {
          vals.push(EVar(fname, [], tokSpan(ftok)));
        }
      }
      let _cm = matchSym(st, ",");
    }
  }

  let _rc = expectTok(st, "SYMBOL", "}", "Expected '}' at end of record");
  return ERecord(keys, vals, isMuts, methods, hasSpread, spreadArr, sp);
}

function parsePrimary(st: ParseState): AstNode {
  let tok = peekTok(st);
  let sp = tokSpan(tok);

  if (checkKind(st, "NUMBER")) {
    let t = advanceTok(st);
    return ELitNum(t.text, sp);
  }
  if (checkKind(st, "STRING")) {
    let t = advanceTok(st);
    return ELitStr(t.text, sp);
  }
  if (checkKind(st, "BOOLEAN")) {
    let t = advanceTok(st);
    return ELitBool(t.text == "true", sp);
  }
  if (matchKw(st, "null")) {
    return ELitNull(sp);
  }
  if (matchKw(st, "break")) {
    return EBreak(sp);
  }
  if (matchKw(st, "continue")) {
    return EContinue(sp);
  }
  if (matchKw(st, "return")) {
    let rtok = prevTok(st);
    let mut hasVal = false;
    let mut valArr: AstNode[] = [];
    if (!checkSym(st, "}") && !checkSym(st, ";") && !isAtEnd(st)) {
      let nt = peekTok(st);
      if (nt.line == rtok.line) {
        let isValKw =
          nt.kind != "KEYWORD" ||
          nt.text == "true" || nt.text == "false" || nt.text == "match" ||
          nt.text == "if" || nt.text == "fn" || nt.text == "switch" || nt.text == "null";
        if (isValKw) {
          hasVal = true;
          valArr = [parseExpr(st)];
        }
      }
    }
    return EReturn(hasVal, valArr, sp);
  }

  if (matchKw(st, "match")) {
    let _lp = expectTok(st, "SYMBOL", "(", "Expected '(' after 'match'");
    let scrutinee = parseExpr(st);
    let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after match scrutinee");
    let _lb = expectTok(st, "SYMBOL", "{", "Expected '{' to start match arms");
    let mut arms: AstNode[] = [];
    let mut hasRest = false;

    while (!checkSym(st, "}") && !isAtEnd(st) && !st.failed) {
      let armTok = peekTok(st);
      let armSp = tokSpan(armTok);
      if (matchSym(st, "...")) {
        hasRest = true;
        let _arr = expectTok(st, "SYMBOL", "=>", "Expected '=>' after '...'");
        let body = parseExpr(st);
        arms.push(NMatchArm(PRest("", armSp), false, [], body, armSp));
        let _cm = matchSym(st, ",");
        break;
      }
      let pat = parsePattern(st);
      let mut finalPat = pat;
      if (matchKw(st, "as")) {
        let alias = expectTok(st, "IDENT", peekTok(st).text, "Expected binding name after 'as'").text;
        finalPat = PAs(pat, alias, armSp);
      }
      let mut hasGuard = false;
      let mut guardArr: AstNode[] = [];
      if (matchKw(st, "if")) {
        hasGuard = true;
        guardArr = [parseExpr(st)];
      }
      let _arr = expectTok(st, "SYMBOL", "=>", "Expected '=>' in match arm");
      let body = parseExpr(st);
      arms.push(NMatchArm(finalPat, hasGuard, guardArr, body, armSp));
      let _cm = matchSym(st, ",");
    }
    let _rb = expectTok(st, "SYMBOL", "}", "Expected '}' at end of match");
    return EMatch(scrutinee, arms, hasRest, sp);
  }

  if (matchKw(st, "switch")) {
    let scrutinee = matchSym(st, "(")
      ? {
          let e = parseExpr(st);
          let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after switch discriminant");
          e
        }
      : parseExpr(st);
    let _lb = expectTok(st, "SYMBOL", "{", "Expected '{' to start switch cases");
    let mut cases: AstNode[] = [];
    while (!checkSym(st, "}") && !isAtEnd(st) && !st.failed) {
      let ctok = peekTok(st);
      let csp = tokSpan(ctok);
      if (matchKw(st, "case")) {
        let mut vals: AstNode[] = [];
        let mut outerCont = true;
        while (outerCont && !isAtEnd(st) && !st.failed) {
          let mut innerCont = true;
          while (innerCont && !isAtEnd(st) && !st.failed) {
            vals.push(parseExpr(st));
            innerCont = matchSym(st, ",");
          }
          let _col = expectTok(st, "SYMBOL", ":", "Expected ':' after case value");
          outerCont = matchKw(st, "case");
        }
        let body = parseExpr(st);
        cases.push(NSwitchCase(false, vals, body, csp));
      } else if (matchKw(st, "default")) {
        let _col = expectTok(st, "SYMBOL", ":", "Expected ':' after default");
        let body = parseExpr(st);
        cases.push(NSwitchCase(true, [], body, csp));
      } else {
        reportErr(st, ctok, "Expected 'case' or 'default' in switch block at line " + to_string(ctok.line) + ", col " + to_string(ctok.col));
        break;
      }
    }
    let _rb = expectTok(st, "SYMBOL", "}", "Expected '}' to end switch block");
    return ESwitch(scrutinee, cases, sp);
  }

  if (matchKw(st, "if")) {
    let cond = matchSym(st, "(")
      ? {
          let c = parseExpr(st);
          let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after if condition");
          c
        }
      : {
          let c = parseExpr(st);
          let _th = matchKw(st, "then");
          c
        };
    let thenBr = parseExpr(st);
    let mut hasElse = false;
    let mut elseArr: AstNode[] = [];
    if (matchKw(st, "else")) {
      hasElse = true;
      elseArr = [parseExpr(st)];
    }
    return EIf(cond, thenBr, hasElse, elseArr, sp);
  }

  if (matchKw(st, "for") || matchTok(st, "IDENT", "for")) {
    let _lp = expectTok(st, "SYMBOL", "(", "Expected '(' after 'for'");
    let mut hasInit = false;
    let mut initArr: AstNode[] = [];
    if (checkKw(st, "let")) {
      hasInit = true;
      initArr = [parseLetStatement(st, false, "")];
    } else if (!checkSym(st, ";")) {
      hasInit = true;
      initArr = [parseExpr(st)];
      let _s = matchSym(st, ";");
    } else {
      let _s = expectTok(st, "SYMBOL", ";", "Expected ';'");
    }
    let mut hasCond = false;
    let mut condArr: AstNode[] = [];
    if (!checkSym(st, ";")) {
      hasCond = true;
      condArr = [parseExpr(st)];
    }
    let _s2 = expectTok(st, "SYMBOL", ";", "Expected ';' after for loop condition");
    let mut hasUpdate = false;
    let mut updArr: AstNode[] = [];
    if (!checkSym(st, ")")) {
      hasUpdate = true;
      updArr = [parseExpr(st)];
    }
    let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after for loop update");
    let lbr = expectTok(st, "SYMBOL", "{", "Expected '{' for loop body");
    let body = parseBlockBody(st, tokSpan(lbr));
    return EFor(hasInit, initArr, hasCond, condArr, hasUpdate, updArr, body, sp);
  }

  if (matchKw(st, "while") || matchTok(st, "IDENT", "while")) {
    let cond = matchSym(st, "(")
      ? {
          let c = parseExpr(st);
          let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after while condition");
          c
        }
      : parseExpr(st);
    let lbr = expectTok(st, "SYMBOL", "{", "Expected '{' for while body");
    let body = parseBlockBody(st, tokSpan(lbr));
    return EWhile(cond, body, sp);
  }

  if (matchKw(st, "do")) {
    let mut hasMonad = false;
    let mut monadArr: AstNode[] = [];
    if (matchSym(st, "(")) {
      hasMonad = true;
      monadArr = [parseExpr(st)];
      let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after do monad parameter");
    }
    let _lb = expectTok(st, "SYMBOL", "{", "Expected '{' to start do block");
    let mut steps: AstNode[] = [];
    while (!checkSym(st, "}") && !isAtEnd(st) && !st.failed) {
      steps.push(parseDoItem(st));
    }
    let closeBrace = expectTok(st, "SYMBOL", "}", "Expected '}' at end of do block");
    let endSp = mkSpan(tok.line, tok.col, closeBrace.endLine, closeBrace.endCol);
    return EDo(hasMonad, monadArr, steps, endSp);
  }

  if (checkSym(st, "{")) {
    if (!isRecordLiteralStart(st)) {
      let _lb = advanceTok(st);
      return parseBlockBody(st, sp);
    }
    return parseRecordExpression(st);
  }

  if (checkSym(st, "<")) {
    let tps = parseTypeParams(st);
    let _lp = expectTok(st, "SYMBOL", "(", "Expected '(' for lambda parameters");
    let params = parseLambdaParams(st);
    let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after lambda parameters");
    let mut hasRet = false;
    let mut retArr: AstTypeExpr[] = [];
    if (matchSym(st, ":")) {
      hasRet = true;
      retArr = [parseTypeExpr(st)];
    }
    let _arr = expectTok(st, "SYMBOL", "=>", "Expected '=>' in lambda expression");
    let body = parseExpr(st);
    return ELambda(tps, params, hasRet, retArr, body, sp);
  }

  if (matchKw(st, "fn")) {
    let tps = parseTypeParams(st);
    let _lp = expectTok(st, "SYMBOL", "(", "Expected '(' for lambda parameters");
    let params = parseLambdaParams(st);
    let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after lambda parameters");
    let mut hasRet = false;
    let mut retArr: AstTypeExpr[] = [];
    if (matchSym(st, ":")) {
      hasRet = true;
      retArr = [parseTypeExpr(st)];
    }
    if (matchSym(st, "=>")) {
      let body = parseExpr(st);
      return ELambda(tps, params, hasRet, retArr, body, sp);
    }
    if (checkSym(st, "{")) {
      let lbr = advanceTok(st);
      let body = parseBlockBody(st, tokSpan(lbr));
      return ELambda(tps, params, hasRet, retArr, body, sp);
    }
    reportErr(st, tok, "Expected '=>' or '{' for lambda body at line " + to_string(tok.line) + ", col " + to_string(tok.col));
    return EErr("Expected lambda body", sp);
  }

  if (matchSym(st, "(")) {
    if (matchSym(st, ")")) {
      if (matchSym(st, "=>")) {
        let body = parseExpr(st);
        return ELambda([], [], false, [], body, sp);
      }
      return ELitNull(sp);
    }
    if (checkKind(st, "IDENT") && lookaheadText(st, 1) == ":") {
      let params = parseLambdaParams(st);
      let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after lambda parameters");
      let mut hasRet = false;
      let mut retArr: AstTypeExpr[] = [];
      if (matchSym(st, ":")) {
        hasRet = true;
        retArr = [parseTypeExpr(st)];
      }
      let _arr = expectTok(st, "SYMBOL", "=>", "Expected '=>' in lambda expression");
      let body = parseExpr(st);
      return ELambda([], params, hasRet, retArr, body, sp);
    }
    let firstExpr = parseExpr(st);
    if (matchSym(st, ",")) {
      let mut elems: AstNode[] = [firstExpr];
      let mut cont = true;
      while (cont && !isAtEnd(st) && !st.failed) {
        elems.push(parseExpr(st));
        cont = matchSym(st, ",");
      }
      let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' at end of tuple");
      return ETuple(elems, sp);
    }
    let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after expression");
    return firstExpr;
  }

  if (matchSym(st, "[")) {
    let mut elems: AstNode[] = [];
    if (!checkSym(st, "]")) {
      let firstExpr = parseExpr(st);
      if (matchKw(st, "for")) {
        let p = expectIdentOrKw(st, "Expected identifier after 'for'");
        let _inTok = expectTok(st, "KEYWORD", "in", "Expected 'in' after list comprehension param");
        let iter = parseExpr(st);
        let mut hasCond = false;
        let mut condArr: AstNode[] = [];
        if (matchKw(st, "if")) {
          hasCond = true;
          condArr = [parseExpr(st)];
        }
        let _rb = expectTok(st, "SYMBOL", "]", "Expected ']' at end of list comprehension");
        return EListComp(firstExpr, p, iter, hasCond, condArr, sp);
      }
      elems.push(firstExpr);
      while (matchSym(st, ",")) {
        if (checkSym(st, "]")) {
          break;
        }
        elems.push(parseExpr(st));
      }
    }
    let _rb = expectTok(st, "SYMBOL", "]", "Expected ']' at end of array/tuple");
    if (Array.len(elems) == 1) {
      let only = elems[0];
      let isRng = match (only) {
        ERange(_inc, _s, _e, _sp) => true,
        _ => false,
      };
      if (isRng) {
        return only;
      }
    }
    return EArray(elems, sp);
  }

  if (matchSym(st, "?")) {
    let qtok = prevTok(st);
    let mut hname = "";
    let nt = peekTok(st);
    if (nt.kind == "IDENT" && nt.line == qtok.line && nt.col == qtok.col + 1) {
      hname = advanceTok(st).text;
    }
    return EHole(hname, sp);
  }

  if (matchTok(st, "IDENT", "_")) {
    return EHole("_", sp);
  }

  if (checkKind(st, "IDENT") || checkKw(st, "self") || checkKw(st, "pure")) {
    let name = advanceTok(st).text;
    if (isUpperStart(name) && matchSym(st, ".")) {
      let dotTok = prevTok(st);
      let nt = peekTok(st);
      let sameLine = nt.line == dotTok.line;
      let mut modPath: string[] = [name];
      let mut fieldName = "";
      if (sameLine && (nt.kind == "IDENT" || (nt.kind == "KEYWORD" && !isStmtKw(nt.text)))) {
        fieldName = advanceTok(st).text;
        while (isUpperStart(fieldName) && matchSym(st, ".")) {
          modPath.push(fieldName);
          let nt2 = peekTok(st);
          if (nt2.kind == "IDENT" || (nt2.kind == "KEYWORD" && !isStmtKw(nt2.text))) {
            fieldName = advanceTok(st).text;
          } else {
            fieldName = "";
            break;
          }
        }
      }
      return EVar(fieldName, modPath, sp);
    }
    return EVar(name, [], sp);
  }

  reportErr(st, tok, "Unexpected token '" + tok.text + "' in expression at line " + to_string(tok.line) + ", col " + to_string(tok.col));
  let _skip = advanceTok(st);
  return EErr("Unexpected token '" + tok.text + "'", sp);
}

function parsePostfix(st: ParseState): AstNode {
  let mut expr = parsePrimary(st);
  while (!st.failed) {
    let sp = nodeSpan(expr);
    if (matchSym(st, "(")) {
      let mut args: AstNode[] = [];
      if (!checkSym(st, ")")) {
        let mut cont = true;
        while (cont && !isAtEnd(st) && !st.failed) {
          args.push(parseExpr(st));
          cont = matchSym(st, ",");
        }
      }
      let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after argument list");
      expr = ECall(expr, args, sp);
      continue;
    }

    if (matchSym(st, ".")) {
      let dotTok = prevTok(st);
      let nt = peekTok(st);
      let sameLine = nt.line == dotTok.line;
      let isStmt = nt.kind == "KEYWORD" && isStmtKw(nt.text);
      if (sameLine && !isStmt && (nt.kind == "IDENT" || nt.kind == "KEYWORD")) {
        let mname = advanceTok(st).text;
        if (matchSym(st, "(")) {
          let mut args: AstNode[] = [];
          if (!checkSym(st, ")")) {
            let mut cont = true;
            while (cont && !isAtEnd(st) && !st.failed) {
              args.push(parseExpr(st));
              cont = matchSym(st, ",");
            }
          }
          let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after method arguments");
          expr = EMethodCall(expr, mname, args, sp);
        } else {
          expr = EMember(expr, mname, sp);
        }
      } else {
        expr = EMember(expr, "", sp);
      }
      continue;
    }

    if (checkSym(st, "[")) {
      let nt = peekTok(st);
      let pt = prevTok(st);
      if (nt.line > pt.line) {
        break;
      }
      let _lb = advanceTok(st);
      let idx = parseExpr(st);
      let _rb = expectTok(st, "SYMBOL", "]", "Expected ']' after index");
      expr = EIndex(expr, idx, sp);
      continue;
    }

    break;
  }
  return expr;
}

function parseUnary(st: ParseState): AstNode {
  if (checkSym(st, "!") || checkSym(st, "-")) {
    let tok = advanceTok(st);
    let rhs = parseUnary(st);
    return EUnOp(tok.text, rhs, tokSpan(tok));
  }
  return parsePostfix(st);
}

function parseMultiplicative(st: ParseState): AstNode {
  let mut left = parseUnary(st);
  while (checkSym(st, "*") || checkSym(st, "/") || checkSym(st, "%")) {
    let op = advanceTok(st).text;
    let right = parseUnary(st);
    left = EBinOp(op, left, right, nodeSpan(left));
  }
  return left;
}

function parseAdditive(st: ParseState): AstNode {
  let mut left = parseMultiplicative(st);
  while (checkSym(st, "+") || checkSym(st, "-")) {
    let op = advanceTok(st).text;
    let right = parseMultiplicative(st);
    left = EBinOp(op, left, right, nodeSpan(left));
  }
  return left;
}

function parseRange(st: ParseState): AstNode {
  let left = parseAdditive(st);
  if (checkSym(st, "..") || checkSym(st, "..=")) {
    let opTok = advanceTok(st);
    let right = parseAdditive(st);
    return ERange(opTok.text == "..=", left, right, nodeSpan(left));
  }
  return left;
}

function parseRelational(st: ParseState): AstNode {
  let mut left = parseRange(st);
  while (checkSym(st, "<") || checkSym(st, "<=") || checkSym(st, ">") || checkSym(st, ">=")) {
    let op = advanceTok(st).text;
    let right = parseRange(st);
    left = EBinOp(op, left, right, nodeSpan(left));
  }
  return left;
}

function parseEquality(st: ParseState): AstNode {
  let mut left = parseRelational(st);
  while (checkSym(st, "==") || checkSym(st, "!=")) {
    let op = advanceTok(st).text;
    let right = parseRelational(st);
    left = EBinOp(op, left, right, nodeSpan(left));
  }
  return left;
}

function parseLogicalAnd(st: ParseState): AstNode {
  let mut left = parseEquality(st);
  while (matchSym(st, "&&")) {
    let right = parseEquality(st);
    left = EBinOp("&&", left, right, nodeSpan(left));
  }
  return left;
}

function parseLogicalOr(st: ParseState): AstNode {
  let mut left = parseLogicalAnd(st);
  while (matchSym(st, "||")) {
    let right = parseLogicalAnd(st);
    left = EBinOp("||", left, right, nodeSpan(left));
  }
  return left;
}

function parseTernary(st: ParseState): AstNode {
  let cond = parseLogicalOr(st);
  if (matchSym(st, "?")) {
    let thenBr = parseExpr(st);
    let _col = expectTok(st, "SYMBOL", ":", "Expected ':' in ternary expression");
    let elseBr = parseExpr(st);
    return EIf(cond, thenBr, true, [elseBr], nodeSpan(cond));
  }
  return cond;
}

function parseAssignment(st: ParseState): AstNode {
  let expr = parseTernary(st);
  if (
    matchSym(st, "=") || matchSym(st, "+=") || matchSym(st, "-=") ||
    matchSym(st, "*=") || matchSym(st, "/=") || matchSym(st, "%=")
  ) {
    let op = prevTok(st).text;
    let rhs = parseAssignment(st);
    return EAssign(expr, op, rhs, nodeSpan(expr));
  }
  return expr;
}

function parseExpr(st: ParseState): AstNode {
  let mut expr = parseAssignment(st);
  if (matchKw(st, "where")) {
    let _lb = expectTok(st, "SYMBOL", "{", "Expected '{' after where");
    let mut decls: AstNode[] = [];
    while (!checkSym(st, "}") && !isAtEnd(st) && !st.failed) {
      decls.push(parseStatement(st));
    }
    let _rb = expectTok(st, "SYMBOL", "}", "Expected '}' at end of where clause");
    expr = EWhere(expr, decls, nodeSpan(expr));
  }
  return expr;
}

// ============================================================================
// Declarations & Top-Level Statements
// ============================================================================

function parseExternFunction(st: ParseState, modName: string, isExported: boolean, doc: string): AstNode {
  let fnTok = peekTok(st);
  let fnName = expectIdentOrKw(st, "Expected function name in extern declaration");
  let tps = parseTypeParams(st);
  let _lp = expectTok(st, "SYMBOL", "(", "Expected '(' for extern function parameters");
  let mut params: AstParam[] = [];
  if (!checkSym(st, ")")) {
    let mut cont = true;
    while (cont && !isAtEnd(st) && !st.failed) {
      let ptok = peekTok(st);
      let pname = expectIdentOrKw(st, "Expected parameter name");
      let isOpt = matchSym(st, "?");
      let _col = expectTok(st, "SYMBOL", ":", "Expected ':' after parameter name");
      let pty = parseTypeExpr(st);
      params.push({ name: pname, hasType: true, isOptional: isOpt, ty: pty, span: tokSpan(ptok) });
      cont = matchSym(st, ",");
    }
  }
  let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after parameters");
  let mut hasRet = false;
  let mut retArr: AstTypeExpr[] = [];
  if (matchSym(st, ":")) {
    hasRet = true;
    retArr = [parseTypeExpr(st)];
  }
  let mut jsSym = "";
  if (matchKw(st, "as")) {
    if (checkKind(st, "STRING")) {
      jsSym = advanceTok(st).text;
    } else {
      jsSym = expectIdentOrKw(st, "Expected JS symbol name after as");
    }
  }
  let _semi = matchSym(st, ";");
  return SExternFn(fnName, modName, jsSym, tps, params, hasRet, retArr, isExported, doc, tokSpan(fnTok));
}

function parseExternType(st: ParseState, isExported: boolean, doc: string): AstNode {
  let ttok = peekTok(st);
  let name = expectIdentOrKw(st, "Expected type name in extern type declaration");
  let tps = parseTypeParams(st);
  let _eq = expectTok(st, "SYMBOL", "=", "Expected '=' in extern type declaration");
  let target = parseTypeExpr(st);
  let _semi = matchSym(st, ";");
  return SExternType(name, tps, target, isExported, doc, tokSpan(ttok));
}

function parseExternValue(st: ParseState, modName: string, isExported: boolean, doc: string): AstNode {
  let vtok = peekTok(st);
  let name = expectIdentOrKw(st, "Expected value name in extern declaration");
  let _col = expectTok(st, "SYMBOL", ":", "Expected ':' after value name");
  let annot = parseTypeExpr(st);
  let mut jsSym = "";
  if (matchKw(st, "as")) {
    if (checkKind(st, "STRING")) {
      jsSym = advanceTok(st).text;
    } else {
      jsSym = expectIdentOrKw(st, "Expected JS symbol name after as");
    }
  }
  let _semi = matchSym(st, ";");
  return SExternVal(name, modName, jsSym, annot, isExported, doc, tokSpan(vtok));
}

function parseExternStatement(st: ParseState): AstNode {
  let leadDoc = peekTok(st).docComment;
  let tok = expectTok(st, "KEYWORD", "extern", "Expected 'extern'");

  if (checkKw(st, "module") || checkKind(st, "STRING")) {
    let mut modName = "";
    if (matchKw(st, "module")) {
      if (checkKind(st, "STRING")) {
        modName = advanceTok(st).text;
      } else {
        modName = expectIdentOrKw(st, "Expected module name after extern module");
      }
    } else if (checkKind(st, "STRING")) {
      modName = advanceTok(st).text;
    }
    let mut alias = "";
    if (matchKw(st, "as")) {
      alias = expectIdentOrKw(st, "Expected alias name after as");
    }
    let effMod = alias != "" ? alias : modName;
    let _lb = expectTok(st, "SYMBOL", "{", "Expected '{' to start extern module body");
    let mut body: AstNode[] = [];
    while (!checkSym(st, "}") && !isAtEnd(st) && !st.failed) {
      let itemDoc = peekTok(st).docComment;
      let itemExp = matchKw(st, "export");
      if (matchKw(st, "fn") || matchKw(st, "function")) {
        body.push(parseExternFunction(st, effMod, itemExp, itemDoc));
      } else if (matchKw(st, "type")) {
        body.push(parseExternType(st, itemExp, itemDoc));
      } else if (matchKw(st, "let") || matchKw(st, "const") || matchTok(st, "IDENT", "var")) {
        body.push(parseExternValue(st, effMod, itemExp, itemDoc));
      } else {
        let _skip = advanceTok(st);
      }
    }
    let _rb = expectTok(st, "SYMBOL", "}", "Expected '}' at end of extern module");
    return SExternModule(effMod, body, false, leadDoc, tokSpan(tok));
  }

  if (matchKw(st, "fn") || matchKw(st, "function")) {
    return parseExternFunction(st, "", false, leadDoc);
  }
  if (matchKw(st, "type")) {
    return parseExternType(st, false, leadDoc);
  }
  if (matchKw(st, "let") || matchKw(st, "const") || matchTok(st, "IDENT", "var")) {
    return parseExternValue(st, "", false, leadDoc);
  }

  reportErr(st, tok, "Unexpected token after 'extern' at line " + to_string(tok.line));
  return SEmpty(tokSpan(tok));
}

function parseImportStatement(st: ParseState): AstNode {
  let tok = expectTok(st, "KEYWORD", "import", "Expected 'import'");
  let sp = tokSpan(tok);

  // import * as Alias from "path"
  if (matchSym(st, "*")) {
    let _as = expectTok(st, "KEYWORD", "as", "Expected 'as' after 'import *'");
    let alias = expectIdentOrKw(st, "Expected module alias after 'as'");
    if (!matchTok(st, "IDENT", "from") && !matchKw(st, "from")) {
      reportErr(st, peekTok(st), "Expected 'from' after import alias '" + alias + "'");
    }
    let modName = checkKind(st, "STRING")
      ? advanceTok(st).text
      : expectIdentOrKw(st, "Expected module name or path after 'from'");
    let _s = matchSym(st, ";");
    return SImport([modName], alias, false, [], [], false, false, sp);
  }

  // import { a, b as c } from "path"
  if (matchSym(st, "{")) {
    let mut specs: string[] = [];
    let mut specAliases: string[] = [];
    let mut isWild = false;
    if (matchSym(st, "*")) {
      isWild = true;
      specs.push("*");
      specAliases.push("");
    } else if (!checkSym(st, "}")) {
      let mut cont = true;
      while (cont && !isAtEnd(st) && !st.failed) {
        let nm = expectIdentOrKw(st, "Expected imported name");
        let mut al = "";
        if (matchKw(st, "as")) {
          al = expectIdentOrKw(st, "Expected alias name");
        }
        specs.push(nm);
        specAliases.push(al);
        cont = matchSym(st, ",");
      }
    }
    let _rc = expectTok(st, "SYMBOL", "}", "Expected '}' after import specifiers");
    if (!matchTok(st, "IDENT", "from") && !matchKw(st, "from")) {
      reportErr(st, peekTok(st), "Expected 'from' after import specifiers");
    }
    let modName = checkKind(st, "STRING")
      ? advanceTok(st).text
      : expectIdentOrKw(st, "Expected module name after from");
    let _s = matchSym(st, ";");
    return SImport([modName], "", true, specs, specAliases, isWild, false, sp);
  }

  let firstTok = peekTok(st);
  let mut path: string[] = [];
  if (firstTok.kind == "STRING") {
    path.push(advanceTok(st).text);
  } else {
    path.push(expectIdentOrKw(st, "Expected module name in import"));
  }

  while (matchSym(st, ".")) {
    if (matchSym(st, "{")) {
      let mut specs: string[] = [];
      let mut specAliases: string[] = [];
      let mut isWild = false;
      if (matchSym(st, "*")) {
        isWild = true;
        specs.push("*");
        specAliases.push("");
      } else if (!checkSym(st, "}")) {
        let mut cont = true;
        while (cont && !isAtEnd(st) && !st.failed) {
          let nm = expectIdentOrKw(st, "Expected imported name");
          let mut al = "";
          if (matchKw(st, "as")) {
            al = expectIdentOrKw(st, "Expected alias name");
          }
          specs.push(nm);
          specAliases.push(al);
          cont = matchSym(st, ",");
        }
      }
      let _rc = expectTok(st, "SYMBOL", "}", "Expected '}' after import specifiers");
      let _s = matchSym(st, ";");
      return SImport(path, "", true, specs, specAliases, isWild, false, sp);
    }
    path.push(expectIdentOrKw(st, "Expected submodule identifier"));
  }

  let mut alias = "";
  if (matchKw(st, "as")) {
    alias = expectIdentOrKw(st, "Expected alias name");
  }
  let _s = matchSym(st, ";");
  return SImport(path, alias, false, [], [], false, false, sp);
}

function parseModuleStatement(st: ParseState, isExported: boolean): AstNode {
  let tok = expectTok(st, "KEYWORD", "module", "Expected 'module'");
  let name = expectTok(st, "IDENT", peekTok(st).text, "Expected module name").text;
  let _lb = expectTok(st, "SYMBOL", "{", "Expected '{' to start module body");
  let mut body: AstNode[] = [];
  while (!checkSym(st, "}") && !isAtEnd(st)) {
    body.push(parseStatement(st));
    if (st.failed) {
      synchronize(st);
    }
  }
  let _rb = expectTok(st, "SYMBOL", "}", "Expected '}' at end of module");
  return SModule(name, isExported, body, tok.docComment, tokSpan(tok));
}

function parseGadtConstructors(st: ParseState): AstVariant[] {
  let mut ctors: AstVariant[] = [];
  let _pipe = matchSym(st, "|");

  let mut cont = true;
  while (cont && !isAtEnd(st) && !st.failed) {
    let leadDoc = peekTok(st).docComment;
    let ctok = expectTok(st, "IDENT", peekTok(st).text, "Expected constructor name");
    let cname = ctok.text;
    let mut tps: string[] = [];
    let mut pNames: string[] = [];
    let mut pTypes: AstTypeExpr[] = [];
    let mut hasRet = false;
    let mut retTy = TENamed("any", [], tokSpan(ctok));

    if (matchSym(st, ":")) {
      tps = parseTypeParams(st);
      if (matchSym(st, "(")) {
        if (!checkSym(st, ")")) {
          let mut pcont = true;
          while (pcont && !isAtEnd(st) && !st.failed) {
            let pn = expectIdentOrKw(st, "Expected parameter name");
            let _col = expectTok(st, "SYMBOL", ":", "Expected ':' after parameter name");
            let pt = parseTypeExpr(st);
            pNames.push(pn);
            pTypes.push(pt);
            pcont = matchSym(st, ",");
          }
        }
        let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after constructor parameters");
        if (matchSym(st, "=>") || matchSym(st, ":")) {
          hasRet = true;
          retTy = parseTypeExpr(st);
        } else if (!checkSym(st, "|") && !checkSym(st, ";") && !isAtEnd(st)) {
          hasRet = true;
          retTy = parseTypeExpr(st);
        }
      } else {
        hasRet = true;
        retTy = parseTypeExpr(st);
      }
    } else {
      tps = parseTypeParams(st);
      if (matchSym(st, "(")) {
        if (!checkSym(st, ")")) {
          let mut pcont = true;
          while (pcont && !isAtEnd(st) && !st.failed) {
            let pn = expectIdentOrKw(st, "Expected parameter name");
            let _col = expectTok(st, "SYMBOL", ":", "Expected ':' after parameter name");
            let pt = parseTypeExpr(st);
            pNames.push(pn);
            pTypes.push(pt);
            pcont = matchSym(st, ",");
          }
        }
        let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after constructor parameters");
      }
      if (matchSym(st, ":") || matchSym(st, "=>")) {
        hasRet = true;
        retTy = parseTypeExpr(st);
      }
    }

    ctors.push({
      name: cname,
      typeParams: tps,
      paramNames: pNames,
      paramTypes: pTypes,
      hasExplicitReturn: hasRet,
      returnType: retTy,
      docComment: leadDoc != "" ? leadDoc : ctok.docComment,
      span: tokSpan(ctok),
    });
    cont = matchSym(st, "|");
  }
  return ctors;
}

function parseTypeDeclaration(st: ParseState, isExported: boolean, doc: string): AstNode {
  let tok = expectTok(st, "KEYWORD", "type", "Expected 'type'");
  let name = expectTok(st, "IDENT", peekTok(st).text, "Expected type name").text;
  let tps = parseTypeParams(st);
  let _eq = expectTok(st, "SYMBOL", "=", "Expected '=' in type declaration");

  if (checkSym(st, "|") || (checkKind(st, "IDENT") && isUpperStart(peekTok(st).text))) {
    let variants = parseGadtConstructors(st);
    let _s = matchSym(st, ";");
    return SGadt(name, isExported, tps, variants, doc != "" ? doc : tok.docComment, tokSpan(tok));
  }

  let target = parseTypeExpr(st);
  let _s = matchSym(st, ";");
  return STypeAlias(name, isExported, tps, target, doc != "" ? doc : tok.docComment, tokSpan(tok));
}

function parseFunctionDeclaration(st: ParseState, isExported: boolean, isPure: boolean, doc: string): AstNode {
  let tok = expectTok(st, "KEYWORD", "function", "Expected 'function'");
  let name = expectIdentOrKw(st, "Expected function name");
  let tps = parseTypeParams(st);
  let _lp = expectTok(st, "SYMBOL", "(", "Expected '(' for function parameters");
  let mut params: AstParam[] = [];
  if (!checkSym(st, ")")) {
    let mut cont = true;
    while (cont && !isAtEnd(st) && !st.failed) {
      let ptok = peekTok(st);
      let pname = expectIdentOrKw(st, "Expected parameter name");
      let _col = expectTok(st, "SYMBOL", ":", "Expected ':' for parameter type");
      let pty = parseTypeExpr(st);
      params.push({ name: pname, hasType: true, isOptional: false, ty: pty, span: tokSpan(ptok) });
      cont = matchSym(st, ",");
    }
  }
  let _rp = expectTok(st, "SYMBOL", ")", "Expected ')' after parameters");

  let mut retInferred = true;
  let mut retArr: AstTypeExpr[] = [];
  if (matchSym(st, ":")) {
    retInferred = false;
    retArr = [parseTypeExpr(st)];
  }

  let lbr = expectTok(st, "SYMBOL", "{", "Expected '{' for function body");
  let body = parseBlockBody(st, tokSpan(lbr));

  let mut whereDecls: AstNode[] = [];
  if (matchKw(st, "where")) {
    let _wlb = expectTok(st, "SYMBOL", "{", "Expected '{' after where");
    while (!checkSym(st, "}") && !isAtEnd(st) && !st.failed) {
      whereDecls.push(parseStatement(st));
    }
    let _wrb = expectTok(st, "SYMBOL", "}", "Expected '}' at end of where clause");
  }

  return SFn(name, isExported, isPure, tps, params, retInferred, retArr, body, whereDecls, doc != "" ? doc : tok.docComment, tokSpan(tok));
}

function parseLetStatement(st: ParseState, isExported: boolean, doc: string): AstNode {
  let tok = expectTok(st, "KEYWORD", "let", "Expected 'let'");
  let isMut = matchKw(st, "mut");
  let name = expectTok(st, "IDENT", peekTok(st).text, "Expected variable name").text;
  let mut hasAnnot = false;
  let mut annot: AstTypeExpr[] = [];
  if (matchSym(st, ":")) {
    hasAnnot = true;
    annot = [parseTypeExpr(st)];
  }
  let _eq = expectTok(st, "SYMBOL", "=", "Expected '=' in let declaration");
  let init = parseExpr(st);
  let _s = matchSym(st, ";");
  return SLet(name, isMut, false, isExported, hasAnnot, annot, init, doc != "" ? doc : tok.docComment, tokSpan(tok));
}

function parseStatement(st: ParseState): AstNode {
  let leadDoc = peekTok(st).docComment;
  let isExported = matchKw(st, "export");
  let doc = leadDoc != "" ? leadDoc : peekTok(st).docComment;

  if (checkKw(st, "extern")) {
    if (isExported) {
      reportErr(st, peekTok(st), "Cannot export an extern statement directly");
    }
    return parseExternStatement(st);
  }
  if (checkKw(st, "import")) {
    if (isExported) {
      reportErr(st, peekTok(st), "Cannot export an import statement");
    }
    return parseImportStatement(st);
  }
  if (checkKw(st, "module")) {
    return parseModuleStatement(st, isExported);
  }
  if (checkKw(st, "type")) {
    return parseTypeDeclaration(st, isExported, doc);
  }
  if (checkKw(st, "pure")) {
    let _p = advanceTok(st);
    return parseFunctionDeclaration(st, isExported, true, doc);
  }
  if (checkKw(st, "function")) {
    return parseFunctionDeclaration(st, isExported, false, doc);
  }
  if (checkKw(st, "let")) {
    return parseLetStatement(st, isExported, doc);
  }

  if (isExported) {
    reportErr(st, peekTok(st), "Cannot export an expression statement");
  }
  let expr = parseExpr(st);
  let _s = matchSym(st, ";");
  return SExpr(expr, nodeSpan(expr));
}

export function parseTokens(tokens: Tok[]): ParseResult {
  let st = makeState(tokens);
  let mut stmts: AstNode[] = [];
  while (!isAtEnd(st)) {
    let beforePos = st.pos;
    let stmt = parseStatement(st);
    stmts.push(stmt);
    if (st.failed) {
      synchronize(st);
      if (st.pos == beforePos && !isAtEnd(st)) {
        let _adv = advanceTok(st);
      }
    }
  }
  return {
    program: { statements: stmts, tokenCount: st.count },
    diags: st.diags,
  };
}
