// ============================================================================
// typelang-native :: Full Multi-Pass Scoped TypeChecker
// Handles unification, generics, ADTs/GADTs, match exhaustiveness,
// return-type inference, immutability, records/methods, do/where, & imports.
// ============================================================================
import String;
import Array;
import Map;
import FS;
import "./types".{
  Tok, Diag, TLType, TLPrim, TLVar, TLCons, TLFun, TLRecord, TLTuple,
  TLAny, TLUnknown, TLNever, mkDiag, typeToString
};
import "./ast".{ * };
import "./lexer".{ tokenizeSource };
import "./parser".{ parseTokens };

export type CtorMeta = {
  ctorName: string,
  adtName: string,
  tagIndex: number,
  arity: number,
  variant: AstVariant,
  adtTypeParams: string[]
};

export type ImportedModule = {
  filePath: string,
  program: AstProgram
};

type GadtInfo = {
  name: string,
  typeParams: string[],
  variants: AstVariant[]
};

type AliasInfo = {
  typeParams: string[],
  target: AstTypeExpr
};

type FnRetTrack = {
  explicitVoid: boolean,
  inferred: boolean,
  sawExplicitReturn: boolean,
  sawValueReturn: boolean,
  expectedRet: TLType
};

type EnvData = {
  id: number,
  parentId: number,
  vars: Map,        // name -> TLType
  quantMap: Map,    // name -> string[]
  mutVars: Map,     // name -> boolean
  gadts: Map,       // name -> GadtInfo
  ctorInfos: Map,   // ctorName -> CtorMeta
  typeAliases: Map, // name -> AliasInfo
  modules: Map,     // modName -> number (envId)
  exports: Map,     // name -> boolean
  declaredNames: Map,
  mut isStrictModule: boolean,
  mut filePath: string,
  mut hasRet: boolean,
  mut retType: TLType[]
};

type CheckState = {
  mut envs: EnvData[],
  subst: Map,           // to_string(varId) -> TLType
  mut nextVarId: number,
  mut diags: Diag[],
  mut unifyDepth: number,
  mut recurDepth: number,
  stdlibModules: Map,   // modName -> number (envId)
  explicitOwners: Map,  // symbolName -> modName
  loadedFiles: Map,     // canonPath -> number (envId)
  loadingFiles: Map,    // canonPath -> boolean
  mut importedModules: ImportedModule[],
  allCtorTags: Map,     // ctorName -> number (tag)
  allCtorArities: Map,  // ctorName -> number (arity)
  allCtorAdt: Map,      // ctorName -> string (adtName)
  mut fnStack: FnRetTrack[]
};

export type CheckResult = {
  diags: Diag[],
  ctorTags: Map,
  ctorArities: Map,
  ctorAdt: Map,
  importedModules: ImportedModule[],
  rootVars: Map,
  rootGadts: Map
};

function makeEmptyEnv(id: number, parentId: number, filePath: string, strictMod: boolean): EnvData {
  return {
    id: id,
    parentId: parentId,
    vars: Map.new(),
    quantMap: Map.new(),
    mutVars: Map.new(),
    gadts: Map.new(),
    ctorInfos: Map.new(),
    typeAliases: Map.new(),
    modules: Map.new(),
    exports: Map.new(),
    declaredNames: Map.new(),
    isStrictModule: strictMod,
    filePath: filePath,
    hasRet: false,
    retType: [],
  };
}

function allocEnv(st: CheckState, parentId: number, filePath: string, strictMod: boolean): number {
  let id = Array.len(st.envs);
  let mut envs = st.envs;
  envs.push(makeEmptyEnv(id, parentId, filePath, strictMod));
  st.envs = envs;
  return id;
}

function addDiag(st: CheckState, sev: string, sp: AstSpan, cat: string, msg: string): void {
  let mut d = st.diags;
  d.push(mkDiag(sev, sp.line, sp.col, sp.endLine, sp.endCol, cat, msg));
  st.diags = d;
}

function freshVar(st: CheckState, name: string): TLType {
  let id = st.nextVarId;
  st.nextVarId = id + 1;
  return TLVar(id, name);
}

function pruneType(st: CheckState, t: TLType): TLType {
  let mut cur = t;
  let mut steps = 0;
  while (steps < 64) {
    steps = steps + 1;
    let resolvedOpt = match (cur) {
      TLVar(id, _n) => {
        let key = to_string(id);
        Map.has(st.subst, key) ? [Map.get(st.subst, key)] : []
      },
      _ => [],
    };
    if (Array.len(resolvedOpt) == 0) {
      return cur;
    }
    cur = resolvedOpt[0];
  }
  return cur;
}

function resolveDeep(st: CheckState, t: TLType, depth: number): TLType {
  let p = pruneType(st, t);
  if (depth > 32) {
    return p;
  }
  return match (p) {
    TLPrim(_n) => p,
    TLVar(_i, _n) => p,
    TLAny => p,
    TLUnknown => p,
    TLNever => p,
    TLCons(name, args) => {
      let mut out: TLType[] = [];
      let mut i = 0;
      while (i < Array.len(args)) {
        out.push(resolveDeep(st, args[i], depth + 1));
        i = i + 1;
      }
      return TLCons(name, out);
    },
    TLTuple(elems) => {
      let mut out: TLType[] = [];
      let mut i = 0;
      while (i < Array.len(elems)) {
        out.push(resolveDeep(st, elems[i], depth + 1));
        i = i + 1;
      }
      return TLTuple(out);
    },
    TLRecord(name, fNames, fTypes, fMuts) => {
      let mut outTypes: TLType[] = [];
      let mut i = 0;
      while (i < Array.len(fTypes)) {
        outTypes.push(resolveDeep(st, fTypes[i], depth + 1));
        i = i + 1;
      }
      return TLRecord(name, fNames, outTypes, fMuts);
    },
    TLFun(pNames, pTypes, ret) => {
      let mut outParams: TLType[] = [];
      let mut i = 0;
      while (i < Array.len(pTypes)) {
        outParams.push(resolveDeep(st, pTypes[i], depth + 1));
        i = i + 1;
      }
      return TLFun(pNames, outParams, resolveDeep(st, ret, depth + 1));
    },
  };
}

function occursIn(st: CheckState, varId: number, t: TLType, depth: number): boolean {
  if (depth > 48) {
    return false;
  }
  let p = pruneType(st, t);
  return match (p) {
    TLVar(id, _n) => id == varId,
    TLCons(_nm, args) => {
      let mut i = 0;
      while (i < Array.len(args)) {
        if (occursIn(st, varId, args[i], depth + 1)) {
          return true;
        }
        i = i + 1;
      }
      return false;
    },
    TLTuple(elems) => {
      let mut i = 0;
      while (i < Array.len(elems)) {
        if (occursIn(st, varId, elems[i], depth + 1)) {
          return true;
        }
        i = i + 1;
      }
      return false;
    },
    TLRecord(_nm, _fns, fts, _fm) => {
      let mut i = 0;
      while (i < Array.len(fts)) {
        if (occursIn(st, varId, fts[i], depth + 1)) {
          return true;
        }
        i = i + 1;
      }
      return false;
    },
    TLFun(_pn, pts, ret) => {
      let mut i = 0;
      while (i < Array.len(pts)) {
        if (occursIn(st, varId, pts[i], depth + 1)) {
          return true;
        }
        i = i + 1;
      }
      return occursIn(st, varId, ret, depth + 1);
    },
    _ => false,
  };
}

function substTypeMap(st: CheckState, t: TLType, varMap: Map, depth: number): TLType {
  if (depth > 48) {
    return t;
  }
  let p = pruneType(st, t);
  return match (p) {
    TLVar(_id, name) => (name != "" && Map.has(varMap, name)) ? Map.get(varMap, name) : p,
    TLCons(name, args) => {
      let mut out: TLType[] = [];
      let mut i = 0;
      while (i < Array.len(args)) {
        out.push(substTypeMap(st, args[i], varMap, depth + 1));
        i = i + 1;
      }
      return TLCons(name, out);
    },
    TLTuple(elems) => {
      let mut out: TLType[] = [];
      let mut i = 0;
      while (i < Array.len(elems)) {
        out.push(substTypeMap(st, elems[i], varMap, depth + 1));
        i = i + 1;
      }
      return TLTuple(out);
    },
    TLRecord(name, fNames, fTypes, fMuts) => {
      let mut outTypes: TLType[] = [];
      let mut i = 0;
      while (i < Array.len(fTypes)) {
        outTypes.push(substTypeMap(st, fTypes[i], varMap, depth + 1));
        i = i + 1;
      }
      return TLRecord(name, fNames, outTypes, fMuts);
    },
    TLFun(pNames, pTypes, ret) => {
      let mut outParams: TLType[] = [];
      let mut i = 0;
      while (i < Array.len(pTypes)) {
        outParams.push(substTypeMap(st, pTypes[i], varMap, depth + 1));
        i = i + 1;
      }
      return TLFun(pNames, outParams, substTypeMap(st, ret, varMap, depth + 1));
    },
    _ => p,
  };
}

function instantiateScheme(st: CheckState, ty: TLType, quants: string[]): TLType {
  if (Array.len(quants) == 0) {
    return ty;
  }
  let vmap = Map.new();
  let mut i = 0;
  while (i < Array.len(quants)) {
    let q = quants[i];
    let _s = Map.set(vmap, q, freshVar(st, q));
    i = i + 1;
  }
  return substTypeMap(st, ty, vmap, 0);
}

function unify(st: CheckState, t1: TLType, t2: TLType, sp: AstSpan): void {
  if (st.unifyDepth > 80) {
    addDiag(st, "error", sp, "Type Unification", "Maximum unification depth exceeded during type unification.");
    return;
  }
  st.unifyDepth = st.unifyDepth + 1;
  let p1 = pruneType(st, t1);
  let p2 = pruneType(st, t2);

  let isAnyOrUnk1 = match (p1) { TLAny => true, TLUnknown => true, TLNever => true, _ => false };
  let isAnyOrUnk2 = match (p2) { TLAny => true, TLUnknown => true, TLNever => true, _ => false };
  if (isAnyOrUnk1 || isAnyOrUnk2) {
    st.unifyDepth = st.unifyDepth - 1;
    return;
  }

  let handledVar1 = match (p1) {
    TLVar(id1, nm1) => {
      let isSameVar = match (p2) { TLVar(id2, _n2) => id1 == id2, _ => false };
      if (!isSameVar) {
        if (occursIn(st, id1, p2, 0)) {
          addDiag(st, "error", sp, "Type Unification", "Type error: Occurs check failed for type variable '" + nm1 + "'.");
        } else {
          let _s = Map.set(st.subst, to_string(id1), p2);
        }
      }
      true
    },
    _ => false,
  };
  if (handledVar1) {
    st.unifyDepth = st.unifyDepth - 1;
    return;
  }

  let handledVar2 = match (p2) {
    TLVar(id2, nm2) => {
      if (occursIn(st, id2, p1, 0)) {
        addDiag(st, "error", sp, "Type Unification", "Type error: Occurs check failed for type variable '" + nm2 + "'.");
      } else {
        let _s = Map.set(st.subst, to_string(id2), p1);
      }
      true
    },
    _ => false,
  };
  if (handledVar2) {
    st.unifyDepth = st.unifyDepth - 1;
    return;
  }

  let matched = match (p1) {
    TLPrim(n1) => match (p2) {
      TLPrim(n2) => n1 == n2,
      _ => false,
    },
    TLCons(n1, a1) => match (p2) {
      TLCons(n2, a2) => {
        if (n1 != n2) {
          false
        } else {
          let mut i = 0;
          let minLen = Array.len(a1) < Array.len(a2) ? Array.len(a1) : Array.len(a2);
          while (i < minLen) {
            unify(st, a1[i], a2[i], sp);
            i = i + 1;
          }
          true
        }
      },
      TLTuple(e2) => {
        if (n1 == "Array" && Array.len(a1) == 1) {
          let mut i = 0;
          while (i < Array.len(e2)) {
            unify(st, a1[0], e2[i], sp);
            i = i + 1;
          }
          true
        } else {
          false
        }
      },
      _ => false,
    },
    TLTuple(e1) => match (p2) {
      TLTuple(e2) => {
        if (Array.len(e1) == 1 && Array.len(e2) > 1) {
          let mut i = 0;
          while (i < Array.len(e2)) {
            unify(st, e1[0], e2[i], sp);
            i = i + 1;
          }
          true
        } else if (Array.len(e2) == 1 && Array.len(e1) > 1) {
          let mut i = 0;
          while (i < Array.len(e1)) {
            unify(st, e1[i], e2[0], sp);
            i = i + 1;
          }
          true
        } else {
          let mut i = 0;
          let minLen = Array.len(e1) < Array.len(e2) ? Array.len(e1) : Array.len(e2);
          while (i < minLen) {
            unify(st, e1[i], e2[i], sp);
            i = i + 1;
          }
          true
        }
      },
      TLCons(n2, a2) => {
        if (n2 == "Array" && Array.len(a2) == 1) {
          let mut i = 0;
          while (i < Array.len(e1)) {
            unify(st, e1[i], a2[0], sp);
            i = i + 1;
          }
          true
        } else {
          false
        }
      },
      _ => false,
    },
    TLFun(_pn1, pt1, r1) => match (p2) {
      TLFun(_pn2, pt2, r2) => {
        let mut i = 0;
        let minLen = Array.len(pt1) < Array.len(pt2) ? Array.len(pt1) : Array.len(pt2);
        while (i < minLen) {
          unify(st, pt1[i], pt2[i], sp);
          i = i + 1;
        }
        unify(st, r1, r2, sp);
        true
      },
      _ => false,
    },
    TLRecord(_nm1, f1Names, f1Types, _f1Muts) => match (p2) {
      TLRecord(_nm2, f2Names, f2Types, _f2Muts) => {
        let mut j = 0;
        while (j < Array.len(f2Names)) {
          let targetName = f2Names[j];
          let mut foundIdx = -1;
          let mut k = 0;
          while (k < Array.len(f1Names)) {
            if (f1Names[k] == targetName) {
              foundIdx = k;
              break;
            }
            k = k + 1;
          }
          if (foundIdx >= 0) {
            unify(st, f1Types[foundIdx], f2Types[j], sp);
          } else {
            addDiag(st, "error", sp, "Type Unification", "Record type mismatch: Missing required field '" + targetName + "' in record");
          }
          j = j + 1;
        }
        true
      },
      _ => false,
    },
    _ => false,
  };

  if (!matched) {
    let s1 = typeToString(resolveDeep(st, p1, 0));
    let s2 = typeToString(resolveDeep(st, p2, 0));
    addDiag(st, "error", sp, "Type Unification", "Type mismatch: cannot unify '" + s1 + "' with '" + s2 + "'");
  }

  st.unifyDepth = st.unifyDepth - 1;
}

// ============================================================================
// Environment & Symbol Resolution Helpers
// ============================================================================

function envSetVar(st: CheckState, envId: number, name: string, ty: TLType, quants: string[], isMut: boolean): void {
  let e = st.envs[envId];
  let _s1 = Map.set(e.vars, name, ty);
  let _s2 = Map.set(e.quantMap, name, quants);
  let _s3 = Map.set(e.declaredNames, name, true);
  if (isMut) {
    let _s4 = Map.set(e.mutVars, name, true);
  }
}

function lookupVarInChain(st: CheckState, envId: number, name: string): TLType[] {
  let mut cur = envId;
  while (cur >= 0) {
    let e = st.envs[cur];
    if (Map.has(e.vars, name)) {
      let raw = Map.get(e.vars, name);
      let quants: string[] = Map.has(e.quantMap, name) ? Map.get(e.quantMap, name) : [];
      return [instantiateScheme(st, raw, quants)];
    }
    if (Map.has(e.modules, name)) {
      let modEnvId = Map.get(e.modules, name);
      return [moduleEnvToRecord(st, modEnvId)];
    }
    cur = e.parentId;
  }
  return [];
}

function lookupVarIsMut(st: CheckState, envId: number, name: string): number {
  // returns: -1 = not found, 0 = immutable, 1 = mutable
  let mut cur = envId;
  while (cur >= 0) {
    let e = st.envs[cur];
    if (Map.has(e.vars, name)) {
      return Map.has(e.mutVars, name) ? 1 : 0;
    }
    cur = e.parentId;
  }
  return -1;
}

function lookupGadt(st: CheckState, envId: number, name: string): GadtInfo[] {
  let mut cur = envId;
  while (cur >= 0) {
    let e = st.envs[cur];
    if (Map.has(e.gadts, name)) {
      return [Map.get(e.gadts, name)];
    }
    cur = e.parentId;
  }
  return [];
}

function lookupCtor(st: CheckState, envId: number, name: string): CtorMeta[] {
  let mut cur = envId;
  while (cur >= 0) {
    let e = st.envs[cur];
    if (Map.has(e.ctorInfos, name)) {
      return [Map.get(e.ctorInfos, name)];
    }
    cur = e.parentId;
  }
  return [];
}

function lookupAlias(st: CheckState, envId: number, name: string): AliasInfo[] {
  let mut cur = envId;
  while (cur >= 0) {
    let e = st.envs[cur];
    if (Map.has(e.typeAliases, name)) {
      return [Map.get(e.typeAliases, name)];
    }
    cur = e.parentId;
  }
  return [];
}

function lookupModule(st: CheckState, envId: number, name: string): number {
  let mut cur = envId;
  while (cur >= 0) {
    let e = st.envs[cur];
    if (Map.has(e.modules, name)) {
      return Map.get(e.modules, name);
    }
    cur = e.parentId;
  }
  return -1;
}

function lookupCurrentRet(st: CheckState, envId: number): TLType[] {
  let mut cur = envId;
  while (cur >= 0) {
    let e = st.envs[cur];
    if (e.hasRet && Array.len(e.retType) > 0) {
      return e.retType;
    }
    cur = e.parentId;
  }
  return [];
}

function moduleEnvToRecord(st: CheckState, modEnvId: number): TLType {
  let e = st.envs[modEnvId];
  let ks = Map.keys(e.vars);
  let mut fNames: string[] = [];
  let mut fTypes: TLType[] = [];
  let mut fMuts: boolean[] = [];
  let mut i = 0;
  while (i < Array.len(ks)) {
    let k = ks[i];
    fNames.push(k);
    fTypes.push(Map.get(e.vars, k));
    fMuts.push(false);
    i = i + 1;
  }
  let mks = Map.keys(e.modules);
  let mut j = 0;
  while (j < Array.len(mks)) {
    let mk = mks[j];
    fNames.push(mk);
    fTypes.push(moduleEnvToRecord(st, Map.get(e.modules, mk)));
    fMuts.push(false);
    j = j + 1;
  }
  return TLRecord("module", fNames, fTypes, fMuts);
}

// ============================================================================
// Standard Library Initialization
// ============================================================================

function regStdFn(st: CheckState, envId: number, name: string, quants: string[], params: TLType[], ret: TLType): void {
  let mut pNames: string[] = [];
  let mut i = 0;
  while (i < Array.len(params)) {
    pNames.push("p" + to_string(i));
    i = i + 1;
  }
  let ft = TLFun(pNames, params, ret);
  envSetVar(st, envId, name, ft, quants, false);
  let _s = Map.set(st.envs[envId].exports, name, true);
}

function initStdlib(st: CheckState, rootId: number): void {
  let tNum = TLPrim("number");
  let tStr = TLPrim("string");
  let tBool = TLPrim("boolean");
  let tVoid = TLPrim("void");

  // Built-in global functions
  regStdFn(st, rootId, "print", ["a"], [TLVar(0, "a")], tVoid);
  regStdFn(st, rootId, "println", ["a"], [TLVar(0, "a")], tVoid);
  regStdFn(st, rootId, "eprintln", [], [tStr], tVoid);
  regStdFn(st, rootId, "to_string", ["a"], [TLVar(0, "a")], tStr);
  regStdFn(st, rootId, "concat", [], [tStr, tStr], tStr);
  regStdFn(st, rootId, "parse_int", [], [tStr], tNum);
  regStdFn(st, rootId, "parse_float", [], [tStr], tNum);
  regStdFn(st, rootId, "time_now", [], [], tNum);
  regStdFn(st, rootId, "tl_frame_begin", [], [], tVoid);
  regStdFn(st, rootId, "tl_frame_end", [], [], tVoid);
  regStdFn(st, rootId, "char_code", [], [tStr, tNum], tNum);
  regStdFn(st, rootId, "from_char_code", [], [tNum], tStr);
  regStdFn(st, rootId, "args", [], [], TLCons("Array", [tStr]));
  regStdFn(st, rootId, "arg_count", [], [], tNum);
  regStdFn(st, rootId, "exit", [], [tNum], tVoid);
  regStdFn(st, rootId, "read_file", [], [tStr], tStr);
  regStdFn(st, rootId, "write_file", [], [tStr, tStr], tVoid);

  // Built-in Option<a > & Result<a, e> GADTs + prelude constructors
  let sp = emptySpan();
  let optVars: AstVariant[] = [
    { name: "Some", typeParams: [], paramNames: ["value"], paramTypes: [TEVar("a", sp)], hasExplicitReturn: false, returnType: TENamed("Option", [TEVar("a", sp)], sp), docComment: "", span: sp },
    { name: "None", typeParams: [], paramNames: [], paramTypes: [], hasExplicitReturn: false, returnType: TENamed("Option", [TEVar("a", sp)], sp), docComment: "", span: sp },
  ];
  let optGadt: GadtInfo = { name: "Option", typeParams: ["a"], variants: optVars };
  let _og = Map.set(st.envs[rootId].gadts, "Option", optGadt);
  let _oc0 = Map.set(st.envs[rootId].ctorInfos, "Some", { ctorName: "Some", adtName: "Option", tagIndex: 0, arity: 1, variant: optVars[0], adtTypeParams: ["a"] });
  let _oc1 = Map.set(st.envs[rootId].ctorInfos, "None", { ctorName: "None", adtName: "Option", tagIndex: 1, arity: 0, variant: optVars[1], adtTypeParams: ["a"] });
  let _ot0 = Map.set(st.allCtorTags, "Some", 0);
  let _ot1 = Map.set(st.allCtorTags, "None", 1);
  let _oa0 = Map.set(st.allCtorArities, "Some", 1);
  let _oa1 = Map.set(st.allCtorArities, "None", 0);
  let _oad0 = Map.set(st.allCtorAdt, "Some", "Option");
  let _oad1 = Map.set(st.allCtorAdt, "None", "Option");
  regStdFn(st, rootId, "Some", ["a"], [TLVar(0, "a")], TLCons("Option", [TLVar(0, "a")]));
  envSetVar(st, rootId, "None", TLCons("Option", [TLVar(0, "a")]), ["a"], false);

  let resVars: AstVariant[] = [
    { name: "Ok", typeParams: [], paramNames: ["value"], paramTypes: [TEVar("a", sp)], hasExplicitReturn: false, returnType: TENamed("Result", [TEVar("a", sp), TEVar("e", sp)], sp), docComment: "", span: sp },
    { name: "Err", typeParams: [], paramNames: ["err"], paramTypes: [TEVar("e", sp)], hasExplicitReturn: false, returnType: TENamed("Result", [TEVar("a", sp), TEVar("e", sp)], sp), docComment: "", span: sp },
  ];
  let resGadt: GadtInfo = { name: "Result", typeParams: ["a", "e"], variants: resVars };
  let _rg = Map.set(st.envs[rootId].gadts, "Result", resGadt);
  let _rc0 = Map.set(st.envs[rootId].ctorInfos, "Ok", { ctorName: "Ok", adtName: "Result", tagIndex: 0, arity: 1, variant: resVars[0], adtTypeParams: ["a", "e"] });
  let _rc1 = Map.set(st.envs[rootId].ctorInfos, "Err", { ctorName: "Err", adtName: "Result", tagIndex: 1, arity: 1, variant: resVars[1], adtTypeParams: ["a", "e"] });
  let _rt0 = Map.set(st.allCtorTags, "Ok", 0);
  let _rt1 = Map.set(st.allCtorTags, "Err", 1);
  let _ra0 = Map.set(st.allCtorArities, "Ok", 1);
  let _ra1 = Map.set(st.allCtorArities, "Err", 1);
  let _rad0 = Map.set(st.allCtorAdt, "Ok", "Result");
  let _rad1 = Map.set(st.allCtorAdt, "Err", "Result");
  regStdFn(st, rootId, "Ok", ["a", "e"], [TLVar(0, "a")], TLCons("Result", [TLVar(0, "a"), TLVar(0, "e")]));
  regStdFn(st, rootId, "Err", ["a", "e"], [TLVar(0, "e")], TLCons("Result", [TLVar(0, "a"), TLVar(0, "e")]));

  // Prelude Module: Array
  let arrModId = allocEnv(st, -1, "", false);
  let va = TLVar(0, "a");
  let vb = TLVar(0, "b");
  let tArrA = TLCons("Array", [va]);
  let tArrB = TLCons("Array", [vb]);
  regStdFn(st, arrModId, "len", ["a"], [tArrA], tNum);
  regStdFn(st, arrModId, "length", ["a"], [tArrA], tNum);
  regStdFn(st, arrModId, "push", ["a"], [tArrA, va], tVoid);
  regStdFn(st, arrModId, "pop", ["a"], [tArrA], va);
  regStdFn(st, arrModId, "slice", ["a"], [tArrA, tNum, tNum], tArrA);
  regStdFn(st, arrModId, "concat", ["a"], [tArrA, tArrA], tArrA);
  regStdFn(st, arrModId, "join", ["a"], [tArrA, tStr], tStr);
  regStdFn(st, arrModId, "map", ["a", "b"], [tArrA, TLFun(["x"], [va], vb)], tArrB);
  regStdFn(st, arrModId, "filter", ["a"], [tArrA, TLFun(["x"], [va], tBool)], tArrA);
  regStdFn(st, arrModId, "reduce", ["a", "b"], [tArrA, TLFun(["acc", "x"], [vb, va], vb), vb], vb);
  regStdFn(st, arrModId, "flatMap", ["a", "b"], [tArrA, TLFun(["x"], [va], tArrB)], tArrB);
  regStdFn(st, arrModId, "includes", ["a"], [tArrA, va], tBool);
  regStdFn(st, arrModId, "indexOf", ["a"], [tArrA, va], tNum);
  regStdFn(st, arrModId, "some", ["a"], [tArrA, TLFun(["x"], [va], tBool)], tBool);
  regStdFn(st, arrModId, "every", ["a"], [tArrA, TLFun(["x"], [va], tBool)], tBool);
  regStdFn(st, arrModId, "find", ["a"], [tArrA, TLFun(["x"], [va], tBool)], va);
  regStdFn(st, arrModId, "reverse", ["a"], [tArrA], tArrA);
  regStdFn(st, arrModId, "sort", ["a"], [tArrA], tArrA);
  regStdFn(st, arrModId, "range", [], [tNum, tNum], TLCons("Array", [tNum]));
  let _ma = Map.set(st.envs[rootId].modules, "Array", arrModId);

  // Prelude Module: String
  let strModId = allocEnv(st, -1, "", false);
  regStdFn(st, strModId, "len", [], [tStr], tNum);
  regStdFn(st, strModId, "split", [], [tStr, tStr], TLCons("Array", [tStr]));
  regStdFn(st, strModId, "slice", [], [tStr, tNum, tNum], tStr);
  regStdFn(st, strModId, "substring", [], [tStr, tNum, tNum], tStr);
  regStdFn(st, strModId, "trim", [], [tStr], tStr);
  regStdFn(st, strModId, "toUpper", [], [tStr], tStr);
  regStdFn(st, strModId, "toUpperCase", [], [tStr], tStr);
  regStdFn(st, strModId, "toLower", [], [tStr], tStr);
  regStdFn(st, strModId, "toLowerCase", [], [tStr], tStr);
  regStdFn(st, strModId, "contains", [], [tStr, tStr], tBool);
  regStdFn(st, strModId, "startsWith", [], [tStr, tStr], tBool);
  regStdFn(st, strModId, "endsWith", [], [tStr, tStr], tBool);
  regStdFn(st, strModId, "indexOf", [], [tStr, tStr], tNum);
  regStdFn(st, strModId, "lastIndexOf", [], [tStr, tStr], tNum);
  regStdFn(st, strModId, "replace", [], [tStr, tStr, tStr], tStr);
  regStdFn(st, strModId, "replaceAll", [], [tStr, tStr, tStr], tStr);
  regStdFn(st, strModId, "repeat", [], [tStr, tNum], tStr);
  regStdFn(st, strModId, "padStart", [], [tStr, tNum, tStr], tStr);
  regStdFn(st, strModId, "padEnd", [], [tStr, tNum, tStr], tStr);
  regStdFn(st, strModId, "charCodeAt", [], [tStr, tNum], tNum);
  regStdFn(st, strModId, "fromCharCode", [], [tNum], tStr);
  regStdFn(st, strModId, "parseInt", [], [tStr], tNum);
  regStdFn(st, strModId, "parseFloat", [], [tStr], tNum);
  regStdFn(st, strModId, "concat", [], [tStr, tStr], tStr);
  regStdFn(st, strModId, "isEmpty", [], [tStr], tBool);
  let _ms = Map.set(st.envs[rootId].modules, "String", strModId);

  // Prelude Module: Map
  let mapModId = allocEnv(st, -1, "", false);
  let tMap = TLCons("Map", []);
  regStdFn(st, mapModId, "new", [], [], tMap);
  regStdFn(st, mapModId, "set", ["v"], [tMap, tStr, TLVar(0, "v")], tMap);
  regStdFn(st, mapModId, "get", ["v"], [tMap, tStr], TLVar(0, "v"));
  regStdFn(st, mapModId, "has", [], [tMap, tStr], tBool);
  regStdFn(st, mapModId, "delete", [], [tMap, tStr], tBool);
  regStdFn(st, mapModId, "keys", [], [tMap], TLCons("Array", [tStr]));
  regStdFn(st, mapModId, "values", ["v"], [tMap], TLCons("Array", [TLVar(0, "v")]));
  regStdFn(st, mapModId, "entries", ["v"], [tMap], TLCons("Array", [TLVar(0, "v")]));
  regStdFn(st, mapModId, "size", [], [tMap], tNum);
  regStdFn(st, mapModId, "clear", [], [tMap], tVoid);
  let _mm = Map.set(st.envs[rootId].modules, "Map", mapModId);

  // Prelude Module: Set
  let setModId = allocEnv(st, -1, "", false);
  let tSet = TLCons("Set", []);
  regStdFn(st, setModId, "new", [], [], tSet);
  regStdFn(st, setModId, "add", ["v"], [tSet, TLVar(0, "v")], tSet);
  regStdFn(st, setModId, "has", ["v"], [tSet, TLVar(0, "v")], tBool);
  regStdFn(st, setModId, "delete", ["v"], [tSet, TLVar(0, "v")], tBool);
  regStdFn(st, setModId, "values", ["v"], [tSet], TLCons("Array", [TLVar(0, "v")]));
  regStdFn(st, setModId, "size", [], [tSet], tNum);
  regStdFn(st, setModId, "clear", [], [tSet], tVoid);
  let _mset = Map.set(st.envs[rootId].modules, "Set", setModId);

  // Explicit Stdlib: Math
  let mathModId = allocEnv(st, -1, "", false);
  regStdFn(st, mathModId, "sqrt", [], [tNum], tNum);
  regStdFn(st, mathModId, "abs", [], [tNum], tNum);
  regStdFn(st, mathModId, "floor", [], [tNum], tNum);
  regStdFn(st, mathModId, "ceil", [], [tNum], tNum);
  regStdFn(st, mathModId, "round", [], [tNum], tNum);
  regStdFn(st, mathModId, "min", [], [tNum, tNum], tNum);
  regStdFn(st, mathModId, "max", [], [tNum, tNum], tNum);
  regStdFn(st, mathModId, "pow", [], [tNum, tNum], tNum);
  regStdFn(st, mathModId, "random", [], [], tNum);
  regStdFn(st, mathModId, "cos", [], [tNum], tNum);
  regStdFn(st, mathModId, "sin", [], [tNum], tNum);
  regStdFn(st, mathModId, "atan2", [], [tNum, tNum], tNum);
  regStdFn(st, mathModId, "log", [], [tNum], tNum);
  regStdFn(st, mathModId, "bitwise_and", [], [tNum, tNum], tNum);
  regStdFn(st, mathModId, "bitwise_or", [], [tNum, tNum], tNum);
  regStdFn(st, mathModId, "bitwise_xor", [], [tNum, tNum], tNum);
  regStdFn(st, mathModId, "bitwise_not", [], [tNum], tNum);
  regStdFn(st, mathModId, "bitwise_shl", [], [tNum, tNum], tNum);
  regStdFn(st, mathModId, "bitwise_shr", [], [tNum, tNum], tNum);
  envSetVar(st, mathModId, "PI", tNum, [], false);
  envSetVar(st, mathModId, "E", tNum, [], false);
  let _ep1 = Map.set(st.envs[mathModId].exports, "PI", true);
  let _ep2 = Map.set(st.envs[mathModId].exports, "E", true);
  let _sm1 = Map.set(st.stdlibModules, "Math", mathModId);
  let _eo1 = Map.set(st.explicitOwners, "Math", "Math");

  // Explicit Stdlib: JSON
  let jsonModId = allocEnv(st, -1, "", false);
  regStdFn(st, jsonModId, "parse", ["a"], [tStr], TLVar(0, "a"));
  regStdFn(st, jsonModId, "stringify", ["a"], [TLVar(0, "a")], tStr);
  let _sm2 = Map.set(st.stdlibModules, "JSON", jsonModId);
  let _eo2 = Map.set(st.explicitOwners, "JSON", "JSON");

  // Explicit Stdlib: OS
  let osModId = allocEnv(st, -1, "", false);
  regStdFn(st, osModId, "args", [], [], TLCons("Array", [tStr]));
  regStdFn(st, osModId, "argCount", [], [], tNum);
  regStdFn(st, osModId, "env", [], [tStr], tStr);
  regStdFn(st, osModId, "exit", [], [tNum], tVoid);
  regStdFn(st, osModId, "sleep", [], [tNum], tVoid);
  let _sm3 = Map.set(st.stdlibModules, "OS", osModId);
  let _eo3 = Map.set(st.explicitOwners, "OS", "OS");

  // Explicit Stdlib: FS
  let fsModId = allocEnv(st, -1, "", false);
  regStdFn(st, fsModId, "readFile", [], [tStr], tStr);
  regStdFn(st, fsModId, "writeFile", [], [tStr, tStr], tVoid);
  regStdFn(st, fsModId, "exists", [], [tStr], tBool);
  regStdFn(st, fsModId, "readDir", [], [tStr], TLCons("Array", [tStr]));
  regStdFn(st, fsModId, "mkdir", [], [tStr], tBool);
  regStdFn(st, fsModId, "remove", [], [tStr], tBool);
  let _sm4 = Map.set(st.stdlibModules, "FS", fsModId);
  let _eo4 = Map.set(st.explicitOwners, "FS", "FS");

  // Explicit Stdlib: IO
  let ioModId = allocEnv(st, -1, "", false);
  regStdFn(st, ioModId, "println", ["a"], [TLVar(0, "a")], tVoid);
  regStdFn(st, ioModId, "print", ["a"], [TLVar(0, "a")], tVoid);
  regStdFn(st, ioModId, "eprintln", [], [tStr], tVoid);
  regStdFn(st, ioModId, "readLine", [], [], tStr);
  regStdFn(st, ioModId, "prompt", [], [tStr], tStr);
  regStdFn(st, ioModId, "readAll", [], [], tStr);
  let _sm5 = Map.set(st.stdlibModules, "IO", ioModId);
  let _eo5 = Map.set(st.explicitOwners, "IO", "IO");

  // Explicit Stdlib: Option
  let optModId = allocEnv(st, -1, "", false);
  let optA = TLCons("Option", [va]);
  let optB = TLCons("Option", [vb]);
  regStdFn(st, optModId, "Some", ["a"], [va], optA);
  envSetVar(st, optModId, "None", optA, ["a"], false);
  let _om0 = Map.set(st.envs[optModId].exports, "None", true);
  regStdFn(st, optModId, "map", ["a", "b"], [optA, TLFun(["x"], [va], vb)], optB);
  regStdFn(st, optModId, "flatMap", ["a", "b"], [optA, TLFun(["x"], [va], optB)], optB);
  regStdFn(st, optModId, "filter", ["a"], [optA, TLFun(["x"], [va], tBool)], optA);
  regStdFn(st, optModId, "isSome", ["a"], [optA], tBool);
  regStdFn(st, optModId, "isNone", ["a"], [optA], tBool);
  regStdFn(st, optModId, "unwrap", ["a"], [optA], va);
  regStdFn(st, optModId, "unwrapOr", ["a"], [optA, va], va);
  let _sm6 = Map.set(st.stdlibModules, "Option", optModId);

  // Explicit Stdlib: Result
  let resModId = allocEnv(st, -1, "", false);
  let ve = TLVar(0, "e");
  let resAE = TLCons("Result", [va, ve]);
  let resBE = TLCons("Result", [vb, ve]);
  regStdFn(st, resModId, "Ok", ["a", "e"], [va], resAE);
  regStdFn(st, resModId, "Err", ["a", "e"], [ve], resAE);
  regStdFn(st, resModId, "map", ["a", "b", "e"], [resAE, TLFun(["x"], [va], vb)], resBE);
  regStdFn(st, resModId, "flatMap", ["a", "b", "e"], [resAE, TLFun(["x"], [va], resBE)], resBE);
  regStdFn(st, resModId, "isOk", ["a", "e"], [resAE], tBool);
  regStdFn(st, resModId, "isErr", ["a", "e"], [resAE], tBool);
  regStdFn(st, resModId, "unwrap", ["a", "e"], [resAE], va);
  regStdFn(st, resModId, "unwrapOr", ["a", "e"], [resAE, va], va);
  let _sm7 = Map.set(st.stdlibModules, "Result", resModId);

  // Explicit Stdlib: Either
  let eithModId = allocEnv(st, -1, "", false);
  let eithVars: AstVariant[] = [
    { name: "Left", typeParams: [], paramNames: ["value"], paramTypes: [TEVar("a", sp)], hasExplicitReturn: false, returnType: TENamed("Either", [TEVar("a", sp), TEVar("b", sp)], sp), docComment: "", span: sp },
    { name: "Right", typeParams: [], paramNames: ["value"], paramTypes: [TEVar("b", sp)], hasExplicitReturn: false, returnType: TENamed("Either", [TEVar("a", sp), TEVar("b", sp)], sp), docComment: "", span: sp },
  ];
  let eithGadt: GadtInfo = { name: "Either", typeParams: ["a", "b"], variants: eithVars };
  let _eg = Map.set(st.envs[eithModId].gadts, "Either", eithGadt);
  let _ee = Map.set(st.envs[eithModId].exports, "Either", true);
  let _ec0 = Map.set(st.envs[eithModId].ctorInfos, "Left", { ctorName: "Left", adtName: "Either", tagIndex: 0, arity: 1, variant: eithVars[0], adtTypeParams: ["a", "b"] });
  let _ec1 = Map.set(st.envs[eithModId].ctorInfos, "Right", { ctorName: "Right", adtName: "Either", tagIndex: 1, arity: 1, variant: eithVars[1], adtTypeParams: ["a", "b"] });
  let _eex0 = Map.set(st.envs[eithModId].exports, "Left", true);
  let _eex1 = Map.set(st.envs[eithModId].exports, "Right", true);
  let _et0 = Map.set(st.allCtorTags, "Left", 0);
  let _et1 = Map.set(st.allCtorTags, "Right", 1);
  let _ea0 = Map.set(st.allCtorArities, "Left", 1);
  let _ea1 = Map.set(st.allCtorArities, "Right", 1);
  let _ead0 = Map.set(st.allCtorAdt, "Left", "Either");
  let _ead1 = Map.set(st.allCtorAdt, "Right", "Either");
  regStdFn(st, eithModId, "Left", ["a", "b"], [va], TLCons("Either", [va, vb]));
  regStdFn(st, eithModId, "Right", ["a", "b"], [vb], TLCons("Either", [va, vb]));
  regStdFn(st, eithModId, "map", ["a", "b", "c"], [TLCons("Either", [va, vb]), TLFun(["x"], [vb], TLVar(0, "c"))], TLCons("Either", [va, TLVar(0, "c")]));
  regStdFn(st, eithModId, "flatMap", ["a", "b", "c"], [TLCons("Either", [va, vb]), TLFun(["x"], [vb], TLCons("Either", [va, TLVar(0, "c")]))], TLCons("Either", [va, TLVar(0, "c")]));
  let _sm8 = Map.set(st.stdlibModules, "Either", eithModId);
  let _eo6 = Map.set(st.explicitOwners, "Either", "Either");
  let _eo7 = Map.set(st.explicitOwners, "Left", "Either");
  let _eo8 = Map.set(st.explicitOwners, "Right", "Either");
}

// ============================================================================
// AstTypeExpr -> TLType Conversion
// ============================================================================

function astToTLType(st: CheckState, te: AstTypeExpr, envId: number, tvMap: Map, depth: number): TLType {
  if (depth > 48) {
    return TLAny;
  }
  return match (te) {
    TENamed(name, args, _sp) => {
      if (name == "number" || name == "boolean" || name == "string" || name == "void") {
        return TLPrim(name);
      }
      if (name == "any") {
        return TLAny;
      }
      if (name == "unknown") {
        return TLUnknown;
      }
      if (name == "never") {
        return TLNever;
      }
      if (Map.has(tvMap, name)) {
        return Map.get(tvMap, name);
      }
      let aliases = lookupAlias(st, envId, name);
      if (Array.len(aliases) > 0) {
        let al = aliases[0];
        let localMap = Map.new();
        let mut i = 0;
        while (i < Array.len(al.typeParams)) {
          let tpn = al.typeParams[i];
          if (i < Array.len(args)) {
            let _s = Map.set(localMap, tpn, astToTLType(st, args[i], envId, tvMap, depth + 1));
          } else {
            let _s = Map.set(localMap, tpn, freshVar(st, tpn));
          }
          i = i + 1;
        }
        return astToTLType(st, al.target, envId, localMap, depth + 1);
      }
      if (name == "Array" || name == "list") {
        let el = Array.len(args) > 0
          ? astToTLType(st, args[0], envId, tvMap, depth + 1)
          : freshVar(st, "a");
        return TLCons("Array", [el]);
      }
      let mut resolvedArgs: TLType[] = [];
      let mut i = 0;
      while (i < Array.len(args)) {
        resolvedArgs.push(astToTLType(st, args[i], envId, tvMap, depth + 1));
        i = i + 1;
      }
      return TLCons(name, resolvedArgs);
    },
    TEVar(name, _sp) => {
      if (Map.has(tvMap, name)) {
        return Map.get(tvMap, name);
      }
      let aliases = lookupAlias(st, envId, name);
      if (Array.len(aliases) > 0) {
        let al = aliases[0];
        if (Array.len(al.typeParams) == 0) {
          return astToTLType(st, al.target, envId, Map.new(), depth + 1);
        }
      }
      let gadts = lookupGadt(st, envId, name);
      if (Array.len(gadts) > 0) {
        return TLCons(name, []);
      }
      let v = freshVar(st, name);
      let _s = Map.set(tvMap, name, v);
      return v;
    },
    TEArray(elem, _sp) => TLCons("Array", [astToTLType(st, elem, envId, tvMap, depth + 1)]),
    TETuple(elems, _sp) => {
      let mut out: TLType[] = [];
      let mut i = 0;
      while (i < Array.len(elems)) {
        out.push(astToTLType(st, elems[i], envId, tvMap, depth + 1));
        i = i + 1;
      }
      return TLTuple(out);
    },
    TERecord(fNames, fMuts, _fOpts, fTypes, _sp) => {
      let mut outTypes: TLType[] = [];
      let mut i = 0;
      while (i < Array.len(fTypes)) {
        outTypes.push(astToTLType(st, fTypes[i], envId, tvMap, depth + 1));
        i = i + 1;
      }
      return TLRecord("record", fNames, outTypes, fMuts);
    },
    TEFun(_tps, pNames, pTypes, ret, _sp) => {
      let mut outP: TLType[] = [];
      let mut i = 0;
      while (i < Array.len(pTypes)) {
        outP.push(astToTLType(st, pTypes[i], envId, tvMap, depth + 1));
        i = i + 1;
      }
      return TLFun(pNames, outP, astToTLType(st, ret, envId, tvMap, depth + 1));
    },
    TEHktApp(target, args, _sp) => {
      let t = astToTLType(st, target, envId, tvMap, depth + 1);
      let mut outA: TLType[] = [];
      let mut i = 0;
      while (i < Array.len(args)) {
        outA.push(astToTLType(st, args[i], envId, tvMap, depth + 1));
        i = i + 1;
      }
      return match (t) {
        TLCons(nm, _ea) => TLCons(nm, outA),
        _ => TLAny,
      };
    },
    TETypeLambda(_ps, body, _sp) => astToTLType(st, body, envId, tvMap, depth + 1),
  };
}

// ============================================================================
// Relative Import Path Normalization
// ============================================================================

function dirOfPath(p: string): string {
  let parts = String.split(p, "/");
  if (Array.len(parts) <= 1) {
    return ".";
  }
  return Array.join(Array.slice(parts, 0, Array.len(parts) - 1), "/");
}

function resolveImportFilePath(fromFile: string, relSpec: string): string {
  let baseDir = dirOfPath(fromFile);
  let raw = (String.startsWith(relSpec, "./") || String.startsWith(relSpec, "../"))
    ? (baseDir == "." ? relSpec : (baseDir + "/" + relSpec))
    : relSpec;
  let withExt = String.endsWith(raw, ".tl") ? raw : (raw + ".tl");
  let segs = String.split(withExt, "/");
  let mut norm: string[] = [];
  let mut i = 0;
  let isAbs = String.startsWith(withExt, "/");
  while (i < Array.len(segs)) {
    let s = segs[i];
    if (s == "..") {
      if (Array.len(norm) > 0 && norm[Array.len(norm) - 1] != "..") {
        norm = Array.slice(norm, 0, Array.len(norm) - 1);
      } else if (!isAbs) {
        norm.push("..");
      }
    } else if (s != "" && s != ".") {
      norm.push(s);
    }
    i = i + 1;
  }
  let joined = Array.join(norm, "/");
  return isAbs ? ("/" + joined) : joined;
}

function isRelativePathSpec(head: string): boolean {
  return String.startsWith(head, "./") || String.startsWith(head, "../") || String.contains(head, "/");
}

// ============================================================================
// Pattern Type Checking & Exhaustiveness
// ============================================================================

function checkPattern(st: CheckState, pat: AstPat, expected: TLType, patEnvId: number): void {
  let exp = pruneType(st, expected);
  let sp = match (pat) {
    PWild(s) => s,
    PVar(_n, s) => s,
    PLit(_lk, _t, s) => s,
    PCtor(_n, _a, s) => s,
    PTuple(_el, s) => s,
    PRecord(_fn, _sp2, _hr, _rn, s) => s,
    PAs(_in, _al, s) => s,
    PRest(_n, s) => s,
  };

  let _ignored = match (pat) {
    PWild(_s) => true,
    PRest(nm, _s) => {
      if (nm != "") {
        envSetVar(st, patEnvId, nm, exp, [], false);
      }
      true
    },
    PVar(name, _s) => {
      envSetVar(st, patEnvId, name, exp, [], false);
      true
    },
    PLit(litKind, _text, _s) => {
      let lt = litKind == "num" ? TLPrim("number") : (litKind == "str" ? TLPrim("string") : TLPrim("boolean"));
      unify(st, lt, exp, sp);
      true
    },
    PTuple(elems, _s) => {
      let mut elTypes: TLType[] = [];
      let mut i = 0;
      while (i < Array.len(elems)) {
        elTypes.push(freshVar(st, "tup_el"));
        i = i + 1;
      }
      unify(st, TLTuple(elTypes), exp, sp);
      let mut j = 0;
      while (j < Array.len(elems)) {
        checkPattern(st, elems[j], elTypes[j], patEnvId);
        j = j + 1;
      }
      true
    },
    PRecord(fNames, subPats, _hr, _rn, _s) => {
      let mut rTypes: TLType[] = [];
      let mut rMuts: boolean[] = [];
      let mut i = 0;
      while (i < Array.len(fNames)) {
        rTypes.push(freshVar(st, fNames[i]));
        rMuts.push(false);
        i = i + 1;
      }
      let recExpected = TLRecord("record", fNames, rTypes, rMuts);
      unify(st, exp, recExpected, sp);
      let mut j = 0;
      while (j < Array.len(fNames)) {
        checkPattern(st, subPats[j], rTypes[j], patEnvId);
        j = j + 1;
      }
      true
    },
    PAs(inner, alias, _s) => {
      checkPattern(st, inner, exp, patEnvId);
      envSetVar(st, patEnvId, alias, exp, [], false);
      true
    },
    PCtor(ctorName, patArgs, _s) => {
      let ctors = lookupCtor(st, patEnvId, ctorName);
      if (Array.len(ctors) == 0) {
        if (Map.has(st.explicitOwners, ctorName)) {
          let owner = Map.get(st.explicitOwners, ctorName);
          addDiag(st, "error", sp, "Module Import", "'" + ctorName + "' belongs to standard library module '" + owner + "', which is not imported.");
        } else {
          addDiag(st, "error", sp, "Undefined Symbol", "Undefined constructor '" + ctorName + "' in pattern.");
        }
        let mut i = 0;
        while (i < Array.len(patArgs)) {
          checkPattern(st, patArgs[i], TLAny, patEnvId);
          i = i + 1;
        }
      } else {
        let cm = ctors[0];
        let tvMap = Map.new();
        let mut adtArgs: TLType[] = [];
        let mut i = 0;
        while (i < Array.len(cm.adtTypeParams)) {
          let tpName = cm.adtTypeParams[i];
          let fv = freshVar(st, tpName);
          let _set = Map.set(tvMap, tpName, fv);
          adtArgs.push(fv);
          i = i + 1;
        }
        let mut j = 0;
        while (j < Array.len(cm.variant.typeParams)) {
          let ctp = cm.variant.typeParams[j];
          let _set = Map.set(tvMap, ctp, freshVar(st, ctp));
          j = j + 1;
        }
        let expectedAdt = cm.variant.hasExplicitReturn
          ? astToTLType(st, cm.variant.returnType, patEnvId, tvMap, 0)
          : TLCons(cm.adtName, adtArgs);
        unify(st, exp, expectedAdt, sp);

        let expectedArity = Array.len(cm.variant.paramTypes);
        if (Array.len(patArgs) != expectedArity) {
          addDiag(st, "error", sp, "Pattern Match", "Constructor '" + ctorName + "' expects " + to_string(expectedArity) + " argument(s), got " + to_string(Array.len(patArgs)));
        } else {
          let mut k = 0;
          while (k < expectedArity) {
            let argTy = astToTLType(st, cm.variant.paramTypes[k], patEnvId, tvMap, 0);
            checkPattern(st, patArgs[k], argTy, patEnvId);
            k = k + 1;
          }
        }
      }
      true
    },
  };
}

function unwrapAsPat(p: AstPat): AstPat {
  return match (p) {
    PAs(inner, _alias, _sp) => unwrapAsPat(inner),
    _ => p,
  };
}

function checkMatchExhaustive(
  st: CheckState,
  scrutType: TLType,
  arms: AstNode[],
  hasRest: boolean,
  envId: number,
  sp: AstSpan
): void {
  if (hasRest) {
    return;
  }
  let sType = pruneType(st, scrutType);
  let mut gadtArr: GadtInfo[] = [];
  let _g = match (sType) {
    TLCons(nm, _args) => {
      gadtArr = lookupGadt(st, envId, nm);
      true
    },
    _ => true,
  };

  let coveredCtors = Map.new();
  let coveredBools = Map.new();
  let coveredLits = Map.new();
  let mut coveredAll = false;

  let mut i = 0;
  while (i < Array.len(arms)) {
    let arm = arms[i];
    let _armDone = match (arm) {
      NMatchArm(pat, hasGuard, _gArr, _body, armSp) => {
        if (coveredAll) {
          addDiag(st, "warning", armSp, "Pattern Match", "Unreachable match arm: previous arms already cover all cases.");
        } else {
          let base = unwrapAsPat(pat);
          let isUnguarded = !hasGuard;
          let _pDone = match (base) {
            PWild(_s) => {
              if (isUnguarded) { coveredAll = true; }
              true
            },
            PVar(_n, _s) => {
              if (isUnguarded) { coveredAll = true; }
              true
            },
            PRest(_n, _s) => {
              if (isUnguarded) { coveredAll = true; }
              true
            },
            PCtor(cname, _a, _s) => {
              if (isUnguarded) {
                let _s2 = Map.set(coveredCtors, cname, true);
                if (Array.len(gadtArr) > 0) {
                  let gd = gadtArr[0];
                  let mut allCov = true;
                  let mut vi = 0;
                  while (vi < Array.len(gd.variants)) {
                    if (!Map.has(coveredCtors, gd.variants[vi].name)) {
                      allCov = false;
                      break;
                    }
                    vi = vi + 1;
                  }
                  if (allCov) {
                    coveredAll = true;
                  }
                }
              }
              true
            },
            PLit(lk, text, _s) => {
              if (lk == "bool") {
                if (Map.has(coveredBools, text)) {
                  addDiag(st, "warning", armSp, "Pattern Match", "Unreachable match arm: boolean case '" + text + "' is already covered.");
                } else if (isUnguarded) {
                  let _sb = Map.set(coveredBools, text, true);
                  let isBoolScrut = match (sType) { TLPrim(pn) => pn == "boolean", _ => false };
                  if (isBoolScrut && Map.has(coveredBools, "true") && Map.has(coveredBools, "false")) {
                    coveredAll = true;
                  }
                }
              } else {
                let lkey = lk + ":" + text;
                if (Map.has(coveredLits, lkey)) {
                  addDiag(st, "warning", armSp, "Pattern Match", "Unreachable match arm: literal '" + text + "' is already covered.");
                } else if (isUnguarded) {
                  let _sl = Map.set(coveredLits, lkey, true);
                }
              }
              true
            },
            _ => true,
          };
        }
        true
      },
      _ => true,
    };
    i = i + 1;
  }

  if (coveredAll) {
    return;
  }

  if (Array.len(gadtArr) > 0) {
    let gd = gadtArr[0];
    let mut missing: string[] = [];
    let mut vi = 0;
    while (vi < Array.len(gd.variants)) {
      let vn = gd.variants[vi].name;
      if (!Map.has(coveredCtors, vn)) {
        missing.push(vn);
      }
      vi = vi + 1;
    }
    if (Array.len(missing) > 0) {
      addDiag(st, "error", sp, "Pattern Match", "Non-exhaustive pattern match on type '" + gd.name + "'. Missing constructors: " + Array.join(missing, ", "));
    }
    return;
  }

  let isBoolScrut = match (sType) { TLPrim(pn) => pn == "boolean", _ => false };
  if (isBoolScrut) {
    let mut missingB: string[] = [];
    if (!Map.has(coveredBools, "true")) { missingB.push("true"); }
    if (!Map.has(coveredBools, "false")) { missingB.push("false"); }
    if (Array.len(missingB) > 0) {
      addDiag(st, "error", sp, "Pattern Match", "Non-exhaustive pattern match on type 'boolean'. Missing cases: " + Array.join(missingB, ", "));
    }
    return;
  }

  let needsWild = match (sType) {
    TLPrim(pn) => pn == "number" || pn == "string",
    TLTuple(_el) => true,
    _ => false,
  };
  if (needsWild) {
    addDiag(st, "error", sp, "Pattern Match", "Non-exhaustive pattern match on type '" + typeToString(sType) + "'. Add a wildcard '_' or '...' fallback arm.");
  }
}

// ============================================================================
// Expression Synthesis & Checking
// ============================================================================

function checkFunCall(st: CheckState, fnType: TLType, argNodes: AstNode[], envId: number, sp: AstSpan): TLType {
  let fty = pruneType(st, fnType);
  return match (fty) {
    TLFun(_pNames, paramTypes, ret) => {
      if (Array.len(argNodes) != Array.len(paramTypes)) {
        addDiag(st, "error", sp, "Type Checking", "Expected " + to_string(Array.len(paramTypes)) + " arguments, but got " + to_string(Array.len(argNodes)));
      }
      let minLen = Array.len(argNodes) < Array.len(paramTypes) ? Array.len(argNodes) : Array.len(paramTypes);
      let mut i = 0;
      while (i < minLen) {
        checkExpr(st, argNodes[i], paramTypes[i], envId);
        i = i + 1;
      }
      let mut j = minLen;
      while (j < Array.len(argNodes)) {
        let _u = synthExpr(st, argNodes[j], envId);
        j = j + 1;
      }
      return ret;
    },
    _ => {
      let ret = freshVar(st, "ret");
      let mut argTypes: TLType[] = [];
      let mut pNames: string[] = [];
      let mut i = 0;
      while (i < Array.len(argNodes)) {
        argTypes.push(synthExpr(st, argNodes[i], envId));
        pNames.push("p" + to_string(i));
        i = i + 1;
      }
      unify(st, fty, TLFun(pNames, argTypes, ret), sp);
      return ret;
    },
  };
}

function checkExpr(st: CheckState, node: AstNode, expected: TLType, envId: number): void {
  if (st.recurDepth > 120) {
    addDiag(st, "error", nodeSpan(node), "Type Checking", "Maximum recursion depth exceeded during type checking.");
    return;
  }
  st.recurDepth = st.recurDepth + 1;
  let exp = pruneType(st, expected);
  let sp = nodeSpan(node);

  let handled = match (node) {
    EHole(hname, _s) => {
      let label = hname == "_" ? "_" : (hname != "" ? ("?" + hname) : "?");
      addDiag(st, "error", sp, "Type Hole", "Found typed hole '" + label + "' expecting type '" + typeToString(resolveDeep(st, exp, 0)) + "'.");
      true
    },
    ELambda(tps, params, hasRet, retArr, body, _s) => match (exp) {
      TLFun(_epn, eParamTypes, eRet) => {
        let lEnvId = allocEnv(st, envId, st.envs[envId].filePath, false);
        let tvMap = Map.new();
        let mut ti = 0;
        while (ti < Array.len(tps)) {
          let _set = Map.set(tvMap, tps[ti], freshVar(st, tps[ti]));
          ti = ti + 1;
        }
        let mut i = 0;
        while (i < Array.len(params)) {
          let p = params[i];
          let pTy = p.hasType
            ? astToTLType(st, p.ty, envId, tvMap, 0)
            : (i < Array.len(eParamTypes) ? eParamTypes[i] : freshVar(st, p.name));
          if (p.hasType && i < Array.len(eParamTypes)) {
            unify(st, pTy, eParamTypes[i], p.span);
          }
          envSetVar(st, lEnvId, p.name, pTy, [], false);
          i = i + 1;
        }
        let lamRet = hasRet && Array.len(retArr) > 0
          ? astToTLType(st, retArr[0], envId, tvMap, 0)
          : eRet;
        if (hasRet) {
          unify(st, lamRet, eRet, sp);
        }
        st.envs[lEnvId].hasRet = true;
        st.envs[lEnvId].retType = [lamRet];
        checkExpr(st, body, lamRet, lEnvId);
        true
      },
      _ => false,
    },
    EBlock(stmts, hasRes, resArr, _s) => {
      let lEnvId = allocEnv(st, envId, st.envs[envId].filePath, false);
      checkStatements(st, stmts, lEnvId);
      if (hasRes && Array.len(resArr) > 0) {
        checkExpr(st, resArr[0], exp, lEnvId);
      }
      true
    },
    EMatch(scrutinee, arms, hasRest, _s) => {
      let scrutTy = synthExpr(st, scrutinee, envId);
      let mut i = 0;
      while (i < Array.len(arms)) {
        let arm = arms[i];
        let _done = match (arm) {
          NMatchArm(pat, hasGuard, guardArr, body, _asp) => {
            let armEnvId = allocEnv(st, envId, st.envs[envId].filePath, false);
            checkPattern(st, pat, scrutTy, armEnvId);
            if (hasGuard && Array.len(guardArr) > 0) {
              checkExpr(st, guardArr[0], TLPrim("boolean"), armEnvId);
            }
            checkExpr(st, body, exp, armEnvId);
            true
          },
          _ => true,
        };
        i = i + 1;
      }
      checkMatchExhaustive(st, scrutTy, arms, hasRest, envId, sp);
      true
    },
    ESwitch(scrut, cases, _s) => {
      let dTy = synthExpr(st, scrut, envId);
      let mut i = 0;
      while (i < Array.len(cases)) {
        let c = cases[i];
        let _done = match (c) {
          NSwitchCase(isDef, vals, body, csp) => {
            if (!isDef) {
              let mut j = 0;
              while (j < Array.len(vals)) {
                let vt = synthExpr(st, vals[j], envId);
                unify(st, dTy, vt, csp);
                j = j + 1;
              }
            }
            checkExpr(st, body, exp, envId);
            true
          },
          _ => true,
        };
        i = i + 1;
      }
      true
    },
    EIf(cond, thenBr, hasElse, elseArr, _s) => {
      checkExpr(st, cond, TLPrim("boolean"), envId);
      if (hasElse && Array.len(elseArr) > 0) {
        checkExpr(st, thenBr, exp, envId);
        checkExpr(st, elseArr[0], exp, envId);
      } else {
        let _tt = synthExpr(st, thenBr, envId);
        unify(st, TLPrim("void"), exp, sp);
      }
      true
    },
    EReturn(hasVal, valArr, _s) => {
      let curRets = lookupCurrentRet(st, envId);
      let expectedRet = Array.len(curRets) > 0 ? curRets[0] : exp;
      if (hasVal && Array.len(valArr) > 0) {
        checkExpr(st, valArr[0], expectedRet, envId);
      } else {
        unify(st, TLPrim("void"), expectedRet, sp);
      }
      true
    },
    _ => false,
  };

  if (!handled) {
    let syn = synthExpr(st, node, envId);
    unify(st, syn, exp, sp);
  }
  st.recurDepth = st.recurDepth - 1;
}

function synthExpr(st: CheckState, node: AstNode, envId: number): TLType {
  if (st.recurDepth > 120) {
    addDiag(st, "error", nodeSpan(node), "Type Checking", "Maximum recursion depth exceeded during type inference.");
    return TLAny;
  }
  st.recurDepth = st.recurDepth + 1;
  let r = synthExprInner(st, node, envId);
  st.recurDepth = st.recurDepth - 1;
  return r;
}

function synthExprInner(st: CheckState, node: AstNode, envId: number): TLType {
  let sp = nodeSpan(node);

  let res = match (node) {
    ELitNum(_t, _s) => TLPrim("number"),
    ELitStr(_t, _s) => TLPrim("string"),
    ELitBool(_v, _s) => TLPrim("boolean"),
    ELitNull(_s) => TLPrim("void"),
    EErr(_m, _s) => TLAny,
    EBreak(_s) => TLPrim("void"),
    EContinue(_s) => TLPrim("void"),
    EHole(hname, _s) => {
      let label = hname == "_" ? "_" : (hname != "" ? ("?" + hname) : "?");
      let hv = freshVar(st, "hole");
      addDiag(st, "error", sp, "Type Hole", "Found typed hole '" + label + "' expecting type 'any (unconstrained)'.");
      return hv;
    },
    EVar(name, modPath, _s) => {
      if (Array.len(modPath) > 0) {
        let head = modPath[0];
        let mut curModId = lookupModule(st, envId, head);
        if (curModId < 0) {
          if (Map.has(st.stdlibModules, head)) {
            addDiag(st, "error", sp, "Module Import", "'" + head + "' belongs to standard library module '" + head + "', which is not imported.");
            return freshVar(st, name);
          }
          addDiag(st, "error", sp, "Undefined Symbol", "Undefined module '" + head + "'");
          return freshVar(st, name);
        }
        let mut mi = 1;
        while (mi < Array.len(modPath) && curModId >= 0) {
          let seg = modPath[mi];
          if (Map.has(st.envs[curModId].modules, seg)) {
            curModId = Map.get(st.envs[curModId].modules, seg);
          } else {
            curModId = -1;
          }
          mi = mi + 1;
        }
        if (curModId < 0) {
          addDiag(st, "error", sp, "Undefined Symbol", "Module path '" + Array.join(modPath, ".") + "' not found.");
          return freshVar(st, name);
        }
        if (name == "") {
          return freshVar(st, "__field__");
        }
        let me = st.envs[curModId];
        if (me.isStrictModule && !Map.has(me.exports, name)) {
          addDiag(st, "error", sp, "Privacy Violation", "Member '" + name + "' is private in module '" + Array.join(modPath, ".") + "' and is not marked 'export'.");
          return freshVar(st, name);
        }
        if (Map.has(me.vars, name)) {
          let quants: string[] = Map.has(me.quantMap, name) ? Map.get(me.quantMap, name) : [];
          return instantiateScheme(st, Map.get(me.vars, name), quants);
        }
        if (Map.has(me.modules, name)) {
          return moduleEnvToRecord(st, Map.get(me.modules, name));
        }
        addDiag(st, "error", sp, "Undefined Symbol", "Member '" + name + "' not found in module '" + Array.join(modPath, ".") + "'.");
        return freshVar(st, name);
      }

      let found = lookupVarInChain(st, envId, name);
      if (Array.len(found) > 0) {
        return found[0];
      }
      if (Map.has(st.explicitOwners, name)) {
        let owner = Map.get(st.explicitOwners, name);
        addDiag(st, "error", sp, "Module Import", "'" + name + "' belongs to standard library module '" + owner + "', which is not imported.");
        return freshVar(st, name);
      }
      addDiag(st, "error", sp, "Undefined Symbol", "Undefined variable '" + name + "'");
      return freshVar(st, name);
    },
    EUnOp(op, arg, _s) => {
      let sub = synthExpr(st, arg, envId);
      if (op == "-") {
        unify(st, sub, TLPrim("number"), sp);
        return TLPrim("number");
      }
      if (op == "!") {
        unify(st, sub, TLPrim("boolean"), sp);
        return TLPrim("boolean");
      }
      return sub;
    },
    EBinOp(op, lhs, rhs, _s) => {
      let lt = synthExpr(st, lhs, envId);
      let rt = synthExpr(st, rhs, envId);
      if (op == "+" || op == "-" || op == "*" || op == "/" || op == "%") {
        if (op == "+") {
          let lp = pruneType(st, lt);
          let isLeftStr = match (lp) { TLPrim(pn) => pn == "string", _ => false };
          if (isLeftStr) {
            unify(st, rt, TLPrim("string"), sp);
            return TLPrim("string");
          }
        }
        unify(st, lt, TLPrim("number"), sp);
        unify(st, rt, TLPrim("number"), sp);
        return TLPrim("number");
      }
      if (op == "==" || op == "!=") {
        unify(st, lt, rt, sp);
        return TLPrim("boolean");
      }
      if (op == "<" || op == "<=" || op == ">" || op == ">=") {
        unify(st, lt, TLPrim("number"), sp);
        unify(st, rt, TLPrim("number"), sp);
        return TLPrim("boolean");
      }
      if (op == "&&" || op == "||") {
        unify(st, lt, TLPrim("boolean"), sp);
        unify(st, rt, TLPrim("boolean"), sp);
        return TLPrim("boolean");
      }
      return lt;
    },
    EAssign(target, _op, rhs, _s) => {
      let _chk = match (target) {
        EVar(nm, mp, _vs) => {
          if (Array.len(mp) == 0) {
            let mutState = lookupVarIsMut(st, envId, nm);
            if (mutState == 0) {
              addDiag(st, "error", sp, "Immutability Violation", "Cannot assign to immutable variable '" + nm + "'. Variable must be declared with 'let mut " + nm + "' to allow reassignment.");
            }
          }
          true
        },
        EMember(obj, prop, _ms) => {
          let oty = pruneType(st, synthExpr(st, obj, envId));
          let _recChk = match (oty) {
            TLRecord(_rn, fNames, _fTypes, fMuts) => {
              let mut fi = 0;
              while (fi < Array.len(fNames)) {
                if (fNames[fi] == prop && fi < Array.len(fMuts) && !fMuts[fi]) {
                  addDiag(st, "error", sp, "Immutability Violation", "Cannot mutate immutable record field '" + prop + "'. Declare field with 'mut " + prop + "' in record definition.");
                }
                fi = fi + 1;
              }
              true
            },
            _ => true,
          };
          true
        },
        _ => true,
      };
      let tty = synthExpr(st, target, envId);
      checkExpr(st, rhs, tty, envId);
      return TLPrim("void");
    },
    ECall(callee, args, _s) => {
      let cty = synthExpr(st, callee, envId);
      return checkFunCall(st, cty, args, envId, sp);
    },
    EMember(obj, prop, _s) => {
      let oty = pruneType(st, synthExpr(st, obj, envId));
      if (prop == "") {
        return freshVar(st, "__field__");
      }
      return match (oty) {
        TLRecord(_rn, fNames, fTypes, _fMuts) => {
          let mut i = 0;
          while (i < Array.len(fNames)) {
            if (fNames[i] == prop) {
              return fTypes[i];
            }
            i = i + 1;
          }
          addDiag(st, "error", sp, "Undefined Symbol", "Record field '" + prop + "' not found.");
          return freshVar(st, prop);
        },
        _ => freshVar(st, prop),
      };
    },
    EMethodCall(obj, method, args, _s) => {
      let oty = pruneType(st, synthExpr(st, obj, envId));
      let handledRec = match (oty) {
        TLRecord(rn, fNames, fTypes, _fMuts) => {
          let mut i = 0;
          while (i < Array.len(fNames)) {
            if (fNames[i] == method) {
              let mty = pruneType(st, fTypes[i]);
              let resTy = match (mty) {
                TLFun(_pn, pTypes, ret) => {
                  if (rn == "module" || Array.len(pTypes) == Array.len(args)) {
                    return checkFunCall(st, mty, args, envId, sp);
                  }
                  let fullArgs = Array.concat([obj], args);
                  return checkFunCall(st, mty, fullArgs, envId, sp);
                },
                _ => freshVar(st, method),
              };
              return resTy;
            }
            i = i + 1;
          }
          false
        },
        _ => false,
      };
      if (handledRec) {
        return freshVar(st, method);
      }
      // Array / String built-in methods
      let mut j = 0;
      while (j < Array.len(args)) {
        let _at = synthExpr(st, args[j], envId);
        j = j + 1;
      }
      if (method == "push") {
        let _arrChk = match (oty) {
          TLCons(cn, cargs) => {
            if (cn == "Array" && Array.len(cargs) == 1 && Array.len(args) >= 1) {
              checkExpr(st, args[0], cargs[0], envId);
            }
            true
          },
          _ => true,
        };
        return TLPrim("void");
      }
      if (method == "pop") {
        return match (oty) {
          TLCons(cn, cargs) => (cn == "Array" && Array.len(cargs) == 1) ? cargs[0] : freshVar(st, "pop"),
          _ => freshVar(st, "pop"),
        };
      }
      if (method == "join") { return TLPrim("string"); }
      if (method == "trim" || method == "toUpperCase" || method == "toLowerCase" || method == "substring" || method == "replace" || method == "replaceAll" || method == "charAt" || method == "concat") {
        let isArr = match (oty) { TLCons(cn, _ca) => cn == "Array", _ => false };
        return isArr ? oty : TLPrim("string");
      }
      if (method == "slice" || method == "reverse" || method == "sort" || method == "filter") {
        return oty;
      }
      if (method == "split") { return TLCons("Array", [TLPrim("string")]); }
      if (method == "startsWith" || method == "endsWith" || method == "includes" || method == "some" || method == "every") {
        return TLPrim("boolean");
      }
      if (method == "indexOf" || method == "lastIndexOf") {
        return TLPrim("number");
      }
      return freshVar(st, method + "_ret");
    },
    EIndex(obj, idx, _s) => {
      let oty = pruneType(st, synthExpr(st, obj, envId));
      checkExpr(st, idx, TLPrim("number"), envId);
      return match (oty) {
        TLCons(nm, args) => (nm == "Array" && Array.len(args) == 1) ? args[0] : freshVar(st, "elem"),
        TLTuple(elems) => Array.len(elems) > 0 ? elems[0] : freshVar(st, "elem"),
        _ => freshVar(st, "elem"),
      };
    },
    EArray(elems, _s) => {
      if (Array.len(elems) == 0) {
        return TLCons("Array", [freshVar(st, "el")]);
      }
      let firstTy = synthExpr(st, elems[0], envId);
      let mut i = 1;
      while (i < Array.len(elems)) {
        checkExpr(st, elems[i], firstTy, envId);
        i = i + 1;
      }
      return TLCons("Array", [firstTy]);
    },
    ETuple(elems, _s) => {
      let mut out: TLType[] = [];
      let mut i = 0;
      while (i < Array.len(elems)) {
        out.push(synthExpr(st, elems[i], envId));
        i = i + 1;
      }
      return TLTuple(out);
    },
    ERecord(keys, vals, isMuts, methods, hasSpread, spreadArr, _s) => {
      let mut fNames: string[] = [];
      let mut fTypes: TLType[] = [];
      let mut fMuts: boolean[] = [];

      if (hasSpread && Array.len(spreadArr) > 0) {
        let baseTy = pruneType(st, synthExpr(st, spreadArr[0], envId));
        let _spDone = match (baseTy) {
          TLRecord(_rn, bNames, bTypes, bMuts) => {
            let mut bi = 0;
            while (bi < Array.len(bNames)) {
              fNames.push(bNames[bi]);
              fTypes.push(bTypes[bi]);
              fMuts.push(bi < Array.len(bMuts) ? bMuts[bi] : false);
              bi = bi + 1;
            }
            true
          },
          _ => true,
        };
      }

      let mut i = 0;
      while (i < Array.len(keys)) {
        let k = keys[i];
        let vt = synthExpr(st, vals[i], envId);
        let im = i < Array.len(isMuts) ? isMuts[i] : false;
        let mut foundIdx = -1;
        let mut fi = 0;
        while (fi < Array.len(fNames)) {
          if (fNames[fi] == k) {
            foundIdx = fi;
            break;
          }
          fi = fi + 1;
        }
        if (foundIdx >= 0) {
          unify(st, fTypes[foundIdx], vt, sp);
        } else {
          fNames.push(k);
          fTypes.push(vt);
          fMuts.push(im);
        }
        i = i + 1;
      }

      // Methods in record literal
      let recPlaceholder = TLRecord("record", fNames, fTypes, fMuts);
      let mut mi = 0;
      while (mi < Array.len(methods)) {
        let _md = match (methods[mi]) {
          NMethodDef(mname, selfParam, mparams, hasRet, retArr, mbody, _msp) => {
            let mEnvId = allocEnv(st, envId, st.envs[envId].filePath, false);
            envSetVar(st, mEnvId, selfParam, recPlaceholder, [], false);
            let mut pNames: string[] = [selfParam];
            let mut pTypes: TLType[] = [recPlaceholder];
            let mut pi = 0;
            while (pi < Array.len(mparams)) {
              let mp = mparams[pi];
              let pt = mp.hasType ? astToTLType(st, mp.ty, envId, Map.new(), 0) : freshVar(st, mp.name);
              envSetVar(st, mEnvId, mp.name, pt, [], false);
              pNames.push(mp.name);
              pTypes.push(pt);
              pi = pi + 1;
            }
            let rTy = hasRet && Array.len(retArr) > 0
              ? astToTLType(st, retArr[0], envId, Map.new(), 0)
              : TLPrim("void");
            st.envs[mEnvId].hasRet = true;
            st.envs[mEnvId].retType = [rTy];
            checkExpr(st, mbody, rTy, mEnvId);
            fNames.push(mname);
            fTypes.push(TLFun(pNames, pTypes, rTy));
            fMuts.push(false);
            true
          },
          _ => true,
        };
        mi = mi + 1;
      }
      return TLRecord("record", fNames, fTypes, fMuts);
    },
    ELambda(tps, params, hasRet, retArr, body, _s) => {
      let lEnvId = allocEnv(st, envId, st.envs[envId].filePath, false);
      let tvMap = Map.new();
      let mut ti = 0;
      while (ti < Array.len(tps)) {
        let _set = Map.set(tvMap, tps[ti], freshVar(st, tps[ti]));
        ti = ti + 1;
      }
      let mut pNames: string[] = [];
      let mut pTypes: TLType[] = [];
      let mut i = 0;
      while (i < Array.len(params)) {
        let p = params[i];
        let pt = p.hasType ? astToTLType(st, p.ty, envId, tvMap, 0) : freshVar(st, p.name);
        envSetVar(st, lEnvId, p.name, pt, [], false);
        pNames.push(p.name);
        pTypes.push(pt);
        i = i + 1;
      }
      let retVar = hasRet && Array.len(retArr) > 0
        ? astToTLType(st, retArr[0], envId, tvMap, 0)
        : freshVar(st, "ret");
      st.envs[lEnvId].hasRet = true;
      st.envs[lEnvId].retType = [retVar];
      if (hasRet) {
        checkExpr(st, body, retVar, lEnvId);
        TLFun(pNames, pTypes, retVar)
      } else {
        let bodyTy = synthExpr(st, body, lEnvId);
        let resRet = pruneType(st, retVar);
        let isVoidBody = match (bodyTy) { TLPrim(pn) => pn == "void", _ => false };
        let isBoundVar = match (resRet) { TLVar(_id, _nm) => false, _ => true };
        if (isBoundVar && isVoidBody) {
          TLFun(pNames, pTypes, resRet)
        } else {
          unify(st, bodyTy, retVar, sp);
          TLFun(pNames, pTypes, bodyTy)
        }
      }
    },
    EBlock(stmts, hasRes, resArr, _s) => {
      let lEnvId = allocEnv(st, envId, st.envs[envId].filePath, false);
      checkStatements(st, stmts, lEnvId);
      if (hasRes && Array.len(resArr) > 0) {
        return synthExpr(st, resArr[0], lEnvId);
      }
      return TLPrim("void");
    },
    EIf(cond, thenBr, hasElse, elseArr, _s) => {
      checkExpr(st, cond, TLPrim("boolean"), envId);
      if (hasElse && Array.len(elseArr) > 0) {
        let tt = synthExpr(st, thenBr, envId);
        checkExpr(st, elseArr[0], tt, envId);
        return tt;
      }
      let _tt = synthExpr(st, thenBr, envId);
      return TLPrim("void");
    },
    EMatch(scrutinee, arms, hasRest, _s) => {
      let scrutTy = synthExpr(st, scrutinee, envId);
      let resTy = freshVar(st, "match_res");
      let mut i = 0;
      while (i < Array.len(arms)) {
        let arm = arms[i];
        let _armDone = match (arm) {
          NMatchArm(pat, hasGuard, guardArr, body, armSp) => {
            let armEnvId = allocEnv(st, envId, st.envs[envId].filePath, false);
            checkPattern(st, pat, scrutTy, armEnvId);
            if (hasGuard && Array.len(guardArr) > 0) {
              checkExpr(st, guardArr[0], TLPrim("boolean"), armEnvId);
            }
            let armTarget = freshVar(st, "arm_res");
            checkExpr(st, body, armTarget, armEnvId);
            unify(st, armTarget, resTy, armSp);
            true
          },
          _ => true,
        };
        i = i + 1;
      }
      checkMatchExhaustive(st, scrutTy, arms, hasRest, envId, sp);
      return resTy;
    },
    ESwitch(scrut, cases, _s) => {
      let dTy = synthExpr(st, scrut, envId);
      let resTy = freshVar(st, "switch_res");
      let mut hasAny = false;
      let mut i = 0;
      while (i < Array.len(cases)) {
        let _cDone = match (cases[i]) {
          NSwitchCase(isDef, vals, body, csp) => {
            if (!isDef) {
              let mut j = 0;
              while (j < Array.len(vals)) {
                let vt = synthExpr(st, vals[j], envId);
                unify(st, dTy, vt, csp);
                j = j + 1;
              }
            }
            if (!hasAny) {
              let bt = synthExpr(st, body, envId);
              unify(st, resTy, bt, csp);
              hasAny = true;
            } else {
              checkExpr(st, body, resTy, envId);
            }
            true
          },
          _ => true,
        };
        i = i + 1;
      }
      return hasAny ? resTy : TLPrim("void");
    },
    EListComp(el, param, iter, hasCond, condArr, _s) => {
      let iterTy = synthExpr(st, iter, envId);
      let elVar = freshVar(st, param);
      unify(st, iterTy, TLCons("Array", [elVar]), sp);
      let lEnvId = allocEnv(st, envId, st.envs[envId].filePath, false);
      envSetVar(st, lEnvId, param, elVar, [], false);
      if (hasCond && Array.len(condArr) > 0) {
        checkExpr(st, condArr[0], TLPrim("boolean"), lEnvId);
      }
      let outEl = synthExpr(st, el, lEnvId);
      return TLCons("Array", [outEl]);
    },
    ERange(_inc, sExpr, eExpr, _s) => {
      checkExpr(st, sExpr, TLPrim("number"), envId);
      checkExpr(st, eExpr, TLPrim("number"), envId);
      return TLCons("Array", [TLPrim("number")]);
    },
    EFor(hasInit, initArr, hasCond, condArr, hasUpd, updArr, body, _s) => {
      let lEnvId = allocEnv(st, envId, st.envs[envId].filePath, false);
      if (hasInit && Array.len(initArr) > 0) {
        let initN = initArr[0];
        let isLetStmt = match (initN) {
          SLet(_n, _im, _ic, _ie, _ha, _an, _in, _dc, _sp) => true,
          _ => false,
        };
        if (isLetStmt) {
          checkStatement(st, initN, lEnvId);
        } else {
          let _t = synthExpr(st, initN, lEnvId);
        }
      }
      if (hasCond && Array.len(condArr) > 0) {
        checkExpr(st, condArr[0], TLPrim("boolean"), lEnvId);
      }
      if (hasUpd && Array.len(updArr) > 0) {
        let _u = synthExpr(st, updArr[0], lEnvId);
      }
      let _bt = synthExpr(st, body, lEnvId);
      return TLPrim("void");
    },
    EWhile(cond, body, _s) => {
      let lEnvId = allocEnv(st, envId, st.envs[envId].filePath, false);
      checkExpr(st, cond, TLPrim("boolean"), lEnvId);
      let _bt = synthExpr(st, body, lEnvId);
      return TLPrim("void");
    },
    EReturn(hasVal, valArr, _s) => {
      let curRets = lookupCurrentRet(st, envId);
      if (Array.len(curRets) == 0) {
        addDiag(st, "error", sp, "Control Flow", "A 'return' statement can only be used within a function body.");
        return TLPrim("void");
      }
      let expectedRet = curRets[0];
      if (hasVal && Array.len(valArr) > 0) {
        checkExpr(st, valArr[0], expectedRet, envId);
        return expectedRet;
      }
      unify(st, TLPrim("void"), expectedRet, sp);
      return TLPrim("void");
    },
    EDo(hasMonad, monadArr, steps, _s) => {
      let lEnvId = allocEnv(st, envId, st.envs[envId].filePath, false);
      if (hasMonad && Array.len(monadArr) > 0) {
        let _mt = synthExpr(st, monadArr[0], lEnvId);
      }
      let mut lastTy: TLType = TLPrim("void");
      let mut i = 0;
      while (i < Array.len(steps)) {
        let step = steps[i];
        let _sd = match (step) {
          NDoStep(kind, nm, isMut, hasAnnot, annot, patArr, _isPure, expr, _ssp) => {
            if (kind == "do_let") {
              if (hasAnnot && Array.len(annot) > 0) {
                let ann = astToTLType(st, annot[0], lEnvId, Map.new(), 0);
                checkExpr(st, expr, ann, lEnvId);
                envSetVar(st, lEnvId, nm, ann, [], isMut);
              } else {
                let it = synthExpr(st, expr, lEnvId);
                envSetVar(st, lEnvId, nm, it, [], isMut);
              }
            } else if (kind == "do_bind") {
              let mt = pruneType(st, synthExpr(st, expr, lEnvId));
              let innerTy = match (mt) {
                TLCons(_mname, margs) => Array.len(margs) > 0 ? margs[0] : freshVar(st, "bind"),
                _ => freshVar(st, "bind"),
              };
              if (Array.len(patArr) > 0) {
                checkPattern(st, patArr[0], innerTy, lEnvId);
              }
            } else {
              lastTy = synthExpr(st, expr, lEnvId);
            }
            true
          },
          _ => true,
        };
        i = i + 1;
      }
      return lastTy;
    },
    EWhere(body, decls, _s) => {
      let lEnvId = allocEnv(st, envId, st.envs[envId].filePath, false);
      checkStatements(st, decls, lEnvId);
      return synthExpr(st, body, lEnvId);
    },
    _ => TLPrim("void"),
  };

  return res;
}

// ============================================================================
// Import Processing & Top-Level Passes
// ============================================================================

function copyExportsAll(st: CheckState, srcEnvId: number, dstEnvId: number): void {
  let src = st.envs[srcEnvId];
  let expKeys = Map.keys(src.exports);
  let mut i = 0;
  while (i < Array.len(expKeys)) {
    let k = expKeys[i];
    if (Map.has(src.vars, k)) {
      let quants: string[] = Map.has(src.quantMap, k) ? Map.get(src.quantMap, k) : [];
      envSetVar(st, dstEnvId, k, Map.get(src.vars, k), quants, false);
    }
    if (Map.has(src.gadts, k)) {
      let gd: GadtInfo = Map.get(src.gadts, k);
      let _sg = Map.set(st.envs[dstEnvId].gadts, k, gd);
      let mut vi = 0;
      while (vi < Array.len(gd.variants)) {
        let cname = gd.variants[vi].name;
        if (Map.has(src.ctorInfos, cname)) {
          let _sc = Map.set(st.envs[dstEnvId].ctorInfos, cname, Map.get(src.ctorInfos, cname));
        }
        if (Map.has(src.vars, cname)) {
          let cq: string[] = Map.has(src.quantMap, cname) ? Map.get(src.quantMap, cname) : [];
          envSetVar(st, dstEnvId, cname, Map.get(src.vars, cname), cq, false);
        }
        vi = vi + 1;
      }
    }
    if (Map.has(src.ctorInfos, k)) {
      let _sc = Map.set(st.envs[dstEnvId].ctorInfos, k, Map.get(src.ctorInfos, k));
    }
    if (Map.has(src.typeAliases, k)) {
      let _sa = Map.set(st.envs[dstEnvId].typeAliases, k, Map.get(src.typeAliases, k));
    }
    if (Map.has(src.modules, k)) {
      let _sm = Map.set(st.envs[dstEnvId].modules, k, Map.get(src.modules, k));
    }
    i = i + 1;
  }
}

function resolveFileModule(st: CheckState, pathStr: string, sp: AstSpan): number {
  let canon = resolveImportFilePath(st.envs[0].filePath, pathStr);
  if (Map.has(st.loadedFiles, canon)) {
    return Map.get(st.loadedFiles, canon);
  }
  if (Map.has(st.loadingFiles, canon)) {
    addDiag(st, "error", sp, "Module Resolution", "Circular module import involving '" + canon + "'.");
    return -1;
  }
  if (!FS.exists(canon)) {
    addDiag(st, "error", sp, "Module Resolution", "Module file '" + pathStr + "' (" + canon + ") not found.");
    return -1;
  }
  let _sload = Map.set(st.loadingFiles, canon, true);
  let src = FS.readFile(canon);
  let lexRes = tokenizeSource(src);
  let mut li = 0;
  while (li < Array.len(lexRes.diags)) {
    let mut d = st.diags;
    d.push(lexRes.diags[li]);
    st.diags = d;
    li = li + 1;
  }
  let parseRes = parseTokens(lexRes.tokens);
  let mut pi = 0;
  while (pi < Array.len(parseRes.diags)) {
    let mut d = st.diags;
    d.push(parseRes.diags[pi]);
    st.diags = d;
    pi = pi + 1;
  }

  let modEnvId = allocEnv(st, 0, canon, true);
  let _scache = Map.set(st.loadedFiles, canon, modEnvId);
  checkStatements(st, parseRes.program.statements, modEnvId);
  let mut imps = st.importedModules;
  imps.push({ filePath: canon, program: parseRes.program });
  st.importedModules = imps;
  let _done = Map.delete(st.loadingFiles, canon);
  return modEnvId;
}

function processImportStmt(st: CheckState, stmt: AstNode, envId: number): void {
  let _d = match (stmt) {
    SImport(pathParts, alias, isSelective, specs, specAliases, isWildcard, _isExp, sp) => {
      if (Array.len(pathParts) == 0) {
        return;
      }
      let head = pathParts[0];
      let mut targetEnvId = -1;

      if (isRelativePathSpec(head)) {
        let curFile = st.envs[envId].filePath;
        let resolvedPath = resolveImportFilePath(curFile != "" ? curFile : ".", head);
        if (Map.has(st.loadedFiles, resolvedPath)) {
          targetEnvId = Map.get(st.loadedFiles, resolvedPath);
        } else {
          // Resolve relative to importing module's directory
          let savedRootPath = st.envs[0].filePath;
          st.envs[0].filePath = curFile != "" ? curFile : savedRootPath;
          targetEnvId = resolveFileModule(st, head, sp);
          st.envs[0].filePath = savedRootPath;
        }
      } else {
        targetEnvId = lookupModule(st, envId, head);
        if (targetEnvId < 0 && Map.has(st.stdlibModules, head)) {
          targetEnvId = Map.get(st.stdlibModules, head);
        }
        let mut pi = 1;
        while (pi < Array.len(pathParts) && targetEnvId >= 0) {
          let seg = pathParts[pi];
          let ce = st.envs[targetEnvId];
          if (Map.has(ce.modules, seg)) {
            if (ce.isStrictModule && !Map.has(ce.exports, seg)) {
              addDiag(st, "error", sp, "Module Resolution", "Privacy error: Submodule '" + seg + "' is private and is not marked 'export'.");
              return;
            }
            targetEnvId = Map.get(ce.modules, seg);
          } else {
            targetEnvId = -1;
          }
          pi = pi + 1;
        }
      }

      if (targetEnvId < 0) {
        addDiag(st, "error", sp, "Undefined Symbol", "Module '" + Array.join(pathParts, ".") + "' not found.");
        return;
      }

      if (alias != "") {
        let _sm = Map.set(st.envs[envId].modules, alias, targetEnvId);
        return;
      }

      if (isSelective) {
        if (isWildcard) {
          copyExportsAll(st, targetEnvId, envId);
          return;
        }
        let src = st.envs[targetEnvId];
        let mut si = 0;
        while (si < Array.len(specs)) {
          let impName = specs[si];
          let targetName = (si < Array.len(specAliases) && specAliases[si] != "") ? specAliases[si] : impName;
          let isStrict = src.isStrictModule;
          let isExp = Map.has(src.exports, impName);
          if (isStrict && !isExp) {
            if (Map.has(src.declaredNames, impName) || Map.has(src.vars, impName) || Map.has(src.gadts, impName) || Map.has(src.typeAliases, impName) || Map.has(src.modules, impName)) {
              addDiag(st, "error", sp, "Privacy Violation", "Privacy error: '" + impName + "' is private in module '" + Array.join(pathParts, ".") + "' and is not marked 'export'.");
              si = si + 1;
              continue;
            }
          }
          let mut found = false;
          if (!isStrict || isExp) {
            if (Map.has(src.vars, impName)) {
              let cq: string[] = Map.has(src.quantMap, impName) ? Map.get(src.quantMap, impName) : [];
              envSetVar(st, envId, targetName, Map.get(src.vars, impName), cq, false);
              found = true;
            }
            if (Map.has(src.gadts, impName)) {
              let gd: GadtInfo = Map.get(src.gadts, impName);
              let _sg = Map.set(st.envs[envId].gadts, targetName, gd);
              let mut vi = 0;
              while (vi < Array.len(gd.variants)) {
                let cname = gd.variants[vi].name;
                if (Map.has(src.ctorInfos, cname)) {
                  let _sc = Map.set(st.envs[envId].ctorInfos, cname, Map.get(src.ctorInfos, cname));
                }
                if (Map.has(src.vars, cname)) {
                  let cq: string[] = Map.has(src.quantMap, cname) ? Map.get(src.quantMap, cname) : [];
                  envSetVar(st, envId, cname, Map.get(src.vars, cname), cq, false);
                }
                vi = vi + 1;
              }
              found = true;
            }
            if (Map.has(src.ctorInfos, impName)) {
              let _sc = Map.set(st.envs[envId].ctorInfos, targetName, Map.get(src.ctorInfos, impName));
              found = true;
            }
            if (Map.has(src.typeAliases, impName)) {
              let _sa = Map.set(st.envs[envId].typeAliases, targetName, Map.get(src.typeAliases, impName));
              found = true;
            }
            if (Map.has(src.modules, impName)) {
              let _sm = Map.set(st.envs[envId].modules, targetName, Map.get(src.modules, impName));
              found = true;
            }
          }
          if (!found) {
            addDiag(st, "error", sp, "Undefined Symbol", "Export '" + impName + "' not found in module '" + Array.join(pathParts, ".") + "'.");
          }
          si = si + 1;
        }
        return;
      }

      // Simple import Mod -> bind Mod in env
      let bindName = head;
      let _sm = Map.set(st.envs[envId].modules, bindName, targetEnvId);
      true
    },
    _ => true,
  };
}

function hoistTypeDecl(st: CheckState, stmt: AstNode, envId: number): void {
  let _d = match (stmt) {
    STypeAlias(name, isExported, typeParams, target, _doc, _sp) => {
      let _sa = Map.set(st.envs[envId].typeAliases, name, { typeParams: typeParams, target: target });
      let _sd = Map.set(st.envs[envId].declaredNames, name, true);
      if (isExported) {
        let _se = Map.set(st.envs[envId].exports, name, true);
      }
      true
    },
    SGadt(name, isExported, typeParams, variants, _doc, _sp) => {
      let _sg = Map.set(st.envs[envId].gadts, name, { name: name, typeParams: typeParams, variants: variants });
      let _sd = Map.set(st.envs[envId].declaredNames, name, true);
      if (isExported) {
        let _se = Map.set(st.envs[envId].exports, name, true);
      }
      let mut vi = 0;
      while (vi < Array.len(variants)) {
        let v = variants[vi];
        let meta: CtorMeta = {
          ctorName: v.name,
          adtName: name,
          tagIndex: vi,
          arity: Array.len(v.paramNames),
          variant: v,
          adtTypeParams: typeParams,
        };
        let _sc = Map.set(st.envs[envId].ctorInfos, v.name, meta);
        let _st1 = Map.set(st.allCtorTags, v.name, vi);
        let _st2 = Map.set(st.allCtorArities, v.name, Array.len(v.paramNames));
        let _st3 = Map.set(st.allCtorAdt, v.name, name);

        let tvMap = Map.new();
        let mut allQuants: string[] = [];
        let mut tpi = 0;
        while (tpi < Array.len(typeParams)) {
          let tpn = typeParams[tpi];
          allQuants.push(tpn);
          let _stv = Map.set(tvMap, tpn, TLVar(0, tpn));
          tpi = tpi + 1;
        }
        let mut cti = 0;
        while (cti < Array.len(v.typeParams)) {
          let ctn = v.typeParams[cti];
          allQuants.push(ctn);
          let _stv = Map.set(tvMap, ctn, TLVar(0, ctn));
          cti = cti + 1;
        }
        let mut pTypes: TLType[] = [];
        let mut pi = 0;
        while (pi < Array.len(v.paramTypes)) {
          pTypes.push(astToTLType(st, v.paramTypes[pi], envId, tvMap, 0));
          pi = pi + 1;
        }
        let retTy = v.hasExplicitReturn
          ? astToTLType(st, v.returnType, envId, tvMap, 0)
          : {
              let mut args: TLType[] = [];
              let mut ai = 0;
              while (ai < Array.len(typeParams)) {
                args.push(TLVar(0, typeParams[ai]));
                ai = ai + 1;
              }
              TLCons(name, args)
            };
        let ctorTy = Array.len(pTypes) == 0 ? retTy : TLFun(v.paramNames, pTypes, retTy);
        envSetVar(st, envId, v.name, ctorTy, allQuants, false);
        if (isExported) {
          let _se2 = Map.set(st.envs[envId].exports, v.name, true);
        }
        vi = vi + 1;
      }
      true
    },
    _ => true,
  };
}

function hoistFnSig(st: CheckState, stmt: AstNode, envId: number): void {
  let _d = match (stmt) {
    SFn(name, isExported, _isPure, typeParams, params, retInferred, retArr, _body, _where, _doc, _sp) => {
      let tvMap = Map.new();
      let mut tpi = 0;
      while (tpi < Array.len(typeParams)) {
        let _stv = Map.set(tvMap, typeParams[tpi], TLVar(0, typeParams[tpi]));
        tpi = tpi + 1;
      }
      let mut pNames: string[] = [];
      let mut pTypes: TLType[] = [];
      let mut pi = 0;
      while (pi < Array.len(params)) {
        pNames.push(params[pi].name);
        pTypes.push(astToTLType(st, params[pi].ty, envId, tvMap, 0));
        pi = pi + 1;
      }
      let retTy = retInferred || Array.len(retArr) == 0
        ? freshVar(st, "fn_ret_" + name)
        : astToTLType(st, retArr[0], envId, tvMap, 0);
      let fnTy = TLFun(pNames, pTypes, retTy);
      envSetVar(st, envId, name, fnTy, typeParams, false);
      if (isExported) {
        let _se = Map.set(st.envs[envId].exports, name, true);
      }
      true
    },
    SExternFn(name, _mn, _js, typeParams, params, hasRet, retArr, isExported, _doc, _sp) => {
      let tvMap = Map.new();
      let mut tpi = 0;
      while (tpi < Array.len(typeParams)) {
        let _stv = Map.set(tvMap, typeParams[tpi], TLVar(0, typeParams[tpi]));
        tpi = tpi + 1;
      }
      let mut pNames: string[] = [];
      let mut pTypes: TLType[] = [];
      let mut pi = 0;
      while (pi < Array.len(params)) {
        pNames.push(params[pi].name);
        pTypes.push(astToTLType(st, params[pi].ty, envId, tvMap, 0));
        pi = pi + 1;
      }
      let retTy = hasRet && Array.len(retArr) > 0
        ? astToTLType(st, retArr[0], envId, tvMap, 0)
        : TLPrim("void");
      envSetVar(st, envId, name, TLFun(pNames, pTypes, retTy), typeParams, false);
      if (isExported) {
        let _se = Map.set(st.envs[envId].exports, name, true);
      }
      true
    },
    SExternVal(name, _mn, _js, annot, isExported, _doc, _sp) => {
      let vt = astToTLType(st, annot, envId, Map.new(), 0);
      envSetVar(st, envId, name, vt, [], false);
      if (isExported) {
        let _se = Map.set(st.envs[envId].exports, name, true);
      }
      true
    },
    SExternModule(modName, body, isExported, _doc, _sp) => {
      let mEnvId = allocEnv(st, envId, "", false);
      st.envs[mEnvId].isStrictModule = false;
      let mut bi = 0;
      while (bi < Array.len(body)) {
        hoistFnSig(st, body[bi], mEnvId);
        bi = bi + 1;
      }
      let _sm = Map.set(st.envs[envId].modules, modName, mEnvId);
      envSetVar(st, envId, modName, moduleEnvToRecord(st, mEnvId), [], false);
      if (isExported) {
        let _se = Map.set(st.envs[envId].exports, modName, true);
      }
      true
    },
    _ => true,
  };
}

function checkStatement(st: CheckState, stmt: AstNode, envId: number): void {
  let _done = match (stmt) {
    SEmpty(_sp) => true,
    STypeAlias(_n, _ie, _tp, _t, _d, _sp) => true,
    SGadt(_n, _ie, _tp, _v, _d, _sp) => true,
    SExternFn(_n, _mn, _js, _tp, _ps, _hr, _r, _ie, _d, _sp) => true,
    SExternType(_n, _tp, _t, _ie, _d, _sp) => true,
    SExternVal(_n, _mn, _js, _an, _ie, _d, _sp) => true,
    SExternModule(_mn, _b, _ie, _d, _sp) => true,
    SImport(_pp, _al, _is, _sp2, _sa, _iw, _ie, _sp) => {
      processImportStmt(st, stmt, envId);
      true
    },
    SModule(name, isExported, body, _doc, _sp) => {
      let mEnvId = allocEnv(st, envId, st.envs[envId].filePath, true);
      checkStatements(st, body, mEnvId);
      let _sm = Map.set(st.envs[envId].modules, name, mEnvId);
      let _sd = Map.set(st.envs[envId].declaredNames, name, true);
      if (isExported) {
        let _se = Map.set(st.envs[envId].exports, name, true);
      }
      true
    },
    SLet(name, isMut, _isConst, isExported, hasAnnot, annotArr, init, _doc, sp) => {
      if (hasAnnot && Array.len(annotArr) > 0) {
        let targetTy = astToTLType(st, annotArr[0], envId, Map.new(), 0);
        checkExpr(st, init, targetTy, envId);
        envSetVar(st, envId, name, targetTy, [], isMut);
      } else {
        let infTy = synthExpr(st, init, envId);
        envSetVar(st, envId, name, infTy, [], isMut);
      }
      if (isExported) {
        let _se = Map.set(st.envs[envId].exports, name, true);
      }
      let _spRef = sp;
      true
    },
    SFn(name, isExported, _isPure, typeParams, params, retInferred, retArr, body, whereDecls, _doc, sp) => {
      let lEnvId = allocEnv(st, envId, st.envs[envId].filePath, false);
      let tvMap = Map.new();
      let mut tpi = 0;
      while (tpi < Array.len(typeParams)) {
        let tpn = typeParams[tpi];
        let _stv = Map.set(tvMap, tpn, freshVar(st, tpn));
        tpi = tpi + 1;
      }
      let mut pNames: string[] = [];
      let mut pTypes: TLType[] = [];
      let mut pi = 0;
      while (pi < Array.len(params)) {
        let p = params[pi];
        let pt = astToTLType(st, p.ty, envId, tvMap, 0);
        envSetVar(st, lEnvId, p.name, pt, [], false);
        pNames.push(p.name);
        pTypes.push(pt);
        pi = pi + 1;
      }
      let retTy = retInferred || Array.len(retArr) == 0
        ? freshVar(st, "ret_" + name)
        : astToTLType(st, retArr[0], envId, tvMap, 0);

      let schemeQuants = Array.len(typeParams) > 0 ? typeParams : [];
      let hoisted = TLFun(pNames, pTypes, retTy);
      // Re-bind with quantified schema on outer env, mono in local env
      let _sv1 = Map.set(st.envs[envId].vars, name, hoisted);
      let _sq1 = Map.set(st.envs[envId].quantMap, name, schemeQuants);
      envSetVar(st, lEnvId, name, hoisted, schemeQuants, false);
      if (isExported) {
        let _se = Map.set(st.envs[envId].exports, name, true);
      }

      st.envs[lEnvId].hasRet = true;
      st.envs[lEnvId].retType = [retTy];

      if (Array.len(whereDecls) > 0) {
        checkStatements(st, whereDecls, lEnvId);
      }

      if (retInferred) {
        let bodyTy = synthExpr(st, body, lEnvId);
        let resRet = pruneType(st, retTy);
        let isVoidBody = match (bodyTy) { TLPrim(pn) => pn == "void", _ => false };
        let isBound = match (resRet) { TLVar(_id, _nm) => false, _ => true };
        if (!(isBound && isVoidBody)) {
          unify(st, bodyTy, retTy, sp);
        }
      } else {
        checkExpr(st, body, retTy, lEnvId);
      }
      true
    },
    SExpr(expr, _sp) => {
      let _t = synthExpr(st, expr, envId);
      true
    },
    _ => true,
  };
}

function checkStatements(st: CheckState, stmts: AstNode[], envId: number): void {
  // Pass 0: non-local imports first
  let localModNames = Map.new();
  let mut mi = 0;
  while (mi < Array.len(stmts)) {
    let _m = match (stmts[mi]) {
      SModule(name, _ie, _b, _d, _sp) => {
        let _s = Map.set(localModNames, name, true);
        true
      },
      _ => true,
    };
    mi = mi + 1;
  }

  let hoistedImports = Map.new();
  let mut ii = 0;
  while (ii < Array.len(stmts)) {
    let _ih = match (stmts[ii]) {
      SImport(pathParts, _al, _is, _sp2, _sa, _iw, _ie, _sp) => {
        if (Array.len(pathParts) > 0 && !Map.has(localModNames, pathParts[0])) {
          processImportStmt(st, stmts[ii], envId);
          let _sh = Map.set(hoistedImports, to_string(ii), true);
        }
        true
      },
      _ => true,
    };
    ii = ii + 1;
  }

  // Pass 1: Hoist type aliases & GADTs
  let mut ti = 0;
  while (ti < Array.len(stmts)) {
    hoistTypeDecl(st, stmts[ti], envId);
    ti = ti + 1;
  }

  // Pass 2: Hoist function & extern signatures
  let mut fi = 0;
  while (fi < Array.len(stmts)) {
    hoistFnSig(st, stmts[fi], envId);
    fi = fi + 1;
  }

  // Pass 3: Check statements in order
  let mut si = 0;
  while (si < Array.len(stmts)) {
    if (!Map.has(hoistedImports, to_string(si))) {
      checkStatement(st, stmts[si], envId);
    }
    si = si + 1;
  }
}

export function checkProgram(prog: AstProgram, entryPath: string): CheckResult {
  let st: CheckState = {
    envs: [],
    subst: Map.new(),
    nextVarId: 100,
    diags: [],
    unifyDepth: 0,
    recurDepth: 0,
    stdlibModules: Map.new(),
    explicitOwners: Map.new(),
    loadedFiles: Map.new(),
    loadingFiles: Map.new(),
    importedModules: [],
    allCtorTags: Map.new(),
    allCtorArities: Map.new(),
    allCtorAdt: Map.new(),
    fnStack: [],
  };
  let rootId = allocEnv(st, -1, entryPath, false);
  let _scache = Map.set(st.loadedFiles, entryPath, rootId);
  initStdlib(st, rootId);
  checkStatements(st, prog.statements, rootId);

  return {
    diags: st.diags,
    ctorTags: st.allCtorTags,
    ctorArities: st.allCtorArities,
    ctorAdt: st.allCtorAdt,
    importedModules: st.importedModules,
    rootVars: st.envs[rootId].vars,
    rootGadts: st.envs[rootId].gadts,
  };
}
