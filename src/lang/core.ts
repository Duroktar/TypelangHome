// ============================================================================
// TypeLang Core Language (Core IR)
// A minimal, strongly-typed intermediate language (similar to Core Haskell)
// designed for easy lowering, optimization, and target generation (LLVM SSA).
// ============================================================================

export interface CoreRecordFieldType {
  name: string;
  type: CoreType;
}

export type CoreType =
  | { kind: 't_primitive'; name: string }
  | { kind: 't_function'; param: CoreType; returnType: CoreType; params?: CoreType[] }
  | { kind: 't_con'; name: string; args: CoreType[]; recordFields?: CoreRecordFieldType[] }
  | { kind: 't_var'; name: string };

export type CoreExpr =
  | { kind: 'e_var'; name: string; resolvedType?: CoreType }
  | { kind: 'e_lit'; value: number | string | boolean | null }
  | { kind: 'e_lam'; param: string; paramType?: CoreType; returnType?: CoreType; isGroupEnd?: boolean; body: CoreExpr }
  | { kind: 'e_app'; fn: CoreExpr; arg: CoreExpr; isCallEnd?: boolean }
  | { kind: 'e_let'; name: string; val: CoreExpr; varType?: CoreType; isMut?: boolean; isGlobal?: boolean; body: CoreExpr }
  | { kind: 'e_con'; name: string; args: CoreExpr[] }
  | { kind: 'e_case'; scrutinee: CoreExpr; arms: CoreCaseArm[] }
  | { kind: 'e_prim'; op: string; args: CoreExpr[] };

export type CorePatternKind = 'ctor' | 'literal' | 'tuple' | 'record' | 'var' | 'wildcard' | 'as';

export interface CoreRecordFieldPat {
  name: string;
  bindName: string;
  subPattern?: CorePattern;
}

export type CorePattern =
  | { kind: 'wildcard' }
  | { kind: 'var'; name: string }
  | { kind: 'literal'; value: number | string | boolean | null }
  | { kind: 'ctor'; name: string; args: CorePattern[] }
  | { kind: 'tuple'; elements: CorePattern[] }
  | { kind: 'record'; fields: CoreRecordFieldPat[] }
  | { kind: 'as'; name: string; inner: CorePattern };

export interface CoreCaseArm {
  constructorName: string;
  boundVars: string[];
  patternKind?: CorePatternKind;
  patternTree?: CorePattern;
  literalValue?: number | string | boolean | null;
  recordFields?: CoreRecordFieldPat[];
  asName?: string;
  innerPattern?: {
    kind: CorePatternKind;
    constructorName?: string;
    boundVars?: string[];
    literalValue?: number | string | boolean | null;
  };
  guard?: CoreExpr;
  body: CoreExpr;
}

export interface CoreADTConstructorInfo {
  name: string;
  adtName: string;
  tagIndex: number;
  arity: number;
  paramNames: string[];
  paramTypes: CoreType[];
}

export interface CoreDecl {
  name: string;
  type?: CoreType;
  returnType?: CoreType;
  params: { name: string; type?: CoreType }[];
  body: CoreExpr;
}

export interface CoreExternDecl {
  name: string;
  cSymbol: string;
  params: { name: string; type?: CoreType }[];
  returnType?: CoreType;
  moduleName?: string;
}

export interface CoreProgram {
  decls: CoreDecl[];
  externDecls?: CoreExternDecl[];
  mainExpr?: CoreExpr;
  adtConstructors?: Record<string, CoreADTConstructorInfo>;
  globalNames?: string[];
}

/**
 * Pretty printer for Core IR to inspect the desugared core AST
 */
export function coreToString(program: CoreProgram): string {
  const lines: string[] = [];
  lines.push('--- TypeLang Core IR Program ---');
  for (const ext of program.externDecls || []) {
    const paramsStr = ext.params.map(p => `${p.name}`).join(' ');
    const alias = ext.cSymbol !== ext.name ? ` [c:${ext.cSymbol}]` : '';
    lines.push(`extern ${ext.name} ${paramsStr}${alias}`);
  }
  for (const decl of program.decls) {
    const paramsStr = decl.params.map(p => `${p.name}`).join(' ');
    lines.push(`letrec ${decl.name} ${paramsStr} = ${exprToString(decl.body)}`);
  }
  if (program.mainExpr) {
    lines.push(`main = ${exprToString(program.mainExpr)}`);
  }
  return lines.join('\n');
}

function exprToString(expr: CoreExpr): string {
  switch (expr.kind) {
    case 'e_var':
      return expr.name;
    case 'e_lit':
      return typeof expr.value === 'string' ? `"${expr.value}"` : String(expr.value);
    case 'e_lam':
      return `(\\${expr.param} -> ${exprToString(expr.body)})`;
    case 'e_app':
      return `(${exprToString(expr.fn)} ${exprToString(expr.arg)})`;
    case 'e_let':
      return `let ${expr.name} = ${exprToString(expr.val)} in ${exprToString(expr.body)}`;
    case 'e_con':
      return `(${expr.name} ${expr.args.map(exprToString).join(' ')})`;
    case 'e_case':
      return `case ${expr.scrutinee ? exprToString(expr.scrutinee) : '?'} of { ${expr.arms
        .map(a => `${a.constructorName} ${a.boundVars.join(' ')} -> ${exprToString(a.body)}`)
        .join('; ')} }`;
    case 'e_prim':
      return `(${expr.op} ${expr.args.map(exprToString).join(' ')})`;
  }
}
