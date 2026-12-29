// ============================================================================
// typelang-native :: Core Tokens, Diagnostics & Structured Type Representation
// ============================================================================
import String;
import Array;

export type Tok = {
  kind: string,
  text: string,
  line: number,
  col: number,
  endLine: number,
  endCol: number,
  docComment: string
};

export type Diag = {
  severity: string,
  line: number,
  col: number,
  endLine: number,
  endCol: number,
  category: string,
  message: string
};

// Structured type representation using an ADT so recursive references keep
// nominal constructor identity across TS Checker and LLVM codegen.
export type TLType =
  | TLPrim(name: string)
  | TLVar(id: number, name: string)
  | TLCons(name: string, args: TLType[])
  | TLFun(paramNames: string[], paramTypes: TLType[], ret: TLType)
  | TLRecord(name: string, fieldNames: string[], fieldTypes: TLType[], fieldMut: boolean[])
  | TLTuple(elems: TLType[])
  | TLAny
  | TLUnknown
  | TLNever;

export function mkDiag(
  severity: string,
  line: number,
  col: number,
  endLine: number,
  endCol: number,
  category: string,
  message: string
): Diag {
  let sl = line > 0 ? line : 1;
  let sc = col > 0 ? col : 1;
  let el = endLine >= sl ? endLine : sl;
  let ec = (el == sl && endCol <= sc) ? (sc + 1) : (endCol > 0 ? endCol : sc + 1);
  return {
    severity: severity,
    line: sl,
    col: sc,
    endLine: el,
    endCol: ec,
    category: category,
    message: message,
  };
}

export function mkPrimType(name: string): TLType {
  return TLPrim(name);
}

export function mkAnyType(): TLType {
  return TLAny;
}

export function mkUnknownType(): TLType {
  return TLUnknown;
}

export function mkNeverType(): TLType {
  return TLNever;
}

export function mkVarType(id: number, name: string): TLType {
  return TLVar(id, name);
}

export function mkConsType(name: string, args: TLType[]): TLType {
  return TLCons(name, args);
}

export function mkArrayType(elem: TLType): TLType {
  return TLCons("Array", [elem]);
}

export function mkTupleType(elems: TLType[]): TLType {
  return TLTuple(elems);
}

export function mkRecordType(
  name: string,
  fieldNames: string[],
  fieldTypes: TLType[],
  fieldMut: boolean[]
): TLType {
  return TLRecord(name, fieldNames, fieldTypes, fieldMut);
}

export function mkFunType(paramNames: string[], paramTypes: TLType[], ret: TLType): TLType {
  return TLFun(paramNames, paramTypes, ret);
}

export function typeToString(t: TLType): string {
  return match (t) {
    TLPrim(name) => name,
    TLVar(id, name) => name != "" ? name : ("t" + to_string(id)),
    TLAny => "any",
    TLUnknown => "unknown",
    TLNever => "never",
    TLCons(name, args) => {
      if (name == "Array" && Array.len(args) == 1) {
        return typeToString(args[0]) + "[]";
      }
      if (Array.len(args) == 0) {
        return name;
      }
      let mut parts: string[] = [];
      let mut i = 0;
      while (i < Array.len(args)) {
        parts.push(typeToString(args[i]));
        i = i + 1;
      }
      return name + "<" + Array.join(parts, ", ") + ">";
    },
    TLTuple(elems) => {
      let mut parts: string[] = [];
      let mut i = 0;
      while (i < Array.len(elems)) {
        parts.push(typeToString(elems[i]));
        i = i + 1;
      }
      return "(" + Array.join(parts, ", ") + ")";
    },
    TLRecord(name, fieldNames, fieldTypes, fieldMut) => {
      if (name != "" && name != "record") {
        return name;
      }
      let mut parts: string[] = [];
      let mut i = 0;
      while (i < Array.len(fieldNames)) {
        let prefix = (i < Array.len(fieldMut) && fieldMut[i]) ? "mut " : "";
        let fty = i < Array.len(fieldTypes) ? typeToString(fieldTypes[i]) : "any";
        parts.push(prefix + fieldNames[i] + ": " + fty);
        i = i + 1;
      }
      return "{ " + Array.join(parts, ", ") + " }";
    },
    TLFun(_pNames, paramTypes, ret) => {
      let mut parts: string[] = [];
      let mut i = 0;
      while (i < Array.len(paramTypes)) {
        parts.push(typeToString(paramTypes[i]));
        i = i + 1;
      }
      return "(" + Array.join(parts, ", ") + ") -> " + typeToString(ret);
    },
  };
}

export function isArrayTLType(t: TLType): boolean {
  return match (t) {
    TLCons(name, args) => name == "Array" && Array.len(args) == 1,
    _ => false,
  };
}

export function isNumberTLType(t: TLType): boolean {
  return match (t) {
    TLPrim(name) => name == "number" || name == "int" || name == "float",
    _ => false,
  };
}

export function escapeJsonStr(s: string): string {
  let n = String.len(s);
  if (n == 0) {
    return "";
  }
  // Quick scan using small chunks to avoid O(n^2) strlen in runtime
  let mut parts: string[] = [];
  let mut offset = 0;
  while (offset < n) {
    let end = offset + 256 < n ? offset + 256 : n;
    let chunk = String.substring(s, offset, end);
    let clen = String.len(chunk);
    let mut segStart = 0;
    let mut i = 0;
    while (i < clen) {
      let ch = char_code(chunk, i);
      if (ch == 92 || ch == 34 || ch == 10 || ch == 13 || ch == 9) {
        if (i > segStart) {
          parts.push(String.substring(chunk, segStart, i));
        }
        if (ch == 92) { parts.push("\\\\"); }
        else if (ch == 34) { parts.push("\\\""); }
        else if (ch == 10) { parts.push("\\n"); }
        else if (ch == 13) { parts.push("\\r"); }
        else { parts.push("\\t"); }
        segStart = i + 1;
      }
      i = i + 1;
    }
    if (segStart < clen) {
      parts.push(String.substring(chunk, segStart, clen));
    }
    offset = end;
  }
  return Array.join(parts, "");
}

export function formatDiagnosticsJson(
  engineId: string,
  filePath: string,
  target: string,
  diags: Diag[],
  irGenerated: boolean,
  tokenCount: number,
  stmtCount: number
): string {
  let mut hasError = false;
  let mut items: string[] = [];
  let mut i = 0;
  while (i < Array.len(diags)) {
    let d = diags[i];
    if (d.severity == "error") {
      hasError = true;
    }
    items.push(
      "{" +
      "\"severity\":\"" + escapeJsonStr(d.severity) + "\"," +
      "\"line\":" + to_string(d.line) + "," +
      "\"col\":" + to_string(d.col) + "," +
      "\"endLine\":" + to_string(d.endLine) + "," +
      "\"endCol\":" + to_string(d.endCol) + "," +
      "\"category\":\"" + escapeJsonStr(d.category) + "\"," +
      "\"message\":\"" + escapeJsonStr(d.message) + "\"" +
      "}"
    );
    i = i + 1;
  }
  return "{" +
    "\"engine\":\"" + escapeJsonStr(engineId) + "\"," +
    "\"file\":\"" + escapeJsonStr(filePath) + "\"," +
    "\"target\":\"" + escapeJsonStr(target) + "\"," +
    "\"ok\":" + (hasError ? "false" : "true") + "," +
    "\"irGenerated\":" + (irGenerated ? "true" : "false") + "," +
    "\"tokens\":" + to_string(tokenCount) + "," +
    "\"statements\":" + to_string(stmtCount) + "," +
    "\"diagnostics\":[" + Array.join(items, ",") + "]" +
    "}";
}
