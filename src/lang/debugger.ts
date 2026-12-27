// ============================================================================
// TypeLang Core Debug Engine (Browser-Safe, Zero Node Built-in Imports)
// Manages executable line maps, breakpoint verification & conditions,
// stepping state machine, call stack frames, lazy variable handle tables,
// and live expression evaluation against paused RuntimeEnv frames.
// ============================================================================

import { Lexer } from './lexer';
import { Parser } from './parser';
import { Program, Statement, Expr, SourceLoc } from './ast';
import { Evaluator, RuntimeEnv, DebugHook, formatValue } from './evaluator';

export type DebugStopReason = 'entry' | 'breakpoint' | 'step' | 'pause' | 'exception';
export type DebugStepMode = 'continue' | 'stepIn' | 'next' | 'stepOut';

export interface DebugBreakpointRequest {
  line: number;
  condition?: string;
}

export interface DebugVerifiedBreakpoint {
  id: number;
  file: string;
  line: number;
  requestedLine: number;
  verified: boolean;
  condition?: string;
  message?: string;
}

export interface DebugStackFrameInfo {
  id: number;
  name: string;
  file: string;
  line: number;
  col: number;
}

export interface DebugScopeInfo {
  name: 'Locals' | 'Closure' | 'Module';
  variablesReference: number;
  expensive: boolean;
}

export interface DebugVariableInfo {
  name: string;
  value: string;
  type: string;
  variablesReference: number;
}

export interface DebugEvaluateResult {
  result: string;
  type: string;
  variablesReference: number;
  error?: string;
}

export interface DebugExceptionFilters {
  all: boolean;
  uncaught: boolean;
}

interface InternalFrame {
  id: number;
  name: string;
  file: string;
  line: number;
  col: number;
  env: RuntimeEnv;
  baseEnv: RuntimeEnv;
  depth: number;
}

interface ActiveBreakpoint {
  id: number;
  file: string;
  line: number;
  condition?: string;
  compiledCondition?: Expr;
  conditionError?: string;
}

type VariableSource =
  | { kind: 'env'; env: RuntimeEnv }
  | { kind: 'closure'; envs: RuntimeEnv[] }
  | { kind: 'object'; value: any };

export interface DebugPauseContext {
  reason: DebugStopReason;
  description?: string;
  text?: string;
  exceptionText?: string;
}

export type DebugPauseHandler = (ctx: DebugPauseContext) => void;

export function normalizeDebugPath(p: string): string {
  return (p || '').replace(/\\/g, '/').replace(/\/+/g, '/');
}

/**
 * Collects all executable line numbers per normalized file path from a Program AST
 * so gutter breakpoints can verify cleanly and snap to the nearest runnable line.
 */
export function collectExecutableLines(program: Program, defaultFile: string): Map<string, Set<number>> {
  const byFile = new Map<string, Set<number>>();

  const record = (loc: SourceLoc | undefined, fallbackFile: string) => {
    if (!loc || typeof loc.line !== 'number' || loc.line < 1) return;
    const fp = normalizeDebugPath(loc.file || fallbackFile);
    let set = byFile.get(fp);
    if (!set) {
      set = new Set<number>();
      byFile.set(fp, set);
    }
    set.add(loc.line);
  };

  const visitExpr = (expr: Expr | undefined, fallbackFile: string) => {
    if (!expr) return;
    const f = expr.loc?.file || fallbackFile;
    switch (expr.kind) {
      case 'e_block':
        for (const s of expr.statements) visitStmt(s, f);
        if (expr.result) {
          if (expr.result.kind !== 'e_block') record(expr.result.loc, f);
          visitExpr(expr.result, f);
        }
        break;
      case 'e_if':
        visitExpr(expr.cond, f);
        if (expr.thenExpr.kind !== 'e_block') record(expr.thenExpr.loc, f);
        visitExpr(expr.thenExpr, f);
        if (expr.elseExpr) {
          if (expr.elseExpr.kind !== 'e_block' && expr.elseExpr.kind !== 'e_if') {
            record(expr.elseExpr.loc, f);
          }
          visitExpr(expr.elseExpr, f);
        }
        break;
      case 'e_match':
        visitExpr(expr.scrutinee, f);
        for (const arm of expr.arms) {
          visitExpr(arm.guard, f);
          if (arm.body.kind !== 'e_block') record(arm.body.loc, f);
          visitExpr(arm.body, f);
        }
        break;
      case 'e_switch':
        visitExpr(expr.discriminant, f);
        for (const c of expr.cases) {
          if (c.body.kind !== 'e_block') record(c.body.loc, f);
          visitExpr(c.body, f);
        }
        if (expr.defaultCase) {
          if (expr.defaultCase.kind !== 'e_block') record(expr.defaultCase.loc, f);
          visitExpr(expr.defaultCase, f);
        }
        break;
      case 'e_for':
        record(expr.body.loc, f);
        visitExpr(expr.body, f);
        break;
      case 'e_while':
        record(expr.body.loc, f);
        visitExpr(expr.body, f);
        break;
      case 'e_lambda':
        if (expr.body.kind !== 'e_block') record(expr.body.loc, f);
        visitExpr(expr.body, f);
        break;
      case 'e_where':
        for (const s of expr.bindings) visitStmt(s, f);
        if (expr.expr.kind !== 'e_block') record(expr.expr.loc, f);
        visitExpr(expr.expr, f);
        break;
      case 'e_call':
        visitExpr(expr.callee, f);
        for (const a of expr.args) visitExpr(a, f);
        break;
      case 'e_method_call':
        visitExpr(expr.object, f);
        for (const a of expr.args) visitExpr(a, f);
        break;
      default:
        break;
    }
  };

  const visitStmt = (stmt: Statement, fallbackFile: string) => {
    const f = stmt.loc?.file || fallbackFile;
    if (stmt.kind === 's_module') {
      for (const s of stmt.body) visitStmt(s, f);
      return;
    }
    if (stmt.kind === 's_type_alias' || stmt.kind === 's_extern_type') {
      return;
    }
    record(stmt.loc, f);
    if (stmt.kind === 's_function') {
      if (stmt.whereBindings) {
        for (const w of stmt.whereBindings) visitStmt(w, f);
      }
      if (stmt.body.kind !== 'e_block') record(stmt.body.loc, f);
      visitExpr(stmt.body, f);
    } else if (stmt.kind === 's_let') {
      visitExpr(stmt.init, f);
    } else if (stmt.kind === 's_expr') {
      visitExpr(stmt.expr, f);
    }
  };

  for (const stmt of program.statements) {
    visitStmt(stmt, defaultFile);
  }
  return byFile;
}

export function inferDebugTypeName(val: any): string {
  if (val === null || val === undefined) return 'void';
  if (typeof val === 'boolean') return 'boolean';
  if (typeof val === 'number') return 'number';
  if (typeof val === 'string') return 'string';
  if (typeof val === 'function') return 'function';
  if (Array.isArray(val)) return `Array<${val.length}>`;
  if (typeof val === 'object') {
    if (val.$tag) return String(val.$tag);
    return 'record';
  }
  return typeof val;
}

export function parseDebugExpression(exprText: string): Expr {
  const trimmed = exprText.trim();
  if (!trimmed) {
    throw new Error('Empty expression.');
  }
  const lexer = new Lexer(trimmed);
  const tokens = lexer.tokenize();
  const parser = new Parser(tokens);
  const prog = parser.parseProgram();
  const last = prog.statements[prog.statements.length - 1];
  if (!last) {
    throw new Error('Expression did not produce an AST node.');
  }
  if (last.kind === 's_expr') return last.expr;
  if (last.kind === 's_let') return last.init;
  throw new Error('Watch/condition must be a TypeLang expression.');
}

export class DebugSessionController {
  private readonly entryFile: string;
  private readonly evaluator: Evaluator;
  private readonly rootEnv: RuntimeEnv;
  private readonly executableLines: Map<string, Set<number>>;
  private readonly onPause: DebugPauseHandler;
  private readonly shouldInterrupt?: () => boolean;
  private readonly onStdout?: (chunk: string) => void;

  private breakpoints = new Map<string, Map<number, ActiveBreakpoint>>();
  private nextBpId = 1;
  private exceptionFilters: DebugExceptionFilters = { all: false, uncaught: true };

  private frames: InternalFrame[] = [];
  private nextFrameId = 1;
  private varHandles = new Map<number, VariableSource>();
  private nextVarRef = 1;

  private stepMode: DebugStepMode = 'continue';
  private stepTargetDepth = 0;
  private stopOnEntry = false;
  private stoppedOnceOnEntry = false;
  private lastStopKey = '';
  private lastExceptionText: string | undefined;
  private paused = false;

  constructor(options: {
    program: Program;
    entryFile: string;
    evaluator: Evaluator;
    rootEnv: RuntimeEnv;
    stopOnEntry?: boolean;
    onPause: DebugPauseHandler;
    shouldInterrupt?: () => boolean;
    onStdout?: (chunk: string) => void;
  }) {
    this.entryFile = normalizeDebugPath(options.entryFile);
    this.evaluator = options.evaluator;
    this.rootEnv = options.rootEnv;
    this.stopOnEntry = Boolean(options.stopOnEntry);
    this.onPause = options.onPause;
    this.shouldInterrupt = options.shouldInterrupt;
    this.onStdout = options.onStdout;
    this.executableLines = collectExecutableLines(options.program, this.entryFile);

    // Seed top-level frame representing the entry module
    this.frames = [
      {
        id: this.nextFrameId++,
        name: '<module>',
        file: this.entryFile,
        line: 1,
        col: 1,
        env: options.rootEnv,
        baseEnv: options.rootEnv,
        depth: 0,
      },
    ];
  }

  public createHook(): DebugHook {
    return {
      onStatement: (stmt, env) => this.handleStopCandidate(stmt.loc, env, stmt.kind === 's_import'),
      onStepExpr: (expr, env) => this.handleStopCandidate(expr.loc, env, false),
      onEnterFrame: (name, loc, env, callSiteLoc) => {
        if (callSiteLoc && this.frames.length > 0) {
          const caller = this.frames[this.frames.length - 1];
          caller.file = normalizeDebugPath(callSiteLoc.file || caller.file);
          caller.line = callSiteLoc.line || caller.line;
          caller.col = callSiteLoc.col || caller.col;
        }
        const file = normalizeDebugPath(loc?.file || this.currentFile());
        const frame: InternalFrame = {
          id: this.nextFrameId++,
          name,
          file,
          line: loc?.line || 1,
          col: loc?.col || 1,
          env,
          baseEnv: env,
          depth: this.frames.length,
        };
        this.frames.push(frame);
      },
      onExitFrame: () => {
        if (this.frames.length > 1) {
          this.frames.pop();
        }
      },
      onThrow: (err, loc, env, isUncaught) => {
        const shouldStop =
          (isUncaught && this.exceptionFilters.uncaught) || this.exceptionFilters.all;
        if (!shouldStop) return;
        const file = normalizeDebugPath(loc?.file || this.currentFile());
        const line = loc?.line || this.currentLine();
        const col = loc?.col || 1;
        this.updateTopFrame(file, line, col, env);
        const msg = err instanceof Error ? err.message : String(err);
        this.lastExceptionText = msg;
        this.enterPause({
          reason: 'exception',
          description: isUncaught ? 'Paused on uncaught exception' : 'Paused on exception',
          text: msg,
          exceptionText: msg,
        });
      },
      onStdout: chunk => {
        this.onStdout?.(chunk);
      },
    };
  }

  public setBreakpoints(filePath: string, requests: DebugBreakpointRequest[]): DebugVerifiedBreakpoint[] {
    const normFile = normalizeDebugPath(filePath);
    const execLines = this.executableLines.get(normFile);
    const fileMap = new Map<number, ActiveBreakpoint>();
    const results: DebugVerifiedBreakpoint[] = [];

    for (const req of requests) {
      const requestedLine = Math.max(1, Math.floor(req.line));
      let verifiedLine = requestedLine;
      let verified = true;
      let message: string | undefined;

      if (execLines && execLines.size > 0 && !execLines.has(requestedLine)) {
        // Snap forward to the nearest executable line in this file (within 10 lines)
        const sorted = Array.from(execLines).sort((a, b) => a - b);
        const nextExec = sorted.find(l => l >= requestedLine && l <= requestedLine + 10);
        if (nextExec !== undefined) {
          verifiedLine = nextExec;
          message = `Adjusted to executable line ${nextExec}.`;
        } else {
          verified = false;
          message = 'No executable statement at this line.';
        }
      }

      const id = this.nextBpId++;
      let compiledCondition: Expr | undefined;
      let conditionError: string | undefined;
      const condText = req.condition?.trim() || undefined;
      if (condText) {
        try {
          compiledCondition = parseDebugExpression(condText);
        } catch (err: any) {
          conditionError = err?.message || 'Invalid breakpoint condition.';
          verified = false;
          message = conditionError;
        }
      }

      if (verified) {
        fileMap.set(verifiedLine, {
          id,
          file: normFile,
          line: verifiedLine,
          condition: condText,
          compiledCondition,
          conditionError,
        });
      }

      results.push({
        id,
        file: normFile,
        line: verifiedLine,
        requestedLine,
        verified,
        condition: condText,
        message,
      });
    }

    if (fileMap.size > 0) {
      this.breakpoints.set(normFile, fileMap);
    } else {
      this.breakpoints.delete(normFile);
    }
    return results;
  }

  public setExceptionFilters(filters: Partial<DebugExceptionFilters>): void {
    if (typeof filters.all === 'boolean') this.exceptionFilters.all = filters.all;
    if (typeof filters.uncaught === 'boolean') this.exceptionFilters.uncaught = filters.uncaught;
  }

  public setStepMode(mode: DebugStepMode): void {
    this.stepMode = mode;
    this.stepTargetDepth = Math.max(0, this.frames.length - 1);
    this.lastStopKey = '';
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public getLastExceptionText(): string | undefined {
    return this.lastExceptionText;
  }

  public getStackTrace(): DebugStackFrameInfo[] {
    // Return top-of-stack first per DAP convention
    return [...this.frames].reverse().map(f => ({
      id: f.id,
      name: f.name,
      file: f.file,
      line: f.line,
      col: f.col,
    }));
  }

  public getScopes(frameId: number): DebugScopeInfo[] {
    const frame = this.frames.find(f => f.id === frameId) || this.frames[this.frames.length - 1];
    if (!frame) return [];

    const scopes: DebugScopeInfo[] = [];

    // Include inner block envs plus the frame's own baseEnv (function params & where bindings)
    const localEnvs: RuntimeEnv[] = [];
    let walk: RuntimeEnv | undefined = frame.env;
    while (walk) {
      localEnvs.push(walk);
      if (walk === frame.baseEnv || walk === this.rootEnv) break;
      walk = walk.parent;
    }
    const localRef =
      localEnvs.length === 1
        ? this.registerHandle({ kind: 'env', env: localEnvs[0] })
        : this.registerHandle({ kind: 'closure', envs: localEnvs });
    scopes.push({ name: 'Locals', variablesReference: localRef, expensive: false });

    const closureEnvs: RuntimeEnv[] = [];
    let moduleEnv: RuntimeEnv | null = null;
    let cur = frame.baseEnv.parent;
    while (cur && cur !== this.rootEnv) {
      if (cur.isModule && !moduleEnv) {
        moduleEnv = cur;
      } else if (!cur.isModule && cur.vars.size > 0) {
        closureEnvs.push(cur);
      }
      cur = cur.parent;
    }

    if (closureEnvs.length > 0) {
      const closureRef = this.registerHandle({ kind: 'closure', envs: closureEnvs });
      scopes.push({ name: 'Closure', variablesReference: closureRef, expensive: false });
    }

    if (moduleEnv && moduleEnv.vars.size > 0) {
      const modRef = this.registerHandle({ kind: 'env', env: moduleEnv });
      scopes.push({ name: 'Module', variablesReference: modRef, expensive: false });
    } else if (frame.env !== this.rootEnv) {
      // User-defined top-level bindings (exclude built-in stdlib functions for clarity)
      const userGlobals = new Map<string, any>();
      this.rootEnv.vars.forEach((v, k) => {
        if (typeof v !== 'function') userGlobals.set(k, v);
      });
      if (userGlobals.size > 0) {
        const modRef = this.registerHandle({
          kind: 'env',
          env: { vars: userGlobals, modules: new Map(), exports: new Set() },
        });
        scopes.push({ name: 'Module', variablesReference: modRef, expensive: true });
      }
    }

    return scopes;
  }

  public getVariables(variablesReference: number): DebugVariableInfo[] {
    const source = this.varHandles.get(variablesReference);
    if (!source) return [];

    const out: DebugVariableInfo[] = [];
    if (source.kind === 'env') {
      const entries = Array.from(source.env.vars.entries()).sort(([a], [b]) => a.localeCompare(b));
      for (const [name, val] of entries) {
        out.push(this.toVariableInfo(name, val));
      }
      return out;
    }

    if (source.kind === 'closure') {
      const seen = new Set<string>();
      for (const env of source.envs) {
        for (const [name, val] of env.vars.entries()) {
          if (seen.has(name)) continue;
          seen.add(name);
          out.push(this.toVariableInfo(name, val));
        }
      }
      out.sort((a, b) => a.name.localeCompare(b.name));
      return out;
    }

    const obj = source.value;
    if (Array.isArray(obj)) {
      const limit = Math.min(obj.length, 200);
      for (let i = 0; i < limit; i++) {
        out.push(this.toVariableInfo(String(i), obj[i]));
      }
      return out;
    }

    if (obj && typeof obj === 'object') {
      const keys = Object.keys(obj).filter(k => k !== '$tag' && k !== '$args' && typeof obj[k] !== 'function');
      for (const key of keys) {
        out.push(this.toVariableInfo(key, obj[key]));
      }
    }
    return out;
  }

  public evaluate(expression: string, frameId?: number): DebugEvaluateResult {
    const frame =
      (frameId !== undefined ? this.frames.find(f => f.id === frameId) : undefined) ||
      this.frames[this.frames.length - 1];
    if (!frame) {
      return { result: '', type: '', variablesReference: 0, error: 'No active stack frame.' };
    }

    const prevDepth = this.evaluator.maxRecursionDepth;
    this.evaluator.maxRecursionDepth = Math.min(prevDepth, 64);
    try {
      const exprAst = parseDebugExpression(expression);
      const val = this.evaluator.evalExpression(exprAst, frame.env);
      const info = this.toVariableInfo('', val);
      return {
        result: info.value,
        type: info.type,
        variablesReference: info.variablesReference,
      };
    } catch (err: any) {
      return {
        result: '',
        type: 'error',
        variablesReference: 0,
        error: err?.message || String(err),
      };
    } finally {
      this.evaluator.maxRecursionDepth = prevDepth;
    }
  }

  private toVariableInfo(name: string, val: any): DebugVariableInfo {
    const type = inferDebugTypeName(val);
    const isExpandable =
      val !== null &&
      typeof val === 'object' &&
      (Array.isArray(val) ? val.length > 0 : Object.keys(val).some(k => k !== '$tag' && k !== '$args' && typeof val[k] !== 'function'));
    const variablesReference = isExpandable
      ? this.registerHandle({ kind: 'object', value: val })
      : 0;
    return {
      name,
      value: formatValue(val),
      type,
      variablesReference,
    };
  }

  private registerHandle(source: VariableSource): number {
    const id = this.nextVarRef++;
    this.varHandles.set(id, source);
    return id;
  }

  private clearHandles(): void {
    this.varHandles.clear();
    this.nextVarRef = 1;
  }

  private currentFile(): string {
    return this.frames[this.frames.length - 1]?.file || this.entryFile;
  }

  private currentLine(): number {
    return this.frames[this.frames.length - 1]?.line || 1;
  }

  private updateTopFrame(file: string, line: number, col: number, env: RuntimeEnv): void {
    const top = this.frames[this.frames.length - 1];
    if (!top) return;
    top.file = file;
    top.line = line;
    top.col = col;
    // Update env for top-level / block stepping so newly bound `let` vars show up in Locals
    if (env && !env.isModule) {
      top.env = env;
    }
  }

  private handleStopCandidate(loc: SourceLoc | undefined, env: RuntimeEnv, isSyntheticImport: boolean): void {
    if (!loc || typeof loc.line !== 'number' || loc.line < 1) return;
    const file = normalizeDebugPath(loc.file || this.currentFile());
    const line = loc.line;
    const col = loc.col || 1;
    this.updateTopFrame(file, line, col, env);

    if (isSyntheticImport) return;

    const currentDepth = Math.max(0, this.frames.length - 1);
    const stopKey = `${file}:${line}:${currentDepth}`;

    // 1. External Pause (F6) interrupt check
    if (this.shouldInterrupt && this.shouldInterrupt()) {
      this.lastStopKey = stopKey;
      this.enterPause({ reason: 'pause', description: 'Paused on request' });
      return;
    }

    // 2. Stop on entry
    if (this.stopOnEntry && !this.stoppedOnceOnEntry) {
      this.stoppedOnceOnEntry = true;
      this.lastStopKey = stopKey;
      this.enterPause({ reason: 'entry', description: 'Paused on entry' });
      return;
    }

    // 3. Line / Conditional Breakpoints
    const bp = this.breakpoints.get(file)?.get(line);
    if (bp && stopKey !== this.lastStopKey) {
      if (bp.compiledCondition) {
        try {
          const condVal = this.evaluator.evalExpression(bp.compiledCondition, env);
          if (condVal) {
            this.lastStopKey = stopKey;
            this.enterPause({ reason: 'breakpoint', description: 'Hit conditional breakpoint' });
            return;
          }
        } catch (err: any) {
          this.onStdout?.(
            `[TypeLang Debugger] Condition error at ${file}:${line} (${bp.condition}): ${err?.message || String(err)}\n`
          );
        }
      } else {
        this.lastStopKey = stopKey;
        this.enterPause({ reason: 'breakpoint', description: 'Hit breakpoint' });
        return;
      }
    }

    // 4. Stepping state machine
    if (this.stepMode !== 'continue' && stopKey !== this.lastStopKey) {
      const shouldStepStop =
        this.stepMode === 'stepIn' ||
        (this.stepMode === 'next' && currentDepth <= this.stepTargetDepth) ||
        (this.stepMode === 'stepOut' && currentDepth < this.stepTargetDepth);

      if (shouldStepStop) {
        this.lastStopKey = stopKey;
        this.enterPause({ reason: 'step', description: 'Paused on step' });
      }
    }
  }

  private enterPause(ctx: DebugPauseContext): void {
    this.clearHandles();
    this.paused = true;
    try {
      this.onPause(ctx);
    } finally {
      this.paused = false;
    }
  }
}
