// ============================================================================
// TypeLang Core-to-C11 Code Generator
// Compiles CoreProgram directly into strict ISO C11 (zero GNU extensions,
// warning-free under -std=c11 -Wall -Wextra -Werror) backed by
// runtime/tl_llvm_runtime.{h,c} and native typed extern C FFI.
// ============================================================================

import {
  CoreProgram,
  CoreDecl,
  CoreExternDecl,
  CoreExpr,
  CorePattern,
  CoreCaseArm,
  CoreType,
  CoreADTConstructorInfo,
} from './core';
import { RAYLIB_COLOR_CONSTANTS, RAYLIB_KEY_CONSTANTS } from './graphics_stdlib';

type ExternCType = 'double' | 'float' | 'int32_t' | 'int64_t' | 'bool' | 'const char*' | 'void';

interface CExternSig {
  name: string;
  cSymbol: string;
  retType: ExternCType;
  paramTypes: ExternCType[];
}

interface CVarBinding {
  cName: string;
  isCell: boolean;
}

const BUILTIN_C_SYMBOLS = new Set([
  'printf', 'puts', 'malloc', 'free', 'strlen', 'strcpy', 'strcat', 'strcmp',
  'to_string', 'concat', 'Math_min', 'Math_max', 'Math_atan2', 'Math_log', 'Math_random',
  'Math_sqrt', 'Math_pow', 'Math_abs', 'Math_floor', 'Math_ceil', 'Math_sin', 'Math_cos', 'Math_round',
  'Math_tan', 'Math_asin', 'Math_acos', 'Math_atan', 'Math_hypot', 'Math_clamp', 'Math_lerp',
  'Math_sign', 'Math_trunc', 'Math_fract', 'Math_degToRad', 'Math_radToDeg',
  'Math_bitwise_and', 'Math_bitwise_or', 'Math_bitwise_xor', 'Math_bitwise_not',
  'Math_bitwise_shl', 'Math_bitwise_shr',
  'parse_int', 'parse_float', 'time_now', 'len', 'map', 'filter', 'flatMap',
  'Array_map', 'Array_filter', 'Array_reduce', 'Array_push', 'Array_pop',
  'Array_slice', 'Array_concat', 'Array_join',
  'Array_reverse', 'Array_includes', 'Array_indexOf', 'Array_find', 'Array_some', 'Array_every', 'Array_flatMap', 'Array_sort', 'Array_range',
  'String_concat', 'String_trim', 'String_toUpperCase', 'String_toLowerCase',
  'String_split', 'String_slice', 'String_substring', 'String_contains',
  'String_startsWith', 'String_endsWith', 'String_indexOf', 'String_replace',
  'String_charCodeAt', 'String_fromCharCode', 'String_repeat', 'String_padStart', 'String_padEnd', 'String_lastIndexOf', 'String_replaceAll', 'String_isEmpty',
  'tl_frame_begin', 'tl_frame_end', 'tl_frame_alloc', 'tl_frame_bytes_used',
  'Map_new', 'Map_set', 'Map_get', 'Map_has', 'Map_delete', 'Map_keys', 'Map_values', 'Map_entries', 'Map_size', 'Map_clear',
  'Set_new', 'Set_add', 'Set_has', 'Set_delete', 'Set_values', 'Set_size', 'Set_clear',
  'JSON_parse', 'JSON_stringify',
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
  'Option_fold', 'Option_toResult', 'Result_fold', 'Result_toOption', 'Either_fold',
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
  'Raylib_drawEllipse', 'Raylib_drawRing',
  'Raylib_drawTriangle', 'Raylib_drawTriangleLines',
  'Raylib_drawPoly', 'Raylib_drawPolyLines', 'Raylib_drawGrid',
  'Raylib_drawText', 'Raylib_drawTextEx', 'Raylib_measureText', 'Raylib_drawFPS',
  'Raylib_isKeyDown', 'Raylib_isKeyPressed', 'Raylib_isKeyReleased', 'Raylib_getKeyPressed', 'Raylib_getCharPressed',
  'Raylib_isMouseButtonDown', 'Raylib_isMouseButtonPressed', 'Raylib_isMouseButtonReleased',
  'Raylib_getMouseX', 'Raylib_getMouseY', 'Raylib_getMouseDeltaX', 'Raylib_getMouseDeltaY', 'Raylib_getMouseWheelMove',
  'Raylib_checkCollisionRecs', 'Raylib_checkCollisionCircles', 'Raylib_checkCollisionCircleRec',
  'Raylib_checkCollisionPointRec', 'Raylib_checkCollisionPointCircle', 'Raylib_playSound',
  'ImGui_init', 'ImGui_newFrame', 'ImGui_begin', 'ImGui_end', 'ImGui_render', 'ImGui_runLoop',
  'ImGui_setTheme', 'ImGui_getTheme',
  'ImGui_wantCaptureMouse', 'ImGui_wantCaptureKeyboard', 'ImGui_isItemHovered',
  'ImGui_sameLine', 'ImGui_spacing', 'ImGui_indent', 'ImGui_unindent', 'ImGui_columns', 'ImGui_nextColumn', 'ImGui_separator',
  'ImGui_text', 'ImGui_textColored', 'ImGui_textDisabled', 'ImGui_textWrapped', 'ImGui_bulletText', 'ImGui_labelText',
  'ImGui_progressBar', 'ImGui_button', 'ImGui_smallButton', 'ImGui_coloredButton',
  'ImGui_checkbox', 'ImGui_radioButton', 'ImGui_sliderFloat', 'ImGui_sliderInt', 'ImGui_dragFloat',
  'ImGui_inputText', 'ImGui_combo', 'ImGui_colorEdit', 'ImGui_collapsingHeader', 'ImGui_tabBar',
  'ImGui_plotLines', 'ImGui_plotHistogram',
]);

export class CoreCCodeGen {
  private tempCounter = 0;
  private lambdaCounter = 0;
  private fnCNameMap: Map<string, string> = new Map();
  private fnArityMap: Map<string, number> = new Map();
  private fnWrapperMap: Map<string, string> = new Map();
  private globalCNameMap: Map<string, string> = new Map();
  private externSigs: Map<string, CExternSig> = new Map();
  private adtCtors: Map<string, CoreADTConstructorInfo> = new Map();
  private helperProtos: string[] = [];
  private helperDefs: string[] = [];
  private inMain = false;
  private switchFallFlagStack: (string | null)[] = [];

  public generate(program: CoreProgram): string {
    this.tempCounter = 0;
    this.lambdaCounter = 0;
    this.fnCNameMap.clear();
    this.fnArityMap.clear();
    this.fnWrapperMap.clear();
    this.globalCNameMap.clear();
    this.externSigs.clear();
    this.adtCtors.clear();
    this.helperProtos = [];
    this.helperDefs = [];
    this.inMain = false;
    this.switchFallFlagStack = [];

    if (program.adtConstructors) {
      for (const [k, v] of Object.entries(program.adtConstructors)) {
        this.adtCtors.set(k, v);
      }
    }

    for (const ext of program.externDecls || []) {
      this.externSigs.set(ext.name, this.buildExternSig(ext));
    }

    // Assign collision-free C symbol names for top-level functions
    const usedFnNames = new Set<string>();
    for (const decl of program.decls) {
      const base = `tl_fn_${this.sanitize(decl.name)}`;
      let candidate = base;
      let idx = 1;
      while (usedFnNames.has(candidate)) {
        candidate = `${base}_${idx++}`;
      }
      usedFnNames.add(candidate);
      this.fnCNameMap.set(decl.name, candidate);
      this.fnArityMap.set(decl.name, decl.params.length);
    }

    // Assign globals referenced inside CoreDecl functions or marked isGlobal
    const declFreeVars = new Set<string>();
    for (const decl of program.decls) {
      const bound = new Set(decl.params.map(p => p.name));
      for (const fv of this.collectFreeVars(decl.body, bound)) {
        declFreeVars.add(fv);
      }
    }
    const usedGlobalNames = new Set<string>();
    const registerGlobal = (name: string) => {
      if (!declFreeVars.has(name) || this.globalCNameMap.has(name)) return;
      const base = `tl_g_${this.sanitize(name)}`;
      let candidate = base;
      let idx = 1;
      while (usedGlobalNames.has(candidate)) {
        candidate = `${base}_${idx++}`;
      }
      usedGlobalNames.add(candidate);
      this.globalCNameMap.set(name, candidate);
    };
    for (const g of program.globalNames || []) registerGlobal(g);
    let scan: CoreExpr | undefined = program.mainExpr;
    while (scan && scan.kind === 'e_let') {
      if (scan.isGlobal) registerGlobal(scan.name);
      scan = scan.body;
    }

    // Emit declarations & bodies
    const userProtos: string[] = [];
    const userDefs: string[] = [];
    for (const decl of program.decls) {
      const cName = this.fnCNameMap.get(decl.name)!;
      const params = decl.params.map((_, i) => `void* _p${i}`);
      userProtos.push(`static TL_MAYBE_UNUSED void* ${cName}(${params.length > 0 ? params.join(', ') : 'void'});`);
    }

    for (const decl of program.decls) {
      userDefs.push(this.compileDecl(decl));
    }

    const mainBody = this.compileMain(program.mainExpr);

    const out: string[] = [
      '/* ============================================================================',
      ' * Generated by TypeLang Core-to-C11 Code Generator',
      ' * Strict ISO C11 backed by runtime/tl_llvm_runtime.{h,c}',
      ' * ============================================================================ */',
      '#include <stdbool.h>',
      '#include <stddef.h>',
      '#include <stdint.h>',
      '#include <stdio.h>',
      '#include <stdlib.h>',
      '#include <string.h>',
      '#include <math.h>',
      '#include "tl_llvm_runtime.h"',
      '',
      '#if defined(__GNUC__) || defined(__clang__)',
      '#define TL_MAYBE_UNUSED __attribute__((unused))',
      '#else',
      '#define TL_MAYBE_UNUSED',
      '#endif',
      '',
    ];

    // Extern C FFI declarations (deduplicated against runtime header)
    const emittedExterns = new Set<string>();
    const externLines: string[] = [];
    for (const sig of this.externSigs.values()) {
      if (BUILTIN_C_SYMBOLS.has(sig.cSymbol) || emittedExterns.has(sig.cSymbol)) continue;
      emittedExterns.add(sig.cSymbol);
      const pList = sig.paramTypes.length > 0 ? sig.paramTypes.join(', ') : 'void';
      externLines.push(`extern ${sig.retType} ${sig.cSymbol}(${pList});`);
    }
    if (externLines.length > 0) {
      out.push('/* Extern C FFI Declarations */');
      out.push(...externLines);
      out.push('');
    }

    if (this.globalCNameMap.size > 0) {
      out.push('/* Top-level globals */');
      for (const [, cGlob] of this.globalCNameMap) {
        out.push(`static void* ${cGlob} = NULL;`);
      }
      out.push('');
    }

    if (userProtos.length > 0) {
      out.push('/* Forward declarations */');
      out.push(...userProtos);
      out.push('');
    }

    if (this.helperProtos.length > 0) {
      out.push('/* Lambda & closure wrappers */');
      out.push(...this.helperProtos);
      out.push('');
    }

    if (this.helperDefs.length > 0) {
      out.push(...this.helperDefs);
      out.push('');
    }

    if (userDefs.length > 0) {
      out.push(...userDefs);
      out.push('');
    }

    out.push(mainBody);
    out.push('');
    return out.join('\n');
  }

  private compileDecl(decl: CoreDecl): string {
    this.inMain = false;
    const cName = this.fnCNameMap.get(decl.name)!;
    const paramNames = decl.params.map((_, i) => `_p${i}`);
    const sig = `static TL_MAYBE_UNUSED void* ${cName}(${paramNames.length > 0 ? paramNames.map(p => `void* ${p}`).join(', ') : 'void'})`;
    const bodyLines: string[] = [];
    const env = new Map<string, CVarBinding>();
    const captured = this.collectCapturedVars(decl.body);
    const assigned = this.collectAssignedVars(decl.body);

    for (let i = 0; i < decl.params.length; i++) {
      const pName = decl.params[i].name;
      const rawParam = paramNames[i];
      if (captured.has(pName) && assigned.has(pName)) {
        const cellVar = this.nextTemp('cell');
        bodyLines.push(`  void* ${cellVar} = _tl_cell_new(${rawParam});`);
        env.set(pName, { cName: cellVar, isCell: true });
      } else {
        bodyLines.push(`  (void)${rawParam};`);
        env.set(pName, { cName: rawParam, isCell: false });
      }
    }

    const res = this.compileExpr(decl.body, env, bodyLines, '  ');
    bodyLines.push(`  return ${res};`);
    return `${sig} {\n${bodyLines.join('\n')}\n}`;
  }

  private compileMain(mainExpr?: CoreExpr): string {
    this.inMain = true;
    const lines: string[] = [];
    lines.push('  tl_set_args(argc, argv);');
    if (mainExpr) {
      const res = this.compileExpr(mainExpr, new Map(), lines, '  ');
      lines.push(`  (void)${res};`);
    }
    lines.push('  return 0;');
    return `int main(int argc, char** argv) {\n${lines.join('\n')}\n}`;
  }

  private compileExpr(
    expr: CoreExpr,
    env: Map<string, CVarBinding>,
    lines: string[],
    indent: string
  ): string {
    switch (expr.kind) {
      case 'e_lit':
        return this.emitLiteral(expr.value, lines, indent);

      case 'e_var': {
        if (expr.name === 'Math_PI') {
          return this.emitTempExpr('_tl_box_double(3.14159265358979323846)', lines, indent);
        }
        if (expr.name === 'Math_TAU') {
          return this.emitTempExpr('_tl_box_double(6.28318530717958647692)', lines, indent);
        }
        if (expr.name === 'Math_E') {
          return this.emitTempExpr('_tl_box_double(2.71828182845904523536)', lines, indent);
        }
        if (expr.name === 'Path_sep') {
          return this.emitTempExpr('(void*)"/"', lines, indent);
        }
        if (expr.name in RAYLIB_COLOR_CONSTANTS) {
          return this.emitTempExpr(`(void*)${this.cStringLiteral(RAYLIB_COLOR_CONSTANTS[expr.name])}`, lines, indent);
        }
        if (expr.name in RAYLIB_KEY_CONSTANTS) {
          const kv = RAYLIB_KEY_CONSTANTS[expr.name];
          return this.emitTempExpr(`_tl_box_double(${Number.isInteger(kv) ? `${kv}.0` : String(kv)})`, lines, indent);
        }
        if (env.has(expr.name)) {
          const b = env.get(expr.name)!;
          return b.isCell ? this.emitTempExpr(`_tl_cell_get(${b.cName})`, lines, indent) : b.cName;
        }
        if (this.globalCNameMap.has(expr.name)) {
          return this.globalCNameMap.get(expr.name)!;
        }
        if (this.fnCNameMap.has(expr.name)) {
          return this.ensureFnClosureWrapper(expr.name, lines, indent);
        }
        if (this.externSigs.has(expr.name)) {
          return this.ensureExternClosureWrapper(this.externSigs.get(expr.name)!, lines, indent);
        }
        if (this.adtCtors.has(expr.name)) {
          const info = this.adtCtors.get(expr.name)!;
          if (info.arity === 0) {
            return this.emitTempExpr(`_tl_adt_new_named(${info.tagIndex}, ${this.cStringLiteral(info.name)}, 0)`, lines, indent);
          }
          return this.ensureCtorClosureWrapper(info, lines, indent);
        }
        const builtinWrap = this.ensureBuiltinClosureWrapper(expr.name, lines, indent);
        if (builtinWrap) {
          return builtinWrap;
        }
        if (this.isZeroArgBuiltin(expr.name)) {
          return this.emitBuiltinCall(expr.name, [], env, lines, indent);
        }
        return 'NULL';
      }

      case 'e_let': {
        // Detect contiguous chains of local lambda bindings (supports self- and mutual recursion).
        if (!expr.isGlobal && this.isLocalFnValue(expr.val)) {
          const chain: { name: string; val: CoreExpr; isMut?: boolean }[] = [];
          let cur: CoreExpr = expr;
          while (cur.kind === 'e_let' && !cur.isGlobal && this.isLocalFnValue(cur.val)) {
            chain.push({ name: cur.name, val: cur.val, isMut: cur.isMut });
            cur = cur.body;
          }
          const chainNames = new Set(chain.map(b => b.name));
          const recNames = new Set<string>();
          for (const b of chain) {
            const fvs = this.collectFreeVars(b.val, new Set());
            for (const fv of fvs) {
              if (chainNames.has(fv)) recNames.add(fv);
            }
          }
          if (recNames.size > 0) {
            const nextEnv = new Map(env);
            const preCells = new Map<string, string>();
            for (const b of chain) {
              if (recNames.has(b.name)) {
                const cellVar = this.nextTemp('cell');
                lines.push(`${indent}void* ${cellVar} = _tl_cell_new(NULL);`);
                nextEnv.set(b.name, { cName: cellVar, isCell: true });
                preCells.set(b.name, cellVar);
              }
            }
            const bodyAssigned = this.collectAssignedVars(cur);
            const bodyCaptured = this.collectCapturedVars(cur);
            for (const b of chain) {
              const compiledVal = this.compileExpr(b.val, nextEnv, lines, indent);
              if (preCells.has(b.name)) {
                lines.push(`${indent}_tl_cell_set(${preCells.get(b.name)!}, ${compiledVal});`);
              } else {
                const needCell = (Boolean(b.isMut) || bodyAssigned.has(b.name)) && bodyCaptured.has(b.name);
                if (needCell) {
                  const cellVar = this.nextTemp('cell');
                  lines.push(`${indent}void* ${cellVar} = _tl_cell_new(${compiledVal});`);
                  nextEnv.set(b.name, { cName: cellVar, isCell: true });
                } else {
                  const v = this.nextTemp('v');
                  lines.push(`${indent}void* ${v} = ${compiledVal};`);
                  lines.push(`${indent}(void)${v};`);
                  nextEnv.set(b.name, { cName: v, isCell: false });
                }
              }
            }
            return this.compileExpr(cur, nextEnv, lines, indent);
          }
        }

        const val = this.compileExpr(expr.val, env, lines, indent);
        if (expr.isGlobal && this.globalCNameMap.has(expr.name)) {
          const g = this.globalCNameMap.get(expr.name)!;
          lines.push(`${indent}${g} = ${val};`);
          return this.compileExpr(expr.body, env, lines, indent);
        }
        const needCell =
          (Boolean(expr.isMut) || this.collectAssignedVars(expr.body).has(expr.name)) &&
          this.collectCapturedVars(expr.body).has(expr.name);
        const nextEnv = new Map(env);
        if (needCell) {
          const cellVar = this.nextTemp('cell');
          lines.push(`${indent}void* ${cellVar} = _tl_cell_new(${val});`);
          nextEnv.set(expr.name, { cName: cellVar, isCell: true });
        } else {
          const v = this.nextTemp('v');
          lines.push(`${indent}void* ${v} = ${val};`);
          lines.push(`${indent}(void)${v};`);
          nextEnv.set(expr.name, { cName: v, isCell: false });
        }
        return this.compileExpr(expr.body, nextEnv, lines, indent);
      }

      case 'e_lam': {
        return this.compileLambda(expr, env, lines, indent);
      }

      case 'e_app': {
        const { callee, args } = this.unrollApp(expr);
        return this.compileCall(callee, args, env, lines, indent);
      }

      case 'e_con': {
        return this.compileCon(expr.name, expr.args, env, lines, indent);
      }

      case 'e_case': {
        return this.compileCase(expr.scrutinee, expr.arms, env, lines, indent);
      }

      case 'e_prim': {
        return this.compilePrim(expr.op, expr.args, env, lines, indent);
      }
    }
  }

  private emitLiteral(value: number | string | boolean | null, lines: string[], indent: string): string {
    if (value === null || value === undefined) return 'NULL';
    if (typeof value === 'boolean') {
      return this.emitTempExpr(`_tl_box_bool(${value ? 'true' : 'false'})`, lines, indent);
    }
    if (typeof value === 'number') {
      const lit = Number.isFinite(value)
        ? Number.isInteger(value)
          ? `${value}.0`
          : String(value)
        : Number.isNaN(value)
        ? 'NAN'
        : value > 0
        ? 'INFINITY'
        : '-INFINITY';
      return this.emitTempExpr(`_tl_box_double(${lit})`, lines, indent);
    }
    return this.emitTempExpr(`(void*)${this.cStringLiteral(value)}`, lines, indent);
  }

  private compileLambda(
    expr: { kind: 'e_lam'; param: string; paramType?: CoreType; returnType?: CoreType; body: CoreExpr },
    env: Map<string, CVarBinding>,
    lines: string[],
    indent: string
  ): string {
    const params: string[] = [];
    let cur: CoreExpr = expr;
    while (cur.kind === 'e_lam') {
      params.push(cur.param);
      const stop = Boolean(cur.isGroupEnd);
      cur = cur.body;
      if (stop) break;
    }
    const body = cur;
    const boundSet = new Set(params);
    const freeSet = this.collectFreeVars(body, boundSet);
    const captures: { name: string; binding: CVarBinding }[] = [];
    for (const fv of freeSet) {
      if (env.has(fv)) {
        captures.push({ name: fv, binding: env.get(fv)! });
      }
    }

    const lamName = `_tl_lam_${this.lambdaCounter++}`;
    const cParams = ['void* _env', ...params.map((_, i) => `void* _p${i}`)];
    this.helperProtos.push(`static TL_MAYBE_UNUSED void* ${lamName}(${cParams.join(', ')});`);

    const lamLines: string[] = ['  (void)_env;'];
    const lamEnv = new Map<string, CVarBinding>();
    for (let i = 0; i < captures.length; i++) {
      const cap = captures[i];
      const slotVar = this.nextTemp('cap');
      lamLines.push(`  void* ${slotVar} = _tl_env_get(_env, ${i});`);
      lamEnv.set(cap.name, { cName: slotVar, isCell: cap.binding.isCell });
    }
    const innerCaptured = this.collectCapturedVars(body);
    const innerAssigned = this.collectAssignedVars(body);
    for (let i = 0; i < params.length; i++) {
      const pName = params[i];
      const rawParam = `_p${i}`;
      if (innerCaptured.has(pName) && innerAssigned.has(pName)) {
        const cellVar = this.nextTemp('cell');
        lamLines.push(`  void* ${cellVar} = _tl_cell_new(${rawParam});`);
        lamEnv.set(pName, { cName: cellVar, isCell: true });
      } else {
        lamLines.push(`  (void)${rawParam};`);
        lamEnv.set(pName, { cName: rawParam, isCell: false });
      }
    }

    const savedInMain = this.inMain;
    const savedStack = this.switchFallFlagStack;
    this.inMain = false;
    this.switchFallFlagStack = [];
    const res = this.compileExpr(body, lamEnv, lamLines, '  ');
    this.inMain = savedInMain;
    this.switchFallFlagStack = savedStack;
    lamLines.push(`  return ${res};`);
    this.helperDefs.push(`static TL_MAYBE_UNUSED void* ${lamName}(${cParams.join(', ')}) {\n${lamLines.join('\n')}\n}`);

    if (captures.length === 0) {
      return this.emitTempExpr(`_tl_make_closure((void*)${lamName}, NULL)`, lines, indent);
    }
    const envVar = this.nextTemp('env');
    lines.push(`${indent}void* ${envVar} = _tl_env_alloc(${captures.length});`);
    for (let i = 0; i < captures.length; i++) {
      lines.push(`${indent}_tl_env_set(${envVar}, ${i}, ${captures[i].binding.cName});`);
    }
    return this.emitTempExpr(`_tl_make_closure((void*)${lamName}, ${envVar})`, lines, indent);
  }

  private ensureFnClosureWrapper(fnName: string, lines: string[], indent: string): string {
    if (!this.fnWrapperMap.has(fnName)) {
      const cName = this.fnCNameMap.get(fnName)!;
      const arity = this.fnArityMap.get(fnName) ?? 0;
      const wrapName = `_tl_wrap_${cName}`;
      const args = Array.from({ length: arity }, (_, i) => `_p${i}`);
      const cParams = ['void* _env', ...args.map(a => `void* ${a}`)];
      this.helperProtos.push(`static TL_MAYBE_UNUSED void* ${wrapName}(${cParams.join(', ')});`);
      this.helperDefs.push(
        `static TL_MAYBE_UNUSED void* ${wrapName}(${cParams.join(', ')}) {\n  (void)_env;\n  return ${cName}(${args.join(', ')});\n}`
      );
      this.fnWrapperMap.set(fnName, wrapName);
    }
    const wrap = this.fnWrapperMap.get(fnName)!;
    return this.emitTempExpr(`_tl_make_closure((void*)${wrap}, NULL)`, lines, indent);
  }

  private ensureCtorClosureWrapper(info: CoreADTConstructorInfo, lines: string[], indent: string): string {
    const key = `__ctor_${info.name}`;
    if (!this.fnWrapperMap.has(key)) {
      const wrapName = `_tl_ctor_${this.sanitize(info.name)}`;
      const args = Array.from({ length: info.arity }, (_, i) => `_p${i}`);
      const cParams = ['void* _env', ...args.map(a => `void* ${a}`)];
      this.helperProtos.push(`static TL_MAYBE_UNUSED void* ${wrapName}(${cParams.join(', ')});`);
      const callArgs = args.length > 0 ? `, ${args.join(', ')}` : '';
      this.helperDefs.push(
        `static TL_MAYBE_UNUSED void* ${wrapName}(${cParams.join(', ')}) {\n  (void)_env;\n  return _tl_adt_new_named(${info.tagIndex}, ${this.cStringLiteral(info.name)}, ${info.arity}${callArgs});\n}`
      );
      this.fnWrapperMap.set(key, wrapName);
    }
    const wrap = this.fnWrapperMap.get(key)!;
    return this.emitTempExpr(`_tl_make_closure((void*)${wrap}, NULL)`, lines, indent);
  }

  private ensureExternClosureWrapper(sig: CExternSig, lines: string[], indent: string): string {
    const key = `__extern_${sig.name}`;
    if (!this.fnWrapperMap.has(key)) {
      const wrapName = `_tl_ext_wrap_${this.sanitize(sig.name)}`;
      const args = Array.from({ length: sig.paramTypes.length }, (_, i) => `_p${i}`);
      const cParams = ['void* _env', ...args.map(a => `void* ${a}`)];
      const marshaled = args.map((a, i) => this.marshalToExternArg(a, sig.paramTypes[i]));
      const callExpr = `${sig.cSymbol}(${marshaled.join(', ')})`;
      let body: string;
      if (sig.retType === 'void') {
        body = `  (void)_env;\n  ${callExpr};\n  return NULL;`;
      } else if (sig.retType === 'double' || sig.retType === 'float' || sig.retType === 'int32_t' || sig.retType === 'int64_t') {
        body = `  (void)_env;\n  return _tl_box_double((double)(${callExpr}));`;
      } else if (sig.retType === 'bool') {
        body = `  (void)_env;\n  return _tl_box_bool(${callExpr});`;
      } else {
        body = `  (void)_env;\n  return (void*)(${callExpr});`;
      }
      this.helperProtos.push(`static TL_MAYBE_UNUSED void* ${wrapName}(${cParams.join(', ')});`);
      this.helperDefs.push(`static TL_MAYBE_UNUSED void* ${wrapName}(${cParams.join(', ')}) {\n${body}\n}`);
      this.fnWrapperMap.set(key, wrapName);
    }
    const wrap = this.fnWrapperMap.get(key)!;
    return this.emitTempExpr(`_tl_make_closure((void*)${wrap}, NULL)`, lines, indent);
  }

  private ensureBuiltinClosureWrapper(name: string, lines: string[], indent: string): string | null {
    const specs: Record<string, { params: (ExternCType | 'void*')[]; call: (args: string[]) => string; ret: ExternCType | 'void*' }> = {
      IO_readLine: { params: [], call: () => 'IO_readLine()', ret: 'const char*' },
      IO_readAll: { params: [], call: () => 'IO_readAll()', ret: 'const char*' },
      IO_prompt: { params: ['const char*'], call: (a) => `IO_prompt(${a[0]})`, ret: 'const char*' },
      IO_eprintln: { params: ['const char*'], call: (a) => `IO_eprintln(${a[0]})`, ret: 'void' },
      String_trim: { params: ['const char*'], call: (a) => `String_trim(${a[0]})`, ret: 'const char*' },
      String_toUpperCase: { params: ['const char*'], call: (a) => `String_toUpperCase(${a[0]})`, ret: 'const char*' },
      String_toLowerCase: { params: ['const char*'], call: (a) => `String_toLowerCase(${a[0]})`, ret: 'const char*' },
      String_isEmpty: { params: ['const char*'], call: (a) => `String_isEmpty(${a[0]})`, ret: 'bool' },
      Math_abs: { params: ['double'], call: (a) => `Math_abs(${a[0]})`, ret: 'double' },
      Math_sqrt: { params: ['double'], call: (a) => `Math_sqrt(${a[0]})`, ret: 'double' },
      Math_floor: { params: ['double'], call: (a) => `Math_floor(${a[0]})`, ret: 'double' },
      Math_ceil: { params: ['double'], call: (a) => `Math_ceil(${a[0]})`, ret: 'double' },
      Math_round: { params: ['double'], call: (a) => `Math_round(${a[0]})`, ret: 'double' },
      Math_tan: { params: ['double'], call: (a) => `Math_tan(${a[0]})`, ret: 'double' },
      Math_asin: { params: ['double'], call: (a) => `Math_asin(${a[0]})`, ret: 'double' },
      Math_acos: { params: ['double'], call: (a) => `Math_acos(${a[0]})`, ret: 'double' },
      Math_atan: { params: ['double'], call: (a) => `Math_atan(${a[0]})`, ret: 'double' },
      Math_hypot: { params: ['double', 'double'], call: (a) => `Math_hypot(${a[0]}, ${a[1]})`, ret: 'double' },
      Math_clamp: { params: ['double', 'double', 'double'], call: (a) => `Math_clamp(${a[0]}, ${a[1]}, ${a[2]})`, ret: 'double' },
      Math_lerp: { params: ['double', 'double', 'double'], call: (a) => `Math_lerp(${a[0]}, ${a[1]}, ${a[2]})`, ret: 'double' },
      Math_sign: { params: ['double'], call: (a) => `Math_sign(${a[0]})`, ret: 'double' },
      Math_trunc: { params: ['double'], call: (a) => `Math_trunc(${a[0]})`, ret: 'double' },
      Math_fract: { params: ['double'], call: (a) => `Math_fract(${a[0]})`, ret: 'double' },
      Math_degToRad: { params: ['double'], call: (a) => `Math_degToRad(${a[0]})`, ret: 'double' },
      Math_radToDeg: { params: ['double'], call: (a) => `Math_radToDeg(${a[0]})`, ret: 'double' },
      Option_Some: { params: ['void*'], call: (a) => `Option_Some(${a[0]})`, ret: 'void*' },
      Result_Ok: { params: ['void*'], call: (a) => `Result_Ok(${a[0]})`, ret: 'void*' },
      Result_Err: { params: ['void*'], call: (a) => `Result_Err(${a[0]})`, ret: 'void*' },
      Either_Left: { params: ['void*'], call: (a) => `Either_Left(${a[0]})`, ret: 'void*' },
      Either_Right: { params: ['void*'], call: (a) => `Either_Right(${a[0]})`, ret: 'void*' },
      Either_fold: { params: ['void*', 'void*', 'void*'], call: (a) => `Either_fold(${a[0]}, ${a[1]}, ${a[2]})`, ret: 'void*' },
      Path_normalize: { params: ['const char*'], call: (a) => `Path_normalize(${a[0]})`, ret: 'const char*' },
      Path_dirname: { params: ['const char*'], call: (a) => `Path_dirname(${a[0]})`, ret: 'const char*' },
      Path_basename: { params: ['const char*'], call: (a) => `Path_basename(${a[0]})`, ret: 'const char*' },
      Path_extname: { params: ['const char*'], call: (a) => `Path_extname(${a[0]})`, ret: 'const char*' },
      Path_stem: { params: ['const char*'], call: (a) => `Path_stem(${a[0]})`, ret: 'const char*' },
      Path_isAbsolute: { params: ['const char*'], call: (a) => `Path_isAbsolute(${a[0]})`, ret: 'bool' },
      Path_split: { params: ['const char*'], call: (a) => `Path_split(${a[0]})`, ret: 'void*' },
      Path_joinAll: { params: ['void*'], call: (a) => `Path_joinAll(${a[0]})`, ret: 'const char*' },
      Path_join: { params: ['const char*', 'const char*'], call: (a) => `Path_join(${a[0]}, ${a[1]})`, ret: 'const char*' },
      Path_withExt: { params: ['const char*', 'const char*'], call: (a) => `Path_withExt(${a[0]}, ${a[1]})`, ret: 'const char*' },
      Base64_encode: { params: ['const char*'], call: (a) => `Base64_encode(${a[0]})`, ret: 'const char*' },
      Base64_decode: { params: ['const char*'], call: (a) => `Base64_decode(${a[0]})`, ret: 'const char*' },
      Base64_encodeUrl: { params: ['const char*'], call: (a) => `Base64_encodeUrl(${a[0]})`, ret: 'const char*' },
      Base64_decodeUrl: { params: ['const char*'], call: (a) => `Base64_decodeUrl(${a[0]})`, ret: 'const char*' },
      Base64_isValid: { params: ['const char*'], call: (a) => `Base64_isValid(${a[0]})`, ret: 'bool' },
      URL_parse: { params: ['const char*'], call: (a) => `URL_parse(${a[0]})`, ret: 'void*' },
      URL_format: { params: ['void*'], call: (a) => `URL_format(${a[0]})`, ret: 'const char*' },
      URL_encode: { params: ['const char*'], call: (a) => `URL_encode(${a[0]})`, ret: 'const char*' },
      URL_decode: { params: ['const char*'], call: (a) => `URL_decode(${a[0]})`, ret: 'const char*' },
      URL_parseQuery: { params: ['const char*'], call: (a) => `URL_parseQuery(${a[0]})`, ret: 'void*' },
      URL_buildQuery: { params: ['void*'], call: (a) => `URL_buildQuery(${a[0]})`, ret: 'const char*' },
      URL_getParam: { params: ['const char*', 'const char*'], call: (a) => `URL_getParam(${a[0]}, ${a[1]})`, ret: 'const char*' },
      URL_hasParam: { params: ['const char*', 'const char*'], call: (a) => `URL_hasParam(${a[0]}, ${a[1]})`, ret: 'bool' },
      URL_isValid: { params: ['const char*'], call: (a) => `URL_isValid(${a[0]})`, ret: 'bool' },
      Time_now: { params: [], call: () => 'Time_now()', ret: 'double' },
      Time_nowSeconds: { params: [], call: () => 'Time_nowSeconds()', ret: 'double' },
      Time_year: { params: ['double'], call: (a) => `Time_year(${a[0]})`, ret: 'double' },
      Time_month: { params: ['double'], call: (a) => `Time_month(${a[0]})`, ret: 'double' },
      Time_day: { params: ['double'], call: (a) => `Time_day(${a[0]})`, ret: 'double' },
      Time_hours: { params: ['double'], call: (a) => `Time_hours(${a[0]})`, ret: 'double' },
      Time_minutes: { params: ['double'], call: (a) => `Time_minutes(${a[0]})`, ret: 'double' },
      Time_seconds: { params: ['double'], call: (a) => `Time_seconds(${a[0]})`, ret: 'double' },
      Time_weekday: { params: ['double'], call: (a) => `Time_weekday(${a[0]})`, ret: 'double' },
      Time_formatIso: { params: ['double'], call: (a) => `Time_formatIso(${a[0]})`, ret: 'const char*' },
      Time_parseIso: { params: ['const char*'], call: (a) => `Time_parseIso(${a[0]})`, ret: 'double' },
    };
    const spec = specs[name];
    if (!spec) return null;

    const key = `__builtin_${name}`;
    if (!this.fnWrapperMap.has(key)) {
      const wrapName = `_tl_bi_wrap_${this.sanitize(name)}`;
      const args = Array.from({ length: spec.params.length }, (_, i) => `_p${i}`);
      const cParams = ['void* _env', ...args.map(a => `void* ${a}`)];
      const marshaled = args.map((a, i) =>
        spec.params[i] === 'void*' ? a : this.marshalToExternArg(a, spec.params[i] as ExternCType)
      );
      const callExpr = spec.call(marshaled);
      let body: string;
      if (spec.ret === 'void') {
        body = `  (void)_env;\n  ${callExpr};\n  return NULL;`;
      } else if (spec.ret === 'double') {
        body = `  (void)_env;\n  return _tl_box_double((double)(${callExpr}));`;
      } else if (spec.ret === 'bool') {
        body = `  (void)_env;\n  return _tl_box_bool(${callExpr});`;
      } else {
        body = `  (void)_env;\n  return (void*)(${callExpr});`;
      }
      this.helperProtos.push(`static TL_MAYBE_UNUSED void* ${wrapName}(${cParams.join(', ')});`);
      this.helperDefs.push(`static TL_MAYBE_UNUSED void* ${wrapName}(${cParams.join(', ')}) {\n${body}\n}`);
      this.fnWrapperMap.set(key, wrapName);
    }
    const wrap = this.fnWrapperMap.get(key)!;
    return this.emitTempExpr(`_tl_make_closure((void*)${wrap}, NULL)`, lines, indent);
  }

  private compileCall(
    callee: CoreExpr,
    args: CoreExpr[],
    env: Map<string, CVarBinding>,
    lines: string[],
    indent: string
  ): string {
    if (callee.kind === 'e_var' && !env.has(callee.name) && !this.globalCNameMap.has(callee.name)) {
      const name = callee.name;

      // User-defined top-level function call
      if (this.fnCNameMap.has(name)) {
        const arity = this.fnArityMap.get(name)!;
        const cleanArgs = arity === 0 ? [] : args.slice(0, arity);
        const compiled: string[] = [];
        for (let i = 0; i < arity; i++) {
          compiled.push(cleanArgs[i] ? this.compileExpr(cleanArgs[i], env, lines, indent) : 'NULL');
        }
        return this.emitTempExpr(`${this.fnCNameMap.get(name)!}(${compiled.join(', ')})`, lines, indent);
      }

      // Extern C FFI call (typed C ABI marshaling)
      if (this.externSigs.has(name)) {
        return this.compileExternCall(this.externSigs.get(name)!, args, env, lines, indent);
      }

      // ADT constructor call
      if (this.adtCtors.has(name)) {
        return this.compileCon(name, args, env, lines, indent);
      }

      // Built-in stdlib / runtime helper
      if (this.isBuiltinName(name)) {
        return this.emitBuiltinCall(name, args, env, lines, indent);
      }
    }

    // Dynamic closure invocation
    const clos = this.compileExpr(callee, env, lines, indent);
    const cleanArgs =
      args.length === 1 && args[0].kind === 'e_lit' && args[0].value === null ? [] : args;
    const compiled = cleanArgs.map(a => this.compileExpr(a, env, lines, indent));
    const callArgs = [clos, String(compiled.length), ...compiled].join(', ');
    return this.emitTempExpr(`_tl_call_closure_p(${callArgs})`, lines, indent);
  }

  private compileExternCall(
    sig: CExternSig,
    args: CoreExpr[],
    env: Map<string, CVarBinding>,
    lines: string[],
    indent: string
  ): string {
    const cleanArgs =
      sig.paramTypes.length === 0 ? [] : args.filter(a => !(args.length === 1 && a.kind === 'e_lit' && a.value === null));
    const marshaled: string[] = [];
    for (let i = 0; i < sig.paramTypes.length; i++) {
      const t = sig.paramTypes[i];
      const v = cleanArgs[i] ? this.compileExpr(cleanArgs[i], env, lines, indent) : 'NULL';
      marshaled.push(this.marshalToExternArg(v, t));
    }
    const call = `${sig.cSymbol}(${marshaled.join(', ')})`;
    if (sig.retType === 'void') {
      lines.push(`${indent}${call};`);
      return 'NULL';
    }
    if (sig.retType === 'double' || sig.retType === 'float' || sig.retType === 'int32_t' || sig.retType === 'int64_t') {
      return this.emitTempExpr(`_tl_box_double((double)(${call}))`, lines, indent);
    }
    if (sig.retType === 'bool') {
      return this.emitTempExpr(`_tl_box_bool(${call})`, lines, indent);
    }
    return this.emitTempExpr(`(void*)(${call})`, lines, indent);
  }

  private marshalToExternArg(val: string, target: ExternCType): string {
    switch (target) {
      case 'int32_t':
        return `(int32_t)_tl_unbox_double(${val})`;
      case 'int64_t':
        return `(int64_t)_tl_unbox_double(${val})`;
      case 'float':
        return `(float)_tl_unbox_double(${val})`;
      case 'double':
        return `_tl_unbox_double(${val})`;
      case 'bool':
        return `_tl_unbox_bool(${val})`;
      case 'const char*':
        return `(${val} ? (const char*)_tl_any_to_string(${val}) : "")`;
      case 'void':
        return 'NULL';
    }
  }

  private isZeroArgBuiltin(name: string): boolean {
    return (
      name === 'Math_random' ||
      name === 'random' ||
      name === 'time_now' ||
      name === 'Date_now' ||
      name === 'Node_now' ||
      name === 'tl_frame_begin' ||
      name === 'tl_frame_end' ||
      name === 'Option_None' ||
      name === 'Reader_ask' ||
      name === 'State_get' ||
      name === 'Ord_Less' ||
      name === 'Ord_Equal' ||
      name === 'Ord_Greater' ||
      name === 'Monoid_Sum_empty' ||
      name === 'Monoid_Product_empty' ||
      name === 'Monoid_String_empty' ||
      name === 'Monoid_Array_empty' ||
      name === 'Monoid_All_empty' ||
      name === 'Monoid_Any_empty' ||
      name === 'OS_args' ||
      name === 'OS_argCount' ||
      name === 'Net_lastError' ||
      name === 'Map_new' ||
      name === 'Set_new' ||
      name === 'Async_yieldNow' ||
      name === 'Thread_cpuCount' ||
      name === 'Thread_currentId' ||
      name === 'Thread_yieldNow' ||
      name === 'Channel_unbounded' ||
      name === 'Time_now' ||
      name === 'Time_nowSeconds' ||
      name === 'Raylib_closeWindow' ||
      name === 'Raylib_isWindowReady' ||
      name === 'Raylib_windowShouldClose' ||
      name === 'Raylib_getScreenWidth' ||
      name === 'Raylib_getScreenHeight' ||
      name === 'Raylib_getFrameTime' ||
      name === 'Raylib_getFPS' ||
      name === 'Raylib_getTime' ||
      name === 'Raylib_getCanvas' ||
      name === 'Raylib_getContext' ||
      name === 'Raylib_beginDrawing' ||
      name === 'Raylib_endDrawing' ||
      name === 'Raylib_endMode2D' ||
      name === 'Raylib_getKeyPressed' ||
      name === 'Raylib_getCharPressed' ||
      name === 'Raylib_getMouseX' ||
      name === 'Raylib_getMouseY' ||
      name === 'Raylib_getMouseDeltaX' ||
      name === 'Raylib_getMouseDeltaY' ||
      name === 'Raylib_getMouseWheelMove' ||
      name === 'ImGui_newFrame' ||
      name === 'ImGui_end' ||
      name === 'ImGui_render' ||
      name === 'ImGui_getTheme' ||
      name === 'ImGui_wantCaptureMouse' ||
      name === 'ImGui_wantCaptureKeyboard' ||
      name === 'ImGui_isItemHovered' ||
      name === 'ImGui_nextColumn' ||
      name === 'ImGui_separator'
    );
  }

  private isBuiltinName(name: string): boolean {
    return [
      'println', 'print', 'to_string', 'concat', 'len', 'length', 'Array_len', 'Array_length', 'String_len',
      'parse_int', 'parse_float', 'String_parseInt', 'String_parseFloat', 'time_now', 'Date_now',
      'tl_frame_begin', 'tl_frame_end',
      'Math_min', 'min', 'Math_max', 'max', 'Math_atan2', 'atan2', 'Math_log', 'log', 'Math_random', 'random',
      'Math_sqrt', 'sqrt', 'Math_pow', 'pow', 'Math_abs', 'abs', 'Math_floor', 'floor', 'Math_ceil', 'ceil',
      'Math_sin', 'sin', 'Math_cos', 'cos', 'Math_round', 'round',
      'Math_tan', 'tan', 'Math_asin', 'asin', 'Math_acos', 'acos', 'Math_atan', 'atan',
      'Math_hypot', 'hypot', 'Math_clamp', 'clamp', 'Math_lerp', 'lerp',
      'Math_sign', 'sign', 'Math_trunc', 'trunc', 'Math_fract', 'fract',
      'Math_degToRad', 'degToRad', 'Math_radToDeg', 'radToDeg',
      'Math_bitwise_and', 'Math_bitwise_or', 'Math_bitwise_xor', 'Math_bitwise_not',
      'Math_bitwise_shl', 'Math_bitwise_shr',
      'map', 'filter', 'flatMap', 'Array_map', 'Array_filter', 'Array_reduce',
      'Array_push', 'Array_pop', 'Array_slice', 'slice', 'Array_concat', 'Array_join',
      'Array_reverse', 'Array_includes', 'Array_indexOf', 'Array_find', 'Array_some', 'Array_every', 'Array_flatMap', 'Array_sort', 'Array_range',
      'String_concat', 'String_trim', 'String_toUpperCase', 'String_toUpper', 'String_toLowerCase', 'String_toLower',
      'String_split', 'String_slice', 'String_substring', 'String_contains', 'String_startsWith', 'String_endsWith',
      'String_indexOf', 'String_replace',
      'String_charCodeAt', 'char_code', 'String_fromCharCode', 'from_char_code', 'String_repeat', 'String_padStart', 'String_padEnd', 'String_lastIndexOf', 'String_replaceAll', 'String_isEmpty',
      // Monadic stdlib
      'Option_Some', 'Option_pure', 'Option_of', 'Option_None', 'Option_isSome', 'Option_isNone',
      'Option_getOrElse', 'Option_map', 'Option_flatMap', 'Option_filter', 'Option_flatten',
      'Option_orElse', 'Option_fromNullable', 'Option_fold', 'Option_toResult',
      'Result_Ok', 'Result_pure', 'Result_of', 'Result_Err', 'Result_isOk', 'Result_isErr',
      'Result_getOrElse', 'Result_map', 'Result_mapError', 'Result_flatMap', 'Result_orElse',
      'Result_fold', 'Result_toOption',
      'Either_Left', 'Either_left', 'Either_Right', 'Either_right', 'Either_pure', 'Either_of',
      'Either_isLeft', 'Either_isRight', 'Either_getOrElse', 'Either_map', 'Either_mapLeft',
      'Either_flatMap', 'Either_swap', 'Either_fold',
      'Reader_pure', 'Reader_of', 'Reader_ask', 'Reader_asks', 'Reader_run', 'Reader_map', 'Reader_flatMap',
      'Writer_pure', 'Writer_of', 'Writer_tell', 'Writer_run', 'Writer_value', 'Writer_log',
      'Writer_map', 'Writer_flatMap',
      'State_pure', 'State_of', 'State_get', 'State_set', 'State_modify', 'State_run',
      'State_evalState', 'State_execState', 'State_map', 'State_flatMap',
      'Task_pure', 'Task_of', 'Task_succeed', 'Task_delay', 'Task_run', 'Task_map', 'Task_flatMap',
      'IO_pure', 'IO_of', 'IO_delay', 'IO_run', 'IO_map', 'IO_flatMap',
      // Algebraic stdlib
      'Setoid_equals', 'Setoid_notEquals',
      'Ord_Less', 'Ord_Equal', 'Ord_Greater', 'Ord_compare', 'Ord_min', 'Ord_max',
      'Ord_clamp', 'Ord_between', 'Ord_isLess', 'Ord_isGreater', 'Ord_isEqual',
      'Semigroup_combine', 'SemiGroup_combine', 'Monoid_combine',
      'Semigroup_concatAll', 'Semigroup_combineAll', 'SemiGroup_concatAll', 'SemiGroup_combineAll',
      'Monoid_concatAll', 'Monoid_empty',
      'Monoid_Sum_empty', 'Monoid_Sum_combine', 'Monoid_Product_empty', 'Monoid_Product_combine',
      'Monoid_String_empty', 'Monoid_String_combine', 'Monoid_Array_empty', 'Monoid_Array_combine',
      'Monoid_All_empty', 'Monoid_All_combine', 'Monoid_Any_empty', 'Monoid_Any_combine',
      'Group_invert', 'Group_subtract',
      'Functor_map', 'Contravariant_cmap', 'Contravariant_contramap',
      'Applicative_pure', 'Applicative_ap', 'Applicative_lift2',
      'Validation_Valid', 'Validation_pure', 'Validation_Invalid', 'Validation_isValid',
      'Validation_isInvalid', 'Validation_accumulate', 'Validation_getOrElse',
      'Bifunctor_bimap', 'Foldable_foldLeft',
      // Node HTTP server simulation
      'Node_createApp', 'Node_get', 'Node_post', 'Node_use', 'Node_listen',
      'Node_send', 'Node_json', 'Node_status', 'Node_now',
      // Map / Set / JSON / OS / FS / IO
      'Map_new', 'Map_set', 'Map_get', 'Map_has', 'Map_delete',
      'Map_keys', 'Map_values', 'Map_entries', 'Map_size', 'Map_clear',
      'Set_new', 'Set_add', 'Set_has', 'Set_delete', 'Set_values', 'Set_size', 'Set_clear',
      'JSON_parse', 'JSON_stringify',
      'OS_args', 'args', 'OS_argCount', 'arg_count', 'OS_env', 'OS_exit', 'exit', 'OS_sleep',
      'FS_readFile', 'read_file', 'FS_writeFile', 'write_file', 'FS_exists', 'FS_readDir', 'FS_mkdir', 'FS_remove',
      'IO_eprintln', 'eprintln', 'IO_readLine', 'IO_prompt', 'IO_readAll',
      // Net / HTTP
      'Net_connect', 'Net_listen', 'Net_accept', 'Net_send', 'Net_recv', 'Net_recvAll',
      'Net_close', 'Net_localPort', 'Net_setTimeout', 'Net_resolve', 'Net_lastError', 'Net_parseUrl',
      'HTTP_get', 'HTTP_post', 'HTTP_request', 'HTTP_readRequest', 'HTTP_writeResponse',
      'HTTP_urlEncode', 'HTTP_urlDecode',
      'HTTP_response', 'HTTP_text', 'HTTP_json', 'HTTP_fetch', 'HTTP_fetchWith',
      'HTTP_serve', 'HTTP_serveAsync', 'HTTP_stopServer', 'HTTP_serverPort',
      // Async / Thread / Channel / Sync
      'Async_spawn', 'Async_resolve', 'Async_await', 'Async_blockOn',
      'Async_all', 'Async_race', 'Async_sleep', 'Async_yieldNow',
      'Thread_spawn', 'Thread_join', 'Thread_cpuCount', 'Thread_currentId', 'Thread_yieldNow',
      'Channel_unbounded', 'Channel_bounded', 'Channel_send', 'Channel_recv', 'Channel_tryRecv',
      'Channel_close', 'Channel_isClosed', 'Channel_len',
      'Sync_newMutex', 'Sync_withLock', 'Sync_get', 'Sync_set', 'Sync_update',
      'Sync_newAtomic', 'Sync_load', 'Sync_store', 'Sync_add', 'Sync_compareAndSwap',
      // Path / Base64 / URL / Time
      'Path_join', 'Path_joinAll', 'Path_normalize', 'Path_dirname', 'Path_basename',
      'Path_extname', 'Path_stem', 'Path_withExt', 'Path_isAbsolute', 'Path_split',
      'Base64_encode', 'Base64_decode', 'Base64_encodeUrl', 'Base64_decodeUrl', 'Base64_isValid',
      'URL_parse', 'URL_format', 'URL_encode', 'URL_decode', 'URL_parseQuery',
      'URL_buildQuery', 'URL_getParam', 'URL_hasParam', 'URL_isValid',
      'Time_now', 'Time_nowSeconds', 'Time_fromParts', 'Time_year', 'Time_month', 'Time_day',
      'Time_hours', 'Time_minutes', 'Time_seconds', 'Time_weekday', 'Time_formatIso', 'Time_parseIso',
      'Time_addSeconds', 'Time_addMinutes', 'Time_addHours', 'Time_addDays', 'Time_diffMs', 'Time_sleep',
      // Raylib & ImGui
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
      'Raylib_drawEllipse', 'Raylib_drawRing',
      'Raylib_drawTriangle', 'Raylib_drawTriangleLines',
      'Raylib_drawPoly', 'Raylib_drawPolyLines', 'Raylib_drawGrid',
      'Raylib_drawText', 'Raylib_drawTextEx', 'Raylib_measureText', 'Raylib_drawFPS',
      'Raylib_isKeyDown', 'Raylib_isKeyPressed', 'Raylib_isKeyReleased', 'Raylib_getKeyPressed', 'Raylib_getCharPressed',
      'Raylib_isMouseButtonDown', 'Raylib_isMouseButtonPressed', 'Raylib_isMouseButtonReleased',
      'Raylib_getMouseX', 'Raylib_getMouseY', 'Raylib_getMouseDeltaX', 'Raylib_getMouseDeltaY', 'Raylib_getMouseWheelMove',
      'Raylib_checkCollisionRecs', 'Raylib_checkCollisionCircles', 'Raylib_checkCollisionCircleRec',
      'Raylib_checkCollisionPointRec', 'Raylib_checkCollisionPointCircle', 'Raylib_playSound',
      'ImGui_init', 'ImGui_newFrame', 'ImGui_begin', 'ImGui_end', 'ImGui_render', 'ImGui_runLoop',
      'ImGui_setTheme', 'ImGui_getTheme',
      'ImGui_wantCaptureMouse', 'ImGui_wantCaptureKeyboard', 'ImGui_isItemHovered',
      'ImGui_sameLine', 'ImGui_spacing', 'ImGui_indent', 'ImGui_unindent', 'ImGui_columns', 'ImGui_nextColumn', 'ImGui_separator',
      'ImGui_text', 'ImGui_textColored', 'ImGui_textDisabled', 'ImGui_textWrapped', 'ImGui_bulletText', 'ImGui_labelText',
      'ImGui_progressBar', 'ImGui_button', 'ImGui_smallButton', 'ImGui_coloredButton',
      'ImGui_checkbox', 'ImGui_radioButton', 'ImGui_sliderFloat', 'ImGui_sliderInt', 'ImGui_dragFloat',
      'ImGui_inputText', 'ImGui_combo', 'ImGui_colorEdit', 'ImGui_collapsingHeader', 'ImGui_tabBar',
      'ImGui_plotLines', 'ImGui_plotHistogram',
    ].includes(name);
  }

  private emitBuiltinCall(
    name: string,
    args: CoreExpr[],
    env: Map<string, CVarBinding>,
    lines: string[],
    indent: string
  ): string {
    const clean =
      args.length === 1 && args[0].kind === 'e_lit' && args[0].value === null ? [] : args;
    const a = clean.map(x => this.compileExpr(x, env, lines, indent));
    const g = (i: number) => a[i] ?? 'NULL';
    const d = (i: number) => `_tl_unbox_double(${g(i)})`;
    const dd = (i: number, defVal: number) =>
      i < a.length ? d(i) : (Number.isInteger(defVal) ? `${defVal}.0` : String(defVal));
    const b = (i: number) => `_tl_unbox_bool(${g(i)})`;
    const bd = (i: number, defVal: boolean) =>
      i < a.length ? b(i) : (defVal ? 'true' : 'false');
    const s = (i: number) => `_tl_any_to_string(${g(i)})`;
    const sd = (i: number, defVal: string) =>
      i < a.length ? s(i) : this.cStringLiteral(defVal);

    switch (name) {
      case 'println':
        return this.emitTempExpr(`_tl_println(${g(0)})`, lines, indent);
      case 'print':
        return this.emitTempExpr(`_tl_print(${g(0)})`, lines, indent);
      case 'to_string':
        return this.emitTempExpr(`_tl_to_string_any(${g(0)})`, lines, indent);
      case 'concat':
      case 'String_concat':
        return this.emitTempExpr(`(void*)concat(${s(0)}, ${s(1)})`, lines, indent);
      case 'len':
      case 'length':
      case 'Array_len':
      case 'Array_length':
      case 'String_len':
        return this.emitTempExpr(`_tl_box_double(len(${g(0)}))`, lines, indent);
      case 'parse_int':
      case 'String_parseInt':
        return this.emitTempExpr(`_tl_box_double(parse_int(${s(0)}))`, lines, indent);
      case 'parse_float':
      case 'String_parseFloat':
        return this.emitTempExpr(`_tl_box_double(parse_float(${s(0)}))`, lines, indent);
      case 'time_now':
      case 'Date_now':
        return this.emitTempExpr(`_tl_box_double(time_now())`, lines, indent);
      case 'tl_frame_begin':
        lines.push(`${indent}tl_frame_begin();`);
        return 'NULL';
      case 'tl_frame_end':
        lines.push(`${indent}tl_frame_end();`);
        return 'NULL';

      case 'Math_min':
      case 'min':
        return this.emitTempExpr(`_tl_box_double(Math_min(${d(0)}, ${d(1)}))`, lines, indent);
      case 'Math_max':
      case 'max':
        return this.emitTempExpr(`_tl_box_double(Math_max(${d(0)}, ${d(1)}))`, lines, indent);
      case 'Math_atan2':
      case 'atan2':
        return this.emitTempExpr(`_tl_box_double(Math_atan2(${d(0)}, ${d(1)}))`, lines, indent);
      case 'Math_log':
      case 'log':
        return this.emitTempExpr(`_tl_box_double(Math_log(${d(0)}))`, lines, indent);
      case 'Math_random':
      case 'random':
        return this.emitTempExpr(`_tl_box_double(Math_random())`, lines, indent);
      case 'Math_sqrt':
      case 'sqrt':
        return this.emitTempExpr(`_tl_box_double(Math_sqrt(${d(0)}))`, lines, indent);
      case 'Math_pow':
      case 'pow':
        return this.emitTempExpr(`_tl_box_double(Math_pow(${d(0)}, ${d(1)}))`, lines, indent);
      case 'Math_abs':
      case 'abs':
        return this.emitTempExpr(`_tl_box_double(Math_abs(${d(0)}))`, lines, indent);
      case 'Math_floor':
      case 'floor':
        return this.emitTempExpr(`_tl_box_double(Math_floor(${d(0)}))`, lines, indent);
      case 'Math_ceil':
      case 'ceil':
        return this.emitTempExpr(`_tl_box_double(Math_ceil(${d(0)}))`, lines, indent);
      case 'Math_sin':
      case 'sin':
        return this.emitTempExpr(`_tl_box_double(Math_sin(${d(0)}))`, lines, indent);
      case 'Math_cos':
      case 'cos':
        return this.emitTempExpr(`_tl_box_double(Math_cos(${d(0)}))`, lines, indent);
      case 'Math_round':
      case 'round':
        return this.emitTempExpr(`_tl_box_double(Math_round(${d(0)}))`, lines, indent);
      case 'Math_tan':
      case 'tan':
        return this.emitTempExpr(`_tl_box_double(Math_tan(${d(0)}))`, lines, indent);
      case 'Math_asin':
      case 'asin':
        return this.emitTempExpr(`_tl_box_double(Math_asin(${d(0)}))`, lines, indent);
      case 'Math_acos':
      case 'acos':
        return this.emitTempExpr(`_tl_box_double(Math_acos(${d(0)}))`, lines, indent);
      case 'Math_atan':
      case 'atan':
        return this.emitTempExpr(`_tl_box_double(Math_atan(${d(0)}))`, lines, indent);
      case 'Math_hypot':
      case 'hypot':
        return this.emitTempExpr(`_tl_box_double(Math_hypot(${d(0)}, ${d(1)}))`, lines, indent);
      case 'Math_clamp':
      case 'clamp':
        return this.emitTempExpr(`_tl_box_double(Math_clamp(${d(0)}, ${d(1)}, ${d(2)}))`, lines, indent);
      case 'Math_lerp':
      case 'lerp':
        return this.emitTempExpr(`_tl_box_double(Math_lerp(${d(0)}, ${d(1)}, ${d(2)}))`, lines, indent);
      case 'Math_sign':
      case 'sign':
        return this.emitTempExpr(`_tl_box_double(Math_sign(${d(0)}))`, lines, indent);
      case 'Math_trunc':
      case 'trunc':
        return this.emitTempExpr(`_tl_box_double(Math_trunc(${d(0)}))`, lines, indent);
      case 'Math_fract':
      case 'fract':
        return this.emitTempExpr(`_tl_box_double(Math_fract(${d(0)}))`, lines, indent);
      case 'Math_degToRad':
      case 'degToRad':
        return this.emitTempExpr(`_tl_box_double(Math_degToRad(${d(0)}))`, lines, indent);
      case 'Math_radToDeg':
      case 'radToDeg':
        return this.emitTempExpr(`_tl_box_double(Math_radToDeg(${d(0)}))`, lines, indent);
      case 'Math_bitwise_and':
        return this.emitTempExpr(`_tl_box_double(Math_bitwise_and(${d(0)}, ${d(1)}))`, lines, indent);
      case 'Math_bitwise_or':
        return this.emitTempExpr(`_tl_box_double(Math_bitwise_or(${d(0)}, ${d(1)}))`, lines, indent);
      case 'Math_bitwise_xor':
        return this.emitTempExpr(`_tl_box_double(Math_bitwise_xor(${d(0)}, ${d(1)}))`, lines, indent);
      case 'Math_bitwise_not':
        return this.emitTempExpr(`_tl_box_double(Math_bitwise_not(${d(0)}))`, lines, indent);
      case 'Math_bitwise_shl':
        return this.emitTempExpr(`_tl_box_double(Math_bitwise_shl(${d(0)}, ${d(1)}))`, lines, indent);
      case 'Math_bitwise_shr':
        return this.emitTempExpr(`_tl_box_double(Math_bitwise_shr(${d(0)}, ${d(1)}))`, lines, indent);

      case 'map':
      case 'Array_map':
        return this.emitTempExpr(`Array_map(${g(0)}, ${g(1)})`, lines, indent);
      case 'filter':
      case 'Array_filter':
        return this.emitTempExpr(`Array_filter(${g(0)}, ${g(1)})`, lines, indent);
      case 'flatMap':
        return this.emitTempExpr(`flatMap(${g(0)}, ${g(1)})`, lines, indent);
      case 'Array_reduce':
        return this.emitTempExpr(`Array_reduce(${g(0)}, ${g(1)}, ${g(2)})`, lines, indent);
      case 'Array_push':
        return this.emitTempExpr(`Array_push(${g(0)}, ${g(1)})`, lines, indent);
      case 'Array_pop':
        return this.emitTempExpr(`Array_pop(${g(0)})`, lines, indent);
      case 'Array_concat':
        return this.emitTempExpr(`Array_concat(${g(0)}, ${g(1)})`, lines, indent);
      case 'Array_slice':
      case 'slice': {
        const end = a.length >= 3 ? d(2) : `len(${g(0)})`;
        return this.emitTempExpr(`Array_slice(${g(0)}, ${d(1)}, ${end})`, lines, indent);
      }
      case 'Array_join': {
        const delim = a.length >= 2 ? s(1) : '""';
        return this.emitTempExpr(`(void*)Array_join(${g(0)}, ${delim})`, lines, indent);
      }
      case 'Array_reverse':
        return this.emitTempExpr(`Array_reverse(${g(0)})`, lines, indent);
      case 'Array_includes':
        return this.emitTempExpr(`_tl_box_bool(Array_includes(${g(0)}, ${g(1)}))`, lines, indent);
      case 'Array_indexOf':
        return this.emitTempExpr(`_tl_box_double(Array_indexOf(${g(0)}, ${g(1)}))`, lines, indent);
      case 'Array_find':
        return this.emitTempExpr(`Array_find(${g(0)}, ${g(1)})`, lines, indent);
      case 'Array_some':
        return this.emitTempExpr(`_tl_box_bool(Array_some(${g(0)}, ${g(1)}))`, lines, indent);
      case 'Array_every':
        return this.emitTempExpr(`_tl_box_bool(Array_every(${g(0)}, ${g(1)}))`, lines, indent);
      case 'Array_flatMap':
        return this.emitTempExpr(`Array_flatMap(${g(0)}, ${g(1)})`, lines, indent);
      case 'Array_sort':
        return this.emitTempExpr(`Array_sort(${g(0)})`, lines, indent);
      case 'Array_range':
        return this.emitTempExpr(`Array_range(${d(0)}, ${d(1)})`, lines, indent);

      case 'String_trim':
        return this.emitTempExpr(`(void*)String_trim(${s(0)})`, lines, indent);
      case 'String_toUpperCase':
      case 'String_toUpper':
        return this.emitTempExpr(`(void*)String_toUpperCase(${s(0)})`, lines, indent);
      case 'String_toLowerCase':
      case 'String_toLower':
        return this.emitTempExpr(`(void*)String_toLowerCase(${s(0)})`, lines, indent);
      case 'String_split':
        return this.emitTempExpr(`String_split(${s(0)}, ${s(1)})`, lines, indent);
      case 'String_slice': {
        const end = a.length >= 3 ? d(2) : `len(${g(0)})`;
        return this.emitTempExpr(`(void*)String_slice(${s(0)}, ${d(1)}, ${end})`, lines, indent);
      }
      case 'String_substring': {
        const end = a.length >= 3 ? d(2) : `len(${g(0)})`;
        return this.emitTempExpr(`(void*)String_substring(${s(0)}, ${d(1)}, ${end})`, lines, indent);
      }
      case 'String_contains':
        return this.emitTempExpr(`_tl_box_bool(String_contains(${s(0)}, ${s(1)}))`, lines, indent);
      case 'String_startsWith':
        return this.emitTempExpr(`_tl_box_bool(String_startsWith(${s(0)}, ${s(1)}))`, lines, indent);
      case 'String_endsWith':
        return this.emitTempExpr(`_tl_box_bool(String_endsWith(${s(0)}, ${s(1)}))`, lines, indent);
      case 'String_indexOf':
        return this.emitTempExpr(`_tl_box_double(String_indexOf(${s(0)}, ${s(1)}))`, lines, indent);
      case 'String_lastIndexOf':
        return this.emitTempExpr(`_tl_box_double(String_lastIndexOf(${s(0)}, ${s(1)}))`, lines, indent);
      case 'String_replace':
        return this.emitTempExpr(`(void*)String_replace(${s(0)}, ${s(1)}, ${s(2)})`, lines, indent);
      case 'String_replaceAll':
        return this.emitTempExpr(`(void*)String_replaceAll(${s(0)}, ${s(1)}, ${s(2)})`, lines, indent);
      case 'String_isEmpty':
        return this.emitTempExpr(`_tl_box_bool(String_isEmpty(${s(0)}))`, lines, indent);
      case 'String_repeat':
        return this.emitTempExpr(`(void*)String_repeat(${s(0)}, ${d(1)})`, lines, indent);
      case 'String_padStart':
        return this.emitTempExpr(`(void*)String_padStart(${s(0)}, ${d(1)}, ${s(2)})`, lines, indent);
      case 'String_padEnd':
        return this.emitTempExpr(`(void*)String_padEnd(${s(0)}, ${d(1)}, ${s(2)})`, lines, indent);
      case 'String_charCodeAt':
      case 'char_code': {
        const idx = a.length >= 2 ? d(1) : '0.0';
        return this.emitTempExpr(`_tl_box_double(String_charCodeAt(${s(0)}, ${idx}))`, lines, indent);
      }
      case 'String_fromCharCode':
      case 'from_char_code':
        return this.emitTempExpr(`(void*)String_fromCharCode(${d(0)})`, lines, indent);

      // Option
      case 'Option_Some':
      case 'Option_pure':
      case 'Option_of':
        return this.emitTempExpr(`Option_Some(${g(0)})`, lines, indent);
      case 'Option_None':
        return this.emitTempExpr('Option_None()', lines, indent);
      case 'Option_isSome':
        return this.emitTempExpr(`Option_isSome(${g(0)})`, lines, indent);
      case 'Option_isNone':
        return this.emitTempExpr(`Option_isNone(${g(0)})`, lines, indent);
      case 'Option_getOrElse':
        return this.emitTempExpr(`Option_getOrElse(${g(0)}, ${g(1)})`, lines, indent);
      case 'Option_map':
        return this.emitTempExpr(`Option_map(${g(0)}, ${g(1)})`, lines, indent);
      case 'Option_flatMap':
        return this.emitTempExpr(`Option_flatMap(${g(0)}, ${g(1)})`, lines, indent);
      case 'Option_filter':
        return this.emitTempExpr(`Option_filter(${g(0)}, ${g(1)})`, lines, indent);
      case 'Option_flatten':
        return this.emitTempExpr(`Option_flatten(${g(0)})`, lines, indent);
      case 'Option_orElse':
        return this.emitTempExpr(`Option_orElse(${g(0)}, ${g(1)})`, lines, indent);
      case 'Option_fromNullable':
        return this.emitTempExpr(`Option_fromNullable(${g(0)})`, lines, indent);
      case 'Option_fold':
        return this.emitTempExpr(`Option_fold(${g(0)}, ${g(1)}, ${g(2)})`, lines, indent);
      case 'Option_toResult':
        return this.emitTempExpr(`Option_toResult(${g(0)}, ${g(1)})`, lines, indent);

      // Result
      case 'Result_Ok':
      case 'Result_pure':
      case 'Result_of':
        return this.emitTempExpr(`Result_Ok(${g(0)})`, lines, indent);
      case 'Result_Err':
        return this.emitTempExpr(`Result_Err(${g(0)})`, lines, indent);
      case 'Result_isOk':
        return this.emitTempExpr(`Result_isOk(${g(0)})`, lines, indent);
      case 'Result_isErr':
        return this.emitTempExpr(`Result_isErr(${g(0)})`, lines, indent);
      case 'Result_getOrElse':
        return this.emitTempExpr(`Result_getOrElse(${g(0)}, ${g(1)})`, lines, indent);
      case 'Result_map':
        return this.emitTempExpr(`Result_map(${g(0)}, ${g(1)})`, lines, indent);
      case 'Result_mapError':
        return this.emitTempExpr(`Result_mapError(${g(0)}, ${g(1)})`, lines, indent);
      case 'Result_flatMap':
        return this.emitTempExpr(`Result_flatMap(${g(0)}, ${g(1)})`, lines, indent);
      case 'Result_orElse':
        return this.emitTempExpr(`Result_orElse(${g(0)}, ${g(1)})`, lines, indent);
      case 'Result_fold':
        return this.emitTempExpr(`Result_fold(${g(0)}, ${g(1)}, ${g(2)})`, lines, indent);
      case 'Result_toOption':
        return this.emitTempExpr(`Result_toOption(${g(0)})`, lines, indent);

      // Either
      case 'Either_Left':
      case 'Either_left':
        return this.emitTempExpr(`Either_Left(${g(0)})`, lines, indent);
      case 'Either_Right':
      case 'Either_right':
      case 'Either_pure':
      case 'Either_of':
        return this.emitTempExpr(`Either_Right(${g(0)})`, lines, indent);
      case 'Either_isLeft':
        return this.emitTempExpr(`Either_isLeft(${g(0)})`, lines, indent);
      case 'Either_isRight':
        return this.emitTempExpr(`Either_isRight(${g(0)})`, lines, indent);
      case 'Either_getOrElse':
        return this.emitTempExpr(`Either_getOrElse(${g(0)}, ${g(1)})`, lines, indent);
      case 'Either_map':
        return this.emitTempExpr(`Either_map(${g(0)}, ${g(1)})`, lines, indent);
      case 'Either_mapLeft':
        return this.emitTempExpr(`Either_mapLeft(${g(0)}, ${g(1)})`, lines, indent);
      case 'Either_flatMap':
        return this.emitTempExpr(`Either_flatMap(${g(0)}, ${g(1)})`, lines, indent);
      case 'Either_swap':
        return this.emitTempExpr(`Either_swap(${g(0)})`, lines, indent);
      case 'Either_fold':
        return this.emitTempExpr(`Either_fold(${g(0)}, ${g(1)}, ${g(2)})`, lines, indent);

      // Reader
      case 'Reader_pure':
      case 'Reader_of':
        return this.emitTempExpr(`Reader_pure(${g(0)})`, lines, indent);
      case 'Reader_ask':
        return this.emitTempExpr('Reader_ask()', lines, indent);
      case 'Reader_asks':
        return this.emitTempExpr(`Reader_asks(${g(0)})`, lines, indent);
      case 'Reader_run':
        return this.emitTempExpr(`Reader_run(${g(0)}, ${g(1)})`, lines, indent);
      case 'Reader_map':
        return this.emitTempExpr(`Reader_map(${g(0)}, ${g(1)})`, lines, indent);
      case 'Reader_flatMap':
        return this.emitTempExpr(`Reader_flatMap(${g(0)}, ${g(1)})`, lines, indent);

      // Writer
      case 'Writer_pure':
      case 'Writer_of':
        return this.emitTempExpr(`Writer_pure(${g(0)})`, lines, indent);
      case 'Writer_tell':
        return this.emitTempExpr(`Writer_tell(${g(0)})`, lines, indent);
      case 'Writer_run':
        return this.emitTempExpr(`Writer_run(${g(0)})`, lines, indent);
      case 'Writer_value':
        return this.emitTempExpr(`Writer_value(${g(0)})`, lines, indent);
      case 'Writer_log':
        return this.emitTempExpr(`Writer_log(${g(0)})`, lines, indent);
      case 'Writer_map':
        return this.emitTempExpr(`Writer_map(${g(0)}, ${g(1)})`, lines, indent);
      case 'Writer_flatMap':
        return this.emitTempExpr(`Writer_flatMap(${g(0)}, ${g(1)})`, lines, indent);

      // State
      case 'State_pure':
      case 'State_of':
        return this.emitTempExpr(`State_pure(${g(0)})`, lines, indent);
      case 'State_get':
        return this.emitTempExpr('State_get()', lines, indent);
      case 'State_set':
        return this.emitTempExpr(`State_set(${g(0)})`, lines, indent);
      case 'State_modify':
        return this.emitTempExpr(`State_modify(${g(0)})`, lines, indent);
      case 'State_run':
        return this.emitTempExpr(`State_run(${g(0)}, ${g(1)})`, lines, indent);
      case 'State_evalState':
        return this.emitTempExpr(`State_evalState(${g(0)}, ${g(1)})`, lines, indent);
      case 'State_execState':
        return this.emitTempExpr(`State_execState(${g(0)}, ${g(1)})`, lines, indent);
      case 'State_map':
        return this.emitTempExpr(`State_map(${g(0)}, ${g(1)})`, lines, indent);
      case 'State_flatMap':
        return this.emitTempExpr(`State_flatMap(${g(0)}, ${g(1)})`, lines, indent);

      // Task / IO
      case 'Task_pure':
      case 'Task_of':
      case 'Task_succeed':
      case 'IO_pure':
      case 'IO_of':
        return this.emitTempExpr(`Task_pure(${g(0)})`, lines, indent);
      case 'Task_delay':
      case 'IO_delay':
        return this.emitTempExpr(`Task_delay(${g(0)})`, lines, indent);
      case 'Task_run':
      case 'IO_run':
        return this.emitTempExpr(`Task_run(${g(0)})`, lines, indent);
      case 'Task_map':
      case 'IO_map':
        return this.emitTempExpr(`Task_map(${g(0)}, ${g(1)})`, lines, indent);
      case 'Task_flatMap':
      case 'IO_flatMap':
        return this.emitTempExpr(`Task_flatMap(${g(0)}, ${g(1)})`, lines, indent);

      // Setoid & Ord
      case 'Setoid_equals':
        return this.emitTempExpr(`Setoid_equals(${g(0)}, ${g(1)})`, lines, indent);
      case 'Setoid_notEquals':
        return this.emitTempExpr(`Setoid_notEquals(${g(0)}, ${g(1)})`, lines, indent);
      case 'Ord_Less':
        return this.emitTempExpr('_tl_adt_new_named(0, "Less", 0)', lines, indent);
      case 'Ord_Equal':
        return this.emitTempExpr('_tl_adt_new_named(1, "Equal", 0)', lines, indent);
      case 'Ord_Greater':
        return this.emitTempExpr('_tl_adt_new_named(2, "Greater", 0)', lines, indent);
      case 'Ord_compare':
        return this.emitTempExpr(`Ord_compare(${g(0)}, ${g(1)})`, lines, indent);
      case 'Ord_min':
        return this.emitTempExpr(`Ord_min(${g(0)}, ${g(1)})`, lines, indent);
      case 'Ord_max':
        return this.emitTempExpr(`Ord_max(${g(0)}, ${g(1)})`, lines, indent);
      case 'Ord_clamp':
        return this.emitTempExpr(`Ord_clamp(${g(0)}, ${g(1)}, ${g(2)})`, lines, indent);
      case 'Ord_between':
        return this.emitTempExpr(`Ord_between(${g(0)}, ${g(1)}, ${g(2)})`, lines, indent);
      case 'Ord_isLess':
        return this.emitTempExpr(`Ord_isLess(${g(0)}, ${g(1)})`, lines, indent);
      case 'Ord_isGreater':
        return this.emitTempExpr(`Ord_isGreater(${g(0)}, ${g(1)})`, lines, indent);
      case 'Ord_isEqual':
        return this.emitTempExpr(`Ord_isEqual(${g(0)}, ${g(1)})`, lines, indent);

      // Semigroup, Monoid & Group
      case 'Semigroup_combine':
      case 'SemiGroup_combine':
      case 'Monoid_combine':
        return this.emitTempExpr(`Semigroup_combine(${g(0)}, ${g(1)})`, lines, indent);
      case 'Semigroup_concatAll':
      case 'Semigroup_combineAll':
      case 'SemiGroup_concatAll':
      case 'SemiGroup_combineAll':
        return this.emitTempExpr(`Semigroup_concatAll(${g(0)}, ${g(1)})`, lines, indent);
      case 'Monoid_concatAll':
        return this.emitTempExpr(`Monoid_concatAll(${g(0)}, ${g(1)})`, lines, indent);
      case 'Monoid_empty':
        return this.emitTempExpr(`Monoid_empty(${g(0)})`, lines, indent);
      case 'Monoid_Sum_empty':
        return this.emitTempExpr('_tl_box_double(0.0)', lines, indent);
      case 'Monoid_Sum_combine':
        return this.emitTempExpr(`Monoid_Sum_combine(${g(0)}, ${g(1)})`, lines, indent);
      case 'Monoid_Product_empty':
        return this.emitTempExpr('_tl_box_double(1.0)', lines, indent);
      case 'Monoid_Product_combine':
        return this.emitTempExpr(`Monoid_Product_combine(${g(0)}, ${g(1)})`, lines, indent);
      case 'Monoid_String_empty':
        return this.emitTempExpr('(void*)""', lines, indent);
      case 'Monoid_String_combine':
        return this.emitTempExpr(`Monoid_String_combine(${g(0)}, ${g(1)})`, lines, indent);
      case 'Monoid_Array_empty':
        return this.emitTempExpr('_tl_array_new(0)', lines, indent);
      case 'Monoid_Array_combine':
        return this.emitTempExpr(`Monoid_Array_combine(${g(0)}, ${g(1)})`, lines, indent);
      case 'Monoid_All_empty':
        return this.emitTempExpr('_tl_box_bool(true)', lines, indent);
      case 'Monoid_All_combine':
        return this.emitTempExpr(`Monoid_All_combine(${g(0)}, ${g(1)})`, lines, indent);
      case 'Monoid_Any_empty':
        return this.emitTempExpr('_tl_box_bool(false)', lines, indent);
      case 'Monoid_Any_combine':
        return this.emitTempExpr(`Monoid_Any_combine(${g(0)}, ${g(1)})`, lines, indent);
      case 'Group_invert':
        return this.emitTempExpr(`Group_invert(${g(0)})`, lines, indent);
      case 'Group_subtract':
        return this.emitTempExpr(`Group_subtract(${g(0)}, ${g(1)})`, lines, indent);

      // Functor, Contravariant, Applicative, Validation, Bifunctor, Foldable
      case 'Functor_map':
        return this.emitTempExpr(`Functor_map(${g(0)}, ${g(1)})`, lines, indent);
      case 'Contravariant_cmap':
      case 'Contravariant_contramap':
        return this.emitTempExpr(`Contravariant_contramap(${g(0)}, ${g(1)})`, lines, indent);
      case 'Applicative_pure':
        return this.emitTempExpr(`Option_Some(${g(0)})`, lines, indent);
      case 'Applicative_ap':
        return this.emitTempExpr(`Applicative_ap(${g(0)}, ${g(1)})`, lines, indent);
      case 'Applicative_lift2':
        return this.emitTempExpr(`Applicative_lift2(${g(0)}, ${g(1)}, ${g(2)})`, lines, indent);
      case 'Validation_Valid':
      case 'Validation_pure':
        return this.emitTempExpr(`Validation_Valid(${g(0)})`, lines, indent);
      case 'Validation_Invalid':
        return this.emitTempExpr(`Validation_Invalid(${g(0)})`, lines, indent);
      case 'Validation_isValid':
        return this.emitTempExpr(`Validation_isValid(${g(0)})`, lines, indent);
      case 'Validation_isInvalid':
        return this.emitTempExpr(`Validation_isInvalid(${g(0)})`, lines, indent);
      case 'Validation_accumulate':
        return this.emitTempExpr(`Validation_accumulate(${g(0)}, ${g(1)}, ${g(2)})`, lines, indent);
      case 'Validation_getOrElse':
        return this.emitTempExpr(`Validation_getOrElse(${g(0)}, ${g(1)})`, lines, indent);
      case 'Bifunctor_bimap':
        return this.emitTempExpr(`Bifunctor_bimap(${g(0)}, ${g(1)}, ${g(2)})`, lines, indent);
      case 'Foldable_foldLeft':
        return this.emitTempExpr(`Foldable_foldLeft(${g(0)}, ${g(1)}, ${g(2)})`, lines, indent);

      // Node HTTP simulation
      case 'Node_createApp':
        return this.emitTempExpr('Node_createApp()', lines, indent);
      case 'Node_get':
        return this.emitTempExpr(`Node_get(${g(0)}, ${g(1)}, ${g(2)})`, lines, indent);
      case 'Node_post':
        return this.emitTempExpr(`Node_post(${g(0)}, ${g(1)}, ${g(2)})`, lines, indent);
      case 'Node_use':
        return this.emitTempExpr(`Node_use(${g(0)}, ${g(1)})`, lines, indent);
      case 'Node_listen':
        return this.emitTempExpr(`Node_listen(${g(0)}, ${g(1)}, ${g(2)})`, lines, indent);
      case 'Node_send':
        return this.emitTempExpr(`Node_send(${g(0)}, ${g(1)})`, lines, indent);
      case 'Node_json':
        return this.emitTempExpr(`Node_json(${g(0)}, ${g(1)})`, lines, indent);
      case 'Node_status':
        return this.emitTempExpr(`Node_status(${g(0)}, ${g(1)})`, lines, indent);
      case 'Node_now':
        return this.emitTempExpr('Node_now()', lines, indent);

      // Map / Set / JSON
      case 'Map_new':
        return this.emitTempExpr('Map_new()', lines, indent);
      case 'Map_set':
        return this.emitTempExpr(`Map_set(${g(0)}, ${s(1)}, ${g(2)})`, lines, indent);
      case 'Map_get':
        return this.emitTempExpr(`Map_get(${g(0)}, ${s(1)})`, lines, indent);
      case 'Map_has':
        return this.emitTempExpr(`_tl_box_bool(Map_has(${g(0)}, ${s(1)}))`, lines, indent);
      case 'Map_delete':
        return this.emitTempExpr(`_tl_box_bool(Map_delete(${g(0)}, ${s(1)}))`, lines, indent);
      case 'Map_keys':
        return this.emitTempExpr(`Map_keys(${g(0)})`, lines, indent);
      case 'Map_values':
        return this.emitTempExpr(`Map_values(${g(0)})`, lines, indent);
      case 'Map_entries':
        return this.emitTempExpr(`Map_entries(${g(0)})`, lines, indent);
      case 'Map_size':
        return this.emitTempExpr(`_tl_box_double(Map_size(${g(0)}))`, lines, indent);
      case 'Map_clear':
        lines.push(`${indent}Map_clear(${g(0)});`);
        return 'NULL';
      case 'Set_new':
        return this.emitTempExpr('Set_new()', lines, indent);
      case 'Set_add':
        return this.emitTempExpr(`Set_add(${g(0)}, ${g(1)})`, lines, indent);
      case 'Set_has':
        return this.emitTempExpr(`_tl_box_bool(Set_has(${g(0)}, ${g(1)}))`, lines, indent);
      case 'Set_delete':
        return this.emitTempExpr(`_tl_box_bool(Set_delete(${g(0)}, ${g(1)}))`, lines, indent);
      case 'Set_values':
        return this.emitTempExpr(`Set_values(${g(0)})`, lines, indent);
      case 'Set_size':
        return this.emitTempExpr(`_tl_box_double(Set_size(${g(0)}))`, lines, indent);
      case 'Set_clear':
        lines.push(`${indent}Set_clear(${g(0)});`);
        return 'NULL';
      case 'JSON_parse':
        return this.emitTempExpr(`JSON_parse(${s(0)})`, lines, indent);
      case 'JSON_stringify':
        return this.emitTempExpr(`(void*)JSON_stringify(${g(0)})`, lines, indent);

      // OS / FS / IO
      case 'OS_args':
      case 'args':
        return this.emitTempExpr('OS_args()', lines, indent);
      case 'OS_argCount':
      case 'arg_count':
        return this.emitTempExpr('_tl_box_double(OS_argCount())', lines, indent);
      case 'OS_env':
        return this.emitTempExpr(`(void*)OS_env(${s(0)})`, lines, indent);
      case 'OS_exit':
      case 'exit':
        lines.push(`${indent}OS_exit(${d(0)});`);
        return 'NULL';
      case 'OS_sleep':
        lines.push(`${indent}OS_sleep(${d(0)});`);
        return 'NULL';
      case 'FS_readFile':
      case 'read_file':
        return this.emitTempExpr(`(void*)FS_readFile(${s(0)})`, lines, indent);
      case 'FS_writeFile':
      case 'write_file':
        lines.push(`${indent}FS_writeFile(${s(0)}, ${s(1)});`);
        return 'NULL';
      case 'FS_exists':
        return this.emitTempExpr(`_tl_box_bool(FS_exists(${s(0)}))`, lines, indent);
      case 'FS_readDir':
        return this.emitTempExpr(`FS_readDir(${s(0)})`, lines, indent);
      case 'FS_mkdir':
        return this.emitTempExpr(`_tl_box_bool(FS_mkdir(${s(0)}))`, lines, indent);
      case 'FS_remove':
        return this.emitTempExpr(`_tl_box_bool(FS_remove(${s(0)}))`, lines, indent);
      case 'IO_eprintln':
      case 'eprintln':
        lines.push(`${indent}IO_eprintln(${s(0)});`);
        return 'NULL';
      case 'IO_readLine':
        return this.emitTempExpr('(void*)IO_readLine()', lines, indent);
      case 'IO_prompt':
        return this.emitTempExpr(`(void*)IO_prompt(${s(0)})`, lines, indent);
      case 'IO_readAll':
        return this.emitTempExpr('(void*)IO_readAll()', lines, indent);

      // Network & HTTP
      case 'Net_connect':
        return this.emitTempExpr(`_tl_box_double(Net_connect(${s(0)}, ${d(1)}))`, lines, indent);
      case 'Net_listen':
        return this.emitTempExpr(`_tl_box_double(Net_listen(${d(0)}))`, lines, indent);
      case 'Net_accept':
        return this.emitTempExpr(`_tl_box_double(Net_accept(${d(0)}))`, lines, indent);
      case 'Net_send':
        return this.emitTempExpr(`_tl_box_double(Net_send(${d(0)}, ${s(1)}))`, lines, indent);
      case 'Net_recv':
        return this.emitTempExpr(`(void*)Net_recv(${d(0)}, ${d(1)})`, lines, indent);
      case 'Net_recvAll':
        return this.emitTempExpr(`(void*)Net_recvAll(${d(0)}, ${d(1)})`, lines, indent);
      case 'Net_close':
        lines.push(`${indent}Net_close(${d(0)});`);
        return 'NULL';
      case 'Net_localPort':
        return this.emitTempExpr(`_tl_box_double(Net_localPort(${d(0)}))`, lines, indent);
      case 'Net_setTimeout':
        return this.emitTempExpr(`_tl_box_bool(Net_setTimeout(${d(0)}, ${d(1)}))`, lines, indent);
      case 'Net_resolve':
        return this.emitTempExpr(`(void*)Net_resolve(${s(0)})`, lines, indent);
      case 'Net_lastError':
        return this.emitTempExpr('(void*)Net_lastError()', lines, indent);
      case 'Net_parseUrl':
        return this.emitTempExpr(`Net_parseUrl(${s(0)})`, lines, indent);
      case 'HTTP_get':
        return this.emitTempExpr(`HTTP_get(${s(0)})`, lines, indent);
      case 'HTTP_post':
        return this.emitTempExpr(`HTTP_post(${s(0)}, ${s(1)})`, lines, indent);
      case 'HTTP_request':
        return this.emitTempExpr(`HTTP_request(${s(0)}, ${s(1)}, ${g(2)}, ${s(3)})`, lines, indent);
      case 'HTTP_readRequest':
        return this.emitTempExpr(`HTTP_readRequest(${d(0)})`, lines, indent);
      case 'HTTP_writeResponse':
        return this.emitTempExpr(`_tl_box_bool(HTTP_writeResponse(${d(0)}, ${d(1)}, ${s(2)}, ${s(3)}))`, lines, indent);
      case 'HTTP_urlEncode':
        return this.emitTempExpr(`(void*)HTTP_urlEncode(${s(0)})`, lines, indent);
      case 'HTTP_urlDecode':
        return this.emitTempExpr(`(void*)HTTP_urlDecode(${s(0)})`, lines, indent);
      case 'HTTP_response':
        return this.emitTempExpr(`HTTP_response(${d(0)}, ${s(1)}, ${s(2)})`, lines, indent);
      case 'HTTP_text':
        return this.emitTempExpr(`HTTP_text(${d(0)}, ${s(1)})`, lines, indent);
      case 'HTTP_json':
        return this.emitTempExpr(`HTTP_json(${d(0)}, ${s(1)})`, lines, indent);
      case 'HTTP_fetch':
        return this.emitTempExpr(`HTTP_fetch(${s(0)})`, lines, indent);
      case 'HTTP_fetchWith':
        return this.emitTempExpr(`HTTP_fetchWith(${s(0)}, ${s(1)}, ${g(2)}, ${s(3)})`, lines, indent);
      case 'HTTP_serve':
        lines.push(`${indent}HTTP_serve(${d(0)}, ${g(1)});`);
        return 'NULL';
      case 'HTTP_serveAsync':
        return this.emitTempExpr(`HTTP_serveAsync(${d(0)}, ${g(1)})`, lines, indent);
      case 'HTTP_stopServer':
        lines.push(`${indent}HTTP_stopServer(${g(0)});`);
        return 'NULL';
      case 'HTTP_serverPort':
        return this.emitTempExpr(`_tl_box_double(HTTP_serverPort(${g(0)}))`, lines, indent);

      // Async / Thread / Channel / Sync
      case 'Async_spawn':
        return this.emitTempExpr(`Async_spawn(${g(0)})`, lines, indent);
      case 'Async_resolve':
        return this.emitTempExpr(`Async_resolve(${g(0)})`, lines, indent);
      case 'Async_await':
        return this.emitTempExpr(`Async_await(${g(0)})`, lines, indent);
      case 'Async_blockOn':
        return this.emitTempExpr(`Async_blockOn(${g(0)})`, lines, indent);
      case 'Async_all':
        return this.emitTempExpr(`Async_all(${g(0)})`, lines, indent);
      case 'Async_race':
        return this.emitTempExpr(`Async_race(${g(0)})`, lines, indent);
      case 'Async_sleep':
        return this.emitTempExpr(`Async_sleep(${d(0)})`, lines, indent);
      case 'Async_yieldNow':
        return this.emitTempExpr('Async_yieldNow()', lines, indent);
      case 'Thread_spawn':
        return this.emitTempExpr(`Thread_spawn(${g(0)})`, lines, indent);
      case 'Thread_join':
        return this.emitTempExpr(`Thread_join(${g(0)})`, lines, indent);
      case 'Thread_cpuCount':
        return this.emitTempExpr('_tl_box_double(Thread_cpuCount())', lines, indent);
      case 'Thread_currentId':
        return this.emitTempExpr('_tl_box_double(Thread_currentId())', lines, indent);
      case 'Thread_yieldNow':
        lines.push(`${indent}Thread_yieldNow();`);
        return 'NULL';
      case 'Channel_unbounded':
        return this.emitTempExpr('Channel_unbounded()', lines, indent);
      case 'Channel_bounded':
        return this.emitTempExpr(`Channel_bounded(${d(0)})`, lines, indent);
      case 'Channel_send':
        return this.emitTempExpr(`_tl_box_bool(Channel_send(${g(0)}, ${g(1)}))`, lines, indent);
      case 'Channel_recv':
        return this.emitTempExpr(`Channel_recv(${g(0)})`, lines, indent);
      case 'Channel_tryRecv':
        return this.emitTempExpr(`Channel_tryRecv(${g(0)})`, lines, indent);
      case 'Channel_close':
        lines.push(`${indent}Channel_close(${g(0)});`);
        return 'NULL';
      case 'Channel_isClosed':
        return this.emitTempExpr(`_tl_box_bool(Channel_isClosed(${g(0)}))`, lines, indent);
      case 'Channel_len':
        return this.emitTempExpr(`_tl_box_double(Channel_len(${g(0)}))`, lines, indent);
      case 'Sync_newMutex':
        return this.emitTempExpr(`Sync_newMutex(${g(0)})`, lines, indent);
      case 'Sync_withLock':
        return this.emitTempExpr(`Sync_withLock(${g(0)}, ${g(1)})`, lines, indent);
      case 'Sync_get':
        return this.emitTempExpr(`Sync_get(${g(0)})`, lines, indent);
      case 'Sync_set':
        lines.push(`${indent}Sync_set(${g(0)}, ${g(1)});`);
        return 'NULL';
      case 'Sync_update':
        return this.emitTempExpr(`Sync_update(${g(0)}, ${g(1)})`, lines, indent);
      case 'Sync_newAtomic':
        return this.emitTempExpr(`Sync_newAtomic(${d(0)})`, lines, indent);
      case 'Sync_load':
        return this.emitTempExpr(`_tl_box_double(Sync_load(${g(0)}))`, lines, indent);
      case 'Sync_store':
        lines.push(`${indent}Sync_store(${g(0)}, ${d(1)});`);
        return 'NULL';
      case 'Sync_add':
        return this.emitTempExpr(`_tl_box_double(Sync_add(${g(0)}, ${d(1)}))`, lines, indent);
      case 'Sync_compareAndSwap':
        return this.emitTempExpr(`_tl_box_bool(Sync_compareAndSwap(${g(0)}, ${d(1)}, ${d(2)}))`, lines, indent);

      // Path stdlib helpers
      case 'Path_join':
        return this.emitTempExpr(`(void*)Path_join(${s(0)}, ${s(1)})`, lines, indent);
      case 'Path_joinAll':
        return this.emitTempExpr(`(void*)Path_joinAll(${g(0)})`, lines, indent);
      case 'Path_normalize':
        return this.emitTempExpr(`(void*)Path_normalize(${s(0)})`, lines, indent);
      case 'Path_dirname':
        return this.emitTempExpr(`(void*)Path_dirname(${s(0)})`, lines, indent);
      case 'Path_basename':
        return this.emitTempExpr(`(void*)Path_basename(${s(0)})`, lines, indent);
      case 'Path_extname':
        return this.emitTempExpr(`(void*)Path_extname(${s(0)})`, lines, indent);
      case 'Path_stem':
        return this.emitTempExpr(`(void*)Path_stem(${s(0)})`, lines, indent);
      case 'Path_withExt':
        return this.emitTempExpr(`(void*)Path_withExt(${s(0)}, ${s(1)})`, lines, indent);
      case 'Path_isAbsolute':
        return this.emitTempExpr(`_tl_box_bool(Path_isAbsolute(${s(0)}))`, lines, indent);
      case 'Path_split':
        return this.emitTempExpr(`Path_split(${s(0)})`, lines, indent);

      // Base64 stdlib helpers
      case 'Base64_encode':
        return this.emitTempExpr(`(void*)Base64_encode(${s(0)})`, lines, indent);
      case 'Base64_decode':
        return this.emitTempExpr(`(void*)Base64_decode(${s(0)})`, lines, indent);
      case 'Base64_encodeUrl':
        return this.emitTempExpr(`(void*)Base64_encodeUrl(${s(0)})`, lines, indent);
      case 'Base64_decodeUrl':
        return this.emitTempExpr(`(void*)Base64_decodeUrl(${s(0)})`, lines, indent);
      case 'Base64_isValid':
        return this.emitTempExpr(`_tl_box_bool(Base64_isValid(${s(0)}))`, lines, indent);

      // URL stdlib helpers
      case 'URL_parse':
        return this.emitTempExpr(`URL_parse(${s(0)})`, lines, indent);
      case 'URL_format':
        return this.emitTempExpr(`(void*)URL_format(${g(0)})`, lines, indent);
      case 'URL_encode':
        return this.emitTempExpr(`(void*)URL_encode(${s(0)})`, lines, indent);
      case 'URL_decode':
        return this.emitTempExpr(`(void*)URL_decode(${s(0)})`, lines, indent);
      case 'URL_parseQuery':
        return this.emitTempExpr(`URL_parseQuery(${s(0)})`, lines, indent);
      case 'URL_buildQuery':
        return this.emitTempExpr(`(void*)URL_buildQuery(${g(0)})`, lines, indent);
      case 'URL_getParam':
        return this.emitTempExpr(`(void*)URL_getParam(${s(0)}, ${s(1)})`, lines, indent);
      case 'URL_hasParam':
        return this.emitTempExpr(`_tl_box_bool(URL_hasParam(${s(0)}, ${s(1)}))`, lines, indent);
      case 'URL_isValid':
        return this.emitTempExpr(`_tl_box_bool(URL_isValid(${s(0)}))`, lines, indent);

      // Time stdlib helpers
      case 'Time_now':
        return this.emitTempExpr('_tl_box_double(Time_now())', lines, indent);
      case 'Time_nowSeconds':
        return this.emitTempExpr('_tl_box_double(Time_nowSeconds())', lines, indent);
      case 'Time_fromParts':
        return this.emitTempExpr(`_tl_box_double(Time_fromParts(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${d(4)}, ${d(5)}))`, lines, indent);
      case 'Time_year':
        return this.emitTempExpr(`_tl_box_double(Time_year(${d(0)}))`, lines, indent);
      case 'Time_month':
        return this.emitTempExpr(`_tl_box_double(Time_month(${d(0)}))`, lines, indent);
      case 'Time_day':
        return this.emitTempExpr(`_tl_box_double(Time_day(${d(0)}))`, lines, indent);
      case 'Time_hours':
        return this.emitTempExpr(`_tl_box_double(Time_hours(${d(0)}))`, lines, indent);
      case 'Time_minutes':
        return this.emitTempExpr(`_tl_box_double(Time_minutes(${d(0)}))`, lines, indent);
      case 'Time_seconds':
        return this.emitTempExpr(`_tl_box_double(Time_seconds(${d(0)}))`, lines, indent);
      case 'Time_weekday':
        return this.emitTempExpr(`_tl_box_double(Time_weekday(${d(0)}))`, lines, indent);
      case 'Time_formatIso':
        return this.emitTempExpr(`(void*)Time_formatIso(${d(0)})`, lines, indent);
      case 'Time_parseIso':
        return this.emitTempExpr(`_tl_box_double(Time_parseIso(${s(0)}))`, lines, indent);
      case 'Time_addSeconds':
        return this.emitTempExpr(`_tl_box_double(Time_addSeconds(${d(0)}, ${d(1)}))`, lines, indent);
      case 'Time_addMinutes':
        return this.emitTempExpr(`_tl_box_double(Time_addMinutes(${d(0)}, ${d(1)}))`, lines, indent);
      case 'Time_addHours':
        return this.emitTempExpr(`_tl_box_double(Time_addHours(${d(0)}, ${d(1)}))`, lines, indent);
      case 'Time_addDays':
        return this.emitTempExpr(`_tl_box_double(Time_addDays(${d(0)}, ${d(1)}))`, lines, indent);
      case 'Time_diffMs':
        return this.emitTempExpr(`_tl_box_double(Time_diffMs(${d(0)}, ${d(1)}))`, lines, indent);
      case 'Time_sleep':
        lines.push(`${indent}Time_sleep(${d(0)});`);
        return 'NULL';

      // Raylib stdlib helpers
      case 'Raylib_color':
        return this.emitTempExpr(`(void*)Raylib_color(${d(0)}, ${d(1)}, ${d(2)}, ${dd(3, 255)})`, lines, indent);
      case 'Raylib_rgb':
        return this.emitTempExpr(`(void*)Raylib_rgb(${d(0)}, ${d(1)}, ${d(2)})`, lines, indent);
      case 'Raylib_hexColor':
        return this.emitTempExpr(`(void*)Raylib_hexColor(${sd(0, '#ffffff')})`, lines, indent);
      case 'Raylib_fade':
        return this.emitTempExpr(`(void*)Raylib_fade(${sd(0, '#ffffff')}, ${dd(1, 1.0)})`, lines, indent);
      case 'Raylib_initWindow':
        lines.push(`${indent}Raylib_initWindow(${dd(0, 800)}, ${dd(1, 450)}, ${sd(2, 'TypeLang Raylib')});`);
        return 'NULL';
      case 'Raylib_closeWindow':
        lines.push(`${indent}Raylib_closeWindow();`);
        return 'NULL';
      case 'Raylib_isWindowReady':
        return this.emitTempExpr('_tl_box_bool(Raylib_isWindowReady())', lines, indent);
      case 'Raylib_windowShouldClose':
        return this.emitTempExpr('_tl_box_bool(Raylib_windowShouldClose())', lines, indent);
      case 'Raylib_setTargetFPS':
        lines.push(`${indent}Raylib_setTargetFPS(${dd(0, 60)});`);
        return 'NULL';
      case 'Raylib_getScreenWidth':
        return this.emitTempExpr('_tl_box_double(Raylib_getScreenWidth())', lines, indent);
      case 'Raylib_getScreenHeight':
        return this.emitTempExpr('_tl_box_double(Raylib_getScreenHeight())', lines, indent);
      case 'Raylib_getFrameTime':
        return this.emitTempExpr('_tl_box_double(Raylib_getFrameTime())', lines, indent);
      case 'Raylib_getFPS':
        return this.emitTempExpr('_tl_box_double(Raylib_getFPS())', lines, indent);
      case 'Raylib_getTime':
        return this.emitTempExpr('_tl_box_double(Raylib_getTime())', lines, indent);
      case 'Raylib_getCanvas':
        return this.emitTempExpr('Raylib_getCanvas()', lines, indent);
      case 'Raylib_getContext':
        return this.emitTempExpr('Raylib_getContext()', lines, indent);
      case 'Raylib_beginDrawing':
        lines.push(`${indent}Raylib_beginDrawing();`);
        return 'NULL';
      case 'Raylib_endDrawing':
        lines.push(`${indent}Raylib_endDrawing();`);
        return 'NULL';
      case 'Raylib_clearBackground':
        lines.push(`${indent}Raylib_clearBackground(${sd(0, '#0f172a')});`);
        return 'NULL';
      case 'Raylib_runLoop':
        lines.push(`${indent}Raylib_runLoop(${g(0)});`);
        return 'NULL';
      case 'Raylib_beginMode2D':
        lines.push(`${indent}Raylib_beginMode2D(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${d(4)}, ${dd(5, 1)});`);
        return 'NULL';
      case 'Raylib_endMode2D':
        lines.push(`${indent}Raylib_endMode2D();`);
        return 'NULL';
      case 'Raylib_drawPixel':
        lines.push(`${indent}Raylib_drawPixel(${d(0)}, ${d(1)}, ${sd(2, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_drawLine':
        lines.push(`${indent}Raylib_drawLine(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${sd(4, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_drawLineEx':
        lines.push(`${indent}Raylib_drawLineEx(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${d(4)}, ${sd(5, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_drawRectangle':
        lines.push(`${indent}Raylib_drawRectangle(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${sd(4, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_drawRectangleLines':
        lines.push(`${indent}Raylib_drawRectangleLines(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${sd(4, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_drawRectangleRounded':
        lines.push(`${indent}Raylib_drawRectangleRounded(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${d(4)}, ${sd(5, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_drawRectangleRoundedLines':
        lines.push(`${indent}Raylib_drawRectangleRoundedLines(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${d(4)}, ${d(5)}, ${sd(6, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_drawRectangleGradientV':
        lines.push(`${indent}Raylib_drawRectangleGradientV(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${sd(4, '#ffffff')}, ${sd(5, '#000000')});`);
        return 'NULL';
      case 'Raylib_drawRectangleGradientH':
        lines.push(`${indent}Raylib_drawRectangleGradientH(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${sd(4, '#ffffff')}, ${sd(5, '#000000')});`);
        return 'NULL';
      case 'Raylib_drawCircle':
        lines.push(`${indent}Raylib_drawCircle(${d(0)}, ${d(1)}, ${d(2)}, ${sd(3, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_drawCircleLines':
        lines.push(`${indent}Raylib_drawCircleLines(${d(0)}, ${d(1)}, ${d(2)}, ${sd(3, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_drawCircleGradient':
        lines.push(`${indent}Raylib_drawCircleGradient(${d(0)}, ${d(1)}, ${d(2)}, ${sd(3, '#ffffff')}, ${sd(4, 'rgba(0,0,0,0)')});`);
        return 'NULL';
      case 'Raylib_drawEllipse':
        lines.push(`${indent}Raylib_drawEllipse(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${sd(4, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_drawRing':
        lines.push(`${indent}Raylib_drawRing(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${d(4)}, ${d(5)}, ${sd(6, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_drawTriangle':
        lines.push(`${indent}Raylib_drawTriangle(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${d(4)}, ${d(5)}, ${sd(6, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_drawTriangleLines':
        lines.push(`${indent}Raylib_drawTriangleLines(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${d(4)}, ${d(5)}, ${sd(6, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_drawPoly':
        lines.push(`${indent}Raylib_drawPoly(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${d(4)}, ${sd(5, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_drawPolyLines':
        lines.push(`${indent}Raylib_drawPolyLines(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${d(4)}, ${sd(5, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_drawGrid':
        lines.push(`${indent}Raylib_drawGrid(${dd(0, 20)}, ${dd(1, 32)}, ${sd(2, 'rgba(148,163,184,0.14)')});`);
        return 'NULL';
      case 'Raylib_drawText':
        lines.push(`${indent}Raylib_drawText(${sd(0, '')}, ${d(1)}, ${d(2)}, ${dd(3, 14)}, ${sd(4, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_drawTextEx':
        lines.push(`${indent}Raylib_drawTextEx(${sd(0, '')}, ${d(1)}, ${d(2)}, ${dd(3, 14)}, ${sd(4, 'Inter')}, ${sd(5, '#ffffff')});`);
        return 'NULL';
      case 'Raylib_measureText':
        return this.emitTempExpr(`_tl_box_double(Raylib_measureText(${sd(0, '')}, ${dd(1, 14)}))`, lines, indent);
      case 'Raylib_drawFPS':
        lines.push(`${indent}Raylib_drawFPS(${d(0)}, ${d(1)});`);
        return 'NULL';
      case 'Raylib_isKeyDown':
        return this.emitTempExpr(`_tl_box_bool(Raylib_isKeyDown(${d(0)}))`, lines, indent);
      case 'Raylib_isKeyPressed':
        return this.emitTempExpr(`_tl_box_bool(Raylib_isKeyPressed(${d(0)}))`, lines, indent);
      case 'Raylib_isKeyReleased':
        return this.emitTempExpr(`_tl_box_bool(Raylib_isKeyReleased(${d(0)}))`, lines, indent);
      case 'Raylib_getKeyPressed':
        return this.emitTempExpr('_tl_box_double(Raylib_getKeyPressed())', lines, indent);
      case 'Raylib_getCharPressed':
        return this.emitTempExpr('(void*)Raylib_getCharPressed()', lines, indent);
      case 'Raylib_isMouseButtonDown':
        return this.emitTempExpr(`_tl_box_bool(Raylib_isMouseButtonDown(${d(0)}))`, lines, indent);
      case 'Raylib_isMouseButtonPressed':
        return this.emitTempExpr(`_tl_box_bool(Raylib_isMouseButtonPressed(${d(0)}))`, lines, indent);
      case 'Raylib_isMouseButtonReleased':
        return this.emitTempExpr(`_tl_box_bool(Raylib_isMouseButtonReleased(${d(0)}))`, lines, indent);
      case 'Raylib_getMouseX':
        return this.emitTempExpr('_tl_box_double(Raylib_getMouseX())', lines, indent);
      case 'Raylib_getMouseY':
        return this.emitTempExpr('_tl_box_double(Raylib_getMouseY())', lines, indent);
      case 'Raylib_getMouseDeltaX':
        return this.emitTempExpr('_tl_box_double(Raylib_getMouseDeltaX())', lines, indent);
      case 'Raylib_getMouseDeltaY':
        return this.emitTempExpr('_tl_box_double(Raylib_getMouseDeltaY())', lines, indent);
      case 'Raylib_getMouseWheelMove':
        return this.emitTempExpr('_tl_box_double(Raylib_getMouseWheelMove())', lines, indent);
      case 'Raylib_checkCollisionRecs':
        return this.emitTempExpr(`_tl_box_bool(Raylib_checkCollisionRecs(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${d(4)}, ${d(5)}, ${d(6)}, ${d(7)}))`, lines, indent);
      case 'Raylib_checkCollisionCircles':
        return this.emitTempExpr(`_tl_box_bool(Raylib_checkCollisionCircles(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${d(4)}, ${d(5)}))`, lines, indent);
      case 'Raylib_checkCollisionCircleRec':
        return this.emitTempExpr(`_tl_box_bool(Raylib_checkCollisionCircleRec(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${d(4)}, ${d(5)}, ${d(6)}))`, lines, indent);
      case 'Raylib_checkCollisionPointRec':
        return this.emitTempExpr(`_tl_box_bool(Raylib_checkCollisionPointRec(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${d(4)}, ${d(5)}))`, lines, indent);
      case 'Raylib_checkCollisionPointCircle':
        return this.emitTempExpr(`_tl_box_bool(Raylib_checkCollisionPointCircle(${d(0)}, ${d(1)}, ${d(2)}, ${d(3)}, ${d(4)}))`, lines, indent);
      case 'Raylib_playSound':
        lines.push(`${indent}Raylib_playSound(${dd(0, 440)}, ${dd(1, 0.08)}, ${sd(2, 'sine')}, ${dd(3, 0.08)});`);
        return 'NULL';

      // ImGui stdlib helpers
      case 'ImGui_init':
        lines.push(`${indent}ImGui_init(${dd(0, 800)}, ${dd(1, 500)}, ${sd(2, 'TypeLang ImGui')});`);
        return 'NULL';
      case 'ImGui_newFrame':
        lines.push(`${indent}ImGui_newFrame();`);
        return 'NULL';
      case 'ImGui_begin':
        return this.emitTempExpr(`_tl_box_bool(ImGui_begin(${sd(0, 'Window')}, ${dd(1, 20)}, ${dd(2, 20)}, ${dd(3, 260)}, ${dd(4, 260)}))`, lines, indent);
      case 'ImGui_end':
        lines.push(`${indent}ImGui_end();`);
        return 'NULL';
      case 'ImGui_render':
        lines.push(`${indent}ImGui_render();`);
        return 'NULL';
      case 'ImGui_runLoop':
        lines.push(`${indent}ImGui_runLoop(${g(0)});`);
        return 'NULL';
      case 'ImGui_setTheme':
        lines.push(`${indent}ImGui_setTheme(${sd(0, 'indigo')});`);
        return 'NULL';
      case 'ImGui_getTheme':
        return this.emitTempExpr('(void*)ImGui_getTheme()', lines, indent);
      case 'ImGui_wantCaptureMouse':
        return this.emitTempExpr('_tl_box_bool(ImGui_wantCaptureMouse())', lines, indent);
      case 'ImGui_wantCaptureKeyboard':
        return this.emitTempExpr('_tl_box_bool(ImGui_wantCaptureKeyboard())', lines, indent);
      case 'ImGui_isItemHovered':
        return this.emitTempExpr('_tl_box_bool(ImGui_isItemHovered())', lines, indent);
      case 'ImGui_sameLine':
        lines.push(`${indent}ImGui_sameLine(${dd(0, 8)});`);
        return 'NULL';
      case 'ImGui_spacing':
        lines.push(`${indent}ImGui_spacing(${dd(0, 6)});`);
        return 'NULL';
      case 'ImGui_indent':
        lines.push(`${indent}ImGui_indent(${dd(0, 14)});`);
        return 'NULL';
      case 'ImGui_unindent':
        lines.push(`${indent}ImGui_unindent(${dd(0, 14)});`);
        return 'NULL';
      case 'ImGui_columns':
        lines.push(`${indent}ImGui_columns(${dd(0, 1)});`);
        return 'NULL';
      case 'ImGui_nextColumn':
        lines.push(`${indent}ImGui_nextColumn();`);
        return 'NULL';
      case 'ImGui_separator':
        lines.push(`${indent}ImGui_separator();`);
        return 'NULL';
      case 'ImGui_text':
        lines.push(`${indent}ImGui_text(${sd(0, '')});`);
        return 'NULL';
      case 'ImGui_textColored':
        lines.push(`${indent}ImGui_textColored(${sd(0, '')}, ${sd(1, '#ffffff')});`);
        return 'NULL';
      case 'ImGui_textDisabled':
        lines.push(`${indent}ImGui_textDisabled(${sd(0, '')});`);
        return 'NULL';
      case 'ImGui_textWrapped':
        lines.push(`${indent}ImGui_textWrapped(${sd(0, '')});`);
        return 'NULL';
      case 'ImGui_bulletText':
        lines.push(`${indent}ImGui_bulletText(${sd(0, '')});`);
        return 'NULL';
      case 'ImGui_labelText':
        lines.push(`${indent}ImGui_labelText(${sd(0, '')}, ${sd(1, '')});`);
        return 'NULL';
      case 'ImGui_progressBar':
        lines.push(`${indent}ImGui_progressBar(${d(0)}, ${sd(1, '')});`);
        return 'NULL';
      case 'ImGui_button':
        return this.emitTempExpr(`_tl_box_bool(ImGui_button(${sd(0, '')}))`, lines, indent);
      case 'ImGui_smallButton':
        return this.emitTempExpr(`_tl_box_bool(ImGui_smallButton(${sd(0, '')}))`, lines, indent);
      case 'ImGui_coloredButton':
        return this.emitTempExpr(`_tl_box_bool(ImGui_coloredButton(${sd(0, '')}, ${sd(1, '#6366f1')}))`, lines, indent);
      case 'ImGui_checkbox':
        return this.emitTempExpr(`_tl_box_bool(ImGui_checkbox(${sd(0, '')}, ${bd(1, false)}))`, lines, indent);
      case 'ImGui_radioButton':
        return this.emitTempExpr(`_tl_box_bool(ImGui_radioButton(${sd(0, '')}, ${bd(1, false)}))`, lines, indent);
      case 'ImGui_sliderFloat':
        return this.emitTempExpr(`_tl_box_double(ImGui_sliderFloat(${sd(0, '')}, ${d(1)}, ${d(2)}, ${dd(3, 100)}))`, lines, indent);
      case 'ImGui_sliderInt':
        return this.emitTempExpr(`_tl_box_double(ImGui_sliderInt(${sd(0, '')}, ${d(1)}, ${d(2)}, ${dd(3, 100)}))`, lines, indent);
      case 'ImGui_dragFloat':
        return this.emitTempExpr(`_tl_box_double(ImGui_dragFloat(${sd(0, '')}, ${d(1)}, ${dd(2, 0.1)}, ${dd(3, -1e9)}, ${dd(4, 1e9)}))`, lines, indent);
      case 'ImGui_inputText':
        return this.emitTempExpr(`(void*)ImGui_inputText(${sd(0, '')}, ${sd(1, '')})`, lines, indent);
      case 'ImGui_combo':
        return this.emitTempExpr(`_tl_box_double(ImGui_combo(${sd(0, '')}, ${d(1)}, ${g(2)}))`, lines, indent);
      case 'ImGui_colorEdit':
        return this.emitTempExpr(`(void*)ImGui_colorEdit(${sd(0, '')}, ${sd(1, '#ffffff')})`, lines, indent);
      case 'ImGui_collapsingHeader':
        return this.emitTempExpr(`_tl_box_bool(ImGui_collapsingHeader(${sd(0, '')}, ${bd(1, false)}))`, lines, indent);
      case 'ImGui_tabBar':
        return this.emitTempExpr(`_tl_box_double(ImGui_tabBar(${sd(0, '')}, ${g(1)}, ${d(2)}))`, lines, indent);
      case 'ImGui_plotLines':
        lines.push(`${indent}ImGui_plotLines(${sd(0, '')}, ${g(1)}, ${d(2)}, ${dd(3, 1)}, ${dd(4, 48)});`);
        return 'NULL';
      case 'ImGui_plotHistogram':
        lines.push(`${indent}ImGui_plotHistogram(${sd(0, '')}, ${g(1)}, ${d(2)}, ${dd(3, 1)}, ${dd(4, 48)});`);
        return 'NULL';

      default:
        return 'NULL';
    }
  }

  private compileCon(
    name: string,
    args: CoreExpr[],
    env: Map<string, CVarBinding>,
    lines: string[],
    indent: string
  ): string {
    if (name === 'Record') {
      const rec = this.nextTemp('rec');
      lines.push(`${indent}void* ${rec} = _tl_record_new();`);
      for (let i = 0; i + 1 < args.length; i += 2) {
        const k = this.compileExpr(args[i], env, lines, indent);
        const v = this.compileExpr(args[i + 1], env, lines, indent);
        lines.push(`${indent}_tl_record_set(${rec}, _tl_any_to_string(${k}), ${v});`);
      }
      return rec;
    }

    if (name.startsWith('Tuple') || name === 'Array' || name === 'List') {
      const compiled = args.map(a => this.compileExpr(a, env, lines, indent));
      const argStr = compiled.length > 0 ? `, ${compiled.join(', ')}` : '';
      return this.emitTempExpr(`_tl_array_new(${compiled.length}${argStr})`, lines, indent);
    }

    const info = this.adtCtors.get(name);
    const tag = info ? info.tagIndex : 0;
    const compiled = args.map(a => this.compileExpr(a, env, lines, indent));
    const argStr = compiled.length > 0 ? `, ${compiled.join(', ')}` : '';
    return this.emitTempExpr(`_tl_adt_new_named(${tag}, ${this.cStringLiteral(name)}, ${compiled.length}${argStr})`, lines, indent);
  }

  private compileCase(
    scrutinee: CoreExpr,
    arms: CoreCaseArm[],
    env: Map<string, CVarBinding>,
    lines: string[],
    indent: string
  ): string {
    const scr = this.compileExpr(scrutinee, env, lines, indent);
    const res = this.nextTemp('match_res');
    const matched = this.nextTemp('matched');
    lines.push(`${indent}void* ${res} = NULL;`);
    lines.push(`${indent}bool ${matched} = false;`);

    for (const arm of arms) {
      const armEnv = new Map(env);
      const inner = `${indent}  `;
      const conds: string[] = [];
      const bindLines: string[] = [];
      const pat = this.armToPattern(arm);
      this.compilePattern(pat, scr, armEnv, conds, bindLines);

      lines.push(`${indent}if (!${matched}) {`);
      const condExpr = conds.length > 0 ? conds.join(' && ') : 'true';
      lines.push(`${inner}if (${condExpr}) {`);
      for (const bl of bindLines) lines.push(`${inner}  ${bl}`);

      let guardOk = 'true';
      if (arm.guard) {
        const gVal = this.compileExpr(arm.guard, armEnv, lines, `${inner}  `);
        guardOk = `_tl_unbox_bool(${gVal})`;
      }
      lines.push(`${inner}  if (${guardOk}) {`);
      const bodyLines: string[] = [];
      const armRes = this.compileExpr(arm.body, armEnv, bodyLines, `${inner}    `);
      for (const bl of bodyLines) lines.push(bl);
      lines.push(`${inner}    ${res} = ${armRes};`);
      lines.push(`${inner}    ${matched} = true;`);
      lines.push(`${inner}  }`);
      lines.push(`${inner}}`);
      lines.push(`${indent}}`);
    }

    lines.push(`${indent}(void)${matched};`);
    return res;
  }

  private armToPattern(arm: CoreCaseArm): CorePattern {
    if (arm.patternTree) return arm.patternTree;
    if (arm.patternKind === 'wildcard' || arm.constructorName === '_') {
      return { kind: 'wildcard' };
    }
    if (arm.patternKind === 'literal') {
      return { kind: 'literal', value: arm.literalValue ?? null };
    }
    if (arm.patternKind === 'var' && arm.boundVars.length === 1) {
      return { kind: 'var', name: arm.boundVars[0] };
    }
    if (arm.patternKind === 'record' && arm.recordFields) {
      return { kind: 'record', fields: arm.recordFields };
    }
    if (arm.patternKind === 'tuple') {
      return { kind: 'tuple', elements: arm.boundVars.map(v => ({ kind: 'var' as const, name: v })) };
    }
    return {
      kind: 'ctor',
      name: arm.constructorName,
      args: arm.boundVars.map(v => ({ kind: 'var' as const, name: v })),
    };
  }

  private compilePattern(
    pat: CorePattern,
    target: string,
    env: Map<string, CVarBinding>,
    conds: string[],
    bindLines: string[]
  ): void {
    switch (pat.kind) {
      case 'wildcard':
        return;
      case 'var': {
        if (pat.name === '_') return;
        const v = this.nextTemp('pv');
        bindLines.push(`void* ${v} = ${target};`);
        bindLines.push(`(void)${v};`);
        env.set(pat.name, { cName: v, isCell: false });
        return;
      }
      case 'literal': {
        if (pat.value === null) {
          conds.push(`(${target} == NULL)`);
        } else if (typeof pat.value === 'boolean') {
          conds.push(`_tl_eq_any(${target}, _tl_box_bool(${pat.value ? 'true' : 'false'}))`);
        } else if (typeof pat.value === 'number') {
          conds.push(`_tl_eq_any(${target}, _tl_box_double(${Number.isInteger(pat.value) ? `${pat.value}.0` : pat.value}))`);
        } else {
          conds.push(`_tl_eq_any(${target}, (void*)${this.cStringLiteral(pat.value)})`);
        }
        return;
      }
      case 'ctor': {
        const info = this.adtCtors.get(pat.name);
        if (info) {
          conds.push(`(_tl_adt_tag(${target}) == ${info.tagIndex})`);
        }
        for (let i = 0; i < pat.args.length; i++) {
          this.compilePattern(pat.args[i], `_tl_adt_field(${target}, ${i})`, env, conds, bindLines);
        }
        return;
      }
      case 'tuple': {
        conds.push(`((int64_t)len(${target}) == ${pat.elements.length})`);
        for (let i = 0; i < pat.elements.length; i++) {
          this.compilePattern(pat.elements[i], `_tl_index_get(${target}, _tl_box_double(${i}.0))`, env, conds, bindLines);
        }
        return;
      }
      case 'record': {
        for (const f of pat.fields) {
          const expr = `_tl_record_get(${target}, ${this.cStringLiteral(f.name)})`;
          if (f.subPattern) {
            this.compilePattern(f.subPattern, expr, env, conds, bindLines);
          } else {
            const v = this.nextTemp('pf');
            bindLines.push(`void* ${v} = ${expr};`);
            bindLines.push(`(void)${v};`);
            env.set(f.bindName || f.name, { cName: v, isCell: false });
          }
        }
        return;
      }
      case 'as': {
        const v = this.nextTemp('pa');
        bindLines.push(`void* ${v} = ${target};`);
        bindLines.push(`(void)${v};`);
        env.set(pat.name, { cName: v, isCell: false });
        this.compilePattern(pat.inner, target, env, conds, bindLines);
        return;
      }
    }
  }

  private compilePrim(
    op: string,
    args: CoreExpr[],
    env: Map<string, CVarBinding>,
    lines: string[],
    indent: string
  ): string {
    switch (op) {
      case '+':
        return this.emitTempExpr(
          `_tl_add_any(${this.compileExpr(args[0], env, lines, indent)}, ${this.compileExpr(args[1], env, lines, indent)})`,
          lines,
          indent
        );
      case '-':
        return this.emitTempExpr(
          `_tl_sub_any(${this.compileExpr(args[0], env, lines, indent)}, ${this.compileExpr(args[1], env, lines, indent)})`,
          lines,
          indent
        );
      case '*':
        return this.emitTempExpr(
          `_tl_mul_any(${this.compileExpr(args[0], env, lines, indent)}, ${this.compileExpr(args[1], env, lines, indent)})`,
          lines,
          indent
        );
      case '/':
        return this.emitTempExpr(
          `_tl_div_any(${this.compileExpr(args[0], env, lines, indent)}, ${this.compileExpr(args[1], env, lines, indent)})`,
          lines,
          indent
        );
      case '%':
        return this.emitTempExpr(
          `_tl_mod_any(${this.compileExpr(args[0], env, lines, indent)}, ${this.compileExpr(args[1], env, lines, indent)})`,
          lines,
          indent
        );
      case '**':
        return this.emitTempExpr(
          `_tl_pow_any(${this.compileExpr(args[0], env, lines, indent)}, ${this.compileExpr(args[1], env, lines, indent)})`,
          lines,
          indent
        );
      case 'neg':
        return this.emitTempExpr(`_tl_neg_any(${this.compileExpr(args[0], env, lines, indent)})`, lines, indent);
      case '!':
        return this.emitTempExpr(`_tl_box_bool(!_tl_unbox_bool(${this.compileExpr(args[0], env, lines, indent)}))`, lines, indent);
      case '==':
      case '===':
        return this.emitTempExpr(
          `_tl_eq_box(${this.compileExpr(args[0], env, lines, indent)}, ${this.compileExpr(args[1], env, lines, indent)})`,
          lines,
          indent
        );
      case '!=':
      case '!==':
        return this.emitTempExpr(
          `_tl_neq_box(${this.compileExpr(args[0], env, lines, indent)}, ${this.compileExpr(args[1], env, lines, indent)})`,
          lines,
          indent
        );
      case '<':
        return this.emitTempExpr(
          `_tl_lt_any(${this.compileExpr(args[0], env, lines, indent)}, ${this.compileExpr(args[1], env, lines, indent)})`,
          lines,
          indent
        );
      case '<=':
        return this.emitTempExpr(
          `_tl_le_any(${this.compileExpr(args[0], env, lines, indent)}, ${this.compileExpr(args[1], env, lines, indent)})`,
          lines,
          indent
        );
      case '>':
        return this.emitTempExpr(
          `_tl_gt_any(${this.compileExpr(args[0], env, lines, indent)}, ${this.compileExpr(args[1], env, lines, indent)})`,
          lines,
          indent
        );
      case '>=':
        return this.emitTempExpr(
          `_tl_ge_any(${this.compileExpr(args[0], env, lines, indent)}, ${this.compileExpr(args[1], env, lines, indent)})`,
          lines,
          indent
        );
      case '&&': {
        const res = this.nextTemp('and');
        const lhs = this.compileExpr(args[0], env, lines, indent);
        lines.push(`${indent}void* ${res} = _tl_box_bool(false);`);
        lines.push(`${indent}if (_tl_unbox_bool(${lhs})) {`);
        const rhs = this.compileExpr(args[1], env, lines, `${indent}  `);
        lines.push(`${indent}  ${res} = _tl_box_bool(_tl_unbox_bool(${rhs}));`);
        lines.push(`${indent}}`);
        return res;
      }
      case '||': {
        const res = this.nextTemp('or');
        const lhs = this.compileExpr(args[0], env, lines, indent);
        lines.push(`${indent}void* ${res} = _tl_box_bool(true);`);
        lines.push(`${indent}if (!_tl_unbox_bool(${lhs})) {`);
        const rhs = this.compileExpr(args[1], env, lines, `${indent}  `);
        lines.push(`${indent}  ${res} = _tl_box_bool(_tl_unbox_bool(${rhs}));`);
        lines.push(`${indent}}`);
        return res;
      }
      case 'range':
      case 'range_inclusive': {
        const s = this.compileExpr(args[0], env, lines, indent);
        const e = this.compileExpr(args[1], env, lines, indent);
        return this.emitTempExpr(
          `_tl_range(_tl_unbox_double(${s}), _tl_unbox_double(${e}), ${op === 'range_inclusive' ? 'true' : 'false'})`,
          lines,
          indent
        );
      }
      case 'assign': {
        const target = args[0];
        const rhs = this.compileExpr(args[1], env, lines, indent);
        const targetName =
          target?.kind === 'e_lit' && typeof target.value === 'string'
            ? target.value
            : target?.kind === 'e_var'
            ? target.name
            : null;
        if (targetName) {
          if (env.has(targetName)) {
            const b = env.get(targetName)!;
            if (b.isCell) {
              lines.push(`${indent}_tl_cell_set(${b.cName}, ${rhs});`);
            } else {
              lines.push(`${indent}${b.cName} = ${rhs};`);
            }
          } else if (this.globalCNameMap.has(targetName)) {
            lines.push(`${indent}${this.globalCNameMap.get(targetName)!} = ${rhs};`);
          }
        }
        return rhs;
      }
      case 'field_get': {
        const obj = this.compileExpr(args[0], env, lines, indent);
        const key = this.compileExpr(args[1], env, lines, indent);
        return this.emitTempExpr(`_tl_record_get(${obj}, _tl_any_to_string(${key}))`, lines, indent);
      }
      case 'field_assign': {
        const obj = this.compileExpr(args[0], env, lines, indent);
        const key = this.compileExpr(args[1], env, lines, indent);
        const val = this.compileExpr(args[2], env, lines, indent);
        lines.push(`${indent}_tl_record_set(${obj}, _tl_any_to_string(${key}), ${val});`);
        return val;
      }
      case 'record_update': {
        const base = this.compileExpr(args[0], env, lines, indent);
        const copy = this.nextTemp('rec');
        lines.push(`${indent}void* ${copy} = _tl_record_new();`);
        lines.push(`${indent}_tl_record_copy(${copy}, ${base});`);
        for (let i = 1; i + 1 < args.length; i += 2) {
          const k = this.compileExpr(args[i], env, lines, indent);
          const v = this.compileExpr(args[i + 1], env, lines, indent);
          lines.push(`${indent}_tl_record_set(${copy}, _tl_any_to_string(${k}), ${v});`);
        }
        return copy;
      }
      case 'index': {
        const target = this.compileExpr(args[0], env, lines, indent);
        const idx = this.compileExpr(args[1], env, lines, indent);
        return this.emitTempExpr(`_tl_index_get(${target}, ${idx})`, lines, indent);
      }
      case 'index_assign': {
        const target = this.compileExpr(args[0], env, lines, indent);
        const idx = this.compileExpr(args[1], env, lines, indent);
        const val = this.compileExpr(args[2], env, lines, indent);
        lines.push(`${indent}_tl_index_set(${target}, ${idx}, ${val});`);
        return val;
      }
      case 'make_method': {
        const clos = this.compileExpr(args[0], env, lines, indent);
        return this.emitTempExpr(`_tl_mark_method(${clos})`, lines, indent);
      }
      case 'method_call': {
        const obj = this.compileExpr(args[0], env, lines, indent);
        const methodName = args[1].kind === 'e_lit' && typeof args[1].value === 'string' ? args[1].value : '';
        const callArgs = args.slice(2).map(a => this.compileExpr(a, env, lines, indent));
        const extra = callArgs.length > 0 ? `, ${callArgs.join(', ')}` : '';
        return this.emitTempExpr(
          `_tl_call_member(${obj}, ${this.cStringLiteral(methodName)}, ${callArgs.length}${extra})`,
          lines,
          indent
        );
      }
      case 'if': {
        const res = this.nextTemp('if');
        const cond = this.compileExpr(args[0], env, lines, indent);
        lines.push(`${indent}void* ${res} = NULL;`);
        lines.push(`${indent}if (_tl_unbox_bool(${cond})) {`);
        const tVal = this.compileExpr(args[1], env, lines, `${indent}  `);
        lines.push(`${indent}  ${res} = ${tVal};`);
        lines.push(`${indent}} else {`);
        const eVal = this.compileExpr(args[2] ?? { kind: 'e_lit', value: null }, env, lines, `${indent}  `);
        lines.push(`${indent}  ${res} = ${eVal};`);
        lines.push(`${indent}}`);
        return res;
      }
      case 'switch': {
        const res = this.nextTemp('sw');
        const matched = this.nextTemp('swm');
        const fall = this.nextTemp('fall');
        const disc = this.compileExpr(args[0], env, lines, indent);
        lines.push(`${indent}void* ${res} = NULL;`);
        lines.push(`${indent}bool ${matched} = false;`);
        lines.push(`${indent}bool ${fall} = false;`);
        const numCases = args[1]?.kind === 'e_lit' && typeof args[1].value === 'number' ? args[1].value : 0;
        let cursor = 2;
        for (let i = 0; i < numCases; i++) {
          const numValsExpr = args[cursor];
          const numVals = numValsExpr?.kind === 'e_lit' && typeof numValsExpr.value === 'number' ? numValsExpr.value : 0;
          cursor++;
          const vals = args.slice(cursor, cursor + numVals);
          cursor += numVals;
          const body = args[cursor++];
          const hit = this.nextTemp('hit');
          lines.push(`${indent}if (!${matched} || ${fall}) {`);
          lines.push(`${indent}  bool ${hit} = ${fall};`);
          lines.push(`${indent}  if (!${hit}) {`);
          const cConds = vals.map(v => `_tl_eq_any(${disc}, ${this.compileExpr(v, env, lines, `${indent}    `)})`);
          lines.push(`${indent}    if (${cConds.length > 0 ? cConds.join(' || ') : 'false'}) ${hit} = true;`);
          lines.push(`${indent}  }`);
          lines.push(`${indent}  if (${hit}) {`);
          lines.push(`${indent}    ${fall} = false;`);
          lines.push(`${indent}    ${matched} = true;`);
          lines.push(`${indent}    do {`);
          this.switchFallFlagStack.push(fall);
          const bVal = this.compileExpr(body, env, lines, `${indent}      `);
          this.switchFallFlagStack.pop();
          lines.push(`${indent}      ${res} = ${bVal};`);
          lines.push(`${indent}    } while (0);`);
          lines.push(`${indent}  }`);
          lines.push(`${indent}}`);
        }
        if (cursor < args.length) {
          lines.push(`${indent}if (!${matched} || ${fall}) {`);
          lines.push(`${indent}  ${fall} = false;`);
          lines.push(`${indent}  do {`);
          this.switchFallFlagStack.push(fall);
          const dVal = this.compileExpr(args[cursor], env, lines, `${indent}    `);
          this.switchFallFlagStack.pop();
          lines.push(`${indent}    ${res} = ${dVal};`);
          lines.push(`${indent}  } while (0);`);
          lines.push(`${indent}}`);
        }
        lines.push(`${indent}(void)${matched};`);
        lines.push(`${indent}(void)${fall};`);
        return res;
      }
      case 'while': {
        lines.push(`${indent}while (true) {`);
        const cond = this.compileExpr(args[0], env, lines, `${indent}  `);
        lines.push(`${indent}  if (!_tl_unbox_bool(${cond})) break;`);
        this.switchFallFlagStack.push(null);
        const bodyVal = this.compileExpr(args[1], env, lines, `${indent}  `);
        this.switchFallFlagStack.pop();
        lines.push(`${indent}  (void)${bodyVal};`);
        lines.push(`${indent}}`);
        return 'NULL';
      }
      case 'for': {
        const firstFlag = this.nextTemp('ff');
        lines.push(`${indent}bool ${firstFlag} = false;`);
        lines.push(`${indent}while (true) {`);
        lines.push(`${indent}  if (${firstFlag}) {`);
        const upd = this.compileExpr(args[1], env, lines, `${indent}    `);
        lines.push(`${indent}    (void)${upd};`);
        lines.push(`${indent}  }`);
        lines.push(`${indent}  ${firstFlag} = true;`);
        const cond = this.compileExpr(args[0], env, lines, `${indent}  `);
        lines.push(`${indent}  if (!_tl_unbox_bool(${cond})) break;`);
        this.switchFallFlagStack.push(null);
        const bodyVal = this.compileExpr(args[2], env, lines, `${indent}  `);
        this.switchFallFlagStack.pop();
        lines.push(`${indent}  (void)${bodyVal};`);
        lines.push(`${indent}}`);
        return 'NULL';
      }
      case 'break': {
        const swFall = this.switchFallFlagStack.length > 0 ? this.switchFallFlagStack[this.switchFallFlagStack.length - 1] : null;
        if (swFall) {
          lines.push(`${indent}${swFall} = false; break;`);
        } else {
          lines.push(`${indent}break;`);
        }
        return 'NULL';
      }
      case 'continue': {
        const swFall = this.switchFallFlagStack.length > 0 ? this.switchFallFlagStack[this.switchFallFlagStack.length - 1] : null;
        if (swFall) {
          lines.push(`${indent}${swFall} = true; break;`);
        } else {
          lines.push(`${indent}continue;`);
        }
        return 'NULL';
      }
      case 'return': {
        const rv = this.compileExpr(args[0] ?? { kind: 'e_lit', value: null }, env, lines, indent);
        if (this.inMain) {
          lines.push(`${indent}return (int)_tl_unbox_double(${rv});`);
        } else {
          lines.push(`${indent}return ${rv};`);
        }
        return 'NULL';
      }
      default:
        return 'NULL';
    }
  }

  private buildExternSig(ext: CoreExternDecl): CExternSig {
    return {
      name: ext.name,
      cSymbol: ext.cSymbol || ext.name,
      retType: this.coreTypeToExternC(ext.returnType),
      paramTypes: (ext.params || []).map(p => this.coreTypeToExternC(p.type)),
    };
  }

  private coreTypeToExternC(ct?: CoreType): ExternCType {
    if (!ct) return 'const char*';
    if (ct.kind === 't_primitive' || ct.kind === 't_var' || (ct.kind === 't_con' && (!ct.args || ct.args.length === 0))) {
      switch (ct.name) {
        case 'void':
        case 'unit':
        case 'null':
          return 'void';
        case 'boolean':
        case 'bool':
          return 'bool';
        case 'i32':
        case 'int':
          return 'int32_t';
        case 'i64':
        case 'long':
          return 'int64_t';
        case 'f32':
        case 'float':
          return 'float';
        case 'f64':
        case 'double':
        case 'number':
          return 'double';
        case 'string':
          return 'const char*';
        default:
          return 'const char*';
      }
    }
    return 'const char*';
  }

  private isLocalFnValue(expr: CoreExpr): boolean {
    if (expr.kind === 'e_lam') return true;
    return expr.kind === 'e_prim' && expr.op === 'make_method' && expr.args[0]?.kind === 'e_lam';
  }

  private unrollApp(expr: CoreExpr): { callee: CoreExpr; args: CoreExpr[] } {
    const args: CoreExpr[] = [];
    let cur: CoreExpr = expr;
    while (cur.kind === 'e_app') {
      args.unshift(cur.arg);
      cur = cur.fn;
      if (cur.kind === 'e_app' && cur.isCallEnd) break;
    }
    return { callee: cur, args };
  }

  private collectFreeVars(expr: CoreExpr, bound: Set<string>, out = new Set<string>()): Set<string> {
    switch (expr.kind) {
      case 'e_var':
        if (!bound.has(expr.name)) out.add(expr.name);
        break;
      case 'e_lam': {
        const inner = new Set(bound);
        inner.add(expr.param);
        this.collectFreeVars(expr.body, inner, out);
        break;
      }
      case 'e_let': {
        this.collectFreeVars(expr.val, bound, out);
        const inner = new Set(bound);
        inner.add(expr.name);
        this.collectFreeVars(expr.body, inner, out);
        break;
      }
      case 'e_app':
        this.collectFreeVars(expr.fn, bound, out);
        this.collectFreeVars(expr.arg, bound, out);
        break;
      case 'e_con':
        for (const a of expr.args) this.collectFreeVars(a, bound, out);
        break;
      case 'e_prim':
        if (expr.op === 'assign' && expr.args[0]?.kind === 'e_lit' && typeof expr.args[0].value === 'string') {
          if (!bound.has(expr.args[0].value)) out.add(expr.args[0].value);
        }
        for (const a of expr.args) this.collectFreeVars(a, bound, out);
        break;
      case 'e_case':
        this.collectFreeVars(expr.scrutinee, bound, out);
        for (const arm of expr.arms) {
          const inner = new Set(bound);
          for (const v of arm.boundVars) inner.add(v);
          if (arm.patternTree) this.collectPatternVars(arm.patternTree, inner);
          if (arm.guard) this.collectFreeVars(arm.guard, inner, out);
          this.collectFreeVars(arm.body, inner, out);
        }
        break;
      case 'e_lit':
        break;
    }
    return out;
  }

  private collectCapturedVars(expr: CoreExpr, out = new Set<string>()): Set<string> {
    switch (expr.kind) {
      case 'e_lam': {
        const free = this.collectFreeVars(expr.body, new Set([expr.param]));
        for (const fv of free) out.add(fv);
        this.collectCapturedVars(expr.body, out);
        break;
      }
      case 'e_let':
        this.collectCapturedVars(expr.val, out);
        this.collectCapturedVars(expr.body, out);
        break;
      case 'e_app':
        this.collectCapturedVars(expr.fn, out);
        this.collectCapturedVars(expr.arg, out);
        break;
      case 'e_con':
      case 'e_prim':
        for (const a of expr.args) this.collectCapturedVars(a, out);
        break;
      case 'e_case':
        this.collectCapturedVars(expr.scrutinee, out);
        for (const arm of expr.arms) {
          if (arm.guard) this.collectCapturedVars(arm.guard, out);
          this.collectCapturedVars(arm.body, out);
        }
        break;
      default:
        break;
    }
    return out;
  }

  private collectAssignedVars(expr: CoreExpr, out = new Set<string>()): Set<string> {
    switch (expr.kind) {
      case 'e_prim':
        if (expr.op === 'assign') {
          const target = expr.args[0];
          if (target?.kind === 'e_lit' && typeof target.value === 'string') {
            out.add(target.value);
          } else if (target?.kind === 'e_var') {
            out.add(target.name);
          }
        }
        for (const a of expr.args) this.collectAssignedVars(a, out);
        break;
      case 'e_let':
        this.collectAssignedVars(expr.val, out);
        this.collectAssignedVars(expr.body, out);
        break;
      case 'e_lam':
        this.collectAssignedVars(expr.body, out);
        break;
      case 'e_app':
        this.collectAssignedVars(expr.fn, out);
        this.collectAssignedVars(expr.arg, out);
        break;
      case 'e_con':
        for (const a of expr.args) this.collectAssignedVars(a, out);
        break;
      case 'e_case':
        this.collectAssignedVars(expr.scrutinee, out);
        for (const arm of expr.arms) {
          if (arm.guard) this.collectAssignedVars(arm.guard, out);
          this.collectAssignedVars(arm.body, out);
        }
        break;
      default:
        break;
    }
    return out;
  }

  private collectPatternVars(pat: CorePattern, out: Set<string>): void {
    switch (pat.kind) {
      case 'var':
        out.add(pat.name);
        break;
      case 'as':
        out.add(pat.name);
        this.collectPatternVars(pat.inner, out);
        break;
      case 'ctor':
        for (const a of pat.args) this.collectPatternVars(a, out);
        break;
      case 'tuple':
        for (const e of pat.elements) this.collectPatternVars(e, out);
        break;
      case 'record':
        for (const f of pat.fields) {
          if (f.subPattern) this.collectPatternVars(f.subPattern, out);
          else out.add(f.bindName || f.name);
        }
        break;
      default:
        break;
    }
  }

  private emitTempExpr(cExpr: string, lines: string[], indent: string): string {
    const t = this.nextTemp('t');
    lines.push(`${indent}void* ${t} = ${cExpr};`);
    return t;
  }

  private nextTemp(prefix: string): string {
    return `_${prefix}_${this.tempCounter++}`;
  }

  private sanitize(name: string): string {
    return name.replace(/[^a-zA-Z0-9_]/g, '_');
  }

  private cStringLiteral(s: string): string {
    let out = '"';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\') out += '\\\\';
      else if (ch === '"') out += '\\"';
      else if (ch === '\n') out += '\\n';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\t') out += '\\t';
      else if (ch.charCodeAt(0) < 32) {
        out += `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`;
      } else {
        out += ch;
      }
    }
    return `${out}"`;
  }
}
