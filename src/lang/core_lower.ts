// ============================================================================
// TypeLang Core Lowering Pass
// Lowers TypeLang AST (Program) into Core IR (CoreProgram)
// Exhaustively handles all TypeLang declarations, patterns, loops, closures,
// ADTs/GADTs, records & methods, tuples, modules & imports, where-clauses,
// switch fallthrough, and do-notation.
// ============================================================================

import {
  Program,
  Statement,
  Expr,
  Pattern,
  SFunction,
  SGADT,
  SImport,
  TypeAST,
  getTypeParamName,
  desugarDo,
} from './ast';
import {
  CoreProgram,
  CoreDecl,
  CoreExternDecl,
  CoreExpr,
  CoreCaseArm,
  CorePattern,
  CoreType,
  CoreADTConstructorInfo,
} from './core';

import { ALL_STDLIB_MODULE_SET } from './stdlibRegistry';

const STDLIB_MODULES = new Set([
  ...ALL_STDLIB_MODULE_SET,
  'Date',
]);

interface ResolutionEnv {
  modPrefix: string[];
  varAliases: Map<string, string>;
  modAliases: Map<string, string>;
}

interface TopExecItem {
  stmt: Statement;
  resEnv: ResolutionEnv;
}

export class CoreLowerer {
  private adtConstructors: Map<string, CoreADTConstructorInfo> = new Map();
  private adtNames: Set<string> = new Set();
  private typeAliases: Map<string, { params: string[]; def: TypeAST }> = new Map();
  private topLevelFnNames: Set<string> = new Set();
  private moduleNames: Set<string> = new Set();
  private moduleMembers: Map<string, Set<string>> = new Map();
  private globalNames: Set<string> = new Set();

  public lower(program: Program): CoreProgram {
    this.adtConstructors.clear();
    this.adtNames.clear();
    this.typeAliases.clear();
    this.topLevelFnNames.clear();
    this.moduleNames.clear();
    this.moduleMembers.clear();
    this.globalNames.clear();

    // Register standard library ADTs first (user declarations override these)
    this.registerBuiltinADTs();

    // Pass 1: Collect all ADT/GADT constructor definitions, type aliases,
    // module namespaces, module members, global lets & function names
    const collectMetadata = (stmts: Statement[], prefixParts: string[] = []) => {
      const prefix = prefixParts.join('_');
      if (prefix) {
        this.moduleNames.add(prefix);
        if (!this.moduleMembers.has(prefix)) {
          this.moduleMembers.set(prefix, new Set());
        }
      }

      for (const stmt of stmts) {
        if (stmt.kind === 's_gadt') {
          this.adtNames.add(stmt.decl.name);
          this.registerGADT(stmt);
          if (prefix) {
            this.moduleMembers.get(prefix)!.add(stmt.decl.name);
            for (const c of stmt.decl.constructors || []) {
              this.moduleMembers.get(prefix)!.add(c.name);
            }
          }
        } else if (stmt.kind === 's_type_alias') {
          this.typeAliases.set(stmt.decl.name, {
            params: (stmt.decl.typeParams || []).map(tp => getTypeParamName(tp)),
            def: stmt.decl.type,
          });
        } else if (stmt.kind === 's_function') {
          const fullName = prefix ? `${prefix}_${stmt.name}` : stmt.name;
          this.topLevelFnNames.add(fullName);
          if (prefix) {
            this.moduleMembers.get(prefix)!.add(stmt.name);
          }
        } else if (stmt.kind === 's_let') {
          const fullName = prefix ? `${prefix}_${stmt.name}` : stmt.name;
          this.globalNames.add(fullName);
          if (prefix) {
            this.moduleMembers.get(prefix)!.add(stmt.name);
          }
        } else if (stmt.kind === 's_extern_function') {
          const fullName = prefix ? `${prefix}_${stmt.name}` : stmt.name;
          this.topLevelFnNames.add(fullName);
          if (prefix) {
            this.moduleMembers.get(prefix)!.add(stmt.name);
          }
        } else if (stmt.kind === 's_extern_module') {
          const modPrefix = prefix ? `${prefix}_${stmt.name}` : stmt.name;
          this.moduleNames.add(modPrefix);
          if (prefix) {
            this.moduleMembers.get(prefix)!.add(stmt.name);
          }
          if (!this.moduleMembers.has(modPrefix)) {
            this.moduleMembers.set(modPrefix, new Set());
          }
          for (const fn of stmt.functions || []) {
            this.topLevelFnNames.add(`${modPrefix}_${fn.name}`);
            this.moduleMembers.get(modPrefix)!.add(fn.name);
          }
        } else if (stmt.kind === 's_module') {
          if (prefix) {
            this.moduleMembers.get(prefix)!.add(stmt.name);
          }
          collectMetadata(stmt.body, [...prefixParts, stmt.name]);
        }
      }
    };
    collectMetadata(program.statements);

    // Pass 2: Collect top-level function declarations, extern FFI decls & executable statements
    // while tracking lexical module scope and imports
    const decls: CoreDecl[] = [];
    const externDecls: CoreExternDecl[] = [];
    const seenExternNames = new Set<string>();
    const topExecItems: TopExecItem[] = [];

    const rootResEnv: ResolutionEnv = {
      modPrefix: [],
      varAliases: new Map(),
      modAliases: new Map(),
    };

    const collectDeclsAndStmts = (stmts: Statement[], resEnv: ResolutionEnv) => {
      // Pre-apply imports declared in this scope so functions & expressions share them
      const scopeResEnv: ResolutionEnv = {
        modPrefix: [...resEnv.modPrefix],
        varAliases: new Map(resEnv.varAliases),
        modAliases: new Map(resEnv.modAliases),
      };
      for (const stmt of stmts) {
        if (stmt.kind === 's_import') {
          this.applyImport(stmt, scopeResEnv);
        }
      }

      const prefix = scopeResEnv.modPrefix.join('_');
      for (const stmt of stmts) {
        if (stmt.kind === 's_function') {
          const fullName = prefix ? `${prefix}_${stmt.name}` : stmt.name;
          decls.push(this.lowerFunction(stmt, fullName, scopeResEnv));
        } else if (stmt.kind === 's_module') {
          const childResEnv: ResolutionEnv = {
            modPrefix: [...scopeResEnv.modPrefix, stmt.name],
            varAliases: new Map(scopeResEnv.varAliases),
            modAliases: new Map(scopeResEnv.modAliases),
          };
          collectDeclsAndStmts(stmt.body, childResEnv);
        } else if (stmt.kind === 's_extern_function') {
          const fullName = prefix ? `${prefix}_${stmt.name}` : stmt.name;
          if (!seenExternNames.has(fullName)) {
            seenExternNames.add(fullName);
            externDecls.push({
              name: fullName,
              cSymbol: stmt.jsSymbol || stmt.name,
              params: (stmt.params || []).map(p => ({
                name: p.name,
                type: this.lowerTypeAST(p.type),
              })),
              returnType: this.lowerTypeAST(stmt.returnType),
              moduleName: prefix || undefined,
            });
          }
        } else if (stmt.kind === 's_extern_module') {
          const modPrefix = prefix ? `${prefix}_${stmt.name}` : stmt.name;
          for (const fn of stmt.functions || []) {
            const fullName = `${modPrefix}_${fn.name}`;
            if (!seenExternNames.has(fullName)) {
              seenExternNames.add(fullName);
              externDecls.push({
                name: fullName,
                cSymbol: fn.jsSymbol || fn.name,
                params: (fn.params || []).map(p => ({
                  name: p.name,
                  type: this.lowerTypeAST(p.type),
                })),
                returnType: this.lowerTypeAST(fn.returnType),
                moduleName: modPrefix,
              });
            }
          }
        } else if (stmt.kind === 's_let') {
          const flattenedStmt = prefix ? { ...stmt, name: `${prefix}_${stmt.name}` } : stmt;
          topExecItems.push({ stmt: flattenedStmt, resEnv: scopeResEnv });
        } else if (
          stmt.kind !== 's_import' &&
          stmt.kind !== 's_gadt' &&
          stmt.kind !== 's_type_alias' &&
          stmt.kind !== 's_extern_type' &&
          stmt.kind !== 's_extern_value'
        ) {
          topExecItems.push({ stmt, resEnv: scopeResEnv });
        }
      }
    };

    collectDeclsAndStmts(program.statements, rootResEnv);

    let mainExpr: CoreExpr | undefined = undefined;
    if (topExecItems.length > 0) {
      mainExpr = this.lowerTopExecSequence(topExecItems);
    } else {
      const mainFn = decls.find(d => d.name === 'main');
      if (mainFn) {
        mainExpr = { kind: 'e_app', fn: { kind: 'e_var', name: 'main' }, arg: { kind: 'e_lit', value: 0 } };
      }
    }

    const adtRecord: Record<string, CoreADTConstructorInfo> = {};
    for (const [k, v] of this.adtConstructors.entries()) {
      adtRecord[k] = v;
    }

    return {
      decls,
      externDecls: externDecls.length > 0 ? externDecls : undefined,
      mainExpr,
      adtConstructors: adtRecord,
      globalNames: Array.from(this.globalNames),
    };
  }

  private applyImport(stmt: SImport, resEnv: ResolutionEnv): void {
    const resolvedModPrefix = this.resolveModulePath(stmt.modulePath, resEnv);
    if (stmt.specifiers && stmt.specifiers.length > 0) {
      for (const spec of stmt.specifiers) {
        if (spec.isAll) {
          const members = this.moduleMembers.get(resolvedModPrefix);
          if (members) {
            for (const m of members) {
              const qualified = `${resolvedModPrefix}_${m}`;
              if (this.moduleNames.has(qualified)) {
                resEnv.modAliases.set(m, qualified);
              } else if (!this.adtConstructors.has(m)) {
                resEnv.varAliases.set(m, qualified);
              }
            }
          }
        } else {
          const localName = spec.alias || spec.name;
          const qualified = `${resolvedModPrefix}_${spec.name}`;
          if (this.moduleNames.has(qualified)) {
            resEnv.modAliases.set(localName, qualified);
            continue;
          }
          // Keep ADT constructors unmangled unless aliased to a different name or overwritten by a fn
          if (this.adtConstructors.has(spec.name) && !this.topLevelFnNames.has(qualified) && !spec.alias) {
            continue;
          }
          resEnv.varAliases.set(localName, qualified);
        }
      }
      return;
    }
    const aliasName = stmt.alias || stmt.modulePath[stmt.modulePath.length - 1];
    resEnv.modAliases.set(aliasName, resolvedModPrefix);
  }

  private resolveModulePath(parts: string[], resEnv: ResolutionEnv): string {
    if (parts.length === 0) return '';
    const head = parts[0];
    if (resEnv.modAliases.has(head)) {
      const aliasedHead = resEnv.modAliases.get(head)!;
      return parts.length === 1 ? aliasedHead : `${aliasedHead}_${parts.slice(1).join('_')}`;
    }
    // Check nested submodule relative to enclosing module prefixes
    for (let len = resEnv.modPrefix.length; len > 0; len--) {
      const candidate = [...resEnv.modPrefix.slice(0, len), ...parts].join('_');
      if (this.moduleNames.has(candidate)) {
        return candidate;
      }
    }
    return parts.join('_');
  }

  private resolveIdentifier(name: string, scope: Set<string>, resEnv: ResolutionEnv): string {
    if (scope.has(name)) return name;
    // Check enclosing module members from innermost to outermost
    for (let len = resEnv.modPrefix.length; len > 0; len--) {
      const prefix = resEnv.modPrefix.slice(0, len).join('_');
      const members = this.moduleMembers.get(prefix);
      if (members && members.has(name)) {
        return `${prefix}_${name}`;
      }
    }
    if (resEnv.varAliases.has(name)) {
      return resEnv.varAliases.get(name)!;
    }
    return name;
  }

  private isStaticModuleRef(expr: Expr, scope: Set<string>, resEnv: ResolutionEnv): string | null {
    if (expr.kind !== 'e_var') return null;
    if (expr.modulePath && expr.modulePath.length > 0) {
      const prefix = this.resolveModulePath([...expr.modulePath, expr.name], resEnv);
      if (
        STDLIB_MODULES.has(expr.modulePath[0]) ||
        this.moduleNames.has(prefix) ||
        resEnv.modAliases.has(expr.modulePath[0])
      ) {
        return prefix;
      }
      return prefix;
    }
    if (scope.has(expr.name)) return null;
    if (resEnv.modAliases.has(expr.name)) {
      return resEnv.modAliases.get(expr.name)!;
    }
    if (STDLIB_MODULES.has(expr.name)) {
      return expr.name;
    }
    if (this.moduleNames.has(expr.name)) {
      return expr.name;
    }
    // Check relative nested module inside current module prefix
    for (let len = resEnv.modPrefix.length; len > 0; len--) {
      const candidate = [...resEnv.modPrefix.slice(0, len), expr.name].join('_');
      if (this.moduleNames.has(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  private registerBuiltinADTs(): void {
    const builtins: [string, string, number, string[]][] = [
      ['Some', 'Option', 0, ['val']],
      ['None', 'Option', 1, []],
      ['Ok', 'Result', 0, ['val']],
      ['Err', 'Result', 1, ['err']],
      ['Left', 'Either', 0, ['left']],
      ['Right', 'Either', 1, ['right']],
      ['Less', 'Ordering', 0, []],
      ['Equal', 'Ordering', 1, []],
      ['Greater', 'Ordering', 2, []],
      ['Valid', 'Validation', 0, ['val']],
      ['Invalid', 'Validation', 1, ['errs']],
    ];
    for (const [name, adtName, tagIndex, paramNames] of builtins) {
      this.adtConstructors.set(name, {
        name,
        adtName,
        tagIndex,
        arity: paramNames.length,
        paramNames,
        paramTypes: [],
      });
    }
    this.adtNames.add('Option');
    this.adtNames.add('Result');
    this.adtNames.add('Either');
    this.adtNames.add('Ordering');
    this.adtNames.add('Validation');
  }

  private registerGADT(gadt: SGADT): void {
    const ctors = gadt.decl.constructors || [];
    for (let i = 0; i < ctors.length; i++) {
      const c = ctors[i];
      const paramNames = (c.params || []).map(p => p.name);
      const paramTypes = (c.params || []).map(p => this.lowerTypeAST(p.type));
      this.adtConstructors.set(c.name, {
        name: c.name,
        adtName: gadt.decl.name,
        tagIndex: i,
        arity: paramNames.length,
        paramNames,
        paramTypes,
      });
    }
  }

  private substTypeAST(t: TypeAST, subst: Map<string, TypeAST>): TypeAST {
    switch (t.kind) {
      case 'base':
        return subst.get(t.name) ?? t;
      case 'var':
        return subst.get(t.name) ?? t;
      case 'app':
        return {
          ...t,
          args: (t.args || []).map(a => this.substTypeAST(a, subst)),
        };
      case 'fun':
        return {
          ...t,
          params: (t.params || []).map(p => ({ ...p, type: this.substTypeAST(p.type, subst) })),
          returnType: this.substTypeAST(t.returnType, subst),
        };
      case 'tuple':
        return {
          ...t,
          elements: (t.elements || []).map(e => this.substTypeAST(e, subst)),
        };
      case 'record':
        return {
          ...t,
          fields: (t.fields || []).map(f => ({ ...f, type: this.substTypeAST(f.type, subst) })),
        };
      case 'forall':
        return { ...t, type: this.substTypeAST(t.type, subst) };
      default:
        return t;
    }
  }

  private lowerTypeAST(t?: TypeAST, visitedAliases: Set<string> = new Set()): CoreType {
    if (!t) return { kind: 't_var', name: 'any' };
    switch (t.kind) {
      case 'base': {
        if (this.typeAliases.has(t.name) && !visitedAliases.has(t.name)) {
          const alias = this.typeAliases.get(t.name)!;
          const nextVisited = new Set(visitedAliases);
          nextVisited.add(t.name);
          return this.lowerTypeAST(alias.def, nextVisited);
        }
        if (this.adtNames.has(t.name)) {
          return { kind: 't_con', name: t.name, args: [] };
        }
        return { kind: 't_primitive', name: t.name };
      }
      case 'var': {
        if (this.typeAliases.has(t.name) && !visitedAliases.has(t.name)) {
          const alias = this.typeAliases.get(t.name)!;
          const nextVisited = new Set(visitedAliases);
          nextVisited.add(t.name);
          return this.lowerTypeAST(alias.def, nextVisited);
        }
        return { kind: 't_var', name: t.name };
      }
      case 'app': {
        if (this.typeAliases.has(t.name) && !visitedAliases.has(t.name)) {
          const alias = this.typeAliases.get(t.name)!;
          const nextVisited = new Set(visitedAliases);
          nextVisited.add(t.name);
          const subst = new Map<string, TypeAST>();
          alias.params.forEach((pName, idx) => {
            if (t.args && t.args[idx]) subst.set(pName, t.args[idx]);
          });
          const expanded = this.substTypeAST(alias.def, subst);
          return this.lowerTypeAST(expanded, nextVisited);
        }
        return {
          kind: 't_con',
          name: t.name,
          args: (t.args || []).map(a => this.lowerTypeAST(a, visitedAliases)),
        };
      }
      case 'fun': {
        const paramTypes = (t.params || []).map(p => this.lowerTypeAST(p.type, visitedAliases));
        const ret = this.lowerTypeAST(t.returnType, visitedAliases);
        return {
          kind: 't_function',
          param: paramTypes[0] || { kind: 't_primitive', name: 'void' },
          returnType: ret,
          params: paramTypes,
        };
      }
      case 'tuple':
        return {
          kind: 't_con',
          name: 'Tuple',
          args: (t.elements || []).map(e => this.lowerTypeAST(e, visitedAliases)),
        };
      case 'record':
        return {
          kind: 't_con',
          name: 'Record',
          args: [],
          recordFields: (t.fields || []).map(f => ({
            name: f.name,
            type: this.lowerTypeAST(f.type, visitedAliases),
          })),
        };
      case 'forall':
        return this.lowerTypeAST(t.type, visitedAliases);
      default:
        return { kind: 't_var', name: 'any' };
    }
  }

  private lowerFunction(fn: SFunction, fullName: string, resEnv: ResolutionEnv): CoreDecl {
    const params = (fn.params || []).map(p => ({
      name: p.name,
      type: this.lowerTypeAST(p.type),
    }));
    const returnType = fn.returnTypeInferred
      ? { kind: 't_var' as const, name: 'any' }
      : this.lowerTypeAST(fn.returnType);
    const localScope = new Set<string>(params.map(p => p.name));

    let body = fn.body ? this.lowerExpr(fn.body, localScope, resEnv) : { kind: 'e_lit' as const, value: 0 };
    if (fn.whereBindings && fn.whereBindings.length > 0) {
      body = this.wrapWhereBindings(fn.whereBindings, body, localScope, resEnv);
    }

    return {
      name: fullName || fn.name,
      params,
      returnType,
      body,
    };
  }

  private wrapWhereBindings(
    bindings: Statement[],
    innerExpr: CoreExpr,
    scope: Set<string>,
    resEnv: ResolutionEnv
  ): CoreExpr {
    const lets = bindings.filter(b => b.kind === 's_let');
    const fns = bindings.filter(b => b.kind === 's_function');
    const ordered = [...lets, ...fns];
    const nextScope = new Set(scope);
    for (const b of ordered) {
      if (b.kind === 's_let' || b.kind === 's_function') {
        nextScope.add(b.name);
      }
    }

    let current = innerExpr;
    for (let i = ordered.length - 1; i >= 0; i--) {
      const b = ordered[i];
      if (b.kind === 's_let') {
        const val = b.init ? this.lowerExpr(b.init, nextScope, resEnv) : { kind: 'e_lit' as const, value: 0 };
        current = {
          kind: 'e_let',
          name: b.name,
          val,
          varType: b.typeAnnotation ? this.lowerTypeAST(b.typeAnnotation) : undefined,
          isMut: b.isMut,
          body: current,
        };
      } else if (b.kind === 's_function') {
        const fnExpr = this.lowerFunctionAsLambda(b, nextScope, resEnv);
        current = {
          kind: 'e_let',
          name: b.name,
          val: fnExpr,
          body: current,
        };
      }
    }
    return current;
  }

  private lowerFunctionAsLambda(fn: SFunction, scope: Set<string>, resEnv: ResolutionEnv): CoreExpr {
    const innerScope = new Set(scope);
    for (const p of fn.params || []) innerScope.add(p.name);

    let body = fn.body ? this.lowerExpr(fn.body, innerScope, resEnv) : { kind: 'e_lit' as const, value: 0 };
    if (fn.whereBindings && fn.whereBindings.length > 0) {
      body = this.wrapWhereBindings(fn.whereBindings, body, innerScope, resEnv);
    }

    const retType = this.lowerTypeAST(fn.returnType);
    const params = fn.params || [];
    if (params.length === 0) {
      return {
        kind: 'e_lam',
        param: '_unit',
        paramType: { kind: 't_primitive', name: 'void' },
        returnType: retType,
        isGroupEnd: true,
        body,
      };
    }

    let current: CoreExpr = body;
    for (let i = params.length - 1; i >= 0; i--) {
      const p = params[i];
      current = {
        kind: 'e_lam',
        param: p.name,
        paramType: this.lowerTypeAST(p.type),
        returnType: i === params.length - 1 ? retType : undefined,
        ...(i === params.length - 1 ? { isGroupEnd: true } : {}),
        body: current,
      };
    }
    return current;
  }

  private lowerTopExecSequence(items: TopExecItem[]): CoreExpr {
    const emptyScope = new Set<string>();
    let current: CoreExpr = { kind: 'e_lit', value: 0 };

    for (let i = items.length - 1; i >= 0; i--) {
      const { stmt, resEnv } = items[i];
      if (stmt.kind === 's_let') {
        const val = stmt.init ? this.lowerExpr(stmt.init, emptyScope, resEnv) : { kind: 'e_lit' as const, value: 0 };
        current = {
          kind: 'e_let',
          name: stmt.name,
          val,
          varType: stmt.typeAnnotation ? this.lowerTypeAST(stmt.typeAnnotation) : undefined,
          isMut: stmt.isMut,
          isGlobal: true,
          body: current,
        };
      } else if (stmt.kind === 's_expr' && stmt.expr) {
        const exprVal = this.lowerExpr(stmt.expr, emptyScope, resEnv);
        current = { kind: 'e_let', name: `_seq_${i}`, val: exprVal, body: current };
      }
    }

    return current;
  }

  private lowerStatementSequence(
    stmts: Statement[],
    finalResult?: Expr,
    scope: Set<string> = new Set(),
    resEnv: ResolutionEnv = { modPrefix: [], varAliases: new Map(), modAliases: new Map() }
  ): CoreExpr {
    const blockResEnv: ResolutionEnv = {
      modPrefix: [...resEnv.modPrefix],
      varAliases: new Map(resEnv.varAliases),
      modAliases: new Map(resEnv.modAliases),
    };
    const nextScope = new Set(scope);
    for (const s of stmts) {
      if (s.kind === 's_import') {
        this.applyImport(s, blockResEnv);
      } else if (s.kind === 's_let' || s.kind === 's_function') {
        nextScope.add(s.name);
      }
    }

    let current: CoreExpr = finalResult
      ? this.lowerExpr(finalResult, nextScope, blockResEnv)
      : { kind: 'e_lit', value: 0 };

    for (let i = stmts.length - 1; i >= 0; i--) {
      const s = stmts[i];
      if (s.kind === 's_let') {
        const val = s.init ? this.lowerExpr(s.init, nextScope, blockResEnv) : { kind: 'e_lit' as const, value: 0 };
        current = {
          kind: 'e_let',
          name: s.name,
          val,
          varType: s.typeAnnotation ? this.lowerTypeAST(s.typeAnnotation) : undefined,
          isMut: s.isMut,
          body: current,
        };
      } else if (s.kind === 's_function') {
        const fnLam = this.lowerFunctionAsLambda(s, nextScope, blockResEnv);
        current = {
          kind: 'e_let',
          name: s.name,
          val: fnLam,
          body: current,
        };
      } else if (s.kind === 's_expr' && s.expr) {
        const exprVal = this.lowerExpr(s.expr, nextScope, blockResEnv);
        current = { kind: 'e_let', name: `_seq_${i}`, val: exprVal, body: current };
      }
    }

    return current;
  }

  public lowerExpr(
    expr: Expr,
    scope: Set<string> = new Set(),
    resEnv: ResolutionEnv = { modPrefix: [], varAliases: new Map(), modAliases: new Map() }
  ): CoreExpr {
    if (!expr) {
      return { kind: 'e_lit', value: 0 };
    }

    switch (expr.kind) {
      case 'e_literal':
        return { kind: 'e_lit', value: expr.value };

      case 'e_hole':
        return { kind: 'e_lit', value: 0 };

      case 'e_var': {
        if (expr.modulePath && expr.modulePath.length > 0) {
          if (expr.name && this.adtConstructors.has(expr.name) && this.adtConstructors.get(expr.name)!.arity === 0) {
            return { kind: 'e_con', name: expr.name, args: [] };
          }
          const resolvedPrefix = this.resolveModulePath(expr.modulePath, resEnv);
          const qualified = resolvedPrefix ? `${resolvedPrefix}_${expr.name}` : expr.name;
          return { kind: 'e_var', name: qualified };
        }

        const resolvedName = this.resolveIdentifier(expr.name, scope, resEnv);
        if (!scope.has(expr.name) && !this.topLevelFnNames.has(resolvedName) && this.adtConstructors.has(expr.name)) {
          const ctor = this.adtConstructors.get(expr.name)!;
          if (ctor.arity === 0) {
            return { kind: 'e_con', name: expr.name, args: [] };
          }
        }
        return { kind: 'e_var', name: resolvedName };
      }

      case 'e_unary': {
        if (expr.op === '-') {
          return {
            kind: 'e_prim',
            op: 'neg',
            args: [this.lowerExpr(expr.expr, scope, resEnv)],
          };
        }
        return {
          kind: 'e_prim',
          op: '!',
          args: [this.lowerExpr(expr.expr, scope, resEnv)],
        };
      }

      case 'e_binary': {
        const left = this.lowerExpr(expr.left, scope, resEnv);
        const right = this.lowerExpr(expr.right, scope, resEnv);
        return { kind: 'e_prim', op: expr.op, args: [left, right] };
      }

      case 'e_assign': {
        const rhs = this.lowerExpr(expr.value, scope, resEnv);
        const op = expr.op || '=';
        if (expr.target.kind === 'e_var') {
          const targetName =
            expr.target.modulePath && expr.target.modulePath.length > 0
              ? `${this.resolveModulePath(expr.target.modulePath, resEnv)}_${expr.target.name}`
              : this.resolveIdentifier(expr.target.name, scope, resEnv);
          const assignedVal: CoreExpr =
            op !== '='
              ? { kind: 'e_prim', op: op.slice(0, -1), args: [{ kind: 'e_var', name: targetName }, rhs] }
              : rhs;
          return {
            kind: 'e_prim',
            op: 'assign',
            args: [{ kind: 'e_lit', value: targetName }, assignedVal],
          };
        }
        if (expr.target.kind === 'e_index') {
          const arr = this.lowerExpr(expr.target.target, scope, resEnv);
          const idx = this.lowerExpr(expr.target.index, scope, resEnv);
          return {
            kind: 'e_prim',
            op: 'index_assign',
            args: [arr, idx, rhs, { kind: 'e_lit', value: op }],
          };
        }
        if (expr.target.kind === 'e_field_access') {
          const obj = this.lowerExpr(expr.target.object, scope, resEnv);
          return {
            kind: 'e_prim',
            op: 'field_assign',
            args: [obj, { kind: 'e_lit', value: expr.target.field }, rhs, { kind: 'e_lit', value: op }],
          };
        }
        return rhs;
      }

      case 'e_call': {
        const args = (expr.args || []).map(a => this.lowerExpr(a, scope, resEnv));

        // Direct ADT constructor call: Some(x), Lit(n), Cons(h, t), or Option.Some(x)
        if (expr.callee.kind === 'e_var') {
          const ctorCandidate = expr.callee.name;
          const isModuleCtor = Boolean(expr.callee.modulePath && expr.callee.modulePath.length > 0);
          const resolvedName = isModuleCtor
            ? `${this.resolveModulePath(expr.callee.modulePath!, resEnv)}_${ctorCandidate}`
            : this.resolveIdentifier(ctorCandidate, scope, resEnv);
          if (
            this.adtConstructors.has(ctorCandidate) &&
            (isModuleCtor || (!scope.has(ctorCandidate) && !this.topLevelFnNames.has(resolvedName)))
          ) {
            return {
              kind: 'e_con',
              name: ctorCandidate,
              args,
            };
          }
        }

        // Handle e_call(e_field_access(obj, field), args) (e.g., from desugarDo: Option.flatMap(...))
        if (expr.callee.kind === 'e_field_access') {
          const modPrefix = this.isStaticModuleRef(expr.callee.object, scope, resEnv);
          if (modPrefix) {
            const field = expr.callee.field;
            if (this.adtConstructors.has(field) && !this.topLevelFnNames.has(`${modPrefix}_${field}`)) {
              return { kind: 'e_con', name: field, args };
            }
            const qualifiedFn: CoreExpr = { kind: 'e_var', name: `${modPrefix}_${field}` };
            if (args.length === 0) {
              return { kind: 'e_app', fn: qualifiedFn, arg: { kind: 'e_lit', value: null }, isCallEnd: true };
            }
            let app: CoreExpr = qualifiedFn;
            for (let i = 0; i < args.length; i++) {
              app = { kind: 'e_app', fn: app, arg: args[i], ...(i === args.length - 1 ? { isCallEnd: true } : {}) };
            }
            return app;
          }
          const obj = this.lowerExpr(expr.callee.object, scope, resEnv);
          return {
            kind: 'e_prim',
            op: 'method_call',
            args: [obj, { kind: 'e_lit', value: expr.callee.field }, ...args],
          };
        }

        const callee = this.lowerExpr(expr.callee, scope, resEnv);
        if (args.length === 0) {
          return { kind: 'e_app', fn: callee, arg: { kind: 'e_lit', value: null }, isCallEnd: true };
        }
        let app: CoreExpr = callee;
        for (let i = 0; i < args.length; i++) {
          app = { kind: 'e_app', fn: app, arg: args[i], ...(i === args.length - 1 ? { isCallEnd: true } : {}) };
        }
        return app;
      }

      case 'e_method_call': {
        const args = (expr.args || []).map(a => this.lowerExpr(a, scope, resEnv));
        const modPrefix = this.isStaticModuleRef(expr.object, scope, resEnv);
        if (modPrefix) {
          if (this.adtConstructors.has(expr.method) && !this.topLevelFnNames.has(`${modPrefix}_${expr.method}`)) {
            return { kind: 'e_con', name: expr.method, args };
          }
          const qualifiedFn: CoreExpr = { kind: 'e_var', name: `${modPrefix}_${expr.method}` };
          if (args.length === 0) {
            return { kind: 'e_app', fn: qualifiedFn, arg: { kind: 'e_lit', value: null }, isCallEnd: true };
          }
          let app: CoreExpr = qualifiedFn;
          for (let i = 0; i < args.length; i++) {
            app = { kind: 'e_app', fn: app, arg: args[i], ...(i === args.length - 1 ? { isCallEnd: true } : {}) };
          }
          return app;
        }

        // Dynamic member / record method / array or string method call
        const obj = this.lowerExpr(expr.object, scope, resEnv);
        return {
          kind: 'e_prim',
          op: 'method_call',
          args: [obj, { kind: 'e_lit', value: expr.method }, ...args],
        };
      }

      case 'e_field_access': {
        const modPrefix = this.isStaticModuleRef(expr.object, scope, resEnv);
        if (modPrefix) {
          if (
            this.adtConstructors.has(expr.field) &&
            this.adtConstructors.get(expr.field)!.arity === 0 &&
            !this.topLevelFnNames.has(`${modPrefix}_${expr.field}`)
          ) {
            return { kind: 'e_con', name: expr.field, args: [] };
          }
          return { kind: 'e_var', name: `${modPrefix}_${expr.field}` };
        }
        const obj = this.lowerExpr(expr.object, scope, resEnv);
        return {
          kind: 'e_prim',
          op: 'field_get',
          args: [obj, { kind: 'e_lit', value: expr.field }],
        };
      }

      case 'e_index': {
        const target = this.lowerExpr(expr.target, scope, resEnv);
        const idx = this.lowerExpr(expr.index, scope, resEnv);
        return {
          kind: 'e_prim',
          op: 'index',
          args: [target, idx],
        };
      }

      case 'e_record': {
        const fieldExprs: CoreExpr[] = [];
        for (const f of expr.fields) {
          fieldExprs.push({ kind: 'e_lit', value: f.name });
          fieldExprs.push(this.lowerExpr(f.value, scope, resEnv));
        }
        for (const m of expr.methods || []) {
          const mScope = new Set(scope);
          mScope.add(m.selfParam);
          for (const p of m.params || []) mScope.add(p.name);
          const body = m.body ? this.lowerExpr(m.body, mScope, resEnv) : { kind: 'e_lit' as const, value: 0 };
          const retType = this.lowerTypeAST(m.returnType);
          const allParams = [{ name: m.selfParam, type: undefined as TypeAST | undefined }, ...(m.params || [])];
          let lamExpr: CoreExpr = body;
          for (let i = allParams.length - 1; i >= 0; i--) {
            const p = allParams[i];
            lamExpr = {
              kind: 'e_lam',
              param: p.name,
              paramType: p.type ? this.lowerTypeAST(p.type) : { kind: 't_var', name: 'any' },
              returnType: i === allParams.length - 1 ? retType : undefined,
              body: lamExpr,
            };
          }
          fieldExprs.push({ kind: 'e_lit', value: m.name });
          fieldExprs.push({ kind: 'e_prim', op: 'make_method', args: [lamExpr] });
        }
        return {
          kind: 'e_con',
          name: 'Record',
          args: fieldExprs,
        };
      }

      case 'e_record_update': {
        const base = this.lowerExpr(expr.base, scope, resEnv);
        const updateExprs: CoreExpr[] = [base];
        for (const u of expr.updates) {
          updateExprs.push({ kind: 'e_lit', value: u.name });
          updateExprs.push(this.lowerExpr(u.value, scope, resEnv));
        }
        return {
          kind: 'e_prim',
          op: 'record_update',
          args: updateExprs,
        };
      }

      case 'e_tuple': {
        const elems = (expr.elements || []).map(e => this.lowerExpr(e, scope, resEnv));
        return {
          kind: 'e_con',
          name: `Tuple${elems.length}`,
          args: elems,
        };
      }

      case 'e_lambda': {
        const params = expr.params || [];
        const innerScope = new Set(scope);
        for (const p of params) innerScope.add(p.name);
        const body = this.lowerExpr(expr.body, innerScope, resEnv);
        const retType = expr.returnType ? this.lowerTypeAST(expr.returnType) : undefined;

        if (params.length === 0) {
          return {
            kind: 'e_lam',
            param: '_unit',
            paramType: { kind: 't_primitive', name: 'void' },
            returnType: retType,
            isGroupEnd: true,
            body,
          };
        }

        let current: CoreExpr = body;
        for (let i = params.length - 1; i >= 0; i--) {
          const p = params[i];
          current = {
            kind: 'e_lam',
            param: p.name,
            paramType: p.type ? this.lowerTypeAST(p.type) : undefined,
            returnType: i === params.length - 1 ? retType : undefined,
            ...(i === params.length - 1 ? { isGroupEnd: true } : {}),
            body: current,
          };
        }
        return current;
      }

      case 'e_if': {
        const cond = this.lowerExpr(expr.cond, scope, resEnv);
        const thenExpr = this.lowerExpr(expr.thenExpr, scope, resEnv);
        const elseExpr = expr.elseExpr
          ? this.lowerExpr(expr.elseExpr, scope, resEnv)
          : { kind: 'e_lit' as const, value: null };
        return {
          kind: 'e_prim',
          op: 'if',
          args: [cond, thenExpr, elseExpr],
        };
      }

      case 'e_block': {
        return this.lowerStatementSequence(expr.statements || [], expr.result, scope, resEnv);
      }

      case 'e_match': {
        const scrutinee = this.lowerExpr(expr.scrutinee, scope, resEnv);
        const arms: CoreCaseArm[] = (expr.arms || []).map(arm =>
          this.lowerMatchArm(arm.pattern, arm.guard, arm.body, scope, resEnv)
        );
        return { kind: 'e_case', scrutinee, arms };
      }

      case 'e_switch': {
        const disc = this.lowerExpr(expr.discriminant, scope, resEnv);
        const cases = expr.cases || [];
        const switchArgs: CoreExpr[] = [disc, { kind: 'e_lit', value: cases.length }];
        for (const c of cases) {
          const vals = c.values && c.values.length > 0 ? c.values : [c.value];
          switchArgs.push({ kind: 'e_lit', value: vals.length });
          for (const v of vals) {
            switchArgs.push(this.lowerExpr(v, scope, resEnv));
          }
          switchArgs.push(this.lowerExpr(c.body, scope, resEnv));
        }
        const defaultExpr = expr.defaultCase
          ? this.lowerExpr(expr.defaultCase, scope, resEnv)
          : { kind: 'e_lit' as const, value: null };
        switchArgs.push(defaultExpr);
        return {
          kind: 'e_prim',
          op: 'switch',
          args: switchArgs,
        };
      }

      case 'e_for': {
        const loopScope = new Set(scope);
        let initBinder: { name: string; val: CoreExpr; isMut?: boolean; varType?: CoreType } | undefined;
        if (expr.init) {
          if ('kind' in expr.init && expr.init.kind === 's_let') {
            loopScope.add(expr.init.name);
            initBinder = {
              name: expr.init.name,
              val: expr.init.init ? this.lowerExpr(expr.init.init, scope, resEnv) : { kind: 'e_lit', value: 0 },
              isMut: expr.init.isMut,
              varType: expr.init.typeAnnotation ? this.lowerTypeAST(expr.init.typeAnnotation) : undefined,
            };
          } else if ('kind' in expr.init && expr.init.kind === 's_expr') {
            initBinder = { name: '_for_init', val: this.lowerExpr(expr.init.expr, scope, resEnv) };
          } else {
            initBinder = { name: '_for_init', val: this.lowerExpr(expr.init as Expr, scope, resEnv) };
          }
        }

        const condExpr: CoreExpr = expr.cond
          ? this.lowerExpr(expr.cond, loopScope, resEnv)
          : { kind: 'e_lit', value: true };
        const updateExpr: CoreExpr = expr.update
          ? this.lowerExpr(expr.update, loopScope, resEnv)
          : { kind: 'e_lit', value: 0 };
        const bodyExpr = this.lowerExpr(expr.body, loopScope, resEnv);

        const forExpr: CoreExpr = {
          kind: 'e_prim',
          op: 'for',
          args: [condExpr, updateExpr, bodyExpr],
        };

        if (initBinder) {
          return {
            kind: 'e_let',
            name: initBinder.name,
            val: initBinder.val,
            isMut: initBinder.isMut,
            varType: initBinder.varType,
            body: forExpr,
          };
        }
        return forExpr;
      }

      case 'e_while': {
        const cond = this.lowerExpr(expr.cond, scope, resEnv);
        const body = this.lowerExpr(expr.body, scope, resEnv);
        return {
          kind: 'e_prim',
          op: 'while',
          args: [cond, body],
        };
      }

      case 'e_break':
        return { kind: 'e_prim', op: 'break', args: [] };

      case 'e_continue':
        return { kind: 'e_prim', op: 'continue', args: [] };

      case 'e_return': {
        const val = expr.value ? this.lowerExpr(expr.value, scope, resEnv) : { kind: 'e_lit' as const, value: null };
        return { kind: 'e_prim', op: 'return', args: [val] };
      }

      case 'e_list_comp': {
        const iter = this.lowerExpr(expr.iterable, scope, resEnv);
        const innerScope = new Set(scope);
        innerScope.add(expr.param);
        const elem = this.lowerExpr(expr.element, innerScope, resEnv);
        const mapLam: CoreExpr = { kind: 'e_lam', param: expr.param, body: elem };
        if (expr.condition) {
          const cond = this.lowerExpr(expr.condition, innerScope, resEnv);
          const filterLam: CoreExpr = { kind: 'e_lam', param: expr.param, body: cond };
          const filtered: CoreExpr = {
            kind: 'e_app',
            fn: { kind: 'e_app', fn: { kind: 'e_var', name: 'Array_filter' }, arg: filterLam },
            arg: iter,
          };
          return {
            kind: 'e_app',
            fn: { kind: 'e_app', fn: { kind: 'e_var', name: 'Array_map' }, arg: mapLam },
            arg: filtered,
          };
        }
        return {
          kind: 'e_app',
          fn: { kind: 'e_app', fn: { kind: 'e_var', name: 'Array_map' }, arg: mapLam },
          arg: iter,
        };
      }

      case 'e_range': {
        const start = this.lowerExpr(expr.start, scope, resEnv);
        const end = this.lowerExpr(expr.end, scope, resEnv);
        return {
          kind: 'e_prim',
          op: expr.inclusive ? 'range_inclusive' : 'range',
          args: [start, end],
        };
      }

      case 'e_do': {
        const desugared = desugarDo(expr);
        return this.lowerExpr(desugared, scope, resEnv);
      }

      case 'e_where': {
        const loweredInner = this.lowerExpr(expr.expr, scope, resEnv);
        return this.wrapWhereBindings(expr.bindings || [], loweredInner, scope, resEnv);
      }

      default: {
        const _exhaustiveCheck: never = expr;
        void _exhaustiveCheck;
        return { kind: 'e_lit', value: 0 };
      }
    }
  }

  private lowerPattern(p: Pattern): CorePattern {
    switch (p.kind) {
      case 'p_wildcard':
      case 'p_rest':
        return { kind: 'wildcard' };
      case 'p_var':
        return { kind: 'var', name: p.name };
      case 'p_literal':
        return { kind: 'literal', value: p.value };
      case 'p_ctor':
        return {
          kind: 'ctor',
          name: p.name,
          args: (p.args || []).map(a => this.lowerPattern(a)),
        };
      case 'p_tuple':
        return {
          kind: 'tuple',
          elements: (p.elements || []).map(e => this.lowerPattern(e)),
        };
      case 'p_record':
        return {
          kind: 'record',
          fields: (p.fields || []).map(f => ({
            name: f.name,
            bindName: f.pattern?.kind === 'p_var' ? f.pattern.name : f.alias || f.name,
            subPattern: f.pattern ? this.lowerPattern(f.pattern) : undefined,
          })),
        };
      case 'p_as':
        return {
          kind: 'as',
          name: p.name,
          inner: this.lowerPattern(p.pattern),
        };
    }
  }

  private lowerMatchArm(
    pattern: Pattern,
    guard: Expr | undefined,
    bodyExpr: Expr,
    scope: Set<string>,
    resEnv: ResolutionEnv
  ): CoreCaseArm {
    const armScope = new Set(scope);
    const collectPatVars = (p: Pattern, out: string[]) => {
      switch (p.kind) {
        case 'p_var':
          out.push(p.name);
          armScope.add(p.name);
          break;
        case 'p_ctor':
          for (const a of p.args || []) collectPatVars(a, out);
          break;
        case 'p_tuple':
          for (const e of p.elements || []) collectPatVars(e, out);
          break;
        case 'p_record':
          for (const f of p.fields || []) {
            if (f.pattern) collectPatVars(f.pattern, out);
            else {
              const b = f.alias || f.name;
              out.push(b);
              armScope.add(b);
            }
          }
          break;
        case 'p_as':
          out.push(p.name);
          armScope.add(p.name);
          collectPatVars(p.pattern, out);
          break;
        default:
          break;
      }
    };

    const allVars: string[] = [];
    collectPatVars(pattern, allVars);
    const guardWithVars = guard ? this.lowerExpr(guard, armScope, resEnv) : undefined;
    const loweredBody = this.lowerExpr(bodyExpr, armScope, resEnv);
    const patternTree = this.lowerPattern(pattern);

    switch (pattern.kind) {
      case 'p_wildcard':
      case 'p_rest':
        return {
          constructorName: 'default',
          boundVars: [],
          patternKind: 'wildcard',
          patternTree,
          guard: guardWithVars,
          body: loweredBody,
        };

      case 'p_var':
        return {
          constructorName: 'default',
          boundVars: [pattern.name],
          patternKind: 'var',
          patternTree,
          guard: guardWithVars,
          body: loweredBody,
        };

      case 'p_literal':
        return {
          constructorName: `lit_${String(pattern.value)}`,
          boundVars: [],
          patternKind: 'literal',
          patternTree,
          literalValue: pattern.value,
          guard: guardWithVars,
          body: loweredBody,
        };

      case 'p_ctor': {
        const directVars = (pattern.args || []).map((a, idx) => {
          if (a.kind === 'p_var') return a.name;
          if (a.kind === 'p_wildcard') return '_';
          return `_arg${idx}`;
        });
        return {
          constructorName: pattern.name,
          boundVars: directVars,
          patternKind: 'ctor',
          patternTree,
          guard: guardWithVars,
          body: loweredBody,
        };
      }

      case 'p_tuple': {
        const elemVars = (pattern.elements || []).map((el, idx) => {
          if (el.kind === 'p_var') return el.name;
          if (el.kind === 'p_wildcard') return '_';
          return `_t${idx}`;
        });
        return {
          constructorName: `Tuple${elemVars.length}`,
          boundVars: elemVars,
          patternKind: 'tuple',
          patternTree,
          guard: guardWithVars,
          body: loweredBody,
        };
      }

      case 'p_record': {
        const recordFields = (pattern.fields || []).map(f => ({
          name: f.name,
          bindName: f.pattern?.kind === 'p_var' ? f.pattern.name : f.alias || f.name,
        }));
        return {
          constructorName: 'Record',
          boundVars: recordFields.map(f => f.bindName),
          patternKind: 'record',
          patternTree,
          recordFields,
          guard: guardWithVars,
          body: loweredBody,
        };
      }

      case 'p_as': {
        const subVars: string[] = [];
        collectPatVars(pattern.pattern, subVars);
        return {
          constructorName: pattern.pattern.kind === 'p_ctor' ? pattern.pattern.name : 'default',
          boundVars: subVars,
          patternKind: 'as',
          patternTree,
          asName: pattern.name,
          guard: guardWithVars,
          body: loweredBody,
        };
      }
    }
  }
}
