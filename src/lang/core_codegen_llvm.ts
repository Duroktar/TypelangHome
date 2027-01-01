// ============================================================================
// TypeLang Core-to-LLVM Code Generator
// Compiles CoreProgram into LLVM IR (SSA form) with complete support for:
// - Typed functions, forward declarations, and mutual recursion
// - Mutable stack slots (alloca/load/store) and lexical shadowing
// - Lazy basic-block control flow (if/else, switch, while, for, break/continue, return)
// - First-class lambdas & closures with captured environments
// - ADTs / GADTs with heap-allocated %struct.GADTValue and pattern matching + guards
// - Structural records & functional record spread updates
// - Arrays, tuples, indexing, assignment, and list comprehensions
// - String concatenation (@strcpy/@strcat), Math LLVM intrinsics, and runtime helpers
// ============================================================================

import {
  CoreProgram,
  CoreDecl,
  CoreExternDecl,
  CoreExpr,
  CoreCaseArm,
  CoreType,
  CoreADTConstructorInfo,
} from './core';
import { RAYLIB_COLOR_CONSTANTS, RAYLIB_KEY_CONSTANTS } from './graphics_stdlib';

export type LLVMTargetProfile = 'native' | 'wasm-wasi' | 'wasm-js';

export interface LLVMGenerateOptions {
  target?: LLVMTargetProfile;
  triple?: string;
}

export type LLVMType = 'double' | 'i1' | 'ptr';
export type ExternLLVMType = 'double' | 'float' | 'i32' | 'i64' | 'i1' | 'ptr' | 'void';
export type ValueKind = 'number' | 'bool' | 'string' | 'array' | 'num_array' | 'record' | 'adt' | 'closure' | 'any';

export interface RecordFieldShape {
  name: string;
  slot: number;
  type: LLVMType;
  kind: ValueKind;
  recordFields?: Map<string, RecordFieldShape>;
}

export interface CompiledVal {
  reg: string;
  type: LLVMType;
  kind: ValueKind;
  terminated?: boolean;
  recordFields?: Map<string, RecordFieldShape>;
}

interface VarBinding {
  slot: string;
  type: LLVMType;
  kind: ValueKind;
  isCell?: boolean;
  recordFields?: Map<string, RecordFieldShape>;
}

interface FnSignature {
  name: string;
  retType: LLVMType;
  retKind: ValueKind;
  retRecordFields?: Map<string, RecordFieldShape>;
  paramTypes: LLVMType[];
  paramKinds: ValueKind[];
  paramRecordFields: (Map<string, RecordFieldShape> | undefined)[];
}

interface ExternSignature {
  name: string;
  cSymbol: string;
  retType: ExternLLVMType;
  retKind: ValueKind;
  paramTypes: ExternLLVMType[];
  paramKinds: ValueKind[];
}

export interface StringConstant {
  id: string;
  value: string;
  byteLength: number;
  escaped: string;
}

interface LoopContext {
  breakLabel: string;
  continueLabel: string;
}

const OPTIONAL_RUNTIME_ARITY: Record<string, number> = {
  Option_Some: 1, Option_pure: 1, Option_None: 0, Option_isSome: 1, Option_isNone: 1, Option_getOrElse: 2,
  Option_map: 2, Option_flatMap: 2, Option_filter: 2, Option_flatten: 1, Option_orElse: 2, Option_fromNullable: 1,
  Option_fold: 3, Option_toResult: 2,
  Result_Ok: 1, Result_pure: 1, Result_Err: 1, Result_isOk: 1, Result_isErr: 1, Result_getOrElse: 2,
  Result_map: 2, Result_mapError: 2, Result_flatMap: 2, Result_orElse: 2,
  Result_fold: 3, Result_toOption: 1,
  Either_Left: 1, Either_Right: 1, Either_pure: 1, Either_isLeft: 1, Either_isRight: 1, Either_getOrElse: 2,
  Either_map: 2, Either_mapLeft: 2, Either_flatMap: 2, Either_swap: 1, Either_fold: 3,
  Reader_pure: 1, Reader_ask: 0, Reader_asks: 1, Reader_run: 2, Reader_map: 2, Reader_flatMap: 2,
  Writer_pure: 1, Writer_tell: 1, Writer_run: 1, Writer_value: 1, Writer_log: 1, Writer_map: 2, Writer_flatMap: 2,
  State_pure: 1, State_get: 0, State_set: 1, State_modify: 1, State_run: 2, State_evalState: 2, State_execState: 2, State_map: 2, State_flatMap: 2,
  Task_pure: 1, Task_succeed: 1, Task_delay: 1, Task_run: 1, Task_map: 2, Task_flatMap: 2,
  Setoid_equals: 2, Setoid_notEquals: 2,
  Ord_compare: 2, Ord_min: 2, Ord_max: 2, Ord_clamp: 3, Ord_between: 3, Ord_isLess: 2, Ord_isGreater: 2, Ord_isEqual: 2,
  Semigroup_combine: 2, SemiGroup_combine: 2, Semigroup_concatAll: 2,
  Monoid_concatAll: 2, Monoid_empty: 1, Monoid_All_combine: 2, Monoid_Any_combine: 2,
  Monoid_Sum_combine: 2, Monoid_Product_combine: 2, Monoid_String_combine: 2, Monoid_Array_combine: 2,
  Group_invert: 1, Group_subtract: 2,
  Functor_map: 2, Contravariant_contramap: 2, Applicative_ap: 2, Applicative_lift2: 3,
  Validation_Valid: 1, Validation_Invalid: 1, Validation_isValid: 1, Validation_isInvalid: 1, Validation_accumulate: 3, Validation_getOrElse: 2,
  Bifunctor_bimap: 3, Foldable_foldLeft: 3,
  Node_createApp: 0, Node_get: 3, Node_post: 3, Node_use: 2, Node_listen: 3, Node_send: 2, Node_json: 2, Node_status: 2, Node_now: 0,
};

const BUILTIN_ADT_CTOR_MAP: Record<string, { fn: string; arity: number; tag: number }> = {
  Some: { fn: 'Option_Some', arity: 1, tag: 0 },
  Option_Some: { fn: 'Option_Some', arity: 1, tag: 0 },
  None: { fn: 'Option_None', arity: 0, tag: 1 },
  Option_None: { fn: 'Option_None', arity: 0, tag: 1 },
  Ok: { fn: 'Result_Ok', arity: 1, tag: 0 },
  Result_Ok: { fn: 'Result_Ok', arity: 1, tag: 0 },
  Err: { fn: 'Result_Err', arity: 1, tag: 1 },
  Result_Err: { fn: 'Result_Err', arity: 1, tag: 1 },
  Left: { fn: 'Either_Left', arity: 1, tag: 0 },
  Either_Left: { fn: 'Either_Left', arity: 1, tag: 0 },
  Right: { fn: 'Either_Right', arity: 1, tag: 1 },
  Either_Right: { fn: 'Either_Right', arity: 1, tag: 1 },
};

export class CoreLLVMCodeGen {
  private stringConstants: Map<string, StringConstant> = new Map();
  private stringCounter: number = 0;
  private regCounter: number = 1;
  private labelCounter: number = 0;
  private lambdaCounter: number = 0;
  private currentBlockLabel: string = 'entry';
  private usedSlotNames: Set<string> = new Set();

  private funcSigs: Map<string, FnSignature> = new Map();
  private externSigs: Map<string, ExternSignature> = new Map();
  private globalBindings: Map<string, { globalSym: string; type: LLVMType; kind: ValueKind; recordFields?: Map<string, RecordFieldShape> }> = new Map();
  private adtCtors: Map<string, CoreADTConstructorInfo> = new Map();
  private helperDecls: string[] = [];
  private loopStack: LoopContext[] = [];
  private currentFnRetType: LLVMType | 'i32' = 'i32';
  private currentFnRetKind: ValueKind = 'number';
  private currentFnRetRecordFields?: Map<string, RecordFieldShape>;
  private capturedVarNames: Set<string> = new Set();
  private assignedVarNames: Set<string> = new Set();
  private targetProfile: LLVMTargetProfile = 'native';
  private sizeType: 'i32' | 'i64' = 'i64';
  private ptrSize: 4 | 8 = 8;
  private fnThunks: Map<string, string> = new Map();

  public generate(program: CoreProgram, options: LLVMGenerateOptions = {}): string {
    return this.generateIRText(program, options);
  }

  public generateIRText(program: CoreProgram, options: LLVMGenerateOptions = {}): string {
    this.targetProfile = options.target ?? 'native';
    const isWasm32 = this.targetProfile === 'wasm-wasi' || this.targetProfile === 'wasm-js';
    this.sizeType = isWasm32 ? 'i32' : 'i64';
    this.ptrSize = isWasm32 ? 4 : 8;
    this.stringConstants.clear();
    this.stringCounter = 0;
    this.regCounter = 1;
    this.labelCounter = 0;
    this.lambdaCounter = 0;
    this.currentBlockLabel = 'entry';
    this.funcSigs.clear();
    this.externSigs.clear();
    this.globalBindings.clear();
    this.adtCtors.clear();
    this.helperDecls = [];
    this.loopStack = [];
    this.fnThunks.clear();

    if (program.adtConstructors) {
      for (const [k, v] of Object.entries(program.adtConstructors)) {
        this.adtCtors.set(k, v);
      }
    }

    if (program.externDecls) {
      for (const ext of program.externDecls) {
        this.registerExternDecl(ext);
      }
    }

    // Only allocate @global storage for top-level bindings referenced inside CoreDecl functions.
    // Bindings used strictly within @main stay on the stack with native double/i1/ptr allocas.
    const declFreeVars = new Set<string>();
    for (const decl of program.decls) {
      for (const fv of this.collectFreeVars(decl.body, new Set(decl.params.map(p => p.name)))) {
        declFreeVars.add(fv);
      }
    }

    const usedGlobalSyms = new Set<string>();
    const allocGlobalSym = (name: string): string => {
      const base = `_tl_glob_${this.sanitizeIdent(name)}`;
      let candidate = base;
      let idx = 1;
      while (usedGlobalSyms.has(candidate)) {
        candidate = `${base}_${idx++}`;
      }
      usedGlobalSyms.add(candidate);
      return `@${candidate}`;
    };
    const registerGlobal = (name: string, varType?: CoreType, valExpr?: CoreExpr) => {
      if (!declFreeVars.has(name) || this.globalBindings.has(name)) return;
      const inferred = varType
        ? this.coreTypeToLLVM(varType)
        : valExpr
        ? this.inferExprLLVMType(valExpr)
        : { type: 'ptr' as const, kind: 'any' as const };
      this.globalBindings.set(name, {
        globalSym: allocGlobalSym(name),
        type: 'ptr',
        kind: inferred.kind,
        recordFields: inferred.recordFields,
      });
    };
    for (const gName of program.globalNames || []) {
      registerGlobal(gName);
    }
    const scanMainGlobals = (e?: CoreExpr) => {
      if (!e || e.kind !== 'e_let') return;
      if (e.isGlobal) {
        registerGlobal(e.name, e.varType, e.val);
      }
      scanMainGlobals(e.body);
    };
    scanMainGlobals(program.mainExpr);

    // Collect all function signatures first (for forward references / mutual recursion)
    for (const decl of program.decls) {
      const paramInfos = decl.params.map(p => this.coreTypeToLLVM(p.type));
      const paramTypeMap = new Map<string, { type: LLVMType; kind: ValueKind; recordFields?: Map<string, RecordFieldShape> }>();
      decl.params.forEach((p, idx) => paramTypeMap.set(p.name, paramInfos[idx]));

      const retInfo = this.coreTypeToLLVM(decl.returnType ?? decl.type);
      const isOmittedReturn =
        !decl.returnType || (decl.returnType.kind === 't_var' && decl.returnType.name === 'any');
      const refinedRet =
        isOmittedReturn && decl.body
          ? this.inferFunctionReturnType(decl.body, paramTypeMap)
          : retInfo;

      this.funcSigs.set(decl.name, {
        name: decl.name,
        retType: refinedRet.type,
        retKind: refinedRet.kind,
        retRecordFields: refinedRet.recordFields,
        paramTypes: paramInfos.map(p => p.type),
        paramKinds: paramInfos.map(p => p.kind),
        paramRecordFields: paramInfos.map(p => p.recordFields),
      });
    }

    // Pre-collect string constants in program
    this.collectStringConstants(program);

    const funcLines: string[] = [];

    // Compile each CoreDecl
    for (const decl of program.decls) {
      funcLines.push(this.compileDecl(decl));
      funcLines.push('');
    }

    // Compile main entry point
    funcLines.push(this.compileMain(program.mainExpr));

    // Prepend lambda helpers emitted during compilation
    const allFuncLines = [...this.helperDecls, ...funcLines];

    // Build header with target metadata, declarations, opaque-ptr structs, and string constants
    const tripleLine =
      options.triple
        ? `target triple = "${options.triple}"`
        : this.targetProfile === 'wasm-wasi'
        ? 'target triple = "wasm32-wasip1"'
        : this.targetProfile === 'wasm-js'
        ? 'target triple = "wasm32-unknown-unknown"'
        : null;
    const dataLayoutLine =
      this.targetProfile === 'wasm-wasi' || this.targetProfile === 'wasm-js'
        ? 'target datalayout = "e-m:e-p:32:32-p10:8:8-p20:8:8-i64:64-f128:64-n32:64-S128-ni:1:10:20"'
        : null;

    const ioDeclLines =
      this.targetProfile === 'wasm-js'
        ? [
            'declare void @_tl_print_str(ptr)',
            'declare void @_tl_println_str(ptr)',
            'declare void @_tl_print_num(double)',
            'declare void @_tl_println_num(double)',
            'declare void @_tl_print_bool(i1)',
            'declare void @_tl_println_bool(i1)',
          ]
        : [
            'declare i32 @printf(ptr, ...)',
            'declare i32 @puts(ptr)',
          ];

    const headerLines: string[] = [
      '; ============================================================================',
      '; TypeLang Core-to-LLVM IR Code Generator (Opaque-Pointer SSA Form)',
      `; Target Profile: ${this.targetProfile} (size_t=${this.sizeType}, ptr=${this.ptrSize}B)`,
      '; Generated via TypeLang Core Lowering Pipeline',
      '; ============================================================================',
      '; ModuleID = \'typelang_core\'',
      ...(dataLayoutLine ? [dataLayoutLine] : []),
      ...(tripleLine ? [tripleLine] : []),
      '',
      '%struct.GADTValue = type { i32, ptr }',
      '%struct.Array = type { i32, ptr }',
      '%struct.Record = type { i32, ptr, ptr }',
      '%struct.Closure = type { ptr, ptr }',
      '',
      ...ioDeclLines,
      `declare ptr @malloc(${this.sizeType})`,
      'declare void @free(ptr)',
      `declare ${this.sizeType} @strlen(ptr)`,
      'declare ptr @strcpy(ptr, ptr)',
      'declare ptr @strcat(ptr, ptr)',
      'declare i32 @strcmp(ptr, ptr)',
      'declare ptr @to_string(double)',
      'declare ptr @concat(ptr, ptr)',
      'declare double @llvm.sqrt.f64(double)',
      'declare double @llvm.floor.f64(double)',
      'declare double @llvm.ceil.f64(double)',
      'declare double @llvm.fabs.f64(double)',
      'declare double @llvm.pow.f64(double, double)',
      'declare double @llvm.sin.f64(double)',
      'declare double @llvm.cos.f64(double)',
      'declare double @llvm.round.f64(double)',
      'declare double @Math_min(double, double)',
      'declare double @Math_max(double, double)',
      'declare double @Math_atan2(double, double)',
      'declare double @Math_log(double)',
      'declare double @Math_random()',
      'declare double @Math_sqrt(double)',
      'declare double @Math_pow(double, double)',
      'declare double @Math_abs(double)',
      'declare double @Math_floor(double)',
      'declare double @Math_ceil(double)',
      'declare double @Math_sin(double)',
      'declare double @Math_cos(double)',
      'declare double @Math_round(double)',
      'declare double @Math_tan(double)',
      'declare double @Math_asin(double)',
      'declare double @Math_acos(double)',
      'declare double @Math_atan(double)',
      'declare double @Math_hypot(double, double)',
      'declare double @Math_clamp(double, double, double)',
      'declare double @Math_lerp(double, double, double)',
      'declare double @Math_sign(double)',
      'declare double @Math_trunc(double)',
      'declare double @Math_fract(double)',
      'declare double @Math_degToRad(double)',
      'declare double @Math_radToDeg(double)',
      'declare double @parse_int(ptr)',
      'declare double @parse_float(ptr)',
      'declare double @time_now()',
      'declare double @len(ptr)',
      'declare ptr @_tl_bool_to_string(i1)',
      'declare ptr @_tl_any_to_string(ptr)',
      'declare ptr @_tl_box_double(double)',
      'declare ptr @_tl_box_bool(i1)',
      'declare double @_tl_unbox_double(ptr)',
      'declare i1 @_tl_unbox_bool(ptr)',
      'declare i1 @_tl_eq_any(ptr, ptr)',
      'declare ptr @_tl_record_new()',
      'declare ptr @_tl_record_new_static(i32, ...)',
      'declare void @_tl_record_set(ptr, ptr, ptr)',
      'declare void @_tl_record_set_slot(ptr, i32, ptr, ptr)',
      'declare void @_tl_record_copy(ptr, ptr)',
      'declare ptr @_tl_record_get(ptr, ptr)',
      'declare ptr @_tl_record_get_slot(ptr, i32, ptr)',
      'declare ptr @_tl_num_array_empty()',
      'declare ptr @_tl_num_array_new(i32, ...)',
      'declare ptr @_tl_num_array_from(ptr)',
      'declare void @_tl_num_array_register(ptr)',
      'declare ptr @_tl_num_array_push(ptr, double)',
      'declare double @_tl_num_array_get(ptr, double)',
      'declare void @_tl_num_array_set(ptr, double, double)',
      'declare ptr @_tl_env_alloc(i32)',
      'declare void @_tl_env_set(ptr, i32, ptr)',
      'declare ptr @_tl_env_get(ptr, i32)',
      'declare ptr @_tl_cell_new(ptr)',
      'declare ptr @_tl_cell_get(ptr)',
      'declare void @_tl_cell_set(ptr, ptr)',
      'declare ptr @_tl_make_closure(ptr, ptr)',
      'declare ptr @_tl_make_fn_ref(ptr)',
      'declare ptr @_tl_mark_method(ptr)',
      'declare ptr @_tl_call_closure_argv(ptr, i32, ptr)',
      'declare ptr @_tl_call_member_argv(ptr, ptr, i32, ptr)',
      'declare ptr @_tl_range(double, double, i1)',
      'declare ptr @map(ptr, ptr)',
      'declare ptr @filter(ptr, ptr)',
      'declare ptr @flatMap(ptr, ptr)',
      'declare ptr @Array_map(ptr, ptr)',
      'declare ptr @Array_filter(ptr, ptr)',
      'declare ptr @Array_reduce(ptr, ptr, ptr)',
      'declare ptr @Array_push(ptr, ptr)',
      'declare ptr @Array_pop(ptr)',
      'declare ptr @Array_slice(ptr, double, double)',
      'declare ptr @Array_concat(ptr, ptr)',
      'declare ptr @Array_join(ptr, ptr)',
      'declare ptr @Array_reverse(ptr)',
      'declare i1 @Array_includes(ptr, ptr)',
      'declare double @Array_indexOf(ptr, ptr)',
      'declare ptr @Array_find(ptr, ptr)',
      'declare i1 @Array_some(ptr, ptr)',
      'declare i1 @Array_every(ptr, ptr)',
      'declare ptr @Array_flatMap(ptr, ptr)',
      'declare ptr @Array_sort(ptr)',
      'declare ptr @Array_range(double, double)',
      'declare ptr @String_concat(ptr, ptr)',
      'declare ptr @String_trim(ptr)',
      'declare ptr @String_toUpperCase(ptr)',
      'declare ptr @String_toLowerCase(ptr)',
      'declare ptr @String_split(ptr, ptr)',
      'declare ptr @String_slice(ptr, double, double)',
      'declare ptr @String_substring(ptr, double, double)',
      'declare i1 @String_contains(ptr, ptr)',
      'declare i1 @String_startsWith(ptr, ptr)',
      'declare i1 @String_endsWith(ptr, ptr)',
      'declare double @String_indexOf(ptr, ptr)',
      'declare ptr @String_replace(ptr, ptr, ptr)',
      'declare ptr @String_repeat(ptr, double)',
      'declare ptr @String_padStart(ptr, double, ptr)',
      'declare ptr @String_padEnd(ptr, double, ptr)',
      'declare double @String_lastIndexOf(ptr, ptr)',
      'declare ptr @String_replaceAll(ptr, ptr, ptr)',
      'declare i1 @String_isEmpty(ptr)',
      'declare ptr @Map_new()',
      'declare ptr @Map_set(ptr, ptr, ptr)',
      'declare ptr @Map_get(ptr, ptr)',
      'declare i1 @Map_has(ptr, ptr)',
      'declare i1 @Map_delete(ptr, ptr)',
      'declare ptr @Map_keys(ptr)',
      'declare ptr @Map_values(ptr)',
      'declare ptr @Map_entries(ptr)',
      'declare double @Map_size(ptr)',
      'declare void @Map_clear(ptr)',
      'declare ptr @Set_new()',
      'declare ptr @Set_add(ptr, ptr)',
      'declare i1 @Set_has(ptr, ptr)',
      'declare i1 @Set_delete(ptr, ptr)',
      'declare ptr @Set_values(ptr)',
      'declare double @Set_size(ptr)',
      'declare void @Set_clear(ptr)',
      'declare ptr @JSON_parse(ptr)',
      'declare ptr @JSON_stringify(ptr)',
      'declare double @Math_bitwise_and(double, double)',
      'declare double @Math_bitwise_or(double, double)',
      'declare double @Math_bitwise_xor(double, double)',
      'declare double @Math_bitwise_not(double)',
      'declare double @Math_bitwise_shl(double, double)',
      'declare double @Math_bitwise_shr(double, double)',
      'declare void @tl_frame_begin()',
      'declare void @tl_frame_end()',
      'declare void @_tl_panic(ptr, i32)',
      'declare double @String_charCodeAt(ptr, double)',
      'declare ptr @String_fromCharCode(double)',
      'declare ptr @OS_args()',
      'declare double @OS_argCount()',
      'declare ptr @OS_env(ptr)',
      'declare void @OS_exit(double)',
      'declare void @OS_sleep(double)',
      'declare ptr @FS_readFile(ptr)',
      'declare void @FS_writeFile(ptr, ptr)',
      'declare i1 @FS_exists(ptr)',
      'declare ptr @FS_readDir(ptr)',
      'declare i1 @FS_mkdir(ptr)',
      'declare i1 @FS_remove(ptr)',
      'declare double @Net_connect(ptr, double)',
      'declare double @Net_listen(double)',
      'declare double @Net_accept(double)',
      'declare double @Net_send(double, ptr)',
      'declare ptr @Net_recv(double, double)',
      'declare ptr @Net_recvAll(double, double)',
      'declare void @Net_close(double)',
      'declare double @Net_localPort(double)',
      'declare i1 @Net_setTimeout(double, double)',
      'declare ptr @Net_resolve(ptr)',
      'declare ptr @Net_lastError()',
      'declare ptr @Net_parseUrl(ptr)',
      'declare ptr @HTTP_get(ptr)',
      'declare ptr @HTTP_post(ptr, ptr)',
      'declare ptr @HTTP_request(ptr, ptr, ptr, ptr)',
      'declare ptr @HTTP_readRequest(double)',
      'declare i1 @HTTP_writeResponse(double, double, ptr, ptr)',
      'declare ptr @HTTP_urlEncode(ptr)',
      'declare ptr @HTTP_urlDecode(ptr)',
      'declare ptr @HTTP_response(double, ptr, ptr)',
      'declare ptr @HTTP_text(double, ptr)',
      'declare ptr @HTTP_json(double, ptr)',
      'declare ptr @HTTP_fetch(ptr)',
      'declare ptr @HTTP_fetchWith(ptr, ptr, ptr, ptr)',
      'declare void @HTTP_serve(double, ptr)',
      'declare ptr @HTTP_serveAsync(double, ptr)',
      'declare void @HTTP_stopServer(ptr)',
      'declare double @HTTP_serverPort(ptr)',
      'declare ptr @Async_spawn(ptr)',
      'declare ptr @Async_resolve(ptr)',
      'declare ptr @Async_await(ptr)',
      'declare ptr @Async_blockOn(ptr)',
      'declare ptr @Async_all(ptr)',
      'declare ptr @Async_race(ptr)',
      'declare ptr @Async_sleep(double)',
      'declare ptr @Async_yieldNow()',
      'declare ptr @Thread_spawn(ptr)',
      'declare ptr @Thread_join(ptr)',
      'declare double @Thread_cpuCount()',
      'declare double @Thread_currentId()',
      'declare void @Thread_yieldNow()',
      'declare ptr @Channel_unbounded()',
      'declare ptr @Channel_bounded(double)',
      'declare i1 @Channel_send(ptr, ptr)',
      'declare ptr @Channel_recv(ptr)',
      'declare ptr @Channel_tryRecv(ptr)',
      'declare void @Channel_close(ptr)',
      'declare i1 @Channel_isClosed(ptr)',
      'declare double @Channel_len(ptr)',
      'declare ptr @Sync_newMutex(ptr)',
      'declare ptr @Sync_withLock(ptr, ptr)',
      'declare ptr @Sync_get(ptr)',
      'declare void @Sync_set(ptr, ptr)',
      'declare ptr @Sync_update(ptr, ptr)',
      'declare ptr @Sync_newAtomic(double)',
      'declare double @Sync_load(ptr)',
      'declare void @Sync_store(ptr, double)',
      'declare double @Sync_add(ptr, double)',
      'declare i1 @Sync_compareAndSwap(ptr, double, double)',
      'declare void @IO_eprintln(ptr)',
      'declare ptr @IO_readLine()',
      'declare ptr @IO_prompt(ptr)',
      'declare ptr @IO_readAll()',
      'declare void @_tl_array_register(ptr)',
      'declare ptr @_tl_array_push(ptr, ptr)',
      'declare ptr @_tl_index_get(ptr, ptr)',
      'declare void @_tl_index_set(ptr, ptr, ptr)',
      'declare ptr @_tl_adt_field(ptr, i32)',
      'declare ptr @_tl_add_any(ptr, ptr)',
      'declare ptr @Path_join(ptr, ptr)',
      'declare ptr @Path_joinAll(ptr)',
      'declare ptr @Path_normalize(ptr)',
      'declare ptr @Path_dirname(ptr)',
      'declare ptr @Path_basename(ptr)',
      'declare ptr @Path_extname(ptr)',
      'declare ptr @Path_stem(ptr)',
      'declare ptr @Path_withExt(ptr, ptr)',
      'declare i1 @Path_isAbsolute(ptr)',
      'declare ptr @Path_split(ptr)',
      'declare ptr @Base64_encode(ptr)',
      'declare ptr @Base64_decode(ptr)',
      'declare ptr @Base64_encodeUrl(ptr)',
      'declare ptr @Base64_decodeUrl(ptr)',
      'declare i1 @Base64_isValid(ptr)',
      'declare ptr @URL_parse(ptr)',
      'declare ptr @URL_format(ptr)',
      'declare ptr @URL_encode(ptr)',
      'declare ptr @URL_decode(ptr)',
      'declare ptr @URL_parseQuery(ptr)',
      'declare ptr @URL_buildQuery(ptr)',
      'declare ptr @URL_getParam(ptr, ptr)',
      'declare i1 @URL_hasParam(ptr, ptr)',
      'declare i1 @URL_isValid(ptr)',
      'declare double @Time_now()',
      'declare double @Time_nowSeconds()',
      'declare double @Time_fromParts(double, double, double, double, double, double)',
      'declare double @Time_year(double)',
      'declare double @Time_month(double)',
      'declare double @Time_day(double)',
      'declare double @Time_hours(double)',
      'declare double @Time_minutes(double)',
      'declare double @Time_seconds(double)',
      'declare double @Time_weekday(double)',
      'declare ptr @Time_formatIso(double)',
      'declare double @Time_parseIso(ptr)',
      'declare double @Time_addSeconds(double, double)',
      'declare double @Time_addMinutes(double, double)',
      'declare double @Time_addHours(double, double)',
      'declare double @Time_addDays(double, double)',
      'declare double @Time_diffMs(double, double)',
      'declare void @Time_sleep(double)',
      // Raylib graphics/input/audio builtins
      'declare ptr @Raylib_color(double, double, double, double)',
      'declare ptr @Raylib_rgb(double, double, double)',
      'declare ptr @Raylib_hexColor(ptr)',
      'declare ptr @Raylib_fade(ptr, double)',
      'declare void @Raylib_initWindow(double, double, ptr)',
      'declare void @Raylib_closeWindow()',
      'declare i1 @Raylib_isWindowReady()',
      'declare i1 @Raylib_windowShouldClose()',
      'declare void @Raylib_setTargetFPS(double)',
      'declare double @Raylib_getScreenWidth()',
      'declare double @Raylib_getScreenHeight()',
      'declare double @Raylib_getFrameTime()',
      'declare double @Raylib_getFPS()',
      'declare double @Raylib_getTime()',
      'declare ptr @Raylib_getCanvas()',
      'declare ptr @Raylib_getContext()',
      'declare void @Raylib_beginDrawing()',
      'declare void @Raylib_endDrawing()',
      'declare void @Raylib_clearBackground(ptr)',
      'declare void @Raylib_runLoop(ptr)',
      'declare void @Raylib_beginMode2D(double, double, double, double, double, double)',
      'declare void @Raylib_endMode2D()',
      'declare void @Raylib_drawPixel(double, double, ptr)',
      'declare void @Raylib_drawLine(double, double, double, double, ptr)',
      'declare void @Raylib_drawLineEx(double, double, double, double, double, ptr)',
      'declare void @Raylib_drawRectangle(double, double, double, double, ptr)',
      'declare void @Raylib_drawRectangleLines(double, double, double, double, ptr)',
      'declare void @Raylib_drawRectangleRounded(double, double, double, double, double, ptr)',
      'declare void @Raylib_drawRectangleRoundedLines(double, double, double, double, double, double, ptr)',
      'declare void @Raylib_drawRectangleGradientV(double, double, double, double, ptr, ptr)',
      'declare void @Raylib_drawRectangleGradientH(double, double, double, double, ptr, ptr)',
      'declare void @Raylib_drawCircle(double, double, double, ptr)',
      'declare void @Raylib_drawCircleLines(double, double, double, ptr)',
      'declare void @Raylib_drawCircleGradient(double, double, double, ptr, ptr)',
      'declare void @Raylib_drawEllipse(double, double, double, double, ptr)',
      'declare void @Raylib_drawRing(double, double, double, double, double, double, ptr)',
      'declare void @Raylib_drawTriangle(double, double, double, double, double, double, ptr)',
      'declare void @Raylib_drawTriangleLines(double, double, double, double, double, double, ptr)',
      'declare void @Raylib_drawPoly(double, double, double, double, double, ptr)',
      'declare void @Raylib_drawPolyLines(double, double, double, double, double, ptr)',
      'declare void @Raylib_drawGrid(double, double, ptr)',
      'declare void @Raylib_drawText(ptr, double, double, double, ptr)',
      'declare void @Raylib_drawTextEx(ptr, double, double, double, ptr, ptr)',
      'declare double @Raylib_measureText(ptr, double)',
      'declare void @Raylib_drawFPS(double, double)',
      'declare i1 @Raylib_isKeyDown(double)',
      'declare i1 @Raylib_isKeyPressed(double)',
      'declare i1 @Raylib_isKeyReleased(double)',
      'declare double @Raylib_getKeyPressed()',
      'declare ptr @Raylib_getCharPressed()',
      'declare i1 @Raylib_isMouseButtonDown(double)',
      'declare i1 @Raylib_isMouseButtonPressed(double)',
      'declare i1 @Raylib_isMouseButtonReleased(double)',
      'declare double @Raylib_getMouseX()',
      'declare double @Raylib_getMouseY()',
      'declare double @Raylib_getMouseDeltaX()',
      'declare double @Raylib_getMouseDeltaY()',
      'declare double @Raylib_getMouseWheelMove()',
      'declare i1 @Raylib_checkCollisionRecs(double, double, double, double, double, double, double, double)',
      'declare i1 @Raylib_checkCollisionCircles(double, double, double, double, double, double)',
      'declare i1 @Raylib_checkCollisionCircleRec(double, double, double, double, double, double, double)',
      'declare i1 @Raylib_checkCollisionPointRec(double, double, double, double, double, double)',
      'declare i1 @Raylib_checkCollisionPointCircle(double, double, double, double, double)',
      'declare void @Raylib_playSound(double, double, ptr, double)',
      // ImGui immediate-mode UI builtins
      'declare void @ImGui_init(double, double, ptr)',
      'declare void @ImGui_newFrame()',
      'declare i1 @ImGui_begin(ptr, double, double, double, double)',
      'declare void @ImGui_end()',
      'declare void @ImGui_render()',
      'declare void @ImGui_runLoop(ptr)',
      'declare void @ImGui_setTheme(ptr)',
      'declare ptr @ImGui_getTheme()',
      'declare i1 @ImGui_wantCaptureMouse()',
      'declare i1 @ImGui_wantCaptureKeyboard()',
      'declare i1 @ImGui_isItemHovered()',
      'declare void @ImGui_sameLine(double)',
      'declare void @ImGui_spacing(double)',
      'declare void @ImGui_indent(double)',
      'declare void @ImGui_unindent(double)',
      'declare void @ImGui_columns(double)',
      'declare void @ImGui_nextColumn()',
      'declare void @ImGui_separator()',
      'declare void @ImGui_text(ptr)',
      'declare void @ImGui_textColored(ptr, ptr)',
      'declare void @ImGui_textDisabled(ptr)',
      'declare void @ImGui_textWrapped(ptr)',
      'declare void @ImGui_bulletText(ptr)',
      'declare void @ImGui_labelText(ptr, ptr)',
      'declare void @ImGui_progressBar(double, ptr)',
      'declare i1 @ImGui_button(ptr)',
      'declare i1 @ImGui_smallButton(ptr)',
      'declare i1 @ImGui_coloredButton(ptr, ptr)',
      'declare i1 @ImGui_checkbox(ptr, i1)',
      'declare i1 @ImGui_radioButton(ptr, i1)',
      'declare double @ImGui_sliderFloat(ptr, double, double, double)',
      'declare double @ImGui_sliderInt(ptr, double, double, double)',
      'declare double @ImGui_dragFloat(ptr, double, double, double, double)',
      'declare ptr @ImGui_inputText(ptr, ptr)',
      'declare double @ImGui_combo(ptr, double, ptr)',
      'declare ptr @ImGui_colorEdit(ptr, ptr)',
      'declare i1 @ImGui_collapsingHeader(ptr, i1)',
      'declare double @ImGui_tabBar(ptr, ptr, double)',
      'declare void @ImGui_plotLines(ptr, ptr, double, double, double)',
      'declare void @ImGui_plotHistogram(ptr, ptr, double, double, double)',
      ...(this.targetProfile === 'wasm-js' ? [] : ['declare void @tl_set_args(i32, ptr)']),
      '',
      '@.fmt_num = private unnamed_addr constant [4 x i8] c"%g\\0A\\00"',
      '@.fmt_dbl = private unnamed_addr constant [4 x i8] c"%g\\0A\\00"',
      '@.fmt_str = private unnamed_addr constant [4 x i8] c"%s\\0A\\00"',
      '@.fmt_raw = private unnamed_addr constant [3 x i8] c"%s\\00"',
      '@.fmt_bool_t = private unnamed_addr constant [6 x i8] c"true\\0A\\00"',
      '@.fmt_bool_f = private unnamed_addr constant [7 x i8] c"false\\0A\\00"',
      '@.str_true = private unnamed_addr constant [5 x i8] c"true\\00"',
      '@.str_false = private unnamed_addr constant [6 x i8] c"false\\00"',
      '',
    ].filter(line => {
      const m = line.match(/^declare\s+[^\n@]*@([A-Za-z0-9_.]+)\s*\(/);
      return !(m && this.funcSigs.has(m[1]));
    });

    for (const [, gb] of this.globalBindings) {
      headerLines.push(`${gb.globalSym} = internal global ptr null`);
    }
    if (this.globalBindings.size > 0) {
      headerLines.push('');
    }

    for (const [, sc] of this.stringConstants) {
      headerLines.push(
        `@.str.${sc.id} = private unnamed_addr constant [${sc.byteLength} x i8] c"${sc.escaped}\\00"`
      );
    }

    if (this.stringConstants.size > 0) {
      headerLines.push('');
    }

    // Emit typed C FFI declarations for user-declared extern functions & modules
    const builtinDeclaredSymbols = new Set([
      ...(this.targetProfile === 'wasm-js' ? [] : ['printf', 'puts']),
      'malloc', 'free', 'strlen', 'strcpy', 'strcat', 'strcmp',
      'to_string', 'concat', 'Math_min', 'Math_max', 'Math_atan2', 'Math_log', 'Math_random',
      'Math_bitwise_and', 'Math_bitwise_or', 'Math_bitwise_xor', 'Math_bitwise_not',
      'Math_bitwise_shl', 'Math_bitwise_shr',
      'parse_int', 'parse_float', 'time_now', 'len', 'map', 'filter', 'flatMap',
      'Array_map', 'Array_filter', 'Array_reduce', 'Array_push', 'Array_pop',
      'Array_slice', 'Array_concat', 'Array_join',
      'Array_reverse', 'Array_includes', 'Array_indexOf', 'Array_find',
      'Array_some', 'Array_every', 'Array_flatMap', 'Array_sort', 'Array_range',
      'String_concat', 'String_trim', 'String_toUpperCase', 'String_toLowerCase',
      'String_split', 'String_slice', 'String_substring', 'String_contains',
      'String_startsWith', 'String_endsWith', 'String_indexOf', 'String_replace',
      'String_repeat', 'String_padStart', 'String_padEnd', 'String_lastIndexOf',
      'String_replaceAll', 'String_isEmpty',
      'Map_new', 'Map_set', 'Map_get', 'Map_has', 'Map_delete',
      'Map_keys', 'Map_values', 'Map_entries', 'Map_size', 'Map_clear',
      'Set_new', 'Set_add', 'Set_has', 'Set_delete', 'Set_values', 'Set_size', 'Set_clear',
      'JSON_parse', 'JSON_stringify',
      'tl_frame_begin', 'tl_frame_end', '_tl_panic',
      'Math_sqrt', 'Math_pow', 'Math_abs', 'Math_floor', 'Math_ceil', 'Math_sin', 'Math_cos', 'Math_round',
      'Math_tan', 'Math_asin', 'Math_acos', 'Math_atan', 'Math_hypot', 'Math_clamp', 'Math_lerp',
      'Math_sign', 'Math_trunc', 'Math_fract', 'Math_degToRad', 'Math_radToDeg',
      'String_charCodeAt', 'String_fromCharCode',
      'OS_args', 'OS_argCount', 'OS_env', 'OS_exit', 'OS_sleep',
      'FS_readFile', 'FS_writeFile', 'FS_exists', 'FS_readDir', 'FS_mkdir', 'FS_remove',
      'IO_eprintln', 'IO_readLine', 'IO_prompt', 'IO_readAll',
      'Net_connect', 'Net_listen', 'Net_accept', 'Net_send', 'Net_recv', 'Net_recvAll',
      'Net_close', 'Net_localPort', 'Net_setTimeout', 'Net_resolve', 'Net_lastError', 'Net_parseUrl',
      'HTTP_get', 'HTTP_post', 'HTTP_request', 'HTTP_readRequest', 'HTTP_writeResponse',
      'HTTP_urlEncode', 'HTTP_urlDecode',
      'HTTP_response', 'HTTP_text', 'HTTP_json', 'HTTP_fetch', 'HTTP_fetchWith',
      'HTTP_serve', 'HTTP_serveAsync', 'HTTP_stopServer', 'HTTP_serverPort',
      'Async_spawn', 'Async_resolve', 'Async_await', 'Async_blockOn',
      'Async_all', 'Async_race', 'Async_sleep', 'Async_yieldNow',
      'Thread_spawn', 'Thread_join', 'Thread_cpuCount', 'Thread_currentId', 'Thread_yieldNow',
      'Channel_unbounded', 'Channel_bounded', 'Channel_send', 'Channel_recv', 'Channel_tryRecv',
      'Channel_close', 'Channel_isClosed', 'Channel_len',
      'Sync_newMutex', 'Sync_withLock', 'Sync_get', 'Sync_set', 'Sync_update',
      'Sync_newAtomic', 'Sync_load', 'Sync_store', 'Sync_add', 'Sync_compareAndSwap',
      '_tl_array_register', '_tl_index_get', '_tl_index_set', '_tl_adt_field', '_tl_add_any', 'tl_set_args',
      '_tl_record_new_static', '_tl_record_set_slot', '_tl_record_get_slot',
      '_tl_num_array_empty', '_tl_num_array_new', '_tl_num_array_from', '_tl_num_array_register',
      '_tl_num_array_push', '_tl_num_array_get', '_tl_num_array_set',
      '_tl_print_str', '_tl_println_str', '_tl_print_num', '_tl_println_num', '_tl_print_bool', '_tl_println_bool',
      'Path_join', 'Path_joinAll', 'Path_normalize', 'Path_dirname', 'Path_basename',
      'Path_extname', 'Path_stem', 'Path_withExt', 'Path_isAbsolute', 'Path_split',
      'Base64_encode', 'Base64_decode', 'Base64_encodeUrl', 'Base64_decodeUrl', 'Base64_isValid',
      'URL_parse', 'URL_format', 'URL_encode', 'URL_decode', 'URL_parseQuery',
      'URL_buildQuery', 'URL_getParam', 'URL_hasParam', 'URL_isValid',
      'Time_now', 'Time_nowSeconds', 'Time_fromParts', 'Time_year', 'Time_month', 'Time_day',
      'Time_hours', 'Time_minutes', 'Time_seconds', 'Time_weekday', 'Time_formatIso', 'Time_parseIso',
      'Time_addSeconds', 'Time_addMinutes', 'Time_addHours', 'Time_addDays', 'Time_diffMs', 'Time_sleep',
      'Raylib_color', 'Raylib_rgb', 'Raylib_hexColor', 'Raylib_fade',
      'Raylib_initWindow', 'Raylib_closeWindow', 'Raylib_isWindowReady', 'Raylib_windowShouldClose',
      'Raylib_setTargetFPS', 'Raylib_getScreenWidth', 'Raylib_getScreenHeight',
      'Raylib_getFrameTime', 'Raylib_getFPS', 'Raylib_getTime', 'Raylib_getCanvas', 'Raylib_getContext',
      'Raylib_beginDrawing', 'Raylib_endDrawing', 'Raylib_clearBackground', 'Raylib_runLoop',
      'Raylib_beginMode2D', 'Raylib_endMode2D',
      'Raylib_drawPixel', 'Raylib_drawLine', 'Raylib_drawLineEx',
      'Raylib_drawRectangle', 'Raylib_drawRectangleLines', 'Raylib_drawRectangleRounded',
      'Raylib_drawRectangleRoundedLines', 'Raylib_drawRectangleGradientV', 'Raylib_drawRectangleGradientH',
      'Raylib_drawCircle', 'Raylib_drawCircleLines', 'Raylib_drawCircleGradient',
      'Raylib_drawEllipse', 'Raylib_drawRing', 'Raylib_drawTriangle', 'Raylib_drawTriangleLines',
      'Raylib_drawPoly', 'Raylib_drawPolyLines', 'Raylib_drawGrid',
      'Raylib_drawText', 'Raylib_drawTextEx', 'Raylib_measureText', 'Raylib_drawFPS',
      'Raylib_isKeyDown', 'Raylib_isKeyPressed', 'Raylib_isKeyReleased',
      'Raylib_getKeyPressed', 'Raylib_getCharPressed',
      'Raylib_isMouseButtonDown', 'Raylib_isMouseButtonPressed', 'Raylib_isMouseButtonReleased',
      'Raylib_getMouseX', 'Raylib_getMouseY', 'Raylib_getMouseDeltaX', 'Raylib_getMouseDeltaY', 'Raylib_getMouseWheelMove',
      'Raylib_checkCollisionRecs', 'Raylib_checkCollisionCircles', 'Raylib_checkCollisionCircleRec',
      'Raylib_checkCollisionPointRec', 'Raylib_checkCollisionPointCircle', 'Raylib_playSound',
      'ImGui_init', 'ImGui_newFrame', 'ImGui_begin', 'ImGui_end', 'ImGui_render', 'ImGui_runLoop',
      'ImGui_setTheme', 'ImGui_getTheme', 'ImGui_wantCaptureMouse', 'ImGui_wantCaptureKeyboard', 'ImGui_isItemHovered',
      'ImGui_sameLine', 'ImGui_spacing', 'ImGui_indent', 'ImGui_unindent', 'ImGui_columns', 'ImGui_nextColumn', 'ImGui_separator',
      'ImGui_text', 'ImGui_textColored', 'ImGui_textDisabled', 'ImGui_textWrapped', 'ImGui_bulletText', 'ImGui_labelText', 'ImGui_progressBar',
      'ImGui_button', 'ImGui_smallButton', 'ImGui_coloredButton', 'ImGui_checkbox', 'ImGui_radioButton',
      'ImGui_sliderFloat', 'ImGui_sliderInt', 'ImGui_dragFloat', 'ImGui_inputText',
      'ImGui_combo', 'ImGui_colorEdit', 'ImGui_collapsingHeader', 'ImGui_tabBar', 'ImGui_plotLines', 'ImGui_plotHistogram',
    ]);
    const emittedExternSyms = new Set<string>();
    const externLines: string[] = [];
    for (const sig of this.externSigs.values()) {
      if (builtinDeclaredSymbols.has(sig.cSymbol) || emittedExternSyms.has(sig.cSymbol)) continue;
      emittedExternSyms.add(sig.cSymbol);
      externLines.push(`declare ${sig.retType} @${sig.cSymbol}(${sig.paramTypes.join(', ')})`);
    }
    if (externLines.length > 0) {
      headerLines.push('; Extern C FFI Declarations');
      headerLines.push(...externLines);
      headerLines.push('');
    }

    // Dynamically declare optional runtime helpers referenced in emitted IR
    const runtimeHelperLines: string[] = [];
    const emittedRuntimeSyms = new Set<string>();
    const bodyJoined = allFuncLines.join('\n');
    const callSymRegex = /\bcall\s+[^\s(]+(?:\s*\([^)]*\))?\s+@([A-Za-z0-9_.]+)\s*\(/g;
    let m: RegExpExecArray | null;
    while ((m = callSymRegex.exec(bodyJoined)) !== null) {
      const sym = m[1];
      if (
        sym in OPTIONAL_RUNTIME_ARITY &&
        !this.funcSigs.has(sym) &&
        !this.externSigs.has(sym) &&
        !builtinDeclaredSymbols.has(sym) &&
        !emittedExternSyms.has(sym) &&
        !emittedRuntimeSyms.has(sym)
      ) {
        emittedRuntimeSyms.add(sym);
        const arity = OPTIONAL_RUNTIME_ARITY[sym];
        const params = Array(arity).fill('ptr').join(', ');
        runtimeHelperLines.push(`declare ptr @${sym}(${params})`);
      }
    }
    if (runtimeHelperLines.length > 0) {
      headerLines.push('; Optional Runtime Library Declarations');
      headerLines.push(...runtimeHelperLines);
      headerLines.push('');
    }

    return headerLines.concat(this.hoistAllocasToEntry(allFuncLines)).join('\n');
  }

  /**
   * Moves static fixed-size `alloca` instructions into each function's `entry:` block.
   * Emitting allocas inside loops exhausts the 64 KB default WASM stack (and risks
   * native stack overflow) while blocking LLVM's mem2reg pass.
   */
  private hoistAllocasToEntry(rawLines: string[]): string[] {
    const funcLines = rawLines.flatMap(l => l.split('\n'));
    const STATIC_ALLOCA_RE = /^\s+%[A-Za-z0-9_.$]+ = alloca [A-Za-z0-9_.\[\] *]+$/;
    const out: string[] = [];
    let i = 0;
    while (i < funcLines.length) {
      const line = funcLines[i];
      if (/^define\b.*\{\s*$/.test(line)) {
        const fnLines: string[] = [line];
        i++;
        while (i < funcLines.length && funcLines[i] !== '}') {
          fnLines.push(funcLines[i]);
          i++;
        }
        if (i < funcLines.length) {
          fnLines.push(funcLines[i]); // closing '}'
          i++;
        }
        const entryIdx = fnLines.findIndex(l => l === 'entry:');
        if (entryIdx >= 0) {
          const hoisted: string[] = [];
          const body: string[] = [];
          let inEntry = false;
          for (let j = 0; j < fnLines.length; j++) {
            const fl = fnLines[j];
            if (j === entryIdx) {
              inEntry = true;
              body.push(fl);
              continue;
            }
            if (inEntry && /^[A-Za-z0-9_.$]+:\s*$/.test(fl)) {
              inEntry = false;
            }
            if (STATIC_ALLOCA_RE.test(fl)) {
              hoisted.push(fl);
            } else {
              body.push(fl);
            }
          }
          const newEntryIdx = body.findIndex(l => l === 'entry:');
          out.push(
            ...body.slice(0, newEntryIdx + 1),
            ...hoisted,
            ...body.slice(newEntryIdx + 1)
          );
        } else {
          out.push(...fnLines);
        }
      } else {
        out.push(line);
        i++;
      }
    }
    return out;
  }

  private registerExternDecl(ext: CoreExternDecl): void {
    const paramInfos = (ext.params || []).map(p => this.coreTypeToExternLLVM(p.type));
    const retInfo = this.coreTypeToExternLLVM(ext.returnType);
    this.externSigs.set(ext.name, {
      name: ext.name,
      cSymbol: ext.cSymbol || ext.name,
      retType: retInfo.type,
      retKind: retInfo.kind,
      paramTypes: paramInfos.map(p => p.type),
      paramKinds: paramInfos.map(p => p.kind),
    });
  }

  private coreTypeToExternLLVM(ct?: CoreType): { type: ExternLLVMType; kind: ValueKind } {
    if (!ct) return { type: 'ptr', kind: 'any' };
    if (ct.kind === 't_primitive' || ct.kind === 't_var' || (ct.kind === 't_con' && (!ct.args || ct.args.length === 0))) {
      switch (ct.name) {
        case 'void':
        case 'unit':
        case 'null':
          return { type: 'void', kind: 'number' };
        case 'boolean':
        case 'bool':
          return { type: 'i1', kind: 'bool' };
        case 'i32':
        case 'int':
          return { type: 'i32', kind: 'number' };
        case 'i64':
        case 'long':
          return { type: 'i64', kind: 'number' };
        case 'f32':
        case 'float':
          return { type: 'float', kind: 'number' };
        case 'f64':
        case 'double':
        case 'number':
          return { type: 'double', kind: 'number' };
        case 'string':
          return { type: 'ptr', kind: 'string' };
        case 'Array':
        case 'List':
        case 'Tuple':
          return { type: 'ptr', kind: 'array' };
        default:
          return { type: 'ptr', kind: 'any' };
      }
    }
    if (ct.kind === 't_function') {
      return { type: 'ptr', kind: 'closure' };
    }
    if (ct.kind === 't_con' && (ct.name === 'Array' || ct.name === 'List' || ct.name === 'Tuple')) {
      return { type: 'ptr', kind: 'array' };
    }
    return { type: 'ptr', kind: 'any' };
  }

  private marshalToExternArg(
    val: CompiledVal,
    targetType: ExternLLVMType,
    targetKind: ValueKind,
    lines: string[]
  ): string {
    if (targetType === 'i32' || targetType === 'i64') {
      if (val.type === 'i1') {
        const reg = this.nextReg();
        lines.push(`  ${reg} = zext i1 ${val.reg} to ${targetType}`);
        return `${targetType} ${reg}`;
      }
      const dbl = this.ensureDouble(val, lines);
      const reg = this.nextReg();
      lines.push(`  ${reg} = fptosi double ${dbl.reg} to ${targetType}`);
      return `${targetType} ${reg}`;
    }
    if (targetType === 'float') {
      const dbl = this.ensureDouble(val, lines);
      const reg = this.nextReg();
      lines.push(`  ${reg} = fptrunc double ${dbl.reg} to float`);
      return `float ${reg}`;
    }
    if (targetType === 'double') {
      const dbl = this.ensureDouble(val, lines);
      return `double ${dbl.reg}`;
    }
    if (targetType === 'i1') {
      const b = this.ensureBool(val, lines);
      return `i1 ${b.reg}`;
    }
    if (targetType === 'ptr' && targetKind === 'string') {
      const s = this.ensureString(val, lines);
      return `ptr ${s.reg}`;
    }
    const conv = this.convertToType(val, 'ptr', targetKind, lines);
    return `ptr ${conv.reg}`;
  }

  private isNumArrayCoreType(ct?: CoreType): boolean {
    if (!ct || ct.kind !== 't_con' || (ct.name !== 'Array' && ct.name !== 'List')) return false;
    const elem = ct.args?.[0];
    if (!elem) return false;
    return (
      (elem.kind === 't_primitive' || elem.kind === 't_var' || elem.kind === 't_con') &&
      (elem.name === 'number' || elem.name === 'int' || elem.name === 'float' || elem.name === 'f64' || elem.name === 'i32')
    );
  }

  private coreTypeToLLVM(ct?: CoreType): { type: LLVMType; kind: ValueKind; recordFields?: Map<string, RecordFieldShape> } {
    if (!ct) return { type: 'ptr', kind: 'any' };
    switch (ct.kind) {
      case 't_primitive': {
        if (ct.name === 'boolean' || ct.name === 'bool') return { type: 'i1', kind: 'bool' };
        if (ct.name === 'string') return { type: 'ptr', kind: 'string' };
        if (
          ct.name === 'number' ||
          ct.name === 'int' ||
          ct.name === 'float' ||
          ct.name === 'f64' ||
          ct.name === 'i32' ||
          ct.name === 'void'
        ) {
          return { type: 'double', kind: 'number' };
        }
        return { type: 'ptr', kind: 'any' };
      }
      case 't_function':
        return { type: 'ptr', kind: 'closure' };
      case 't_con': {
        if (this.isNumArrayCoreType(ct)) {
          return { type: 'ptr', kind: 'num_array' };
        }
        if (ct.name === 'Array' || ct.name === 'List' || ct.name === 'Tuple') {
          return { type: 'ptr', kind: 'array' };
        }
        if (ct.name === 'Record') {
          let recordFields: Map<string, RecordFieldShape> | undefined;
          if (ct.recordFields && ct.recordFields.length > 0) {
            recordFields = new Map();
            for (let i = 0; i < ct.recordFields.length; i++) {
              const f = ct.recordFields[i];
              const fInfo = this.coreTypeToLLVM(f.type);
              recordFields.set(f.name, {
                name: f.name,
                slot: i,
                type: fInfo.type,
                kind: fInfo.kind,
                recordFields: fInfo.recordFields,
              });
            }
          }
          return { type: 'ptr', kind: 'record', recordFields };
        }
        return { type: 'ptr', kind: 'adt' };
      }
      case 't_var':
      default:
        return { type: 'ptr', kind: 'any' };
    }
  }

  private inferFunctionReturnType(
    body: CoreExpr,
    varTypes: Map<string, { type: LLVMType; kind: ValueKind; recordFields?: Map<string, RecordFieldShape> }>
  ): { type: LLVMType; kind: ValueKind; recordFields?: Map<string, RecordFieldShape> } {
    const returns: { type: LLVMType; kind: ValueKind; recordFields?: Map<string, RecordFieldShape> }[] = [];
    const visit = (
      e: CoreExpr,
      env: Map<string, { type: LLVMType; kind: ValueKind; recordFields?: Map<string, RecordFieldShape> }>
    ) => {
      if (!e || e.kind === 'e_lam') return;
      if (e.kind === 'e_prim' && e.op === 'return') {
        if (e.args[0]) {
          returns.push(this.inferExprLLVMType(e.args[0], env));
        }
        return;
      }
      if (e.kind === 'e_let') {
        visit(e.val, env);
        const nextEnv = new Map(env);
        if (!e.name.startsWith('_seq_') && !e.name.startsWith('_top_') && !e.name.startsWith('_t')) {
          nextEnv.set(e.name, e.varType ? this.coreTypeToLLVM(e.varType) : this.inferExprLLVMType(e.val, env));
        }
        visit(e.body, nextEnv);
        return;
      }
      if (e.kind === 'e_prim' && e.op === 'if') {
        if (e.args[1]) visit(e.args[1], env);
        if (e.args[2]) visit(e.args[2], env);
        return;
      }
      if (e.kind === 'e_case') {
        for (const arm of e.arms) {
          visit(arm.body, env);
        }
        return;
      }
      if (e.kind === 'e_prim' && (e.op === 'while' || e.op === 'for' || e.op === 'do_while')) {
        for (const a of e.args) visit(a, env);
      }
    };
    visit(body, varTypes);
    if (returns.length > 0) {
      const first = returns[0];
      if (returns.every(r => r.type === first.type && r.kind === first.kind)) {
        return first;
      }
      if (returns.every(r => r.type === first.type)) {
        return { type: first.type, kind: first.type === 'ptr' ? 'any' : first.kind };
      }
      return { type: 'ptr', kind: 'any' };
    }
    return this.inferExprLLVMType(body, varTypes);
  }

  private inferExprLLVMType(
    expr: CoreExpr,
    varTypes?: Map<string, { type: LLVMType; kind: ValueKind; recordFields?: Map<string, RecordFieldShape> }>
  ): { type: LLVMType; kind: ValueKind; recordFields?: Map<string, RecordFieldShape> } {
    switch (expr.kind) {
      case 'e_lit':
        if (typeof expr.value === 'string') return { type: 'ptr', kind: 'string' };
        if (typeof expr.value === 'boolean') return { type: 'i1', kind: 'bool' };
        return { type: 'double', kind: 'number' };
      case 'e_var': {
        if (varTypes?.has(expr.name)) return varTypes.get(expr.name)!;
        if (expr.name === 'Math_PI' || expr.name === 'Math_TAU' || expr.name === 'Math_E') return { type: 'double', kind: 'number' };
        if (expr.name === 'Path_sep') return { type: 'ptr', kind: 'string' };
        if (expr.name in RAYLIB_COLOR_CONSTANTS) return { type: 'ptr', kind: 'string' };
        if (expr.name in RAYLIB_KEY_CONSTANTS) return { type: 'double', kind: 'number' };
        if (this.adtCtors.has(expr.name)) return { type: 'ptr', kind: 'adt' };
        const sig = this.funcSigs.get(expr.name);
        if (sig) return { type: 'ptr', kind: 'closure' };
        return { type: 'ptr', kind: 'any' };
      }
      case 'e_lam':
        return { type: 'ptr', kind: 'closure' };
      case 'e_con':
        if (expr.name === 'Record') return { type: 'ptr', kind: 'record' };
        if (expr.name.startsWith('Tuple')) return { type: 'ptr', kind: 'array' };
        return { type: 'ptr', kind: 'adt' };
      case 'e_let': {
        if (expr.val.kind === 'e_prim' && expr.val.op === 'return' && expr.val.args[0]) {
          return this.inferExprLLVMType(expr.val.args[0], varTypes);
        }
        const nextTypes = new Map(varTypes);
        if (!expr.name.startsWith('_seq_') && !expr.name.startsWith('_top_') && !expr.name.startsWith('_t')) {
          const valType = expr.varType
            ? this.coreTypeToLLVM(expr.varType)
            : this.inferExprLLVMType(expr.val, varTypes);
          nextTypes.set(expr.name, valType);
        }
        return this.inferExprLLVMType(expr.body, nextTypes);
      }
      case 'e_prim': {
        if (['==', '!=', '<', '<=', '>', '>=', '&&', '||', '!'].includes(expr.op)) {
          return { type: 'i1', kind: 'bool' };
        }
        if (expr.op === 'range' || expr.op === 'range_inclusive') {
          return { type: 'ptr', kind: 'array' };
        }
        if (expr.op === 'record_update') {
          return { type: 'ptr', kind: 'record' };
        }
        if (expr.op === 'make_method') {
          return { type: 'ptr', kind: 'closure' };
        }
        if (expr.op === 'method_call' || expr.op === 'field_get' || expr.op === 'index') {
          return { type: 'ptr', kind: 'any' };
        }
        if (expr.op === 'if' && expr.args[1]) {
          return this.inferExprLLVMType(expr.args[1], varTypes);
        }
        if (expr.op === 'return' && expr.args[0]) {
          return this.inferExprLLVMType(expr.args[0], varTypes);
        }
        if (['+', '-', '*', '/', '%', 'neg'].includes(expr.op)) {
          if (expr.op === '+' && expr.args.some(a => this.inferExprLLVMType(a, varTypes).kind === 'string')) {
            return { type: 'ptr', kind: 'string' };
          }
          return { type: 'double', kind: 'number' };
        }
        return { type: 'double', kind: 'number' };
      }
      case 'e_app': {
        const { callee } = this.unrollApp(expr);
        if (callee.kind === 'e_var') {
          if (
            [
              'concat', 'to_string', 'String_trim', 'String_toUpper', 'String_toUpperCase',
              'String_toLower', 'String_toLowerCase', 'String_replace', 'String_replaceAll',
              'String_repeat', 'String_padStart', 'String_padEnd', 'String_slice',
              'String_substring', 'String_concat', 'String_fromCharCode', 'from_char_code',
              'FS_readFile', 'read_file', 'Array_join', 'JSON_stringify', 'OS_env',
              'Net_recv', 'Net_recvAll', 'Net_resolve', 'Net_lastError',
              'HTTP_urlEncode', 'HTTP_urlDecode',
              'IO_readLine', 'IO_prompt', 'IO_readAll',
              'Path_join', 'Path_joinAll', 'Path_normalize', 'Path_dirname', 'Path_basename',
              'Path_extname', 'Path_stem', 'Path_withExt',
              'Base64_encode', 'Base64_decode', 'Base64_encodeUrl', 'Base64_decodeUrl',
              'URL_format', 'URL_encode', 'URL_decode', 'URL_buildQuery', 'URL_getParam',
              'Time_formatIso',
              'Raylib_color', 'Raylib_rgb', 'Raylib_hexColor', 'Raylib_fade', 'Raylib_getCharPressed',
              'ImGui_getTheme', 'ImGui_inputText', 'ImGui_colorEdit',
            ].includes(callee.name)
          ) {
            return { type: 'ptr', kind: 'string' };
          }
          if (callee.name === 'URL_parse') {
            return { type: 'ptr', kind: 'record' };
          }
          if (callee.name === 'URL_parseQuery' || callee.name === 'Raylib_getCanvas' || callee.name === 'Raylib_getContext') {
            return { type: 'ptr', kind: 'any' };
          }
          if (
            [
              'String_contains', 'String_startsWith', 'String_endsWith', 'String_isEmpty',
              'Array_includes', 'Array_some', 'Array_every',
              'Map_has', 'Map_delete', 'Set_has', 'Set_delete',
              'FS_exists', 'FS_mkdir', 'FS_remove',
              'Net_setTimeout', 'HTTP_writeResponse',
              'Channel_send', 'Channel_isClosed', 'Sync_compareAndSwap',
              'Path_isAbsolute', 'Base64_isValid', 'URL_hasParam', 'URL_isValid',
              'Raylib_isWindowReady', 'Raylib_windowShouldClose',
              'Raylib_isKeyDown', 'Raylib_isKeyPressed', 'Raylib_isKeyReleased',
              'Raylib_isMouseButtonDown', 'Raylib_isMouseButtonPressed', 'Raylib_isMouseButtonReleased',
              'Raylib_checkCollisionRecs', 'Raylib_checkCollisionCircles', 'Raylib_checkCollisionCircleRec',
              'Raylib_checkCollisionPointRec', 'Raylib_checkCollisionPointCircle',
              'ImGui_begin', 'ImGui_wantCaptureMouse', 'ImGui_wantCaptureKeyboard', 'ImGui_isItemHovered',
              'ImGui_button', 'ImGui_smallButton', 'ImGui_coloredButton', 'ImGui_checkbox',
              'ImGui_radioButton', 'ImGui_collapsingHeader',
            ].includes(callee.name)
          ) {
            return { type: 'i1', kind: 'bool' };
          }
          if (
            [
              'map', 'filter', 'flatMap', 'Array_map', 'Array_filter', 'Array_flatMap',
              'Array_slice', 'Array_concat', 'Array_push', 'Array_reverse', 'Array_sort', 'Array_range',
              'String_split', 'slice', 'Map_keys', 'Map_values', 'Map_entries', 'Set_values',
              'OS_args', 'args', 'FS_readDir', 'Path_split',
            ].includes(callee.name)
          ) {
            return { type: 'ptr', kind: 'array' };
          }
          if (
            [
              'Math_min', 'min', 'Math_max', 'max', 'Math_log', 'log', 'Math_atan2', 'atan2',
              'Math_random', 'random', 'Math_sqrt', 'sqrt', 'Math_floor', 'floor',
              'Math_ceil', 'ceil', 'Math_abs', 'abs', 'Math_pow', 'pow', 'Math_sin', 'sin',
              'Math_cos', 'cos', 'Math_round', 'round',
              'Math_tan', 'tan', 'Math_asin', 'asin', 'Math_acos', 'acos', 'Math_atan', 'atan',
              'Math_hypot', 'hypot', 'Math_clamp', 'clamp', 'Math_lerp', 'lerp',
              'Math_sign', 'sign', 'Math_trunc', 'trunc', 'Math_fract', 'fract',
              'Math_degToRad', 'degToRad', 'Math_radToDeg', 'radToDeg',
              'Math_bitwise_and', 'Math_bitwise_or', 'Math_bitwise_xor', 'Math_bitwise_not',
              'Math_bitwise_shl', 'Math_bitwise_shr',
              'len', 'length', 'Array_len', 'Array_length', 'Array_indexOf',
              'String_len', 'String_indexOf', 'String_lastIndexOf',
              'Map_size', 'Set_size',
              'String_charCodeAt', 'char_code', 'OS_argCount', 'arg_count',
              'OS_exit', 'exit', 'OS_sleep', 'FS_writeFile', 'write_file', 'IO_eprintln', 'eprintln',
              'Net_connect', 'Net_listen', 'Net_accept', 'Net_send', 'Net_localPort', 'Net_close',
              'HTTP_serve', 'HTTP_stopServer', 'HTTP_serverPort',
              'Thread_cpuCount', 'Thread_currentId', 'Thread_yieldNow',
              'Channel_close', 'Channel_len',
              'Sync_set', 'Sync_load', 'Sync_store', 'Sync_add',
              'Time_now', 'Time_nowSeconds', 'Time_fromParts', 'Time_year', 'Time_month', 'Time_day',
              'Time_hours', 'Time_minutes', 'Time_seconds', 'Time_weekday', 'Time_parseIso',
              'Time_addSeconds', 'Time_addMinutes', 'Time_addHours', 'Time_addDays', 'Time_diffMs', 'Time_sleep',
              'Raylib_initWindow', 'Raylib_closeWindow', 'Raylib_setTargetFPS',
              'Raylib_getScreenWidth', 'Raylib_getScreenHeight', 'Raylib_getFrameTime', 'Raylib_getFPS', 'Raylib_getTime',
              'Raylib_beginDrawing', 'Raylib_endDrawing', 'Raylib_clearBackground', 'Raylib_runLoop',
              'Raylib_beginMode2D', 'Raylib_endMode2D',
              'Raylib_drawPixel', 'Raylib_drawLine', 'Raylib_drawLineEx',
              'Raylib_drawRectangle', 'Raylib_drawRectangleLines', 'Raylib_drawRectangleRounded',
              'Raylib_drawRectangleRoundedLines', 'Raylib_drawRectangleGradientV', 'Raylib_drawRectangleGradientH',
              'Raylib_drawCircle', 'Raylib_drawCircleLines', 'Raylib_drawCircleGradient',
              'Raylib_drawEllipse', 'Raylib_drawRing', 'Raylib_drawTriangle', 'Raylib_drawTriangleLines',
              'Raylib_drawPoly', 'Raylib_drawPolyLines', 'Raylib_drawGrid',
              'Raylib_drawText', 'Raylib_drawTextEx', 'Raylib_measureText', 'Raylib_drawFPS',
              'Raylib_getKeyPressed', 'Raylib_getMouseX', 'Raylib_getMouseY',
              'Raylib_getMouseDeltaX', 'Raylib_getMouseDeltaY', 'Raylib_getMouseWheelMove', 'Raylib_playSound',
              'ImGui_init', 'ImGui_newFrame', 'ImGui_end', 'ImGui_render', 'ImGui_runLoop', 'ImGui_setTheme',
              'ImGui_sameLine', 'ImGui_spacing', 'ImGui_indent', 'ImGui_unindent', 'ImGui_columns',
              'ImGui_nextColumn', 'ImGui_separator',
              'ImGui_text', 'ImGui_textColored', 'ImGui_textDisabled', 'ImGui_textWrapped',
              'ImGui_bulletText', 'ImGui_labelText', 'ImGui_progressBar',
              'ImGui_sliderFloat', 'ImGui_sliderInt', 'ImGui_dragFloat',
              'ImGui_combo', 'ImGui_tabBar', 'ImGui_plotLines', 'ImGui_plotHistogram',
              'parse_int', 'parse_float', 'time_now',
            ].includes(callee.name)
          ) {
            return { type: 'double', kind: 'number' };
          }
          if (['println', 'print'].includes(callee.name)) {
            return { type: 'double', kind: 'number' };
          }
          const sig = this.funcSigs.get(callee.name);
          if (sig) return { type: sig.retType, kind: sig.retKind };
          const extSig = this.externSigs.get(callee.name);
          if (extSig) {
            if (
              extSig.retType === 'void' ||
              extSig.retType === 'i32' ||
              extSig.retType === 'i64' ||
              extSig.retType === 'float' ||
              extSig.retType === 'double'
            ) {
              return { type: 'double', kind: 'number' };
            }
            return { type: extSig.retType, kind: extSig.retKind };
          }
        }
        return { type: 'ptr', kind: 'any' };
      }
      case 'e_case': {
        for (const arm of expr.arms) {
          const t = this.inferExprLLVMType(arm.body, varTypes);
          if (t.kind !== 'any') return t;
        }
        return { type: 'ptr', kind: 'any' };
      }
      default:
        return { type: 'ptr', kind: 'any' };
    }
  }

  private collectStringConstants(program: CoreProgram): void {
    const visit = (expr?: CoreExpr) => {
      if (!expr) return;
      switch (expr.kind) {
        case 'e_lit':
          if (typeof expr.value === 'string') {
            this.getOrCreateStringConstant(expr.value);
          }
          break;
        case 'e_app':
          visit(expr.fn);
          visit(expr.arg);
          break;
        case 'e_let':
          visit(expr.val);
          visit(expr.body);
          break;
        case 'e_prim':
          for (const a of expr.args) visit(a);
          break;
        case 'e_case':
          visit(expr.scrutinee);
          for (const arm of expr.arms) {
            if (arm.constructorName && arm.constructorName !== 'default' && arm.constructorName !== '_') {
              this.getOrCreateStringConstant(arm.constructorName);
            }
            if (arm.recordFields) {
              for (const f of arm.recordFields) {
                this.getOrCreateStringConstant(f.name);
              }
            }
            if (arm.guard) visit(arm.guard);
            visit(arm.body);
          }
          break;
        case 'e_con':
          for (const a of expr.args) visit(a);
          break;
        case 'e_lam':
          visit(expr.body);
          break;
      }
    };

    for (const decl of program.decls) {
      visit(decl.body);
    }
    if (program.mainExpr) {
      visit(program.mainExpr);
    }
  }

  private getOrCreateStringConstant(str: string): StringConstant {
    if (this.stringConstants.has(str)) {
      return this.stringConstants.get(str)!;
    }
    const id = `${this.stringCounter++}`;
    const bytes = new TextEncoder().encode(str);
    let escaped = '';
    const byteLength = bytes.length + 1; // +1 for null terminator
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (b === 10) escaped += '\\0A';
      else if (b === 9) escaped += '\\09';
      else if (b === 13) escaped += '\\0D';
      else if (b === 34) escaped += '\\22';
      else if (b === 92) escaped += '\\5C';
      else if (b >= 32 && b < 127) {
        escaped += String.fromCharCode(b);
      } else {
        escaped += '\\' + b.toString(16).toUpperCase().padStart(2, '0');
      }
    }
    const constant: StringConstant = { id, value: str, byteLength, escaped };
    this.stringConstants.set(str, constant);
    return constant;
  }

  private nextReg(): string {
    return `%t${this.regCounter++}`;
  }

  private sanitizeIdent(name: string): string {
    const clean = name.replace(/[^a-zA-Z0-9_.]/g, '_');
    return clean || 'tmp';
  }

  private allocUniqueSlot(baseName: string, suffix: 'var' | 'addr' = 'var'): string {
    const clean = this.sanitizeIdent(baseName);
    const first = `%${clean}.${suffix}`;
    if (!this.usedSlotNames.has(first)) {
      this.usedSlotNames.add(first);
      return first;
    }
    let idx = 1;
    while (this.usedSlotNames.has(`%${clean}.${suffix}.${idx}`)) {
      idx++;
    }
    const slot = `%${clean}.${suffix}.${idx}`;
    this.usedSlotNames.add(slot);
    return slot;
  }

  private formatDoubleLit(n: number): string {
    if (!Number.isFinite(n)) return '0.0';
    if (Object.is(n, -0)) return '0.0';
    if (Number.isInteger(n)) return `${n}.0`;
    return String(n);
  }

  private defaultLiteralFor(type: LLVMType): string {
    if (type === 'i1') return '0';
    if (type === 'ptr') return 'null';
    return '0.0';
  }

  private compileDecl(decl: CoreDecl): string {
    const savedReg = this.regCounter;
    const savedBlock = this.currentBlockLabel;
    const savedSlots = this.usedSlotNames;
    const savedRetType = this.currentFnRetType;
    const savedRetKind = this.currentFnRetKind;
    const savedRetRecordFields = this.currentFnRetRecordFields;
    const savedLoops = this.loopStack;
    const savedCaptured = this.capturedVarNames;
    const savedAssigned = this.assignedVarNames;

    this.regCounter = 1;
    this.currentBlockLabel = 'entry';
    this.usedSlotNames = new Set();
    this.loopStack = [];
    this.analyzeMutabilityAndCaptures(decl.body);

    const sig = this.funcSigs.get(decl.name)!;
    this.currentFnRetType = sig.retType;
    this.currentFnRetKind = sig.retKind;
    this.currentFnRetRecordFields = sig.retRecordFields;

    const env = new Map<string, VarBinding>();
    const paramDefs: string[] = [];
    const lines: string[] = [];

    for (let i = 0; i < decl.params.length; i++) {
      const p = decl.params[i];
      const pType = sig.paramTypes[i];
      const argReg = `%arg.${this.sanitizeIdent(p.name)}`;
      paramDefs.push(`${pType} ${argReg}`);
    }

    lines.push(`define ${sig.retType} @${decl.name}(${paramDefs.join(', ')}) {`);
    lines.push('entry:');

    for (let i = 0; i < decl.params.length; i++) {
      const p = decl.params[i];
      const pType = sig.paramTypes[i];
      const pKind = sig.paramKinds[i];
      const pRecFields = sig.paramRecordFields[i];
      const argReg = `%arg.${this.sanitizeIdent(p.name)}`;
      const needsCell = this.capturedVarNames.has(p.name) && this.assignedVarNames.has(p.name);
      if (needsCell) {
        const boxed = this.boxValue({ reg: argReg, type: pType, kind: pKind, recordFields: pRecFields }, lines);
        const cell = this.nextReg();
        lines.push(`  ${cell} = call ptr @_tl_cell_new(ptr ${boxed.reg})`);
        const addrSlot = this.allocUniqueSlot(p.name, 'addr');
        lines.push(`  ${addrSlot} = alloca ptr`);
        lines.push(`  store ptr ${cell}, ptr ${addrSlot}`);
        env.set(p.name, { slot: addrSlot, type: pType, kind: pKind, isCell: true, recordFields: pRecFields });
      } else {
        const addrSlot = this.allocUniqueSlot(p.name, 'addr');
        lines.push(`  ${addrSlot} = alloca ${pType}`);
        lines.push(`  store ${pType} ${argReg}, ptr ${addrSlot}`);
        env.set(p.name, { slot: addrSlot, type: pType, kind: pKind, recordFields: pRecFields });
      }
    }

    const result = this.compileExpr(decl.body, env, lines, sig.retKind, sig.retRecordFields);
    if (!result.terminated) {
      const converted = this.convertToType(result, sig.retType, sig.retKind, lines, sig.retRecordFields);
      lines.push(`  ret ${sig.retType} ${converted.reg}`);
    }
    lines.push('}');

    this.regCounter = savedReg;
    this.currentBlockLabel = savedBlock;
    this.usedSlotNames = savedSlots;
    this.currentFnRetType = savedRetType;
    this.currentFnRetKind = savedRetKind;
    this.currentFnRetRecordFields = savedRetRecordFields;
    this.loopStack = savedLoops;
    this.capturedVarNames = savedCaptured;
    this.assignedVarNames = savedAssigned;

    return lines.join('\n');
  }

  private compileMain(mainExpr?: CoreExpr): string {
    this.regCounter = 1;
    this.currentBlockLabel = 'entry';
    this.usedSlotNames = new Set();
    this.currentFnRetType = 'i32';
    this.currentFnRetKind = 'number';
    this.currentFnRetRecordFields = undefined;
    this.loopStack = [];
    this.analyzeMutabilityAndCaptures(mainExpr);

    const lines: string[] = [];
    if (this.targetProfile === 'wasm-js') {
      lines.push('define i32 @main() {');
      lines.push('entry:');
    } else {
      lines.push('define i32 @main(i32 %argc, ptr %argv) {');
      lines.push('entry:');
      lines.push('  call void @tl_set_args(i32 %argc, ptr %argv)');
    }

    if (mainExpr) {
      const env = new Map<string, VarBinding>();
      const res = this.compileExpr(mainExpr, env, lines);
      if (!res.terminated) {
        // Print bare top-level REPL/expression results that don't end with 0/null
        const isZeroOrNull =
          res.reg === '0.0' ||
          res.reg === '0.000000e+00' ||
          res.reg === 'null' ||
          res.reg === '0' ||
          res.reg === 'false';
        const isSeqOrUnit = mainExpr.kind === 'e_let' && mainExpr.name.startsWith('_seq_');
        if (mainExpr.kind !== 'e_app' && !isSeqOrUnit && !isZeroOrNull) {
          this.emitPrint(res, true, lines);
        }
        lines.push('  ret i32 0');
      }
    } else {
      lines.push('  ret i32 0');
    }

    lines.push('}');
    if (this.targetProfile === 'wasm-wasi') {
      lines.push('');
      lines.push('define i32 @__main_argc_argv(i32 %argc, ptr %argv) {');
      lines.push('entry:');
      lines.push('  %res = call i32 @main(i32 %argc, ptr %argv)');
      lines.push('  ret i32 %res');
      lines.push('}');
    }
    return lines.join('\n');
  }

  private emitStringPtr(strVal: string, lines: string[]): CompiledVal {
    const sc = this.getOrCreateStringConstant(strVal);
    const reg = this.nextReg();
    lines.push(
      `  ${reg} = getelementptr inbounds [${sc.byteLength} x i8], ptr @.str.${sc.id}, i32 0, i32 0`
    );
    return { reg, type: 'ptr', kind: 'string' };
  }

  private boxValue(val: CompiledVal, lines: string[]): CompiledVal {
    if (val.type === 'ptr') return val;
    if (val.type === 'double') {
      const reg = this.nextReg();
      lines.push(`  ${reg} = call ptr @_tl_box_double(double ${val.reg})`);
      return { reg, type: 'ptr', kind: 'any' };
    }
    const reg = this.nextReg();
    lines.push(`  ${reg} = call ptr @_tl_box_bool(i1 ${val.reg})`);
    return { reg, type: 'ptr', kind: 'any' };
  }

  private ensureDouble(val: CompiledVal, lines: string[]): CompiledVal {
    if (val.type === 'double') return val;
    if (val.type === 'i1') {
      const reg = this.nextReg();
      lines.push(`  ${reg} = uitofp i1 ${val.reg} to double`);
      return { reg, type: 'double', kind: 'number' };
    }
    const reg = this.nextReg();
    lines.push(`  ${reg} = call double @_tl_unbox_double(ptr ${val.reg})`);
    return { reg, type: 'double', kind: 'number' };
  }

  private ensureBool(val: CompiledVal, lines: string[]): CompiledVal {
    if (val.type === 'i1') return val;
    if (val.type === 'double') {
      const reg = this.nextReg();
      lines.push(`  ${reg} = fcmp one double ${val.reg}, 0.0`);
      return { reg, type: 'i1', kind: 'bool' };
    }
    const reg = this.nextReg();
    lines.push(`  ${reg} = call i1 @_tl_unbox_bool(ptr ${val.reg})`);
    return { reg, type: 'i1', kind: 'bool' };
  }

  private ensureString(val: CompiledVal, lines: string[]): CompiledVal {
    if (val.type === 'ptr' && val.kind === 'string') return val;
    if (val.type === 'double') {
      const reg = this.nextReg();
      lines.push(`  ${reg} = call ptr @to_string(double ${val.reg})`);
      return { reg, type: 'ptr', kind: 'string' };
    }
    if (val.type === 'i1') {
      const tPtr = this.nextReg();
      lines.push(
        `  ${tPtr} = getelementptr inbounds [5 x i8], ptr @.str_true, i32 0, i32 0`
      );
      const fPtr = this.nextReg();
      lines.push(
        `  ${fPtr} = getelementptr inbounds [6 x i8], ptr @.str_false, i32 0, i32 0`
      );
      const sel = this.nextReg();
      lines.push(`  ${sel} = select i1 ${val.reg}, ptr ${tPtr}, ptr ${fPtr}`);
      return { reg: sel, type: 'ptr', kind: 'string' };
    }
    const reg = this.nextReg();
    lines.push(`  ${reg} = call ptr @_tl_any_to_string(ptr ${val.reg})`);
    return { reg, type: 'ptr', kind: 'string' };
  }

  private convertToType(
    val: CompiledVal,
    targetType: LLVMType,
    targetKind: ValueKind,
    lines: string[],
    targetRecordFields?: Map<string, RecordFieldShape>
  ): CompiledVal {
    if (val.type === targetType) {
      if (targetType === 'ptr' && targetKind === 'num_array' && val.kind !== 'num_array') {
        const convReg = this.nextReg();
        lines.push(`  ${convReg} = call ptr @_tl_num_array_from(ptr ${val.reg})`);
        return { reg: convReg, type: 'ptr', kind: 'num_array' };
      }
      return {
        reg: val.reg,
        type: targetType,
        kind: targetKind && targetKind !== 'any' ? targetKind : val.kind,
        recordFields: targetRecordFields ?? val.recordFields,
      };
    }
    if (targetType === 'double') return this.ensureDouble(val, lines);
    if (targetType === 'i1') return this.ensureBool(val, lines);
    if (targetKind === 'string') return this.ensureString(val, lines);
    const boxed = this.boxValue(val, lines);
    return {
      reg: boxed.reg,
      type: 'ptr',
      kind: targetKind && targetKind !== 'any' ? targetKind : boxed.kind,
      recordFields: targetRecordFields ?? val.recordFields,
    };
  }

  private emitStringConcat(a: CompiledVal, b: CompiledVal, lines: string[]): CompiledVal {
    const s1 = this.ensureString(a, lines);
    const s2 = this.ensureString(b, lines);
    const sz = this.sizeType;
    const len1 = this.nextReg();
    lines.push(`  ${len1} = call ${sz} @strlen(ptr ${s1.reg})`);
    const len2 = this.nextReg();
    lines.push(`  ${len2} = call ${sz} @strlen(ptr ${s2.reg})`);
    const sum = this.nextReg();
    lines.push(`  ${sum} = add ${sz} ${len1}, ${len2}`);
    const total = this.nextReg();
    lines.push(`  ${total} = add ${sz} ${sum}, 1`);
    const buf = this.nextReg();
    lines.push(`  ${buf} = call ptr @malloc(${sz} ${total})`);
    const c1 = this.nextReg();
    lines.push(`  ${c1} = call ptr @strcpy(ptr ${buf}, ptr ${s1.reg})`);
    const c2 = this.nextReg();
    lines.push(`  ${c2} = call ptr @strcat(ptr ${buf}, ptr ${s2.reg})`);
    return { reg: c2, type: 'ptr', kind: 'string' };
  }

  private emitPrint(argRes: CompiledVal, hasNewline: boolean, lines: string[]): void {
    if (this.targetProfile === 'wasm-js') {
      if (argRes.type === 'i1') {
        lines.push(`  call void @${hasNewline ? '_tl_println_bool' : '_tl_print_bool'}(i1 ${argRes.reg})`);
      } else if (argRes.type === 'ptr') {
        const strVal =
          argRes.kind === 'string'
            ? argRes
            : (() => {
                const s = this.nextReg();
                lines.push(`  ${s} = call ptr @_tl_any_to_string(ptr ${argRes.reg})`);
                return { reg: s, type: 'ptr' as const, kind: 'string' as const };
              })();
        lines.push(`  call void @${hasNewline ? '_tl_println_str' : '_tl_print_str'}(ptr ${strVal.reg})`);
      } else {
        lines.push(`  call void @${hasNewline ? '_tl_println_num' : '_tl_print_num'}(double ${argRes.reg})`);
      }
      return;
    }

    const printReg = this.nextReg();
    if (argRes.type === 'i1') {
      const tPtr = this.nextReg();
      lines.push(
        `  ${tPtr} = getelementptr inbounds [6 x i8], ptr @.fmt_bool_t, i32 0, i32 0`
      );
      const fPtr = this.nextReg();
      lines.push(
        `  ${fPtr} = getelementptr inbounds [7 x i8], ptr @.fmt_bool_f, i32 0, i32 0`
      );
      const sel = this.nextReg();
      lines.push(`  ${sel} = select i1 ${argRes.reg}, ptr ${tPtr}, ptr ${fPtr}`);
      lines.push(
        `  ${printReg} = call i32 (ptr, ...) @printf(ptr getelementptr inbounds ([3 x i8], ptr @.fmt_raw, i32 0, i32 0), ptr ${sel})`
      );
    } else if (argRes.type === 'ptr') {
      const strVal =
        argRes.kind === 'string'
          ? argRes
          : (() => {
              const s = this.nextReg();
              lines.push(`  ${s} = call ptr @_tl_any_to_string(ptr ${argRes.reg})`);
              return { reg: s, type: 'ptr' as const, kind: 'string' as const };
            })();
      const fmtPtr = hasNewline
        ? 'getelementptr inbounds ([4 x i8], ptr @.fmt_str, i32 0, i32 0)'
        : 'getelementptr inbounds ([3 x i8], ptr @.fmt_raw, i32 0, i32 0)';
      lines.push(`  ${printReg} = call i32 (ptr, ...) @printf(ptr ${fmtPtr}, ptr ${strVal.reg})`);
    } else {
      lines.push(
        `  ${printReg} = call i32 (ptr, ...) @printf(ptr getelementptr inbounds ([4 x i8], ptr @.fmt_num, i32 0, i32 0), double ${argRes.reg})`
      );
    }
  }

  private compileExpr(
    expr: CoreExpr,
    env: Map<string, VarBinding>,
    lines: string[],
    expectedKind?: ValueKind,
    expectedRecordFields?: Map<string, RecordFieldShape>
  ): CompiledVal {
    switch (expr.kind) {
      case 'e_lit': {
        if (typeof expr.value === 'number') {
          return { reg: this.formatDoubleLit(expr.value), type: 'double', kind: 'number' };
        }
        if (typeof expr.value === 'boolean') {
          return { reg: expr.value ? '1' : '0', type: 'i1', kind: 'bool' };
        }
        if (typeof expr.value === 'string') {
          return this.emitStringPtr(expr.value, lines);
        }
        return { reg: '0.0', type: 'double', kind: 'number' };
      }

      case 'e_var': {
        if (env.has(expr.name)) {
          const binding = env.get(expr.name)!;
          if (binding.isCell) {
            const cellReg = this.nextReg();
            lines.push(`  ${cellReg} = load ptr, ptr ${binding.slot}`);
            const rawReg = this.nextReg();
            lines.push(`  ${rawReg} = call ptr @_tl_cell_get(ptr ${cellReg})`);
            return this.convertToType(
              { reg: rawReg, type: 'ptr', kind: 'any' },
              binding.type,
              binding.kind,
              lines,
              binding.recordFields
            );
          }
          const reg = this.nextReg();
          lines.push(`  ${reg} = load ${binding.type}, ptr ${binding.slot}`);
          return { reg, type: binding.type, kind: binding.kind, recordFields: binding.recordFields };
        }
        if (expr.name === 'Math_PI') {
          return { reg: String(Math.PI), type: 'double', kind: 'number' };
        }
        if (expr.name === 'Math_TAU') {
          return { reg: String(Math.PI * 2), type: 'double', kind: 'number' };
        }
        if (expr.name === 'Math_E') {
          return { reg: String(Math.E), type: 'double', kind: 'number' };
        }
        if (expr.name === 'Path_sep') {
          return this.emitStringPtr('/', lines);
        }
        if (expr.name in RAYLIB_COLOR_CONSTANTS) {
          return this.emitStringPtr(RAYLIB_COLOR_CONSTANTS[expr.name], lines);
        }
        if (expr.name in RAYLIB_KEY_CONSTANTS) {
          return { reg: this.formatDoubleLit(RAYLIB_KEY_CONSTANTS[expr.name]), type: 'double', kind: 'number' };
        }
        // Top-level & module-level global variables
        if (this.globalBindings.has(expr.name)) {
          const gb = this.globalBindings.get(expr.name)!;
          const reg = this.nextReg();
          lines.push(`  ${reg} = load ptr, ptr ${gb.globalSym}`);
          return { reg, type: 'ptr', kind: gb.kind, recordFields: gb.recordFields };
        }
        // Top-level zero-arity ADT constructor fallback
        if (this.adtCtors.has(expr.name) && this.adtCtors.get(expr.name)!.arity === 0) {
          return this.compileCon({ kind: 'e_con', name: expr.name, args: [] }, env, lines);
        }
        // Top-level function passed as value
        if (this.funcSigs.has(expr.name)) {
          const targetSym = this.getOrEmitFnThunk(expr.name);
          const closReg = this.nextReg();
          lines.push(`  ${closReg} = call ptr @_tl_make_fn_ref(ptr @${targetSym})`);
          return { reg: closReg, type: 'ptr', kind: 'closure' };
        }
        // Extern function / extern module member passed as value
        if (this.externSigs.has(expr.name)) {
          const targetSym = this.getOrEmitExternThunk(expr.name);
          const closReg = this.nextReg();
          lines.push(`  ${closReg} = call ptr @_tl_make_fn_ref(ptr @${targetSym})`);
          return { reg: closReg, type: 'ptr', kind: 'closure' };
        }
        // First-class IO and common stdlib builtin references
        const builtinRefSym = this.getOrEmitBuiltinThunk(expr.name);
        if (builtinRefSym) {
          const closReg = this.nextReg();
          lines.push(`  ${closReg} = call ptr @_tl_make_fn_ref(ptr @${builtinRefSym})`);
          return { reg: closReg, type: 'ptr', kind: 'closure' };
        }
        return { reg: '0.0', type: 'double', kind: 'number' };
      }

      case 'e_con': {
        return this.compileCon(expr, env, lines, expectedKind, expectedRecordFields);
      }

      case 'e_lam': {
        return this.compileLambda(expr, env, lines);
      }

      case 'e_case': {
        return this.compileCase(expr, env, lines);
      }

      case 'e_prim': {
        return this.compilePrim(expr, env, lines);
      }

      case 'e_let': {
        // Statement sequencing (not an actual user variable binding)
        if (expr.name.startsWith('_seq_') || expr.name.startsWith('_top_') || expr.name.startsWith('_t')) {
          const seqRes = this.compileExpr(expr.val, env, lines);
          if (seqRes.terminated) return seqRes;
          return this.compileExpr(expr.body, env, lines, expectedKind, expectedRecordFields);
        }

        // Top-level & module-level global variables stored in @globalSym
        if (expr.isGlobal && this.globalBindings.has(expr.name)) {
          const gb = this.globalBindings.get(expr.name)!;
          const valRes = this.compileExpr(expr.val, env, lines, gb.kind, gb.recordFields);
          if (valRes.terminated) return valRes;
          const conv =
            gb.kind === 'num_array'
              ? this.convertToType(valRes, 'ptr', 'num_array', lines)
              : this.boxValue(valRes, lines);
          lines.push(`  store ptr ${conv.reg}, ptr ${gb.globalSym}`);
          if (valRes.recordFields && !gb.recordFields) {
            gb.recordFields = valRes.recordFields;
          }
          return this.compileExpr(expr.body, env, lines, expectedKind, expectedRecordFields);
        }

        // Collect contiguous local lambda bindings for mutual recursion (letrec cell conversion)
        if (expr.val.kind === 'e_lam') {
          const fnGroup: { name: string; val: CoreExpr }[] = [];
          let cursor: CoreExpr = expr;
          while (
            cursor.kind === 'e_let' &&
            cursor.val.kind === 'e_lam' &&
            !(cursor.isGlobal && this.globalBindings.has(cursor.name)) &&
            !cursor.name.startsWith('_seq_') &&
            !cursor.name.startsWith('_top_') &&
            !cursor.name.startsWith('_t')
          ) {
            fnGroup.push({ name: cursor.name, val: cursor.val });
            cursor = cursor.body;
          }

          const groupNames = new Set(fnGroup.map(f => f.name));
          const hasMutualOrSelfRec =
            fnGroup.length > 1
              ? fnGroup.some(f => {
                  const fv = this.collectFreeVars(f.val, new Set());
                  for (const gn of groupNames) if (fv.has(gn)) return true;
                  return false;
                })
              : this.collectFreeVars(fnGroup[0].val, new Set()).has(fnGroup[0].name);

          if (hasMutualOrSelfRec) {
            const recEnv = new Map(env);
            const cells: string[] = [];
            for (const f of fnGroup) {
              const slot = this.allocUniqueSlot(f.name, 'var');
              const cell = this.nextReg();
              lines.push(`  ${cell} = call ptr @_tl_cell_new(ptr null)`);
              lines.push(`  ${slot} = alloca ptr`);
              lines.push(`  store ptr ${cell}, ptr ${slot}`);
              recEnv.set(f.name, { slot, type: 'ptr', kind: 'closure', isCell: true });
              cells.push(cell);
            }
            for (let i = 0; i < fnGroup.length; i++) {
              const valRes = this.compileExpr(fnGroup[i].val, recEnv, lines);
              if (valRes.terminated) return valRes;
              const boxed = this.boxValue(valRes, lines);
              lines.push(`  call void @_tl_cell_set(ptr ${cells[i]}, ptr ${boxed.reg})`);
            }
            return this.compileExpr(cursor, recEnv, lines, expectedKind, expectedRecordFields);
          }
        }

        const annotated = expr.varType ? this.coreTypeToLLVM(expr.varType) : undefined;
        const valRes = this.compileExpr(expr.val, env, lines, annotated?.kind, annotated?.recordFields);
        if (valRes.terminated) {
          return valRes;
        }

        let slotType = valRes.type;
        let slotKind = valRes.kind;
        let slotRecordFields = valRes.recordFields;
        if (annotated) {
          slotType = annotated.type;
          slotKind = annotated.kind;
          slotRecordFields = annotated.recordFields ?? valRes.recordFields;
        }
        const finalVal = this.convertToType(valRes, slotType, slotKind, lines, slotRecordFields);
        const needsCell =
          this.capturedVarNames.has(expr.name) &&
          (Boolean(expr.isMut) || this.assignedVarNames.has(expr.name));

        if (needsCell) {
          const boxed = this.boxValue(finalVal, lines);
          const cell = this.nextReg();
          lines.push(`  ${cell} = call ptr @_tl_cell_new(ptr ${boxed.reg})`);
          const slot = this.allocUniqueSlot(expr.name, 'var');
          lines.push(`  ${slot} = alloca ptr`);
          lines.push(`  store ptr ${cell}, ptr ${slot}`);
          const nextEnv = new Map(env);
          nextEnv.set(expr.name, { slot, type: slotType, kind: slotKind, isCell: true, recordFields: slotRecordFields });
          return this.compileExpr(expr.body, nextEnv, lines, expectedKind, expectedRecordFields);
        }

        const slot = this.allocUniqueSlot(expr.name, 'var');
        lines.push(`  ${slot} = alloca ${slotType}`);
        lines.push(`  store ${slotType} ${finalVal.reg}, ptr ${slot}`);

        const nextEnv = new Map(env);
        nextEnv.set(expr.name, { slot, type: slotType, kind: slotKind, recordFields: slotRecordFields });
        return this.compileExpr(expr.body, nextEnv, lines, expectedKind, expectedRecordFields);
      }

      case 'e_app': {
        return this.compileApp(expr, env, lines);
      }

      default:
        return { reg: '0.0', type: 'double', kind: 'number' };
    }
  }

  private compileCon(
    expr: { kind: 'e_con'; name: string; args: CoreExpr[] },
    env: Map<string, VarBinding>,
    lines: string[],
    expectedKind?: ValueKind,
    expectedRecordFields?: Map<string, RecordFieldShape>
  ): CompiledVal {
    const sz = this.sizeType;
    const pBytes = this.ptrSize;
    // 1. Structural Record
    if (expr.name === 'Record') {
      const staticKeys: string[] = [];
      let allStaticKeys = Boolean(expectedRecordFields && expectedRecordFields.size > 0 && expr.args.length > 0);
      if (allStaticKeys) {
        for (let i = 0; i + 1 < expr.args.length; i += 2) {
          const kExpr = expr.args[i];
          if (kExpr.kind === 'e_lit' && typeof kExpr.value === 'string') {
            staticKeys.push(kExpr.value);
          } else {
            allStaticKeys = false;
            break;
          }
        }
      }

      if (allStaticKeys && staticKeys.length > 0) {
        const pairArgs: string[] = [];
        const actualFields = new Map<string, RecordFieldShape>();
        for (let i = 0; i + 1 < expr.args.length; i += 2) {
          const kName = staticKeys[i >> 1];
          const fExpected = expectedRecordFields?.get(kName);
          const keyRes = this.emitStringPtr(kName, lines);
          const valRes = this.compileExpr(expr.args[i + 1], env, lines, fExpected?.kind, fExpected?.recordFields);
          if (valRes.terminated) return valRes;
          const boxed = this.boxValue(valRes, lines);
          pairArgs.push(`ptr ${keyRes.reg}`, `ptr ${boxed.reg}`);
          actualFields.set(kName, {
            name: kName,
            slot: i >> 1,
            type: fExpected?.type ?? valRes.type,
            kind: fExpected?.kind ?? valRes.kind,
            recordFields: fExpected?.recordFields ?? valRes.recordFields,
          });
        }
        const recMem = this.nextReg();
        lines.push(`  ${recMem} = call ptr (i32, ...) @_tl_record_new_static(i32 ${staticKeys.length}, ${pairArgs.join(', ')})`);
        return { reg: recMem, type: 'ptr', kind: 'record', recordFields: actualFields };
      }

      const recMem = this.nextReg();
      lines.push(`  ${recMem} = call ptr @_tl_record_new()`);
      for (let i = 0; i + 1 < expr.args.length; i += 2) {
        const keyRes = this.ensureString(this.compileExpr(expr.args[i], env, lines), lines);
        const valRes = this.compileExpr(expr.args[i + 1], env, lines);
        if (valRes.terminated) return valRes;
        const boxed = this.boxValue(valRes, lines);
        lines.push(`  call void @_tl_record_set(ptr ${recMem}, ptr ${keyRes.reg}, ptr ${boxed.reg})`);
      }
      return { reg: recMem, type: 'ptr', kind: 'record' };
    }

    // 2. Tuple / Array literal: TupleN(e0, e1, ...)
    if (expr.name.startsWith('Tuple')) {
      if (expectedKind === 'num_array') {
        const numElems: CompiledVal[] = [];
        for (const a of expr.args) {
          const r = this.compileExpr(a, env, lines);
          if (r.terminated) return r;
          numElems.push(this.ensureDouble(r, lines));
        }
        const arrMem = this.nextReg();
        if (numElems.length === 0) {
          lines.push(`  ${arrMem} = call ptr @_tl_num_array_empty()`);
        } else {
          const argStr = numElems.map(e => `double ${e.reg}`).join(', ');
          lines.push(`  ${arrMem} = call ptr (i32, ...) @_tl_num_array_new(i32 ${numElems.length}, ${argStr})`);
        }
        return { reg: arrMem, type: 'ptr', kind: 'num_array' };
      }

      const elems: CompiledVal[] = [];
      for (const a of expr.args) {
        const r = this.compileExpr(a, env, lines);
        if (r.terminated) return r;
        elems.push(this.boxValue(r, lines));
      }

      const arrMem = this.nextReg();
      lines.push(`  ${arrMem} = call ptr @malloc(${sz} 16)`);

      const lenPtr = this.nextReg();
      lines.push(`  ${lenPtr} = getelementptr inbounds %struct.Array, ptr ${arrMem}, i32 0, i32 0`);
      lines.push(`  store i32 ${elems.length}, ptr ${lenPtr}`);

      const bufSize = Math.max(1, elems.length) * pBytes;
      const rawData = this.nextReg();
      lines.push(`  ${rawData} = call ptr @malloc(${sz} ${bufSize})`);

      const dataFieldPtr = this.nextReg();
      lines.push(
        `  ${dataFieldPtr} = getelementptr inbounds %struct.Array, ptr ${arrMem}, i32 0, i32 1`
      );
      lines.push(`  store ptr ${rawData}, ptr ${dataFieldPtr}`);

      for (let i = 0; i < elems.length; i++) {
        const elemSlot = this.nextReg();
        lines.push(`  ${elemSlot} = getelementptr inbounds ptr, ptr ${rawData}, ${sz} ${i}`);
        lines.push(`  store ptr ${elems[i].reg}, ptr ${elemSlot}`);
      }

      lines.push(`  call void @_tl_array_register(ptr ${arrMem})`);
      return { reg: arrMem, type: 'ptr', kind: 'array' };
    }

    // 3. ADT / GADT Constructor (route builtin Option/Result/Either through runtime TLAdt helpers)
    const ctorInfo = this.adtCtors.get(expr.name);
    const isStdAdt =
      !ctorInfo || ctorInfo.adtName === 'Option' || ctorInfo.adtName === 'Result' || ctorInfo.adtName === 'Either';
    const builtinCtor = isStdAdt ? BUILTIN_ADT_CTOR_MAP[expr.name] : undefined;
    if (builtinCtor) {
      if (builtinCtor.arity === 0) {
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${builtinCtor.fn}()`);
        return { reg, type: 'ptr', kind: 'adt' };
      }
      const a0 =
        expr.args.length > 0
          ? this.compileExpr(expr.args[0], env, lines)
          : { reg: 'null', type: 'ptr' as const, kind: 'any' as const };
      if (a0.terminated) return a0;
      const boxed = this.boxValue(a0, lines);
      const reg = this.nextReg();
      lines.push(`  ${reg} = call ptr @${builtinCtor.fn}(ptr ${boxed.reg})`);
      return { reg, type: 'ptr', kind: 'adt' };
    }

    const tagId = ctorInfo ? ctorInfo.tagIndex : this.hashTag(expr.name);

    const compiledArgs: CompiledVal[] = [];
    for (const a of expr.args) {
      const r = this.compileExpr(a, env, lines);
      if (r.terminated) return r;
      compiledArgs.push(this.boxValue(r, lines));
    }

    const simpleCtor = expr.name.includes('_') ? expr.name.split('_').pop()! : expr.name;
    const memReg = this.nextReg();
    lines.push(`  ${memReg} = call ptr @malloc(${sz} 16) ; ctor:${simpleCtor}`);

    const tagPtr = this.nextReg();
    lines.push(
      `  ${tagPtr} = getelementptr inbounds %struct.GADTValue, ptr ${memReg}, i32 0, i32 0`
    );
    lines.push(`  store i32 ${tagId}, ptr ${tagPtr}`);

    const payloadPtr = this.nextReg();
    lines.push(
      `  ${payloadPtr} = getelementptr inbounds %struct.GADTValue, ptr ${memReg}, i32 0, i32 1`
    );

    if (compiledArgs.length === 0) {
      lines.push(`  store ptr null, ptr ${payloadPtr}`);
    } else if (compiledArgs.length === 1) {
      lines.push(`  store ptr ${compiledArgs[0].reg}, ptr ${payloadPtr}`);
    } else {
      const arrSize = compiledArgs.length * pBytes;
      const pMem = this.nextReg();
      lines.push(`  ${pMem} = call ptr @malloc(${sz} ${arrSize})`);
      for (let i = 0; i < compiledArgs.length; i++) {
        const slot = this.nextReg();
        lines.push(`  ${slot} = getelementptr inbounds ptr, ptr ${pMem}, ${sz} ${i}`);
        lines.push(`  store ptr ${compiledArgs[i].reg}, ptr ${slot}`);
      }
      lines.push(`  store ptr ${pMem}, ptr ${payloadPtr}`);
    }

    return { reg: memReg, type: 'ptr', kind: 'adt' };
  }

  private hashTag(name: string): number {
    let h = 0;
    for (let i = 0; i < name.length; i++) {
      h = (h * 31 + name.charCodeAt(i)) & 0x7fff;
    }
    return h % 100;
  }

  private compilePrim(
    expr: { kind: 'e_prim'; op: string; args: CoreExpr[] },
    env: Map<string, VarBinding>,
    lines: string[]
  ): CompiledVal {
    switch (expr.op) {
      case 'return': {
        const expectedRetKind = this.currentFnRetType === 'i32' ? undefined : this.currentFnRetKind;
        const expectedRetRec = this.currentFnRetType === 'i32' ? undefined : this.currentFnRetRecordFields;
        const val = expr.args[0]
          ? this.compileExpr(expr.args[0], env, lines, expectedRetKind, expectedRetRec)
          : { reg: '0.0', type: 'double' as const, kind: 'number' as const };
        if (val.terminated) return val;
        if (this.currentFnRetType === 'i32') {
          // Top-level return inside main
          lines.push(`  ret i32 0`);
          return { reg: '0', type: 'double', kind: 'number', terminated: true };
        }
        const converted = this.convertToType(val, this.currentFnRetType, this.currentFnRetKind, lines, this.currentFnRetRecordFields);
        lines.push(`  ret ${this.currentFnRetType} ${converted.reg}`);
        return {
          reg: this.defaultLiteralFor(this.currentFnRetType),
          type: this.currentFnRetType,
          kind: this.currentFnRetKind,
          terminated: true,
        };
      }

      case 'break': {
        if (this.loopStack.length > 0) {
          const ctx = this.loopStack[this.loopStack.length - 1];
          lines.push(`  br label %${ctx.breakLabel}`);
          return { reg: '0.0', type: 'double', kind: 'number', terminated: true };
        }
        return { reg: '0.0', type: 'double', kind: 'number' };
      }

      case 'continue': {
        if (this.loopStack.length > 0) {
          const ctx = this.loopStack[this.loopStack.length - 1];
          lines.push(`  br label %${ctx.continueLabel}`);
          return { reg: '0.0', type: 'double', kind: 'number', terminated: true };
        }
        return { reg: '0.0', type: 'double', kind: 'number' };
      }

      case 'if': {
        return this.compileIf(expr.args[0], expr.args[1], expr.args[2], env, lines);
      }

      case 'switch': {
        return this.compileSwitch(expr.args, env, lines);
      }

      case 'while': {
        return this.compileWhile(expr.args[0], expr.args[1], env, lines);
      }

      case 'for': {
        return this.compileFor(expr.args[0], expr.args[1], expr.args[2], env, lines);
      }

      case 'assign': {
        const targetName = String((expr.args[0] as any)?.value ?? '');
        const rhsRes = this.compileExpr(expr.args[1], env, lines);
        if (rhsRes.terminated) return rhsRes;

        if (env.has(targetName)) {
          const binding = env.get(targetName)!;
          const conv = this.convertToType(rhsRes, binding.type, binding.kind, lines);
          if (binding.isCell) {
            const boxed = this.boxValue(conv, lines);
            const cellReg = this.nextReg();
            lines.push(`  ${cellReg} = load ptr, ptr ${binding.slot}`);
            lines.push(`  call void @_tl_cell_set(ptr ${cellReg}, ptr ${boxed.reg})`);
          } else {
            lines.push(`  store ${binding.type} ${conv.reg}, ptr ${binding.slot}`);
          }
          return conv;
        }
        if (this.globalBindings.has(targetName)) {
          const gb = this.globalBindings.get(targetName)!;
          const boxed = this.boxValue(rhsRes, lines);
          lines.push(`  store ptr ${boxed.reg}, ptr ${gb.globalSym}`);
          return rhsRes;
        }
        return rhsRes;
      }

      case 'make_method': {
        const clos = this.compileExpr(expr.args[0], env, lines);
        if (clos.terminated) return clos;
        const boxed = this.boxValue(clos, lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @_tl_mark_method(ptr ${boxed.reg})`);
        return { reg, type: 'ptr', kind: 'closure' };
      }

      case 'method_call': {
        const objRes = this.compileExpr(expr.args[0], env, lines);
        if (objRes.terminated) return objRes;
        const objBox = this.boxValue(objRes, lines);
        const methodExpr = expr.args[1];
        if (
          methodExpr.kind === 'e_lit' &&
          methodExpr.value === 'push' &&
          expr.args.length === 3
        ) {
          const valRes = this.compileExpr(expr.args[2], env, lines);
          if (valRes.terminated) return valRes;
          if (objRes.kind === 'num_array') {
            const valDbl = this.ensureDouble(valRes, lines);
            const pushReg = this.nextReg();
            lines.push(`  ${pushReg} = call ptr @_tl_num_array_push(ptr ${objBox.reg}, double ${valDbl.reg})`);
            return { reg: pushReg, type: 'ptr', kind: 'num_array' };
          }
          const valBox = this.boxValue(valRes, lines);
          const pushReg = this.nextReg();
          lines.push(`  ${pushReg} = call ptr @_tl_array_push(ptr ${objBox.reg}, ptr ${valBox.reg})`);
          return { reg: pushReg, type: 'ptr', kind: 'any' };
        }
        const methodRes = this.compileExpr(methodExpr, env, lines);
        const callArgs: CompiledVal[] = [];
        for (let i = 2; i < expr.args.length; i++) {
          const a = this.compileExpr(expr.args[i], env, lines);
          if (a.terminated) return a;
          callArgs.push(this.boxValue(a, lines));
        }
        const argvPtr = this.emitArgvBuffer(callArgs, lines);
        const callReg = this.nextReg();
        lines.push(
          `  ${callReg} = call ptr @_tl_call_member_argv(ptr ${objBox.reg}, ptr ${methodRes.reg}, i32 ${callArgs.length}, ptr ${argvPtr})`
        );
        return { reg: callReg, type: 'ptr', kind: 'any' };
      }

      case 'field_get': {
        const objRes = this.compileExpr(expr.args[0], env, lines);
        if (objRes.terminated) return objRes;
        const objBox = this.boxValue(objRes, lines);
        if (expr.args[1].kind === 'e_lit' && typeof expr.args[1].value === 'string') {
          const fieldName = expr.args[1].value;
          if ((objRes.kind === 'num_array' || objRes.kind === 'array') && fieldName === 'length') {
            const lenReg = this.nextReg();
            lines.push(`  ${lenReg} = call double @len(ptr ${objBox.reg})`);
            return { reg: lenReg, type: 'double', kind: 'number' };
          }
          const fieldShape = objRes.recordFields?.get(fieldName);
          if (fieldShape) {
            const fieldStr = this.emitStringPtr(fieldName, lines);
            const reg = this.nextReg();
            lines.push(
              `  ${reg} = call ptr @_tl_record_get_slot(ptr ${objBox.reg}, i32 ${fieldShape.slot}, ptr ${fieldStr.reg})`
            );
            return this.convertToType(
              { reg, type: 'ptr', kind: 'any', recordFields: fieldShape.recordFields },
              fieldShape.type,
              fieldShape.kind,
              lines,
              fieldShape.recordFields
            );
          }
        }
        const fieldStr = this.ensureString(this.compileExpr(expr.args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @_tl_record_get(ptr ${objBox.reg}, ptr ${fieldStr.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }

      case 'field_assign': {
        const objRes = this.compileExpr(expr.args[0], env, lines);
        if (objRes.terminated) return objRes;
        const objBox = this.boxValue(objRes, lines);
        const fieldName =
          expr.args[1].kind === 'e_lit' && typeof expr.args[1].value === 'string'
            ? expr.args[1].value
            : null;
        const fieldShape = fieldName ? objRes.recordFields?.get(fieldName) : undefined;
        const fieldStr = this.ensureString(this.compileExpr(expr.args[1], env, lines), lines);
        let rhsRes = this.compileExpr(expr.args[2], env, lines, fieldShape?.kind, fieldShape?.recordFields);
        if (rhsRes.terminated) return rhsRes;
        const op = String((expr.args[3] as any)?.value ?? '=');
        if (op !== '=') {
          const curRaw = this.nextReg();
          if (fieldShape) {
            lines.push(
              `  ${curRaw} = call ptr @_tl_record_get_slot(ptr ${objBox.reg}, i32 ${fieldShape.slot}, ptr ${fieldStr.reg})`
            );
          } else {
            lines.push(`  ${curRaw} = call ptr @_tl_record_get(ptr ${objBox.reg}, ptr ${fieldStr.reg})`);
          }
          const arithOp = op.slice(0, -1);
          if (arithOp === '+') {
            if (fieldShape?.kind === 'number') {
              const curDbl = this.ensureDouble({ reg: curRaw, type: 'ptr', kind: 'any' }, lines);
              const rhsDbl = this.ensureDouble(rhsRes, lines);
              const nextReg = this.nextReg();
              lines.push(`  ${nextReg} = fadd double ${curDbl.reg}, ${rhsDbl.reg}`);
              rhsRes = { reg: nextReg, type: 'double', kind: 'number' };
            } else {
              const rhsBox = this.boxValue(rhsRes, lines);
              const nextReg = this.nextReg();
              lines.push(`  ${nextReg} = call ptr @_tl_add_any(ptr ${curRaw}, ptr ${rhsBox.reg})`);
              rhsRes = { reg: nextReg, type: 'ptr', kind: 'any' };
            }
          } else {
            const curDbl = this.ensureDouble({ reg: curRaw, type: 'ptr', kind: 'any' }, lines);
            const rhsDbl = this.ensureDouble(rhsRes, lines);
            const llvmOp = arithOp === '-' ? 'fsub' : arithOp === '*' ? 'fmul' : arithOp === '/' ? 'fdiv' : 'frem';
            const nextReg = this.nextReg();
            lines.push(`  ${nextReg} = ${llvmOp} double ${curDbl.reg}, ${rhsDbl.reg}`);
            rhsRes = { reg: nextReg, type: 'double', kind: 'number' };
          }
        }
        const boxed = this.boxValue(rhsRes, lines);
        if (fieldShape) {
          lines.push(
            `  call void @_tl_record_set_slot(ptr ${objBox.reg}, i32 ${fieldShape.slot}, ptr ${fieldStr.reg}, ptr ${boxed.reg})`
          );
        } else {
          lines.push(`  call void @_tl_record_set(ptr ${objBox.reg}, ptr ${fieldStr.reg}, ptr ${boxed.reg})`);
        }
        return rhsRes;
      }

      case 'record_update': {
        const baseRes = this.compileExpr(expr.args[0], env, lines);
        if (baseRes.terminated) return baseRes;
        const baseBox = this.boxValue(baseRes, lines);
        const copyMem = this.nextReg();
        lines.push(`  ${copyMem} = call ptr @_tl_record_new()`);
        lines.push(`  call void @_tl_record_copy(ptr ${copyMem}, ptr ${baseBox.reg})`);
        for (let i = 1; i + 1 < expr.args.length; i += 2) {
          const keyRes = this.ensureString(this.compileExpr(expr.args[i], env, lines), lines);
          const valRes = this.compileExpr(expr.args[i + 1], env, lines);
          if (valRes.terminated) return valRes;
          const boxed = this.boxValue(valRes, lines);
          lines.push(`  call void @_tl_record_set(ptr ${copyMem}, ptr ${keyRes.reg}, ptr ${boxed.reg})`);
        }
        return { reg: copyMem, type: 'ptr', kind: 'record' };
      }

      case 'index': {
        const targetRes = this.compileExpr(expr.args[0], env, lines);
        if (targetRes.terminated) return targetRes;
        const idxRes = this.compileExpr(expr.args[1], env, lines);
        if (idxRes.terminated) return idxRes;

        if (targetRes.kind === 'num_array' && targetRes.type === 'ptr' && idxRes.kind !== 'string') {
          const idxDbl = this.ensureDouble(idxRes, lines);
          const idx32 = this.nextReg();
          lines.push(`  ${idx32} = fptosi double ${idxDbl.reg} to i32`);
          const lenPtr = this.nextReg();
          lines.push(`  ${lenPtr} = getelementptr inbounds %struct.Array, ptr ${targetRes.reg}, i32 0, i32 0`);
          const arrLen = this.nextReg();
          lines.push(`  ${arrLen} = load i32, ptr ${lenPtr}`);
          const geZero = this.nextReg();
          lines.push(`  ${geZero} = icmp sge i32 ${idx32}, 0`);
          const ltLen = this.nextReg();
          lines.push(`  ${ltLen} = icmp slt i32 ${idx32}, ${arrLen}`);
          const inBounds = this.nextReg();
          lines.push(`  ${inBounds} = and i1 ${geZero}, ${ltLen}`);

          const id = this.labelCounter++;
          const okLabel = `numarr.ok.${id}`;
          const oobLabel = `numarr.oob.${id}`;
          const mergeLabel = `numarr.merge.${id}`;
          lines.push(`  br i1 ${inBounds}, label %${okLabel}, label %${oobLabel}`);

          lines.push(`${okLabel}:`);
          this.currentBlockLabel = okLabel;
          const dataField = this.nextReg();
          lines.push(`  ${dataField} = getelementptr inbounds %struct.Array, ptr ${targetRes.reg}, i32 0, i32 1`);
          const dataPtr = this.nextReg();
          lines.push(`  ${dataPtr} = load ptr, ptr ${dataField}`);
          let idxSz = idx32;
          if (this.sizeType === 'i64') {
            idxSz = this.nextReg();
            lines.push(`  ${idxSz} = sext i32 ${idx32} to i64`);
          }
          const elemPtr = this.nextReg();
          lines.push(`  ${elemPtr} = getelementptr inbounds double, ptr ${dataPtr}, ${this.sizeType} ${idxSz}`);
          const elemVal = this.nextReg();
          lines.push(`  ${elemVal} = load double, ptr ${elemPtr}`);
          lines.push(`  br label %${mergeLabel}`);

          lines.push(`${oobLabel}:`);
          this.currentBlockLabel = oobLabel;
          lines.push(`  br label %${mergeLabel}`);

          lines.push(`${mergeLabel}:`);
          this.currentBlockLabel = mergeLabel;
          const phiReg = this.nextReg();
          lines.push(`  ${phiReg} = phi double [ ${elemVal}, %${okLabel} ], [ 0.0, %${oobLabel} ]`);
          return { reg: phiReg, type: 'double', kind: 'number' };
        }

        if (targetRes.kind === 'array' && targetRes.type === 'ptr' && idxRes.kind !== 'string') {
          const dataField = this.nextReg();
          lines.push(
            `  ${dataField} = getelementptr inbounds %struct.Array, ptr ${targetRes.reg}, i32 0, i32 1`
          );
          const dataPtr = this.nextReg();
          lines.push(`  ${dataPtr} = load ptr, ptr ${dataField}`);

          const idxDbl = this.ensureDouble(idxRes, lines);
          const idxSz = this.nextReg();
          lines.push(`  ${idxSz} = fptosi double ${idxDbl.reg} to ${this.sizeType}`);
          const elemPtr = this.nextReg();
          lines.push(`  ${elemPtr} = getelementptr inbounds ptr, ptr ${dataPtr}, ${this.sizeType} ${idxSz}`);
          const elemVal = this.nextReg();
          lines.push(`  ${elemVal} = load ptr, ptr ${elemPtr}`);
          return { reg: elemVal, type: 'ptr', kind: 'any' };
        }

        const tBox = this.boxValue(targetRes, lines);
        const iBox = this.boxValue(idxRes, lines);
        const resReg = this.nextReg();
        lines.push(`  ${resReg} = call ptr @_tl_index_get(ptr ${tBox.reg}, ptr ${iBox.reg})`);
        return {
          reg: resReg,
          type: 'ptr',
          kind: targetRes.kind === 'string' ? 'string' : 'any',
        };
      }

      case 'index_assign': {
        const targetRes = this.compileExpr(expr.args[0], env, lines);
        if (targetRes.terminated) return targetRes;
        const idxRes = this.compileExpr(expr.args[1], env, lines);
        if (idxRes.terminated) return idxRes;
        let rhsRes = this.compileExpr(expr.args[2], env, lines);
        if (rhsRes.terminated) return rhsRes;

        const op = String((expr.args[3] as any)?.value ?? '=');
        if (targetRes.kind === 'num_array' && targetRes.type === 'ptr' && idxRes.kind !== 'string') {
          const idxDbl = this.ensureDouble(idxRes, lines);
          const rhsDbl = this.ensureDouble(rhsRes, lines);
          const idx32 = this.nextReg();
          lines.push(`  ${idx32} = fptosi double ${idxDbl.reg} to i32`);
          const lenPtr = this.nextReg();
          lines.push(`  ${lenPtr} = getelementptr inbounds %struct.Array, ptr ${targetRes.reg}, i32 0, i32 0`);
          const arrLen = this.nextReg();
          lines.push(`  ${arrLen} = load i32, ptr ${lenPtr}`);
          const geZero = this.nextReg();
          lines.push(`  ${geZero} = icmp sge i32 ${idx32}, 0`);
          const ltLen = this.nextReg();
          lines.push(`  ${ltLen} = icmp slt i32 ${idx32}, ${arrLen}`);
          const inBounds = this.nextReg();
          lines.push(`  ${inBounds} = and i1 ${geZero}, ${ltLen}`);

          const id = this.labelCounter++;
          const okLabel = `numarr_set.ok.${id}`;
          const slowLabel = `numarr_set.slow.${id}`;
          const mergeLabel = `numarr_set.merge.${id}`;
          lines.push(`  br i1 ${inBounds}, label %${okLabel}, label %${slowLabel}`);

          lines.push(`${okLabel}:`);
          this.currentBlockLabel = okLabel;
          const dataField = this.nextReg();
          lines.push(`  ${dataField} = getelementptr inbounds %struct.Array, ptr ${targetRes.reg}, i32 0, i32 1`);
          const dataPtr = this.nextReg();
          lines.push(`  ${dataPtr} = load ptr, ptr ${dataField}`);
          let idxSz = idx32;
          if (this.sizeType === 'i64') {
            idxSz = this.nextReg();
            lines.push(`  ${idxSz} = sext i32 ${idx32} to i64`);
          }
          const elemPtr = this.nextReg();
          lines.push(`  ${elemPtr} = getelementptr inbounds double, ptr ${dataPtr}, ${this.sizeType} ${idxSz}`);
          let fastValReg = rhsDbl.reg;
          if (op !== '=') {
            const curVal = this.nextReg();
            lines.push(`  ${curVal} = load double, ptr ${elemPtr}`);
            const arithOp = op.slice(0, -1);
            const llvmOp =
              arithOp === '+' ? 'fadd' : arithOp === '-' ? 'fsub' : arithOp === '*' ? 'fmul' : arithOp === '/' ? 'fdiv' : 'frem';
            const nextVal = this.nextReg();
            lines.push(`  ${nextVal} = ${llvmOp} double ${curVal}, ${rhsDbl.reg}`);
            fastValReg = nextVal;
          }
          lines.push(`  store double ${fastValReg}, ptr ${elemPtr}`);
          lines.push(`  br label %${mergeLabel}`);

          lines.push(`${slowLabel}:`);
          this.currentBlockLabel = slowLabel;
          let slowValReg = rhsDbl.reg;
          if (op !== '=') {
            const curSlow = this.nextReg();
            lines.push(`  ${curSlow} = call double @_tl_num_array_get(ptr ${targetRes.reg}, double ${idxDbl.reg})`);
            const arithOp = op.slice(0, -1);
            const llvmOp =
              arithOp === '+' ? 'fadd' : arithOp === '-' ? 'fsub' : arithOp === '*' ? 'fmul' : arithOp === '/' ? 'fdiv' : 'frem';
            const nextSlow = this.nextReg();
            lines.push(`  ${nextSlow} = ${llvmOp} double ${curSlow}, ${rhsDbl.reg}`);
            slowValReg = nextSlow;
          }
          lines.push(`  call void @_tl_num_array_set(ptr ${targetRes.reg}, double ${idxDbl.reg}, double ${slowValReg})`);
          lines.push(`  br label %${mergeLabel}`);

          lines.push(`${mergeLabel}:`);
          this.currentBlockLabel = mergeLabel;
          const phiReg = this.nextReg();
          lines.push(`  ${phiReg} = phi double [ ${fastValReg}, %${okLabel} ], [ ${slowValReg}, %${slowLabel} ]`);
          return { reg: phiReg, type: 'double', kind: 'number' };
        }

        if (targetRes.kind === 'array' && targetRes.type === 'ptr' && idxRes.kind !== 'string') {
          const dataField = this.nextReg();
          lines.push(
            `  ${dataField} = getelementptr inbounds %struct.Array, ptr ${targetRes.reg}, i32 0, i32 1`
          );
          const dataPtr = this.nextReg();
          lines.push(`  ${dataPtr} = load ptr, ptr ${dataField}`);
          const idxDbl = this.ensureDouble(idxRes, lines);
          const idxSz = this.nextReg();
          lines.push(`  ${idxSz} = fptosi double ${idxDbl.reg} to ${this.sizeType}`);
          const elemPtr = this.nextReg();
          lines.push(`  ${elemPtr} = getelementptr inbounds ptr, ptr ${dataPtr}, ${this.sizeType} ${idxSz}`);

          if (op !== '=') {
            const curRaw = this.nextReg();
            lines.push(`  ${curRaw} = load ptr, ptr ${elemPtr}`);
            const arithOp = op.slice(0, -1);
            if (arithOp === '+') {
              const rhsBox = this.boxValue(rhsRes, lines);
              const nextVal = this.nextReg();
              lines.push(`  ${nextVal} = call ptr @_tl_add_any(ptr ${curRaw}, ptr ${rhsBox.reg})`);
              rhsRes = { reg: nextVal, type: 'ptr', kind: 'any' };
            } else {
              const curDbl = this.ensureDouble({ reg: curRaw, type: 'ptr', kind: 'any' }, lines);
              const rhsDbl = this.ensureDouble(rhsRes, lines);
              const llvmOp = arithOp === '-' ? 'fsub' : arithOp === '*' ? 'fmul' : arithOp === '/' ? 'fdiv' : 'frem';
              const nextVal = this.nextReg();
              lines.push(`  ${nextVal} = ${llvmOp} double ${curDbl.reg}, ${rhsDbl.reg}`);
              rhsRes = { reg: nextVal, type: 'double', kind: 'number' };
            }
          }
          const boxed = this.boxValue(rhsRes, lines);
          lines.push(`  store ptr ${boxed.reg}, ptr ${elemPtr}`);
          return rhsRes;
        }

        const tBox = this.boxValue(targetRes, lines);
        const iBox = this.boxValue(idxRes, lines);
        if (op !== '=') {
          const curRaw = this.nextReg();
          lines.push(`  ${curRaw} = call ptr @_tl_index_get(ptr ${tBox.reg}, ptr ${iBox.reg})`);
          const arithOp = op.slice(0, -1);
          if (arithOp === '+') {
            const rhsBox = this.boxValue(rhsRes, lines);
            const nextVal = this.nextReg();
            lines.push(`  ${nextVal} = call ptr @_tl_add_any(ptr ${curRaw}, ptr ${rhsBox.reg})`);
            rhsRes = { reg: nextVal, type: 'ptr', kind: 'any' };
          } else {
            const curDbl = this.ensureDouble({ reg: curRaw, type: 'ptr', kind: 'any' }, lines);
            const rhsDbl = this.ensureDouble(rhsRes, lines);
            const llvmOp = arithOp === '-' ? 'fsub' : arithOp === '*' ? 'fmul' : arithOp === '/' ? 'fdiv' : 'frem';
            const nextVal = this.nextReg();
            lines.push(`  ${nextVal} = ${llvmOp} double ${curDbl.reg}, ${rhsDbl.reg}`);
            rhsRes = { reg: nextVal, type: 'double', kind: 'number' };
          }
        }
        const boxed = this.boxValue(rhsRes, lines);
        lines.push(`  call void @_tl_index_set(ptr ${tBox.reg}, ptr ${iBox.reg}, ptr ${boxed.reg})`);
        return rhsRes;
      }

      case 'range':
      case 'range_inclusive': {
        const s = this.ensureDouble(this.compileExpr(expr.args[0], env, lines), lines);
        const e = this.ensureDouble(this.compileExpr(expr.args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @_tl_range(double ${s.reg}, double ${e.reg}, i1 ${expr.op === 'range_inclusive' ? 1 : 0})`);
        return { reg, type: 'ptr', kind: 'array' };
      }

      case 'neg': {
        const arg = this.ensureDouble(this.compileExpr(expr.args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = fneg double ${arg.reg}`);
        return { reg, type: 'double', kind: 'number' };
      }

      case '!': {
        const arg = this.ensureBool(this.compileExpr(expr.args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = xor i1 ${arg.reg}, 1`);
        return { reg, type: 'i1', kind: 'bool' };
      }

      case '&&':
      case '||': {
        const leftRaw = this.compileExpr(expr.args[0], env, lines);
        if (leftRaw.terminated) return leftRaw;
        const left = this.ensureBool(leftRaw, lines);
        const leftEndLabel = this.currentBlockLabel;

        const id = this.labelCounter++;
        const rhsLabel = `sc.rhs.${id}`;
        const mergeLabel = `sc.merge.${id}`;
        const shortVal = expr.op === '&&' ? '0' : '1';

        if (expr.op === '&&') {
          lines.push(`  br i1 ${left.reg}, label %${rhsLabel}, label %${mergeLabel}`);
        } else {
          lines.push(`  br i1 ${left.reg}, label %${mergeLabel}, label %${rhsLabel}`);
        }

        lines.push(`${rhsLabel}:`);
        this.currentBlockLabel = rhsLabel;
        const rightRaw = this.compileExpr(expr.args[1], env, lines);
        if (rightRaw.terminated) {
          lines.push(`${mergeLabel}:`);
          this.currentBlockLabel = mergeLabel;
          return { reg: shortVal, type: 'i1', kind: 'bool' };
        }
        const right = this.ensureBool(rightRaw, lines);
        const rightEndLabel = this.currentBlockLabel;
        lines.push(`  br label %${mergeLabel}`);

        lines.push(`${mergeLabel}:`);
        this.currentBlockLabel = mergeLabel;
        const reg = this.nextReg();
        lines.push(
          `  ${reg} = phi i1 [ ${shortVal}, %${leftEndLabel} ], [ ${right.reg}, %${rightEndLabel} ]`
        );
        return { reg, type: 'i1', kind: 'bool' };
      }

      case '+':
      case '-':
      case '*':
      case '/':
      case '%': {
        const left = this.compileExpr(expr.args[0], env, lines);
        if (left.terminated) return left;
        const right = this.compileExpr(expr.args[1], env, lines);
        if (right.terminated) return right;

        if (expr.op === '+' && (left.kind === 'string' || right.kind === 'string')) {
          return this.emitStringConcat(left, right, lines);
        }

        if (
          expr.op === '+' &&
          left.type === 'ptr' &&
          right.type === 'ptr' &&
          (left.kind === 'any' || right.kind === 'any')
        ) {
          const reg = this.nextReg();
          lines.push(`  ${reg} = call ptr @_tl_add_any(ptr ${left.reg}, ptr ${right.reg})`);
          return { reg, type: 'ptr', kind: 'any' };
        }

        const lNum = this.ensureDouble(left, lines);
        const rNum = this.ensureDouble(right, lines);
        const opMap: Record<string, string> = {
          '+': 'fadd',
          '-': 'fsub',
          '*': 'fmul',
          '/': 'fdiv',
          '%': 'frem',
        };
        const reg = this.nextReg();
        lines.push(`  ${reg} = ${opMap[expr.op]} double ${lNum.reg}, ${rNum.reg}`);
        return { reg, type: 'double', kind: 'number' };
      }

      case '<':
      case '<=':
      case '>':
      case '>=':
      case '==':
      case '!=': {
        const left = this.compileExpr(expr.args[0], env, lines);
        if (left.terminated) return left;
        const right = this.compileExpr(expr.args[1], env, lines);
        if (right.terminated) return right;

        if ((expr.op === '==' || expr.op === '!=') && (left.type === 'ptr' || right.type === 'ptr')) {
          const lBox = this.boxValue(left, lines);
          const rBox = this.boxValue(right, lines);
          const eqReg = this.nextReg();
          lines.push(`  ${eqReg} = call i1 @_tl_eq_any(ptr ${lBox.reg}, ptr ${rBox.reg})`);
          if (expr.op === '!=') {
            const neqReg = this.nextReg();
            lines.push(`  ${neqReg} = xor i1 ${eqReg}, 1`);
            return { reg: neqReg, type: 'i1', kind: 'bool' };
          }
          return { reg: eqReg, type: 'i1', kind: 'bool' };
        }

        if ((expr.op === '==' || expr.op === '!=') && left.type === 'i1' && right.type === 'i1') {
          const reg = this.nextReg();
          lines.push(`  ${reg} = icmp ${expr.op === '==' ? 'eq' : 'ne'} i1 ${left.reg}, ${right.reg}`);
          return { reg, type: 'i1', kind: 'bool' };
        }

        const lNum = this.ensureDouble(left, lines);
        const rNum = this.ensureDouble(right, lines);
        const predMap: Record<string, string> = {
          '<': 'olt',
          '<=': 'ole',
          '>': 'ogt',
          '>=': 'oge',
          '==': 'oeq',
          '!=': 'one',
        };
        const cmpReg = this.nextReg();
        lines.push(`  ${cmpReg} = fcmp ${predMap[expr.op]} double ${lNum.reg}, ${rNum.reg}`);
        return { reg: cmpReg, type: 'i1', kind: 'bool' };
      }

      default:
        return { reg: '0.0', type: 'double', kind: 'number' };
    }
  }

  private compileIf(
    condExpr: CoreExpr,
    thenExpr: CoreExpr,
    elseExpr: CoreExpr | undefined,
    env: Map<string, VarBinding>,
    lines: string[]
  ): CompiledVal {
    const condRaw = this.compileExpr(condExpr, env, lines);
    if (condRaw.terminated) return condRaw;
    const cond = this.ensureBool(condRaw, lines);

    const id = this.labelCounter++;
    const thenLabel = `then.${id}`;
    const elseLabel = `else.${id}`;
    const mergeLabel = `merge.${id}`;

    lines.push(`  br i1 ${cond.reg}, label %${thenLabel}, label %${elseLabel}`);

    // Then branch
    lines.push(`${thenLabel}:`);
    this.currentBlockLabel = thenLabel;
    const thenRes = this.compileExpr(thenExpr, new Map(env), lines);
    const thenEndBlock = this.currentBlockLabel;
    const thenBrIdx = lines.length;
    if (!thenRes.terminated) {
      lines.push(`  br label %${mergeLabel}`);
    }

    // Else branch
    lines.push(`${elseLabel}:`);
    this.currentBlockLabel = elseLabel;
    const hasExplicitElse = elseExpr && !(elseExpr.kind === 'e_lit' && elseExpr.value === null);
    let elseRes: CompiledVal;
    if (hasExplicitElse) {
      elseRes = this.compileExpr(elseExpr!, new Map(env), lines);
    } else {
      elseRes = {
        reg: this.defaultLiteralFor(thenRes.type),
        type: thenRes.type,
        kind: thenRes.kind,
      };
    }
    const elseEndBlock = this.currentBlockLabel;
    const elseBrIdx = lines.length;
    if (!elseRes.terminated) {
      lines.push(`  br label %${mergeLabel}`);
    }

    if (thenRes.terminated && elseRes.terminated) {
      return {
        reg: this.defaultLiteralFor(this.currentFnRetType === 'i32' ? 'double' : this.currentFnRetType),
        type: this.currentFnRetType === 'i32' ? 'double' : this.currentFnRetType,
        kind: this.currentFnRetKind,
        terminated: true,
      };
    }

    // Align branch types if both reach merge with different LLVM types
    let mergeType: LLVMType = thenRes.terminated ? elseRes.type : thenRes.type;
    let mergeKind: ValueKind = thenRes.terminated ? elseRes.kind : thenRes.kind;
    let finalThenReg = thenRes.reg;
    let finalElseReg = elseRes.reg;

    if (!thenRes.terminated && !elseRes.terminated && thenRes.type !== elseRes.type) {
      mergeType = 'ptr';
      mergeKind = 'any';
      if (thenRes.type !== 'ptr') {
        const extra: string[] = [];
        const boxed = this.boxValue(thenRes, extra);
        lines.splice(thenBrIdx, 0, ...extra);
        finalThenReg = boxed.reg;
      }
      if (elseRes.type !== 'ptr') {
        const extra: string[] = [];
        const boxed = this.boxValue(elseRes, extra);
        // Offset by any lines spliced above
        const shift = thenRes.type !== 'ptr' ? 1 : 0;
        lines.splice(elseBrIdx + shift, 0, ...extra);
        finalElseReg = boxed.reg;
      }
    }

    lines.push(`${mergeLabel}:`);
    this.currentBlockLabel = mergeLabel;

    if (thenRes.terminated) {
      return { reg: finalElseReg, type: mergeType, kind: mergeKind };
    }
    if (elseRes.terminated) {
      return { reg: finalThenReg, type: mergeType, kind: mergeKind };
    }

    const phiReg = this.nextReg();
    lines.push(
      `  ${phiReg} = phi ${mergeType} [ ${finalThenReg}, %${thenEndBlock} ], [ ${finalElseReg}, %${elseEndBlock} ]`
    );
    return { reg: phiReg, type: mergeType, kind: mergeKind };
  }

  private compileWhile(
    condExpr: CoreExpr,
    bodyExpr: CoreExpr,
    env: Map<string, VarBinding>,
    lines: string[]
  ): CompiledVal {
    const id = this.labelCounter++;
    const condLabel = `while.cond.${id}`;
    const bodyLabel = `while.body.${id}`;
    const mergeLabel = `while.merge.${id}`;

    lines.push(`  br label %${condLabel}`);

    lines.push(`${condLabel}:`);
    this.currentBlockLabel = condLabel;
    const condRaw = this.compileExpr(condExpr, env, lines);
    const cond = this.ensureBool(condRaw, lines);
    lines.push(`  br i1 ${cond.reg}, label %${bodyLabel}, label %${mergeLabel}`);

    lines.push(`${bodyLabel}:`);
    this.currentBlockLabel = bodyLabel;
    this.loopStack.push({ breakLabel: mergeLabel, continueLabel: condLabel });
    const bodyRes = this.compileExpr(bodyExpr, new Map(env), lines);
    this.loopStack.pop();
    if (!bodyRes.terminated) {
      lines.push(`  br label %${condLabel}`);
    }

    lines.push(`${mergeLabel}:`);
    this.currentBlockLabel = mergeLabel;
    return { reg: '0.0', type: 'double', kind: 'number' };
  }

  private compileFor(
    condExpr: CoreExpr,
    updateExpr: CoreExpr,
    bodyExpr: CoreExpr,
    env: Map<string, VarBinding>,
    lines: string[]
  ): CompiledVal {
    const id = this.labelCounter++;
    const condLabel = `for.cond.${id}`;
    const bodyLabel = `for.body.${id}`;
    const stepLabel = `for.step.${id}`;
    const mergeLabel = `for.merge.${id}`;

    lines.push(`  br label %${condLabel}`);

    lines.push(`${condLabel}:`);
    this.currentBlockLabel = condLabel;
    const condRaw = this.compileExpr(condExpr, env, lines);
    const cond = this.ensureBool(condRaw, lines);
    lines.push(`  br i1 ${cond.reg}, label %${bodyLabel}, label %${mergeLabel}`);

    lines.push(`${bodyLabel}:`);
    this.currentBlockLabel = bodyLabel;
    this.loopStack.push({ breakLabel: mergeLabel, continueLabel: stepLabel });
    const bodyRes = this.compileExpr(bodyExpr, new Map(env), lines);
    this.loopStack.pop();
    if (!bodyRes.terminated) {
      lines.push(`  br label %${stepLabel}`);
    }

    lines.push(`${stepLabel}:`);
    this.currentBlockLabel = stepLabel;
    const updRes = this.compileExpr(updateExpr, env, lines);
    if (!updRes.terminated) {
      lines.push(`  br label %${condLabel}`);
    }

    lines.push(`${mergeLabel}:`);
    this.currentBlockLabel = mergeLabel;
    return { reg: '0.0', type: 'double', kind: 'number' };
  }

  private compileSwitch(
    args: CoreExpr[],
    env: Map<string, VarBinding>,
    lines: string[]
  ): CompiledVal {
    const discExpr = args[0];
    const caseCount = Number((args[1] as any)?.value ?? 0);
    const defaultExpr = args[args.length - 1];

    const clauses: { vals: CoreExpr[]; body: CoreExpr }[] = [];
    let cursor = 2;
    for (let i = 0; i < caseCount; i++) {
      const valCount = Number((args[cursor++] as any)?.value ?? 0);
      const vals: CoreExpr[] = [];
      for (let v = 0; v < valCount; v++) {
        vals.push(args[cursor++]);
      }
      const body = args[cursor++];
      clauses.push({ vals, body });
    }

    const disc = this.compileExpr(discExpr, env, lines);
    if (disc.terminated) return disc;

    const id = this.labelCounter++;
    const mergeLabel = `switch.merge.${id}`;
    const defaultLabel = `switch.default.${id}`;

    const phiInfos: { reg: string; type: LLVMType; kind: ValueKind; label: string; brIdx: number }[] = [];

    const firstCondLabel = clauses.length > 0 ? `switch.cond.${id}_0_0` : defaultLabel;
    lines.push(`  br label %${firstCondLabel}`);

    // Emit condition chain for each clause -> jumps to switch.case.{id}_{cIdx} on match
    for (let cIdx = 0; cIdx < clauses.length; cIdx++) {
      const clause = clauses[cIdx];
      const caseLabel = `switch.case.${id}_${cIdx}`;
      const nextClauseCondLabel =
        cIdx + 1 < clauses.length ? `switch.cond.${id}_${cIdx + 1}_0` : defaultLabel;

      for (let vIdx = 0; vIdx < clause.vals.length; vIdx++) {
        const condLabel = `switch.cond.${id}_${cIdx}_${vIdx}`;
        const nextCondLabel =
          vIdx + 1 < clause.vals.length ? `switch.cond.${id}_${cIdx}_${vIdx + 1}` : nextClauseCondLabel;

        lines.push(`${condLabel}:`);
        this.currentBlockLabel = condLabel;

        const caseVal = this.compileExpr(clause.vals[vIdx], env, lines);
        let cond: CompiledVal;
        if (disc.type === 'ptr' || caseVal.type === 'ptr') {
          const lb = this.boxValue(disc, lines);
          const rb = this.boxValue(caseVal, lines);
          const eq = this.nextReg();
          lines.push(`  ${eq} = call i1 @_tl_eq_any(ptr ${lb.reg}, ptr ${rb.reg})`);
          cond = { reg: eq, type: 'i1', kind: 'bool' };
        } else {
          const ld = this.ensureDouble(disc, lines);
          const rd = this.ensureDouble(caseVal, lines);
          const eq = this.nextReg();
          lines.push(`  ${eq} = fcmp oeq double ${ld.reg}, ${rd.reg}`);
          cond = { reg: eq, type: 'i1', kind: 'bool' };
        }
        lines.push(`  br i1 ${cond.reg}, label %${caseLabel}, label %${nextCondLabel}`);
      }
    }

    // Emit case bodies sequentially with continue -> fallthrough to next case body
    for (let cIdx = 0; cIdx < clauses.length; cIdx++) {
      const clause = clauses[cIdx];
      const caseLabel = `switch.case.${id}_${cIdx}`;
      const fallthroughLabel =
        cIdx + 1 < clauses.length ? `switch.case.${id}_${cIdx + 1}` : defaultLabel;

      lines.push(`${caseLabel}:`);
      this.currentBlockLabel = caseLabel;
      this.loopStack.push({ breakLabel: mergeLabel, continueLabel: fallthroughLabel });
      const bodyRes = this.compileExpr(clause.body, new Map(env), lines);
      this.loopStack.pop();

      const endLabel = this.currentBlockLabel;
      const brIdx = lines.length;
      if (!bodyRes.terminated) {
        lines.push(`  br label %${mergeLabel}`);
        phiInfos.push({ reg: bodyRes.reg, type: bodyRes.type, kind: bodyRes.kind, label: endLabel, brIdx });
      }
    }

    lines.push(`${defaultLabel}:`);
    this.currentBlockLabel = defaultLabel;
    this.loopStack.push({ breakLabel: mergeLabel, continueLabel: mergeLabel });
    const defRes = this.compileExpr(defaultExpr, new Map(env), lines);
    this.loopStack.pop();
    const defEnd = this.currentBlockLabel;
    const defBrIdx = lines.length;
    if (!defRes.terminated) {
      lines.push(`  br label %${mergeLabel}`);
      phiInfos.push({ reg: defRes.reg, type: defRes.type, kind: defRes.kind, label: defEnd, brIdx: defBrIdx });
    }

    if (phiInfos.length === 0) {
      return {
        reg: this.defaultLiteralFor(this.currentFnRetType === 'i32' ? 'double' : this.currentFnRetType),
        type: this.currentFnRetType === 'i32' ? 'double' : this.currentFnRetType,
        kind: this.currentFnRetKind,
        terminated: true,
      };
    }

    const { mergeType, mergeKind, entries } = this.normalizePhiEntries(phiInfos, lines);
    lines.push(`${mergeLabel}:`);
    this.currentBlockLabel = mergeLabel;
    const phiReg = this.nextReg();
    lines.push(`  ${phiReg} = phi ${mergeType} ${entries.map(e => `[ ${e.reg}, %${e.label} ]`).join(', ')}`);
    return { reg: phiReg, type: mergeType, kind: mergeKind };
  }

  private compileLambda(
    expr: CoreExpr,
    env: Map<string, VarBinding>,
    lines: string[]
  ): CompiledVal {
    const params: { name: string; type?: CoreType }[] = [];
    let curr: CoreExpr = expr;
    let retCoreType: CoreType | undefined;
    while (curr.kind === 'e_lam') {
      params.push({ name: curr.param, type: curr.paramType });
      if (curr.returnType) retCoreType = curr.returnType;
      const stop = Boolean(curr.isGroupEnd);
      curr = curr.body;
      if (stop) break;
    }
    const body = curr;

    // Find free variables referenced inside lambda body
    const bound = new Set<string>(params.map(p => p.name));
    const freeVars = Array.from(this.collectFreeVars(body, bound)).filter(v => env.has(v));

    const effectiveParams =
      params.length === 1 && params[0].name === '_unit' ? [] : params;

    const lambdaId = this.lambdaCounter++;
    const lambdaName = `.lambda_${lambdaId}`;

    const paramLLVMInfos = effectiveParams.map(p =>
      p.type ? this.coreTypeToLLVM(p.type) : { type: 'ptr' as const, kind: 'any' as const }
    );

    // Emit closure helper function into this.helperDecls using uniform boxed ptr ABI
    // so C runtime callbacks (_tl_call_closure_argv, Array_map, etc.) and WebAssembly
    // call_indirect type checks always match (ptr env, ptr arg0, ...) -> ptr.
    const savedReg = this.regCounter;
    const savedBlock = this.currentBlockLabel;
    const savedSlots = this.usedSlotNames;
    const savedRetType = this.currentFnRetType;
    const savedRetKind = this.currentFnRetKind;
    const savedLoops = this.loopStack;

    this.regCounter = 1;
    this.currentBlockLabel = 'entry';
    this.usedSlotNames = new Set();
    this.currentFnRetType = 'ptr';
    this.currentFnRetKind = 'any';
    this.loopStack = [];

    const lambdaLines: string[] = [];
    const llvmParamDecls = ['ptr %__env'];
    const lambdaEnv = new Map<string, VarBinding>();

    for (let i = 0; i < effectiveParams.length; i++) {
      const p = effectiveParams[i];
      const argReg = `%arg.${this.sanitizeIdent(p.name)}`;
      llvmParamDecls.push(`ptr ${argReg}`);
    }

    lambdaLines.push(`define internal ptr @${lambdaName}(${llvmParamDecls.join(', ')}) {`);
    lambdaLines.push('entry:');

    for (let i = 0; i < effectiveParams.length; i++) {
      const p = effectiveParams[i];
      const info = paramLLVMInfos[i];
      const argReg = `%arg.${this.sanitizeIdent(p.name)}`;
      const needsCell = this.capturedVarNames.has(p.name) && this.assignedVarNames.has(p.name);
      if (needsCell) {
        const cell = this.nextReg();
        lambdaLines.push(`  ${cell} = call ptr @_tl_cell_new(ptr ${argReg})`);
        const addrSlot = this.allocUniqueSlot(p.name, 'addr');
        lambdaLines.push(`  ${addrSlot} = alloca ptr`);
        lambdaLines.push(`  store ptr ${cell}, ptr ${addrSlot}`);
        lambdaEnv.set(p.name, { slot: addrSlot, type: info.type, kind: info.kind, isCell: true });
      } else {
        const converted = this.convertToType(
          { reg: argReg, type: 'ptr', kind: 'any' },
          info.type,
          info.kind,
          lambdaLines
        );
        const addrSlot = this.allocUniqueSlot(p.name, 'addr');
        lambdaLines.push(`  ${addrSlot} = alloca ${info.type}`);
        lambdaLines.push(`  store ${info.type} ${converted.reg}, ptr ${addrSlot}`);
        lambdaEnv.set(p.name, { slot: addrSlot, type: info.type, kind: info.kind });
      }
    }

    // Restore captured variables from %__env
    for (let i = 0; i < freeVars.length; i++) {
      const capName = freeVars[i];
      const outerBinding = env.get(capName)!;
      const capRaw = this.nextReg();
      lambdaLines.push(`  ${capRaw} = call ptr @_tl_env_get(ptr %__env, i32 ${i})`);
      if (outerBinding.isCell) {
        const slot = this.allocUniqueSlot(capName, 'var');
        lambdaLines.push(`  ${slot} = alloca ptr`);
        lambdaLines.push(`  store ptr ${capRaw}, ptr ${slot}`);
        lambdaEnv.set(capName, {
          slot,
          type: outerBinding.type,
          kind: outerBinding.kind,
          isCell: true,
        });
      } else {
        const conv = this.convertToType(
          { reg: capRaw, type: 'ptr', kind: 'any' },
          outerBinding.type,
          outerBinding.kind,
          lambdaLines
        );
        const slot = this.allocUniqueSlot(capName, 'var');
        lambdaLines.push(`  ${slot} = alloca ${outerBinding.type}`);
        lambdaLines.push(`  store ${outerBinding.type} ${conv.reg}, ptr ${slot}`);
        lambdaEnv.set(capName, { slot, type: outerBinding.type, kind: outerBinding.kind });
      }
    }

    const bodyRes = this.compileExpr(body, lambdaEnv, lambdaLines);
    if (!bodyRes.terminated) {
      const retConv = this.boxValue(bodyRes, lambdaLines);
      lambdaLines.push(`  ret ptr ${retConv.reg}`);
    }
    lambdaLines.push('}');
    this.helperDecls.push(lambdaLines.join('\n'), '');

    this.regCounter = savedReg;
    this.currentBlockLabel = savedBlock;
    this.usedSlotNames = savedSlots;
    this.currentFnRetType = savedRetType;
    this.currentFnRetKind = savedRetKind;
    this.loopStack = savedLoops;

    // Emit capture packing + closure creation at call site
    let envReg = 'null';
    if (freeVars.length > 0) {
      envReg = this.nextReg();
      lines.push(`  ${envReg} = call ptr @_tl_env_alloc(i32 ${freeVars.length})`);
      for (let i = 0; i < freeVars.length; i++) {
        const capName = freeVars[i];
        const binding = env.get(capName)!;
        if (binding.isCell) {
          const cellPtr = this.nextReg();
          lines.push(`  ${cellPtr} = load ptr, ptr ${binding.slot}`);
          lines.push(`  call void @_tl_env_set(ptr ${envReg}, i32 ${i}, ptr ${cellPtr})`);
        } else {
          const loaded = this.nextReg();
          lines.push(`  ${loaded} = load ${binding.type}, ptr ${binding.slot}`);
          const boxed = this.boxValue({ reg: loaded, type: binding.type, kind: binding.kind }, lines);
          lines.push(`  call void @_tl_env_set(ptr ${envReg}, i32 ${i}, ptr ${boxed.reg})`);
        }
      }
    }

    const closReg = this.nextReg();
    lines.push(`  ${closReg} = call ptr @_tl_make_closure(ptr @${lambdaName}, ptr ${envReg})`);
    return { reg: closReg, type: 'ptr', kind: 'closure' };
  }

  private getOrEmitFnThunk(fnName: string): string {
    const existing = this.fnThunks.get(fnName);
    if (existing) return existing;

    const sig = this.funcSigs.get(fnName);
    if (!sig || (sig.retType === 'ptr' && sig.paramTypes.every(t => t === 'ptr'))) {
      return fnName;
    }

    const thunkName = `.thunk.${this.sanitizeIdent(fnName)}`;
    this.fnThunks.set(fnName, thunkName);

    const savedReg = this.regCounter;
    this.regCounter = 1;

    const tLines: string[] = [];
    const paramDecls = sig.paramTypes.map((_, i) => `ptr %raw.${i}`);
    tLines.push(`define internal ptr @${thunkName}(${paramDecls.join(', ')}) {`);
    tLines.push('entry:');

    const callArgs: string[] = [];
    for (let i = 0; i < sig.paramTypes.length; i++) {
      const pType = sig.paramTypes[i];
      const pKind = sig.paramKinds[i];
      const conv = this.convertToType(
        { reg: `%raw.${i}`, type: 'ptr', kind: 'any' },
        pType,
        pKind,
        tLines
      );
      callArgs.push(`${pType} ${conv.reg}`);
    }

    const resReg = this.nextReg();
    tLines.push(`  ${resReg} = call ${sig.retType} @${fnName}(${callArgs.join(', ')})`);
    const boxed = this.boxValue({ reg: resReg, type: sig.retType, kind: sig.retKind }, tLines);
    tLines.push(`  ret ptr ${boxed.reg}`);
    tLines.push('}');

    this.helperDecls.push(tLines.join('\n'), '');
    this.regCounter = savedReg;
    return thunkName;
  }

  private getOrEmitExternThunk(extName: string): string {
    const cacheKey = `__extern:${extName}`;
    const existing = this.fnThunks.get(cacheKey);
    if (existing) return existing;

    const sig = this.externSigs.get(extName)!;
    const thunkName = `.extern_thunk.${this.sanitizeIdent(extName)}`;
    this.fnThunks.set(cacheKey, thunkName);

    const savedReg = this.regCounter;
    this.regCounter = 1;

    const tLines: string[] = [];
    const paramDecls = sig.paramTypes.map((_, i) => `ptr %raw.${i}`);
    tLines.push(`define internal ptr @${thunkName}(${paramDecls.join(', ')}) {`);
    tLines.push('entry:');

    const callArgs: string[] = [];
    for (let i = 0; i < sig.paramTypes.length; i++) {
      callArgs.push(
        this.marshalToExternArg(
          { reg: `%raw.${i}`, type: 'ptr', kind: 'any' },
          sig.paramTypes[i],
          sig.paramKinds[i],
          tLines
        )
      );
    }

    if (sig.retType === 'void') {
      tLines.push(`  call void @${sig.cSymbol}(${callArgs.join(', ')})`);
      tLines.push('  ret ptr null');
    } else {
      const resReg = this.nextReg();
      tLines.push(`  ${resReg} = call ${sig.retType} @${sig.cSymbol}(${callArgs.join(', ')})`);
      let val: CompiledVal;
      if (sig.retType === 'i32' || sig.retType === 'i64') {
        const dblReg = this.nextReg();
        tLines.push(`  ${dblReg} = sitofp ${sig.retType} ${resReg} to double`);
        val = { reg: dblReg, type: 'double', kind: 'number' };
      } else if (sig.retType === 'float') {
        const dblReg = this.nextReg();
        tLines.push(`  ${dblReg} = fpext float ${resReg} to double`);
        val = { reg: dblReg, type: 'double', kind: 'number' };
      } else {
        val = { reg: resReg, type: sig.retType, kind: sig.retKind };
      }
      const boxed = this.boxValue(val, tLines);
      tLines.push(`  ret ptr ${boxed.reg}`);
    }
    tLines.push('}');

    this.helperDecls.push(tLines.join('\n'), '');
    this.regCounter = savedReg;
    return thunkName;
  }

  private getOrEmitBuiltinThunk(name: string): string | null {
    const specs: Record<string, { sym: string; params: LLVMType[]; paramKinds: ValueKind[]; ret: LLVMType | 'void'; retKind: ValueKind }> = {
      IO_readLine: { sym: 'IO_readLine', params: [], paramKinds: [], ret: 'ptr', retKind: 'string' },
      IO_readAll: { sym: 'IO_readAll', params: [], paramKinds: [], ret: 'ptr', retKind: 'string' },
      IO_prompt: { sym: 'IO_prompt', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'string' },
      IO_eprintln: { sym: 'IO_eprintln', params: ['ptr'], paramKinds: ['string'], ret: 'void', retKind: 'number' },
      String_trim: { sym: 'String_trim', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'string' },
      String_toUpperCase: { sym: 'String_toUpperCase', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'string' },
      String_toLowerCase: { sym: 'String_toLowerCase', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'string' },
      String_isEmpty: { sym: 'String_isEmpty', params: ['ptr'], paramKinds: ['string'], ret: 'i1', retKind: 'bool' },
      Math_abs: { sym: 'Math_abs', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Math_sqrt: { sym: 'Math_sqrt', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Math_floor: { sym: 'Math_floor', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Math_ceil: { sym: 'Math_ceil', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Math_round: { sym: 'Math_round', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Math_tan: { sym: 'Math_tan', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Math_asin: { sym: 'Math_asin', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Math_acos: { sym: 'Math_acos', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Math_atan: { sym: 'Math_atan', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Math_hypot: { sym: 'Math_hypot', params: ['double', 'double'], paramKinds: ['number', 'number'], ret: 'double', retKind: 'number' },
      Math_clamp: { sym: 'Math_clamp', params: ['double', 'double', 'double'], paramKinds: ['number', 'number', 'number'], ret: 'double', retKind: 'number' },
      Math_lerp: { sym: 'Math_lerp', params: ['double', 'double', 'double'], paramKinds: ['number', 'number', 'number'], ret: 'double', retKind: 'number' },
      Math_sign: { sym: 'Math_sign', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Math_trunc: { sym: 'Math_trunc', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Math_fract: { sym: 'Math_fract', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Math_degToRad: { sym: 'Math_degToRad', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Math_radToDeg: { sym: 'Math_radToDeg', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Some: { sym: 'Option_Some', params: ['ptr'], paramKinds: ['any'], ret: 'ptr', retKind: 'adt' },
      Option_Some: { sym: 'Option_Some', params: ['ptr'], paramKinds: ['any'], ret: 'ptr', retKind: 'adt' },
      Ok: { sym: 'Result_Ok', params: ['ptr'], paramKinds: ['any'], ret: 'ptr', retKind: 'adt' },
      Result_Ok: { sym: 'Result_Ok', params: ['ptr'], paramKinds: ['any'], ret: 'ptr', retKind: 'adt' },
      Err: { sym: 'Result_Err', params: ['ptr'], paramKinds: ['any'], ret: 'ptr', retKind: 'adt' },
      Result_Err: { sym: 'Result_Err', params: ['ptr'], paramKinds: ['any'], ret: 'ptr', retKind: 'adt' },
      Left: { sym: 'Either_Left', params: ['ptr'], paramKinds: ['any'], ret: 'ptr', retKind: 'adt' },
      Either_Left: { sym: 'Either_Left', params: ['ptr'], paramKinds: ['any'], ret: 'ptr', retKind: 'adt' },
      Right: { sym: 'Either_Right', params: ['ptr'], paramKinds: ['any'], ret: 'ptr', retKind: 'adt' },
      Either_Right: { sym: 'Either_Right', params: ['ptr'], paramKinds: ['any'], ret: 'ptr', retKind: 'adt' },
      Path_normalize: { sym: 'Path_normalize', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'string' },
      Path_dirname: { sym: 'Path_dirname', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'string' },
      Path_basename: { sym: 'Path_basename', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'string' },
      Path_extname: { sym: 'Path_extname', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'string' },
      Path_stem: { sym: 'Path_stem', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'string' },
      Path_isAbsolute: { sym: 'Path_isAbsolute', params: ['ptr'], paramKinds: ['string'], ret: 'i1', retKind: 'bool' },
      Path_split: { sym: 'Path_split', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'array' },
      Path_joinAll: { sym: 'Path_joinAll', params: ['ptr'], paramKinds: ['array'], ret: 'ptr', retKind: 'string' },
      Path_join: { sym: 'Path_join', params: ['ptr', 'ptr'], paramKinds: ['string', 'string'], ret: 'ptr', retKind: 'string' },
      Path_withExt: { sym: 'Path_withExt', params: ['ptr', 'ptr'], paramKinds: ['string', 'string'], ret: 'ptr', retKind: 'string' },
      Base64_encode: { sym: 'Base64_encode', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'string' },
      Base64_decode: { sym: 'Base64_decode', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'string' },
      Base64_encodeUrl: { sym: 'Base64_encodeUrl', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'string' },
      Base64_decodeUrl: { sym: 'Base64_decodeUrl', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'string' },
      Base64_isValid: { sym: 'Base64_isValid', params: ['ptr'], paramKinds: ['string'], ret: 'i1', retKind: 'bool' },
      URL_parse: { sym: 'URL_parse', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'record' },
      URL_format: { sym: 'URL_format', params: ['ptr'], paramKinds: ['any'], ret: 'ptr', retKind: 'string' },
      URL_encode: { sym: 'URL_encode', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'string' },
      URL_decode: { sym: 'URL_decode', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'string' },
      URL_parseQuery: { sym: 'URL_parseQuery', params: ['ptr'], paramKinds: ['string'], ret: 'ptr', retKind: 'any' },
      URL_buildQuery: { sym: 'URL_buildQuery', params: ['ptr'], paramKinds: ['any'], ret: 'ptr', retKind: 'string' },
      URL_getParam: { sym: 'URL_getParam', params: ['ptr', 'ptr'], paramKinds: ['string', 'string'], ret: 'ptr', retKind: 'string' },
      URL_hasParam: { sym: 'URL_hasParam', params: ['ptr', 'ptr'], paramKinds: ['string', 'string'], ret: 'i1', retKind: 'bool' },
      URL_isValid: { sym: 'URL_isValid', params: ['ptr'], paramKinds: ['string'], ret: 'i1', retKind: 'bool' },
      Time_now: { sym: 'Time_now', params: [], paramKinds: [], ret: 'double', retKind: 'number' },
      Time_nowSeconds: { sym: 'Time_nowSeconds', params: [], paramKinds: [], ret: 'double', retKind: 'number' },
      Time_year: { sym: 'Time_year', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Time_month: { sym: 'Time_month', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Time_day: { sym: 'Time_day', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Time_hours: { sym: 'Time_hours', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Time_minutes: { sym: 'Time_minutes', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Time_seconds: { sym: 'Time_seconds', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Time_weekday: { sym: 'Time_weekday', params: ['double'], paramKinds: ['number'], ret: 'double', retKind: 'number' },
      Time_formatIso: { sym: 'Time_formatIso', params: ['double'], paramKinds: ['number'], ret: 'ptr', retKind: 'string' },
      Time_parseIso: { sym: 'Time_parseIso', params: ['ptr'], paramKinds: ['string'], ret: 'double', retKind: 'number' },
    };
    const spec = specs[name];
    if (!spec) return null;

    const cacheKey = `__builtin:${name}`;
    const existing = this.fnThunks.get(cacheKey);
    if (existing) return existing;

    const thunkName = `.builtin_thunk.${this.sanitizeIdent(name)}`;
    this.fnThunks.set(cacheKey, thunkName);

    const savedReg = this.regCounter;
    this.regCounter = 1;
    const tLines: string[] = [];
    const paramDecls = spec.params.map((_, i) => `ptr %raw.${i}`);
    tLines.push(`define internal ptr @${thunkName}(${paramDecls.join(', ')}) {`);
    tLines.push('entry:');
    const callArgs: string[] = [];
    for (let i = 0; i < spec.params.length; i++) {
      callArgs.push(this.marshalToExternArg({ reg: `%raw.${i}`, type: 'ptr', kind: 'any' }, spec.params[i], spec.paramKinds[i], tLines));
    }
    if (spec.ret === 'void') {
      tLines.push(`  call void @${spec.sym}(${callArgs.join(', ')})`);
      tLines.push('  ret ptr null');
    } else {
      const resReg = this.nextReg();
      tLines.push(`  ${resReg} = call ${spec.ret} @${spec.sym}(${callArgs.join(', ')})`);
      const boxed = this.boxValue({ reg: resReg, type: spec.ret, kind: spec.retKind }, tLines);
      tLines.push(`  ret ptr ${boxed.reg}`);
    }
    tLines.push('}');
    this.helperDecls.push(tLines.join('\n'), '');
    this.regCounter = savedReg;
    return thunkName;
  }

  private emitArgvBuffer(boxedArgs: CompiledVal[], lines: string[]): string {
    if (boxedArgs.length === 0) return 'null';
    const argvPtr = this.nextReg();
    lines.push(`  ${argvPtr} = alloca [${boxedArgs.length} x ptr]`);
    for (let i = 0; i < boxedArgs.length; i++) {
      const slot = this.nextReg();
      lines.push(`  ${slot} = getelementptr inbounds [${boxedArgs.length} x ptr], ptr ${argvPtr}, i32 0, i32 ${i}`);
      lines.push(`  store ptr ${boxedArgs[i].reg}, ptr ${slot}`);
    }
    return argvPtr;
  }

  private analyzeMutabilityAndCaptures(root?: CoreExpr): void {
    this.capturedVarNames = new Set();
    this.assignedVarNames = new Set();
    if (!root) return;
    const visit = (e: CoreExpr | undefined, lamDepth: number, boundDepth: Map<string, number>) => {
      if (!e) return;
      switch (e.kind) {
        case 'e_var': {
          const declDepth = boundDepth.get(e.name);
          if (lamDepth > 0 && declDepth !== undefined && declDepth < lamDepth) {
            this.capturedVarNames.add(e.name);
          }
          break;
        }
        case 'e_lit':
          break;
        case 'e_lam': {
          const nextBound = new Map(boundDepth);
          nextBound.set(e.param, lamDepth + 1);
          visit(e.body, lamDepth + 1, nextBound);
          break;
        }
        case 'e_app':
          visit(e.fn, lamDepth, boundDepth);
          visit(e.arg, lamDepth, boundDepth);
          break;
        case 'e_let': {
          visit(e.val, lamDepth, boundDepth);
          const nextBound = new Map(boundDepth);
          nextBound.set(e.name, lamDepth);
          visit(e.body, lamDepth, nextBound);
          break;
        }
        case 'e_con':
          for (const a of e.args) visit(a, lamDepth, boundDepth);
          break;
        case 'e_prim':
          if (e.op === 'assign') {
            const targetName = String((e.args[0] as any)?.value ?? '');
            if (targetName) {
              this.assignedVarNames.add(targetName);
              const declDepth = boundDepth.get(targetName);
              if (lamDepth > 0 && declDepth !== undefined && declDepth < lamDepth) {
                this.capturedVarNames.add(targetName);
              }
            }
            visit(e.args[1], lamDepth, boundDepth);
          } else {
            for (const a of e.args) visit(a, lamDepth, boundDepth);
          }
          break;
        case 'e_case':
          visit(e.scrutinee, lamDepth, boundDepth);
          for (const arm of e.arms) {
            const nextBound = new Map(boundDepth);
            for (const bv of arm.boundVars) nextBound.set(bv, lamDepth);
            if (arm.asName) nextBound.set(arm.asName, lamDepth);
            if (arm.guard) visit(arm.guard, lamDepth, nextBound);
            visit(arm.body, lamDepth, nextBound);
          }
          break;
      }
    };
    visit(root, 0, new Map());
  }

  private collectFreeVars(expr: CoreExpr, bound: Set<string>): Set<string> {
    const free = new Set<string>();
    const visit = (e: CoreExpr | undefined, local: Set<string>) => {
      if (!e) return;
      switch (e.kind) {
        case 'e_var':
          if (!local.has(e.name)) free.add(e.name);
          break;
        case 'e_lit':
          break;
        case 'e_lam': {
          const next = new Set(local);
          next.add(e.param);
          visit(e.body, next);
          break;
        }
        case 'e_app':
          visit(e.fn, local);
          visit(e.arg, local);
          break;
        case 'e_let': {
          visit(e.val, local);
          const next = new Set(local);
          next.add(e.name);
          visit(e.body, next);
          break;
        }
        case 'e_con':
          for (const a of e.args) visit(a, local);
          break;
        case 'e_prim':
          if (e.op === 'assign') {
            const targetName = String((e.args[0] as any)?.value ?? '');
            if (targetName && !local.has(targetName)) free.add(targetName);
            visit(e.args[1], local);
          } else {
            for (const a of e.args) visit(a, local);
          }
          break;
        case 'e_case': {
          visit(e.scrutinee, local);
          for (const arm of e.arms) {
            const next = new Set(local);
            for (const bv of arm.boundVars) next.add(bv);
            if (arm.asName) next.add(arm.asName);
            if (arm.guard) visit(arm.guard, next);
            visit(arm.body, next);
          }
          break;
        }
      }
    };
    visit(expr, bound);
    return free;
  }

  private compileApp(
    expr: CoreExpr,
    env: Map<string, VarBinding>,
    lines: string[]
  ): CompiledVal {
    const { callee, args } = this.unrollApp(expr);

    if (callee.kind === 'e_var' && !env.has(callee.name) && !this.globalBindings.has(callee.name)) {
      const name = callee.name;

      // Built-in print / println
      if (name === 'println' || name === 'print') {
        const hasNewline = name === 'println';
        if (args.length > 0) {
          const argRes = this.compileExpr(args[0], env, lines);
          if (argRes.terminated) return argRes;
          this.emitPrint(argRes, hasNewline, lines);
        }
        return { reg: '0.0', type: 'double', kind: 'number' };
      }

      // User-defined top-level / module function call (takes precedence over shadowable builtins)
      if (this.funcSigs.has(name)) {
        const sig = this.funcSigs.get(name)!;
        const actualArgs = args.filter(a => !(a.kind === 'e_lit' && a.value === null && sig.paramTypes.length === 0));
        const argList: string[] = [];
        for (let i = 0; i < sig.paramTypes.length; i++) {
          const aExpr = actualArgs[i];
          const aRes = aExpr
            ? this.compileExpr(aExpr, env, lines, sig.paramKinds[i], sig.paramRecordFields[i])
            : { reg: this.defaultLiteralFor(sig.paramTypes[i]), type: sig.paramTypes[i], kind: sig.paramKinds[i], recordFields: sig.paramRecordFields[i] };
          if (aRes.terminated) return aRes;
          const conv = this.convertToType(aRes, sig.paramTypes[i], sig.paramKinds[i], lines, sig.paramRecordFields[i]);
          argList.push(`${sig.paramTypes[i]} ${conv.reg}`);
        }
        const callReg = this.nextReg();
        lines.push(`  ${callReg} = call ${sig.retType} @${name}(${argList.join(', ')})`);
        return { reg: callReg, type: sig.retType, kind: sig.retKind, recordFields: sig.retRecordFields };
      }

      // Built-in to_string
      if (name === 'to_string' && args.length > 0) {
        const argRes = this.compileExpr(args[0], env, lines);
        if (argRes.terminated) return argRes;
        return this.ensureString(argRes, lines);
      }

      // Built-in concat
      if (name === 'concat' && args.length >= 2) {
        const aRes = this.compileExpr(args[0], env, lines);
        if (aRes.terminated) return aRes;
        const bRes = this.compileExpr(args[1], env, lines);
        if (bRes.terminated) return bRes;
        return this.emitStringConcat(aRes, bRes, lines);
      }

      // Math intrinsics
      const mathUnaryMap: Record<string, string> = {
        Math_sqrt: '@llvm.sqrt.f64',
        sqrt: '@llvm.sqrt.f64',
        Math_floor: '@llvm.floor.f64',
        floor: '@llvm.floor.f64',
        Math_ceil: '@llvm.ceil.f64',
        ceil: '@llvm.ceil.f64',
        Math_abs: '@llvm.fabs.f64',
        abs: '@llvm.fabs.f64',
        fabs: '@llvm.fabs.f64',
        Math_sin: '@llvm.sin.f64',
        sin: '@llvm.sin.f64',
        Math_cos: '@llvm.cos.f64',
        cos: '@llvm.cos.f64',
        Math_round: '@llvm.round.f64',
        round: '@llvm.round.f64',
      };
      if (mathUnaryMap[name] && args.length >= 1) {
        const aRes = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double ${mathUnaryMap[name]}(double ${aRes.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if ((name === 'Math_pow' || name === 'pow') && args.length >= 2) {
        const aRes = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const bRes = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @llvm.pow.f64(double ${aRes.reg}, double ${bRes.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if ((name === 'Math_min' || name === 'min' || name === 'Math_max' || name === 'max' || name === 'Math_atan2' || name === 'atan2' || name === 'Math_hypot' || name === 'hypot') && args.length >= 2) {
        const canonical = name.startsWith('Math_') ? name : `Math_${name}`;
        const aRes = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const bRes = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @${canonical}(double ${aRes.reg}, double ${bRes.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if ((name === 'Math_clamp' || name === 'clamp' || name === 'Math_lerp' || name === 'lerp') && args.length >= 3) {
        const canonical = name.startsWith('Math_') ? name : `Math_${name}`;
        const aRes = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const bRes = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        const cRes = this.ensureDouble(this.compileExpr(args[2], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @${canonical}(double ${aRes.reg}, double ${bRes.reg}, double ${cRes.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if ((name === 'Math_tan' || name === 'tan' || name === 'Math_asin' || name === 'asin' || name === 'Math_acos' || name === 'acos' || name === 'Math_atan' || name === 'atan' || name === 'Math_sign' || name === 'sign' || name === 'Math_trunc' || name === 'trunc' || name === 'Math_fract' || name === 'fract' || name === 'Math_degToRad' || name === 'degToRad' || name === 'Math_radToDeg' || name === 'radToDeg') && args.length >= 1) {
        const canonical = name.startsWith('Math_') ? name : `Math_${name}`;
        const aRes = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @${canonical}(double ${aRes.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if ((name === 'Math_log' || name === 'log') && args.length >= 1) {
        const aRes = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @Math_log(double ${aRes.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (name === 'Math_random' || name === 'random') {
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @Math_random()`);
        return { reg, type: 'double', kind: 'number' };
      }

      // len / Array_len / String_len / length
      if ((name === 'len' || name === 'length' || name === 'Array_len' || name === 'Array_length' || name === 'String_len') && args.length >= 1) {
        const aRes = this.compileExpr(args[0], env, lines);
        if (aRes.terminated) return aRes;
        const boxed = this.boxValue(aRes, lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @len(ptr ${boxed.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }

      // parse_int / parse_float / time_now
      if ((name === 'parse_int' || name === 'String_parseInt') && args.length >= 1) {
        const aRes = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @parse_int(ptr ${aRes.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if ((name === 'parse_float' || name === 'String_parseFloat') && args.length >= 1) {
        const aRes = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @parse_float(ptr ${aRes.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (name === 'time_now' || name === 'Date_now') {
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @time_now()`);
        return { reg, type: 'double', kind: 'number' };
      }

      // Math bitwise helpers
      if (
        (name === 'Math_bitwise_and' ||
          name === 'Math_bitwise_or' ||
          name === 'Math_bitwise_xor' ||
          name === 'Math_bitwise_shl' ||
          name === 'Math_bitwise_shr') &&
        args.length >= 2
      ) {
        const a0 = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const a1 = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @${name}(double ${a0.reg}, double ${a1.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (name === 'Math_bitwise_not' && args.length >= 1) {
        const a0 = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @Math_bitwise_not(double ${a0.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }

      // Collection higher-order helpers (map / filter / flatMap / Array_map / Array_filter / Array_reduce)
      if ((name === 'map' || name === 'filter' || name === 'flatMap' || name === 'Array_map' || name === 'Array_filter') && args.length >= 2) {
        const a0 = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const a1 = this.boxValue(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(ptr ${a0.reg}, ptr ${a1.reg})`);
        return { reg, type: 'ptr', kind: 'array' };
      }
      if (name === 'Array_reduce' && args.length >= 3) {
        const a0 = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const a1 = this.boxValue(this.compileExpr(args[1], env, lines), lines);
        const a2 = this.boxValue(this.compileExpr(args[2], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Array_reduce(ptr ${a0.reg}, ptr ${a1.reg}, ptr ${a2.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }

      // Array stdlib helpers
      if (name === 'Array_push' && args.length >= 2) {
        const a0 = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const a1 = this.boxValue(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Array_push(ptr ${a0.reg}, ptr ${a1.reg})`);
        return { reg, type: 'ptr', kind: 'array' };
      }
      if (name === 'Array_pop' && args.length >= 1) {
        const a0 = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Array_pop(ptr ${a0.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'Array_concat' && args.length >= 2) {
        const a0 = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const a1 = this.boxValue(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Array_concat(ptr ${a0.reg}, ptr ${a1.reg})`);
        return { reg, type: 'ptr', kind: 'array' };
      }
      if ((name === 'Array_slice' || name === 'slice') && args.length >= 2) {
        const a0 = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const start = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        let endReg: string;
        if (args.length >= 3) {
          endReg = this.ensureDouble(this.compileExpr(args[2], env, lines), lines).reg;
        } else {
          endReg = this.nextReg();
          lines.push(`  ${endReg} = call double @len(ptr ${a0.reg})`);
        }
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Array_slice(ptr ${a0.reg}, double ${start.reg}, double ${endReg})`);
        return { reg, type: 'ptr', kind: 'array' };
      }
      if (name === 'Array_join' && args.length >= 1) {
        const a0 = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const delim =
          args.length >= 2
            ? this.ensureString(this.compileExpr(args[1], env, lines), lines)
            : this.emitStringPtr('', lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Array_join(ptr ${a0.reg}, ptr ${delim.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if ((name === 'Array_reverse' || name === 'Array_sort') && args.length >= 1) {
        const a0 = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(ptr ${a0.reg})`);
        return { reg, type: 'ptr', kind: 'array' };
      }
      if (name === 'Array_includes' && args.length >= 2) {
        const a0 = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const a1 = this.boxValue(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call i1 @Array_includes(ptr ${a0.reg}, ptr ${a1.reg})`);
        return { reg, type: 'i1', kind: 'bool' };
      }
      if (name === 'Array_indexOf' && args.length >= 2) {
        const a0 = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const a1 = this.boxValue(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @Array_indexOf(ptr ${a0.reg}, ptr ${a1.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (name === 'Array_find' && args.length >= 2) {
        const a0 = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const a1 = this.boxValue(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Array_find(ptr ${a0.reg}, ptr ${a1.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if ((name === 'Array_some' || name === 'Array_every') && args.length >= 2) {
        const a0 = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const a1 = this.boxValue(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call i1 @${name}(ptr ${a0.reg}, ptr ${a1.reg})`);
        return { reg, type: 'i1', kind: 'bool' };
      }
      if (name === 'Array_flatMap' && args.length >= 2) {
        const a0 = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const a1 = this.boxValue(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Array_flatMap(ptr ${a0.reg}, ptr ${a1.reg})`);
        return { reg, type: 'ptr', kind: 'array' };
      }
      if (name === 'Array_range' && args.length >= 2) {
        const start = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const end = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Array_range(double ${start.reg}, double ${end.reg})`);
        return { reg, type: 'ptr', kind: 'array' };
      }

      // String stdlib helpers
      if (name === 'String_concat' && args.length >= 2) {
        const a0 = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const a1 = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @String_concat(ptr ${a0.reg}, ptr ${a1.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if ((name === 'String_trim' || name === 'String_toUpperCase' || name === 'String_toUpper' || name === 'String_toLowerCase' || name === 'String_toLower') && args.length >= 1) {
        const a0 = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const sym =
          name === 'String_toUpper'
            ? 'String_toUpperCase'
            : name === 'String_toLower'
            ? 'String_toLowerCase'
            : name;
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${sym}(ptr ${a0.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'String_split' && args.length >= 2) {
        const a0 = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const a1 = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @String_split(ptr ${a0.reg}, ptr ${a1.reg})`);
        return { reg, type: 'ptr', kind: 'array' };
      }
      if ((name === 'String_slice' || name === 'String_substring') && args.length >= 2) {
        const a0 = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const start = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        let endReg: string;
        if (args.length >= 3) {
          endReg = this.ensureDouble(this.compileExpr(args[2], env, lines), lines).reg;
        } else {
          endReg = this.nextReg();
          lines.push(`  ${endReg} = call double @len(ptr ${a0.reg})`);
        }
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(ptr ${a0.reg}, double ${start.reg}, double ${endReg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if ((name === 'String_contains' || name === 'String_startsWith' || name === 'String_endsWith') && args.length >= 2) {
        const a0 = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const a1 = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call i1 @${name}(ptr ${a0.reg}, ptr ${a1.reg})`);
        return { reg, type: 'i1', kind: 'bool' };
      }
      if ((name === 'String_indexOf' || name === 'String_lastIndexOf') && args.length >= 2) {
        const a0 = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const a1 = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @${name}(ptr ${a0.reg}, ptr ${a1.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if ((name === 'String_replace' || name === 'String_replaceAll') && args.length >= 3) {
        const a0 = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const a1 = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const a2 = this.ensureString(this.compileExpr(args[2], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(ptr ${a0.reg}, ptr ${a1.reg}, ptr ${a2.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'String_repeat' && args.length >= 2) {
        const a0 = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const count = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @String_repeat(ptr ${a0.reg}, double ${count.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if ((name === 'String_padStart' || name === 'String_padEnd') && args.length >= 2) {
        const a0 = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const targetLen = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        const pad =
          args.length >= 3
            ? this.ensureString(this.compileExpr(args[2], env, lines), lines)
            : this.emitStringPtr(' ', lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(ptr ${a0.reg}, double ${targetLen.reg}, ptr ${pad.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'String_isEmpty' && args.length >= 1) {
        const a0 = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call i1 @String_isEmpty(ptr ${a0.reg})`);
        return { reg, type: 'i1', kind: 'bool' };
      }

      // Map / Set / JSON stdlib helpers
      if (name === 'Map_new') {
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Map_new()`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'Map_set' && args.length >= 3) {
        const m = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const k = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const v = this.boxValue(this.compileExpr(args[2], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Map_set(ptr ${m.reg}, ptr ${k.reg}, ptr ${v.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'Map_get' && args.length >= 2) {
        const m = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const k = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Map_get(ptr ${m.reg}, ptr ${k.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if ((name === 'Map_has' || name === 'Map_delete') && args.length >= 2) {
        const m = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const k = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call i1 @${name}(ptr ${m.reg}, ptr ${k.reg})`);
        return { reg, type: 'i1', kind: 'bool' };
      }
      if ((name === 'Map_keys' || name === 'Map_values' || name === 'Map_entries') && args.length >= 1) {
        const m = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(ptr ${m.reg})`);
        return { reg, type: 'ptr', kind: 'array' };
      }
      if (name === 'Map_size' && args.length >= 1) {
        const m = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @Map_size(ptr ${m.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (name === 'Map_clear' && args.length >= 1) {
        const m = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        lines.push(`  call void @Map_clear(ptr ${m.reg})`);
        return { reg: '0.0', type: 'double', kind: 'number' };
      }

      if (name === 'Set_new') {
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Set_new()`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'Set_add' && args.length >= 2) {
        const s = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const v = this.boxValue(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Set_add(ptr ${s.reg}, ptr ${v.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if ((name === 'Set_has' || name === 'Set_delete') && args.length >= 2) {
        const s = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const v = this.boxValue(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call i1 @${name}(ptr ${s.reg}, ptr ${v.reg})`);
        return { reg, type: 'i1', kind: 'bool' };
      }
      if (name === 'Set_values' && args.length >= 1) {
        const s = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Set_values(ptr ${s.reg})`);
        return { reg, type: 'ptr', kind: 'array' };
      }
      if (name === 'Set_size' && args.length >= 1) {
        const s = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @Set_size(ptr ${s.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (name === 'Set_clear' && args.length >= 1) {
        const s = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        lines.push(`  call void @Set_clear(ptr ${s.reg})`);
        return { reg: '0.0', type: 'double', kind: 'number' };
      }

      if (name === 'JSON_parse' && args.length >= 1) {
        const src = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @JSON_parse(ptr ${src.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'JSON_stringify' && args.length >= 1) {
        const v = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @JSON_stringify(ptr ${v.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }

      // Self-hosting string/OS/FS/IO primitives
      if ((name === 'String_charCodeAt' || name === 'char_code') && args.length >= 1) {
        const s = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const idx =
          args.length >= 2
            ? this.ensureDouble(this.compileExpr(args[1], env, lines), lines)
            : { reg: '0.0', type: 'double' as const, kind: 'number' as const };
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @String_charCodeAt(ptr ${s.reg}, double ${idx.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if ((name === 'String_fromCharCode' || name === 'from_char_code') && args.length >= 1) {
        const code = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @String_fromCharCode(double ${code.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'OS_args' || name === 'args') {
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @OS_args()`);
        return { reg, type: 'ptr', kind: 'array' };
      }
      if (name === 'OS_argCount' || name === 'arg_count') {
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @OS_argCount()`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (name === 'OS_env' && args.length >= 1) {
        const key = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @OS_env(ptr ${key.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if ((name === 'OS_exit' || name === 'exit') && args.length >= 1) {
        const code = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        lines.push(`  call void @OS_exit(double ${code.reg})`);
        return { reg: '0.0', type: 'double', kind: 'number' };
      }
      if ((name === 'FS_readFile' || name === 'read_file') && args.length >= 1) {
        const p = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @FS_readFile(ptr ${p.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if ((name === 'FS_writeFile' || name === 'write_file') && args.length >= 2) {
        const p = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const c = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        lines.push(`  call void @FS_writeFile(ptr ${p.reg}, ptr ${c.reg})`);
        return { reg: '0.0', type: 'double', kind: 'number' };
      }
      if ((name === 'FS_exists' || name === 'FS_mkdir' || name === 'FS_remove') && args.length >= 1) {
        const p = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call i1 @${name}(ptr ${p.reg})`);
        return { reg, type: 'i1', kind: 'bool' };
      }
      if (name === 'FS_readDir' && args.length >= 1) {
        const p = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @FS_readDir(ptr ${p.reg})`);
        return { reg, type: 'ptr', kind: 'array' };
      }
      if ((name === 'IO_eprintln' || name === 'eprintln') && args.length >= 1) {
        const m = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        lines.push(`  call void @IO_eprintln(ptr ${m.reg})`);
        return { reg: '0.0', type: 'double', kind: 'number' };
      }
      if (name === 'IO_readLine' || name === 'IO_readAll') {
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}()`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'IO_prompt' && args.length >= 1) {
        const m = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @IO_prompt(ptr ${m.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'OS_sleep' && args.length >= 1) {
        const ms = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        lines.push(`  call void @OS_sleep(double ${ms.reg})`);
        return { reg: '0.0', type: 'double', kind: 'number' };
      }

      // Network I/O & HTTP/1.1 stdlib helpers
      if (name === 'Net_connect' && args.length >= 2) {
        const h = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const p = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @Net_connect(ptr ${h.reg}, double ${p.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if ((name === 'Net_listen' || name === 'Net_accept' || name === 'Net_localPort') && args.length >= 1) {
        const a = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @${name}(double ${a.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (name === 'Net_send' && args.length >= 2) {
        const s = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const d = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @Net_send(double ${s.reg}, ptr ${d.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if ((name === 'Net_recv' || name === 'Net_recvAll') && args.length >= 2) {
        const s = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const m = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(double ${s.reg}, double ${m.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'Net_close' && args.length >= 1) {
        const s = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        lines.push(`  call void @Net_close(double ${s.reg})`);
        return { reg: '0.0', type: 'double', kind: 'number' };
      }
      if (name === 'Net_setTimeout' && args.length >= 2) {
        const s = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const ms = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call i1 @Net_setTimeout(double ${s.reg}, double ${ms.reg})`);
        return { reg, type: 'i1', kind: 'bool' };
      }
      if (name === 'Net_resolve' && args.length >= 1) {
        const h = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Net_resolve(ptr ${h.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'Net_lastError') {
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Net_lastError()`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'Net_parseUrl' && args.length >= 1) {
        const u = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Net_parseUrl(ptr ${u.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'HTTP_get' && args.length >= 1) {
        const u = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @HTTP_get(ptr ${u.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'HTTP_post' && args.length >= 2) {
        const u = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const b = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @HTTP_post(ptr ${u.reg}, ptr ${b.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'HTTP_request' && args.length >= 4) {
        const m = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const u = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const h = this.boxValue(this.compileExpr(args[2], env, lines), lines);
        const b = this.ensureString(this.compileExpr(args[3], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @HTTP_request(ptr ${m.reg}, ptr ${u.reg}, ptr ${h.reg}, ptr ${b.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'HTTP_readRequest' && args.length >= 1) {
        const s = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @HTTP_readRequest(double ${s.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'HTTP_writeResponse' && args.length >= 4) {
        const s = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const st = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        const b = this.ensureString(this.compileExpr(args[2], env, lines), lines);
        const ct = this.ensureString(this.compileExpr(args[3], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call i1 @HTTP_writeResponse(double ${s.reg}, double ${st.reg}, ptr ${b.reg}, ptr ${ct.reg})`);
        return { reg, type: 'i1', kind: 'bool' };
      }
      if ((name === 'HTTP_urlEncode' || name === 'HTTP_urlDecode') && args.length >= 1) {
        const s = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(ptr ${s.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'HTTP_response' && args.length >= 3) {
        const st = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const b = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const ct = this.ensureString(this.compileExpr(args[2], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @HTTP_response(double ${st.reg}, ptr ${b.reg}, ptr ${ct.reg})`);
        return { reg, type: 'ptr', kind: 'record' };
      }
      if ((name === 'HTTP_text' || name === 'HTTP_json') && args.length >= 2) {
        const st = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const b = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(double ${st.reg}, ptr ${b.reg})`);
        return { reg, type: 'ptr', kind: 'record' };
      }
      if (name === 'HTTP_fetch' && args.length >= 1) {
        const u = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @HTTP_fetch(ptr ${u.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'HTTP_fetchWith' && args.length >= 4) {
        const m = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const u = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const h = this.boxValue(this.compileExpr(args[2], env, lines), lines);
        const b = this.ensureString(this.compileExpr(args[3], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @HTTP_fetchWith(ptr ${m.reg}, ptr ${u.reg}, ptr ${h.reg}, ptr ${b.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'HTTP_serve' && args.length >= 2) {
        const p = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const h = this.boxValue(this.compileExpr(args[1], env, lines), lines);
        lines.push(`  call void @HTTP_serve(double ${p.reg}, ptr ${h.reg})`);
        return { reg: '0.0', type: 'double', kind: 'number' };
      }
      if (name === 'HTTP_serveAsync' && args.length >= 2) {
        const p = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const h = this.boxValue(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @HTTP_serveAsync(double ${p.reg}, ptr ${h.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'HTTP_stopServer' && args.length >= 1) {
        const s = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        lines.push(`  call void @HTTP_stopServer(ptr ${s.reg})`);
        return { reg: '0.0', type: 'double', kind: 'number' };
      }
      if (name === 'HTTP_serverPort' && args.length >= 1) {
        const s = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @HTTP_serverPort(ptr ${s.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }

      // Async / Thread / Channel / Sync concurrency builtins
      if (
        (name === 'Async_spawn' ||
          name === 'Async_resolve' ||
          name === 'Async_await' ||
          name === 'Async_blockOn' ||
          name === 'Async_all' ||
          name === 'Async_race') &&
        args.length >= 1
      ) {
        const a0 = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(ptr ${a0.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'Async_sleep' && args.length >= 1) {
        const ms = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Async_sleep(double ${ms.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'Async_yieldNow') {
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Async_yieldNow()`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if ((name === 'Thread_spawn' || name === 'Thread_join') && args.length >= 1) {
        const a0 = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(ptr ${a0.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'Thread_cpuCount' || name === 'Thread_currentId') {
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @${name}()`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (name === 'Thread_yieldNow') {
        lines.push(`  call void @Thread_yieldNow()`);
        return { reg: '0.0', type: 'double', kind: 'number' };
      }
      if (name === 'Channel_unbounded') {
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Channel_unbounded()`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'Channel_bounded' && args.length >= 1) {
        const cap = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Channel_bounded(double ${cap.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'Channel_send' && args.length >= 2) {
        const ch = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const val = this.boxValue(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call i1 @Channel_send(ptr ${ch.reg}, ptr ${val.reg})`);
        return { reg, type: 'i1', kind: 'bool' };
      }
      if ((name === 'Channel_recv' || name === 'Channel_tryRecv') && args.length >= 1) {
        const ch = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(ptr ${ch.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'Channel_close' && args.length >= 1) {
        const ch = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        lines.push(`  call void @Channel_close(ptr ${ch.reg})`);
        return { reg: '0.0', type: 'double', kind: 'number' };
      }
      if (name === 'Channel_isClosed' && args.length >= 1) {
        const ch = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call i1 @Channel_isClosed(ptr ${ch.reg})`);
        return { reg, type: 'i1', kind: 'bool' };
      }
      if (name === 'Channel_len' && args.length >= 1) {
        const ch = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @Channel_len(ptr ${ch.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (name === 'Sync_newMutex' && args.length >= 1) {
        const init = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Sync_newMutex(ptr ${init.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if ((name === 'Sync_withLock' || name === 'Sync_update') && args.length >= 2) {
        const m = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const fn = this.boxValue(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(ptr ${m.reg}, ptr ${fn.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'Sync_get' && args.length >= 1) {
        const m = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Sync_get(ptr ${m.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'Sync_set' && args.length >= 2) {
        const m = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const v = this.boxValue(this.compileExpr(args[1], env, lines), lines);
        lines.push(`  call void @Sync_set(ptr ${m.reg}, ptr ${v.reg})`);
        return { reg: '0.0', type: 'double', kind: 'number' };
      }
      if (name === 'Sync_newAtomic' && args.length >= 1) {
        const v = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Sync_newAtomic(double ${v.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'Sync_load' && args.length >= 1) {
        const a = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @Sync_load(ptr ${a.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (name === 'Sync_store' && args.length >= 2) {
        const a = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const v = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        lines.push(`  call void @Sync_store(ptr ${a.reg}, double ${v.reg})`);
        return { reg: '0.0', type: 'double', kind: 'number' };
      }
      if (name === 'Sync_add' && args.length >= 2) {
        const a = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const delta = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @Sync_add(ptr ${a.reg}, double ${delta.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (name === 'Sync_compareAndSwap' && args.length >= 3) {
        const a = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const exp = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        const des = this.ensureDouble(this.compileExpr(args[2], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call i1 @Sync_compareAndSwap(ptr ${a.reg}, double ${exp.reg}, double ${des.reg})`);
        return { reg, type: 'i1', kind: 'bool' };
      }

      // Frame arena lifecycle helpers
      if (name === 'tl_frame_begin' || name === 'tl_frame_end') {
        lines.push(`  call void @${name}()`);
        return { reg: '0.0', type: 'double', kind: 'number' };
      }

      // Path stdlib helpers
      if ((name === 'Path_join' || name === 'Path_withExt') && args.length >= 2) {
        const a = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const b = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(ptr ${a.reg}, ptr ${b.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'Path_joinAll' && args.length >= 1) {
        const p = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Path_joinAll(ptr ${p.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (
        (name === 'Path_normalize' ||
          name === 'Path_dirname' ||
          name === 'Path_basename' ||
          name === 'Path_extname' ||
          name === 'Path_stem') &&
        args.length >= 1
      ) {
        const p = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(ptr ${p.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'Path_isAbsolute' && args.length >= 1) {
        const p = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call i1 @Path_isAbsolute(ptr ${p.reg})`);
        return { reg, type: 'i1', kind: 'bool' };
      }
      if (name === 'Path_split' && args.length >= 1) {
        const p = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Path_split(ptr ${p.reg})`);
        return { reg, type: 'ptr', kind: 'array' };
      }

      // Base64 stdlib helpers
      if (
        (name === 'Base64_encode' ||
          name === 'Base64_decode' ||
          name === 'Base64_encodeUrl' ||
          name === 'Base64_decodeUrl') &&
        args.length >= 1
      ) {
        const s = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(ptr ${s.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'Base64_isValid' && args.length >= 1) {
        const s = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call i1 @Base64_isValid(ptr ${s.reg})`);
        return { reg, type: 'i1', kind: 'bool' };
      }

      // URL stdlib helpers
      if (name === 'URL_parse' && args.length >= 1) {
        const s = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @URL_parse(ptr ${s.reg})`);
        return { reg, type: 'ptr', kind: 'record' };
      }
      if (name === 'URL_format' && args.length >= 1) {
        const p = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @URL_format(ptr ${p.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if ((name === 'URL_encode' || name === 'URL_decode') && args.length >= 1) {
        const s = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @${name}(ptr ${s.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'URL_parseQuery' && args.length >= 1) {
        const s = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @URL_parseQuery(ptr ${s.reg})`);
        return { reg, type: 'ptr', kind: 'any' };
      }
      if (name === 'URL_buildQuery' && args.length >= 1) {
        const m = this.boxValue(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @URL_buildQuery(ptr ${m.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'URL_getParam' && args.length >= 2) {
        const u = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const k = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @URL_getParam(ptr ${u.reg}, ptr ${k.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'URL_hasParam' && args.length >= 2) {
        const u = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const k = this.ensureString(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call i1 @URL_hasParam(ptr ${u.reg}, ptr ${k.reg})`);
        return { reg, type: 'i1', kind: 'bool' };
      }
      if (name === 'URL_isValid' && args.length >= 1) {
        const s = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call i1 @URL_isValid(ptr ${s.reg})`);
        return { reg, type: 'i1', kind: 'bool' };
      }

      // Time stdlib helpers
      if (name === 'Time_now' || name === 'Time_nowSeconds') {
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @${name}()`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (name === 'Time_fromParts' && args.length >= 6) {
        const p: string[] = [];
        for (let i = 0; i < 6; i++) {
          p.push(`double ${this.ensureDouble(this.compileExpr(args[i], env, lines), lines).reg}`);
        }
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @Time_fromParts(${p.join(', ')})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (
        (name === 'Time_year' ||
          name === 'Time_month' ||
          name === 'Time_day' ||
          name === 'Time_hours' ||
          name === 'Time_minutes' ||
          name === 'Time_seconds' ||
          name === 'Time_weekday') &&
        args.length >= 1
      ) {
        const ms = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @${name}(double ${ms.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (name === 'Time_formatIso' && args.length >= 1) {
        const ms = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call ptr @Time_formatIso(double ${ms.reg})`);
        return { reg, type: 'ptr', kind: 'string' };
      }
      if (name === 'Time_parseIso' && args.length >= 1) {
        const iso = this.ensureString(this.compileExpr(args[0], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @Time_parseIso(ptr ${iso.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (
        (name === 'Time_addSeconds' ||
          name === 'Time_addMinutes' ||
          name === 'Time_addHours' ||
          name === 'Time_addDays' ||
          name === 'Time_diffMs') &&
        args.length >= 2
      ) {
        const a = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        const b = this.ensureDouble(this.compileExpr(args[1], env, lines), lines);
        const reg = this.nextReg();
        lines.push(`  ${reg} = call double @${name}(double ${a.reg}, double ${b.reg})`);
        return { reg, type: 'double', kind: 'number' };
      }
      if (name === 'Time_sleep' && args.length >= 1) {
        const ms = this.ensureDouble(this.compileExpr(args[0], env, lines), lines);
        lines.push(`  call void @Time_sleep(double ${ms.reg})`);
        return { reg: '0.0', type: 'double', kind: 'number' };
      }

      // Raylib & ImGui stdlib helpers
      if (name.startsWith('Raylib_') || name.startsWith('ImGui_')) {
        const cleanArgs =
          args.length === 1 && args[0].kind === 'e_lit' && args[0].value === null ? [] : args;
        const argDbl = (idx: number, def = 0.0): string => {
          const expr = cleanArgs[idx];
          if (!expr) return this.formatDoubleLit(def);
          return this.ensureDouble(this.compileExpr(expr, env, lines), lines).reg;
        };
        const argStr = (idx: number, def = ''): string => {
          const expr = cleanArgs[idx];
          if (!expr) return this.emitStringPtr(def, lines).reg;
          return this.ensureString(this.compileExpr(expr, env, lines), lines).reg;
        };
        const argBool = (idx: number, def = false): string => {
          const expr = cleanArgs[idx];
          if (!expr) return def ? '1' : '0';
          return this.ensureBool(this.compileExpr(expr, env, lines), lines).reg;
        };
        const argPtr = (idx: number): string => {
          const expr = cleanArgs[idx];
          if (!expr) return 'null';
          return this.boxValue(this.compileExpr(expr, env, lines), lines).reg;
        };
        const callVoid = (sigArgs: string[]) => {
          lines.push(`  call void @${name}(${sigArgs.join(', ')})`);
          return { reg: '0.0', type: 'double' as const, kind: 'number' as const };
        };
        const callDouble = (sigArgs: string[]) => {
          const reg = this.nextReg();
          lines.push(`  ${reg} = call double @${name}(${sigArgs.join(', ')})`);
          return { reg, type: 'double' as const, kind: 'number' as const };
        };
        const callBool = (sigArgs: string[]) => {
          const reg = this.nextReg();
          lines.push(`  ${reg} = call i1 @${name}(${sigArgs.join(', ')})`);
          return { reg, type: 'i1' as const, kind: 'bool' as const };
        };
        const callStr = (sigArgs: string[]) => {
          const reg = this.nextReg();
          lines.push(`  ${reg} = call ptr @${name}(${sigArgs.join(', ')})`);
          return { reg, type: 'ptr' as const, kind: 'string' as const };
        };
        const callAny = (sigArgs: string[]) => {
          const reg = this.nextReg();
          lines.push(`  ${reg} = call ptr @${name}(${sigArgs.join(', ')})`);
          return { reg, type: 'ptr' as const, kind: 'any' as const };
        };

        switch (name) {
          case 'Raylib_color':
            return callStr([`double ${argDbl(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`, `double ${argDbl(3, 255)}`]);
          case 'Raylib_rgb':
            return callStr([`double ${argDbl(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`]);
          case 'Raylib_hexColor':
            return callStr([`ptr ${argStr(0, '#ffffff')}`]);
          case 'Raylib_fade':
            return callStr([`ptr ${argStr(0, '#ffffff')}`, `double ${argDbl(1, 1.0)}`]);
          case 'Raylib_initWindow':
            return callVoid([`double ${argDbl(0, 800)}`, `double ${argDbl(1, 450)}`, `ptr ${argStr(2, 'TypeLang Raylib')}`]);
          case 'Raylib_closeWindow':
          case 'Raylib_beginDrawing':
          case 'Raylib_endDrawing':
          case 'Raylib_endMode2D':
            return callVoid([]);
          case 'Raylib_isWindowReady':
          case 'Raylib_windowShouldClose':
            return callBool([]);
          case 'Raylib_setTargetFPS':
            return callVoid([`double ${argDbl(0, 60)}`]);
          case 'Raylib_getScreenWidth':
          case 'Raylib_getScreenHeight':
          case 'Raylib_getFrameTime':
          case 'Raylib_getFPS':
          case 'Raylib_getTime':
          case 'Raylib_getKeyPressed':
          case 'Raylib_getMouseX':
          case 'Raylib_getMouseY':
          case 'Raylib_getMouseDeltaX':
          case 'Raylib_getMouseDeltaY':
          case 'Raylib_getMouseWheelMove':
            return callDouble([]);
          case 'Raylib_getCharPressed':
            return callStr([]);
          case 'Raylib_getCanvas':
          case 'Raylib_getContext':
            return callAny([]);
          case 'Raylib_clearBackground':
            return callVoid([`ptr ${argStr(0, '#0f172a')}`]);
          case 'Raylib_runLoop':
          case 'ImGui_runLoop':
            return callVoid([`ptr ${argPtr(0)}`]);
          case 'Raylib_beginMode2D':
            return callVoid([
              `double ${argDbl(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`,
              `double ${argDbl(3)}`, `double ${argDbl(4)}`, `double ${argDbl(5, 1)}`,
            ]);
          case 'Raylib_drawPixel':
            return callVoid([`double ${argDbl(0)}`, `double ${argDbl(1)}`, `ptr ${argStr(2, '#ffffff')}`]);
          case 'Raylib_drawLine':
          case 'Raylib_drawRectangle':
          case 'Raylib_drawRectangleLines':
          case 'Raylib_drawEllipse':
            return callVoid([`double ${argDbl(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`, `double ${argDbl(3)}`, `ptr ${argStr(4, '#ffffff')}`]);
          case 'Raylib_drawLineEx':
          case 'Raylib_drawRectangleRounded':
            return callVoid([
              `double ${argDbl(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`,
              `double ${argDbl(3)}`, `double ${argDbl(4)}`, `ptr ${argStr(5, '#ffffff')}`,
            ]);
          case 'Raylib_drawRectangleRoundedLines':
          case 'Raylib_drawTriangle':
          case 'Raylib_drawTriangleLines':
          case 'Raylib_drawRing':
            return callVoid([
              `double ${argDbl(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`,
              `double ${argDbl(3)}`, `double ${argDbl(4)}`, `double ${argDbl(5)}`,
              `ptr ${argStr(6, '#ffffff')}`,
            ]);
          case 'Raylib_drawRectangleGradientV':
          case 'Raylib_drawRectangleGradientH':
            return callVoid([
              `double ${argDbl(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`, `double ${argDbl(3)}`,
              `ptr ${argStr(4, '#ffffff')}`, `ptr ${argStr(5, '#000000')}`,
            ]);
          case 'Raylib_drawCircle':
          case 'Raylib_drawCircleLines':
            return callVoid([`double ${argDbl(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`, `ptr ${argStr(3, '#ffffff')}`]);
          case 'Raylib_drawCircleGradient':
            return callVoid([
              `double ${argDbl(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`,
              `ptr ${argStr(3, '#ffffff')}`, `ptr ${argStr(4, 'rgba(0,0,0,0)')}`,
            ]);
          case 'Raylib_drawPoly':
          case 'Raylib_drawPolyLines':
            return callVoid([
              `double ${argDbl(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`,
              `double ${argDbl(3)}`, `double ${argDbl(4)}`, `ptr ${argStr(5, '#ffffff')}`,
            ]);
          case 'Raylib_drawGrid':
            return callVoid([`double ${argDbl(0, 20)}`, `double ${argDbl(1, 32)}`, `ptr ${argStr(2, 'rgba(148,163,184,0.14)')}`]);
          case 'Raylib_drawText':
            return callVoid([
              `ptr ${argStr(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`,
              `double ${argDbl(3, 14)}`, `ptr ${argStr(4, '#ffffff')}`,
            ]);
          case 'Raylib_drawTextEx':
            return callVoid([
              `ptr ${argStr(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`,
              `double ${argDbl(3, 14)}`, `ptr ${argStr(4, 'Inter')}`, `ptr ${argStr(5, '#ffffff')}`,
            ]);
          case 'Raylib_measureText':
            return callDouble([`ptr ${argStr(0)}`, `double ${argDbl(1, 14)}`]);
          case 'Raylib_drawFPS':
            return callVoid([`double ${argDbl(0)}`, `double ${argDbl(1)}`]);
          case 'Raylib_isKeyDown':
          case 'Raylib_isKeyPressed':
          case 'Raylib_isKeyReleased':
          case 'Raylib_isMouseButtonDown':
          case 'Raylib_isMouseButtonPressed':
          case 'Raylib_isMouseButtonReleased':
            return callBool([`double ${argDbl(0)}`]);
          case 'Raylib_checkCollisionRecs':
            return callBool([
              `double ${argDbl(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`, `double ${argDbl(3)}`,
              `double ${argDbl(4)}`, `double ${argDbl(5)}`, `double ${argDbl(6)}`, `double ${argDbl(7)}`,
            ]);
          case 'Raylib_checkCollisionCircles':
          case 'Raylib_checkCollisionPointRec':
            return callBool([
              `double ${argDbl(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`,
              `double ${argDbl(3)}`, `double ${argDbl(4)}`, `double ${argDbl(5)}`,
            ]);
          case 'Raylib_checkCollisionCircleRec':
            return callBool([
              `double ${argDbl(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`,
              `double ${argDbl(3)}`, `double ${argDbl(4)}`, `double ${argDbl(5)}`, `double ${argDbl(6)}`,
            ]);
          case 'Raylib_checkCollisionPointCircle':
            return callBool([
              `double ${argDbl(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`, `double ${argDbl(3)}`, `double ${argDbl(4)}`,
            ]);
          case 'Raylib_playSound':
            return callVoid([
              `double ${argDbl(0, 440)}`, `double ${argDbl(1, 0.08)}`,
              `ptr ${argStr(2, 'sine')}`, `double ${argDbl(3, 0.08)}`,
            ]);
          case 'ImGui_init':
            return callVoid([`double ${argDbl(0, 800)}`, `double ${argDbl(1, 500)}`, `ptr ${argStr(2, 'TypeLang ImGui')}`]);
          case 'ImGui_newFrame':
          case 'ImGui_end':
          case 'ImGui_render':
          case 'ImGui_nextColumn':
          case 'ImGui_separator':
            return callVoid([]);
          case 'ImGui_begin':
            return callBool([
              `ptr ${argStr(0, 'Window')}`, `double ${argDbl(1, 20)}`, `double ${argDbl(2, 20)}`,
              `double ${argDbl(3, 260)}`, `double ${argDbl(4, 260)}`,
            ]);
          case 'ImGui_setTheme':
            return callVoid([`ptr ${argStr(0, 'indigo')}`]);
          case 'ImGui_getTheme':
            return callStr([]);
          case 'ImGui_wantCaptureMouse':
          case 'ImGui_wantCaptureKeyboard':
          case 'ImGui_isItemHovered':
            return callBool([]);
          case 'ImGui_sameLine':
            return callVoid([`double ${argDbl(0, 8)}`]);
          case 'ImGui_spacing':
            return callVoid([`double ${argDbl(0, 6)}`]);
          case 'ImGui_indent':
          case 'ImGui_unindent':
            return callVoid([`double ${argDbl(0, 14)}`]);
          case 'ImGui_columns':
            return callVoid([`double ${argDbl(0, 1)}`]);
          case 'ImGui_text':
          case 'ImGui_textDisabled':
          case 'ImGui_textWrapped':
          case 'ImGui_bulletText':
            return callVoid([`ptr ${argStr(0)}`]);
          case 'ImGui_textColored':
          case 'ImGui_labelText':
            return callVoid([`ptr ${argStr(0)}`, `ptr ${argStr(1)}`]);
          case 'ImGui_progressBar':
            return callVoid([`double ${argDbl(0)}`, `ptr ${argStr(1)}`]);
          case 'ImGui_button':
          case 'ImGui_smallButton':
            return callBool([`ptr ${argStr(0)}`]);
          case 'ImGui_coloredButton':
            return callBool([`ptr ${argStr(0)}`, `ptr ${argStr(1, '#6366f1')}`]);
          case 'ImGui_checkbox':
          case 'ImGui_radioButton':
          case 'ImGui_collapsingHeader':
            return callBool([`ptr ${argStr(0)}`, `i1 ${argBool(1, false)}`]);
          case 'ImGui_sliderFloat':
          case 'ImGui_sliderInt':
            return callDouble([`ptr ${argStr(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2)}`, `double ${argDbl(3, 100)}`]);
          case 'ImGui_dragFloat':
            return callDouble([
              `ptr ${argStr(0)}`, `double ${argDbl(1)}`, `double ${argDbl(2, 0.1)}`,
              `double ${argDbl(3, -1e9)}`, `double ${argDbl(4, 1e9)}`,
            ]);
          case 'ImGui_inputText':
          case 'ImGui_colorEdit':
            return callStr([`ptr ${argStr(0)}`, `ptr ${argStr(1)}`]);
          case 'ImGui_combo':
            return callDouble([`ptr ${argStr(0)}`, `double ${argDbl(1)}`, `ptr ${argPtr(2)}`]);
          case 'ImGui_tabBar':
            return callDouble([`ptr ${argStr(0)}`, `ptr ${argPtr(1)}`, `double ${argDbl(2)}`]);
          case 'ImGui_plotLines':
          case 'ImGui_plotHistogram':
            return callVoid([
              `ptr ${argStr(0)}`, `ptr ${argPtr(1)}`, `double ${argDbl(2)}`, `double ${argDbl(3, 1)}`, `double ${argDbl(4, 48)}`,
            ]);
        }
      }

      // User-declared extern function / extern module call (typed C ABI)
      if (this.externSigs.has(name)) {
        const sig = this.externSigs.get(name)!;
        const actualArgs = args.filter(a => !(a.kind === 'e_lit' && a.value === null && sig.paramTypes.length === 0));
        const argList: string[] = [];
        for (let i = 0; i < sig.paramTypes.length; i++) {
          const targetType = sig.paramTypes[i];
          const targetKind = sig.paramKinds[i];
          const aExpr = actualArgs[i];
          const aRes = aExpr
            ? this.compileExpr(aExpr, env, lines)
            : {
                reg: targetType === 'ptr' ? 'null' : targetType === 'i1' ? 'false' : '0.0',
                type: (targetType === 'ptr' ? 'ptr' : targetType === 'i1' ? 'i1' : 'double') as LLVMType,
                kind: targetKind,
              };
          if (aRes.terminated) return aRes;
          argList.push(this.marshalToExternArg(aRes, targetType, targetKind, lines));
        }

        if (sig.retType === 'void') {
          lines.push(`  call void @${sig.cSymbol}(${argList.join(', ')})`);
          return { reg: '0.0', type: 'double', kind: 'number' };
        }
        const callReg = this.nextReg();
        lines.push(`  ${callReg} = call ${sig.retType} @${sig.cSymbol}(${argList.join(', ')})`);
        if (sig.retType === 'i32' || sig.retType === 'i64') {
          const dblReg = this.nextReg();
          lines.push(`  ${dblReg} = sitofp ${sig.retType} ${callReg} to double`);
          return { reg: dblReg, type: 'double', kind: 'number' };
        }
        if (sig.retType === 'float') {
          const dblReg = this.nextReg();
          lines.push(`  ${dblReg} = fpext float ${callReg} to double`);
          return { reg: dblReg, type: 'double', kind: 'number' };
        }
        return { reg: callReg, type: sig.retType, kind: sig.retKind };
      }

      // ADT constructor called as function (fallback if not caught by CoreLowerer)
      if (this.adtCtors.has(name)) {
        return this.compileCon({ kind: 'e_con', name, args }, env, lines);
      }

      // Known optional runtime helper (Option_*, Result_*, Either_*, etc.) — always boxed ptr ABI
      if (name in OPTIONAL_RUNTIME_ARITY) {
        const expectedArity = OPTIONAL_RUNTIME_ARITY[name];
        const argList: string[] = [];
        for (let i = 0; i < expectedArity; i++) {
          const aExpr = args[i];
          if (!aExpr) {
            argList.push('ptr null');
            continue;
          }
          const aRes = this.compileExpr(aExpr, env, lines);
          if (aRes.terminated) return aRes;
          const boxed = this.boxValue(aRes, lines);
          argList.push(`ptr ${boxed.reg}`);
        }
        const callReg = this.nextReg();
        lines.push(`  ${callReg} = call ptr @${name}(${argList.join(', ')})`);
        return { reg: callReg, type: 'ptr', kind: 'any' };
      }

      // Any other external / builtin runtime helper (Math_max, String_split, Array_push, etc.)
      const argList: string[] = [];
      for (const a of args) {
        if (a.kind === 'e_lit' && a.value === null && args.length === 1) continue;
        const aRes = this.compileExpr(a, env, lines);
        if (aRes.terminated) return aRes;
        argList.push(`${aRes.type} ${aRes.reg}`);
      }
      const callReg = this.nextReg();
      lines.push(`  ${callReg} = call ptr @${name}(${argList.join(', ')})`);
      return { reg: callReg, type: 'ptr', kind: 'any' };
    }

    // Dynamic / Closure / Callback Invocation (e.g. f(x), triple(6.0), (x => x+1)(5))
    const closRes = this.compileExpr(callee, env, lines);
    if (closRes.terminated) return closRes;

    const cleanArgs = args.filter((a, idx) => !(idx === 0 && args.length === 1 && a.kind === 'e_lit' && a.value === null));
    const boxedArgs: CompiledVal[] = [];
    for (const a of cleanArgs) {
      const r = this.compileExpr(a, env, lines);
      if (r.terminated) return r;
      boxedArgs.push(this.boxValue(r, lines));
    }

    const argvPtr = this.emitArgvBuffer(boxedArgs, lines);
    const callReg = this.nextReg();
    lines.push(`  ${callReg} = call ptr @_tl_call_closure_argv(ptr ${closRes.reg}, i32 ${boxedArgs.length}, ptr ${argvPtr})`);
    return { reg: callReg, type: 'ptr', kind: 'any' };
  }

  private patternHasNestedChecks(pat?: import('./core').CorePattern): boolean {
    if (!pat) return false;
    switch (pat.kind) {
      case 'wildcard':
      case 'var':
        return false;
      case 'literal':
        return true;
      case 'ctor':
        return (pat.args || []).some(a => a.kind !== 'wildcard' && a.kind !== 'var');
      case 'tuple':
        return (pat.elements || []).some(el => el.kind !== 'wildcard' && el.kind !== 'var');
      case 'record':
        return (pat.fields || []).some(f => f.subPattern && f.subPattern.kind !== 'wildcard' && f.subPattern.kind !== 'var');
      case 'as':
        return this.patternHasNestedChecks(pat.inner);
    }
  }

  private emitPatternMatch(
    val: CompiledVal,
    pat: import('./core').CorePattern,
    armEnv: Map<string, VarBinding>,
    failLabel: string,
    lines: string[],
    checkTopLevelCtorTag: boolean
  ): void {
    switch (pat.kind) {
      case 'wildcard':
        return;

      case 'var': {
        const slot = this.allocUniqueSlot(pat.name, 'var');
        lines.push(`  ${slot} = alloca ${val.type}`);
        lines.push(`  store ${val.type} ${val.reg}, ptr ${slot}`);
        armEnv.set(pat.name, { slot, type: val.type, kind: val.kind });
        return;
      }

      case 'literal': {
        const litRes = this.compileExpr({ kind: 'e_lit', value: pat.value }, armEnv, lines);
        const lb = this.boxValue(val, lines);
        const rb = this.boxValue(litRes, lines);
        const cmp = this.nextReg();
        lines.push(`  ${cmp} = call i1 @_tl_eq_any(ptr ${lb.reg}, ptr ${rb.reg})`);
        const okLabel = `pat.ok.${this.labelCounter++}`;
        lines.push(`  br i1 ${cmp}, label %${okLabel}, label %${failLabel}`);
        lines.push(`${okLabel}:`);
        this.currentBlockLabel = okLabel;
        return;
      }

      case 'as': {
        const slot = this.allocUniqueSlot(pat.name, 'var');
        lines.push(`  ${slot} = alloca ${val.type}`);
        lines.push(`  store ${val.type} ${val.reg}, ptr ${slot}`);
        armEnv.set(pat.name, { slot, type: val.type, kind: val.kind });
        this.emitPatternMatch(val, pat.inner, armEnv, failLabel, lines, checkTopLevelCtorTag);
        return;
      }

      case 'tuple': {
        const dataField = this.nextReg();
        lines.push(`  ${dataField} = getelementptr inbounds %struct.Array, ptr ${val.reg}, i32 0, i32 1`);
        const dataPtr = this.nextReg();
        lines.push(`  ${dataPtr} = load ptr, ptr ${dataField}`);

        for (let j = 0; j < pat.elements.length; j++) {
          const subPat = pat.elements[j];
          if (subPat.kind === 'wildcard') continue;
          const elemPtr = this.nextReg();
          lines.push(`  ${elemPtr} = getelementptr inbounds ptr, ptr ${dataPtr}, ${this.sizeType} ${j}`);
          const elemVal = this.nextReg();
          lines.push(`  ${elemVal} = load ptr, ptr ${elemPtr}`);
          this.emitPatternMatch({ reg: elemVal, type: 'ptr', kind: 'any' }, subPat, armEnv, failLabel, lines, true);
        }
        return;
      }

      case 'record': {
        const scrutPtr = this.boxValue(val, lines);
        for (const f of pat.fields) {
          const keyPtr = this.emitStringPtr(f.name, lines);
          const fReg = this.nextReg();
          lines.push(`  ${fReg} = call ptr @_tl_record_get(ptr ${scrutPtr.reg}, ptr ${keyPtr.reg})`);
          const subPat = f.subPattern ?? { kind: 'var' as const, name: f.bindName };
          this.emitPatternMatch({ reg: fReg, type: 'ptr', kind: 'any' }, subPat, armEnv, failLabel, lines, true);
        }
        return;
      }

      case 'ctor': {
        const ctorInfo = this.adtCtors.get(pat.name);
        const isStdAdt =
          !ctorInfo || ctorInfo.adtName === 'Option' || ctorInfo.adtName === 'Result' || ctorInfo.adtName === 'Either';
        const builtinPat = isStdAdt ? BUILTIN_ADT_CTOR_MAP[pat.name] : undefined;
        const tagId = ctorInfo ? ctorInfo.tagIndex : builtinPat ? builtinPat.tag : this.hashTag(pat.name);

        if (checkTopLevelCtorTag) {
          const tagField = this.nextReg();
          lines.push(
            `  ${tagField} = getelementptr inbounds %struct.GADTValue, ptr ${val.reg}, i32 0, i32 0`
          );
          const tagReg = this.nextReg();
          lines.push(`  ${tagReg} = load i32, ptr ${tagField}`);
          const tagOk = this.nextReg();
          lines.push(`  ${tagOk} = icmp eq i32 ${tagReg}, ${tagId}`);
          const okLabel = `pat.ctor.${this.labelCounter++}`;
          lines.push(`  br i1 ${tagOk}, label %${okLabel}, label %${failLabel}`);
          lines.push(`${okLabel}:`);
          this.currentBlockLabel = okLabel;
        }

        if (pat.args.length === 0) return;

        let payloadRaw: string;
        if (builtinPat) {
          payloadRaw = this.nextReg();
          lines.push(`  ${payloadRaw} = call ptr @_tl_adt_field(ptr ${val.reg}, i32 0)`);
        } else {
          const payloadField = this.nextReg();
          lines.push(
            `  ${payloadField} = getelementptr inbounds %struct.GADTValue, ptr ${val.reg}, i32 0, i32 1`
          );
          payloadRaw = this.nextReg();
          lines.push(`  ${payloadRaw} = load ptr, ptr ${payloadField}`);
        }

        if (pat.args.length === 1) {
          const subPat = pat.args[0];
          if (subPat.kind !== 'wildcard') {
            const pTypeInfo = ctorInfo?.paramTypes?.[0]
              ? this.coreTypeToLLVM(ctorInfo.paramTypes[0])
              : { type: 'ptr' as const, kind: 'any' as const };
            const conv = this.convertToType(
              { reg: payloadRaw, type: 'ptr', kind: 'any' },
              pTypeInfo.type,
              pTypeInfo.kind,
              lines
            );
            this.emitPatternMatch(conv, subPat, armEnv, failLabel, lines, true);
          }
        } else {
          for (let j = 0; j < pat.args.length; j++) {
            const subPat = pat.args[j];
            if (subPat.kind === 'wildcard') continue;
            const elemPtr = this.nextReg();
            lines.push(`  ${elemPtr} = getelementptr inbounds ptr, ptr ${payloadRaw}, ${this.sizeType} ${j}`);
            const elemRaw = this.nextReg();
            lines.push(`  ${elemRaw} = load ptr, ptr ${elemPtr}`);
            const pTypeInfo = ctorInfo?.paramTypes?.[j]
              ? this.coreTypeToLLVM(ctorInfo.paramTypes[j])
              : { type: 'ptr' as const, kind: 'any' as const };
            const conv = this.convertToType(
              { reg: elemRaw, type: 'ptr', kind: 'any' },
              pTypeInfo.type,
              pTypeInfo.kind,
              lines
            );
            this.emitPatternMatch(conv, subPat, armEnv, failLabel, lines, true);
          }
        }
        return;
      }
    }
  }

  private compileCase(
    expr: { kind: 'e_case'; scrutinee: CoreExpr; arms: CoreCaseArm[] },
    env: Map<string, VarBinding>,
    lines: string[]
  ): CompiledVal {
    const scrutRes = this.compileExpr(expr.scrutinee, env, lines);
    if (scrutRes.terminated) return scrutRes;

    const id = this.labelCounter++;
    const mergeLabel = `match.merge.${id}`;
    const defaultLabel = `match.default.${id}`;

    const arms = expr.arms || [];
    const firstWildcardIdx = arms.findIndex(
      a => a.patternKind === 'wildcard' || a.patternKind === 'var' || a.constructorName === 'default'
    );
    const hasCtorAfterWildcard =
      firstWildcardIdx !== -1 &&
      arms.slice(firstWildcardIdx + 1).some(a => a.patternKind === 'ctor' || (a.patternKind === 'as' && a.constructorName !== 'default'));
    const hasLiteralAfterWildcard =
      firstWildcardIdx !== -1 &&
      arms.slice(firstWildcardIdx + 1).some(a => a.patternKind === 'literal');

    const hasCtorArms =
      !hasCtorAfterWildcard &&
      arms.some(a => a.patternKind === 'ctor' || (a.patternKind === 'as' && a.constructorName !== 'default'));

    const seenIntLits = new Set<number>();
    const canSwitchNumLiterals =
      !hasCtorArms &&
      !hasLiteralAfterWildcard &&
      arms.some(a => a.patternKind === 'literal' && typeof a.literalValue === 'number') &&
      arms.every(a => {
        if (a.guard) return false;
        if (a.patternKind === 'wildcard' || a.patternKind === 'var') return true;
        if (a.patternKind === 'literal' && typeof a.literalValue === 'number') {
          const v = a.literalValue;
          if (!Number.isInteger(v) || v < -2147483648 || v > 2147483647) return false;
          if (seenIntLits.has(v)) return false;
          seenIntLits.add(v);
          return true;
        }
        return false;
      });
    const hasNumLiteralArms = canSwitchNumLiterals;

    // Build phi entries across all arms
    const phiInfos: { reg: string; type: LLVMType; kind: ValueKind; label: string; brIdx: number }[] = [];

    // Fallback helper for arms without patternTree
    const bindArmVarsFallback = (arm: CoreCaseArm, armEnv: Map<string, VarBinding>) => {
      if (arm.asName) {
        const slot = this.allocUniqueSlot(arm.asName, 'var');
        lines.push(`  ${slot} = alloca ${scrutRes.type}`);
        lines.push(`  store ${scrutRes.type} ${scrutRes.reg}, ptr ${slot}`);
        armEnv.set(arm.asName, { slot, type: scrutRes.type, kind: scrutRes.kind });
      }

      if (arm.patternKind === 'var' && arm.boundVars[0]) {
        const vName = arm.boundVars[0];
        const slot = this.allocUniqueSlot(vName, 'var');
        lines.push(`  ${slot} = alloca ${scrutRes.type}`);
        lines.push(`  store ${scrutRes.type} ${scrutRes.reg}, ptr ${slot}`);
        armEnv.set(vName, { slot, type: scrutRes.type, kind: scrutRes.kind });
        return;
      }

      if (arm.patternKind === 'record' && arm.recordFields) {
        const scrutPtr = this.boxValue(scrutRes, lines);
        for (const f of arm.recordFields) {
          const keyPtr = this.emitStringPtr(f.name, lines);
          const fReg = this.nextReg();
          lines.push(`  ${fReg} = call ptr @_tl_record_get(ptr ${scrutPtr.reg}, ptr ${keyPtr.reg})`);
          const slot = this.allocUniqueSlot(f.bindName, 'var');
          lines.push(`  ${slot} = alloca ptr`);
          lines.push(`  store ptr ${fReg}, ptr ${slot}`);
          armEnv.set(f.bindName, { slot, type: 'ptr', kind: 'any' });
        }
        return;
      }

      if (arm.patternKind === 'tuple' && arm.boundVars.length > 0) {
        const dataField = this.nextReg();
        lines.push(`  ${dataField} = getelementptr inbounds %struct.Array, ptr ${scrutRes.reg}, i32 0, i32 1`);
        const dataPtr = this.nextReg();
        lines.push(`  ${dataPtr} = load ptr, ptr ${dataField}`);

        for (let j = 0; j < arm.boundVars.length; j++) {
          const vName = arm.boundVars[j];
          if (!vName || vName === '_') continue;
          const elemPtr = this.nextReg();
          lines.push(`  ${elemPtr} = getelementptr inbounds ptr, ptr ${dataPtr}, ${this.sizeType} ${j}`);
          const elemVal = this.nextReg();
          lines.push(`  ${elemVal} = load ptr, ptr ${elemPtr}`);
          const slot = this.allocUniqueSlot(vName, 'var');
          lines.push(`  ${slot} = alloca ptr`);
          lines.push(`  store ptr ${elemVal}, ptr ${slot}`);
          armEnv.set(vName, { slot, type: 'ptr', kind: 'any' });
        }
        return;
      }

      if ((arm.patternKind === 'ctor' || arm.patternKind === 'as') && arm.boundVars.length > 0) {
        const ctorInfo = this.adtCtors.get(arm.constructorName);
        const isStdAdt =
          !ctorInfo || ctorInfo.adtName === 'Option' || ctorInfo.adtName === 'Result' || ctorInfo.adtName === 'Either';
        const builtinPat = isStdAdt ? BUILTIN_ADT_CTOR_MAP[arm.constructorName] : undefined;
        let payloadRaw: string;
        if (builtinPat) {
          payloadRaw = this.nextReg();
          lines.push(`  ${payloadRaw} = call ptr @_tl_adt_field(ptr ${scrutRes.reg}, i32 0)`);
        } else {
          const payloadField = this.nextReg();
          lines.push(
            `  ${payloadField} = getelementptr inbounds %struct.GADTValue, ptr ${scrutRes.reg}, i32 0, i32 1`
          );
          payloadRaw = this.nextReg();
          lines.push(`  ${payloadRaw} = load ptr, ptr ${payloadField}`);
        }

        if (arm.boundVars.length === 1) {
          const vName = arm.boundVars[0];
          if (vName && vName !== '_') {
            const pTypeInfo = ctorInfo?.paramTypes?.[0]
              ? this.coreTypeToLLVM(ctorInfo.paramTypes[0])
              : { type: 'ptr' as const, kind: 'any' as const };
            const conv = this.convertToType(
              { reg: payloadRaw, type: 'ptr', kind: 'any' },
              pTypeInfo.type,
              pTypeInfo.kind,
              lines
            );
            const slot = this.allocUniqueSlot(vName, 'var');
            lines.push(`  ${slot} = alloca ${pTypeInfo.type}`);
            lines.push(`  store ${pTypeInfo.type} ${conv.reg}, ptr ${slot}`);
            armEnv.set(vName, { slot, type: pTypeInfo.type, kind: pTypeInfo.kind });
          }
        } else {
          for (let j = 0; j < arm.boundVars.length; j++) {
            const vName = arm.boundVars[j];
            if (!vName || vName === '_') continue;
            const elemPtr = this.nextReg();
            lines.push(`  ${elemPtr} = getelementptr inbounds ptr, ptr ${payloadRaw}, ${this.sizeType} ${j}`);
            const elemRaw = this.nextReg();
            lines.push(`  ${elemRaw} = load ptr, ptr ${elemPtr}`);
            const pTypeInfo = ctorInfo?.paramTypes?.[j]
              ? this.coreTypeToLLVM(ctorInfo.paramTypes[j])
              : { type: 'ptr' as const, kind: 'any' as const };
            const conv = this.convertToType(
              { reg: elemRaw, type: 'ptr', kind: 'any' },
              pTypeInfo.type,
              pTypeInfo.kind,
              lines
            );
            const slot = this.allocUniqueSlot(vName, 'var');
            lines.push(`  ${slot} = alloca ${pTypeInfo.type}`);
            lines.push(`  store ${pTypeInfo.type} ${conv.reg}, ptr ${slot}`);
            armEnv.set(vName, { slot, type: pTypeInfo.type, kind: pTypeInfo.kind });
          }
        }
      }
    };

    if (hasCtorArms) {
      // Tag-based LLVM switch dispatch
      const tagPtr = this.nextReg();
      lines.push(
        `  ${tagPtr} = getelementptr inbounds %struct.GADTValue, ptr ${scrutRes.reg}, i32 0, i32 0`
      );
      const tagReg = this.nextReg();
      lines.push(`  ${tagReg} = load i32, ptr ${tagPtr}`);

      const tagToArms = new Map<number, number[]>();
      const fallbackArms: number[] = [];
      for (let i = 0; i < arms.length; i++) {
        const a = arms[i];
        if (a.patternKind === 'wildcard' || a.patternKind === 'var' || a.constructorName === 'default') {
          fallbackArms.push(i);
        } else {
          const ctorInfo = this.adtCtors.get(a.constructorName);
          const tId = ctorInfo ? ctorInfo.tagIndex : this.hashTag(a.constructorName);
          if (!tagToArms.has(tId)) tagToArms.set(tId, []);
          tagToArms.get(tId)!.push(i);
        }
      }

      const firstFallbackLabel = fallbackArms.length > 0 ? `match.arm${fallbackArms[0]}_${id}` : defaultLabel;
      const switchCases: string[] = [];
      for (const [tId, idxList] of tagToArms.entries()) {
        switchCases.push(`i32 ${tId}, label %match.arm${idxList[0]}_${id}`);
      }

      lines.push(`  switch i32 ${tagReg}, label %${firstFallbackLabel} [ ${switchCases.join(' ')} ]`);

      for (let i = 0; i < arms.length; i++) {
        const arm = arms[i];
        const armLabel = `match.arm${i}_${id}`;
        lines.push(`${armLabel}:`);
        this.currentBlockLabel = armLabel;

        let nextOnFail = firstFallbackLabel;
        if (arm.constructorName !== 'default' && arm.patternKind !== 'wildcard' && arm.patternKind !== 'var') {
          const ctorInfo = this.adtCtors.get(arm.constructorName);
          const tId = ctorInfo ? ctorInfo.tagIndex : this.hashTag(arm.constructorName);
          const sameTagArms = tagToArms.get(tId) || [];
          const posInTag = sameTagArms.indexOf(i);
          if (posInTag !== -1 && posInTag + 1 < sameTagArms.length) {
            nextOnFail = `match.arm${sameTagArms[posInTag + 1]}_${id}`;
          }
        } else {
          const posInFb = fallbackArms.indexOf(i);
          nextOnFail =
            posInFb !== -1 && posInFb + 1 < fallbackArms.length
              ? `match.arm${fallbackArms[posInFb + 1]}_${id}`
              : defaultLabel;
        }

        const armEnv = new Map(env);
        if (arm.patternTree) {
          this.emitPatternMatch(scrutRes, arm.patternTree, armEnv, nextOnFail, lines, false);
        } else {
          bindArmVarsFallback(arm, armEnv);
        }

        if (arm.guard) {
          const guardRaw = this.compileExpr(arm.guard, armEnv, lines);
          const guardBool = this.ensureBool(guardRaw, lines);
          const guardPassLabel = `match.guard_pass_${id}_${i}`;
          lines.push(`  br i1 ${guardBool.reg}, label %${guardPassLabel}, label %${nextOnFail}`);
          lines.push(`${guardPassLabel}:`);
          this.currentBlockLabel = guardPassLabel;
        }

        const armRes = this.compileExpr(arm.body, armEnv, lines);
        const endLabel = this.currentBlockLabel;
        const brIdx = lines.length;
        if (!armRes.terminated) {
          lines.push(`  br label %${mergeLabel}`);
          phiInfos.push({ reg: armRes.reg, type: armRes.type, kind: armRes.kind, label: endLabel, brIdx });
        }
      }

      if (fallbackArms.length === 0) {
        lines.push(`${defaultLabel}:`);
        this.currentBlockLabel = defaultLabel;
        const defIdx = lines.length;
        lines.push(`  br label %${mergeLabel}`);
        phiInfos.push({ reg: '0.0', type: 'double', kind: 'number', label: defaultLabel, brIdx: defIdx });
      }
    } else if (hasNumLiteralArms) {
      // Numeric switch dispatch
      const scrutDbl = this.ensureDouble(scrutRes, lines);
      const scrutI32 = this.nextReg();
      lines.push(`  ${scrutI32} = fptosi double ${scrutDbl.reg} to i32`);

      const fallbackIdx = arms.findIndex(a => a.patternKind === 'wildcard' || a.patternKind === 'var');
      const fallbackTarget = fallbackIdx !== -1 ? `match.arm${fallbackIdx}_${id}` : defaultLabel;
      const switchCases: string[] = [];
      for (let i = 0; i < arms.length; i++) {
        const a = arms[i];
        if (a.patternKind === 'literal' && typeof a.literalValue === 'number') {
          switchCases.push(`i32 ${Math.trunc(a.literalValue)}, label %match.arm${i}_${id}`);
        }
      }
      lines.push(`  switch i32 ${scrutI32}, label %${fallbackTarget} [ ${switchCases.join(' ')} ]`);

      for (let i = 0; i < arms.length; i++) {
        const arm = arms[i];
        const armLabel = `match.arm${i}_${id}`;
        lines.push(`${armLabel}:`);
        this.currentBlockLabel = armLabel;
        const armEnv = new Map(env);
        bindArmVarsFallback(arm, armEnv);
        const armRes = this.compileExpr(arm.body, armEnv, lines);
        const endLabel = this.currentBlockLabel;
        const brIdx = lines.length;
        if (!armRes.terminated) {
          lines.push(`  br label %${mergeLabel}`);
          phiInfos.push({ reg: armRes.reg, type: armRes.type, kind: armRes.kind, label: endLabel, brIdx });
        }
      }

      if (fallbackIdx === -1) {
        lines.push(`${defaultLabel}:`);
        this.currentBlockLabel = defaultLabel;
        const defIdx = lines.length;
        lines.push(`  br label %${mergeLabel}`);
        phiInfos.push({ reg: '0.0', type: 'double', kind: 'number', label: defaultLabel, brIdx: defIdx });
      }
    } else {
      // Sequential chain (tuple / record / string / boolean literals / general)
      let currentCheckLabel = `match.check${id}_0`;
      lines.push(`  br label %${currentCheckLabel}`);

      for (let i = 0; i < arms.length; i++) {
        const arm = arms[i];
        const armLabel = `match.arm${i}_${id}`;
        const nextCheckLabel = i + 1 < arms.length ? `match.check${id}_${i + 1}` : defaultLabel;

        lines.push(`${currentCheckLabel}:`);
        this.currentBlockLabel = currentCheckLabel;

        if (arm.patternKind === 'literal') {
          const litRes = this.compileExpr({ kind: 'e_lit', value: arm.literalValue ?? null }, env, lines);
          const lb = this.boxValue(scrutRes, lines);
          const rb = this.boxValue(litRes, lines);
          const cmp = this.nextReg();
          lines.push(`  ${cmp} = call i1 @_tl_eq_any(ptr ${lb.reg}, ptr ${rb.reg})`);
          lines.push(`  br i1 ${cmp}, label %${armLabel}, label %${nextCheckLabel}`);
        } else {
          lines.push(`  br label %${armLabel}`);
        }

        lines.push(`${armLabel}:`);
        this.currentBlockLabel = armLabel;
        const armEnv = new Map(env);
        if (arm.patternTree && arm.patternKind !== 'literal') {
          this.emitPatternMatch(scrutRes, arm.patternTree, armEnv, nextCheckLabel, lines, true);
        } else {
          bindArmVarsFallback(arm, armEnv);
        }

        if (arm.guard) {
          const guardRaw = this.compileExpr(arm.guard, armEnv, lines);
          const guardBool = this.ensureBool(guardRaw, lines);
          const guardPassLabel = `match.guard_pass_${id}_${i}`;
          lines.push(`  br i1 ${guardBool.reg}, label %${guardPassLabel}, label %${nextCheckLabel}`);
          lines.push(`${guardPassLabel}:`);
          this.currentBlockLabel = guardPassLabel;
        }

        const armRes = this.compileExpr(arm.body, armEnv, lines);
        const endLabel = this.currentBlockLabel;
        const brIdx = lines.length;
        if (!armRes.terminated) {
          lines.push(`  br label %${mergeLabel}`);
          phiInfos.push({ reg: armRes.reg, type: armRes.type, kind: armRes.kind, label: endLabel, brIdx });
        }

        currentCheckLabel = nextCheckLabel;
      }

      lines.push(`${defaultLabel}:`);
      this.currentBlockLabel = defaultLabel;
      const defIdx = lines.length;
      lines.push(`  br label %${mergeLabel}`);
      phiInfos.push({ reg: '0.0', type: 'double', kind: 'number', label: defaultLabel, brIdx: defIdx });
    }

    if (phiInfos.length === 0) {
      return {
        reg: this.defaultLiteralFor(this.currentFnRetType === 'i32' ? 'double' : this.currentFnRetType),
        type: this.currentFnRetType === 'i32' ? 'double' : this.currentFnRetType,
        kind: this.currentFnRetKind,
        terminated: true,
      };
    }

    const { mergeType, mergeKind, entries } = this.normalizePhiEntries(phiInfos, lines);
    lines.push(`${mergeLabel}:`);
    this.currentBlockLabel = mergeLabel;
    const phiReg = this.nextReg();
    lines.push(`  ${phiReg} = phi ${mergeType} ${entries.map(e => `[ ${e.reg}, %${e.label} ]`).join(', ')}`);
    return { reg: phiReg, type: mergeType, kind: mergeKind };
  }

  private normalizePhiEntries(
    phiInfos: { reg: string; type: LLVMType; kind: ValueKind; label: string; brIdx: number }[],
    lines: string[]
  ): { mergeType: LLVMType; mergeKind: ValueKind; entries: { reg: string; label: string }[] } {
    // Ignore fallback default dummy 0.0 entries if all real arms share a different type
    const realEntries = phiInfos.filter((_, idx) => !(idx === phiInfos.length - 1 && phiInfos.length > 1 && phiInfos[idx].reg === '0.0' && phiInfos[0].type !== 'double'));
    const types = new Set(realEntries.map(p => p.type));
    let mergeType: LLVMType = types.size === 1 ? realEntries[0].type : 'ptr';
    let mergeKind: ValueKind =
      types.size === 1 ? realEntries[0].kind : 'any';

    // Splice conversions from bottom to top so earlier indices remain valid
    const entries: { reg: string; label: string }[] = phiInfos.map(p => ({ reg: p.reg, label: p.label }));
    const indexed = phiInfos.map((p, idx) => ({ p, idx })).sort((a, b) => b.p.brIdx - a.p.brIdx);

    for (const { p, idx } of indexed) {
      if (p.type !== mergeType) {
        if (p.reg === '0.0' && p.label.includes('default')) {
          entries[idx].reg = this.defaultLiteralFor(mergeType);
        } else {
          const extra: string[] = [];
          const conv = this.convertToType(
            { reg: p.reg, type: p.type, kind: p.kind },
            mergeType,
            mergeKind,
            extra
          );
          if (extra.length > 0) {
            lines.splice(p.brIdx, 0, ...extra);
          }
          entries[idx].reg = conv.reg;
        }
      }
    }

    return { mergeType, mergeKind, entries };
  }

  private unrollApp(expr: CoreExpr): { callee: CoreExpr; args: CoreExpr[] } {
    const args: CoreExpr[] = [];
    let curr = expr;
    while (curr.kind === 'e_app') {
      args.unshift(curr.arg);
      curr = curr.fn;
      if (curr.kind === 'e_app' && curr.isCallEnd) break;
    }
    return { callee: curr, args };
  }
}
