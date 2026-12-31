// ============================================================================
// TypeLang Incremental Compilation Helpers (Isomorphic, Zero Node Imports)
// Canonical type & module interface hashing, location-independent AST hashing,
// dependency identifier extraction, and per-declaration typecheck cache types.
// ============================================================================

import { Statement, SourceLoc, TypeParam, TypeAST, GADTConstructor, getTypeParamName } from './ast';
import { Type, Kind, kindToString } from './types';
import type { TypeEnv, ScopeSymbol } from './checker';
import { sha256Text } from './sha256';

// ==================== CANONICAL TYPE HASHING ====================

function canonicalizeKind(k?: Kind): string {
  return k ? kindToString(k) : '*';
}

function canonicalizeTypeInner(
  type: Type,
  varIds: Map<number, number>,
  exIds: Map<number, number>,
  active: Set<Type>
): string {
  // Dereference bound type variables
  let curr = type;
  const seenVars = new Set<TVarLike>();
  while (curr.kind === 'var' && curr.instance) {
    if (seenVars.has(curr)) return '<cycle>';
    seenVars.add(curr);
    curr = curr.instance;
  }

  if (active.has(curr)) return '<rec>';
  active.add(curr);

  let out: string;
  switch (curr.kind) {
    case 'prim':
      out = `P:${curr.name}`;
      break;
    case 'var': {
      let norm = varIds.get(curr.id);
      if (norm === undefined) {
        norm = varIds.size;
        varIds.set(curr.id, norm);
      }
      const k = canonicalizeKind(curr.typeKind);
      out = `V:${norm}:${curr.name ?? ''}:${k}`;
      break;
    }
    case 'existential': {
      let norm = exIds.get(curr.id);
      if (norm === undefined) {
        norm = exIds.size;
        exIds.set(curr.id, norm);
      }
      out = `E:${norm}:${curr.name}`;
      break;
    }
    case 'poly': {
      const qs = curr.quantifiers.map(q => {
        const k = curr.quantifierKinds?.get(q);
        return `${q}:${canonicalizeKind(k)}`;
      });
      out = `Q<${qs.join(',')}>(${canonicalizeTypeInner(curr.type, varIds, exIds, active)})`;
      break;
    }
    case 'fun': {
      const ps = curr.params.map(
        p => `${p.name ?? ''}:${canonicalizeTypeInner(p.type, varIds, exIds, active)}`
      );
      out = `F(${ps.join(',')})->${canonicalizeTypeInner(curr.returnType, varIds, exIds, active)}`;
      break;
    }
    case 'rec': {
      const sorted = [...curr.fields].sort((a, b) => a.name.localeCompare(b.name));
      const fs = sorted.map(
        f =>
          `${f.isMut ? 'm' : ''}${f.isOptional ? '?' : ''}${f.name}:${canonicalizeTypeInner(
            f.type,
            varIds,
            exIds,
            active
          )}`
      );
      out = `R${curr.isModule ? 'M' : ''}{${fs.join(',')}}`;
      break;
    }
    case 'tup': {
      const els = curr.elements.map(el => canonicalizeTypeInner(el, varIds, exIds, active));
      out = `T(${els.join(',')})`;
      break;
    }
    case 'cons': {
      const args = curr.args.map(a => canonicalizeTypeInner(a, varIds, exIds, active));
      const k = curr.typeKind ? `:${canonicalizeKind(curr.typeKind)}` : '';
      out = `C:${curr.name}${k}<${args.join(',')}>`;
      break;
    }
    case 'hkt_app': {
      const ctor = canonicalizeTypeInner(curr.constructor, varIds, exIds, active);
      const args = curr.args.map(a => canonicalizeTypeInner(a, varIds, exIds, active));
      out = `H(${ctor})<${args.join(',')}>`;
      break;
    }
    case 'type_lambda': {
      const k = curr.kindSig ? `:${canonicalizeKind(curr.kindSig)}` : '';
      const body = canonicalizeTypeInner(curr.body, varIds, exIds, active);
      out = `L(${curr.params.join(',')})${k}=>${body}`;
      break;
    }
    default:
      out = 'U';
      break;
  }

  active.delete(curr);
  return out;
}

interface TVarLike {
  kind: 'var';
  instance?: Type;
}

/**
 * Produces a deterministic canonical string for a Type, normalizing fresh type variable IDs
 * and sorting record fields while excluding source locations and comments.
 */
export function canonicalizeType(type: Type): string {
  return canonicalizeTypeInner(type, new Map(), new Map(), new Set());
}

// ==================== AST STRUCTURAL HASHING ====================

const IGNORED_AST_KEYS = new Set([
  'loc',
  'endLoc',
  'docComment',
  'leadingComments',
  'trailingComments',
  'comments',
  '_id',
]);

/**
 * Fast, deterministic, zero-allocation 128-bit streaming structural hash
 * for in-memory AST and declaration header fingerprinting.
 * Keeps cryptographic SHA-256 exclusively for cross-file interface & disk cache hashes.
 */
class StreamingHash128 {
  private h1 = 0x811c9dc5;
  private h2 = 0x01000193;
  private h3 = 0x9e3779b9;
  private h4 = 0x85ebca6b;

  public mixInt(v: number): void {
    const x = v | 0;
    this.h1 = Math.imul(this.h1 ^ x, 0x01000193) | 0;
    this.h2 = Math.imul(this.h2 ^ (x + 0x9e3779b9), 0x85ebca6b) | 0;
    this.h3 = Math.imul(this.h3 ^ (x ^ 0xc2b2ae35), 0x27d4eb2f) | 0;
    this.h4 = Math.imul(this.h4 ^ (x + 0x165667b1), 0x1b873593) | 0;
  }

  public mixNumber(n: number): void {
    if (Number.isInteger(n) && n >= -2147483648 && n <= 2147483647) {
      this.mixInt(0x23);
      this.mixInt(n);
    } else {
      this.mixString(String(n));
    }
  }

  public mixString(s: string): void {
    this.mixInt(s.length);
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      this.h1 = Math.imul(this.h1 ^ c, 0x01000193) | 0;
      this.h2 = Math.imul(this.h2 ^ (c + i), 0x85ebca6b) | 0;
      this.h3 = Math.imul(this.h3 ^ (c ^ (i * 31)), 0x27d4eb2f) | 0;
      this.h4 = Math.imul(this.h4 ^ (c + (i << 1)), 0x1b873593) | 0;
    }
    this.mixInt(0xff);
  }

  public digest(): string {
    // Final avalanche mix
    this.h1 = Math.imul(this.h1 ^ (this.h1 >>> 16), 0x85ebca6b) | 0;
    this.h2 = Math.imul(this.h2 ^ (this.h2 >>> 13), 0xc2b2ae35) | 0;
    this.h3 = Math.imul(this.h3 ^ (this.h3 >>> 16), 0x85ebca6b) | 0;
    this.h4 = Math.imul(this.h4 ^ (this.h4 >>> 13), 0xc2b2ae35) | 0;
    return (
      (this.h1 >>> 0).toString(16).padStart(8, '0') +
      (this.h2 >>> 0).toString(16).padStart(8, '0') +
      (this.h3 >>> 0).toString(16).padStart(8, '0') +
      (this.h4 >>> 0).toString(16).padStart(8, '0')
    );
  }
}

function hashAstValueInto(val: unknown, h: StreamingHash128): void {
  if (val === null) {
    h.mixInt(1);
    return;
  }
  const t = typeof val;
  if (t === 'undefined') {
    h.mixInt(2);
    return;
  }
  if (t === 'boolean') {
    h.mixInt(val ? 3 : 4);
    return;
  }
  if (t === 'number') {
    h.mixInt(5);
    h.mixNumber(val as number);
    return;
  }
  if (t === 'string') {
    h.mixInt(6);
    h.mixString(val as string);
    return;
  }
  if (Array.isArray(val)) {
    h.mixInt(7);
    h.mixInt(val.length);
    for (let i = 0; i < val.length; i++) {
      hashAstValueInto(val[i], h);
    }
    return;
  }
  if (t === 'object') {
    const obj = val as Record<string, unknown>;
    h.mixInt(8);
    // Avoid sorting unless needed; iterate keys in deterministic property order if fixed AST shape
    const keys = Object.keys(obj);
    let count = 0;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (IGNORED_AST_KEYS.has(k) || obj[k] === undefined) continue;
      count++;
      h.mixString(k);
      hashAstValueInto(obj[k], h);
    }
    h.mixInt(count);
    return;
  }
  h.mixInt(9);
}

export function hashAstStructural(node: unknown): string {
  const h = new StreamingHash128();
  hashAstValueInto(node, h);
  return h.digest();
}

function serializeTypeParam(tp: TypeParam): string {
  if (typeof tp === 'string') return tp;
  return `${tp.name}|${tp.arity ?? 0}|${tp.kindAnnotation ? hashAstStructural(tp.kindAnnotation) : ''}`;
}

function serializeTypeAST(ast?: TypeAST): string {
  return ast ? hashAstStructural(ast) : '';
}

function serializeGadtConstructor(c: GADTConstructor): string {
  const tps = c.typeParams.map(serializeTypeParam).join(',');
  const ps = c.params.map(p => `${p.name}:${serializeTypeAST(p.type)}`).join(',');
  return `${c.name}<${tps}>(${ps})->${serializeTypeAST(c.returnType)}`;
}

// ==================== MODULE INTERFACE HASHING ====================

/**
 * Computes a deterministic SHA-256 fingerprint of a module's public exported interface.
 * Ignores private declarations, function bodies, comments, docs, and source locations.
 */
export function computeModuleInterfaceHash(exportedEnv: TypeEnv, unwrappedModuleName?: string): string {
  return computeModuleInterfaceHashInner(exportedEnv, unwrappedModuleName, new Set());
}

function computeModuleInterfaceHashInner(
  env: TypeEnv,
  unwrappedModuleName: string | undefined,
  active: Set<TypeEnv>
): string {
  if (active.has(env)) return '<mod-cycle>';
  active.add(env);

  const exportsSorted = Array.from(env.exports).sort();
  const parts: string[] = [];
  parts.push(`MOD:${unwrappedModuleName ?? ''}:${env.isFileModule ? '1' : '0'}`);
  parts.push(`EXP:[${exportsSorted.join(',')}]`);

  for (const name of exportsSorted) {
    if (env.vars.has(name)) {
      const t = env.vars.get(name)!;
      const isMut = env.mutVars.has(name) ? 'mut' : 'imm';
      parts.push(`VAR:${name}:${isMut}:${canonicalizeType(t)}`);
    }
    if (env.typeAliases.has(name)) {
      const alias = env.typeAliases.get(name)!;
      const tps = alias.typeParams.map(serializeTypeParam).join(',');
      parts.push(`ALIAS:${name}<${tps}>=${canonicalizeType(alias.type)}`);
    }
    if (env.gadts.has(name)) {
      const gadt = env.gadts.get(name)!;
      const tps = gadt.typeParams.map(serializeTypeParam).join(',');
      const ctors = gadt.constructors.map(serializeGadtConstructor).join('|');
      parts.push(`GADT:${name}<${tps}>=${ctors}`);
    }
    if (env.modules.has(name)) {
      const sub = env.modules.get(name)!;
      parts.push(`SUB:${name}=${computeModuleInterfaceHashInner(sub, undefined, active)}`);
    }
  }

  active.delete(env);
  return sha256Text(parts.join('\n'));
}

// ==================== DECLARATION CACHING METADATA ====================

export interface CheckerCacheStats {
  declCacheHits: number;
  declCacheMisses: number;
  bulkFallbacks: number;
}

export interface DeclarationCacheEntry {
  key: string;
  name: string;
  kind: 's_function' | 's_let';
  headerHash: string;
  effectiveHeaderHash: string;
  bodyHash: string;
  spanStartLine: number;
  spanLines: number;
  referencedNames: string[];
  /** Snapshot of header hashes for referenced local/env symbols at check time */
  referencedHeaderHashes: Record<string, string>;
  hasDiagnostics: boolean;
  isExported: boolean;
  isMut: boolean;
  /** Resulting bound type in `env.vars` after checking this declaration */
  valueType: Type;
  /** For inferred-return functions, indicates return type was synthesized from body */
  returnTypeInferred?: boolean;
  /** Symbols emitted while checking this declaration (for line-delta relocation) */
  symbols: ScopeSymbol[];
  /** Documentation string stored into `env.docs` */
  doc?: string;
  /** Original declaration source location */
  loc?: SourceLoc;
}

export interface DeclarationCacheTable {
  /** Structural hash of all non-cacheable top-level context (imports, type aliases, GADTs, modules, externs) */
  contextHash: string;
  /** Set of all top-level declaration names in the file */
  topLevelNamesHash: string;
  /** Per-declaration cached entries keyed by declaration key */
  entries: Map<string, DeclarationCacheEntry>;
  /** Effective header hash per top-level declaration name (post-inference) */
  headerHashesByName: Map<string, string>;
}

/**
 * Computes a stable cache key for cacheable top-level declarations (`s_function`, `s_let`).
 */
export function getDeclarationKey(stmt: Statement): string | null {
  if (stmt.kind === 's_function') return `fn:${stmt.name}`;
  if (stmt.kind === 's_let') return `let:${stmt.name}`;
  return null;
}

/**
 * Computes the location-independent header hash for a top-level declaration.
 */
export function hashDeclarationHeader(stmt: Statement): string {
  const h = new StreamingHash128();
  switch (stmt.kind) {
    case 's_function': {
      h.mixString('s_function');
      h.mixString(stmt.name);
      h.mixInt(stmt.isExported ? 1 : 0);
      h.mixInt(stmt.typeParams.length);
      for (const tp of stmt.typeParams) h.mixString(serializeTypeParam(tp));
      h.mixInt(stmt.params.length);
      for (const p of stmt.params) {
        h.mixString(p.name);
        hashAstValueInto(p.type, h);
      }
      if (stmt.returnTypeInferred) {
        h.mixString('<inferred>');
      } else {
        hashAstValueInto(stmt.returnType, h);
      }
      return h.digest();
    }
    case 's_let': {
      h.mixString('s_let');
      h.mixString(stmt.name);
      h.mixInt(stmt.isExported ? 1 : 0);
      h.mixInt(stmt.isMut ? 1 : 0);
      if (stmt.typeAnnotation) {
        hashAstValueInto(stmt.typeAnnotation, h);
      } else {
        h.mixString('<inferred>');
      }
      return h.digest();
    }
    default:
      return hashAstStructural(stmt);
  }
}

/**
 * Computes the location-independent structural hash of a declaration's full AST (excluding comments/locs).
 */
export function hashDeclarationBody(stmt: Statement): string {
  return hashAstStructural(stmt);
}

/**
 * Computes the declaration's line span length so shifted-line cache hits remain column/line exact.
 */
export function getDeclarationSpan(stmt: Statement): { startLine: number; spanLines: number } | null {
  const startLine = stmt.loc?.line;
  if (!startLine) return null;
  let endLine = stmt.loc?.endLine;
  if (stmt.kind === 's_function' && stmt.body?.loc?.endLine) {
    endLine = Math.max(endLine ?? 0, stmt.body.loc.endLine);
  } else if (stmt.kind === 's_let' && stmt.init?.loc?.endLine) {
    endLine = Math.max(endLine ?? 0, stmt.init.loc.endLine);
  }
  const finalEnd = endLine ?? startLine;
  return { startLine, spanLines: Math.max(0, finalEnd - startLine) };
}

/**
 * Collects identifier and type names referenced inside an AST subtree so declaration
 * caching can conservatively invalidate dependents when any referenced header changes.
 */
export function collectReferencedIdentifiers(node: unknown): Set<string> {
  const names = new Set<string>();
  const stack: unknown[] = [node];

  while (stack.length > 0) {
    const curr = stack.pop();
    if (!curr || typeof curr !== 'object') continue;
    if (Array.isArray(curr)) {
      for (let i = 0; i < curr.length; i++) stack.push(curr[i]);
      continue;
    }
    const obj = curr as Record<string, unknown>;
    const kind = obj.kind;
    if (kind === 'e_var' && typeof obj.name === 'string') {
      names.add(obj.name);
    } else if (kind === 'e_ctor' && typeof obj.name === 'string') {
      names.add(obj.name);
    } else if (kind === 'p_ctor' && typeof obj.name === 'string') {
      names.add(obj.name);
    } else if (kind === 'app' && typeof obj.name === 'string') {
      names.add(obj.name);
    } else if (kind === 'e_module_access') {
      if (typeof obj.moduleName === 'string') names.add(obj.moduleName);
      if (typeof obj.member === 'string') names.add(obj.member);
    } else if (kind === 'e_field') {
      const target = obj.target as Record<string, unknown> | undefined;
      if (target && target.kind === 'e_var' && typeof target.name === 'string') {
        names.add(target.name);
      }
    }

    for (const key of Object.keys(obj)) {
      if (IGNORED_AST_KEYS.has(key)) continue;
      const val = obj[key];
      if (val && typeof val === 'object') {
        stack.push(val);
      }
    }
  }

  return names;
}

/**
 * Returns a copy of a ScopeSymbol shifted vertically by `lineDelta` lines.
 */
export function relocateScopeSymbol(sym: ScopeSymbol, lineDelta: number): ScopeSymbol {
  if (lineDelta === 0) return sym;
  const nextLoc = sym.loc
    ? {
        ...sym.loc,
        line: sym.loc.line + lineDelta,
        endLine: sym.loc.endLine !== undefined ? sym.loc.endLine + lineDelta : undefined,
      }
    : undefined;
  const nextScopeRange = sym.scopeRange
    ? {
        ...sym.scopeRange,
        startLine: sym.scopeRange.startLine + lineDelta,
        endLine: sym.scopeRange.endLine + lineDelta,
      }
    : undefined;
  return {
    ...sym,
    loc: nextLoc,
    scopeRange: nextScopeRange,
  };
}
