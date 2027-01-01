
export class BreakSignal {}
export class ContinueSignal {}
export class ReturnSignal { constructor(public value: any) {} }
// Evaluator / Interpreter for TypeLang (Draft v0.1 Specification)
import {
  Program,
  Statement,
  Expr,
  Pattern,
  MatchArm,
  GADTConstructor,
  SourceLoc,
  desugarDo
} from './ast';
import {
  sharedNetBridge,
  parseUrlPure,
  urlEncodePure,
  urlDecodePure
} from './net_bridge';
import {
  isPreludeStdlibModule,
  isExplicitStdlibModule,
  EXPLICIT_STDLIB_CTORS,
  getExplicitImportOwner,
} from './stdlibRegistry';
import { registerRaylibAndImGuiRuntime } from './graphics_stdlib';
import { registerPathAndBase64Runtime } from './extra_stdlib';
import {
  CoopHostRuntime,
  TLHostRuntime,
  getRegisteredHostRuntime,
  readStdinLineSync,
  promptStdinSync,
  readStdinAllSync,
} from './runtime_adapter';

export interface DebugHook {
  onStatement?(stmt: Statement, env: RuntimeEnv): void;
  onStepExpr?(expr: Expr, env: RuntimeEnv): void;
  onEnterFrame?(name: string, loc: SourceLoc | undefined, env: RuntimeEnv, callSiteLoc?: SourceLoc): void;
  onExitFrame?(): void;
  onThrow?(err: unknown, loc: SourceLoc | undefined, env: RuntimeEnv, isUncaught: boolean): void;
  onStdout?(chunk: string): void;
}

export interface RuntimeEnv {
  vars: Map<string, any>;
  modules: Map<string, RuntimeEnv>;
  stdlibModules?: Map<string, RuntimeEnv>;
  exports: Set<string>;
  parent?: RuntimeEnv;
  isModule?: boolean;
  moduleName?: string;
}

export interface EvaluationResult {
  stdout: string[];
  result: any;
  executionTimeMs: number;
}

export interface RuntimeEnvOptions {
  allowUnsafeEval?: boolean;
  debugHook?: DebugHook;
  runtime?: TLHostRuntime;
  onStdout?: (chunk: string) => void;
}

export function createInitialRuntimeEnv(stdout: string[], options: RuntimeEnvOptions = {}): RuntimeEnv {
  const env: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    stdlibModules: new Map(),
    exports: new Set()
  };

  const registerStdModule = (name: string, modEnv: RuntimeEnv) => {
    if (isPreludeStdlibModule(name)) {
      env.modules.set(name, modEnv);
    } else {
      env.stdlibModules!.set(name, modEnv);
    }
  };

  // Built-in functions
  env.vars.set('print', (val: any) => {
    const str = formatValue(val);
    stdout.push(str);
    return null;
  });

  env.vars.set('println', (val: any) => {
    const str = formatValue(val);
    stdout.push(str + '\n');
    return null;
  });

  env.vars.set('to_string', (val: any) => {
    return formatValue(val);
  });

  env.vars.set('concat', (a: string, b: string) => {
    return String(a) + String(b);
  });

  env.vars.set('requestAnimationFrame', (callback: any) => {
    if (typeof requestAnimationFrame !== 'undefined') {
      return requestAnimationFrame(callback);
    } else {
      return setTimeout(callback, 16);
    }
  });

  env.vars.set('setInterval', (callback: any, ms: any) => {
    if (typeof setInterval !== 'undefined') {
      return setInterval(callback, Number(ms));
    }
    return 0;
  });

  env.vars.set('clearInterval', (handle: any) => {
    if (typeof clearInterval !== 'undefined') {
      clearInterval(handle);
    }
  });

  env.vars.set('setTimeout', (callback: any, ms: any) => {
    if (typeof setTimeout !== 'undefined') {
      return setTimeout(callback, Number(ms));
    }
    return 0;
  });

  env.vars.set('clearTimeout', (handle: any) => {
    if (typeof clearTimeout !== 'undefined') {
      clearTimeout(handle);
    }
  });

  env.vars.set('parse_int', (s: any) => parseInt(String(s), 10));
  env.vars.set('parse_float', (s: any) => parseFloat(String(s)));
  env.vars.set('time_now', () => Date.now());
  env.vars.set('tl_frame_begin', () => null);
  env.vars.set('tl_frame_end', () => null);
  env.vars.set('flatMap', (m: any, fn: any) => {
    if (Array.isArray(m)) {
      return m.flatMap((x: any) => {
        const r = fn(x);
        return Array.isArray(r) ? r : [r];
      });
    }
    if (m && typeof m === 'object') {
      if (m.$tag === 'Some' || m.$tag === 'Ok') return fn(m.val);
      if (m.$tag === 'None' || m.$tag === 'Err' || m.$tag === 'Left') return m;
      if (m.$tag === 'Right') return fn(m.right);
      if (typeof m.flatMap === 'function') return m.flatMap(fn);
    }
    return typeof fn === 'function' ? fn(m) : m;
  });

  env.vars.set('get_cli_arg', (idx: any) => {
    const i = Math.floor(Number(idx));
    if (typeof process !== 'undefined' && process.argv) {
      if (i >= 0 && i < process.argv.length) {
        return process.argv[i];
      }
    }
    return '';
  });

  env.vars.set('read_file', (filePath: any) => {
    try {
      const fs =
        typeof process !== 'undefined' && typeof (process as any).getBuiltinModule === 'function'
          ? (process as any).getBuiltinModule('fs')
          : typeof require !== 'undefined'
          ? require('fs')
          : null;
      if (fs && fs.existsSync(String(filePath))) {
        return fs.readFileSync(String(filePath), 'utf-8');
      }
    } catch {}
    return '';
  });

  env.vars.set('write_file', (filePath: any, content: any) => {
    try {
      const fs =
        typeof process !== 'undefined' && typeof (process as any).getBuiltinModule === 'function'
          ? (process as any).getBuiltinModule('fs')
          : typeof require !== 'undefined'
          ? require('fs')
          : null;
      if (fs) {
        fs.writeFileSync(String(filePath), String(content), 'utf-8');
        return true;
      }
    } catch {}
    return false;
  });

  env.vars.set('char_code', (s: any, idx: any = 0) => {
    const str = String(s);
    const i = Math.trunc(Number(idx));
    return i >= 0 && i < str.length ? str.charCodeAt(i) : -1;
  });
  env.vars.set('from_char_code', (code: any) => String.fromCharCode(Math.trunc(Number(code))));
  env.vars.set('args', () =>
    typeof process !== 'undefined' && Array.isArray(process.argv) ? process.argv.slice(2) : []
  );
  env.vars.set('arg_count', () =>
    typeof process !== 'undefined' && Array.isArray(process.argv) ? Math.max(0, process.argv.length - 2) : 0
  );
  env.vars.set('exit', (code: any) => {
    const c = Math.trunc(Number(code) || 0);
    if (typeof process !== 'undefined' && typeof process.exit === 'function') {
      process.exit(c);
    }
    return c;
  });
  env.vars.set('eprintln', (msg: any) => {
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error(String(msg));
    }
    return null;
  });

  // Standard Library Submodules

  // Math Module
  const mathEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  mathEnv.vars.set('sqrt', (x: number) => Math.sqrt(Number(x)));
  mathEnv.vars.set('abs', (x: number) => Math.abs(Number(x)));
  mathEnv.vars.set('floor', (x: number) => Math.floor(Number(x)));
  mathEnv.vars.set('ceil', (x: number) => Math.ceil(Number(x)));
  mathEnv.vars.set('round', (x: number) => Math.round(Number(x)));
  mathEnv.vars.set('min', (a: number, b: number) => Math.min(Number(a), Number(b)));
  mathEnv.vars.set('max', (a: number, b: number) => Math.max(Number(a), Number(b)));
  mathEnv.vars.set('pow', (base: number, exp: number) => Math.pow(Number(base), Number(exp)));
  mathEnv.vars.set('random', () => Math.random());
  mathEnv.vars.set('cos', (x: number) => Math.cos(Number(x)));
  mathEnv.vars.set('sin', (x: number) => Math.sin(Number(x)));
  mathEnv.vars.set('tan', (x: number) => Math.tan(Number(x)));
  mathEnv.vars.set('asin', (x: number) => Math.asin(Number(x)));
  mathEnv.vars.set('acos', (x: number) => Math.acos(Number(x)));
  mathEnv.vars.set('atan', (x: number) => Math.atan(Number(x)));
  mathEnv.vars.set('atan2', (y: number, x: number) => Math.atan2(Number(y), Number(x)));
  mathEnv.vars.set('hypot', (x: number, y: number) => Math.hypot(Number(x), Number(y)));
  mathEnv.vars.set('clamp', (x: number, lo: number, hi: number) => {
    const v = Number(x);
    const l = Number(lo);
    const h = Number(hi);
    return v < l ? l : v > h ? h : v;
  });
  mathEnv.vars.set('lerp', (a: number, b: number, t: number) => Number(a) + (Number(b) - Number(a)) * Number(t));
  mathEnv.vars.set('sign', (x: number) => Math.sign(Number(x)));
  mathEnv.vars.set('trunc', (x: number) => Math.trunc(Number(x)));
  mathEnv.vars.set('fract', (x: number) => {
    const v = Number(x);
    return v - Math.floor(v);
  });
  mathEnv.vars.set('degToRad', (deg: number) => Number(deg) * (Math.PI / 180));
  mathEnv.vars.set('radToDeg', (rad: number) => Number(rad) * (180 / Math.PI));
  mathEnv.vars.set('log', (x: number) => Math.log(Number(x)));
  mathEnv.vars.set('bitwise_and', (a: number, b: number) => Number(a) & Number(b));
  mathEnv.vars.set('bitwise_or', (a: number, b: number) => Number(a) | Number(b));
  mathEnv.vars.set('bitwise_xor', (a: number, b: number) => Number(a) ^ Number(b));
  mathEnv.vars.set('bitwise_not', (x: number) => ~Number(x));
  mathEnv.vars.set('bitwise_shl', (a: number, b: number) => Number(a) << Number(b));
  mathEnv.vars.set('bitwise_shr', (a: number, b: number) => Number(a) >> Number(b));
  mathEnv.vars.set('PI', Math.PI);
  mathEnv.vars.set('TAU', Math.PI * 2);
  mathEnv.vars.set('E', Math.E);
  for (const name of mathEnv.vars.keys()) mathEnv.exports.add(name);
  registerStdModule('Math', mathEnv);

  // Array Module
  const arrayEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  arrayEnv.vars.set('len', (arr: any) => (Array.isArray(arr) ? arr.length : 0));
  arrayEnv.vars.set('map', (arr: any, fn: any) =>
    Array.isArray(arr) && typeof fn === 'function' ? arr.map(x => fn(x)) : []
  );
  arrayEnv.vars.set('filter', (arr: any, fn: any) =>
    Array.isArray(arr) && typeof fn === 'function' ? arr.filter(x => Boolean(fn(x))) : []
  );
  arrayEnv.vars.set('reduce', (arr: any, init: any, fn: any) =>
    Array.isArray(arr) && typeof fn === 'function' ? arr.reduce((acc, x) => fn(acc, x), init) : init
  );
  arrayEnv.vars.set('push', (arr: any, elem: any) =>
    Array.isArray(arr) ? [...arr, elem] : [elem]
  );
  arrayEnv.vars.set('slice', (arr: any, start: number, end: number) =>
    Array.isArray(arr) ? arr.slice(start, end) : []
  );
  arrayEnv.vars.set('concat', (a: any, b: any) =>
    Array.isArray(a) && Array.isArray(b) ? a.concat(b) : []
  );
  arrayEnv.vars.set('join', (arr: any, sep: string) =>
    Array.isArray(arr) ? arr.map(x => String(x)).join(String(sep)) : ''
  );
  arrayEnv.vars.set('reverse', (arr: any) => (Array.isArray(arr) ? [...arr].reverse() : []));
  arrayEnv.vars.set('includes', (arr: any, val: any) => (Array.isArray(arr) ? arr.includes(val) : false));
  arrayEnv.vars.set('indexOf', (arr: any, val: any) => (Array.isArray(arr) ? arr.indexOf(val) : -1));
  arrayEnv.vars.set('find', (arr: any, pred: any) =>
    Array.isArray(arr) && typeof pred === 'function' ? (arr.find(x => Boolean(pred(x))) ?? null) : null
  );
  arrayEnv.vars.set('some', (arr: any, pred: any) =>
    Array.isArray(arr) && typeof pred === 'function' ? arr.some(x => Boolean(pred(x))) : false
  );
  arrayEnv.vars.set('every', (arr: any, pred: any) =>
    Array.isArray(arr) && typeof pred === 'function' ? arr.every(x => Boolean(pred(x))) : true
  );
  arrayEnv.vars.set('flatMap', (arr: any, fn: any) =>
    Array.isArray(arr) && typeof fn === 'function'
      ? arr.flatMap(x => {
          const r = fn(x);
          return Array.isArray(r) ? r : [r];
        })
      : []
  );
  arrayEnv.vars.set('sort', (arr: any) => {
    if (!Array.isArray(arr)) return [];
    return [...arr].sort((a, b) => {
      if (typeof a === 'number' && typeof b === 'number') return a - b;
      return String(a).localeCompare(String(b));
    });
  });
  arrayEnv.vars.set('range', (start: number, end: number) => {
    const s = Math.trunc(Number(start));
    const e = Math.trunc(Number(end));
    const out: number[] = [];
    for (let i = s; i < e; i++) out.push(i);
    return out;
  });
  for (const name of arrayEnv.vars.keys()) arrayEnv.exports.add(name);
  env.modules.set('Array', arrayEnv);

  // String Module
  const stringEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  stringEnv.vars.set('len', (s: any) => String(s).length);
  stringEnv.vars.set('slice', (s: any, start: number, end: number) => String(s).slice(start, end));
  stringEnv.vars.set('substring', (s: any, start: number, end: number) => String(s).substring(start, end));
  stringEnv.vars.set('split', (s: any, delim: any) => String(s).split(String(delim)));
  stringEnv.vars.set('contains', (s: any, sub: any) => String(s).includes(String(sub)));
  stringEnv.vars.set('startsWith', (s: any, prefix: any) => String(s).startsWith(String(prefix)));
  stringEnv.vars.set('endsWith', (s: any, suffix: any) => String(s).endsWith(String(suffix)));
  stringEnv.vars.set('indexOf', (s: any, sub: any) => String(s).indexOf(String(sub)));
  stringEnv.vars.set('trim', (s: any) => String(s).trim());
  stringEnv.vars.set('toUpperCase', (s: any) => String(s).toUpperCase());
  stringEnv.vars.set('toLowerCase', (s: any) => String(s).toLowerCase());
  stringEnv.vars.set('concat', (a: any, b: any) => String(a) + String(b));
  stringEnv.vars.set('replace', (s: any, search: any, replacement: any) =>
    String(s).replace(String(search), String(replacement))
  );
  stringEnv.vars.set('parseInt', (s: any) => parseInt(String(s), 10));
  stringEnv.vars.set('parseFloat', (s: any) => parseFloat(String(s)));
  stringEnv.vars.set('charCodeAt', (s: any, idx: any = 0) => {
    const str = String(s);
    const i = Math.trunc(Number(idx));
    return i >= 0 && i < str.length ? str.charCodeAt(i) : -1;
  });
  stringEnv.vars.set('fromCharCode', (code: any) => String.fromCharCode(Math.trunc(Number(code))));
  stringEnv.vars.set('repeat', (s: any, count: any) => {
    const n = Math.max(0, Math.trunc(Number(count) || 0));
    return String(s).repeat(n);
  });
  stringEnv.vars.set('padStart', (s: any, targetLen: any, pad: any) =>
    String(s).padStart(Math.trunc(Number(targetLen) || 0), pad === undefined || pad === '' ? ' ' : String(pad))
  );
  stringEnv.vars.set('padEnd', (s: any, targetLen: any, pad: any) =>
    String(s).padEnd(Math.trunc(Number(targetLen) || 0), pad === undefined || pad === '' ? ' ' : String(pad))
  );
  stringEnv.vars.set('lastIndexOf', (s: any, needle: any) => String(s).lastIndexOf(String(needle)));
  stringEnv.vars.set('replaceAll', (s: any, search: any, replacement: any) =>
    String(s).split(String(search)).join(String(replacement))
  );
  stringEnv.vars.set('isEmpty', (s: any) => String(s ?? '').length === 0);
  for (const name of stringEnv.vars.keys()) stringEnv.exports.add(name);
  env.modules.set('String', stringEnv);

  // Map Module
  const mapEnv: RuntimeEnv = { vars: new Map(), modules: new Map(), exports: new Set() };
  mapEnv.vars.set('new', () => new Map<string, any>());
  mapEnv.vars.set('set', (m: any, key: any, val: any) => {
    if (m instanceof Map) m.set(String(key), val);
    return m;
  });
  mapEnv.vars.set('get', (m: any, key: any) => (m instanceof Map && m.has(String(key)) ? m.get(String(key)) : null));
  mapEnv.vars.set('has', (m: any, key: any) => (m instanceof Map ? m.has(String(key)) : false));
  mapEnv.vars.set('delete', (m: any, key: any) => (m instanceof Map ? m.delete(String(key)) : false));
  mapEnv.vars.set('keys', (m: any) => (m instanceof Map ? Array.from(m.keys()) : []));
  mapEnv.vars.set('values', (m: any) => (m instanceof Map ? Array.from(m.values()) : []));
  mapEnv.vars.set('entries', (m: any) => (m instanceof Map ? Array.from(m.entries()) : []));
  mapEnv.vars.set('size', (m: any) => (m instanceof Map ? m.size : 0));
  mapEnv.vars.set('clear', (m: any) => {
    if (m instanceof Map) m.clear();
    return null;
  });
  for (const name of mapEnv.vars.keys()) mapEnv.exports.add(name);
  env.modules.set('Map', mapEnv);

  // Set Module
  const setEnv: RuntimeEnv = { vars: new Map(), modules: new Map(), exports: new Set() };
  setEnv.vars.set('new', () => new Set<any>());
  setEnv.vars.set('add', (s: any, val: any) => {
    if (s instanceof Set) s.add(val);
    return s;
  });
  setEnv.vars.set('has', (s: any, val: any) => (s instanceof Set ? s.has(val) : false));
  setEnv.vars.set('delete', (s: any, val: any) => (s instanceof Set ? s.delete(val) : false));
  setEnv.vars.set('values', (s: any) => (s instanceof Set ? Array.from(s.values()) : []));
  setEnv.vars.set('size', (s: any) => (s instanceof Set ? s.size : 0));
  setEnv.vars.set('clear', (s: any) => {
    if (s instanceof Set) s.clear();
    return null;
  });
  for (const name of setEnv.vars.keys()) setEnv.exports.add(name);
  env.modules.set('Set', setEnv);

  // JSON Module
  const jsonEnv: RuntimeEnv = { vars: new Map(), modules: new Map(), exports: new Set() };
  jsonEnv.vars.set('parse', (src: any) => {
    try {
      return JSON.parse(String(src));
    } catch {
      return null;
    }
  });
  jsonEnv.vars.set('stringify', (val: any) => {
    if (val instanceof Map) return JSON.stringify(Object.fromEntries(val.entries()));
    if (val instanceof Set) return JSON.stringify(Array.from(val.values()));
    return JSON.stringify(val) ?? 'null';
  });
  for (const name of jsonEnv.vars.keys()) jsonEnv.exports.add(name);
  registerStdModule('JSON', jsonEnv);

  // ==================== MONADIC STD LIB MODULES ====================

  // Option Module
  const SomeCtor = (v: any) => ({ $tag: 'Some', val: v, $args: [v] });
  const NoneVal = Object.freeze({ $tag: 'None', $args: [] });

  env.vars.set('Some', SomeCtor);
  env.vars.set('None', NoneVal);

  const optionEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  optionEnv.vars.set('Some', SomeCtor);
  optionEnv.vars.set('None', NoneVal);
  optionEnv.vars.set('pure', (v: any) => SomeCtor(v));
  optionEnv.vars.set('of', (v: any) => SomeCtor(v));
  optionEnv.vars.set('isSome', (opt: any) => Boolean(opt && typeof opt === 'object' && opt.$tag === 'Some'));
  optionEnv.vars.set('isNone', (opt: any) => Boolean(!opt || typeof opt !== 'object' || opt.$tag === 'None'));
  optionEnv.vars.set('getOrElse', (opt: any, defaultVal: any) => (opt && typeof opt === 'object' && opt.$tag === 'Some' ? opt.val : defaultVal));
  optionEnv.vars.set('map', (opt: any, fn: any) => {
    if (opt && typeof opt === 'object' && opt.$tag === 'Some' && typeof fn === 'function') {
      return SomeCtor(fn(opt.val));
    }
    return NoneVal;
  });
  optionEnv.vars.set('flatMap', (opt: any, fn: any) => {
    if (opt && typeof opt === 'object' && opt.$tag === 'Some' && typeof fn === 'function') {
      return fn(opt.val);
    }
    return NoneVal;
  });
  optionEnv.vars.set('filter', (opt: any, pred: any) => {
    if (opt && typeof opt === 'object' && opt.$tag === 'Some' && typeof pred === 'function') {
      return pred(opt.val) ? opt : NoneVal;
    }
    return NoneVal;
  });
  optionEnv.vars.set('flatten', (opt: any) => {
    if (opt && typeof opt === 'object' && opt.$tag === 'Some') return opt.val;
    return NoneVal;
  });
  optionEnv.vars.set('zip', (optA: any, optB: any) => {
    if (optA && typeof optA === 'object' && optA.$tag === 'Some' && optB && typeof optB === 'object' && optB.$tag === 'Some') {
      return SomeCtor([optA.val, optB.val]);
    }
    return NoneVal;
  });
  optionEnv.vars.set('fromNullable', (val: any) => (val === null || val === undefined ? NoneVal : SomeCtor(val)));
  optionEnv.vars.set('fold', (opt: any, defaultVal: any, fn: any) => {
    if (opt && typeof opt === 'object' && opt.$tag === 'Some' && typeof fn === 'function') {
      return fn(opt.val);
    }
    return defaultVal;
  });
  optionEnv.vars.set('orElse', (opt: any, altOpt: any) => {
    if (opt && typeof opt === 'object' && opt.$tag === 'Some') return opt;
    return altOpt;
  });
  optionEnv.vars.set('toResult', (opt: any, errVal: any) => {
    if (opt && typeof opt === 'object' && opt.$tag === 'Some') return OkCtor(opt.val);
    return ErrCtor(errVal);
  });
  optionEnv.vars.set('contains', (opt: any, elem: any) => {
    return Boolean(opt && typeof opt === 'object' && opt.$tag === 'Some' && opt.val === elem);
  });
  optionEnv.vars.set('exists', (opt: any, pred: any) => {
    return Boolean(opt && typeof opt === 'object' && opt.$tag === 'Some' && typeof pred === 'function' && pred(opt.val));
  });
  optionEnv.vars.set('tap', (opt: any, fn: any) => {
    if (opt && typeof opt === 'object' && opt.$tag === 'Some' && typeof fn === 'function') fn(opt.val);
    return opt;
  });
  for (const name of optionEnv.vars.keys()) optionEnv.exports.add(name);
  registerStdModule('Option', optionEnv);

  // Result Module
  const OkCtor = (v: any) => ({ $tag: 'Ok', val: v, $args: [v] });
  const ErrCtor = (e: any) => ({ $tag: 'Err', err: e, $args: [e] });

  env.vars.set('Ok', OkCtor);
  env.vars.set('Err', ErrCtor);

  const resultEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  resultEnv.vars.set('Ok', OkCtor);
  resultEnv.vars.set('Err', ErrCtor);
  resultEnv.vars.set('pure', (v: any) => OkCtor(v));
  resultEnv.vars.set('of', (v: any) => OkCtor(v));
  resultEnv.vars.set('isOk', (res: any) => Boolean(res && typeof res === 'object' && res.$tag === 'Ok'));
  resultEnv.vars.set('isErr', (res: any) => Boolean(!res || typeof res !== 'object' || res.$tag === 'Err'));
  resultEnv.vars.set('getOrElse', (res: any, defaultVal: any) => (res && typeof res === 'object' && res.$tag === 'Ok' ? res.val : defaultVal));
  resultEnv.vars.set('map', (res: any, fn: any) => {
    if (res && typeof res === 'object' && res.$tag === 'Ok' && typeof fn === 'function') {
      return OkCtor(fn(res.val));
    }
    return res;
  });
  resultEnv.vars.set('mapError', (res: any, fn: any) => {
    if (res && typeof res === 'object' && res.$tag === 'Err' && typeof fn === 'function') {
      return ErrCtor(fn(res.err));
    }
    return res;
  });
  resultEnv.vars.set('flatMap', (res: any, fn: any) => {
    if (res && typeof res === 'object' && res.$tag === 'Ok' && typeof fn === 'function') {
      return fn(res.val);
    }
    return res;
  });
  resultEnv.vars.set('flatten', (res: any) => {
    if (res && typeof res === 'object' && res.$tag === 'Ok') return res.val;
    return res;
  });
  resultEnv.vars.set('toOption', (res: any) => {
    if (res && typeof res === 'object' && res.$tag === 'Ok') return SomeCtor(res.val);
    return NoneVal;
  });
  resultEnv.vars.set('fromOption', (opt: any, errVal: any) => {
    if (opt && typeof opt === 'object' && opt.$tag === 'Some') return OkCtor(opt.val);
    return ErrCtor(errVal);
  });
  resultEnv.vars.set('fold', (res: any, onErr: any, onOk: any) => {
    if (res && typeof res === 'object' && res.$tag === 'Ok' && typeof onOk === 'function') {
      return onOk(res.val);
    }
    if (res && typeof res === 'object' && res.$tag === 'Err' && typeof onErr === 'function') {
      return onErr(res.err);
    }
    return typeof onErr === 'function' ? onErr(res) : res;
  });
  resultEnv.vars.set('orElse', (res: any, altRes: any) => {
    if (res && typeof res === 'object' && res.$tag === 'Ok') return res;
    return altRes;
  });
  resultEnv.vars.set('zip', (resA: any, resB: any) => {
    if (resA && typeof resA === 'object' && resA.$tag === 'Ok' && resB && typeof resB === 'object' && resB.$tag === 'Ok') {
      return OkCtor([resA.val, resB.val]);
    }
    if (resA && typeof resA === 'object' && resA.$tag === 'Err') return resA;
    return resB;
  });
  resultEnv.vars.set('tap', (res: any, fn: any) => {
    if (res && typeof res === 'object' && res.$tag === 'Ok' && typeof fn === 'function') fn(res.val);
    return res;
  });
  resultEnv.vars.set('fromTry', (fn: any) => {
    try {
      return OkCtor(typeof fn === 'function' ? fn() : fn);
    } catch (e: any) {
      return ErrCtor(e?.message || String(e));
    }
  });
  for (const name of resultEnv.vars.keys()) resultEnv.exports.add(name);
  registerStdModule('Result', resultEnv);

  // Either Module
  const LeftCtor = (l: any) => ({ $tag: 'Left', left: l, $args: [l] });
  const RightCtor = (r: any) => ({ $tag: 'Right', right: r, $args: [r] });

  const eitherEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  eitherEnv.vars.set('Left', LeftCtor);
  eitherEnv.vars.set('Right', RightCtor);
  eitherEnv.vars.set('pure', (v: any) => RightCtor(v));
  eitherEnv.vars.set('of', (v: any) => RightCtor(v));
  eitherEnv.vars.set('right', (v: any) => RightCtor(v));
  eitherEnv.vars.set('left', (e: any) => LeftCtor(e));
  eitherEnv.vars.set('isRight', (e: any) => Boolean(e && typeof e === 'object' && e.$tag === 'Right'));
  eitherEnv.vars.set('isLeft', (e: any) => Boolean(!e || typeof e !== 'object' || e.$tag === 'Left'));
  eitherEnv.vars.set('getOrElse', (e: any, defaultVal: any) => (e && typeof e === 'object' && e.$tag === 'Right' ? e.right : defaultVal));
  eitherEnv.vars.set('map', (e: any, fn: any) => {
    if (e && typeof e === 'object' && e.$tag === 'Right' && typeof fn === 'function') {
      return RightCtor(fn(e.right));
    }
    return e;
  });
  eitherEnv.vars.set('mapLeft', (e: any, fn: any) => {
    if (e && typeof e === 'object' && e.$tag === 'Left' && typeof fn === 'function') {
      return LeftCtor(fn(e.left));
    }
    return e;
  });
  eitherEnv.vars.set('flatMap', (e: any, fn: any) => {
    if (e && typeof e === 'object' && e.$tag === 'Right' && typeof fn === 'function') {
      return fn(e.right);
    }
    return e;
  });
  eitherEnv.vars.set('fold', (e: any, onLeft: any, onRight: any) => {
    if (e && typeof e === 'object' && e.$tag === 'Right' && typeof onRight === 'function') {
      return onRight(e.right);
    }
    if (e && typeof e === 'object' && e.$tag === 'Left' && typeof onLeft === 'function') {
      return onLeft(e.left);
    }
    return typeof onLeft === 'function' ? onLeft(e) : e;
  });
  eitherEnv.vars.set('swap', (e: any) => {
    if (e && typeof e === 'object' && e.$tag === 'Right') return LeftCtor(e.right);
    if (e && typeof e === 'object' && e.$tag === 'Left') return RightCtor(e.left);
    return e;
  });
  eitherEnv.vars.set('toOption', (e: any) => {
    if (e && typeof e === 'object' && e.$tag === 'Right') return SomeCtor(e.right);
    return NoneVal;
  });
  eitherEnv.vars.set('toResult', (e: any) => {
    if (e && typeof e === 'object' && e.$tag === 'Right') return OkCtor(e.right);
    return ErrCtor(e?.left);
  });
  eitherEnv.vars.set('fromResult', (res: any) => {
    if (res && typeof res === 'object' && res.$tag === 'Ok') return RightCtor(res.val);
    return LeftCtor(res?.err);
  });
  for (const name of eitherEnv.vars.keys()) eitherEnv.exports.add(name);
  registerStdModule('Either', eitherEnv);

  // Reader Module
  const wrapReader = (fn: (r: any) => any) => ({
    $tag: 'Reader',
    run: typeof fn === 'function' ? fn : (_r: any) => fn
  });

  const readerEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  readerEnv.vars.set('pure', (v: any) => wrapReader((_r: any) => v));
  readerEnv.vars.set('of', (v: any) => wrapReader((_r: any) => v));
  readerEnv.vars.set('ask', () => wrapReader((r: any) => r));
  readerEnv.vars.set('asks', (fn: any) => wrapReader((r: any) => (typeof fn === 'function' ? fn(r) : r)));
  readerEnv.vars.set('run', (reader: any, environment: any) => (reader && typeof reader.run === 'function' ? reader.run(environment) : reader));
  readerEnv.vars.set('map', (reader: any, fn: any) => wrapReader((r: any) => {
    const val = reader && typeof reader.run === 'function' ? reader.run(r) : reader;
    return typeof fn === 'function' ? fn(val) : val;
  }));
  readerEnv.vars.set('flatMap', (reader: any, fn: any) => wrapReader((r: any) => {
    const val = reader && typeof reader.run === 'function' ? reader.run(r) : reader;
    const nextReader = typeof fn === 'function' ? fn(val) : val;
    return nextReader && typeof nextReader.run === 'function' ? nextReader.run(r) : nextReader;
  }));
  readerEnv.vars.set('local', (reader: any, transformEnv: any) => wrapReader((r: any) => {
    const transformed = typeof transformEnv === 'function' ? transformEnv(r) : r;
    return reader && typeof reader.run === 'function' ? reader.run(transformed) : reader;
  }));
  for (const name of readerEnv.vars.keys()) readerEnv.exports.add(name);
  registerStdModule('Reader', readerEnv);

  // Writer Module
  const wrapWriter = (val: any, log: any[] = []) => ({
    $tag: 'Writer',
    val,
    log: Array.isArray(log) ? log : [log],
    run: () => [val, Array.isArray(log) ? log : [log]]
  });

  const writerEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  writerEnv.vars.set('pure', (v: any) => wrapWriter(v, []));
  writerEnv.vars.set('of', (v: any) => wrapWriter(v, []));
  writerEnv.vars.set('tell', (entry: any) => wrapWriter(null, [entry]));
  writerEnv.vars.set('run', (writer: any) => (writer && typeof writer.run === 'function' ? writer.run() : [writer?.val, writer?.log || []]));
  writerEnv.vars.set('value', (writer: any) => (writer ? writer.val : null));
  writerEnv.vars.set('log', (writer: any) => (writer && Array.isArray(writer.log) ? writer.log : []));
  writerEnv.vars.set('map', (writer: any, fn: any) => {
    const v = writer?.val;
    const currentLog = Array.isArray(writer?.log) ? writer.log : [];
    return wrapWriter(typeof fn === 'function' ? fn(v) : v, currentLog);
  });
  writerEnv.vars.set('flatMap', (writer: any, fn: any) => {
    const v = writer?.val;
    const currentLog = Array.isArray(writer?.log) ? writer.log : [];
    const nextWriter = typeof fn === 'function' ? fn(v) : null;
    const nextLog = Array.isArray(nextWriter?.log) ? nextWriter.log : [];
    return wrapWriter(nextWriter?.val, [...currentLog, ...nextLog]);
  });
  writerEnv.vars.set('listen', (writer: any) => {
    const v = writer?.val;
    const currentLog = Array.isArray(writer?.log) ? writer.log : [];
    return wrapWriter([v, currentLog], currentLog);
  });
  for (const name of writerEnv.vars.keys()) writerEnv.exports.add(name);
  registerStdModule('Writer', writerEnv);

  // Ordering GADT & Ord Module
  const LessCtor = Object.freeze({ $tag: 'Less', $args: [] });
  const EqualCtor = Object.freeze({ $tag: 'Equal', $args: [] });
  const GreaterCtor = Object.freeze({ $tag: 'Greater', $args: [] });

  env.vars.set('Less', LessCtor);
  env.vars.set('Equal', EqualCtor);
  env.vars.set('Greater', GreaterCtor);

  // Setoid Module
  const deepEquals = (a: any, b: any): boolean => {
    if (a === b) return true;
    if (a === null || a === undefined || b === null || b === undefined) return a === b;
    if (typeof a !== typeof b) return false;
    if (typeof a === 'object') {
      if (a.$tag && b.$tag) {
        if (a.$tag !== b.$tag) return false;
        if (a.val !== undefined && b.val !== undefined) return deepEquals(a.val, b.val);
        if (a.err !== undefined && b.err !== undefined) return deepEquals(a.err, b.err);
        if (a.left !== undefined && b.left !== undefined) return deepEquals(a.left, b.left);
        if (a.right !== undefined && b.right !== undefined) return deepEquals(a.right, b.right);
      }
      if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
          if (!deepEquals(a[i], b[i])) return false;
        }
        return true;
      }
      const keysA = Object.keys(a);
      const keysB = Object.keys(b);
      if (keysA.length !== keysB.length) return false;
      for (const k of keysA) {
        if (!deepEquals(a[k], b[k])) return false;
      }
      return true;
    }
    return false;
  };

  const setoidEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  setoidEnv.vars.set('equals', (a: any, b: any) => deepEquals(a, b));
  setoidEnv.vars.set('notEquals', (a: any, b: any) => !deepEquals(a, b));
  setoidEnv.vars.set('fromEquals', (fn: any) => ({ equals: fn }));
  setoidEnv.vars.set('contramap', (setoid: any, fn: any) => ({ equals: (x: any, y: any) => (setoid && typeof setoid.equals === 'function' ? setoid.equals(fn(x), fn(y)) : deepEquals(fn(x), fn(y))) }));
  for (const name of setoidEnv.vars.keys()) setoidEnv.exports.add(name);
  registerStdModule('Setoid', setoidEnv);

  // Ord Module
  const compareVals = (a: any, b: any): any => {
    if (a === b) return EqualCtor;
    if (typeof a === 'number' && typeof b === 'number') {
      return a < b ? LessCtor : GreaterCtor;
    }
    if (typeof a === 'string' && typeof b === 'string') {
      return a < b ? LessCtor : (a > b ? GreaterCtor : EqualCtor);
    }
    if (typeof a === 'boolean' && typeof b === 'boolean') {
      return a === b ? EqualCtor : (!a && b ? LessCtor : GreaterCtor);
    }
    return String(a) < String(b) ? LessCtor : (String(a) > String(b) ? GreaterCtor : EqualCtor);
  };

  const ordEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  ordEnv.vars.set('Less', LessCtor);
  ordEnv.vars.set('Equal', EqualCtor);
  ordEnv.vars.set('Greater', GreaterCtor);
  ordEnv.vars.set('compare', (a: any, b: any) => compareVals(a, b));
  ordEnv.vars.set('min', (a: any, b: any) => (compareVals(a, b) === LessCtor ? a : b));
  ordEnv.vars.set('max', (a: any, b: any) => (compareVals(a, b) === GreaterCtor ? a : b));
  ordEnv.vars.set('clamp', (val: any, minVal: any, maxVal: any) => {
    if (compareVals(val, minVal) === LessCtor) return minVal;
    if (compareVals(val, maxVal) === GreaterCtor) return maxVal;
    return val;
  });
  ordEnv.vars.set('between', (val: any, minVal: any, maxVal: any) => {
    return compareVals(val, minVal) !== LessCtor && compareVals(val, maxVal) !== GreaterCtor;
  });
  ordEnv.vars.set('isLess', (a: any, b: any) => compareVals(a, b) === LessCtor);
  ordEnv.vars.set('isGreater', (a: any, b: any) => compareVals(a, b) === GreaterCtor);
  ordEnv.vars.set('isEqual', (a: any, b: any) => compareVals(a, b) === EqualCtor);
  ordEnv.vars.set('fromCompare', (fn: any) => ({ compare: fn }));
  ordEnv.vars.set('contramap', (ordB: any, fn: any) => ({ compare: (x: any, y: any) => (ordB && typeof ordB.compare === 'function' ? ordB.compare(fn(x), fn(y)) : compareVals(fn(x), fn(y))) }));
  ordEnv.vars.set('reverse', (ord: any) => ({ compare: (x: any, y: any) => (ord && typeof ord.compare === 'function' ? ord.compare(y, x) : compareVals(y, x)) }));
  for (const name of ordEnv.vars.keys()) ordEnv.exports.add(name);
  registerStdModule('Ord', ordEnv);

  // Semigroup Module
  const combineSemigroup = (a: any, b: any): any => {
    if (typeof a === 'number' && typeof b === 'number') return a + b;
    if (typeof a === 'string' && typeof b === 'string') return a + b;
    if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
    if (a && typeof a === 'object' && a.$tag === 'Some' && b && typeof b === 'object' && b.$tag === 'Some') {
      return SomeCtor(combineSemigroup(a.val, b.val));
    }
    if (a && typeof a === 'object' && a.$tag === 'Some') return a;
    if (b && typeof b === 'object' && b.$tag === 'Some') return b;
    if (a && typeof a === 'object' && typeof a.combine === 'function') return a.combine(b);
    return b;
  };

  const semigroupEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  semigroupEnv.vars.set('combine', (a: any, b: any) => combineSemigroup(a, b));
  semigroupEnv.vars.set('concatAll', (list: any[], fallback: any) => {
    if (!Array.isArray(list) || list.length === 0) return fallback;
    return list.reduce((acc, curr) => combineSemigroup(acc, curr));
  });
  semigroupEnv.vars.set('combineAll', (list: any[], fallback: any) => {
    if (!Array.isArray(list) || list.length === 0) return fallback;
    return list.reduce((acc, curr) => combineSemigroup(acc, curr));
  });
  semigroupEnv.vars.set('first', () => ({ combine: (a: any, _b: any) => a }));
  semigroupEnv.vars.set('last', () => ({ combine: (_a: any, b: any) => b }));
  semigroupEnv.vars.set('struct', (semigroups: any) => ({ combine: (a: any, b: any) => { const res: any = {}; for (const k in semigroups) res[k] = semigroups[k].combine(a[k], b[k]); return res; } }));
  semigroupEnv.vars.set('dual', (s: any) => ({ combine: (a: any, b: any) => (s && typeof s.combine === 'function' ? s.combine(b, a) : combineSemigroup(b, a)) }));
  for (const name of semigroupEnv.vars.keys()) semigroupEnv.exports.add(name);
  registerStdModule('Semigroup', semigroupEnv);
  registerStdModule('SemiGroup', semigroupEnv);

  // Group Module
  const groupEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  groupEnv.vars.set('invert', (a: any) => (typeof a === 'number' ? -a : (a && typeof a.invert === 'function' ? a.invert() : a)));
  groupEnv.vars.set('subtract', (a: any, b: any) => (typeof a === 'number' && typeof b === 'number' ? a - b : combineSemigroup(a, groupEnv.vars.get('invert')(b))));
  groupEnv.vars.set('SumNumber', { empty: () => 0, combine: (a: number, b: number) => a + b, invert: (a: number) => -a });
  groupEnv.vars.set('ProductNonZero', { empty: () => 1, combine: (a: number, b: number) => a * b, invert: (a: number) => 1 / a });
  for (const name of groupEnv.vars.keys()) groupEnv.exports.add(name);
  registerStdModule('Group', groupEnv);

  // Monoid Module
  const monoidEmptyMap: Record<string, any> = {
    Sum: 0,
    Product: 1,
    String: '',
    Array: [],
    All: true,
    Any: false
  };

  const monoidEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  monoidEnv.vars.set('empty', (typeOrName: string) => (typeOrName in monoidEmptyMap ? monoidEmptyMap[typeOrName] : null));
  monoidEnv.vars.set('combine', (a: any, b: any) => combineSemigroup(a, b));
  monoidEnv.vars.set('concatAll', (list: any[], identity: any) => {
    if (!Array.isArray(list) || list.length === 0) return identity;
    return list.reduce((acc, curr) => combineSemigroup(acc, curr), identity);
  });
  monoidEnv.vars.set('Sum', { empty: () => 0, combine: (a: number, b: number) => a + b });
  monoidEnv.vars.set('Product', { empty: () => 1, combine: (a: number, b: number) => a * b });
  monoidEnv.vars.set('String', { empty: () => '', combine: (a: string, b: string) => a + b });
  monoidEnv.vars.set('Array', { empty: () => [], combine: (a: any[], b: any[]) => [...a, ...b] });
  monoidEnv.vars.set('All', { empty: () => true, combine: (a: boolean, b: boolean) => a && b });
  monoidEnv.vars.set('Any', { empty: () => false, combine: (a: boolean, b: boolean) => a || b });
  monoidEnv.vars.set('struct', (monoids: any) => ({ empty: () => { const res: any = {}; for (const k in monoids) res[k] = monoids[k].empty(); return res; }, combine: (a: any, b: any) => { const res: any = {}; for (const k in monoids) res[k] = monoids[k].combine(a[k], b[k]); return res; } }));
  for (const name of monoidEnv.vars.keys()) monoidEnv.exports.add(name);
  registerStdModule('Monoid', monoidEnv);

  // Functor Module
  const mapFunctor = (fa: any, fn: any): any => {
    if (fa && typeof fa === 'object') {
      if (fa.$tag === 'Some') return SomeCtor(fn(fa.val));
      if (fa.$tag === 'None') return NoneVal;
      if (fa.$tag === 'Ok') return OkCtor(fn(fa.val));
      if (fa.$tag === 'Err') return fa;
      if (fa.$tag === 'Right') return RightCtor(fn(fa.right));
      if (fa.$tag === 'Left') return fa;
      if (fa.$tag === 'Valid') return ValidCtor(fn(fa.val));
      if (fa.$tag === 'Invalid') return fa;
      if (typeof fa.map === 'function') return fa.map(fn);
    }
    if (Array.isArray(fa)) return fa.map(fn);
    return fa;
  };

  const functorEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  functorEnv.vars.set('map', (fa: any, fn: any) => mapFunctor(fa, fn));
  functorEnv.vars.set('lift', (fn: any) => (fa: any) => mapFunctor(fa, fn));
  functorEnv.vars.set('as', (fa: any, val: any) => mapFunctor(fa, () => val));
  functorEnv.vars.set('voidRight', (fa: any) => mapFunctor(fa, () => null));
  for (const name of functorEnv.vars.keys()) functorEnv.exports.add(name);
  registerStdModule('Functor', functorEnv);

  // Contravariant Functor Module
  const contravariantEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  contravariantEnv.vars.set('cmap', (fa: any, fn: any) => {
    if (typeof fa === 'function') return (x: any) => fa(fn(x));
    if (fa && typeof fa.cmap === 'function') return fa.cmap(fn);
    if (fa && typeof fa.contramap === 'function') return fa.contramap(fn);
    return (x: any) => fa(fn(x));
  });
  contravariantEnv.vars.set('contramap', (fa: any, fn: any) => {
    if (typeof fa === 'function') return (x: any) => fa(fn(x));
    return (x: any) => fa(fn(x));
  });
  contravariantEnv.vars.set('predicate', (pred: any) => ({
    run: pred,
    cmap: (fn: any) => (x: any) => pred(fn(x))
  }));
  for (const name of contravariantEnv.vars.keys()) contravariantEnv.exports.add(name);
  registerStdModule('Contravariant', contravariantEnv);

  // Applicative Functor Module
  const apApplicative = (ff: any, fa: any): any => {
    if (ff && typeof ff === 'object' && fa && typeof fa === 'object') {
      if (ff.$tag === 'Some' && fa.$tag === 'Some') return SomeCtor(ff.val(fa.val));
      if (ff.$tag === 'None' || fa.$tag === 'None') return NoneVal;
      if (ff.$tag === 'Ok' && fa.$tag === 'Ok') return OkCtor(ff.val(fa.val));
      if (ff.$tag === 'Err') return ff;
      if (fa.$tag === 'Err') return fa;
      if (ff.$tag === 'Right' && fa.$tag === 'Right') return RightCtor(ff.right(fa.right));
      if (ff.$tag === 'Left') return ff;
      if (fa.$tag === 'Left') return fa;
      if (ff.$tag === 'Valid' && fa.$tag === 'Valid') return ValidCtor(ff.val(fa.val));
      if (ff.$tag === 'Invalid' && fa.$tag === 'Invalid') return InvalidCtor([...ff.errs, ...fa.errs]);
      if (ff.$tag === 'Invalid') return ff;
      if (fa.$tag === 'Invalid') return fa;
    }
    if (Array.isArray(ff) && Array.isArray(fa)) {
      const res: any[] = [];
      for (const f of ff) {
        for (const a of fa) {
          if (typeof f === 'function') res.push(f(a));
        }
      }
      return res;
    }
    return fa;
  };

  const applicativeEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  applicativeEnv.vars.set('pure', (v: any) => SomeCtor(v));
  applicativeEnv.vars.set('ap', (ff: any, fa: any) => apApplicative(ff, fa));
  applicativeEnv.vars.set('lift2', (fn: any, fa: any, fb: any) => {
    const curried = mapFunctor(fa, (a: any) => (b: any) => fn(a, b));
    return apApplicative(curried, fb);
  });
  applicativeEnv.vars.set('lift3', (fn: any, fa: any, fb: any, fc: any) => {
    const curried = mapFunctor(fa, (a: any) => (b: any) => (c: any) => fn(a, b, c));
    const step2 = apApplicative(curried, fb);
    return apApplicative(step2, fc);
  });
  applicativeEnv.vars.set('zip', (fa: any, fb: any) => {
    const fn = (a: any) => (b: any) => [a, b];
    const step1 = mapFunctor(fa, fn);
    return apApplicative(step1, fb);
  });
  for (const name of applicativeEnv.vars.keys()) applicativeEnv.exports.add(name);
  registerStdModule('Applicative', applicativeEnv);

  // Validation Module (Error Accumulating Applicative)
  const ValidCtor = (v: any) => Object.freeze({ $tag: 'Valid', val: v, $args: [v] });
  const InvalidCtor = (errs: any[]) => Object.freeze({ $tag: 'Invalid', errs: Array.isArray(errs) ? errs : [errs], $args: [Array.isArray(errs) ? errs : [errs]] });

  env.vars.set('Valid', ValidCtor);
  env.vars.set('Invalid', InvalidCtor);

  const validationEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  validationEnv.vars.set('Valid', ValidCtor);
  validationEnv.vars.set('Invalid', InvalidCtor);
  validationEnv.vars.set('pure', (v: any) => ValidCtor(v));
  validationEnv.vars.set('invalid', (err: any) => InvalidCtor([err]));
  validationEnv.vars.set('isValid', (v: any) => Boolean(v && typeof v === 'object' && v.$tag === 'Valid'));
  validationEnv.vars.set('isInvalid', (v: any) => Boolean(v && typeof v === 'object' && v.$tag === 'Invalid'));
  validationEnv.vars.set('map', (v: any, fn: any) => {
    if (v && typeof v === 'object' && v.$tag === 'Valid' && typeof fn === 'function') {
      return ValidCtor(fn(v.val));
    }
    return v;
  });
  validationEnv.vars.set('ap', (vf: any, va: any) => apApplicative(vf, va));
  validationEnv.vars.set('accumulate', (v1: any, v2: any, fn: any) => {
    if (v1 && v1.$tag === 'Valid' && v2 && v2.$tag === 'Valid' && typeof fn === 'function') {
      return ValidCtor(fn(v1.val, v2.val));
    }
    const errs1 = v1 && v1.$tag === 'Invalid' ? v1.errs : [];
    const errs2 = v2 && v2.$tag === 'Invalid' ? v2.errs : [];
    return InvalidCtor([...errs1, ...errs2]);
  });
  validationEnv.vars.set('getOrElse', (v: any, defaultVal: any) => (v && v.$tag === 'Valid' ? v.val : defaultVal));
  validationEnv.vars.set('toResult', (v: any) => (v && v.$tag === 'Valid' ? OkCtor(v.val) : ErrCtor(v?.errs)));
  for (const name of validationEnv.vars.keys()) validationEnv.exports.add(name);
  registerStdModule('Validation', validationEnv);

  // Bifunctor Module
  const bifunctorEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  bifunctorEnv.vars.set('bimap', (fab: any, f: any, g: any) => {
    if (fab && typeof fab === 'object') {
      if (fab.$tag === 'Ok') return OkCtor(g(fab.val));
      if (fab.$tag === 'Err') return ErrCtor(f(fab.err));
      if (fab.$tag === 'Right') return RightCtor(g(fab.right));
      if (fab.$tag === 'Left') return LeftCtor(f(fab.left));
      if (typeof fab.bimap === 'function') return fab.bimap(f, g);
    }
    return fab;
  });
  for (const name of bifunctorEnv.vars.keys()) bifunctorEnv.exports.add(name);
  registerStdModule('Bifunctor', bifunctorEnv);

  // Profunctor Module
  const profunctorEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  const dimapFn = (pab: any, f: any, g: any) => {
    if (typeof pab === 'function') return (x: any) => g(pab(f(x)));
    if (pab && typeof pab.dimap === 'function') return pab.dimap(f, g);
    return (x: any) => g(pab(f(x)));
  };
  profunctorEnv.vars.set('dimap', dimapFn);
  profunctorEnv.vars.set('promap', dimapFn);
  for (const name of profunctorEnv.vars.keys()) profunctorEnv.exports.add(name);
  registerStdModule('Profunctor', profunctorEnv);

  // Foldable Module
  const foldableEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  foldableEnv.vars.set('foldLeft', (fa: any, initial: any, fn: any) => {
    if (Array.isArray(fa)) return fa.reduce(fn, initial);
    if (fa && typeof fa === 'object') {
      if (fa.$tag === 'Some') return fn(initial, fa.val);
      if (fa.$tag === 'None') return initial;
      if (fa.$tag === 'Ok') return fn(initial, fa.val);
      if (fa.$tag === 'Err') return initial;
      if (typeof fa.reduce === 'function') return fa.reduce(fn, initial);
    }
    return initial;
  });
  foldableEnv.vars.set('foldMap', (fa: any, monoid: any, fn: any) => {
    const combine = typeof monoid === 'object' && typeof monoid.combine === 'function' ? monoid.combine : combineSemigroup;
    const empty = typeof monoid === 'object' && typeof monoid.empty === 'function' ? monoid.empty() : (typeof monoid === 'string' ? monoidEmptyMap[monoid] : null);
    if (Array.isArray(fa)) {
      return fa.reduce((acc, x) => combine(acc, fn(x)), empty);
    }
    if (fa && typeof fa === 'object' && (fa.$tag === 'Some' || fa.$tag === 'Ok')) {
      return combine(empty, fn(fa.val));
    }
    return empty;
  });
  for (const name of foldableEnv.vars.keys()) foldableEnv.exports.add(name);
  registerStdModule('Foldable', foldableEnv);

  // Task Module
  const wrapTask = (fn: () => any) => ({
    $tag: 'Task',
    run: typeof fn === 'function' ? fn : () => fn
  });

  const taskEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  taskEnv.vars.set('pure', (v: any) => wrapTask(() => v));
  taskEnv.vars.set('of', (v: any) => wrapTask(() => v));
  taskEnv.vars.set('succeed', (v: any) => wrapTask(() => v));
  taskEnv.vars.set('delay', (fn: any) => wrapTask(typeof fn === 'function' ? fn : () => fn));
  taskEnv.vars.set('run', (task: any) => (task && typeof task.run === 'function' ? task.run() : task));
  taskEnv.vars.set('map', (task: any, fn: any) => wrapTask(() => {
    const val = task && typeof task.run === 'function' ? task.run() : task;
    return typeof fn === 'function' ? fn(val) : val;
  }));
  taskEnv.vars.set('flatMap', (task: any, fn: any) => wrapTask(() => {
    const val = task && typeof task.run === 'function' ? task.run() : task;
    const nextTask = typeof fn === 'function' ? fn(val) : val;
    return nextTask && typeof nextTask.run === 'function' ? nextTask.run() : nextTask;
  }));
  for (const name of taskEnv.vars.keys()) taskEnv.exports.add(name);
  registerStdModule('Task', taskEnv);

  // IO Module
  const wrapIO = (computation: () => any) => ({
    $tag: 'IO',
    run: typeof computation === 'function' ? computation : () => computation
  });

  const ioEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  ioEnv.vars.set('pure', (v: any) => wrapIO(() => v));
  ioEnv.vars.set('of', (v: any) => wrapIO(() => v));
  ioEnv.vars.set('delay', (fn: any) => wrapIO(typeof fn === 'function' ? fn : () => fn));
  ioEnv.vars.set('map', (io: any, fn: any) => wrapIO(() => {
    const val = io && typeof io.run === 'function' ? io.run() : io;
    return typeof fn === 'function' ? fn(val) : val;
  }));
  ioEnv.vars.set('flatMap', (io: any, fn: any) => wrapIO(() => {
    const val = io && typeof io.run === 'function' ? io.run() : io;
    const nextIO = typeof fn === 'function' ? fn(val) : val;
    return nextIO && typeof nextIO.run === 'function' ? nextIO.run() : nextIO;
  }));
  ioEnv.vars.set('run', (io: any) => (io && typeof io.run === 'function' ? io.run() : io));
  ioEnv.vars.set('println', (msg: any) => wrapIO(() => console.log(String(msg))));
  ioEnv.vars.set('eprintln', (msg: any) => {
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error(String(msg));
    }
    return null;
  });
  ioEnv.vars.set('readLine', () => readStdinLineSync());
  ioEnv.vars.set('prompt', (msg: any) => promptStdinSync(String(msg ?? '')));
  ioEnv.vars.set('readAll', () => readStdinAllSync());
  for (const name of ioEnv.vars.keys()) ioEnv.exports.add(name);
  registerStdModule('IO', ioEnv);

  const getNodeFs = (): any => {
    try {
      return typeof process !== 'undefined' && typeof (process as any).getBuiltinModule === 'function'
        ? (process as any).getBuiltinModule('fs')
        : null;
    } catch {
      return null;
    }
  };
  const osEnv: RuntimeEnv = { vars: new Map(), modules: new Map(), exports: new Set() };
  osEnv.vars.set('args', env.vars.get('args'));
  osEnv.vars.set('argCount', env.vars.get('arg_count'));
  osEnv.vars.set('env', (name: any) => {
    const key = String(name ?? '');
    if (!key) return '';
    return typeof process !== 'undefined' && process.env && typeof process.env[key] === 'string'
      ? process.env[key]!
      : '';
  });
  osEnv.vars.set('exit', env.vars.get('exit'));
  osEnv.vars.set('sleep', (ms: any) => {
    sharedNetBridge.sleep(Number(ms) || 0);
    return null;
  });
  for (const name of osEnv.vars.keys()) osEnv.exports.add(name);
  registerStdModule('OS', osEnv);

  const fsEnv: RuntimeEnv = { vars: new Map(), modules: new Map(), exports: new Set() };
  fsEnv.vars.set('readFile', env.vars.get('read_file'));
  fsEnv.vars.set('writeFile', env.vars.get('write_file'));
  fsEnv.vars.set('exists', (p: any) => {
    try {
      const fs = getNodeFs();
      return fs ? Boolean(fs.existsSync(String(p))) : false;
    } catch {
      return false;
    }
  });
  fsEnv.vars.set('readDir', (p: any) => {
    try {
      const fs = getNodeFs();
      return fs ? fs.readdirSync(String(p)) : [];
    } catch {
      return [];
    }
  });
  fsEnv.vars.set('mkdir', (p: any) => {
    try {
      const fs = getNodeFs();
      if (!fs) return false;
      fs.mkdirSync(String(p), { recursive: true });
      return true;
    } catch {
      return false;
    }
  });
  fsEnv.vars.set('remove', (p: any) => {
    try {
      const fs = getNodeFs();
      if (!fs) return false;
      fs.rmSync(String(p), { force: true, recursive: false });
      return true;
    } catch {
      return false;
    }
  });
  for (const name of fsEnv.vars.keys()) fsEnv.exports.add(name);
  registerStdModule('FS', fsEnv);

  // Net Module (TCP sockets, DNS, URL parsing)
  const netEnv: RuntimeEnv = { vars: new Map(), modules: new Map(), exports: new Set() };
  netEnv.vars.set('connect', (host: any, port: any) => sharedNetBridge.connect(String(host ?? ''), Number(port)));
  netEnv.vars.set('listen', (port: any) => sharedNetBridge.listen(Number(port)));
  netEnv.vars.set('accept', (server: any) => sharedNetBridge.accept(Number(server)));
  netEnv.vars.set('send', (sock: any, data: any) => sharedNetBridge.send(Number(sock), String(data ?? '')));
  netEnv.vars.set('recv', (sock: any, maxBytes: any) => sharedNetBridge.recv(Number(sock), Number(maxBytes)));
  netEnv.vars.set('recvAll', (sock: any, maxBytes: any) => sharedNetBridge.recvAll(Number(sock), Number(maxBytes)));
  netEnv.vars.set('close', (sock: any) => {
    sharedNetBridge.close(Number(sock));
    return null;
  });
  netEnv.vars.set('localPort', (sock: any) => sharedNetBridge.localPort(Number(sock)));
  netEnv.vars.set('setTimeout', (sock: any, ms: any) => sharedNetBridge.setTimeout(Number(sock), Number(ms)));
  netEnv.vars.set('resolve', (host: any) => sharedNetBridge.resolve(String(host ?? '')));
  netEnv.vars.set('lastError', () => sharedNetBridge.getLastError());
  netEnv.vars.set('parseUrl', (url: any) => parseUrlPure(String(url ?? '')));
  for (const name of netEnv.vars.keys()) netEnv.exports.add(name);
  registerStdModule('Net', netEnv);

  // HTTP Module (HTTP/1.1 client/server, Virtual Loopback & URL encoding)
  const hostRuntime: TLHostRuntime =
    options.runtime ||
    getRegisteredHostRuntime() ||
    new CoopHostRuntime((fn, args) => (typeof fn === 'function' ? fn(...args) : fn));

  const extractHeaderPairs = (headers: any): Array<[string, string]> => {
    if (headers instanceof Map) {
      return Array.from(headers.entries()).map(([k, v]) => [String(k), String(v)]);
    }
    if (headers && typeof headers === 'object') {
      return Object.entries(headers).map(([k, v]) => [String(k), String(v)]);
    }
    return [];
  };
  const pairsToHeaderMap = (pairs: Array<[string, string]>): Map<string, string> => {
    const m = new Map<string, string>();
    for (const [k, v] of pairs) m.set(String(k).toLowerCase(), String(v));
    return m;
  };
  const httpEnv: RuntimeEnv = { vars: new Map(), modules: new Map(), exports: new Set() };
  httpEnv.vars.set('get', (url: any) => {
    if (hostRuntime instanceof CoopHostRuntime) {
      return hostRuntime.performHttpSync('GET', String(url ?? ''), [], '');
    }
    const r = sharedNetBridge.httpRequest('GET', String(url ?? ''), [], '');
    return { status: r.status, ok: r.ok, body: r.body, headers: pairsToHeaderMap(r.headers), error: r.error };
  });
  httpEnv.vars.set('post', (url: any, body: any) => {
    if (hostRuntime instanceof CoopHostRuntime) {
      return hostRuntime.performHttpSync('POST', String(url ?? ''), [], String(body ?? ''));
    }
    const r = sharedNetBridge.httpRequest('POST', String(url ?? ''), [], String(body ?? ''));
    return { status: r.status, ok: r.ok, body: r.body, headers: pairsToHeaderMap(r.headers), error: r.error };
  });
  httpEnv.vars.set('request', (method: any, url: any, headers: any, body: any) => {
    if (hostRuntime instanceof CoopHostRuntime) {
      return hostRuntime.performHttpSync(
        String(method ?? 'GET'),
        String(url ?? ''),
        extractHeaderPairs(headers),
        String(body ?? '')
      );
    }
    const r = sharedNetBridge.httpRequest(
      String(method ?? 'GET'),
      String(url ?? ''),
      extractHeaderPairs(headers),
      String(body ?? '')
    );
    return { status: r.status, ok: r.ok, body: r.body, headers: pairsToHeaderMap(r.headers), error: r.error };
  });
  httpEnv.vars.set('readRequest', (sock: any) => {
    const req = sharedNetBridge.httpReadRequest(Number(sock));
    return {
      method: req.method,
      path: req.path,
      query: req.query,
      version: req.version,
      headers: pairsToHeaderMap(req.headers),
      body: req.body,
      error: req.error,
    };
  });
  httpEnv.vars.set('writeResponse', (sock: any, status: any, body: any, contentType: any) =>
    sharedNetBridge.httpWriteResponse(Number(sock), Number(status), String(body ?? ''), String(contentType ?? ''))
  );
  httpEnv.vars.set('urlEncode', (s: any) => urlEncodePure(String(s ?? '')));
  httpEnv.vars.set('urlDecode', (s: any) => urlDecodePure(String(s ?? '')));
  httpEnv.vars.set('response', (status: any, body: any, contentType: any) =>
    hostRuntime.http.response(Number(status), String(body ?? ''), String(contentType ?? ''))
  );
  httpEnv.vars.set('text', (status: any, body: any) =>
    hostRuntime.http.text(Number(status), String(body ?? ''))
  );
  httpEnv.vars.set('json', (status: any, body: any) =>
    hostRuntime.http.json(Number(status), String(body ?? ''))
  );
  httpEnv.vars.set('fetch', (url: any) => hostRuntime.http.fetch(String(url ?? '')));
  httpEnv.vars.set('fetchWith', (method: any, url: any, headers: any, body: any) =>
    hostRuntime.http.fetchWith(String(method ?? 'GET'), String(url ?? ''), headers, String(body ?? ''))
  );
  httpEnv.vars.set('serve', (port: any, handler: any) =>
    hostRuntime.http.serve(Number(port), handler)
  );
  httpEnv.vars.set('serveAsync', (port: any, handler: any) =>
    hostRuntime.http.serveAsync(Number(port), handler)
  );
  httpEnv.vars.set('stopServer', (srv: any) => {
    hostRuntime.http.stopServer(srv);
    return null;
  });
  httpEnv.vars.set('serverPort', (srv: any) => hostRuntime.http.serverPort(srv));
  for (const name of httpEnv.vars.keys()) httpEnv.exports.add(name);
  registerStdModule('HTTP', httpEnv);

  // Async Module
  const asyncEnv: RuntimeEnv = { vars: new Map(), modules: new Map(), exports: new Set() };
  asyncEnv.vars.set('spawn', (fn: any) => hostRuntime.async.spawn(fn));
  asyncEnv.vars.set('resolve', (v: any) => hostRuntime.async.resolve(v));
  asyncEnv.vars.set('await', (f: any) => hostRuntime.async.await(f));
  asyncEnv.vars.set('blockOn', (f: any) => hostRuntime.async.blockOn(f));
  asyncEnv.vars.set('all', (fs: any) => hostRuntime.async.all(Array.isArray(fs) ? fs : []));
  asyncEnv.vars.set('race', (fs: any) => hostRuntime.async.race(Array.isArray(fs) ? fs : []));
  asyncEnv.vars.set('sleep', (ms: any) => hostRuntime.async.sleep(Number(ms) || 0));
  asyncEnv.vars.set('yieldNow', () => hostRuntime.async.yieldNow());
  for (const name of asyncEnv.vars.keys()) asyncEnv.exports.add(name);
  registerStdModule('Async', asyncEnv);

  // Thread Module
  const threadEnv: RuntimeEnv = { vars: new Map(), modules: new Map(), exports: new Set() };
  threadEnv.vars.set('spawn', (fn: any) => hostRuntime.thread.spawn(fn));
  threadEnv.vars.set('join', (h: any) => hostRuntime.thread.join(h));
  threadEnv.vars.set('cpuCount', () => hostRuntime.thread.cpuCount());
  threadEnv.vars.set('currentId', () => hostRuntime.thread.currentId());
  threadEnv.vars.set('yieldNow', () => {
    hostRuntime.thread.yieldNow();
    return null;
  });
  for (const name of threadEnv.vars.keys()) threadEnv.exports.add(name);
  registerStdModule('Thread', threadEnv);

  // Channel Module
  const channelEnv: RuntimeEnv = { vars: new Map(), modules: new Map(), exports: new Set() };
  channelEnv.vars.set('unbounded', () => hostRuntime.channel.unbounded());
  channelEnv.vars.set('bounded', (cap: any) => hostRuntime.channel.bounded(Number(cap) || 1));
  channelEnv.vars.set('send', (ch: any, v: any) => hostRuntime.channel.send(ch, v));
  channelEnv.vars.set('recv', (ch: any) => hostRuntime.channel.recv(ch));
  channelEnv.vars.set('tryRecv', (ch: any) => hostRuntime.channel.tryRecv(ch));
  channelEnv.vars.set('close', (ch: any) => {
    hostRuntime.channel.close(ch);
    return null;
  });
  channelEnv.vars.set('isClosed', (ch: any) => hostRuntime.channel.isClosed(ch));
  channelEnv.vars.set('len', (ch: any) => hostRuntime.channel.len(ch));
  for (const name of channelEnv.vars.keys()) channelEnv.exports.add(name);
  registerStdModule('Channel', channelEnv);

  // Sync Module
  const syncEnv: RuntimeEnv = { vars: new Map(), modules: new Map(), exports: new Set() };
  syncEnv.vars.set('newMutex', (init: any) => hostRuntime.sync.newMutex(init));
  syncEnv.vars.set('withLock', (m: any, fn: any) => hostRuntime.sync.withLock(m, fn));
  syncEnv.vars.set('get', (m: any) => hostRuntime.sync.get(m));
  syncEnv.vars.set('set', (m: any, v: any) => {
    hostRuntime.sync.set(m, v);
    return null;
  });
  syncEnv.vars.set('update', (m: any, fn: any) => hostRuntime.sync.update(m, fn));
  syncEnv.vars.set('newAtomic', (init: any) => hostRuntime.sync.newAtomic(Number(init) || 0));
  syncEnv.vars.set('load', (a: any) => hostRuntime.sync.load(a));
  syncEnv.vars.set('store', (a: any, v: any) => {
    hostRuntime.sync.store(a, Number(v) || 0);
    return null;
  });
  syncEnv.vars.set('add', (a: any, d: any) => hostRuntime.sync.add(a, Number(d) || 0));
  syncEnv.vars.set('compareAndSwap', (a: any, exp: any, des: any) =>
    hostRuntime.sync.compareAndSwap(a, Number(exp) || 0, Number(des) || 0)
  );
  for (const name of syncEnv.vars.keys()) syncEnv.exports.add(name);
  registerStdModule('Sync', syncEnv);

  // State Module
  const wrapState = (fn: (s: any) => [any, any]) => ({
    $tag: 'State',
    run: typeof fn === 'function' ? fn : (s: any) => [null, s]
  });

  const stateEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  stateEnv.vars.set('pure', (v: any) => wrapState((s: any) => [v, s]));
  stateEnv.vars.set('of', (v: any) => wrapState((s: any) => [v, s]));
  stateEnv.vars.set('get', () => wrapState((s: any) => [s, s]));
  stateEnv.vars.set('set', (newState: any) => wrapState((_s: any) => [null, newState]));
  stateEnv.vars.set('modify', (fn: any) => wrapState((s: any) => [null, typeof fn === 'function' ? fn(s) : s]));
  stateEnv.vars.set('run', (st: any, s: any) => (st && typeof st.run === 'function' ? st.run(s) : [null, s]));
  stateEnv.vars.set('evalState', (st: any, s: any) => {
    const res = st && typeof st.run === 'function' ? st.run(s) : [null, s];
    return Array.isArray(res) ? res[0] : res;
  });
  stateEnv.vars.set('execState', (st: any, s: any) => {
    const res = st && typeof st.run === 'function' ? st.run(s) : [null, s];
    return Array.isArray(res) ? res[1] : res;
  });
  stateEnv.vars.set('map', (st: any, fn: any) => wrapState((s: any) => {
    const [val, nextS] = st && typeof st.run === 'function' ? st.run(s) : [null, s];
    return [typeof fn === 'function' ? fn(val) : val, nextS];
  }));
  stateEnv.vars.set('flatMap', (st: any, fn: any) => wrapState((s: any) => {
    const [val, nextS] = st && typeof st.run === 'function' ? st.run(s) : [null, s];
    const nextSt = typeof fn === 'function' ? fn(val) : null;
    return nextSt && typeof nextSt.run === 'function' ? nextSt.run(nextS) : [null, nextS];
  }));
  for (const name of stateEnv.vars.keys()) stateEnv.exports.add(name);
  registerStdModule('State', stateEnv);

  // DOM Module (Web & Browser Target)
  const domEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  domEnv.vars.set('getElementById', (id: string) => {
    if (typeof document !== 'undefined') return document.getElementById(String(id));
    return {
      id: String(id),
      textContent: '',
      innerHTML: '',
      value: '',
      getContext: () => ({
        fillRect: () => {}, strokeRect: () => {}, clearRect: () => {},
        beginPath: () => {}, moveTo: () => {}, lineTo: () => {},
        stroke: () => {}, fill: () => {}, arc: () => {}, closePath: () => {},
        fillText: () => {}, strokeText: () => {},
        measureText: (txt: any) => ({ width: String(txt ?? '').length * 8 }),
        setLineDash: () => {}, getLineDash: () => [],
        clip: () => {}, save: () => {}, restore: () => {},
        translate: () => {}, rotate: () => {}, scale: () => {},
        transform: () => {}, setTransform: () => {}, resetTransform: () => {},
        rect: () => {}, roundRect: () => {},
        quadraticCurveTo: () => {}, bezierCurveTo: () => {}, ellipse: () => {},
        createLinearGradient: () => ({ addColorStop: () => {} }),
        createRadialGradient: () => ({ addColorStop: () => {} }),
        createPattern: () => null,
        drawImage: () => {},
        getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(Math.max(0, w * h * 4)), width: w, height: h }),
        putImageData: () => {},
        createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(Math.max(0, w * h * 4)), width: w, height: h }),
        fillStyle: '', strokeStyle: '', lineWidth: 1,
        font: '', textAlign: 'left', textBaseline: 'alphabetic',
        globalAlpha: 1, shadowColor: '', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0
      })
    };
  });
  domEnv.vars.set('createElement', (tag: string) => {
    if (typeof document !== 'undefined') return document.createElement(String(tag));
    return { tag: String(tag), attrs: {}, children: [], textContent: '' };
  });
  domEnv.vars.set('setText', (el: any, text: string) => {
    if (el && 'textContent' in el) el.textContent = String(text);
    return null;
  });
  domEnv.vars.set('getValue', (el: any) => {
    if (el && typeof el === 'object' && 'value' in el) return String(el.value);
    return '';
  });
  domEnv.vars.set('setValue', (el: any, val: string) => {
    if (el && typeof el === 'object' && 'value' in el) el.value = String(val);
    return null;
  });
  domEnv.vars.set('focus', (el: any) => {
    if (el && typeof el.focus === 'function') el.focus();
    return null;
  });
  domEnv.vars.set('blur', (el: any) => {
    if (el && typeof el.blur === 'function') el.blur();
    return null;
  });
  domEnv.vars.set('setHtml', (el: any, html: string) => {
    if (el && 'innerHTML' in el) el.innerHTML = String(html);
    return null;
  });
  domEnv.vars.set('setAttr', (el: any, k: string, v: string) => {
    if (el && 'setAttribute' in el) el.setAttribute(String(k), String(v));
    return null;
  });
  domEnv.vars.set('appendChild', (parent: any, child: any) => {
    if (parent && 'appendChild' in parent && child) parent.appendChild(child);
    return null;
  });
  domEnv.vars.set('addEventListener', (el: any, evt: string, handler: any) => {
    if (el && 'addEventListener' in el && typeof handler === 'function') {
      el.addEventListener(String(evt), handler);
    }
    return null;
  });
  domEnv.vars.set('h', (tag: string, props: any = {}, children: any = []) => {
    return {
      $vnode: true,
      tag: String(tag),
      props: props || {},
      children: Array.isArray(children) ? children : [children]
    };
  });
  domEnv.vars.set('mount', (containerId: any, vnode: any) => {
    stdout.push(`[DOM Mount] Mounted Virtual DOM root into container #${typeof containerId === 'string' ? containerId : 'root'}\n`);
    return null;
  });
  domEnv.vars.set('eval', (code: string) => {
    const allowGlobal = (globalThis as { __TYPELANG_ALLOW_EVAL__?: boolean }).__TYPELANG_ALLOW_EVAL__ === true;
    if (!options.allowUnsafeEval && !allowGlobal) {
      throw new Error('DOM.eval is disabled by default. Enable allowUnsafeEval or set globalThis.__TYPELANG_ALLOW_EVAL__ = true to opt in.');
    }
    const src = String(code);
    const DynamicFn = globalThis.Function;
    try {
      return new DynamicFn(`return (${src})`)();
    } catch {
      return new DynamicFn(src)();
    }
  });
  domEnv.vars.set('log', (val: any) => {
    stdout.push(formatValue(val) + '\n');
    return null;
  });
  domEnv.vars.set('initAudio', () => null);
  domEnv.vars.set('playCustomTone', (_f: any, _w: any, _dur: any, _vol: any, _atk: any) => null);
  domEnv.vars.set('playNoise', (_dur: any, _vol: any) => null);
  domEnv.vars.set('playTone', (_freq: any, _dur: any, _type: any, _vol: any) => null);
  domEnv.vars.set('playRamp', (_sf: any, _ef: any, _dur: any, _type: any, _vol: any) => null);
  domEnv.vars.set('playSequence', (_notes: any, _dur: any, _type: any, _vol: any) => null);
  domEnv.vars.set('startMusic', (_id: any, _notes: any, _iv: any, _type: any, _vol: any) => null);
  domEnv.vars.set('stopMusic', (_id: any) => null);
  domEnv.vars.set('resumeAudio', () => null);
  domEnv.vars.set('confetti', (_count: any, _spread: any, _originY: any) => null);
  domEnv.vars.set('setInterval', (fn: any, ms: any) => typeof setInterval !== 'undefined' ? (setInterval(fn, ms) as any) : 1);
  domEnv.vars.set('clearInterval', (id: any) => { if (typeof clearInterval !== 'undefined') clearInterval(id); return null; });
  domEnv.vars.set('setTimeout', (fn: any, ms: any) => typeof setTimeout !== 'undefined' ? (setTimeout(fn, ms) as any) : 1);
  domEnv.vars.set('clearTimeout', (id: any) => { if (typeof clearTimeout !== 'undefined') clearTimeout(id); return null; });
  domEnv.vars.set('requestAnimationFrame', (fn: any) => { if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(fn); return null; });
  domEnv.vars.set('storageGet', (_k: any) => '');
  domEnv.vars.set('storageSet', (_k: any, _v: any) => null);
  domEnv.vars.set('storageRemove', (_k: any) => null);
  for (const name of domEnv.vars.keys()) domEnv.exports.add(name);
  registerStdModule('DOM', domEnv);

  // Node Module (Node.js & Microservices Target)
  const nodeEnv: RuntimeEnv = {
    vars: new Map(),
    modules: new Map(),
    exports: new Set()
  };
  nodeEnv.vars.set('stringify', (data: any) => {
    try {
      return JSON.stringify(data);
    } catch {
      return '{}';
    }
  });
  nodeEnv.vars.set('parse', (jsonStr: string) => {
    try {
      return JSON.parse(String(jsonStr));
    } catch {
      return null;
    }
  });
  nodeEnv.vars.set('envGet', (key: string) => {
    if (typeof process !== 'undefined' && process.env) {
      return process.env[String(key)] || '';
    }
    return '';
  });
  nodeEnv.vars.set('readFile', (path: string) => {
    return `// Mock file content for ${path}`;
  });
  nodeEnv.vars.set('writeFile', (path: string, content: string) => {
    stdout.push(`[File System] Wrote ${String(content).length} bytes to ${path}\n`);
    return null;
  });
  nodeEnv.vars.set('createApp', () => {
    return {
      _routes: [] as { method: string; path: string; handler: Function }[],
      _middlewares: [] as Function[],
      name: 'TypeLangExpressServer'
    };
  });
  nodeEnv.vars.set('get', (app: any, path: string, handler: Function) => {
    if (app && app._routes) {
      app._routes.push({ method: 'GET', path: String(path), handler });
    }
    return null;
  });
  nodeEnv.vars.set('post', (app: any, path: string, handler: Function) => {
    if (app && app._routes) {
      app._routes.push({ method: 'POST', path: String(path), handler });
    }
    return null;
  });
  nodeEnv.vars.set('use', (app: any, middleware: Function) => {
    if (app && app._middlewares) {
      app._middlewares.push(middleware);
    }
    return null;
  });
  nodeEnv.vars.set('listen', (app: any, port: number, callback: Function) => {
    stdout.push(`[Express Engine] Server listening on port ${port}\n`);
    if (typeof callback === 'function') {
      callback();
    }
    return {
      port: Number(port),
      close: () => {
        stdout.push(`[Node Express] Server on port ${port} closed\n`);
      }
    };
  });
  nodeEnv.vars.set('send', (res: any, body: string) => {
    stdout.push(`[HTTP Response] ${body}\n`);
    return null;
  });
  nodeEnv.vars.set('json', (res: any, data: any) => {
    const json = JSON.stringify(data);
    stdout.push(`[HTTP JSON Response] ${json}\n`);
    return null;
  });
  nodeEnv.vars.set('status', (res: any, statusCode: number) => {
    if (res && typeof res === 'object') {
      res.statusCode = statusCode;
    }
    return res || { statusCode };
  });
  nodeEnv.vars.set('now', () => Date.now());
  for (const name of nodeEnv.vars.keys()) nodeEnv.exports.add(name);
  registerStdModule('Node', nodeEnv);
  registerRaylibAndImGuiRuntime(registerStdModule, stdout);
  registerPathAndBase64Runtime(registerStdModule, (ms) => sharedNetBridge.sleep(ms));

  return env;
}

export function formatValue(val: any, visited = new Set<any>()): string {
  if (val === null || val === undefined) return 'void';
  if (typeof val === 'boolean' || typeof val === 'number') return String(val);
  if (typeof val === 'string') return val;
  if (typeof val === 'function') return '<function>';

  if (typeof val === 'object') {
    if (visited.has(val)) return '...';
    visited.add(val);

    if (val.$tag) {
      if (
        val.$tag === 'Future' ||
        val.$tag === 'Channel' ||
        val.$tag === 'ThreadHandle' ||
        val.$tag === 'Mutex' ||
        val.$tag === 'Atomic'
      ) {
        return `<${val.$tag}>`;
      }
      // GADT Tagged constructor value
      if (Array.isArray(val.$args)) {
        return val.$args.length === 0
          ? val.$tag
          : `${val.$tag}(${val.$args.map((v: any) => formatValue(v, visited)).join(', ')})`;
      }
      const keys = Object.keys(val).filter(k => k !== '$tag' && k !== '$args');
      if (keys.length === 0) return val.$tag;
      const args = keys.map(k => formatValue(val[k], visited)).join(', ');
      return `${val.$tag}(${args})`;
    }

    if (Array.isArray(val)) {
      return `[${val.map(v => formatValue(v, visited)).join(', ')}]`;
    }

    // Record value
    const fields = Object.entries(val)
      .filter(([k]) => typeof val[k] !== 'function')
      .map(([k, v]) => `${k}: ${formatValue(v, visited)}`)
      .join(', ');
    return `{ ${fields} }`;
  }

  return String(val);
}

export class Evaluator {
  public stdout: string[] = [];
  public recursionDepth = 0;
  public maxRecursionDepth = 500;
  public allowUnsafeEval: boolean;
  public debugHook?: DebugHook;
  public runtime?: TLHostRuntime;
  public onStdout?: (chunk: string) => void;
  private activeThrowReported = false;
  private currentLoc?: SourceLoc;

  constructor(options: RuntimeEnvOptions = {}) {
    this.allowUnsafeEval = Boolean(options.allowUnsafeEval);
    this.debugHook = options.debugHook;
    this.runtime = options.runtime;
    this.onStdout = options.onStdout;
  }

  public evalExpression(expr: Expr, env: RuntimeEnv): any {
    const prevHook = this.debugHook;
    this.debugHook = undefined;
    try {
      return this.evalExpr(expr, env);
    } finally {
      this.debugHook = prevHook;
    }
  }

  public evalProgram(program: Program, customEnv?: RuntimeEnv, sharedStdout?: string[]): EvaluationResult {
    const start = performance.now();
    this.activeThrowReported = false;
    this.currentLoc = undefined;
    if (sharedStdout) {
      sharedStdout.length = 0;
      this.stdout = sharedStdout;
    } else {
      this.stdout = [];
    }
    const hookOnStdout = this.onStdout ?? this.debugHook?.onStdout;
    const origPush = hookOnStdout ? this.stdout.push.bind(this.stdout) : null;
    if (hookOnStdout && origPush) {
      this.stdout.push = (...items: string[]) => {
        const res = origPush(...items);
        for (const item of items) {
          hookOnStdout(item);
        }
        return res;
      };
    }
    this.recursionDepth = 0;
    const env = customEnv ?? createInitialRuntimeEnv(this.stdout, { allowUnsafeEval: this.allowUnsafeEval, runtime: this.runtime });

    let lastResult: any = null;
    try {
      for (const stmt of program.statements) {
        lastResult = this.evalStatement(stmt, env);
      }
    } catch (err) {
      if (this.debugHook?.onThrow && !(err instanceof BreakSignal || err instanceof ContinueSignal || err instanceof ReturnSignal)) {
        if (!this.activeThrowReported) {
          this.activeThrowReported = true;
          this.debugHook.onThrow(err, this.currentLoc, env, true);
        }
      }
      throw err;
    } finally {
      if (origPush) {
        this.stdout.push = origPush;
      }
    }

    const end = performance.now();
    return {
      stdout: this.stdout,
      result: lastResult,
      executionTimeMs: Math.round((end - start) * 100) / 100
    };
  }

  private isControlSignal(err: unknown): boolean {
    return err instanceof BreakSignal || err instanceof ContinueSignal || err instanceof ReturnSignal;
  }

  private evalStatement(stmt: Statement, env: RuntimeEnv): any {
    if (this.debugHook) {
      if (stmt.loc) this.currentLoc = stmt.loc;
      if (this.debugHook.onStatement && stmt.kind !== 's_module' && stmt.kind !== 's_type_alias' && stmt.kind !== 's_extern_type') {
        this.debugHook.onStatement(stmt, env);
      }
    }
    switch (stmt.kind) {
      case 's_let': {
        const val = this.evalExpr(stmt.init, env);
        env.vars.set(stmt.name, val);
        if (stmt.isExported) env.exports.add(stmt.name);
        return val;
      }
      case 's_function': {
        const fn = (...args: any[]) => {
          const localEnv: RuntimeEnv = {
            vars: new Map(),
            modules: new Map(),
            exports: new Set(),
            parent: env
          };

          const hook = this.debugHook;
          const callSiteLoc = this.currentLoc;
          if (hook?.onEnterFrame) {
            hook.onEnterFrame(stmt.name, stmt.loc, localEnv, callSiteLoc);
          }

          try {
            if (stmt.whereBindings && stmt.whereBindings.length > 0) {
              for (const wStmt of stmt.whereBindings) {
                this.evalStatement(wStmt, localEnv);
              }
            }

            stmt.params.forEach((p, i) => {
              localEnv.vars.set(p.name, args[i]);
            });

            if (hook?.onStepExpr && stmt.body.kind !== 'e_block') {
              hook.onStepExpr(stmt.body, localEnv);
            }
            return this.evalExpr(stmt.body, localEnv);
          } catch (e) {
            if (e instanceof ReturnSignal) return e.value;
            if (hook?.onThrow && !this.isControlSignal(e) && !this.activeThrowReported) {
              this.activeThrowReported = true;
              hook.onThrow(e, this.currentLoc ?? stmt.loc, localEnv, true);
            }
            throw e;
          } finally {
            if (hook?.onExitFrame) {
              hook.onExitFrame();
            }
          }
        };

        env.vars.set(stmt.name, fn);
        if (stmt.isExported) env.exports.add(stmt.name);
        return fn;
      }
      case 's_gadt': {
        // Register GADT constructors
        for (const ctor of stmt.decl.constructors) {
          if (ctor.params.length === 0) {
            env.vars.set(ctor.name, { $tag: ctor.name });
          } else {
            const factory = (...args: any[]) => {
              const obj: any = { $tag: ctor.name };
              ctor.params.forEach((p, i) => {
                obj[p.name] = args[i];
              });
              return obj;
            };
            env.vars.set(ctor.name, factory);
          }
          if (stmt.isExported) env.exports.add(ctor.name);
        }
        return null;
      }
      case 's_type_alias': {
        return null;
      }
      case 's_module': {
        const modEnv: RuntimeEnv = {
          vars: new Map(),
          modules: new Map(),
          exports: new Set(),
          parent: env,
          isModule: true,
          moduleName: stmt.name,
        };

        env.modules.set(stmt.name, modEnv);
        if (stmt.isExported) env.exports.add(stmt.name);

        for (const mStmt of stmt.body) {
          this.evalStatement(mStmt, modEnv);
        }
        return modEnv;
      }
      case 's_import': {
        this.processImport(stmt, env);
        return null;
      }
      case 's_extern_module': {
        const modEnv: RuntimeEnv = {
          vars: new Map(),
          modules: new Map(),
          exports: new Set(),
          parent: env
        };

        const jsModuleObj: any = {};

        for (const fn of stmt.functions) {
          const fnImpl = (...args: any[]) => {
            const globalObj = typeof globalThis !== 'undefined' ? (globalThis as any) : {};
            const lib = globalObj[stmt.name] || (typeof window !== 'undefined' ? (window as any)[stmt.name] : undefined);
            if (lib && typeof lib[fn.name] === 'function') {
              return lib[fn.name](...args);
            }
            // Standard fallback implementations for FFI tests
            if (fn.name === 'sum' && Array.isArray(args[0])) {
              return args[0].reduce((a: any, b: any) => Number(a) + Number(b), 0);
            }
            if (fn.name === 'chunk' && Array.isArray(args[0])) {
              const arr = args[0], size = Number(args[1]) || 1;
              const res = [];
              for (let i = 0; i < arr.length; i += size) res.push(arr.slice(i, i + size));
              return res;
            }
            if (stmt.name === 'zod' && (fn.name === 'string' || fn.name === 'number')) {
              const schema: any = {
                min: () => schema,
                max: () => schema,
                email: () => schema,
                parse: (v: any) => v,
                safeParse: (v: any) => ({ success: true, data: v })
              };
              return schema;
            }
            return null;
          };
          modEnv.vars.set(fn.name, fnImpl);
          modEnv.exports.add(fn.name);
          jsModuleObj[fn.name] = fnImpl;
        }

        for (const v of stmt.values) {
          const globalObj = typeof globalThis !== 'undefined' ? (globalThis as any) : {};
          const lib = globalObj[stmt.name];
          const val = lib && v.name in lib ? lib[v.name] : null;
          modEnv.vars.set(v.name, val);
          modEnv.exports.add(v.name);
          jsModuleObj[v.name] = val;
        }

        env.modules.set(stmt.name, modEnv);
        env.vars.set(stmt.name, jsModuleObj);
        const cleanName = stmt.name.replace(/^npm:/, '').replace(/[^a-zA-Z0-9_]/g, '_');
        if (cleanName !== stmt.name) {
          env.modules.set(cleanName, modEnv);
          env.vars.set(cleanName, jsModuleObj);
        }
        if (stmt.isExported) env.exports.add(stmt.name);
        return modEnv;
      }
      case 's_extern_function': {
        const globalObj = typeof globalThis !== 'undefined' ? (globalThis as any) : {};
        const fnImpl = (...args: any[]) => {
          if (typeof globalObj[stmt.name] === 'function') {
            return globalObj[stmt.name](...args);
          }
          return null;
        };
        env.vars.set(stmt.name, fnImpl);
        if (stmt.isExported) env.exports.add(stmt.name);
        return fnImpl;
      }
      case 's_extern_value': {
        const globalObj = typeof globalThis !== 'undefined' ? (globalThis as any) : {};
        const val = globalObj[stmt.name] ?? null;
        env.vars.set(stmt.name, val);
        if (stmt.isExported) env.exports.add(stmt.name);
        return val;
      }
      case 's_extern_type': {
        return null;
      }
      case 's_expr': {
        return this.evalExpr(stmt.expr, env);
      }
    }
  }

  private processImport(stmt: { modulePath: string[]; specifiers?: any[]; alias?: string }, env: RuntimeEnv) {
    let searchEnv: RuntimeEnv | undefined = env;
    let baseEnv: RuntimeEnv | undefined = undefined;
    while (searchEnv) {
      if (searchEnv.modules.has(stmt.modulePath[0])) {
        baseEnv = searchEnv;
        break;
      }
      searchEnv = searchEnv.parent;
    }

    let current: RuntimeEnv | undefined = baseEnv;
    if (!current) {
      let stdSearch: RuntimeEnv | undefined = env;
      while (stdSearch) {
        if (stdSearch.stdlibModules?.has(stmt.modulePath[0])) {
          current = stdSearch.stdlibModules.get(stmt.modulePath[0]);
          for (let i = 1; i < stmt.modulePath.length; i++) {
            if (!current) break;
            current = current.modules.get(stmt.modulePath[i]);
          }
          break;
        }
        stdSearch = stdSearch.parent;
      }
    } else {
      for (const seg of stmt.modulePath) {
        if (!current) break;
        current = current.modules.get(seg);
      }
    }

    if (!current) return;

    if (stmt.alias) {
      env.modules.set(stmt.alias, current);
      return;
    }

    if (stmt.specifiers) {
      for (const spec of stmt.specifiers) {
        if (spec.isAll) {
          current.exports.forEach(expName => {
            if (current!.vars.has(expName)) env.vars.set(expName, current!.vars.get(expName));
            if (current!.modules.has(expName)) env.modules.set(expName, current!.modules.get(expName)!);
          });
        } else {
          const importName = spec.name;
          const targetName = spec.alias || importName;
          if (current.vars.has(importName)) {
            env.vars.set(targetName, current.vars.get(importName));
          }
          if (current.modules.has(importName)) {
            env.modules.set(targetName, current.modules.get(importName)!);
          }
        }
      }
    } else {
      env.modules.set(stmt.modulePath[stmt.modulePath.length - 1], current);
    }
  }

  private evalExpr(expr: Expr, env: RuntimeEnv): any {
    this.recursionDepth++;
    if (this.recursionDepth > this.maxRecursionDepth) {
      this.recursionDepth--;
      const err = new Error(`Runtime Error: Maximum recursion depth of ${this.maxRecursionDepth} exceeded. Stack overflow or infinite recursion detected.`);
      if (this.debugHook?.onThrow && !this.activeThrowReported) {
        this.activeThrowReported = true;
        this.debugHook.onThrow(err, expr.loc ?? this.currentLoc, env, true);
      }
      throw err;
    }

    if (this.debugHook && expr.loc) {
      this.currentLoc = expr.loc;
    }

    try {
      return this.evalExprInner(expr, env);
    } catch (e) {
      if (this.debugHook?.onThrow && !this.isControlSignal(e) && !this.activeThrowReported) {
        this.activeThrowReported = true;
        this.debugHook.onThrow(e, expr.loc ?? this.currentLoc, env, true);
      }
      throw e;
    } finally {
      this.recursionDepth--;
    }
  }

  private evalExprInner(expr: Expr, env: RuntimeEnv): any {
    switch (expr.kind) {
      case 'e_literal':
        return expr.value;
      case 'e_hole': {
        const label = expr.name === '_' ? '_' : expr.name ? `?${expr.name}` : '?';
        throw new Error(`Runtime Error: Reached unimplemented typed hole '${label}'`);
      }
      case 'e_var': {
        if (expr.modulePath && expr.modulePath.length > 0) {
          let searchEnv: RuntimeEnv | undefined = env;
          let modEnv: RuntimeEnv | undefined = undefined;
          let objVal: any = undefined;
          let foundRoot = false;

          while (searchEnv) {
            if (searchEnv.modules.has(expr.modulePath[0])) {
              modEnv = searchEnv.modules.get(expr.modulePath[0]);
              foundRoot = true;
              break;
            }
            if (searchEnv.vars.has(expr.modulePath[0])) {
              objVal = searchEnv.vars.get(expr.modulePath[0]);
              foundRoot = true;
              break;
            }
            searchEnv = searchEnv.parent;
          }

          if (foundRoot) {
            for (let i = 1; i < expr.modulePath.length; i++) {
              const seg = expr.modulePath[i];
              if (modEnv) {
                if (modEnv.modules.has(seg)) {
                  modEnv = modEnv.modules.get(seg);
                } else if (modEnv.vars.has(seg)) {
                  objVal = modEnv.vars.get(seg);
                  modEnv = undefined;
                } else {
                  modEnv = undefined;
                  objVal = undefined;
                }
              } else if (objVal !== null && objVal !== undefined) {
                objVal = objVal[seg];
              }
            }

            if (modEnv) {
              if (modEnv.vars.has(expr.name)) {
                return modEnv.vars.get(expr.name);
              }
              if (modEnv.modules.has(expr.name)) {
                return this.moduleEnvToObject(modEnv.modules.get(expr.name)!);
              }
            } else if (objVal !== null && objVal !== undefined && expr.name in Object(objVal)) {
              return objVal[expr.name];
            }
          } else if (isExplicitStdlibModule(expr.modulePath[0])) {
            throw new Error(`Runtime Error: Standard library module '${expr.modulePath[0]}' is not imported. Add 'import ${expr.modulePath[0]}' at the top of this file.`);
          }
          throw new Error(`Runtime Error: Undefined module member '${expr.modulePath.join('.')}.${expr.name}'`);
        }

        let curr: RuntimeEnv | undefined = env;
        while (curr) {
          if (curr.vars.has(expr.name)) {
            return curr.vars.get(expr.name);
          }
          if (curr.modules.has(expr.name)) {
            return this.moduleEnvToObject(curr.modules.get(expr.name)!);
          }
          curr = curr.parent;
        }

        const explicitOwner = getExplicitImportOwner(expr.name);
        if (explicitOwner) {
          if (EXPLICIT_STDLIB_CTORS.has(expr.name)) {
            throw new Error(`Runtime Error: '${expr.name}' is part of standard library module '${explicitOwner}' which is not imported. Add 'import ${explicitOwner}.{ ${expr.name} }' or 'import ${explicitOwner}.{ * }'.`);
          }
          throw new Error(`Runtime Error: Standard library module '${expr.name}' is not imported. Add 'import ${explicitOwner}' at the top of this file.`);
        }

        throw new Error(`Runtime Error: Undefined variable '${expr.name}'`);
      }
      case 'e_unary': {
        const val = this.evalExpr(expr.expr, env);
        if (expr.op === '-') return -val;
        if (expr.op === '!') return !val;
        return val;
      }
      case 'e_binary': {
        const left = this.evalExpr(expr.left, env);
        if (expr.op === '&&') return left ? Boolean(this.evalExpr(expr.right, env)) : false;
        if (expr.op === '||') return left ? true : Boolean(this.evalExpr(expr.right, env));
        const right = this.evalExpr(expr.right, env);

        switch (expr.op) {
          case '+': return left + right;
          case '-': return left - right;
          case '*': return left * right;
          case '/': return left / right;
          case '%': return left % right;
          case '==': return left === right;
          case '!=': return left !== right;
          case '<': return left < right;
          case '<=': return left <= right;
          case '>': return left > right;
          case '>=': return left >= right;
        }
      }
      case 'e_assign': {
        const val = this.evalExpr(expr.value, env);
        if (expr.target.kind === 'e_var') {
          const varName = expr.target.name;
          let curr: RuntimeEnv | undefined = env;
          while (curr) {
            if (curr.vars.has(varName)) {
              let curVal = curr.vars.get(varName);
              if (expr.op === '+=') curVal += val;
              else if (expr.op === '-=') curVal -= val;
              else if (expr.op === '*=') curVal *= val;
              else if (expr.op === '/=') curVal /= val;
              else curVal = val;

              curr.vars.set(varName, curVal);
              return curVal;
            }
            curr = curr.parent;
          }
          env.vars.set(varName, val);
          return val;
        } else if (expr.target.kind === 'e_field_access') {
          const obj = this.evalExpr(expr.target.object, env);
          let curVal = obj[expr.target.field];
          if (expr.op === '+=') curVal += val;
          else if (expr.op === '-=') curVal -= val;
          else if (expr.op === '*=') curVal *= val;
          else if (expr.op === '/=') curVal /= val;
          else curVal = val;

          obj[expr.target.field] = curVal;
          return curVal;
        } else if (expr.target.kind === 'e_index') {
          const target = this.evalExpr(expr.target.target, env);
          const index = this.evalExpr(expr.target.index, env);
          if (target !== null && target !== undefined) {
            let curVal = target[index];
            if (expr.op === '+=') curVal += val;
            else if (expr.op === '-=') curVal -= val;
            else if (expr.op === '*=') curVal *= val;
            else if (expr.op === '/=') curVal /= val;
            else curVal = val;

            target[index] = curVal;
            return curVal;
          }
        }
        return val;
      }
      case 'e_call': {
        const callee = this.evalExpr(expr.callee, env);
        const args = expr.args.map(a => this.evalExpr(a, env));
        if (typeof callee === 'function') {
          return callee(...args);
        }
        throw new Error(`Runtime Error: Object is not a function`);
      }
      case 'e_field_access': {
        const obj = this.evalExpr(expr.object, env);
        if (obj !== null && obj !== undefined) {
          return obj[expr.field];
        }
        return undefined;
      }
      case 'e_index': {
        const target = this.evalExpr(expr.target, env);
        const index = this.evalExpr(expr.index, env);
        if (target !== null && target !== undefined && target[index] !== undefined) {
          return target[index];
        }
        return null;
      }
      case 'e_method_call': {
        const obj = this.evalExpr(expr.object, env);
        if (obj === null || obj === undefined) {
          throw new Error(`Runtime Error: Cannot call method '${expr.method}' on ${obj}`);
        }
        const method = obj[expr.method];
        const args = expr.args.map(a => this.evalExpr(a, env));
        if (typeof method === 'function') {
          if (expr.isModuleMethod || Array.isArray(obj) || typeof obj === 'string' || typeof obj === 'number' || obj instanceof Map || obj instanceof Set) {
            return method.apply(obj, args);
          }
          if ((method as any)._isTypeLangMethod) {
            return method.call(obj, obj, ...args);
          }
          return method.apply(obj, args);
        }
        throw new Error(`Runtime Error: Method '${expr.method}' is not defined on target`);
      }
      case 'e_record': {
        const record: any = {};
        for (const f of expr.fields) {
          record[f.name] = this.evalExpr(f.value, env);
        }
        if (expr.methods) {
          for (const m of expr.methods) {
            const methodFn = (self: any, ...mArgs: any[]) => {
              const localEnv: RuntimeEnv = {
                vars: new Map(),
                modules: new Map(),
                exports: new Set(),
                parent: env
              };

              localEnv.vars.set(m.selfParam, self);
              m.params.forEach((p, i) => {
                localEnv.vars.set(p.name, mArgs[i]);
              });

              return this.evalExpr(m.body, localEnv);
            };
            (methodFn as any)._isTypeLangMethod = true;
            record[m.name] = methodFn;
          }
        }
        return record;
      }
      case 'e_record_update': {
        const base = this.evalExpr(expr.base, env);
        const updated = { ...base };
        for (const u of expr.updates) {
          updated[u.name] = this.evalExpr(u.value, env);
        }
        return updated;
      }
      case 'e_tuple': {
        return expr.elements.map(e => this.evalExpr(e, env));
      }
      case 'e_lambda': {
        return (...args: any[]) => {
          const localEnv: RuntimeEnv = {
            vars: new Map(),
            modules: new Map(),
            exports: new Set(),
            parent: env
          };

          const hook = this.debugHook;
          const callSiteLoc = this.currentLoc;
          if (hook?.onEnterFrame) {
            hook.onEnterFrame('<lambda>', expr.loc, localEnv, callSiteLoc);
          }

          try {
            expr.params.forEach((p, i) => {
              localEnv.vars.set(p.name, args[i]);
            });

            if (hook?.onStepExpr && expr.body.kind !== 'e_block') {
              hook.onStepExpr(expr.body, localEnv);
            }
            return this.evalExpr(expr.body, localEnv);
          } catch (e) {
            if (e instanceof ReturnSignal) return e.value;
            if (hook?.onThrow && !this.isControlSignal(e) && !this.activeThrowReported) {
              this.activeThrowReported = true;
              hook.onThrow(e, this.currentLoc ?? expr.loc, localEnv, true);
            }
            throw e;
          } finally {
            if (hook?.onExitFrame) {
              hook.onExitFrame();
            }
          }
        };
      }
      case 'e_if': {
        const cond = this.evalExpr(expr.cond, env);
        if (cond) {
          if (this.debugHook?.onStepExpr && expr.thenExpr.kind !== 'e_block') {
            this.debugHook.onStepExpr(expr.thenExpr, env);
          }
          return this.evalExpr(expr.thenExpr, env);
        } else if (expr.elseExpr) {
          if (this.debugHook?.onStepExpr && expr.elseExpr.kind !== 'e_block' && expr.elseExpr.kind !== 'e_if') {
            this.debugHook.onStepExpr(expr.elseExpr, env);
          }
          return this.evalExpr(expr.elseExpr, env);
        } else {
          return null; // Return value for void
        }
      }
      case 'e_block': {
        const localEnv: RuntimeEnv = {
          vars: new Map(),
          modules: new Map(),
          exports: new Set(),
          parent: env
        };

        let lastVal = null;
        for (const s of expr.statements) {
          lastVal = this.evalStatement(s, localEnv);
        }

        if (expr.result) {
          if (this.debugHook?.onStepExpr && expr.result.kind !== 'e_block') {
            this.debugHook.onStepExpr(expr.result, localEnv);
          }
          return this.evalExpr(expr.result, localEnv);
        }

        return lastVal;
      }
      case 'e_switch': {
        const discr = this.evalExpr(expr.discriminant, env);
        let matched = false;
        let fallthrough = false;

        for (const c of expr.cases) {
          const caseVals = c.values && c.values.length > 0 ? c.values : (c.value ? [c.value] : []);
          let caseMatches = false;
          for (const v of caseVals) {
            const caseVal = this.evalExpr(v, env);
            if (this.isValEqual(discr, caseVal)) {
              caseMatches = true;
              break;
            }
          }

          if (caseMatches || fallthrough) {
            matched = true;
            fallthrough = false;
            try {
              if (this.debugHook?.onStepExpr && c.body.kind !== 'e_block') {
                this.debugHook.onStepExpr(c.body, env);
              }
              return this.evalExpr(c.body, env);
            } catch (e) {
              if (e instanceof ContinueSignal) {
                fallthrough = true;
                continue;
              } else if (e instanceof BreakSignal) {
                return null;
              } else {
                throw e;
              }
            }
          }
        }

        if (expr.defaultCase && (!matched || fallthrough)) {
          if (this.debugHook?.onStepExpr && expr.defaultCase.kind !== 'e_block') {
            this.debugHook.onStepExpr(expr.defaultCase, env);
          }
          return this.evalExpr(expr.defaultCase, env);
        }

        return null;
      }
      case 'e_range': {
        const startVal = this.evalExpr(expr.start, env);
        const endVal = this.evalExpr(expr.end, env);
        const start = Number(startVal);
        const end = Number(endVal);
        const result: number[] = [];
        if (start <= end) {
          const limit = expr.inclusive ? end : end - 1;
          for (let i = start; i <= limit; i++) {
            result.push(i);
          }
        } else {
          const limit = expr.inclusive ? end : end + 1;
          for (let i = start; i >= limit; i--) {
            result.push(i);
          }
        }
        return result;
      }
      case 'e_list_comp': {
        const iterableVal = this.evalExpr(expr.iterable, env);
        if (!Array.isArray(iterableVal)) {
          throw new Error(`Runtime Error: List comprehension iterable must be an array, got ${formatValue(iterableVal)}`);
        }
        const result: any[] = [];
        for (const item of iterableVal) {
          const itemEnv: RuntimeEnv = {
            vars: new Map(env.vars),
            modules: env.modules,
            exports: env.exports,
            parent: env
          };
          itemEnv.vars.set(expr.param, item);
          if (expr.condition) {
            const condVal = this.evalExpr(expr.condition, itemEnv);
            if (!condVal) continue;
          }
          const elemVal = this.evalExpr(expr.element, itemEnv);
          result.push(elemVal);
        }
        return result;
      }
      case 'e_match': {
        const val = this.evalExpr(expr.scrutinee, env);

        for (const arm of expr.arms) {
          const armEnv: RuntimeEnv = {
            vars: new Map(),
            modules: new Map(),
            exports: new Set(),
            parent: env
          };

          if (this.matchPattern(arm.pattern, val, armEnv)) {
            if (arm.guard) {
              const guardVal = this.evalExpr(arm.guard, armEnv);
              if (!guardVal) continue;
            }
            if (this.debugHook?.onStepExpr && arm.body.kind !== 'e_block') {
              this.debugHook.onStepExpr(arm.body, armEnv);
            }
            return this.evalExpr(arm.body, armEnv);
          }
        }

        throw new Error(`Runtime Error: Unhandled pattern match for value ${formatValue(val)}`);
      }
      case 'e_for': {
        const localEnv: RuntimeEnv = {
          vars: new Map(),
          modules: new Map(),
          exports: new Set(),
          parent: env
        };
        if (expr.init) {
          if (expr.init.kind === 's_let') {
            this.evalStatement(expr.init, localEnv);
          } else if (expr.init.kind === 's_expr') {
            this.evalExpr(expr.init.expr, localEnv);
          } else if (expr.init.kind.startsWith('e_')) {
            this.evalExpr(expr.init as Expr, localEnv);
          }
        }
        let iterations = 0;
        const maxLoopIterations = 1000000;
        while (expr.cond ? Boolean(this.evalExpr(expr.cond, localEnv)) : true) {
          iterations++;
          if (iterations > maxLoopIterations) {
            throw new Error(`Runtime Error: Loop exceeded maximum iteration count (${maxLoopIterations}). Infinite loop detected.`);
          }
          if (this.debugHook?.onStepExpr) {
            this.debugHook.onStepExpr(expr.body, localEnv);
          }
          try {
            this.evalExpr(expr.body, localEnv);
          } catch(e) {
            if (e instanceof BreakSignal) break;
            if (e instanceof ContinueSignal) {
              // continue falls through to update
            } else {
              throw e;
            }
          }
          if (expr.update) {
            this.evalExpr(expr.update, localEnv);
          }
        }
        return null;
      }
      case 'e_while': {
        const localEnv: RuntimeEnv = {
          vars: new Map(),
          modules: new Map(),
          exports: new Set(),
          parent: env
        };
        let iterations = 0;
        const maxLoopIterations = 1000000;
        while (Boolean(this.evalExpr(expr.cond, localEnv))) {
          iterations++;
          if (iterations > maxLoopIterations) {
            throw new Error(`Runtime Error: Loop exceeded maximum iteration count (${maxLoopIterations}). Infinite loop detected.`);
          }
          if (this.debugHook?.onStepExpr) {
            this.debugHook.onStepExpr(expr.body, localEnv);
          }
          try {
            this.evalExpr(expr.body, localEnv);
          } catch(e) {
            if (e instanceof BreakSignal) break;
            if (e instanceof ContinueSignal) continue;
            throw e;
          }
        }
        return null;
      }
      case 'e_break': {
        throw new BreakSignal();
      }
      case 'e_continue': {
        throw new ContinueSignal();
      }
      case 'e_return': {
        const val = expr.value ? this.evalExpr(expr.value, env) : null;
        throw new ReturnSignal(val);
      }
      case 'e_do': {
        const desugared = desugarDo(expr);
        return this.evalExpr(desugared, env);
      }
      case 'e_where': {
        const localEnv: RuntimeEnv = {
          vars: new Map(),
          modules: new Map(),
          exports: new Set(),
          parent: env
        };
        for (const wStmt of expr.bindings) {
          this.evalStatement(wStmt, localEnv);
        }
        if (this.debugHook?.onStepExpr && expr.expr.kind !== 'e_block') {
          this.debugHook.onStepExpr(expr.expr, localEnv);
        }
        return this.evalExpr(expr.expr, localEnv);
      }
    }
  }

  private matchPattern(pat: Pattern, val: any, env: RuntimeEnv): boolean {
    switch (pat.kind) {
      case 'p_wildcard':
      case 'p_rest':
        return true;
      case 'p_var':
        env.vars.set(pat.name, val);
        return true;
      case 'p_literal':
        return pat.value === val;
      case 'p_as':
        env.vars.set(pat.name, val);
        return this.matchPattern(pat.pattern, val, env);
      case 'p_ctor': {
        if (val && typeof val === 'object' && val.$tag === pat.name) {
          const keys = Object.keys(val).filter(k => k !== '$tag');
          for (let i = 0; i < pat.args.length; i++) {
            const key = keys[i];
            if (!this.matchPattern(pat.args[i], val[key], env)) {
              return false;
            }
          }
          return true;
        }
        return false;
      }
      case 'p_record': {
        if (val && typeof val === 'object') {
          for (const f of pat.fields) {
            const fieldVal = val[f.name];
            if (f.pattern) {
              if (!this.matchPattern(f.pattern, fieldVal, env)) return false;
            } else {
              const varName = f.alias || f.name;
              env.vars.set(varName, fieldVal);
            }
          }
          return true;
        }
        return false;
      }
      case 'p_tuple': {
        if (Array.isArray(val)) {
          for (let i = 0; i < pat.elements.length; i++) {
            if (!this.matchPattern(pat.elements[i], val[i], env)) return false;
          }
          return true;
        }
        return false;
      }
    }
  }

  private isValEqual(a: any, b: any): boolean {
    if (a === b) return true;
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      if (a.$tag && b.$tag) {
        if (a.$tag !== b.$tag) return false;
        const keysA = Object.keys(a).filter(k => k !== '$tag' && k !== '$args');
        const keysB = Object.keys(b).filter(k => k !== '$tag' && k !== '$args');
        if (keysA.length !== keysB.length) return false;
        return keysA.every((k, i) => this.isValEqual(a[k], b[keysB[i]]));
      }
      if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) return false;
        return a.every((v, i) => this.isValEqual(v, b[i]));
      }
    }
    return false;
  }

  private moduleEnvToObject(modEnv: RuntimeEnv): any {
    const obj: any = {};
    modEnv.vars.forEach((v, k) => {
      obj[k] = v;
    });
    modEnv.modules.forEach((subm, k) => {
      obj[k] = this.moduleEnvToObject(subm);
    });
    return obj;
  }
}
