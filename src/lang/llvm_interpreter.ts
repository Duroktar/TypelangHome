/**
 * In-Browser LLVM IR SSA Execution Engine & Interpreter
 *
 * Implements client-side compilation and execution for LLVM IR textual code (.ll),
 * providing SSA basic block traversal, phi resolution, alloca/heap memory slots,
 * GADT struct manipulation, closures, arrays, records, and full stdlib runtime emulation.
 */

import { sharedNetBridge, parseUrlPure, urlEncodePure, urlDecodePure } from './net_bridge';
import {
  CoopHostRuntime,
  TLHostRuntime,
  getRegisteredHostRuntime,
  extractHeaderPairs,
  readStdinLineSync,
  promptStdinSync,
  readStdinAllSync,
} from './runtime_adapter';
import {
  pathJoin,
  pathJoinAll,
  pathNormalize,
  pathDirname,
  pathBasename,
  pathExtname,
  pathStem,
  pathWithExt,
  pathIsAbsolute,
  pathSplit,
  base64Encode,
  base64Decode,
  base64EncodeUrl,
  base64DecodeUrl,
  base64IsValid,
  urlParse,
  urlFormat,
  urlEncode,
  urlDecode,
  urlParseQueryPairs,
  urlBuildQueryFromEntries,
  urlGetParam,
  urlHasParam,
  urlIsValid,
  timeNow,
  timeNowSeconds,
  timeFromParts,
  timeYear,
  timeMonth,
  timeDay,
  timeHours,
  timeMinutes,
  timeSeconds,
  timeWeekday,
  timeFormatIso,
  timeParseIso,
  timeAddSeconds,
  timeAddMinutes,
  timeAddHours,
  timeAddDays,
  timeDiffMs,
} from './extra_stdlib';

export interface LLVMExecuteOptions {
  args?: string[];
  files?: Record<string, string>;
  onReadFile?: (path: string) => string | undefined;
  onWriteFile?: (path: string, content: string) => void;
  onStdout?: (chunk: string) => void;
  stdin?: string;
  onReadLine?: () => string | undefined;
  runtime?: TLHostRuntime;
}

export interface LLVMExecutionResult {
  stdout: string[];
  stderr?: string[];
  files?: Record<string, string>;
  exitCode: number;
  executionTimeMs: number;
  error?: string;
}

class LLVMExitSignal {
  constructor(public readonly code: number, public readonly message?: string) {}
}

interface LLVMFunctionDef {
  name: string;
  retType: string;
  isInternal: boolean;
  params: { type: string; name: string }[];
  blocks: Map<string, string[]>;
  blockOrder: string[];
}

interface StackFrame {
  functionName: string;
  locals: Map<string, any>;
  allocas: Map<string, any>;
}

export class LLVMInterpreter {
  private globals: Map<string, any> = new Map();
  private stringConstants: Map<string, string> = new Map();
  private functions: Map<string, LLVMFunctionDef> = new Map();
  private heap: Map<number, any> = new Map();
  private nextHeapPtr = 1000;
  private stdout: string[] = [];
  private stderr: string[] = [];
  private currentStdoutBuffer: string = '';
  private pendingCtorHint: string | null = null;
  private runtimeArgs: string[] = [];
  private virtualFiles: Map<string, string> = new Map();
  private onReadFile?: (path: string) => string | undefined;
  private onWriteFile?: (path: string, content: string) => void;
  private onStdout?: (chunk: string) => void;
  private virtualStdin: string | null = null;
  private onReadLine?: () => string | undefined;
  private hostRuntime!: TLHostRuntime;
  private gfxWidth = 800;
  private gfxHeight = 450;
  private gfxReady = false;
  private imguiTheme = 'indigo';

  constructor() {}

  private buildLLVMRecord(fields: Record<string, any>): any {
    const recPtr = this.nextHeapPtr++;
    const slotKeys = Object.keys(fields);
    const rec = {
      _ptr: recPtr,
      _isRecord: true,
      _rec: fields,
      _slots: slotKeys.map(k => fields[k]),
      _slotKeys: slotKeys,
    };
    this.heap.set(recPtr, rec);
    return rec;
  }

  private buildLLVMHttpResponse(r: { status: number; ok: boolean; body: string; headers: Map<string, string>; error: string }): any {
    const mapPtr = this.nextHeapPtr++;
    const hMap = new Map<string, any>();
    if (r.headers instanceof Map) {
      for (const [k, v] of r.headers.entries()) hMap.set(String(k).toLowerCase(), String(v));
    }
    const mapObj = { _ptr: mapPtr, _isMap: true, _map: hMap };
    this.heap.set(mapPtr, mapObj);
    return this.buildLLVMRecord({
      status: this.boxNumber(Number(r.status) || 0),
      ok: this.boxBool(Boolean(r.ok)),
      body: String(r.body ?? ''),
      headers: mapObj,
      error: String(r.error ?? ''),
    });
  }

  private buildLLVMHttpRequest(req: { method: string; path: string; query: string; version: string; headers: Map<string, string>; body: string; error: string }): any {
    const mapPtr = this.nextHeapPtr++;
    const hMap = new Map<string, any>();
    if (req.headers instanceof Map) {
      for (const [k, v] of req.headers.entries()) hMap.set(String(k).toLowerCase(), String(v));
    }
    const mapObj = { _ptr: mapPtr, _isMap: true, _map: hMap };
    this.heap.set(mapPtr, mapObj);
    return this.buildLLVMRecord({
      method: String(req.method ?? 'GET'),
      path: String(req.path ?? '/'),
      query: String(req.query ?? ''),
      version: String(req.version ?? 'HTTP/1.1'),
      headers: mapObj,
      body: String(req.body ?? ''),
      error: String(req.error ?? ''),
    });
  }

  public execute(llvmCode: string, options: LLVMExecuteOptions = {}): LLVMExecutionResult {
    const startTime = performance.now();
    this.globals.clear();
    this.stringConstants.clear();
    this.functions.clear();
    this.heap.clear();
    this.nextHeapPtr = 1000;
    this.stdout = [];
    this.stderr = [];
    this.currentStdoutBuffer = '';
    this.runtimeArgs = options.args ? [...options.args] : [];
    this.virtualFiles = new Map(Object.entries(options.files || {}));
    this.onReadFile = options.onReadFile;
    this.onWriteFile = options.onWriteFile;
    this.onStdout = options.onStdout;
    this.virtualStdin = typeof options.stdin === 'string' ? options.stdin : null;
    this.onReadLine = options.onReadLine;
    this.gfxWidth = 800;
    this.gfxHeight = 450;
    this.gfxReady = false;
    this.imguiTheme = 'indigo';
    this.hostRuntime =
      options.runtime ||
      getRegisteredHostRuntime() ||
      new CoopHostRuntime((fn, fnArgs) => this.invokeClosure(fn, fnArgs), 'llvm-ssa-coop');

    try {
      this.parseModule(llvmCode);

      let mainFn = this.functions.get('main');
      if (!mainFn) {
        for (const [k, v] of this.functions.entries()) {
          if (k === 'main' || k.endsWith('_main')) {
            mainFn = v;
            break;
          }
        }
      }

      if (!mainFn) {
        throw new Error('Entry point "@main" not found in LLVM module.');
      }

      const exitVal = this.callFunction(mainFn.name, []);
      const exitCode = typeof exitVal === 'number' ? Math.floor(exitVal) : 0;

      if (this.currentStdoutBuffer.length > 0) {
        this.stdout.push(this.currentStdoutBuffer);
        this.currentStdoutBuffer = '';
      }

      const endTime = performance.now();
      return {
        stdout: this.stdout,
        ...(this.stderr.length > 0 ? { stderr: this.stderr } : {}),
        ...(this.virtualFiles.size > 0 ? { files: Object.fromEntries(this.virtualFiles.entries()) } : {}),
        exitCode,
        executionTimeMs: Math.round((endTime - startTime) * 100) / 100,
      };
    } catch (err: any) {
      if (this.currentStdoutBuffer.length > 0) {
        this.stdout.push(this.currentStdoutBuffer);
        this.currentStdoutBuffer = '';
      }
      const endTime = performance.now();
      if (err instanceof LLVMExitSignal) {
        return {
          stdout: this.stdout,
          ...(this.stderr.length > 0 ? { stderr: this.stderr } : {}),
          ...(this.virtualFiles.size > 0 ? { files: Object.fromEntries(this.virtualFiles.entries()) } : {}),
          exitCode: err.code,
          executionTimeMs: Math.round((endTime - startTime) * 100) / 100,
          ...(err.message ? { error: err.message } : {}),
        };
      }
      return {
        stdout: this.stdout,
        ...(this.stderr.length > 0 ? { stderr: this.stderr } : {}),
        ...(this.virtualFiles.size > 0 ? { files: Object.fromEntries(this.virtualFiles.entries()) } : {}),
        exitCode: 1,
        executionTimeMs: Math.round((endTime - startTime) * 100) / 100,
        error: err.message || String(err),
      };
    }
  }

  private parseModule(llvmCode: string): void {
    const lines = llvmCode.split('\n');
    let currentFn: LLVMFunctionDef | null = null;
    let currentBlock = 'entry';

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (
        !line ||
        line.startsWith(';') ||
        line.startsWith('target ') ||
        line.startsWith('source_filename') ||
        line.startsWith('declare ') ||
        line.startsWith('%struct.')
      ) {
        continue;
      }

      // Mutable or static global variable: @name = internal global i8* null
      if (line.startsWith('@') && /\bglobal\b/.test(line) && !line.includes('constant')) {
        const gMatch = line.match(/^@([a-zA-Z0-9_.]+)\s*=\s*(?:[a-zA-Z_]+\s+)*global\s+/);
        if (gMatch) {
          this.globals.set(gMatch[1], null);
        }
        continue;
      }

      // String constant declaration:
      // @.str = private unnamed_addr constant [15 x i8] c"Hello, World!\0A\00"
      if (line.startsWith('@') && line.includes('constant') && line.includes('c"')) {
        const match = line.match(
          /^@([a-zA-Z0-9_.]+)\s*=\s*(?:[a-zA-Z_]+\s+)*constant\s+\[\d+\s+x\s+i8\]\s+c"([^"]*)"/
        );
        if (match) {
          const sym = match[1];
          const rawStr = match[2];
          const decoded = this.decodeLLVMString(rawStr);
          this.stringConstants.set(sym, decoded);
          this.globals.set(sym, decoded);
        }
        continue;
      }

      // Function definition start
      if (line.startsWith('define ')) {
        const fnMatch = line.match(
          /^define\s+(internal\s+)?([a-zA-Z0-9_*%]+(?:\s*\([^)]*\)\*)?)\s+@([a-zA-Z0-9_.]+)\s*\(([^)]*)\)/
        );
        if (fnMatch) {
          const isInternal = !!fnMatch[1];
          const retType = fnMatch[2];
          const fnName = fnMatch[3];
          const rawParams = fnMatch[4].trim();

          const params: { type: string; name: string }[] = [];
          if (rawParams.length > 0) {
            const pTokens = rawParams.split(',').map(s => s.trim());
            for (const pt of pTokens) {
              const parts = pt.split(/\s+/);
              if (parts.length >= 2) {
                const type = parts.slice(0, -1).join(' ');
                const name = parts[parts.length - 1].replace(/^%/, '');
                params.push({ type, name });
              }
            }
          }

          currentFn = {
            name: fnName,
            retType,
            isInternal,
            params,
            blocks: new Map(),
            blockOrder: [],
          };
          currentBlock = 'entry';
          currentFn.blocks.set(currentBlock, []);
          currentFn.blockOrder.push(currentBlock);
          this.functions.set(fnName, currentFn);
        }
        continue;
      }

      // End of function: }
      if (line === '}' && currentFn) {
        currentFn = null;
        continue;
      }

      // Inside function body
      if (currentFn) {
        if (line.endsWith(':') && !line.includes('=')) {
          currentBlock = line.slice(0, -1).trim();
          if (!currentFn.blocks.has(currentBlock)) {
            currentFn.blocks.set(currentBlock, []);
            currentFn.blockOrder.push(currentBlock);
          }
          continue;
        }

        if (!currentFn.blocks.has(currentBlock)) {
          currentFn.blocks.set(currentBlock, []);
          currentFn.blockOrder.push(currentBlock);
        }
        currentFn.blocks.get(currentBlock)!.push(line);
      }
    }
  }

  private decodeLLVMString(raw: string): string {
    const bytes: number[] = [];
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] === '\\' && i + 2 < raw.length) {
        const hex = raw.slice(i + 1, i + 3);
        if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
          const byte = parseInt(hex, 16);
          if (byte !== 0) {
            bytes.push(byte);
          }
          i += 2;
          continue;
        }
      }
      bytes.push(raw.charCodeAt(i) & 0xff);
    }
    try {
      return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
    } catch {
      return bytes.map(b => String.fromCharCode(b)).join('');
    }
  }

  private isBoxed(val: any): val is { _boxed: true; kind: 'number' | 'bool'; value: any } {
    return typeof val === 'object' && val !== null && val._boxed === true;
  }

  private boxNumber(n: number): any {
    return { _boxed: true, kind: 'number', value: n };
  }

  private boxBool(b: boolean): any {
    return { _boxed: true, kind: 'bool', value: b };
  }

  private unboxNumber(val: any): number {
    if (this.isBoxed(val)) return Number(val.value);
    if (typeof val === 'number') return val;
    if (typeof val === 'boolean') return val ? 1 : 0;
    if (typeof val === 'string') {
      const parsed = Number(val);
      return Number.isNaN(parsed) ? 0 : parsed;
    }
    if (val && typeof val === 'object' && '_str' in val) {
      const parsed = Number(val._str);
      return Number.isNaN(parsed) ? 0 : parsed;
    }
    return 0;
  }

  private unboxBool(val: any): boolean {
    if (this.isBoxed(val)) return Boolean(val.value);
    if (typeof val === 'boolean') return val;
    if (typeof val === 'number') return val !== 0;
    if (typeof val === 'string') return val.length > 0 && val !== 'false';
    if (val && typeof val === 'object') {
      if ('_str' in val) return String(val._str).length > 0 && String(val._str) !== 'false';
      return true;
    }
    return Boolean(val);
  }

  private unwrapString(val: any): string {
    if (typeof val === 'string') return val;
    if (val && typeof val === 'object' && '_str' in val) return String(val._str);
    return this.formatAny(val);
  }

  private isArrayObj(val: any): boolean {
    return Array.isArray(val) || (typeof val === 'object' && val !== null && val._isArray === true);
  }

  private extractArrayElements(val: any): any[] {
    if (Array.isArray(val)) return val;
    if (val && typeof val === 'object' && val._isArray) {
      if (Array.isArray(val._arr)) {
        const len = typeof val._len === 'number' ? val._len : val._arr.length;
        const out: any[] = [];
        for (let i = 0; i < len; i++) {
          if (i in val._arr) out.push(val._arr[i]);
          else if (val._dataPtr?._data && i in val._dataPtr._data) out.push(val._dataPtr._data[i]);
          else out.push(null);
        }
        return out;
      }
      if (val._dataPtr?._data) {
        const len = typeof val._len === 'number' ? val._len : Object.keys(val._dataPtr._data).length;
        const out: any[] = [];
        for (let i = 0; i < len; i++) {
          out.push(val._dataPtr._data[i]);
        }
        return out;
      }
    }
    return [];
  }

  private makeArrayObject(elems: any[]): any {
    const dataPtrVal: Record<string, any> = {
      _ptr: this.nextHeapPtr++,
      _data: {} as Record<number, any>,
    };
    this.heap.set(dataPtrVal._ptr, dataPtrVal);

    const arrObj: Record<string, any> = {
      _ptr: this.nextHeapPtr++,
      _isArray: true,
      _len: elems.length,
      _dataPtr: dataPtrVal,
      _arr: [...elems],
    };
    dataPtrVal._ownerArr = arrObj;
    for (let i = 0; i < elems.length; i++) {
      dataPtrVal._data[i] = elems[i];
    }
    this.heap.set(arrObj._ptr, arrObj);
    return arrObj;
  }

  private makeNumArrayObject(elems: number[]): any {
    const dataPtrVal: Record<string, any> = {
      _ptr: this.nextHeapPtr++,
      _data: {} as Record<number, number>,
    };
    this.heap.set(dataPtrVal._ptr, dataPtrVal);

    const arrObj: Record<string, any> = {
      _ptr: this.nextHeapPtr++,
      _isArray: true,
      _isNumArray: true,
      _len: elems.length,
      _dataPtr: dataPtrVal,
      _arr: [...elems],
    };
    dataPtrVal._ownerArr = arrObj;
    for (let i = 0; i < elems.length; i++) {
      dataPtrVal._data[i] = elems[i];
    }
    this.heap.set(arrObj._ptr, arrObj);
    return arrObj;
  }

  private formatAny(val: any): string {
    if (val === null || val === undefined) return 'null';
    if (this.isBoxed(val)) {
      return val.kind === 'bool' ? (val.value ? 'true' : 'false') : String(val.value);
    }
    if (typeof val === 'boolean') return val ? 'true' : 'false';
    if (typeof val === 'number') return Number.isNaN(val) ? 'NaN' : String(val);
    if (typeof val === 'string') return val;
    if (Array.isArray(val)) {
      return `[${val.map(v => this.formatAny(v)).join(', ')}]`;
    }
    if (typeof val === 'object') {
      if ('_str' in val) return String(val._str);
      if (val._isArray) {
        const elems = this.extractArrayElements(val);
        return `[${elems.map(v => this.formatAny(v)).join(', ')}]`;
      }
      if (val._isRecord && val._rec) {
        const entries = Object.entries(val._rec).map(([k, v]) => `${k}: ${this.formatAny(v)}`);
        return `{ ${entries.join(', ')} }`;
      }
      if (val._isGADT || 'tag' in val) {
        const tag = val.ctor ? val.ctor : `Ctor#${val.tag}`;
        if (val.payload === null || val.payload === undefined) return String(tag);
        if (val.payload && typeof val.payload === 'object' && val.payload._data) {
          const vals = Object.keys(val.payload._data)
            .sort((a, b) => Number(a) - Number(b))
            .map(k => this.formatAny(val.payload._data[k]));
          return `${tag}(${vals.join(', ')})`;
        }
        return `${tag}(${this.formatAny(val.payload)})`;
      }
      if (val._isMap && val._map instanceof Map) {
        const entries = Array.from(val._map.entries()).map(([k, v]: [any, any]) => `${k} => ${this.formatAny(v)}`);
        return `Map { ${entries.join(', ')} }`;
      }
      if (val._isSet && val._set instanceof Set) {
        const items = Array.from(val._set.values()).map((v: any) => this.formatAny(v));
        return `Set { ${items.join(', ')} }`;
      }
      if (val._isClosure) return '<function>';
      return JSON.stringify(val);
    }
    return String(val);
  }

  private equalsAny(a: any, b: any): boolean {
    if (a === b) return true;
    const ua = this.isBoxed(a) ? a.value : a && typeof a === 'object' && '_str' in a ? a._str : a;
    const ub = this.isBoxed(b) ? b.value : b && typeof b === 'object' && '_str' in b ? b._str : b;
    if (ua === ub) return true;
    if (ua === null || ub === null || ua === undefined || ub === undefined) return ua === ub;
    if (typeof ua !== 'object' || typeof ub !== 'object') return ua === ub;
    if (this.isArrayObj(ua) && this.isArrayObj(ub)) {
      const ea = this.extractArrayElements(ua);
      const eb = this.extractArrayElements(ub);
      return ea.length === eb.length && ea.every((x, i) => this.equalsAny(x, eb[i]));
    }
    if ((ua._isGADT || 'tag' in ua) && (ub._isGADT || 'tag' in ub)) {
      if (ua.tag !== ub.tag) return false;
      const pa = ua.payload?._data
        ? Object.keys(ua.payload._data)
            .sort((x, y) => Number(x) - Number(y))
            .map(k => ua.payload._data[k])
        : [ua.payload];
      const pb = ub.payload?._data
        ? Object.keys(ub.payload._data)
            .sort((x, y) => Number(x) - Number(y))
            .map(k => ub.payload._data[k])
        : [ub.payload];
      return pa.length === pb.length && pa.every((x: any, i: number) => this.equalsAny(x, pb[i]));
    }
    if (ua._isRecord && ub._isRecord && ua._rec && ub._rec) {
      const ka = Object.keys(ua._rec);
      const kb = Object.keys(ub._rec);
      return ka.length === kb.length && ka.every(k => k in ub._rec && this.equalsAny(ua._rec[k], ub._rec[k]));
    }
    if (ua._isMap && ub._isMap && ua._map instanceof Map && ub._map instanceof Map) {
      if (ua._map.size !== ub._map.size) return false;
      for (const [k, v] of ua._map.entries()) {
        if (!ub._map.has(k) || !this.equalsAny(v, ub._map.get(k))) return false;
      }
      return true;
    }
    if (ua._isSet && ub._isSet && ua._set instanceof Set && ub._set instanceof Set) {
      if (ua._set.size !== ub._set.size) return false;
      for (const v of ua._set.values()) {
        if (!ub._set.has(v)) return false;
      }
      return true;
    }
    return false;
  }

  private coerceToParamType(val: any, llvmType: string): any {
    if (llvmType === 'double') return this.unboxNumber(val);
    if (llvmType === 'i1') return this.unboxBool(val);
    if (llvmType === 'i32' || llvmType === 'i64') return Math.trunc(this.unboxNumber(val));
    return val;
  }

  private invokeClosure(clos: any, rawArgs: any[]): any {
    if (typeof clos === 'function') {
      return clos(...rawArgs);
    }
    if (typeof clos === 'string') {
      return this.callFunction(clos, rawArgs);
    }
    if (clos && typeof clos === 'object' && clos._isClosure) {
      const fnName = String(clos._fn || '').replace(/^@/, '');
      const fnDef = this.functions.get(fnName);
      const offset = clos._takesEnv ? 1 : 0;
      const expectedParams = fnDef ? Math.max(0, fnDef.params.length - offset) : rawArgs.length;
      const boundArgs = Array.isArray(clos._boundArgs) ? clos._boundArgs : [];
      const accumulatedArgs = [...boundArgs, ...rawArgs];
      const isUnitThunk =
        expectedParams === 1 &&
        Boolean(fnDef?.params[offset]?.name?.includes('_unit'));

      if (fnDef && !isUnitThunk && rawArgs.length > 0 && accumulatedArgs.length < expectedParams) {
        return {
          ...clos,
          _boundArgs: accumulatedArgs,
        };
      }

      const appliedCount =
        fnDef && !isUnitThunk && expectedParams > 0 && accumulatedArgs.length > expectedParams
          ? expectedParams
          : accumulatedArgs.length;
      const callArgs = accumulatedArgs.slice(0, appliedCount);
      if (fnDef) {
        for (let i = 0; i < callArgs.length && i + offset < fnDef.params.length; i++) {
          callArgs[i] = this.coerceToParamType(callArgs[i], fnDef.params[i + offset].type);
        }
      }
      const fullArgs = clos._takesEnv ? [clos._env, ...callArgs] : callArgs;
      const res = this.callFunction(fnName, fullArgs);
      if (fnDef && !isUnitThunk && accumulatedArgs.length > appliedCount && res && typeof res === 'object' && res._isClosure) {
        return this.invokeClosure(res, accumulatedArgs.slice(appliedCount));
      }
      return res;
    }
    return 0;
  }

  private callFunction(fnName: string, args: any[]): any {
    let cleanName = fnName
      .trim()
      .replace(/^@/, '')
      .replace(/^(?:i8\*|double|i64|i32|i1|void)\s+/, '');
    if (cleanName.startsWith('@')) cleanName = cleanName.slice(1);

    // Always run exact user-defined LLVM function first unless internal runtime helper or LLVM intrinsic
    let fnDef: LLVMFunctionDef | undefined;
    if (!cleanName.startsWith('_tl_') && !cleanName.startsWith('llvm.')) {
      fnDef = this.functions.get(cleanName);
    }

    if (!fnDef) {
      const builtinRes = this.executeBuiltin(cleanName, args);
      if (builtinRes.handled) {
        return builtinRes.value;
      }

      for (const [name, def] of this.functions.entries()) {
        if (name === cleanName || name.endsWith(`_${cleanName}`) || cleanName.endsWith(`_${name}`)) {
          fnDef = def;
          break;
        }
      }
    }

    if (!fnDef) {
      const ctorName = cleanName.includes('_') ? cleanName.split('_').pop()! : cleanName;
      if (
        /^[A-Z]/.test(ctorName) ||
        ctorName.includes('Lit') ||
        ctorName.includes('Add') ||
        ctorName.includes('Some') ||
        ctorName.includes('None')
      ) {
        const ptr = this.nextHeapPtr++;
        const payload = args.length === 1 ? args[0] : args.length === 0 ? null : args;
        const structObj = {
          tag: this.inferTag(cleanName),
          ctor: ctorName,
          payload,
          _ptr: ptr,
          _isGADT: true,
        };
        this.heap.set(ptr, structObj);
        return structObj;
      }
      return 0;
    }

    const frame: StackFrame = {
      functionName: fnDef.name,
      locals: new Map(),
      allocas: new Map(),
    };

    for (let i = 0; i < fnDef.params.length; i++) {
      const p = fnDef.params[i];
      const val = args[i] !== undefined ? this.coerceToParamType(args[i], p.type) : 0;
      frame.locals.set(p.name, val);
      if (p.name.startsWith('arg.')) {
        frame.locals.set(p.name.slice(4), val);
      } else {
        frame.locals.set(`arg.${p.name}`, val);
      }
    }

    let currentBlock = fnDef.blockOrder[0] || 'entry';
    let previousBlock = '';
    let instructionCount = 0;
    const MAX_INSTRUCTIONS = 5000000;

    while (true) {
      const blockInstructions = fnDef.blocks.get(currentBlock);
      if (!blockInstructions) {
        throw new Error(`Basic block "${currentBlock}" not found in @${fnDef.name}`);
      }

      let nextBlock: string | null = null;

      for (let i = 0; i < blockInstructions.length; i++) {
        instructionCount++;
        if (instructionCount > MAX_INSTRUCTIONS) {
          throw new Error(
            `Execution limit exceeded (${MAX_INSTRUCTIONS} steps) in @${fnDef.name}. Possible infinite loop.`
          );
        }

        const inst = blockInstructions[i];
        const step = this.executeInstruction(inst, frame, previousBlock);

        if (step.kind === 'ret') {
          return step.value;
        } else if (step.kind === 'br') {
          previousBlock = currentBlock;
          nextBlock = step.targetBlock;
          break;
        }
      }

      if (nextBlock) {
        currentBlock = nextBlock;
      } else {
        break;
      }
    }

    return 0;
  }

  private inferTag(ctorName: string): number {
    const simple = ctorName.includes('_') ? ctorName.split('_').pop()! : ctorName;
    if (
      simple === 'Some' ||
      simple === 'Ok' ||
      simple === 'Left' ||
      simple === 'Less' ||
      simple === 'Valid' ||
      simple === 'Lit' ||
      simple === 'Leaf' ||
      simple === 'Zero' ||
      simple === 'Nil'
    ) {
      return 0;
    }
    if (
      simple === 'None' ||
      simple === 'Err' ||
      simple === 'Right' ||
      simple === 'Equal' ||
      simple === 'Invalid' ||
      simple === 'Add' ||
      simple === 'Node' ||
      simple === 'Succ' ||
      simple === 'Cons'
    ) {
      return 1;
    }
    if (simple === 'Greater' || simple === 'Mul' || simple === 'Sub') return 2;
    if (simple === 'Div') return 3;
    let hash = 0;
    for (let i = 0; i < simple.length; i++) {
      hash = (hash * 31 + simple.charCodeAt(i)) & 0x7fff;
    }
    return hash % 100;
  }

  private boxIfPrimitive(val: any): any {
    if (typeof val === 'number') return this.boxNumber(val);
    if (typeof val === 'boolean') return this.boxBool(val);
    return val;
  }

  private makeCtorVal(ctorName: string, ...payloadArgs: any[]): any {
    const ptr = this.nextHeapPtr++;
    const boxedArgs = payloadArgs.map(a => this.boxIfPrimitive(a));
    let payload: any = null;
    if (boxedArgs.length === 1) {
      payload = boxedArgs[0];
    } else if (boxedArgs.length > 1) {
      const dataMap: Record<number, any> = {};
      boxedArgs.forEach((a, i) => {
        dataMap[i] = a;
      });
      payload = { _ptr: this.nextHeapPtr++, _data: dataMap };
    }
    const obj = {
      tag: this.inferTag(ctorName),
      ctor: ctorName,
      payload,
      _ptr: ptr,
      _isGADT: true,
    };
    this.heap.set(ptr, obj);
    return obj;
  }

  private getCtorTagName(val: any): string {
    if (!val || typeof val !== 'object') return '';
    if (val.ctor) return String(val.ctor);
    return '';
  }

  private isCtor(val: any, name: string): boolean {
    if (!val || typeof val !== 'object') return false;
    if (val.ctor) {
      return val.ctor === name || String(val.ctor).endsWith(`_${name}`);
    }
    if ('tag' in val) {
      return Number(val.tag) === this.inferTag(name);
    }
    return false;
  }

  private extractCtorPayload(val: any): any {
    if (!val || typeof val !== 'object' || !('payload' in val)) return undefined;
    const p = val.payload;
    if (p && typeof p === 'object' && p._data) {
      return p._data[0];
    }
    return p;
  }

  private combineSemigroupVal(a: any, b: any): any {
    const ua = this.isBoxed(a) ? a.value : a && typeof a === 'object' && '_str' in a ? a._str : a;
    const ub = this.isBoxed(b) ? b.value : b && typeof b === 'object' && '_str' in b ? b._str : b;
    if (typeof ua === 'number' && typeof ub === 'number') return this.boxNumber(ua + ub);
    if (typeof ua === 'string' && typeof ub === 'string') return ua + ub;
    if (this.isArrayObj(a) && this.isArrayObj(b)) {
      return this.makeArrayObject([...this.extractArrayElements(a), ...this.extractArrayElements(b)]);
    }
    if (this.isCtor(a, 'Some') && this.isCtor(b, 'Some')) {
      return this.makeCtorVal('Some', this.combineSemigroupVal(this.extractCtorPayload(a), this.extractCtorPayload(b)));
    }
    if (this.isCtor(a, 'Some')) return a;
    if (this.isCtor(b, 'Some')) return b;
    if (a && typeof a === 'object' && a._rec && a._rec.combine) {
      return this.boxIfPrimitive(this.invokeClosure(a._rec.combine, [b]));
    }
    return b;
  }

  private compareOrdVals(a: any, b: any): any {
    const ua = this.isBoxed(a) ? a.value : a && typeof a === 'object' && '_str' in a ? a._str : a;
    const ub = this.isBoxed(b) ? b.value : b && typeof b === 'object' && '_str' in b ? b._str : b;
    if (ua === ub) return this.makeCtorVal('Equal');
    if (typeof ua === 'number' && typeof ub === 'number') {
      return ua < ub ? this.makeCtorVal('Less') : this.makeCtorVal('Greater');
    }
    if (typeof ua === 'string' && typeof ub === 'string') {
      return ua < ub ? this.makeCtorVal('Less') : ua > ub ? this.makeCtorVal('Greater') : this.makeCtorVal('Equal');
    }
    if (typeof ua === 'boolean' && typeof ub === 'boolean') {
      return ua === ub ? this.makeCtorVal('Equal') : !ua && ub ? this.makeCtorVal('Less') : this.makeCtorVal('Greater');
    }
    const sa = this.unwrapString(a);
    const sb = this.unwrapString(b);
    return sa < sb ? this.makeCtorVal('Less') : sa > sb ? this.makeCtorVal('Greater') : this.makeCtorVal('Equal');
  }

  private executeBuiltin(name: string, args: any[]): { handled: boolean; value: any } {
    switch (name) {
      // TypeLang Core IR Runtime Helpers
      case '_tl_box_double':
        return { handled: true, value: this.boxNumber(this.unboxNumber(args[0])) };
      case '_tl_box_bool':
        return { handled: true, value: this.boxBool(this.unboxBool(args[0])) };
      case '_tl_unbox_double':
        return { handled: true, value: this.unboxNumber(args[0]) };
      case '_tl_unbox_bool':
        return { handled: true, value: this.unboxBool(args[0]) };
      case '_tl_bool_to_string':
        return { handled: true, value: this.unboxBool(args[0]) ? 'true' : 'false' };
      case '_tl_any_to_string':
        return { handled: true, value: this.formatAny(args[0]) };
      case '_tl_eq_any':
        return { handled: true, value: this.equalsAny(args[0], args[1]) };

      case '_tl_record_new': {
        const ptr = this.nextHeapPtr++;
        const rec = { _ptr: ptr, _isRecord: true, _rec: {} as Record<string, any>, _slots: [] as any[], _slotKeys: [] as string[] };
        this.heap.set(ptr, rec);
        return { handled: true, value: rec };
      }
      case '_tl_record_new_static': {
        const ptr = this.nextHeapPtr++;
        const count = Math.max(0, Math.trunc(this.unboxNumber(args[0])));
        const recMap: Record<string, any> = {};
        const slots: any[] = [];
        const slotKeys: string[] = [];
        for (let i = 0; i < count; i++) {
          const key = this.unwrapString(args[1 + i * 2]);
          const val = args[2 + i * 2];
          recMap[key] = val;
          slots[i] = val;
          slotKeys[i] = key;
        }
        const rec = { _ptr: ptr, _isRecord: true, _rec: recMap, _slots: slots, _slotKeys: slotKeys };
        this.heap.set(ptr, rec);
        return { handled: true, value: rec };
      }
      case '_tl_record_copy': {
        const dest = args[0];
        const src = args[1];
        const cloned = src && typeof src === 'object' && src._rec ? { ...src._rec } : {};
        const clonedSlots = src && typeof src === 'object' && Array.isArray(src._slots) ? [...src._slots] : [];
        const clonedKeys = src && typeof src === 'object' && Array.isArray(src._slotKeys) ? [...src._slotKeys] : [];
        if (dest && typeof dest === 'object') {
          dest._isRecord = true;
          dest._rec = cloned;
          dest._slots = clonedSlots;
          dest._slotKeys = clonedKeys;
          return { handled: true, value: dest };
        }
        const ptr = this.nextHeapPtr++;
        const rec = { _ptr: ptr, _isRecord: true, _rec: cloned, _slots: clonedSlots, _slotKeys: clonedKeys };
        this.heap.set(ptr, rec);
        return { handled: true, value: rec };
      }
      case '_tl_record_set': {
        const rec = args[0];
        const key = this.unwrapString(args[1]);
        const val = args[2];
        if (rec && typeof rec === 'object') {
          rec._isRecord = true;
          rec._rec = rec._rec || {};
          rec._rec[key] = val;
          if (Array.isArray(rec._slotKeys) && Array.isArray(rec._slots)) {
            const idx = rec._slotKeys.indexOf(key);
            if (idx !== -1) rec._slots[idx] = val;
          }
        }
        return { handled: true, value: val };
      }
      case '_tl_record_set_slot': {
        const rec = args[0];
        const slot = Math.trunc(this.unboxNumber(args[1]));
        const key = this.unwrapString(args[2]);
        const val = args[3];
        if (rec && typeof rec === 'object') {
          rec._isRecord = true;
          rec._rec = rec._rec || {};
          rec._rec[key] = val;
          rec._slots = rec._slots || [];
          rec._slotKeys = rec._slotKeys || [];
          if (slot >= 0 && (rec._slotKeys[slot] === undefined || rec._slotKeys[slot] === key)) {
            rec._slotKeys[slot] = key;
            rec._slots[slot] = val;
          } else {
            const idx = rec._slotKeys.indexOf(key);
            if (idx !== -1) rec._slots[idx] = val;
          }
        }
        return { handled: true, value: val };
      }
      case '_tl_record_get': {
        const rec = args[0];
        const field = this.unwrapString(args[1]);
        if (rec && typeof rec === 'object') {
          if (rec._rec && field in rec._rec) return { handled: true, value: rec._rec[field] };
          if (field in rec) return { handled: true, value: (rec as any)[field] };
          if (rec.payload && typeof rec.payload === 'object' && field in rec.payload) {
            return { handled: true, value: (rec.payload as any)[field] };
          }
          if (Array.isArray(rec._fields)) {
            const found = rec._fields.find((f: any) => f.name === field);
            if (found) return { handled: true, value: found.value };
          }
        }
        return { handled: true, value: null };
      }
      case '_tl_record_get_slot': {
        const rec = args[0];
        const slot = Math.trunc(this.unboxNumber(args[1]));
        const field = this.unwrapString(args[2]);
        if (rec && typeof rec === 'object') {
          if (Array.isArray(rec._slotKeys) && rec._slotKeys[slot] === field && Array.isArray(rec._slots)) {
            return { handled: true, value: rec._slots[slot] ?? null };
          }
          if (rec._rec && field in rec._rec) return { handled: true, value: rec._rec[field] };
          if (field in rec) return { handled: true, value: (rec as any)[field] };
        }
        return { handled: true, value: null };
      }

      case '_tl_array_register':
      case '_tl_num_array_register':
        return { handled: true, value: args[0] ?? null };
      case '_tl_array_push':
        return this.executeBuiltin('_tl_call_member', [args[0], 'push', 1, args[1]]);
      case '_tl_array_new': {
        const count = Math.max(0, Math.trunc(this.unboxNumber(args[0])));
        const elems: any[] = [];
        for (let i = 0; i < count; i++) {
          elems.push(args[i + 1]);
        }
        return { handled: true, value: this.makeArrayObject(elems) };
      }
      case '_tl_num_array_empty':
        return { handled: true, value: this.makeNumArrayObject([]) };
      case '_tl_num_array_new': {
        const count = Math.max(0, Math.trunc(this.unboxNumber(args[0])));
        const elems: number[] = [];
        for (let i = 0; i < count; i++) {
          elems.push(this.unboxNumber(args[i + 1]));
        }
        return { handled: true, value: this.makeNumArrayObject(elems) };
      }
      case '_tl_num_array_from': {
        const src = args[0];
        if (src && typeof src === 'object' && src._isNumArray) {
          return { handled: true, value: src };
        }
        const elems = this.extractArrayElements(src).map(el => this.unboxNumber(el));
        return { handled: true, value: this.makeNumArrayObject(elems) };
      }
      case '_tl_num_array_push': {
        const target = args[0];
        const numVal = this.unboxNumber(args[1]);
        if (target && typeof target === 'object' && target._isArray) {
          const curLen = typeof target._len === 'number' ? target._len : Array.isArray(target._arr) ? target._arr.length : 0;
          if (!Array.isArray(target._arr)) target._arr = [];
          target._arr[curLen] = numVal;
          target._len = curLen + 1;
          if (target._dataPtr) {
            target._dataPtr._data = target._dataPtr._data || {};
            target._dataPtr._data[curLen] = numVal;
          }
          return { handled: true, value: target };
        }
        return { handled: true, value: this.makeNumArrayObject([numVal]) };
      }
      case '_tl_num_array_get': {
        const target = args[0];
        const idx = Math.trunc(this.unboxNumber(args[1]));
        if (this.isArrayObj(target)) {
          const elems = this.extractArrayElements(target);
          return { handled: true, value: idx >= 0 && idx < elems.length ? this.unboxNumber(elems[idx]) : 0 };
        }
        return { handled: true, value: 0 };
      }
      case '_tl_num_array_set': {
        const target = args[0];
        const idx = Math.trunc(this.unboxNumber(args[1]));
        const numVal = this.unboxNumber(args[2]);
        if (target && typeof target === 'object' && target._isArray && idx >= 0) {
          const curLen = typeof target._len === 'number' ? target._len : Array.isArray(target._arr) ? target._arr.length : 0;
          if (idx < curLen) {
            if (!Array.isArray(target._arr)) target._arr = [];
            target._arr[idx] = numVal;
            if (target._dataPtr) {
              target._dataPtr._data = target._dataPtr._data || {};
              target._dataPtr._data[idx] = numVal;
            }
          } else if (idx === curLen) {
            if (!Array.isArray(target._arr)) target._arr = [];
            target._arr[curLen] = numVal;
            target._len = curLen + 1;
            if (target._dataPtr) {
              target._dataPtr._data = target._dataPtr._data || {};
              target._dataPtr._data[curLen] = numVal;
            }
          }
        }
        return { handled: true, value: null };
      }
      case '_tl_index_get': {
        const target = args[0];
        const idx = args[1];
        if (target === null || target === undefined) return { handled: true, value: null };
        if (typeof target === 'string' || (typeof target === 'object' && '_str' in target && !target._isRecord && !target._isArray)) {
          const s = this.unwrapString(target);
          const i = Math.trunc(this.unboxNumber(idx));
          return { handled: true, value: i >= 0 && i < s.length ? s[i] : '' };
        }
        if (this.isArrayObj(target)) {
          const elems = this.extractArrayElements(target);
          const i = Math.trunc(this.unboxNumber(idx));
          return { handled: true, value: i >= 0 && i < elems.length ? elems[i] : null };
        }
        if (target && typeof target === 'object' && target._isRecord) {
          const key = typeof idx === 'string' || (idx && typeof idx === 'object' && '_str' in idx)
            ? this.unwrapString(idx)
            : String(Math.trunc(this.unboxNumber(idx)));
          return { handled: true, value: target._rec && key in target._rec ? target._rec[key] : null };
        }
        if (target && typeof target === 'object' && 'payload' in target) {
          const i = Math.trunc(this.unboxNumber(idx));
          if (Array.isArray(target.payload)) return { handled: true, value: target.payload[i] ?? null };
          if (target.payload && typeof target.payload === 'object' && target.payload._data) {
            return { handled: true, value: target.payload._data[i] ?? null };
          }
          if (i === 0) return { handled: true, value: target.payload };
        }
        return { handled: true, value: null };
      }
      case '_tl_index_set': {
        const target = args[0];
        const idx = args[1];
        const val = args[2];
        if (!target || typeof target !== 'object') return { handled: true, value: null };
        if (this.isArrayObj(target)) {
          const i = Math.trunc(this.unboxNumber(idx));
          if (i >= 0) {
            if (Array.isArray(target._arr)) target._arr[i] = val;
            if (target._dataPtr && target._dataPtr._data) target._dataPtr._data[i] = val;
            if (typeof target._len === 'number' && i >= target._len) target._len = i + 1;
          }
        } else if (target._isRecord) {
          target._rec = target._rec || {};
          const key = typeof idx === 'string' || (idx && typeof idx === 'object' && '_str' in idx)
            ? this.unwrapString(idx)
            : String(Math.trunc(this.unboxNumber(idx)));
          target._rec[key] = val;
        }
        return { handled: true, value: null };
      }
      case '_tl_add_any': {
        const a = args[0];
        const b = args[1];
        const isStr = (v: any) =>
          typeof v === 'string' ||
          (v && typeof v === 'object' && '_str' in v && !this.isBoxed(v) && !v._isRecord && !v._isArray);
        if (isStr(a) || isStr(b)) {
          return { handled: true, value: this.formatAny(a) + this.formatAny(b) };
        }
        return { handled: true, value: this.boxNumber(this.unboxNumber(a) + this.unboxNumber(b)) };
      }
      case 'tl_set_args':
        return { handled: true, value: null };

      case '_tl_env_alloc': {
        const count = Math.max(0, Number(args[0] || 0));
        return { handled: true, value: { _isEnv: true, _slots: new Array(count).fill(null) } };
      }
      case '_tl_cell_new': {
        const ptr = this.nextHeapPtr++;
        const cell = { _ptr: ptr, _isCell: true, value: args[0] ?? null };
        this.heap.set(ptr, cell);
        return { handled: true, value: cell };
      }
      case '_tl_cell_get': {
        const cell = args[0];
        return { handled: true, value: cell && typeof cell === 'object' && cell._isCell ? cell.value : cell ?? null };
      }
      case '_tl_cell_set': {
        const cell = args[0];
        if (cell && typeof cell === 'object' && cell._isCell) {
          cell.value = args[1] ?? null;
        }
        return { handled: true, value: args[1] ?? null };
      }
      case '_tl_env_set': {
        const envObj = args[0];
        const idx = Number(args[1] || 0);
        if (envObj && Array.isArray(envObj._slots)) {
          envObj._slots[idx] = args[2];
        }
        return { handled: true, value: undefined };
      }
      case '_tl_env_get': {
        const envObj = args[0];
        const idx = Number(args[1] || 0);
        return { handled: true, value: envObj?._slots?.[idx] ?? null };
      }
      case '_tl_make_closure': {
        return {
          handled: true,
          value: {
            _isClosure: true,
            _fn: String(args[0] ?? '').replace(/^@/, ''),
            _env: args[1] ?? null,
            _takesEnv: true,
          },
        };
      }
      case '_tl_make_fn_ref': {
        return {
          handled: true,
          value: {
            _isClosure: true,
            _fn: String(args[0] ?? '').replace(/^@/, ''),
            _env: null,
            _takesEnv: false,
          },
        };
      }
      case '_tl_mark_method': {
        const clos = args[0];
        if (clos && typeof clos === 'object') {
          return { handled: true, value: { ...clos, _isMethod: true } };
        }
        return { handled: true, value: clos };
      }
      case '_tl_call_member_argv':
      case '_tl_call_member': {
        const obj = args[0];
        const methodName = this.unwrapString(args[1]);
        const argc = Number(args[2] || 0);
        let callArgs: any[];
        if (name === '_tl_call_member_argv') {
          const argvObj = args[3];
          callArgs = [];
          for (let i = 0; i < argc; i++) {
            callArgs.push(argvObj && argvObj._data && i in argvObj._data ? argvObj._data[i] : null);
          }
        } else {
          callArgs = args.slice(3, 3 + argc);
        }

        if (obj && typeof obj === 'object' && obj._isRecord && obj._rec && methodName in obj._rec) {
          const fnVal = obj._rec[methodName];
          const res = fnVal && typeof fnVal === 'object' && fnVal._isMethod
            ? this.invokeClosure(fnVal, [obj, ...callArgs])
            : this.invokeClosure(fnVal, callArgs);
          return { handled: true, value: this.boxIfPrimitive(res) };
        }

        if (obj && typeof obj === 'object' && obj._isMonad) {
          const modName = obj._isMonad;
          const bRes = this.executeBuiltin(`${modName}_${methodName}`, [obj, ...callArgs]);
          if (bRes.handled) {
            return { handled: true, value: this.boxIfPrimitive(bRes.value) };
          }
        }

        if (obj && typeof obj === 'object' && obj._isGADT && obj.ctor) {
          const ctor = String(obj.ctor);
          let modPrefix = '';
          if (ctor === 'Some' || ctor === 'None') modPrefix = 'Option';
          else if (ctor === 'Ok' || ctor === 'Err') modPrefix = 'Result';
          else if (ctor === 'Left' || ctor === 'Right') modPrefix = 'Either';
          else if (ctor === 'Valid' || ctor === 'Invalid') modPrefix = 'Validation';
          if (modPrefix) {
            const bRes = this.executeBuiltin(`${modPrefix}_${methodName}`, [obj, ...callArgs]);
            if (bRes.handled) {
              return { handled: true, value: this.boxIfPrimitive(bRes.value) };
            }
          }
        }

        const builtinFallback = this.executeBuiltin(methodName, [obj, ...callArgs]);
        if (builtinFallback.handled) {
          return { handled: true, value: this.boxIfPrimitive(builtinFallback.value) };
        }

        return { handled: true, value: null };
      }
      case '_tl_call_closure_argv': {
        const clos = args[0];
        const argc = Number(args[1] || 0);
        const argvObj = args[2];
        const callArgs: any[] = [];
        for (let i = 0; i < argc; i++) {
          callArgs.push(argvObj && argvObj._data && i in argvObj._data ? argvObj._data[i] : null);
        }
        const rawRes = this.invokeClosure(clos, callArgs);
        return { handled: true, value: this.boxIfPrimitive(rawRes) };
      }
      case '_tl_call_closure_d':
      case '_tl_call_closure_b':
      case '_tl_call_closure_p': {
        const clos = args[0];
        const argc = Number(args[1] || 0);
        const callArgs = args.slice(2, 2 + argc);
        const rawRes = this.invokeClosure(clos, callArgs);
        if (name === '_tl_call_closure_d') return { handled: true, value: this.unboxNumber(rawRes) };
        if (name === '_tl_call_closure_b') return { handled: true, value: this.unboxBool(rawRes) };
        return { handled: true, value: this.boxIfPrimitive(rawRes) };
      }

      case '_tl_range': {
        const start = Math.trunc(this.unboxNumber(args[0]));
        const end = Math.trunc(this.unboxNumber(args[1]));
        const inclusive = this.unboxBool(args[2]);
        const elems: any[] = [];
        const limit = inclusive ? end : end - 1;
        for (let x = start; x <= limit && elems.length < 100000; x++) {
          elems.push(this.boxNumber(x));
        }
        return { handled: true, value: this.makeArrayObject(elems) };
      }

      case '_tl_match_ctor': {
        const obj = args[0];
        const ctor = this.unwrapString(args[1]);
        if (obj && typeof obj === 'object') {
          if ('ctor' in obj && (obj.ctor === ctor || obj.ctor.endsWith(`_${ctor}`))) {
            return { handled: true, value: 1 };
          }
          if ('tag' in obj && obj.tag === this.inferTag(ctor)) {
            return { handled: true, value: 1 };
          }
        }
        return { handled: true, value: 0 };
      }
      case '_tl_get_field': {
        const obj = args[0];
        const idx = Number(args[1] || 0);
        if (obj && typeof obj === 'object' && 'payload' in obj) {
          if (Array.isArray(obj.payload)) return { handled: true, value: obj.payload[idx] };
          if (obj.payload && typeof obj.payload === 'object' && obj.payload._data) {
            return { handled: true, value: obj.payload._data[idx] };
          }
          if (idx === 0) return { handled: true, value: obj.payload };
        }
        return { handled: true, value: 0 };
      }

      // Higher-order array & Option helpers
      case 'map':
      case 'Array_map': {
        const a0 = args[0];
        const a1 = args[1];
        const [arrArg, fnArg] = this.isArrayObj(a0) ? [a0, a1] : [a1, a0];
        if (!this.isArrayObj(arrArg)) {
          return { handled: true, value: this.makeArrayObject([]) };
        }
        const elems = this.extractArrayElements(arrArg);
        const mapped = elems.map(el => {
          const r = this.invokeClosure(fnArg, [el]);
          if (typeof r === 'number') return this.boxNumber(r);
          if (typeof r === 'boolean') return this.boxBool(r);
          return r;
        });
        return { handled: true, value: this.makeArrayObject(mapped) };
      }
      case 'filter':
      case 'Array_filter': {
        const a0 = args[0];
        const a1 = args[1];
        const [arrArg, fnArg] = this.isArrayObj(a0) ? [a0, a1] : [a1, a0];
        if (!this.isArrayObj(arrArg)) {
          return { handled: true, value: this.makeArrayObject([]) };
        }
        const elems = this.extractArrayElements(arrArg);
        const filtered = elems.filter(el => this.unboxBool(this.invokeClosure(fnArg, [el])));
        return { handled: true, value: this.makeArrayObject(filtered) };
      }
      case 'flatMap': {
        const a0 = args[0];
        const a1 = args[1];
        const [arrArg, fnArg] = this.isArrayObj(a0) ? [a0, a1] : [a1, a0];
        if (!this.isArrayObj(arrArg)) {
          return { handled: true, value: this.makeArrayObject([]) };
        }
        const elems = this.extractArrayElements(arrArg);
        const out: any[] = [];
        for (const el of elems) {
          const res = this.invokeClosure(fnArg, [el]);
          if (this.isArrayObj(res)) {
            out.push(...this.extractArrayElements(res));
          } else if (res !== undefined && res !== null) {
            out.push(typeof res === 'number' ? this.boxNumber(res) : typeof res === 'boolean' ? this.boxBool(res) : res);
          }
        }
        return { handled: true, value: this.makeArrayObject(out) };
      }
      case 'reduce':
      case 'Array_reduce': {
        const arrArg = args[0];
        const secondIsFn =
          typeof args[1] === 'function' ||
          (args[1] && typeof args[1] === 'object' && args[1]._isClosure);
        let acc = secondIsFn ? args[2] : args[1];
        const fnArg = secondIsFn ? args[1] : args[2];
        const elems = this.extractArrayElements(arrArg);
        for (const el of elems) {
          const r = this.invokeClosure(fnArg, [acc, el]);
          acc = this.boxIfPrimitive(r);
        }
        return { handled: true, value: acc };
      }
      case 'push': {
        const target = args[0];
        const rawVal = args[1];
        if (target && typeof target === 'object' && target._isNumArray) {
          const numVal = this.unboxNumber(rawVal);
          const curLen = typeof target._len === 'number' ? target._len : Array.isArray(target._arr) ? target._arr.length : 0;
          if (!Array.isArray(target._arr)) target._arr = [];
          target._arr[curLen] = numVal;
          target._len = curLen + 1;
          if (target._dataPtr) {
            target._dataPtr._data = target._dataPtr._data || {};
            target._dataPtr._data[curLen] = numVal;
          }
          return { handled: true, value: target._len };
        }
        const val = typeof rawVal === 'number' ? this.boxNumber(rawVal) : typeof rawVal === 'boolean' ? this.boxBool(rawVal) : rawVal;
        if (target && typeof target === 'object' && target._isArray) {
          const curLen = typeof target._len === 'number' ? target._len : Array.isArray(target._arr) ? target._arr.length : 0;
          if (!Array.isArray(target._arr)) target._arr = [];
          target._arr[curLen] = val;
          target._len = curLen + 1;
          if (target._dataPtr) {
            target._dataPtr._data = target._dataPtr._data || {};
            target._dataPtr._data[curLen] = val;
          }
          return { handled: true, value: target._len };
        }
        if (Array.isArray(target)) {
          return { handled: true, value: target.push(val) };
        }
        return { handled: true, value: 0 };
      }
      case 'pop':
      case 'Array_pop': {
        const target = args[0];
        if (target && typeof target === 'object' && target._isArray) {
          const elems = this.extractArrayElements(target);
          if (elems.length === 0) return { handled: true, value: null };
          const popped = elems.pop();
          target._arr = elems;
          target._len = elems.length;
          if (target._dataPtr) {
            const nextData: Record<number, any> = {};
            elems.forEach((el, idx) => {
              nextData[idx] = el;
            });
            target._dataPtr._data = nextData;
          }
          return { handled: true, value: popped };
        }
        if (Array.isArray(target)) {
          return { handled: true, value: target.length > 0 ? target.pop() : null };
        }
        return { handled: true, value: null };
      }
      case 'shift':
      case 'Array_shift': {
        const target = args[0];
        if (target && typeof target === 'object' && target._isArray) {
          const elems = this.extractArrayElements(target);
          if (elems.length === 0) return { handled: true, value: target._isNumArray ? 0 : null };
          const shifted = elems.shift();
          target._arr = elems;
          target._len = elems.length;
          if (target._dataPtr) {
            const nextData: Record<number, any> = {};
            elems.forEach((el, idx) => {
              nextData[idx] = el;
            });
            target._dataPtr._data = nextData;
          }
          return { handled: true, value: shifted };
        }
        if (Array.isArray(target)) {
          return { handled: true, value: target.length > 0 ? target.shift() : null };
        }
        return { handled: true, value: null };
      }
      case 'unshift':
      case 'Array_unshift': {
        const target = args[0];
        const rawVal = args[1];
        if (target && typeof target === 'object' && target._isArray) {
          const elems = this.extractArrayElements(target);
          const item = target._isNumArray ? this.unboxNumber(rawVal) : this.boxIfPrimitive(rawVal);
          elems.unshift(item);
          target._arr = elems;
          target._len = elems.length;
          if (target._dataPtr) {
            const nextData: Record<number, any> = {};
            elems.forEach((el, idx) => {
              nextData[idx] = el;
            });
            target._dataPtr._data = nextData;
          }
          return { handled: true, value: elems.length };
        }
        if (Array.isArray(target)) {
          return { handled: true, value: target.unshift(this.boxIfPrimitive(rawVal)) };
        }
        return { handled: true, value: 0 };
      }
      case 'splice':
      case 'Array_splice': {
        const target = args[0];
        if (target && typeof target === 'object' && target._isArray) {
          const elems = this.extractArrayElements(target);
          const n = elems.length;
          let start = args.length > 1 ? Math.trunc(this.unboxNumber(args[1])) : 0;
          if (start < 0) start = Math.max(0, n + start);
          if (start > n) start = n;
          let deleteCount = args.length > 2 ? Math.trunc(this.unboxNumber(args[2])) : (n - start);
          if (deleteCount < 0) deleteCount = 0;
          if (start + deleteCount > n) deleteCount = n - start;
          const inserts = args.slice(3).map(v => target._isNumArray ? this.unboxNumber(v) : this.boxIfPrimitive(v));
          const removed = elems.splice(start, deleteCount, ...inserts);
          target._arr = elems;
          target._len = elems.length;
          if (target._dataPtr) {
            const nextData: Record<number, any> = {};
            elems.forEach((el, idx) => {
              nextData[idx] = el;
            });
            target._dataPtr._data = nextData;
          }
          return {
            handled: true,
            value: target._isNumArray
              ? this.makeNumArrayObject(removed.map(v => this.unboxNumber(v)))
              : this.makeArrayObject(removed),
          };
        }
        if (Array.isArray(target)) {
          const start = args.length > 1 ? Math.trunc(this.unboxNumber(args[1])) : 0;
          const deleteCount = args.length > 2 ? Math.trunc(this.unboxNumber(args[2])) : target.length;
          const inserts = args.slice(3).map(v => this.boxIfPrimitive(v));
          const removed = target.splice(start, deleteCount, ...inserts);
          return { handled: true, value: this.makeArrayObject(removed) };
        }
        return { handled: true, value: this.makeArrayObject([]) };
      }
      case 'Array_push': {
        const elems = this.extractArrayElements(args[0]);
        const val = this.boxIfPrimitive(args[1]);
        return { handled: true, value: this.makeArrayObject([...elems, val]) };
      }
      case 'slice':
      case 'Array_slice': {
        if (typeof args[0] === 'string' || (args[0] && typeof args[0] === 'object' && '_str' in args[0])) {
          const str = this.unwrapString(args[0]);
          const start = Math.trunc(this.unboxNumber(args[1]));
          const end = args[2] !== undefined ? Math.trunc(this.unboxNumber(args[2])) : str.length;
          return { handled: true, value: str.slice(start, end) };
        }
        const elems = this.extractArrayElements(args[0]);
        const start = Math.trunc(this.unboxNumber(args[1]));
        const end = args[2] !== undefined ? Math.trunc(this.unboxNumber(args[2])) : elems.length;
        return { handled: true, value: this.makeArrayObject(elems.slice(start, end)) };
      }
      case 'Array_concat': {
        const e1 = this.extractArrayElements(args[0]);
        const e2 = this.extractArrayElements(args[1]);
        return { handled: true, value: this.makeArrayObject([...e1, ...e2]) };
      }
      case 'join':
      case 'Array_join': {
        const elems = this.extractArrayElements(args[0]);
        const delim = this.unwrapString(args[1] ?? '');
        return { handled: true, value: elems.map(x => this.formatAny(x)).join(delim) };
      }
      case 'Array_reverse': {
        const elems = this.extractArrayElements(args[0]);
        return { handled: true, value: this.makeArrayObject([...elems].reverse()) };
      }
      case 'Array_includes': {
        const elems = this.extractArrayElements(args[0]);
        return { handled: true, value: elems.some(x => this.equalsAny(x, args[1])) };
      }
      case 'Array_indexOf': {
        const elems = this.extractArrayElements(args[0]);
        const idx = elems.findIndex(x => this.equalsAny(x, args[1]));
        return { handled: true, value: idx };
      }
      case 'Array_find': {
        const elems = this.extractArrayElements(args[0]);
        const pred = args[1];
        for (const el of elems) {
          if (this.unboxBool(this.invokeClosure(pred, [el]))) {
            return { handled: true, value: this.boxIfPrimitive(el) };
          }
        }
        return { handled: true, value: null };
      }
      case 'Array_some': {
        const elems = this.extractArrayElements(args[0]);
        const pred = args[1];
        return {
          handled: true,
          value: elems.some(el => this.unboxBool(this.invokeClosure(pred, [el]))),
        };
      }
      case 'Array_every': {
        const elems = this.extractArrayElements(args[0]);
        const pred = args[1];
        return {
          handled: true,
          value: elems.every(el => this.unboxBool(this.invokeClosure(pred, [el]))),
        };
      }
      case 'Array_flatMap': {
        const elems = this.extractArrayElements(args[0]);
        const fn = args[1];
        const out: any[] = [];
        for (const el of elems) {
          const r = this.invokeClosure(fn, [el]);
          if (this.isArrayObj(r)) {
            out.push(...this.extractArrayElements(r));
          } else {
            out.push(this.boxIfPrimitive(r));
          }
        }
        return { handled: true, value: this.makeArrayObject(out) };
      }
      case 'Array_sort': {
        const elems = [...this.extractArrayElements(args[0])];
        elems.sort((a, b) => {
          const ua = this.isBoxed(a) ? a.value : a;
          const ub = this.isBoxed(b) ? b.value : b;
          if (typeof ua === 'number' && typeof ub === 'number') return ua - ub;
          return this.formatAny(a).localeCompare(this.formatAny(b));
        });
        return { handled: true, value: this.makeArrayObject(elems) };
      }
      case 'Array_range': {
        const start = Math.trunc(this.unboxNumber(args[0]));
        const end = Math.trunc(this.unboxNumber(args[1]));
        const out: any[] = [];
        for (let i = start; i < end; i++) out.push(this.boxNumber(i));
        return { handled: true, value: this.makeArrayObject(out) };
      }
      case 'Array_len':
      case 'len':
      case 'length':
      case 'Array_length':
      case 'String_len': {
        const obj = args[0];
        if (obj && typeof obj === 'object' && obj._isMap && obj._map instanceof Map) {
          return { handled: true, value: obj._map.size };
        }
        if (obj && typeof obj === 'object' && obj._isSet && obj._set instanceof Set) {
          return { handled: true, value: obj._set.size };
        }
        if (this.isArrayObj(obj)) return { handled: true, value: this.extractArrayElements(obj).length };
        if (typeof obj === 'string') return { handled: true, value: obj.length };
        if (obj && typeof obj === 'object' && '_str' in obj) return { handled: true, value: String(obj._str).length };
        return { handled: true, value: 0 };
      }

      // Strings & parsing
      case 'String_concat':
      case 'concat': {
        return { handled: true, value: this.unwrapString(args[0]) + this.unwrapString(args[1]) };
      }
      case 'to_string': {
        return { handled: true, value: this.formatAny(args[0]) };
      }
      case 'strlen': {
        const arg = args[0];
        if (arg === null || arg === undefined) return { handled: true, value: 0 };
        return { handled: true, value: this.unwrapString(arg).length };
      }
      case 'strcpy': {
        const dest = args[0];
        const srcStr = args[1] !== undefined && args[1] !== null ? this.unwrapString(args[1]) : '';
        if (dest && typeof dest === 'object') {
          dest._str = srcStr;
          return { handled: true, value: dest };
        }
        return { handled: true, value: srcStr };
      }
      case 'strcat': {
        const dest = args[0];
        const addStr = args[1] !== undefined && args[1] !== null ? this.unwrapString(args[1]) : '';
        if (dest && typeof dest === 'object') {
          dest._str = (dest._str || '') + addStr;
          return { handled: true, value: dest };
        }
        return { handled: true, value: this.unwrapString(args[0]) + addStr };
      }
      case 'strcmp': {
        return { handled: true, value: this.unwrapString(args[0]).localeCompare(this.unwrapString(args[1])) };
      }
      case 'split':
      case 'String_split': {
        const str = this.unwrapString(args[0]);
        const delim = this.unwrapString(args[1]);
        return { handled: true, value: this.makeArrayObject(str.split(delim)) };
      }
      case 'String_slice': {
        const str = this.unwrapString(args[0]);
        const start = Math.trunc(this.unboxNumber(args[1]));
        const end = args[2] !== undefined ? Math.trunc(this.unboxNumber(args[2])) : str.length;
        return { handled: true, value: str.slice(start, end) };
      }
      case 'String_contains':
      case 'contains': {
        return { handled: true, value: this.unwrapString(args[0]).includes(this.unwrapString(args[1])) };
      }
      case 'String_trim':
      case 'trim': {
        return { handled: true, value: this.unwrapString(args[0]).trim() };
      }
      case 'String_toUpperCase':
      case 'toUpperCase': {
        return { handled: true, value: this.unwrapString(args[0]).toUpperCase() };
      }
      case 'String_toLowerCase':
      case 'toLowerCase': {
        return { handled: true, value: this.unwrapString(args[0]).toLowerCase() };
      }
      case 'String_startsWith':
      case 'startsWith': {
        return { handled: true, value: this.unwrapString(args[0]).startsWith(this.unwrapString(args[1])) };
      }
      case 'String_endsWith':
      case 'endsWith': {
        return { handled: true, value: this.unwrapString(args[0]).endsWith(this.unwrapString(args[1])) };
      }
      case 'String_indexOf':
      case 'indexOf': {
        return { handled: true, value: this.unwrapString(args[0]).indexOf(this.unwrapString(args[1])) };
      }
      case 'parse_int':
      case 'String_parseInt': {
        return { handled: true, value: parseInt(this.unwrapString(args[0]), 10) };
      }
      case 'parse_float':
      case 'String_parseFloat': {
        return { handled: true, value: parseFloat(this.unwrapString(args[0])) };
      }

      case 'String_replace':
      case 'replace': {
        return {
          handled: true,
          value: this.unwrapString(args[0]).replace(this.unwrapString(args[1]), this.unwrapString(args[2])),
        };
      }
      case 'String_substring':
      case 'substring': {
        const s = this.unwrapString(args[0]);
        const start = Math.trunc(this.unboxNumber(args[1]));
        const end = args[2] !== undefined ? Math.trunc(this.unboxNumber(args[2])) : s.length;
        return { handled: true, value: s.substring(start, end) };
      }
      case 'String_repeat': {
        const s = this.unwrapString(args[0]);
        const count = Math.max(0, Math.trunc(this.unboxNumber(args[1])));
        return { handled: true, value: s.repeat(count) };
      }
      case 'String_padStart': {
        const s = this.unwrapString(args[0]);
        const targetLen = Math.trunc(this.unboxNumber(args[1]));
        const padRaw = args[2] !== undefined ? this.unwrapString(args[2]) : ' ';
        return { handled: true, value: s.padStart(targetLen, padRaw === '' ? ' ' : padRaw) };
      }
      case 'String_padEnd': {
        const s = this.unwrapString(args[0]);
        const targetLen = Math.trunc(this.unboxNumber(args[1]));
        const padRaw = args[2] !== undefined ? this.unwrapString(args[2]) : ' ';
        return { handled: true, value: s.padEnd(targetLen, padRaw === '' ? ' ' : padRaw) };
      }
      case 'String_lastIndexOf': {
        return { handled: true, value: this.unwrapString(args[0]).lastIndexOf(this.unwrapString(args[1])) };
      }
      case 'String_replaceAll': {
        const s = this.unwrapString(args[0]);
        const search = this.unwrapString(args[1]);
        const repl = this.unwrapString(args[2]);
        return { handled: true, value: s.split(search).join(repl) };
      }
      case 'String_isEmpty': {
        return { handled: true, value: this.unwrapString(args[0]).length === 0 };
      }

      // Map Module
      case 'Map_new': {
        const ptr = this.nextHeapPtr++;
        const obj = { _ptr: ptr, _isMap: true, _map: new Map<string, any>() };
        this.heap.set(ptr, obj);
        return { handled: true, value: obj };
      }
      case 'Map_set': {
        const m = args[0];
        if (m && typeof m === 'object' && m._isMap && m._map instanceof Map) {
          m._map.set(this.unwrapString(args[1]), this.boxIfPrimitive(args[2]));
        }
        return { handled: true, value: m };
      }
      case 'Map_get': {
        const m = args[0];
        const k = this.unwrapString(args[1]);
        if (m && typeof m === 'object' && m._isMap && m._map instanceof Map && m._map.has(k)) {
          return { handled: true, value: m._map.get(k) };
        }
        return { handled: true, value: null };
      }
      case 'Map_has': {
        const m = args[0];
        const k = this.unwrapString(args[1]);
        return { handled: true, value: Boolean(m && typeof m === 'object' && m._isMap && m._map instanceof Map && m._map.has(k)) };
      }
      case 'Map_delete': {
        const m = args[0];
        const k = this.unwrapString(args[1]);
        return { handled: true, value: Boolean(m && typeof m === 'object' && m._isMap && m._map instanceof Map && m._map.delete(k)) };
      }
      case 'Map_keys': {
        const m = args[0];
        const keys = m && typeof m === 'object' && m._isMap && m._map instanceof Map ? Array.from(m._map.keys()) : [];
        return { handled: true, value: this.makeArrayObject(keys) };
      }
      case 'Map_values': {
        const m = args[0];
        const vals = m && typeof m === 'object' && m._isMap && m._map instanceof Map ? Array.from(m._map.values()) : [];
        return { handled: true, value: this.makeArrayObject(vals) };
      }
      case 'Map_entries': {
        const m = args[0];
        const entries =
          m && typeof m === 'object' && m._isMap && m._map instanceof Map
            ? Array.from(m._map.entries()).map(([k, v]: [string, any]) => this.makeArrayObject([k, v]))
            : [];
        return { handled: true, value: this.makeArrayObject(entries) };
      }
      case 'Map_size': {
        const m = args[0];
        return { handled: true, value: m && typeof m === 'object' && m._isMap && m._map instanceof Map ? m._map.size : 0 };
      }
      case 'Map_clear': {
        const m = args[0];
        if (m && typeof m === 'object' && m._isMap && m._map instanceof Map) {
          m._map.clear();
        }
        return { handled: true, value: 0 };
      }

      // Set Module
      case 'Set_new': {
        const ptr = this.nextHeapPtr++;
        const obj = { _ptr: ptr, _isSet: true, _set: new Set<any>() };
        this.heap.set(ptr, obj);
        return { handled: true, value: obj };
      }
      case 'Set_add': {
        const s = args[0];
        if (s && typeof s === 'object' && s._isSet && s._set instanceof Set) {
          const v = this.boxIfPrimitive(args[1]);
          let exists = false;
          for (const item of s._set.values()) {
            if (this.equalsAny(item, v)) { exists = true; break; }
          }
          if (!exists) s._set.add(v);
        }
        return { handled: true, value: s };
      }
      case 'Set_has': {
        const s = args[0];
        if (s && typeof s === 'object' && s._isSet && s._set instanceof Set) {
          for (const item of s._set.values()) {
            if (this.equalsAny(item, args[1])) return { handled: true, value: true };
          }
        }
        return { handled: true, value: false };
      }
      case 'Set_delete': {
        const s = args[0];
        if (s && typeof s === 'object' && s._isSet && s._set instanceof Set) {
          for (const item of s._set.values()) {
            if (this.equalsAny(item, args[1])) {
              s._set.delete(item);
              return { handled: true, value: true };
            }
          }
        }
        return { handled: true, value: false };
      }
      case 'Set_values': {
        const s = args[0];
        const vals = s && typeof s === 'object' && s._isSet && s._set instanceof Set ? Array.from(s._set.values()) : [];
        return { handled: true, value: this.makeArrayObject(vals) };
      }
      case 'Set_size': {
        const s = args[0];
        return { handled: true, value: s && typeof s === 'object' && s._isSet && s._set instanceof Set ? s._set.size : 0 };
      }
      case 'Set_clear': {
        const s = args[0];
        if (s && typeof s === 'object' && s._isSet && s._set instanceof Set) {
          s._set.clear();
        }
        return { handled: true, value: 0 };
      }

      // JSON Module
      case 'JSON_parse': {
        const src = this.unwrapString(args[0]);
        const fromJs = (v: any): any => {
          if (v === null || v === undefined) return null;
          if (typeof v === 'number') return this.boxNumber(v);
          if (typeof v === 'boolean') return this.boxBool(v);
          if (typeof v === 'string') return v;
          if (Array.isArray(v)) return this.makeArrayObject(v.map(fromJs));
          if (typeof v === 'object') {
            const ptr = this.nextHeapPtr++;
            const recMap: Record<string, any> = {};
            const slots: any[] = [];
            const slotKeys: string[] = [];
            for (const [k, rv] of Object.entries(v)) {
              const cv = fromJs(rv);
              recMap[k] = cv;
              slotKeys.push(k);
              slots.push(cv);
            }
            const rec = { _ptr: ptr, _isRecord: true, _rec: recMap, _slots: slots, _slotKeys: slotKeys };
            this.heap.set(ptr, rec);
            return rec;
          }
          return null;
        };
        try {
          return { handled: true, value: fromJs(JSON.parse(src)) };
        } catch {
          return { handled: true, value: null };
        }
      }
      case 'JSON_stringify': {
        const toJs = (v: any): any => {
          if (v === null || v === undefined) return null;
          if (this.isBoxed(v)) return v.value;
          if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') return v;
          if (typeof v === 'object') {
            if ('_str' in v && !v._isRecord && !v._isArray && !v._isMap && !v._isSet) return String(v._str);
            if (v._isArray) return this.extractArrayElements(v).map(toJs);
            if (v._isMap && v._map instanceof Map) {
              const out: Record<string, any> = {};
              for (const [k, mv] of v._map.entries()) out[String(k)] = toJs(mv);
              return out;
            }
            if (v._isSet && v._set instanceof Set) {
              return Array.from(v._set.values()).map(toJs);
            }
            if (v._isRecord && v._rec) {
              const out: Record<string, any> = {};
              for (const [k, rv] of Object.entries(v._rec)) out[k] = toJs(rv);
              return out;
            }
          }
          return this.formatAny(v);
        };
        return { handled: true, value: JSON.stringify(toJs(args[0])) ?? 'null' };
      }

      case '_tl_adt_field': {
        return { handled: true, value: this.extractCtorPayload(args[0]) };
      }

      // Option Module
      case 'Option_Some':
      case 'Some':
      case 'Option_pure':
      case 'Option_of':
        return { handled: true, value: this.makeCtorVal('Some', args[0]) };
      case 'Option_None':
      case 'None':
        return { handled: true, value: this.makeCtorVal('None') };
      case 'Option_isSome':
        return { handled: true, value: this.boxBool(this.isCtor(args[0], 'Some')) };
      case 'Option_isNone':
        return { handled: true, value: this.boxBool(!args[0] || this.isCtor(args[0], 'None')) };
      case 'Option_getOrElse':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Some') ? this.boxIfPrimitive(this.extractCtorPayload(args[0])) : args[1],
        };
      case 'Option_map': {
        const opt = args[0];
        const fn = args[1];
        if (this.isCtor(opt, 'Some')) {
          const r = this.invokeClosure(fn, [this.extractCtorPayload(opt)]);
          return { handled: true, value: this.makeCtorVal('Some', r) };
        }
        return { handled: true, value: this.makeCtorVal('None') };
      }
      case 'Option_flatMap': {
        const opt = args[0];
        const fn = args[1];
        if (this.isCtor(opt, 'Some')) {
          return { handled: true, value: this.invokeClosure(fn, [this.extractCtorPayload(opt)]) };
        }
        return { handled: true, value: this.makeCtorVal('None') };
      }
      case 'Option_filter': {
        const opt = args[0];
        const pred = args[1];
        if (this.isCtor(opt, 'Some')) {
          return {
            handled: true,
            value: this.unboxBool(this.invokeClosure(pred, [this.extractCtorPayload(opt)]))
              ? opt
              : this.makeCtorVal('None'),
          };
        }
        return { handled: true, value: this.makeCtorVal('None') };
      }
      case 'Option_flatten':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Some') ? this.extractCtorPayload(args[0]) : this.makeCtorVal('None'),
        };
      case 'Option_zip':
        return {
          handled: true,
          value:
            this.isCtor(args[0], 'Some') && this.isCtor(args[1], 'Some')
              ? this.makeCtorVal(
                  'Some',
                  this.makeArrayObject([this.extractCtorPayload(args[0]), this.extractCtorPayload(args[1])])
                )
              : this.makeCtorVal('None'),
        };
      case 'Option_fromNullable':
        return {
          handled: true,
          value: args[0] === null || args[0] === undefined ? this.makeCtorVal('None') : this.makeCtorVal('Some', args[0]),
        };
      case 'Option_fold':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Some')
            ? this.boxIfPrimitive(this.invokeClosure(args[2], [this.extractCtorPayload(args[0])]))
            : args[1],
        };
      case 'Option_orElse':
        return { handled: true, value: this.isCtor(args[0], 'Some') ? args[0] : args[1] };
      case 'Option_toResult':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Some')
            ? this.makeCtorVal('Ok', this.extractCtorPayload(args[0]))
            : this.makeCtorVal('Err', args[1]),
        };
      case 'Option_contains':
        return {
          handled: true,
          value: this.boxBool(this.isCtor(args[0], 'Some') && this.equalsAny(this.extractCtorPayload(args[0]), args[1])),
        };
      case 'Option_exists':
        return {
          handled: true,
          value: this.boxBool(
            this.isCtor(args[0], 'Some') && this.unboxBool(this.invokeClosure(args[1], [this.extractCtorPayload(args[0])]))
          ),
        };
      case 'Option_tap':
        if (this.isCtor(args[0], 'Some')) {
          this.invokeClosure(args[1], [this.extractCtorPayload(args[0])]);
        }
        return { handled: true, value: args[0] };

      // Result Module
      case 'Result_Ok':
      case 'Ok':
      case 'Result_pure':
      case 'Result_of':
        return { handled: true, value: this.makeCtorVal('Ok', args[0]) };
      case 'Result_Err':
      case 'Err':
        return { handled: true, value: this.makeCtorVal('Err', args[0]) };
      case 'Result_isOk':
        return { handled: true, value: this.boxBool(this.isCtor(args[0], 'Ok')) };
      case 'Result_isErr':
        return { handled: true, value: this.boxBool(!args[0] || this.isCtor(args[0], 'Err')) };
      case 'Result_getOrElse':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Ok') ? this.boxIfPrimitive(this.extractCtorPayload(args[0])) : args[1],
        };
      case 'Result_map':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Ok')
            ? this.makeCtorVal('Ok', this.invokeClosure(args[1], [this.extractCtorPayload(args[0])]))
            : args[0],
        };
      case 'Result_mapError':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Err')
            ? this.makeCtorVal('Err', this.invokeClosure(args[1], [this.extractCtorPayload(args[0])]))
            : args[0],
        };
      case 'Result_flatMap':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Ok')
            ? this.boxIfPrimitive(this.invokeClosure(args[1], [this.extractCtorPayload(args[0])]))
            : args[0],
        };
      case 'Result_flatten':
        return { handled: true, value: this.isCtor(args[0], 'Ok') ? this.extractCtorPayload(args[0]) : args[0] };
      case 'Result_toOption':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Ok')
            ? this.makeCtorVal('Some', this.extractCtorPayload(args[0]))
            : this.makeCtorVal('None'),
        };
      case 'Result_fromOption':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Some')
            ? this.makeCtorVal('Ok', this.extractCtorPayload(args[0]))
            : this.makeCtorVal('Err', args[1]),
        };
      case 'Result_fold':
        if (this.isCtor(args[0], 'Ok')) {
          return { handled: true, value: this.boxIfPrimitive(this.invokeClosure(args[2], [this.extractCtorPayload(args[0])])) };
        }
        return { handled: true, value: this.boxIfPrimitive(this.invokeClosure(args[1], [this.extractCtorPayload(args[0])])) };
      case 'Result_orElse':
        return { handled: true, value: this.isCtor(args[0], 'Ok') ? args[0] : args[1] };
      case 'Result_zip':
        if (this.isCtor(args[0], 'Ok') && this.isCtor(args[1], 'Ok')) {
          return {
            handled: true,
            value: this.makeCtorVal(
              'Ok',
              this.makeArrayObject([this.extractCtorPayload(args[0]), this.extractCtorPayload(args[1])])
            ),
          };
        }
        return { handled: true, value: this.isCtor(args[0], 'Err') ? args[0] : args[1] };
      case 'Result_tap':
        if (this.isCtor(args[0], 'Ok')) {
          this.invokeClosure(args[1], [this.extractCtorPayload(args[0])]);
        }
        return { handled: true, value: args[0] };
      case 'Result_fromTry':
        try {
          return { handled: true, value: this.makeCtorVal('Ok', this.invokeClosure(args[0], [])) };
        } catch (e: any) {
          return { handled: true, value: this.makeCtorVal('Err', e?.message || String(e)) };
        }

      // Either Module
      case 'Either_Left':
      case 'Left':
      case 'Either_left':
        return { handled: true, value: this.makeCtorVal('Left', args[0]) };
      case 'Either_Right':
      case 'Right':
      case 'Either_right':
      case 'Either_pure':
      case 'Either_of':
        return { handled: true, value: this.makeCtorVal('Right', args[0]) };
      case 'Either_isRight':
        return { handled: true, value: this.boxBool(this.isCtor(args[0], 'Right')) };
      case 'Either_isLeft':
        return { handled: true, value: this.boxBool(!args[0] || this.isCtor(args[0], 'Left')) };
      case 'Either_getOrElse':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Right') ? this.boxIfPrimitive(this.extractCtorPayload(args[0])) : args[1],
        };
      case 'Either_map':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Right')
            ? this.makeCtorVal('Right', this.invokeClosure(args[1], [this.extractCtorPayload(args[0])]))
            : args[0],
        };
      case 'Either_mapLeft':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Left')
            ? this.makeCtorVal('Left', this.invokeClosure(args[1], [this.extractCtorPayload(args[0])]))
            : args[0],
        };
      case 'Either_flatMap':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Right')
            ? this.boxIfPrimitive(this.invokeClosure(args[1], [this.extractCtorPayload(args[0])]))
            : args[0],
        };
      case 'Either_fold':
        if (this.isCtor(args[0], 'Right')) {
          return { handled: true, value: this.boxIfPrimitive(this.invokeClosure(args[2], [this.extractCtorPayload(args[0])])) };
        }
        return { handled: true, value: this.boxIfPrimitive(this.invokeClosure(args[1], [this.extractCtorPayload(args[0])])) };
      case 'Either_swap':
        if (this.isCtor(args[0], 'Right')) return { handled: true, value: this.makeCtorVal('Left', this.extractCtorPayload(args[0])) };
        if (this.isCtor(args[0], 'Left')) return { handled: true, value: this.makeCtorVal('Right', this.extractCtorPayload(args[0])) };
        return { handled: true, value: args[0] };
      case 'Either_toOption':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Right')
            ? this.makeCtorVal('Some', this.extractCtorPayload(args[0]))
            : this.makeCtorVal('None'),
        };
      case 'Either_toResult':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Right')
            ? this.makeCtorVal('Ok', this.extractCtorPayload(args[0]))
            : this.makeCtorVal('Err', this.extractCtorPayload(args[0])),
        };
      case 'Either_fromResult':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Ok')
            ? this.makeCtorVal('Right', this.extractCtorPayload(args[0]))
            : this.makeCtorVal('Left', this.extractCtorPayload(args[0])),
        };

      // Reader Module
      case 'Reader_pure':
      case 'Reader_of':
        return { handled: true, value: { _isMonad: 'Reader', runFn: (_r: any) => args[0] } };
      case 'Reader_ask':
        return { handled: true, value: { _isMonad: 'Reader', runFn: (r: any) => r } };
      case 'Reader_asks':
        return { handled: true, value: { _isMonad: 'Reader', runFn: (r: any) => this.invokeClosure(args[0], [r]) } };
      case 'Reader_run': {
        const rd = args[0];
        const envVal = args[1];
        const r = rd && typeof rd.runFn === 'function' ? rd.runFn(envVal) : rd;
        return { handled: true, value: this.boxIfPrimitive(r) };
      }
      case 'Reader_map': {
        const rd = args[0];
        const fn = args[1];
        return {
          handled: true,
          value: {
            _isMonad: 'Reader',
            runFn: (r: any) => {
              const v = rd && typeof rd.runFn === 'function' ? rd.runFn(r) : rd;
              return this.invokeClosure(fn, [v]);
            },
          },
        };
      }
      case 'Reader_flatMap': {
        const rd = args[0];
        const fn = args[1];
        return {
          handled: true,
          value: {
            _isMonad: 'Reader',
            runFn: (r: any) => {
              const v = rd && typeof rd.runFn === 'function' ? rd.runFn(r) : rd;
              const nextR = this.invokeClosure(fn, [v]);
              return nextR && typeof nextR.runFn === 'function' ? nextR.runFn(r) : nextR;
            },
          },
        };
      }
      case 'Reader_local': {
        const rd = args[0];
        const transform = args[1];
        return {
          handled: true,
          value: {
            _isMonad: 'Reader',
            runFn: (r: any) => {
              const tr = this.invokeClosure(transform, [r]);
              return rd && typeof rd.runFn === 'function' ? rd.runFn(tr) : rd;
            },
          },
        };
      }

      // Writer Module
      case 'Writer_pure':
      case 'Writer_of':
        return { handled: true, value: { _isMonad: 'Writer', val: args[0], log: [] as any[] } };
      case 'Writer_tell':
        return { handled: true, value: { _isMonad: 'Writer', val: null, log: [args[0]] } };
      case 'Writer_run': {
        const w = args[0];
        return {
          handled: true,
          value: this.makeArrayObject([this.boxIfPrimitive(w?.val ?? null), this.makeArrayObject(w?.log ?? [])]),
        };
      }
      case 'Writer_value':
        return { handled: true, value: this.boxIfPrimitive(args[0]?.val ?? null) };
      case 'Writer_log':
        return { handled: true, value: this.makeArrayObject(args[0]?.log ?? []) };
      case 'Writer_map': {
        const w = args[0];
        const fn = args[1];
        const nextVal = this.invokeClosure(fn, [w?.val]);
        return { handled: true, value: { _isMonad: 'Writer', val: this.boxIfPrimitive(nextVal), log: w?.log ?? [] } };
      }
      case 'Writer_flatMap': {
        const w = args[0];
        const fn = args[1];
        const curLog: any[] = Array.isArray(w?.log) ? w.log : [];
        const nextW = this.invokeClosure(fn, [w?.val]);
        const nextLog: any[] = Array.isArray(nextW?.log) ? nextW.log : [];
        return {
          handled: true,
          value: { _isMonad: 'Writer', val: nextW?.val ?? null, log: [...curLog, ...nextLog] },
        };
      }
      case 'Writer_listen': {
        const w = args[0];
        const curLog: any[] = Array.isArray(w?.log) ? w.log : [];
        return {
          handled: true,
          value: {
            _isMonad: 'Writer',
            val: this.makeArrayObject([this.boxIfPrimitive(w?.val ?? null), this.makeArrayObject(curLog)]),
            log: curLog,
          },
        };
      }

      // State Module
      case 'State_pure':
      case 'State_of':
        return { handled: true, value: { _isMonad: 'State', runFn: (s: any) => [args[0], s] } };
      case 'State_get':
        return { handled: true, value: { _isMonad: 'State', runFn: (s: any) => [s, s] } };
      case 'State_set':
        return { handled: true, value: { _isMonad: 'State', runFn: (_s: any) => [null, args[0]] } };
      case 'State_modify':
        return {
          handled: true,
          value: { _isMonad: 'State', runFn: (s: any) => [null, this.boxIfPrimitive(this.invokeClosure(args[0], [s]))] },
        };
      case 'State_run': {
        const st = args[0];
        const s = args[1];
        const pair = st && typeof st.runFn === 'function' ? st.runFn(s) : [null, s];
        return { handled: true, value: this.makeArrayObject([this.boxIfPrimitive(pair[0]), this.boxIfPrimitive(pair[1])]) };
      }
      case 'State_evalState': {
        const st = args[0];
        const s = args[1];
        const pair = st && typeof st.runFn === 'function' ? st.runFn(s) : [null, s];
        return { handled: true, value: this.boxIfPrimitive(pair[0]) };
      }
      case 'State_execState': {
        const st = args[0];
        const s = args[1];
        const pair = st && typeof st.runFn === 'function' ? st.runFn(s) : [null, s];
        return { handled: true, value: this.boxIfPrimitive(pair[1]) };
      }
      case 'State_map': {
        const st = args[0];
        const fn = args[1];
        return {
          handled: true,
          value: {
            _isMonad: 'State',
            runFn: (s: any) => {
              const [val, nextS] = st && typeof st.runFn === 'function' ? st.runFn(s) : [null, s];
              return [this.boxIfPrimitive(this.invokeClosure(fn, [val])), nextS];
            },
          },
        };
      }
      case 'State_flatMap': {
        const st = args[0];
        const fn = args[1];
        return {
          handled: true,
          value: {
            _isMonad: 'State',
            runFn: (s: any) => {
              const [val, nextS] = st && typeof st.runFn === 'function' ? st.runFn(s) : [null, s];
              const nextSt = this.invokeClosure(fn, [val]);
              return nextSt && typeof nextSt.runFn === 'function' ? nextSt.runFn(nextS) : [null, nextS];
            },
          },
        };
      }

      // Task & IO Modules
      case 'Task_pure':
      case 'Task_of':
      case 'Task_succeed':
      case 'IO_pure':
      case 'IO_of':
        return { handled: true, value: { _isMonad: name.startsWith('Task') ? 'Task' : 'IO', runFn: () => args[0] } };
      case 'Task_delay':
      case 'IO_delay':
        return {
          handled: true,
          value: { _isMonad: name.startsWith('Task') ? 'Task' : 'IO', runFn: () => this.invokeClosure(args[0], []) },
        };
      case 'Task_run':
      case 'IO_run': {
        const t = args[0];
        const res = t && typeof t.runFn === 'function' ? t.runFn() : t;
        return { handled: true, value: this.boxIfPrimitive(res) };
      }
      case 'Task_map':
      case 'IO_map': {
        const t = args[0];
        const fn = args[1];
        return {
          handled: true,
          value: {
            _isMonad: name.startsWith('Task') ? 'Task' : 'IO',
            runFn: () => {
              const v = t && typeof t.runFn === 'function' ? t.runFn() : t;
              return this.invokeClosure(fn, [v]);
            },
          },
        };
      }
      case 'Task_flatMap':
      case 'IO_flatMap': {
        const t = args[0];
        const fn = args[1];
        return {
          handled: true,
          value: {
            _isMonad: name.startsWith('Task') ? 'Task' : 'IO',
            runFn: () => {
              const v = t && typeof t.runFn === 'function' ? t.runFn() : t;
              const nextT = this.invokeClosure(fn, [v]);
              return nextT && typeof nextT.runFn === 'function' ? nextT.runFn() : nextT;
            },
          },
        };
      }
      case 'IO_println':
        return {
          handled: true,
          value: {
            _isMonad: 'IO',
            runFn: () => {
              this.appendStdout(this.formatAny(args[0]) + '\n');
              return null;
            },
          },
        };

      // Setoid & Ord Modules
      case 'Setoid_equals':
        return { handled: true, value: this.boxBool(this.equalsAny(args[0], args[1])) };
      case 'Setoid_notEquals':
        return { handled: true, value: this.boxBool(!this.equalsAny(args[0], args[1])) };
      case 'Setoid_fromEquals':
        return { handled: true, value: { _isRecord: true, _rec: { equals: args[0] } } };
      case 'Ord_Less':
      case 'Less':
        return { handled: true, value: this.makeCtorVal('Less') };
      case 'Ord_Equal':
      case 'Equal':
        return { handled: true, value: this.makeCtorVal('Equal') };
      case 'Ord_Greater':
      case 'Greater':
        return { handled: true, value: this.makeCtorVal('Greater') };
      case 'Ord_compare':
        return { handled: true, value: this.compareOrdVals(args[0], args[1]) };
      case 'Ord_min':
        return {
          handled: true,
          value: this.isCtor(this.compareOrdVals(args[0], args[1]), 'Less') ? args[0] : args[1],
        };
      case 'Ord_max':
        return {
          handled: true,
          value: this.isCtor(this.compareOrdVals(args[0], args[1]), 'Greater') ? args[0] : args[1],
        };
      case 'Ord_clamp': {
        if (this.isCtor(this.compareOrdVals(args[0], args[1]), 'Less')) return { handled: true, value: args[1] };
        if (this.isCtor(this.compareOrdVals(args[0], args[2]), 'Greater')) return { handled: true, value: args[2] };
        return { handled: true, value: args[0] };
      }
      case 'Ord_between':
        return {
          handled: true,
          value: this.boxBool(
            !this.isCtor(this.compareOrdVals(args[0], args[1]), 'Less') &&
              !this.isCtor(this.compareOrdVals(args[0], args[2]), 'Greater')
          ),
        };
      case 'Ord_isLess':
        return { handled: true, value: this.boxBool(this.isCtor(this.compareOrdVals(args[0], args[1]), 'Less')) };
      case 'Ord_isGreater':
        return { handled: true, value: this.boxBool(this.isCtor(this.compareOrdVals(args[0], args[1]), 'Greater')) };
      case 'Ord_isEqual':
        return { handled: true, value: this.boxBool(this.isCtor(this.compareOrdVals(args[0], args[1]), 'Equal')) };

      // Semigroup, Group, Monoid
      case 'Semigroup_combine':
      case 'SemiGroup_combine':
      case 'Monoid_combine':
        return { handled: true, value: this.combineSemigroupVal(args[0], args[1]) };
      case 'Semigroup_concatAll':
      case 'Semigroup_combineAll':
      case 'SemiGroup_concatAll':
      case 'SemiGroup_combineAll': {
        const elems = this.extractArrayElements(args[0]);
        if (elems.length === 0) return { handled: true, value: args[1] };
        let acc = elems[0];
        for (let i = 1; i < elems.length; i++) {
          acc = this.combineSemigroupVal(acc, elems[i]);
        }
        return { handled: true, value: acc };
      }
      case 'Group_invert': {
        const a = args[0];
        if (a && typeof a === 'object' && a._rec && a._rec.invert) {
          return { handled: true, value: this.boxIfPrimitive(this.invokeClosure(a._rec.invert, [])) };
        }
        return { handled: true, value: this.boxNumber(-this.unboxNumber(a)) };
      }
      case 'Group_subtract': {
        const ua = this.isBoxed(args[0]) ? args[0].value : args[0];
        const ub = this.isBoxed(args[1]) ? args[1].value : args[1];
        if (typeof ua === 'number' && typeof ub === 'number') {
          return { handled: true, value: this.boxNumber(ua - ub) };
        }
        return { handled: true, value: this.combineSemigroupVal(args[0], this.boxNumber(-this.unboxNumber(args[1]))) };
      }
      case 'Monoid_empty': {
        const kind = this.unwrapString(args[0]);
        const emptyMap: Record<string, any> = {
          Sum: this.boxNumber(0),
          Product: this.boxNumber(1),
          String: '',
          Array: this.makeArrayObject([]),
          All: this.boxBool(true),
          Any: this.boxBool(false),
        };
        return { handled: true, value: kind in emptyMap ? emptyMap[kind] : null };
      }
      case 'Monoid_concatAll': {
        const elems = this.extractArrayElements(args[0]);
        let acc = args[1];
        for (const el of elems) {
          acc = this.combineSemigroupVal(acc, el);
        }
        return { handled: true, value: acc };
      }
      case 'Monoid_Sum_empty':
        return { handled: true, value: this.boxNumber(0) };
      case 'Monoid_Sum_combine':
        return { handled: true, value: this.boxNumber(this.unboxNumber(args[0]) + this.unboxNumber(args[1])) };
      case 'Monoid_Product_empty':
        return { handled: true, value: this.boxNumber(1) };
      case 'Monoid_Product_combine':
        return { handled: true, value: this.boxNumber(this.unboxNumber(args[0]) * this.unboxNumber(args[1])) };
      case 'Monoid_String_empty':
        return { handled: true, value: '' };
      case 'Monoid_String_combine':
        return { handled: true, value: this.unwrapString(args[0]) + this.unwrapString(args[1]) };
      case 'Monoid_Array_empty':
        return { handled: true, value: this.makeArrayObject([]) };
      case 'Monoid_Array_combine':
        return {
          handled: true,
          value: this.makeArrayObject([...this.extractArrayElements(args[0]), ...this.extractArrayElements(args[1])]),
        };
      case 'Monoid_All_empty':
        return { handled: true, value: this.boxBool(true) };
      case 'Monoid_All_combine':
        return { handled: true, value: this.boxBool(this.unboxBool(args[0]) && this.unboxBool(args[1])) };
      case 'Monoid_Any_empty':
        return { handled: true, value: this.boxBool(false) };
      case 'Monoid_Any_combine':
        return { handled: true, value: this.boxBool(this.unboxBool(args[0]) || this.unboxBool(args[1])) };

      // Functor, Contravariant, Applicative, Validation, Bifunctor, Profunctor, Foldable
      case 'Functor_map': {
        const fa = args[0];
        const fn = args[1];
        if (this.isCtor(fa, 'Some')) {
          return { handled: true, value: this.makeCtorVal('Some', this.invokeClosure(fn, [this.extractCtorPayload(fa)])) };
        }
        if (this.isCtor(fa, 'None')) return { handled: true, value: this.makeCtorVal('None') };
        if (this.isCtor(fa, 'Ok')) {
          return { handled: true, value: this.makeCtorVal('Ok', this.invokeClosure(fn, [this.extractCtorPayload(fa)])) };
        }
        if (this.isCtor(fa, 'Err') || this.isCtor(fa, 'Left') || this.isCtor(fa, 'Invalid')) {
          return { handled: true, value: fa };
        }
        if (this.isCtor(fa, 'Right')) {
          return { handled: true, value: this.makeCtorVal('Right', this.invokeClosure(fn, [this.extractCtorPayload(fa)])) };
        }
        if (this.isCtor(fa, 'Valid')) {
          return { handled: true, value: this.makeCtorVal('Valid', this.invokeClosure(fn, [this.extractCtorPayload(fa)])) };
        }
        if (this.isArrayObj(fa)) {
          return {
            handled: true,
            value: this.makeArrayObject(
              this.extractArrayElements(fa).map(el => this.boxIfPrimitive(this.invokeClosure(fn, [el])))
            ),
          };
        }
        return { handled: true, value: fa };
      }
      case 'Functor_lift': {
        const fn = args[0];
        return {
          handled: true,
          value: (fa: any) => this.executeBuiltin('Functor_map', [fa, fn]).value,
        };
      }
      case 'Functor_as':
        return this.executeBuiltin('Functor_map', [args[0], () => args[1]]);
      case 'Contravariant_cmap':
      case 'Contravariant_contramap': {
        const fa = args[0];
        const fn = args[1];
        if (fa && typeof fa === 'object' && fa._rec && fa._rec.cmap) {
          return { handled: true, value: this.invokeClosure(fa._rec.cmap, [fn]) };
        }
        return {
          handled: true,
          value: (x: any) => this.boxIfPrimitive(this.invokeClosure(fa, [this.boxIfPrimitive(this.invokeClosure(fn, [x]))])),
        };
      }
      case 'Contravariant_predicate': {
        const pred = args[0];
        return {
          handled: true,
          value: {
            _isRecord: true,
            _rec: {
              run: pred,
              cmap: (fn: any) => (x: any) => this.boxBool(this.unboxBool(this.invokeClosure(pred, [this.invokeClosure(fn, [x])]))),
            },
          },
        };
      }
      case 'Applicative_pure':
        return { handled: true, value: this.makeCtorVal('Some', args[0]) };
      case 'Applicative_ap': {
        const ff = args[0];
        const fa = args[1];
        if (this.isCtor(ff, 'Some') && this.isCtor(fa, 'Some')) {
          return {
            handled: true,
            value: this.makeCtorVal('Some', this.invokeClosure(this.extractCtorPayload(ff), [this.extractCtorPayload(fa)])),
          };
        }
        if (this.isCtor(ff, 'None') || this.isCtor(fa, 'None')) return { handled: true, value: this.makeCtorVal('None') };
        if (this.isCtor(ff, 'Ok') && this.isCtor(fa, 'Ok')) {
          return {
            handled: true,
            value: this.makeCtorVal('Ok', this.invokeClosure(this.extractCtorPayload(ff), [this.extractCtorPayload(fa)])),
          };
        }
        if (this.isCtor(ff, 'Err')) return { handled: true, value: ff };
        if (this.isCtor(fa, 'Err')) return { handled: true, value: fa };
        if (this.isCtor(ff, 'Valid') && this.isCtor(fa, 'Valid')) {
          return {
            handled: true,
            value: this.makeCtorVal('Valid', this.invokeClosure(this.extractCtorPayload(ff), [this.extractCtorPayload(fa)])),
          };
        }
        if (this.isCtor(ff, 'Invalid') && this.isCtor(fa, 'Invalid')) {
          const e1 = this.extractArrayElements(this.extractCtorPayload(ff));
          const e2 = this.extractArrayElements(this.extractCtorPayload(fa));
          return { handled: true, value: this.makeCtorVal('Invalid', this.makeArrayObject([...e1, ...e2])) };
        }
        if (this.isCtor(ff, 'Invalid')) return { handled: true, value: ff };
        if (this.isCtor(fa, 'Invalid')) return { handled: true, value: fa };
        return { handled: true, value: fa };
      }
      case 'Applicative_lift2': {
        const fn = args[0];
        const fa = args[1];
        const fb = args[2];
        const curried = this.executeBuiltin('Functor_map', [fa, (a: any) => (b: any) => this.invokeClosure(fn, [a, b])]).value;
        return this.executeBuiltin('Applicative_ap', [curried, fb]);
      }
      case 'Applicative_lift3': {
        const fn = args[0];
        const fa = args[1];
        const fb = args[2];
        const fc = args[3];
        const curried = this.executeBuiltin('Functor_map', [
          fa,
          (a: any) => (b: any) => (c: any) => this.invokeClosure(fn, [a, b, c]),
        ]).value;
        const step2 = this.executeBuiltin('Applicative_ap', [curried, fb]).value;
        return this.executeBuiltin('Applicative_ap', [step2, fc]);
      }
      case 'Applicative_zip': {
        const curried = this.executeBuiltin('Functor_map', [
          args[0],
          (a: any) => (b: any) => this.makeArrayObject([this.boxIfPrimitive(a), this.boxIfPrimitive(b)]),
        ]).value;
        return this.executeBuiltin('Applicative_ap', [curried, args[1]]);
      }

      // Validation Module
      case 'Validation_Valid':
      case 'Valid':
      case 'Validation_pure':
        return { handled: true, value: this.makeCtorVal('Valid', args[0]) };
      case 'Validation_Invalid':
      case 'Invalid':
        return {
          handled: true,
          value: this.makeCtorVal(
            'Invalid',
            this.isArrayObj(args[0]) ? args[0] : this.makeArrayObject([args[0]])
          ),
        };
      case 'Validation_invalid':
        return { handled: true, value: this.makeCtorVal('Invalid', this.makeArrayObject([args[0]])) };
      case 'Validation_isValid':
        return { handled: true, value: this.boxBool(this.isCtor(args[0], 'Valid')) };
      case 'Validation_isInvalid':
        return { handled: true, value: this.boxBool(this.isCtor(args[0], 'Invalid')) };
      case 'Validation_map':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Valid')
            ? this.makeCtorVal('Valid', this.invokeClosure(args[1], [this.extractCtorPayload(args[0])]))
            : args[0],
        };
      case 'Validation_ap':
        return this.executeBuiltin('Applicative_ap', [args[0], args[1]]);
      case 'Validation_accumulate': {
        const v1 = args[0];
        const v2 = args[1];
        const fn = args[2];
        if (this.isCtor(v1, 'Valid') && this.isCtor(v2, 'Valid')) {
          return {
            handled: true,
            value: this.makeCtorVal('Valid', this.invokeClosure(fn, [this.extractCtorPayload(v1), this.extractCtorPayload(v2)])),
          };
        }
        const errs1 = this.isCtor(v1, 'Invalid') ? this.extractArrayElements(this.extractCtorPayload(v1)) : [];
        const errs2 = this.isCtor(v2, 'Invalid') ? this.extractArrayElements(this.extractCtorPayload(v2)) : [];
        return { handled: true, value: this.makeCtorVal('Invalid', this.makeArrayObject([...errs1, ...errs2])) };
      }
      case 'Validation_getOrElse':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Valid') ? this.boxIfPrimitive(this.extractCtorPayload(args[0])) : args[1],
        };
      case 'Validation_toResult':
        return {
          handled: true,
          value: this.isCtor(args[0], 'Valid')
            ? this.makeCtorVal('Ok', this.extractCtorPayload(args[0]))
            : this.makeCtorVal('Err', this.extractCtorPayload(args[0])),
        };

      // Bifunctor, Profunctor, Foldable
      case 'Bifunctor_bimap': {
        const fab = args[0];
        const f = args[1];
        const g = args[2];
        if (this.isCtor(fab, 'Ok')) return { handled: true, value: this.makeCtorVal('Ok', this.invokeClosure(g, [this.extractCtorPayload(fab)])) };
        if (this.isCtor(fab, 'Err')) return { handled: true, value: this.makeCtorVal('Err', this.invokeClosure(f, [this.extractCtorPayload(fab)])) };
        if (this.isCtor(fab, 'Right')) return { handled: true, value: this.makeCtorVal('Right', this.invokeClosure(g, [this.extractCtorPayload(fab)])) };
        if (this.isCtor(fab, 'Left')) return { handled: true, value: this.makeCtorVal('Left', this.invokeClosure(f, [this.extractCtorPayload(fab)])) };
        return { handled: true, value: fab };
      }
      case 'Profunctor_dimap':
      case 'Profunctor_promap': {
        const pab = args[0];
        const f = args[1];
        const g = args[2];
        return {
          handled: true,
          value: (x: any) => this.boxIfPrimitive(this.invokeClosure(g, [this.invokeClosure(pab, [this.invokeClosure(f, [x])])])),
        };
      }
      case 'Foldable_foldLeft': {
        const fa = args[0];
        const initial = args[1];
        const fn = args[2];
        if (this.isArrayObj(fa)) {
          let acc = initial;
          for (const el of this.extractArrayElements(fa)) {
            acc = this.boxIfPrimitive(this.invokeClosure(fn, [acc, el]));
          }
          return { handled: true, value: acc };
        }
        if (this.isCtor(fa, 'Some') || this.isCtor(fa, 'Ok')) {
          return { handled: true, value: this.boxIfPrimitive(this.invokeClosure(fn, [initial, this.extractCtorPayload(fa)])) };
        }
        return { handled: true, value: initial };
      }
      case 'Foldable_foldMap': {
        const fa = args[0];
        const monoid = args[1];
        const fn = args[2];
        const emptyVal =
          monoid && typeof monoid === 'object' && monoid._rec?.empty
            ? this.invokeClosure(monoid._rec.empty, [])
            : typeof monoid === 'string' || (monoid && typeof monoid === 'object' && '_str' in monoid)
            ? this.executeBuiltin('Monoid_empty', [monoid]).value
            : null;
        const combineFn = (acc: any, val: any) =>
          monoid && typeof monoid === 'object' && monoid._rec?.combine
            ? this.boxIfPrimitive(this.invokeClosure(monoid._rec.combine, [acc, val]))
            : this.combineSemigroupVal(acc, val);
        if (this.isArrayObj(fa)) {
          let acc = emptyVal;
          for (const el of this.extractArrayElements(fa)) {
            acc = combineFn(acc, this.boxIfPrimitive(this.invokeClosure(fn, [el])));
          }
          return { handled: true, value: acc };
        }
        if (this.isCtor(fa, 'Some') || this.isCtor(fa, 'Ok')) {
          return { handled: true, value: combineFn(emptyVal, this.boxIfPrimitive(this.invokeClosure(fn, [this.extractCtorPayload(fa)]))) };
        }
        return { handled: true, value: emptyVal };
      }

      // Node Module
      case 'Node_stringify': {
        const unwrapAll = (v: any): any => {
          if (this.isBoxed(v)) return v.value;
          if (v && typeof v === 'object' && '_str' in v) return v._str;
          if (this.isArrayObj(v)) return this.extractArrayElements(v).map(unwrapAll);
          if (v && typeof v === 'object' && v._isRecord && v._rec) {
            const out: Record<string, any> = {};
            for (const [k, fv] of Object.entries(v._rec)) out[k] = unwrapAll(fv);
            return out;
          }
          return v;
        };
        try {
          return { handled: true, value: JSON.stringify(unwrapAll(args[0])) };
        } catch {
          return { handled: true, value: '{}' };
        }
      }
      case 'Node_parse':
        try {
          return { handled: true, value: JSON.parse(this.unwrapString(args[0])) };
        } catch {
          return { handled: true, value: null };
        }
      case 'Node_envGet':
        return { handled: true, value: '' };
      case 'Node_readFile':
        return { handled: true, value: `// Mock file content for ${this.unwrapString(args[0])}` };
      case 'Node_writeFile': {
        const path = this.unwrapString(args[0]);
        const content = this.unwrapString(args[1]);
        this.appendStdout(`[File System] Wrote ${content.length} bytes to ${path}\n`);
        return { handled: true, value: null };
      }
      case 'Node_createApp':
        return {
          handled: true,
          value: { _isRecord: true, _rec: { name: 'TypeLangExpressServer' }, _routes: [], _middlewares: [] },
        };
      case 'Node_get': {
        const app = args[0];
        if (app && Array.isArray(app._routes)) {
          app._routes.push({ method: 'GET', path: this.unwrapString(args[1]), handler: args[2] });
        }
        return { handled: true, value: null };
      }
      case 'Node_post': {
        const app = args[0];
        if (app && Array.isArray(app._routes)) {
          app._routes.push({ method: 'POST', path: this.unwrapString(args[1]), handler: args[2] });
        }
        return { handled: true, value: null };
      }
      case 'Node_use': {
        const app = args[0];
        if (app && Array.isArray(app._middlewares)) {
          app._middlewares.push(args[1]);
        }
        return { handled: true, value: null };
      }
      case 'Node_listen': {
        const port = Math.trunc(this.unboxNumber(args[1]));
        const cb = args[2];
        this.appendStdout(`[Express Engine] Server listening on port ${port}\n`);
        if (cb) this.invokeClosure(cb, []);
        return { handled: true, value: { _isRecord: true, _rec: { port: this.boxNumber(port) } } };
      }
      case 'Node_send':
        this.appendStdout(`[HTTP Response] ${this.unwrapString(args[1])}\n`);
        return { handled: true, value: null };
      case 'Node_json':
        this.appendStdout(`[HTTP JSON Response] ${this.executeBuiltin('Node_stringify', [args[1]]).value}\n`);
        return { handled: true, value: null };
      case 'Node_status':
        return { handled: true, value: args[0] ?? { _isRecord: true, _rec: { statusCode: args[1] } } };
      case 'Node_now':
        return { handled: true, value: this.boxNumber(Date.now()) };

      // Virtual DOM helper
      case 'h': {
        return {
          handled: true,
          value: {
            tag: args[0] ?? 'div',
            props: typeof args[1] === 'object' && args[1] !== null ? args[1] : {},
            children: args.slice(2),
          },
        };
      }

      // Memory & libc IO
      case 'malloc': {
        const size = Number(args[0] || 16);
        const ptr = this.nextHeapPtr;
        this.nextHeapPtr += Math.max(16, size);
        const structObj: Record<string, any> = { tag: 0, payload: null, _ptr: ptr };
        if (this.pendingCtorHint) {
          structObj.ctor = this.pendingCtorHint;
          structObj._isGADT = true;
        }
        this.heap.set(ptr, structObj);
        return { handled: true, value: structObj };
      }
      case 'free':
        return { handled: true, value: 0 };
      case 'exit':
      case 'OS_exit': {
        const code = Math.trunc(this.unboxNumber(args[0]));
        throw new LLVMExitSignal(code);
      }
      case '_tl_panic': {
        const msg = this.unwrapString(args[0]);
        const code = args.length >= 2 ? Math.trunc(this.unboxNumber(args[1])) : 1;
        this.stderr.push(msg);
        throw new LLVMExitSignal(code || 1, msg);
      }
      case 'IO_eprintln':
      case 'eprintln': {
        const msg = this.unwrapString(args[0]);
        this.stderr.push(msg);
        return { handled: true, value: 0 };
      }
      case 'IO_readLine': {
        if (this.onReadLine) {
          const line = this.onReadLine();
          if (line !== undefined) return { handled: true, value: line };
        }
        if (this.virtualStdin !== null) {
          const idx = this.virtualStdin.indexOf('\n');
          if (idx < 0) {
            const s = this.virtualStdin.replace(/\r$/, '');
            this.virtualStdin = '';
            return { handled: true, value: s };
          }
          const s = this.virtualStdin.slice(0, idx).replace(/\r$/, '');
          this.virtualStdin = this.virtualStdin.slice(idx + 1);
          return { handled: true, value: s };
        }
        return { handled: true, value: readStdinLineSync() };
      }
      case 'IO_prompt': {
        const msg = this.unwrapString(args[0]);
        if (msg.length > 0) {
          if (this.onStdout) this.onStdout(msg);
          this.currentStdoutBuffer += msg;
        }
        if (this.onReadLine) {
          const line = this.onReadLine();
          if (line !== undefined) return { handled: true, value: line };
        }
        if (this.virtualStdin !== null) {
          const idx = this.virtualStdin.indexOf('\n');
          if (idx < 0) {
            const s = this.virtualStdin.replace(/\r$/, '');
            this.virtualStdin = '';
            return { handled: true, value: s };
          }
          const s = this.virtualStdin.slice(0, idx).replace(/\r$/, '');
          this.virtualStdin = this.virtualStdin.slice(idx + 1);
          return { handled: true, value: s };
        }
        return { handled: true, value: promptStdinSync(msg, () => {}) };
      }
      case 'IO_readAll': {
        if (this.virtualStdin !== null) {
          const s = this.virtualStdin;
          this.virtualStdin = '';
          return { handled: true, value: s };
        }
        return { handled: true, value: readStdinAllSync() };
      }
      case 'OS_args':
      case 'args':
        return { handled: true, value: this.makeArrayObject([...this.runtimeArgs]) };
      case 'OS_argCount':
      case 'arg_count':
        return { handled: true, value: this.runtimeArgs.length };
      case 'FS_readFile':
      case 'read_file': {
        const path = this.unwrapString(args[0]);
        if (this.virtualFiles.has(path)) {
          return { handled: true, value: this.virtualFiles.get(path)! };
        }
        if (this.onReadFile) {
          const content = this.onReadFile(path);
          if (content !== undefined) return { handled: true, value: content };
        }
        return { handled: true, value: '' };
      }
      case 'OS_env': {
        const key = this.unwrapString(args[0]);
        if (!key) return { handled: true, value: '' };
        const val =
          typeof process !== 'undefined' && process.env && typeof process.env[key] === 'string'
            ? process.env[key]!
            : '';
        return { handled: true, value: val };
      }
      case 'OS_sleep': {
        sharedNetBridge.sleep(this.unboxNumber(args[0]));
        return { handled: true, value: 0 };
      }
      case 'Net_connect':
        return { handled: true, value: sharedNetBridge.connect(this.unwrapString(args[0]), this.unboxNumber(args[1])) };
      case 'Net_listen':
        return { handled: true, value: sharedNetBridge.listen(this.unboxNumber(args[0])) };
      case 'Net_accept':
        return { handled: true, value: sharedNetBridge.accept(this.unboxNumber(args[0])) };
      case 'Net_send':
        return { handled: true, value: sharedNetBridge.send(this.unboxNumber(args[0]), this.unwrapString(args[1])) };
      case 'Net_recv':
        return { handled: true, value: sharedNetBridge.recv(this.unboxNumber(args[0]), this.unboxNumber(args[1])) };
      case 'Net_recvAll':
        return { handled: true, value: sharedNetBridge.recvAll(this.unboxNumber(args[0]), this.unboxNumber(args[1])) };
      case 'Net_close':
        sharedNetBridge.close(this.unboxNumber(args[0]));
        return { handled: true, value: 0 };
      case 'Net_localPort':
        return { handled: true, value: sharedNetBridge.localPort(this.unboxNumber(args[0])) };
      case 'Net_setTimeout':
        return { handled: true, value: sharedNetBridge.setTimeout(this.unboxNumber(args[0]), this.unboxNumber(args[1])) };
      case 'Net_resolve':
        return { handled: true, value: sharedNetBridge.resolve(this.unwrapString(args[0])) };
      case 'Net_lastError':
        return { handled: true, value: sharedNetBridge.getLastError() };
      case 'Net_parseUrl': {
        const p = parseUrlPure(this.unwrapString(args[0]));
        const ptr = this.nextHeapPtr++;
        const fields: Record<string, any> = {
          protocol: p.protocol,
          host: p.host,
          port: this.boxNumber(p.port),
          path: p.path,
          query: p.query,
        };
        const slotKeys = Object.keys(fields);
        const rec = { _ptr: ptr, _isRecord: true, _rec: fields, _slots: slotKeys.map(k => fields[k]), _slotKeys: slotKeys };
        this.heap.set(ptr, rec);
        return { handled: true, value: rec };
      }
      case 'HTTP_get':
      case 'HTTP_post':
      case 'HTTP_request': {
        let method = 'GET';
        let url = '';
        let headerPairs: Array<[string, string]> = [];
        let body = '';
        if (name === 'HTTP_get') {
          url = this.unwrapString(args[0]);
        } else if (name === 'HTTP_post') {
          method = 'POST';
          url = this.unwrapString(args[0]);
          body = this.unwrapString(args[1]);
        } else {
          method = this.unwrapString(args[0]);
          url = this.unwrapString(args[1]);
          const hdrObj = args[2];
          if (hdrObj && typeof hdrObj === 'object' && hdrObj._isMap && hdrObj._map instanceof Map) {
            for (const [k, v] of hdrObj._map.entries()) {
              headerPairs.push([String(k), this.unwrapString(v)]);
            }
          } else if (hdrObj && typeof hdrObj === 'object' && hdrObj._isRecord && hdrObj._rec) {
            for (const [k, v] of Object.entries(hdrObj._rec)) {
              headerPairs.push([k, this.unwrapString(v)]);
            }
          }
          body = this.unwrapString(args[3]);
        }
        if (this.hostRuntime instanceof CoopHostRuntime) {
          const r = this.hostRuntime.performHttpSync(method, url, headerPairs, body);
          return { handled: true, value: this.buildLLVMHttpResponse(r) };
        }
        const res = sharedNetBridge.httpRequest(method, url, headerPairs, body);
        const hMap = new Map<string, string>();
        for (const [k, v] of res.headers) hMap.set(k.toLowerCase(), v);
        return {
          handled: true,
          value: this.buildLLVMHttpResponse({ status: res.status, ok: res.ok, body: res.body, headers: hMap, error: res.error }),
        };
      }
      case 'HTTP_readRequest': {
        const req = sharedNetBridge.httpReadRequest(this.unboxNumber(args[0]));
        const hMap = new Map<string, string>();
        for (const [k, v] of req.headers) hMap.set(k.toLowerCase(), v);
        return {
          handled: true,
          value: this.buildLLVMHttpRequest({
            method: req.method,
            path: req.path,
            query: req.query,
            version: req.version,
            headers: hMap,
            body: req.body,
            error: req.error,
          }),
        };
      }
      case 'HTTP_writeResponse':
        return {
          handled: true,
          value: sharedNetBridge.httpWriteResponse(
            this.unboxNumber(args[0]),
            this.unboxNumber(args[1]),
            this.unwrapString(args[2]),
            this.unwrapString(args[3])
          ),
        };
      case 'HTTP_urlEncode':
        return { handled: true, value: urlEncodePure(this.unwrapString(args[0])) };
      case 'HTTP_urlDecode':
        return { handled: true, value: urlDecodePure(this.unwrapString(args[0])) };
      case 'HTTP_response':
        return {
          handled: true,
          value: this.buildLLVMRecord({
            status: this.boxNumber(Math.trunc(this.unboxNumber(args[0]) || 200)),
            body: this.unwrapString(args[1]),
            contentType: this.unwrapString(args[2]) || 'text/plain; charset=utf-8',
          }),
        };
      case 'HTTP_text':
        return {
          handled: true,
          value: this.buildLLVMRecord({
            status: this.boxNumber(Math.trunc(this.unboxNumber(args[0]) || 200)),
            body: this.unwrapString(args[1]),
            contentType: 'text/plain; charset=utf-8',
          }),
        };
      case 'HTTP_json':
        return {
          handled: true,
          value: this.buildLLVMRecord({
            status: this.boxNumber(Math.trunc(this.unboxNumber(args[0]) || 200)),
            body: this.unwrapString(args[1]),
            contentType: 'application/json; charset=utf-8',
          }),
        };
      case 'HTTP_fetch': {
        const url = this.unwrapString(args[0]);
        const fut = this.hostRuntime.http.fetch(url);
        return { handled: true, value: { _isFuture: true, inner: fut } };
      }
      case 'HTTP_fetchWith': {
        const method = this.unwrapString(args[0]);
        const url = this.unwrapString(args[1]);
        const hdrObj = args[2];
        const pairs: Array<[string, string]> = [];
        if (hdrObj && typeof hdrObj === 'object' && hdrObj._isMap && hdrObj._map instanceof Map) {
          for (const [k, v] of hdrObj._map.entries()) pairs.push([String(k), this.unwrapString(v)]);
        } else if (hdrObj && typeof hdrObj === 'object' && hdrObj._isRecord && hdrObj._rec) {
          for (const [k, v] of Object.entries(hdrObj._rec)) pairs.push([k, this.unwrapString(v)]);
        } else {
          pairs.push(...extractHeaderPairs(hdrObj));
        }
        const body = this.unwrapString(args[3]);
        const hdrMap = new Map<string, string>(pairs);
        const fut = this.hostRuntime.http.fetchWith(method, url, hdrMap, body);
        return { handled: true, value: { _isFuture: true, inner: fut } };
      }
      case 'HTTP_serve':
      case 'HTTP_serveAsync': {
        const port = Math.trunc(this.unboxNumber(args[0]) || 0);
        const handlerClosure = args[1];
        const wrappedHandler = (tlReq: any) => {
          const llvmReq = this.buildLLVMHttpRequest(tlReq);
          const resp = this.invokeClosure(handlerClosure, [llvmReq]);
          const r = resp && resp._rec ? resp._rec : resp || {};
          return {
            status: Math.trunc(this.unboxNumber(r.status) || 200),
            body: this.unwrapString(r.body),
            contentType: this.unwrapString(r.contentType) || 'text/plain; charset=utf-8',
          };
        };
        const srv =
          name === 'HTTP_serve'
            ? this.hostRuntime.http.serve(port, wrappedHandler)
            : this.hostRuntime.http.serveAsync(port, wrappedHandler);
        const srvId = typeof srv?.id === 'number' ? srv.id : 0;
        const srvPort = typeof srv?.port === 'number' ? srv.port : port;
        return {
          handled: true,
          value: this.buildLLVMRecord({
            id: this.boxNumber(srvId),
            port: this.boxNumber(srvPort),
          }),
        };
      }
      case 'HTTP_stopServer': {
        const s = args[0];
        const id = s && s._rec ? Math.trunc(this.unboxNumber(s._rec.id)) : Math.trunc(this.unboxNumber(s));
        this.hostRuntime.http.stopServer({ id });
        return { handled: true, value: 0 };
      }
      case 'HTTP_serverPort': {
        const s = args[0];
        if (s && s._rec && s._rec.port !== undefined) {
          return { handled: true, value: this.unboxNumber(s._rec.port) };
        }
        return { handled: true, value: this.hostRuntime.http.serverPort(s) };
      }
      case 'Async_spawn': {
        const fn = args[0];
        const fut = this.hostRuntime.async.spawn(() => this.invokeClosure(fn, []));
        return { handled: true, value: { _isFuture: true, inner: fut } };
      }
      case 'Async_resolve': {
        const fut = this.hostRuntime.async.resolve(args[0]);
        return { handled: true, value: { _isFuture: true, inner: fut } };
      }
      case 'Async_await':
      case 'Async_blockOn': {
        const raw = args[0];
        const inner = raw && raw._isFuture ? raw.inner : raw;
        const val = this.hostRuntime.async.await(inner);
        if (
          val &&
          typeof val === 'object' &&
          'status' in val &&
          'ok' in val &&
          'body' in val &&
          !val._isRecord
        ) {
          return { handled: true, value: this.buildLLVMHttpResponse(val) };
        }
        return { handled: true, value: val };
      }
      case 'Async_all': {
        const elems = this.extractArrayElements(args[0]).map(f => (f && f._isFuture ? f.inner : f));
        const fut = this.hostRuntime.async.all(elems);
        return {
          handled: true,
          value: {
            _isFuture: true,
            _mapArray: (arr: any[]) =>
              this.makeArrayObject(
                arr.map(item =>
                  item && typeof item === 'object' && 'status' in item && 'ok' in item && 'body' in item && !item._isRecord
                    ? this.buildLLVMHttpResponse(item)
                    : this.boxIfPrimitive(item)
                )
              ),
            inner: {
              $tag: 'Future',
              _settled: false,
              _thunk: () => {
                const arr = this.hostRuntime.async.await(fut);
                const mapped = Array.isArray(arr)
                  ? arr.map(item =>
                      item && typeof item === 'object' && 'status' in item && 'ok' in item && 'body' in item && !item._isRecord
                        ? this.buildLLVMHttpResponse(item)
                        : this.boxIfPrimitive(item)
                    )
                  : [];
                return this.makeArrayObject(mapped);
              },
            },
          },
        };
      }
      case 'Async_race': {
        const elems = this.extractArrayElements(args[0]).map(f => (f && f._isFuture ? f.inner : f));
        const fut = this.hostRuntime.async.race(elems);
        return { handled: true, value: { _isFuture: true, inner: fut } };
      }
      case 'Async_sleep': {
        const ms = this.unboxNumber(args[0]);
        const fut = this.hostRuntime.async.sleep(ms);
        return { handled: true, value: { _isFuture: true, inner: fut } };
      }
      case 'Async_yieldNow': {
        const fut = this.hostRuntime.async.yieldNow();
        return { handled: true, value: { _isFuture: true, inner: fut } };
      }
      case 'Thread_spawn': {
        const fn = args[0];
        const handle = this.hostRuntime.thread.spawn(() => this.invokeClosure(fn, []));
        return { handled: true, value: { _isThread: true, handle } };
      }
      case 'Thread_join': {
        const h = args[0];
        const res = this.hostRuntime.thread.join(h && h._isThread ? h.handle : h);
        return {
          handled: true,
          value:
            res && res.$tag === 'Ok'
              ? this.makeCtorVal('Ok', res.val)
              : this.makeCtorVal('Err', String(res?.err ?? 'Thread join failed')),
        };
      }
      case 'Thread_cpuCount':
        return { handled: true, value: this.hostRuntime.thread.cpuCount() };
      case 'Thread_currentId':
        return { handled: true, value: this.hostRuntime.thread.currentId() };
      case 'Thread_yieldNow':
        this.hostRuntime.thread.yieldNow();
        return { handled: true, value: 0 };
      case 'Channel_unbounded':
        return { handled: true, value: this.hostRuntime.channel.unbounded() };
      case 'Channel_bounded':
        return { handled: true, value: this.hostRuntime.channel.bounded(this.unboxNumber(args[0])) };
      case 'Channel_send':
        return { handled: true, value: Boolean(this.hostRuntime.channel.send(args[0], args[1])) };
      case 'Channel_recv': {
        const opt = this.hostRuntime.channel.recv(args[0]);
        return {
          handled: true,
          value: opt && opt.$tag === 'Some' ? this.makeCtorVal('Some', opt.val) : this.makeCtorVal('None'),
        };
      }
      case 'Channel_tryRecv': {
        const opt = this.hostRuntime.channel.tryRecv(args[0]);
        return {
          handled: true,
          value: opt && opt.$tag === 'Some' ? this.makeCtorVal('Some', opt.val) : this.makeCtorVal('None'),
        };
      }
      case 'Channel_close':
        this.hostRuntime.channel.close(args[0]);
        return { handled: true, value: 0 };
      case 'Channel_isClosed':
        return { handled: true, value: this.hostRuntime.channel.isClosed(args[0]) };
      case 'Channel_len':
        return { handled: true, value: this.hostRuntime.channel.len(args[0]) };
      case 'Sync_newMutex':
        return { handled: true, value: this.hostRuntime.sync.newMutex(args[0]) };
      case 'Sync_withLock': {
        const fn = args[1];
        return {
          handled: true,
          value: this.hostRuntime.sync.withLock(args[0], val => this.invokeClosure(fn, [val])),
        };
      }
      case 'Sync_get':
        return { handled: true, value: this.hostRuntime.sync.get(args[0]) };
      case 'Sync_set':
        this.hostRuntime.sync.set(args[0], args[1]);
        return { handled: true, value: 0 };
      case 'Sync_update': {
        const fn = args[1];
        return {
          handled: true,
          value: this.hostRuntime.sync.update(args[0], val => this.invokeClosure(fn, [val])),
        };
      }
      case 'Sync_newAtomic':
        return { handled: true, value: this.hostRuntime.sync.newAtomic(this.unboxNumber(args[0])) };
      case 'Sync_load':
        return { handled: true, value: this.hostRuntime.sync.load(args[0]) };
      case 'Sync_store':
        this.hostRuntime.sync.store(args[0], this.unboxNumber(args[1]));
        return { handled: true, value: 0 };
      case 'Sync_add':
        return { handled: true, value: this.hostRuntime.sync.add(args[0], this.unboxNumber(args[1])) };
      case 'Sync_compareAndSwap':
        return {
          handled: true,
          value: this.hostRuntime.sync.compareAndSwap(
            args[0],
            this.unboxNumber(args[1]),
            this.unboxNumber(args[2])
          ),
        };
      case 'FS_writeFile':
      case 'write_file': {
        const path = this.unwrapString(args[0]);
        const content = this.unwrapString(args[1]);
        this.virtualFiles.set(path, content);
        if (this.onWriteFile) this.onWriteFile(path, content);
        return { handled: true, value: 0 };
      }
      case 'FS_exists': {
        const p = this.unwrapString(args[0]);
        if (this.virtualFiles.has(p)) return { handled: true, value: true };
        try {
          const fs =
            typeof process !== 'undefined' && typeof (process as any).getBuiltinModule === 'function'
              ? (process as any).getBuiltinModule('fs')
              : null;
          return { handled: true, value: fs ? Boolean(fs.existsSync(p)) : false };
        } catch {
          return { handled: true, value: false };
        }
      }
      case 'FS_readDir': {
        const p = this.unwrapString(args[0]);
        try {
          const fs =
            typeof process !== 'undefined' && typeof (process as any).getBuiltinModule === 'function'
              ? (process as any).getBuiltinModule('fs')
              : null;
          const entries = fs ? fs.readdirSync(p) : [];
          return { handled: true, value: this.makeArrayObject(entries) };
        } catch {
          return { handled: true, value: this.makeArrayObject([]) };
        }
      }
      case 'FS_mkdir': {
        const p = this.unwrapString(args[0]);
        try {
          const fs =
            typeof process !== 'undefined' && typeof (process as any).getBuiltinModule === 'function'
              ? (process as any).getBuiltinModule('fs')
              : null;
          if (!fs) return { handled: true, value: false };
          fs.mkdirSync(p, { recursive: true });
          return { handled: true, value: true };
        } catch {
          return { handled: true, value: false };
        }
      }
      case 'FS_remove': {
        const p = this.unwrapString(args[0]);
        this.virtualFiles.delete(p);
        try {
          const fs =
            typeof process !== 'undefined' && typeof (process as any).getBuiltinModule === 'function'
              ? (process as any).getBuiltinModule('fs')
              : null;
          if (!fs) return { handled: true, value: false };
          fs.rmSync(p, { force: true, recursive: false });
          return { handled: true, value: true };
        } catch {
          return { handled: true, value: false };
        }
      }
      case 'String_charCodeAt':
      case 'char_code': {
        const str = this.unwrapString(args[0]);
        const idx = args.length >= 2 ? Math.trunc(this.unboxNumber(args[1])) : 0;
        if (idx < 0 || idx >= str.length) return { handled: true, value: -1 };
        return { handled: true, value: str.charCodeAt(idx) };
      }
      case 'String_fromCharCode':
      case 'from_char_code': {
        const code = Math.trunc(this.unboxNumber(args[0]));
        return { handled: true, value: String.fromCharCode(code) };
      }
      case '_tl_print_str': {
        const str = this.unwrapString(args[0]);
        this.appendStdout(str);
        return { handled: true, value: 0 };
      }
      case '_tl_println_str': {
        const str = this.unwrapString(args[0]);
        this.appendStdout(`${str}\n`);
        return { handled: true, value: 0 };
      }
      case '_tl_print_num': {
        const n = this.unboxNumber(args[0]);
        this.appendStdout(Number.isNaN(n) ? 'NaN' : String(n));
        return { handled: true, value: 0 };
      }
      case '_tl_println_num': {
        const n = this.unboxNumber(args[0]);
        this.appendStdout(`${Number.isNaN(n) ? 'NaN' : String(n)}\n`);
        return { handled: true, value: 0 };
      }
      case '_tl_print_bool': {
        const b = this.unboxBool(args[0]);
        this.appendStdout(b ? 'true' : 'false');
        return { handled: true, value: 0 };
      }
      case '_tl_println_bool': {
        const b = this.unboxBool(args[0]);
        this.appendStdout(b ? 'true\n' : 'false\n');
        return { handled: true, value: 0 };
      }
      case 'puts': {
        const str = this.unwrapString(args[0]);
        this.stdout.push(str);
        if (this.onStdout) this.onStdout(str + '\n');
        return { handled: true, value: str.length + 1 };
      }
      case 'putchar': {
        const ch = String.fromCharCode(Number(args[0] || 0));
        if (this.onStdout) this.onStdout(ch);
        this.currentStdoutBuffer += ch;
        if (ch === '\n') {
          this.stdout.push(this.currentStdoutBuffer.slice(0, -1));
          this.currentStdoutBuffer = '';
        }
        return { handled: true, value: 1 };
      }
      case 'sprintf': {
        const dest = args[0];
        const fmt = this.unwrapString(args[1]);
        const formatted = this.formatPrintf(fmt, args.slice(2));
        if (dest && typeof dest === 'object') {
          dest._str = formatted;
        }
        return { handled: true, value: formatted.length };
      }
      case 'printf': {
        const fmt = this.unwrapString(args[0]);
        const formatted = this.formatPrintf(fmt, args.slice(1));
        this.appendStdout(formatted);
        return { handled: true, value: formatted.length };
      }

      // Math & Time
      case 'llvm.sqrt.f64':
      case 'sqrt':
      case 'math_sqrt':
      case 'Math_sqrt':
        return { handled: true, value: Math.sqrt(this.unboxNumber(args[0])) };
      case 'llvm.pow.f64':
      case 'pow':
      case 'math_pow':
      case 'Math_pow':
        return { handled: true, value: Math.pow(this.unboxNumber(args[0]), this.unboxNumber(args[1])) };
      case 'llvm.fabs.f64':
      case 'fabs':
      case 'abs':
      case 'math_abs':
      case 'Math_abs':
        return { handled: true, value: Math.abs(this.unboxNumber(args[0])) };
      case 'llvm.floor.f64':
      case 'floor':
      case 'math_floor':
      case 'Math_floor':
        return { handled: true, value: Math.floor(this.unboxNumber(args[0])) };
      case 'llvm.ceil.f64':
      case 'ceil':
      case 'math_ceil':
      case 'Math_ceil':
        return { handled: true, value: Math.ceil(this.unboxNumber(args[0])) };
      case 'llvm.sin.f64':
      case 'sin':
      case 'math_sin':
      case 'Math_sin':
        return { handled: true, value: Math.sin(this.unboxNumber(args[0])) };
      case 'llvm.cos.f64':
      case 'cos':
      case 'math_cos':
      case 'Math_cos':
        return { handled: true, value: Math.cos(this.unboxNumber(args[0])) };
      case 'llvm.round.f64':
      case 'round':
      case 'Math_round': {
        const x = this.unboxNumber(args[0]);
        if (!Number.isFinite(x)) return { handled: true, value: x };
        const t = Math.trunc(x);
        const frac = x - t;
        const res = frac >= 0.5 ? t + 1 : frac <= -0.5 ? t - 1 : t;
        return { handled: true, value: res };
      }
      case 'Math_min':
      case 'min':
        return { handled: true, value: Math.min(this.unboxNumber(args[0]), this.unboxNumber(args[1])) };
      case 'Math_max':
      case 'max':
        return { handled: true, value: Math.max(this.unboxNumber(args[0]), this.unboxNumber(args[1])) };
      case 'Math_log':
      case 'log':
        return { handled: true, value: Math.log(this.unboxNumber(args[0])) };
      case 'Math_atan2':
      case 'atan2':
        return { handled: true, value: Math.atan2(this.unboxNumber(args[0]), this.unboxNumber(args[1])) };
      case 'Math_tan':
      case 'tan':
        return { handled: true, value: Math.tan(this.unboxNumber(args[0])) };
      case 'Math_asin':
      case 'asin':
        return { handled: true, value: Math.asin(this.unboxNumber(args[0])) };
      case 'Math_acos':
      case 'acos':
        return { handled: true, value: Math.acos(this.unboxNumber(args[0])) };
      case 'Math_atan':
      case 'atan':
        return { handled: true, value: Math.atan(this.unboxNumber(args[0])) };
      case 'Math_hypot':
      case 'hypot':
        return { handled: true, value: Math.hypot(this.unboxNumber(args[0]), this.unboxNumber(args[1])) };
      case 'Math_clamp':
      case 'clamp': {
        const x = this.unboxNumber(args[0]);
        const lo = this.unboxNumber(args[1]);
        const hi = this.unboxNumber(args[2]);
        return { handled: true, value: x < lo ? lo : x > hi ? hi : x };
      }
      case 'Math_lerp':
      case 'lerp': {
        const a = this.unboxNumber(args[0]);
        const b = this.unboxNumber(args[1]);
        const t = this.unboxNumber(args[2]);
        return { handled: true, value: a + (b - a) * t };
      }
      case 'Math_sign':
      case 'sign':
        return { handled: true, value: Math.sign(this.unboxNumber(args[0])) };
      case 'Math_trunc':
      case 'trunc':
        return { handled: true, value: Math.trunc(this.unboxNumber(args[0])) };
      case 'Math_fract':
      case 'fract': {
        const x = this.unboxNumber(args[0]);
        return { handled: true, value: x - Math.floor(x) };
      }
      case 'Math_degToRad':
      case 'degToRad':
        return { handled: true, value: this.unboxNumber(args[0]) * (Math.PI / 180) };
      case 'Math_radToDeg':
      case 'radToDeg':
        return { handled: true, value: this.unboxNumber(args[0]) * (180 / Math.PI) };
      case 'Math_bitwise_and':
        return { handled: true, value: this.unboxNumber(args[0]) & this.unboxNumber(args[1]) };
      case 'Math_bitwise_or':
        return { handled: true, value: this.unboxNumber(args[0]) | this.unboxNumber(args[1]) };
      case 'Math_bitwise_xor':
        return { handled: true, value: this.unboxNumber(args[0]) ^ this.unboxNumber(args[1]) };
      case 'Math_bitwise_not':
        return { handled: true, value: ~this.unboxNumber(args[0]) };
      case 'Math_bitwise_shl':
        return { handled: true, value: this.unboxNumber(args[0]) << this.unboxNumber(args[1]) };
      case 'Math_bitwise_shr':
        return { handled: true, value: this.unboxNumber(args[0]) >> this.unboxNumber(args[1]) };
      case 'Math_random':
      case 'random':
        return { handled: true, value: Math.random() };
      case 'Date_now':
      case 'time_now':
        return { handled: true, value: Date.now() };

      // Path Module
      case 'Path_join':
        return { handled: true, value: pathJoin(this.unwrapString(args[0]), this.unwrapString(args[1])) };
      case 'Path_joinAll': {
        const elems = this.extractArrayElements(args[0]).map(v => this.unwrapString(v));
        return { handled: true, value: pathJoinAll(elems) };
      }
      case 'Path_normalize':
        return { handled: true, value: pathNormalize(this.unwrapString(args[0])) };
      case 'Path_dirname':
        return { handled: true, value: pathDirname(this.unwrapString(args[0])) };
      case 'Path_basename':
        return { handled: true, value: pathBasename(this.unwrapString(args[0])) };
      case 'Path_extname':
        return { handled: true, value: pathExtname(this.unwrapString(args[0])) };
      case 'Path_stem':
        return { handled: true, value: pathStem(this.unwrapString(args[0])) };
      case 'Path_withExt':
        return { handled: true, value: pathWithExt(this.unwrapString(args[0]), this.unwrapString(args[1])) };
      case 'Path_isAbsolute':
        return { handled: true, value: pathIsAbsolute(this.unwrapString(args[0])) };
      case 'Path_split':
        return { handled: true, value: this.makeArrayObject(pathSplit(this.unwrapString(args[0]))) };

      // Base64 Module
      case 'Base64_encode':
        return { handled: true, value: base64Encode(this.unwrapString(args[0])) };
      case 'Base64_decode':
        return { handled: true, value: base64Decode(this.unwrapString(args[0])) };
      case 'Base64_encodeUrl':
        return { handled: true, value: base64EncodeUrl(this.unwrapString(args[0])) };
      case 'Base64_decodeUrl':
        return { handled: true, value: base64DecodeUrl(this.unwrapString(args[0])) };
      case 'Base64_isValid':
        return { handled: true, value: base64IsValid(this.unwrapString(args[0])) };

      // URL Module
      case 'URL_parse': {
        const p = urlParse(this.unwrapString(args[0]));
        return { handled: true, value: this.buildLLVMRecord(p as unknown as Record<string, any>) };
      }
      case 'URL_format': {
        const rawRec = args[0] && typeof args[0] === 'object' && args[0]._isRecord && args[0]._rec ? args[0]._rec : args[0] || {};
        const parts: Record<string, string> = {};
        for (const k of ['protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash', 'origin']) {
          const fv = rawRec[k];
          parts[k] = fv !== null && fv !== undefined ? this.unwrapString(fv) : '';
        }
        return { handled: true, value: urlFormat(parts) };
      }
      case 'URL_encode':
        return { handled: true, value: urlEncode(this.unwrapString(args[0])) };
      case 'URL_decode':
        return { handled: true, value: urlDecode(this.unwrapString(args[0])) };
      case 'URL_parseQuery': {
        const ptr = this.nextHeapPtr++;
        const m = new Map<string, any>();
        for (const [k, v] of urlParseQueryPairs(this.unwrapString(args[0]))) {
          m.set(k, v);
        }
        const obj = { _ptr: ptr, _isMap: true, _map: m };
        this.heap.set(ptr, obj);
        return { handled: true, value: obj };
      }
      case 'URL_buildQuery': {
        const src = args[0];
        const entries: Array<[string, string]> = [];
        if (src && typeof src === 'object' && src._isMap && src._map instanceof Map) {
          for (const [k, v] of src._map.entries()) {
            entries.push([String(k), v !== null && v !== undefined ? this.unwrapString(v) : '']);
          }
        } else if (src && typeof src === 'object' && src._isRecord && src._rec) {
          for (const [k, v] of Object.entries(src._rec)) {
            entries.push([String(k), v !== null && v !== undefined ? this.unwrapString(v) : '']);
          }
        }
        return { handled: true, value: urlBuildQueryFromEntries(entries) };
      }
      case 'URL_getParam':
        return { handled: true, value: urlGetParam(this.unwrapString(args[0]), this.unwrapString(args[1])) };
      case 'URL_hasParam':
        return { handled: true, value: urlHasParam(this.unwrapString(args[0]), this.unwrapString(args[1])) };
      case 'URL_isValid':
        return { handled: true, value: urlIsValid(this.unwrapString(args[0])) };

      // Time Module
      case 'Time_now':
        return { handled: true, value: timeNow() };
      case 'Time_nowSeconds':
        return { handled: true, value: timeNowSeconds() };
      case 'Time_fromParts':
        return {
          handled: true,
          value: timeFromParts(
            this.unboxNumber(args[0]),
            this.unboxNumber(args[1]),
            this.unboxNumber(args[2]),
            this.unboxNumber(args[3]),
            this.unboxNumber(args[4]),
            this.unboxNumber(args[5])
          ),
        };
      case 'Time_year':
        return { handled: true, value: timeYear(this.unboxNumber(args[0])) };
      case 'Time_month':
        return { handled: true, value: timeMonth(this.unboxNumber(args[0])) };
      case 'Time_day':
        return { handled: true, value: timeDay(this.unboxNumber(args[0])) };
      case 'Time_hours':
        return { handled: true, value: timeHours(this.unboxNumber(args[0])) };
      case 'Time_minutes':
        return { handled: true, value: timeMinutes(this.unboxNumber(args[0])) };
      case 'Time_seconds':
        return { handled: true, value: timeSeconds(this.unboxNumber(args[0])) };
      case 'Time_weekday':
        return { handled: true, value: timeWeekday(this.unboxNumber(args[0])) };
      case 'Time_formatIso':
        return { handled: true, value: timeFormatIso(this.unboxNumber(args[0])) };
      case 'Time_parseIso':
        return { handled: true, value: timeParseIso(this.unwrapString(args[0])) };
      case 'Time_addSeconds':
        return { handled: true, value: timeAddSeconds(this.unboxNumber(args[0]), this.unboxNumber(args[1])) };
      case 'Time_addMinutes':
        return { handled: true, value: timeAddMinutes(this.unboxNumber(args[0]), this.unboxNumber(args[1])) };
      case 'Time_addHours':
        return { handled: true, value: timeAddHours(this.unboxNumber(args[0]), this.unboxNumber(args[1])) };
      case 'Time_addDays':
        return { handled: true, value: timeAddDays(this.unboxNumber(args[0]), this.unboxNumber(args[1])) };
      case 'Time_diffMs':
        return { handled: true, value: timeDiffMs(this.unboxNumber(args[0]), this.unboxNumber(args[1])) };
      case 'Time_sleep':
        return this.executeBuiltin('OS_sleep', args);

      // Raylib 2D Graphics, Input & Collision
      case 'Raylib_color':
      case 'Raylib_rgb': {
        const r = Math.max(0, Math.min(255, Math.round(this.unboxNumber(args[0]))));
        const g = Math.max(0, Math.min(255, Math.round(this.unboxNumber(args[1]))));
        const b = Math.max(0, Math.min(255, Math.round(this.unboxNumber(args[2]))));
        const a = name === 'Raylib_color' && args.length >= 4 ? this.unboxNumber(args[3]) : 255;
        const al = Math.max(0, Math.min(1, a / 255));
        return {
          handled: true,
          value: al >= 0.999 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${al.toFixed(3)})`,
        };
      }
      case 'Raylib_hexColor':
        return { handled: true, value: this.unwrapString(args[0]) || '#ffffff' };
      case 'Raylib_fade': {
        const col = this.unwrapString(args[0]) || '#ffffff';
        return { handled: true, value: col };
      }
      case 'Raylib_initWindow': {
        const w = this.unboxNumber(args[0]) || 800;
        const h = this.unboxNumber(args[1]) || 450;
        const title = args.length >= 3 ? this.unwrapString(args[2]) : 'TypeLang';
        this.gfxWidth = w;
        this.gfxHeight = h;
        this.gfxReady = true;
        this.appendStdout(`[Raylib] initWindow(${w}, ${h}, "${title}")\n`);
        return { handled: true, value: 0 };
      }
      case 'Raylib_closeWindow':
        this.gfxReady = false;
        return { handled: true, value: 0 };
      case 'Raylib_isWindowReady':
        return { handled: true, value: this.gfxReady };
      case 'Raylib_windowShouldClose':
        return { handled: true, value: true };
      case 'Raylib_setTargetFPS':
        return { handled: true, value: 0 };
      case 'Raylib_getScreenWidth':
        return { handled: true, value: this.gfxWidth };
      case 'Raylib_getScreenHeight':
        return { handled: true, value: this.gfxHeight };
      case 'Raylib_getFrameTime':
        return { handled: true, value: 1 / 60 };
      case 'Raylib_getFPS':
        return { handled: true, value: 60 };
      case 'Raylib_getTime':
        return { handled: true, value: 0 };
      case 'Raylib_getCanvas':
      case 'Raylib_getContext':
        return { handled: true, value: null };
      case 'Raylib_beginDrawing':
      case 'Raylib_endDrawing':
      case 'Raylib_clearBackground':
      case 'Raylib_beginMode2D':
      case 'Raylib_endMode2D':
      case 'Raylib_drawPixel':
      case 'Raylib_drawLine':
      case 'Raylib_drawLineEx':
      case 'Raylib_drawRectangle':
      case 'Raylib_drawRectangleLines':
      case 'Raylib_drawRectangleRounded':
      case 'Raylib_drawRectangleRoundedLines':
      case 'Raylib_drawRectangleGradientV':
      case 'Raylib_drawRectangleGradientH':
      case 'Raylib_drawCircle':
      case 'Raylib_drawCircleLines':
      case 'Raylib_drawCircleGradient':
      case 'Raylib_drawEllipse':
      case 'Raylib_drawRing':
      case 'Raylib_drawTriangle':
      case 'Raylib_drawTriangleLines':
      case 'Raylib_drawPoly':
      case 'Raylib_drawPolyLines':
      case 'Raylib_drawGrid':
      case 'Raylib_drawText':
      case 'Raylib_drawTextEx':
      case 'Raylib_drawFPS':
      case 'Raylib_playSound':
        return { handled: true, value: 0 };
      case 'Raylib_runLoop': {
        const cb = args[0];
        const rawFrames =
          typeof process !== 'undefined' && process.env && process.env.TL_HEADLESS_FRAMES
            ? parseInt(process.env.TL_HEADLESS_FRAMES, 10)
            : 1;
        const frames = Number.isFinite(rawFrames) && rawFrames >= 1 ? Math.min(rawFrames, 1000) : 1;
        if (cb) {
          for (let f = 0; f < frames; f++) {
            this.invokeClosure(cb, []);
          }
        }
        return { handled: true, value: 0 };
      }
      case 'Raylib_measureText': {
        const s = this.unwrapString(args[0]);
        const sz = this.unboxNumber(args[1]) || 14;
        return { handled: true, value: s.length * sz * 0.6 };
      }
      case 'Raylib_isKeyDown':
      case 'Raylib_isKeyPressed':
      case 'Raylib_isKeyReleased':
      case 'Raylib_isMouseButtonDown':
      case 'Raylib_isMouseButtonPressed':
      case 'Raylib_isMouseButtonReleased':
        return { handled: true, value: false };
      case 'Raylib_getKeyPressed':
      case 'Raylib_getMouseX':
      case 'Raylib_getMouseY':
      case 'Raylib_getMouseDeltaX':
      case 'Raylib_getMouseDeltaY':
      case 'Raylib_getMouseWheelMove':
        return { handled: true, value: 0 };
      case 'Raylib_getCharPressed':
        return { handled: true, value: '' };
      case 'Raylib_checkCollisionRecs': {
        const [x1, y1, w1, h1, x2, y2, w2, h2] = args.map(a => this.unboxNumber(a));
        return { handled: true, value: x1 < x2 + w2 && x1 + w1 > x2 && y1 < y2 + h2 && y1 + h1 > y2 };
      }
      case 'Raylib_checkCollisionCircles': {
        const [x1, y1, r1, x2, y2, r2] = args.map(a => this.unboxNumber(a));
        const dx = x2 - x1;
        const dy = y2 - y1;
        return { handled: true, value: dx * dx + dy * dy <= (r1 + r2) * (r1 + r2) };
      }
      case 'Raylib_checkCollisionCircleRec': {
        const [cx, cy, r, rx, ry, rw, rh] = args.map(a => this.unboxNumber(a));
        const nx = Math.max(rx, Math.min(cx, rx + rw));
        const ny = Math.max(ry, Math.min(cy, ry + rh));
        const dx = cx - nx;
        const dy = cy - ny;
        return { handled: true, value: dx * dx + dy * dy <= r * r };
      }
      case 'Raylib_checkCollisionPointRec': {
        const [px, py, rx, ry, rw, rh] = args.map(a => this.unboxNumber(a));
        return { handled: true, value: px >= rx && px <= rx + rw && py >= ry && py <= ry + rh };
      }
      case 'Raylib_checkCollisionPointCircle': {
        const [px, py, cx, cy, r] = args.map(a => this.unboxNumber(a));
        const dx = px - cx;
        const dy = py - cy;
        return { handled: true, value: dx * dx + dy * dy <= r * r };
      }

      // ImGui Immediate-Mode GUI
      case 'ImGui_init': {
        const w = this.unboxNumber(args[0]) || 800;
        const h = this.unboxNumber(args[1]) || 500;
        const title = args.length >= 3 ? this.unwrapString(args[2]) : 'TypeLang ImGui';
        this.gfxWidth = w;
        this.gfxHeight = h;
        this.gfxReady = true;
        this.appendStdout(`[ImGui] init(${w}, ${h}, "${title}")\n`);
        return { handled: true, value: 0 };
      }
      case 'ImGui_newFrame':
      case 'ImGui_end':
      case 'ImGui_render':
      case 'ImGui_sameLine':
      case 'ImGui_spacing':
      case 'ImGui_indent':
      case 'ImGui_unindent':
      case 'ImGui_columns':
      case 'ImGui_nextColumn':
      case 'ImGui_separator':
      case 'ImGui_text':
      case 'ImGui_textColored':
      case 'ImGui_textDisabled':
      case 'ImGui_textWrapped':
      case 'ImGui_bulletText':
      case 'ImGui_labelText':
      case 'ImGui_progressBar':
      case 'ImGui_plotLines':
      case 'ImGui_plotHistogram':
        return { handled: true, value: 0 };
      case 'ImGui_begin':
        return { handled: true, value: true };
      case 'ImGui_runLoop': {
        const cb = args[0];
        const rawFrames =
          typeof process !== 'undefined' && process.env && process.env.TL_HEADLESS_FRAMES
            ? parseInt(process.env.TL_HEADLESS_FRAMES, 10)
            : 1;
        const frames = Number.isFinite(rawFrames) && rawFrames >= 1 ? Math.min(rawFrames, 1000) : 1;
        if (cb) {
          for (let f = 0; f < frames; f++) {
            this.invokeClosure(cb, []);
          }
        }
        return { handled: true, value: 0 };
      }
      case 'ImGui_setTheme':
        this.imguiTheme = this.unwrapString(args[0]) || 'indigo';
        return { handled: true, value: 0 };
      case 'ImGui_getTheme':
        return { handled: true, value: this.imguiTheme };
      case 'ImGui_wantCaptureMouse':
      case 'ImGui_wantCaptureKeyboard':
      case 'ImGui_isItemHovered':
      case 'ImGui_button':
      case 'ImGui_smallButton':
      case 'ImGui_coloredButton':
      case 'ImGui_radioButton':
        return { handled: true, value: false };
      case 'ImGui_checkbox':
      case 'ImGui_collapsingHeader':
        return { handled: true, value: this.unboxBool(args[1]) };
      case 'ImGui_sliderFloat':
      case 'ImGui_dragFloat':
        return { handled: true, value: this.unboxNumber(args[1]) };
      case 'ImGui_sliderInt':
      case 'ImGui_combo':
        return { handled: true, value: Math.round(this.unboxNumber(args[1])) };
      case 'ImGui_inputText':
        return { handled: true, value: args.length >= 2 ? this.unwrapString(args[1]) : '' };
      case 'ImGui_colorEdit':
        return { handled: true, value: (args.length >= 2 ? this.unwrapString(args[1]) : '') || '#6366f1' };
      case 'ImGui_tabBar':
        return { handled: true, value: Math.round(this.unboxNumber(args[2])) };

      default:
        return { handled: false, value: 0 };
    }
  }

  private executeInstruction(
    inst: string,
    frame: StackFrame,
    previousBlock: string
  ): { kind: 'continue' } | { kind: 'br'; targetBlock: string } | { kind: 'ret'; value: any } {
    this.pendingCtorHint = null;
    let raw = inst;
    const commentIdx = raw.indexOf(';');
    if (commentIdx !== -1) {
      const commentText = raw.slice(commentIdx + 1).trim();
      const ctorMatch = commentText.match(/^ctor:([a-zA-Z0-9_.$]+)/);
      if (ctorMatch) {
        this.pendingCtorHint = ctorMatch[1];
      }
      raw = raw.slice(0, commentIdx);
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      return { kind: 'continue' };
    }

    if (trimmed.startsWith('ret ')) {
      if (trimmed === 'ret void') {
        return { kind: 'ret', value: undefined };
      }
      const parts = trimmed.slice(4).trim().split(/\s+/);
      const valToken = parts.length > 1 ? parts[parts.length - 1] : parts[0];
      const val = this.resolveValue(valToken, frame);
      return { kind: 'ret', value: val };
    }

    if (trimmed.startsWith('br label %')) {
      const target = trimmed.slice('br label %'.length).trim();
      return { kind: 'br', targetBlock: target };
    }

    if (trimmed.startsWith('br i1 ')) {
      const match = trimmed.match(/^br\s+i1\s+([^,]+),\s+label\s+%([^,]+),\s+label\s+%([^,\s]+)/);
      if (match) {
        const condVal = this.resolveValue(match[1].trim(), frame);
        const thenBlock = match[2].trim();
        const elseBlock = match[3].trim();
        const target = this.unboxBool(condVal) ? thenBlock : elseBlock;
        return { kind: 'br', targetBlock: target };
      }
    }

    if (trimmed.startsWith('switch ')) {
      const headerMatch = trimmed.match(/^switch\s+[a-zA-Z0-9_*%]+\s+([^,]+),\s+label\s+%([^\s\[]+)\s*\[(.*)\]/);
      if (headerMatch) {
        const tagVal = this.unboxNumber(this.resolveValue(headerMatch[1].trim(), frame));
        const defaultBlock = headerMatch[2].trim();
        const casesStr = headerMatch[3].trim();

        let chosenBlock = defaultBlock;
        const caseRegex = /i32\s+(-?\d+),\s+label\s+%([a-zA-Z0-9_.]+)/g;
        let caseMatch: RegExpExecArray | null;
        while ((caseMatch = caseRegex.exec(casesStr)) !== null) {
          const caseVal = parseInt(caseMatch[1], 10);
          const caseBlock = caseMatch[2];
          if (tagVal === caseVal) {
            chosenBlock = caseBlock;
            break;
          }
        }
        return { kind: 'br', targetBlock: chosenBlock };
      }
    }

    const eqIdx = trimmed.indexOf('=');
    if (eqIdx !== -1 && !trimmed.startsWith('store ') && !trimmed.startsWith('call ')) {
      const destReg = trimmed.slice(0, eqIdx).trim().replace(/^%/, '');
      const rhs = trimmed.slice(eqIdx + 1).trim();

      if (rhs.startsWith('phi ')) {
        const rest = rhs.slice(4).trim();
        const typeEnd = rest.indexOf('[');
        const pairsStr = rest.slice(typeEnd);
        const pairRegex = /\[\s*([^,]+),\s*%([^\]]+)\s*\]/g;
        let pMatch: RegExpExecArray | null;
        let resolvedVal: any = 0;

        while ((pMatch = pairRegex.exec(pairsStr)) !== null) {
          const valToken = pMatch[1].trim();
          const fromLabel = pMatch[2].trim();
          if (fromLabel === previousBlock) {
            resolvedVal = this.resolveValue(valToken, frame);
            break;
          }
        }
        frame.locals.set(destReg, resolvedVal);
        return { kind: 'continue' };
      }

      if (rhs.startsWith('alloca ')) {
        if (/^alloca\s+\[\d+\s+x\s+ptr\]/.test(rhs)) {
          const argvObj = { _ptr: this.nextHeapPtr++, _data: {} as Record<number, any>, _isArgvBuf: true };
          frame.locals.set(destReg, argvObj);
          return { kind: 'continue' };
        }
        frame.allocas.set(destReg, { value: 0 });
        frame.locals.set(destReg, destReg);
        return { kind: 'continue' };
      }

      if (rhs.startsWith('load ')) {
        const match = rhs.match(/^load\s+[^,]+,\s+[^,]+\s+([%@a-zA-Z0-9_.]+)/);
        if (match) {
          const ptrName = match[1].trim().replace(/^[%@]/, '');
          let loadedVal: any = 0;
          if (frame.allocas.has(ptrName)) {
            loadedVal = frame.allocas.get(ptrName).value;
          } else if (frame.locals.has(ptrName)) {
            const loc = frame.locals.get(ptrName);
            if (typeof loc === 'object' && loc !== null) {
              if ('_arrayRef' in loc && loc._arrayRef) {
                loadedVal = loc._fieldIdx === 0 ? loc._arrayRef._len : loc._arrayRef._dataPtr;
              } else if ('_structRef' in loc && loc._structRef) {
                loadedVal = loc._fieldIdx === 0 ? loc._structRef.tag : loc._structRef.payload;
              } else if ('_bufRef' in loc && loc._bufRef) {
                loadedVal =
                  loc._bufRef._data && loc._offset in loc._bufRef._data
                    ? loc._bufRef._data[loc._offset]
                    : loc._bufRef._ownerArr?._isNumArray
                    ? 0
                    : null;
              } else if ('value' in loc && !('_boxed' in loc)) {
                loadedVal = loc.value;
              } else {
                loadedVal = loc;
              }
            } else if (typeof loc === 'number' && this.heap.has(loc)) {
              loadedVal = this.heap.get(loc);
            } else {
              loadedVal = loc;
            }
          } else if (this.globals.has(ptrName)) {
            loadedVal = this.globals.get(ptrName);
          }
          frame.locals.set(destReg, loadedVal);
        }
        return { kind: 'continue' };
      }

      if (rhs.startsWith('call ')) {
        const res = this.executeCall(rhs, frame);
        frame.locals.set(destReg, res);
        return { kind: 'continue' };
      }

      if (
        rhs.startsWith('fadd ') ||
        rhs.startsWith('fsub ') ||
        rhs.startsWith('fmul ') ||
        rhs.startsWith('fdiv ') ||
        rhs.startsWith('frem ')
      ) {
        const parts = rhs.split(/\s+/);
        const op = parts[0];
        const v1 = this.unboxNumber(this.resolveValue(parts[2].replace(/,$/, ''), frame));
        const v2 = this.unboxNumber(this.resolveValue(parts[3], frame));
        let res = 0;
        if (op === 'fadd') res = v1 + v2;
        else if (op === 'fsub') res = v1 - v2;
        else if (op === 'fmul') res = v1 * v2;
        else if (op === 'fdiv') res = v2 !== 0 ? v1 / v2 : 0;
        else if (op === 'frem') res = v1 % v2;
        frame.locals.set(destReg, res);
        return { kind: 'continue' };
      }

      if (
        rhs.startsWith('add ') ||
        rhs.startsWith('sub ') ||
        rhs.startsWith('mul ') ||
        rhs.startsWith('sdiv ') ||
        rhs.startsWith('srem ')
      ) {
        const parts = rhs.split(/\s+/);
        const op = parts[0];
        const v1 = this.unboxNumber(this.resolveValue(parts[2].replace(/,$/, ''), frame));
        const v2 = this.unboxNumber(this.resolveValue(parts[3], frame));
        let res = 0;
        if (op === 'add') res = v1 + v2;
        else if (op === 'sub') res = v1 - v2;
        else if (op === 'mul') res = v1 * v2;
        else if (op === 'sdiv') res = v2 !== 0 ? Math.trunc(v1 / v2) : 0;
        else if (op === 'srem') res = v1 % v2;
        frame.locals.set(destReg, res);
        return { kind: 'continue' };
      }

      if (rhs.startsWith('fneg ')) {
        const parts = rhs.split(/\s+/);
        const v = this.unboxNumber(this.resolveValue(parts[2], frame));
        frame.locals.set(destReg, -v);
        return { kind: 'continue' };
      }

      if (rhs.startsWith('fcmp ')) {
        const parts = rhs.split(/\s+/);
        const cond = parts[1];
        const v1 = this.unboxNumber(this.resolveValue(parts[3].replace(/,$/, ''), frame));
        const v2 = this.unboxNumber(this.resolveValue(parts[4], frame));
        let cmp = false;
        if (cond === 'oeq' || cond === 'ueq') cmp = v1 === v2;
        else if (cond === 'one' || cond === 'une') cmp = v1 !== v2;
        else if (cond === 'olt' || cond === 'ult') cmp = v1 < v2;
        else if (cond === 'ole' || cond === 'ule') cmp = v1 <= v2;
        else if (cond === 'ogt' || cond === 'ugt') cmp = v1 > v2;
        else if (cond === 'oge' || cond === 'uge') cmp = v1 >= v2;
        frame.locals.set(destReg, cmp);
        return { kind: 'continue' };
      }

      if (rhs.startsWith('icmp ')) {
        const parts = rhs.split(/\s+/);
        const cond = parts[1];
        const raw1 = this.resolveValue(parts[3].replace(/,$/, ''), frame);
        const raw2 = this.resolveValue(parts[4], frame);
        const v1 = typeof raw1 === 'boolean' ? (raw1 ? 1 : 0) : this.unboxNumber(raw1);
        const v2 = typeof raw2 === 'boolean' ? (raw2 ? 1 : 0) : this.unboxNumber(raw2);
        let cmp = false;
        if (cond === 'eq') cmp = v1 === v2;
        else if (cond === 'ne') cmp = v1 !== v2;
        else if (cond === 'slt' || cond === 'ult') cmp = v1 < v2;
        else if (cond === 'sle' || cond === 'ule') cmp = v1 <= v2;
        else if (cond === 'sgt' || cond === 'ugt') cmp = v1 > v2;
        else if (cond === 'sge' || cond === 'uge') cmp = v1 >= v2;
        frame.locals.set(destReg, cmp);
        return { kind: 'continue' };
      }

      if (rhs.startsWith('and ') || rhs.startsWith('or ') || rhs.startsWith('xor ')) {
        const parts = rhs.split(/\s+/);
        const op = parts[0];
        const v1 = this.resolveValue(parts[2].replace(/,$/, ''), frame);
        const v2 = this.resolveValue(parts[3], frame);
        let res: any = false;
        if (op === 'and') res = this.unboxBool(v1) && this.unboxBool(v2);
        else if (op === 'or') res = this.unboxBool(v1) || this.unboxBool(v2);
        else if (op === 'xor') res = this.unboxBool(v1) !== this.unboxBool(v2);
        frame.locals.set(destReg, res);
        return { kind: 'continue' };
      }

      if (rhs.startsWith('select ')) {
        const match = rhs.match(/^select\s+i1\s+([^,]+),\s+[^,]+\s+([^,]+),\s+[^,]+\s+(.+)$/);
        if (match) {
          const condVal = this.unboxBool(this.resolveValue(match[1].trim(), frame));
          const v1 = this.resolveValue(match[2].trim(), frame);
          const v2 = this.resolveValue(match[3].trim(), frame);
          frame.locals.set(destReg, condVal ? v1 : v2);
        }
        return { kind: 'continue' };
      }

      if (
        rhs.startsWith('bitcast ') ||
        rhs.startsWith('inttoptr ') ||
        rhs.startsWith('ptrtoint ') ||
        rhs.startsWith('zext ') ||
        rhs.startsWith('sext ') ||
        rhs.startsWith('trunc ') ||
        rhs.startsWith('sitofp ') ||
        rhs.startsWith('fptosi ') ||
        rhs.startsWith('uitofp ') ||
        rhs.startsWith('fptoui ') ||
        rhs.startsWith('fpext ') ||
        rhs.startsWith('fptrunc ')
      ) {
        const toIdx = rhs.lastIndexOf(' to ');
        const srcPart = toIdx !== -1 ? rhs.slice(0, toIdx).trim() : rhs;
        const dstType = toIdx !== -1 ? rhs.slice(toIdx + 4).trim() : '';
        const srcTokens = srcPart.split(/\s+/);
        const srcValToken = srcTokens[srcTokens.length - 1];
        let val = this.resolveValue(srcValToken, frame);
        if (rhs.startsWith('uitofp ') || rhs.startsWith('sitofp ')) {
          val = this.unboxNumber(val);
        } else if (rhs.startsWith('fptosi ') || rhs.startsWith('fptoui ')) {
          val = Math.trunc(this.unboxNumber(val));
        } else if (rhs.startsWith('zext ') || rhs.startsWith('sext ')) {
          if (typeof val === 'boolean') val = val ? 1 : 0;
        } else if (rhs.startsWith('trunc ') && dstType === 'i1') {
          val = this.unboxBool(val);
        }
        frame.locals.set(destReg, val);
        return { kind: 'continue' };
      }

      if (rhs.startsWith('getelementptr ')) {
        if (rhs.includes('@')) {
          const match = rhs.match(/@([a-zA-Z0-9_.]+)/);
          if (match) {
            const sym = match[1];
            frame.locals.set(
              destReg,
              this.stringConstants.has(sym)
                ? this.stringConstants.get(sym)
                : this.globals.has(sym)
                ? this.globals.get(sym)
                : sym
            );
          }
        } else if (rhs.includes('%struct.GADTValue')) {
          const match = rhs.match(/%struct\.GADTValue(?:\*|,\s+ptr)\s+([%a-zA-Z0-9_.]+),\s+i32\s+0,\s+i32\s+(\d+)/);
          if (match) {
            const structVal = this.resolveValue(match[1], frame);
            const fieldIdx = parseInt(match[2], 10);
            frame.locals.set(destReg, { _structRef: structVal, _fieldIdx: fieldIdx });
          }
        } else if (rhs.includes('%struct.Array')) {
          const match = rhs.match(/%struct\.Array(?:\*|,\s+ptr)\s+([%a-zA-Z0-9_.]+),\s+i32\s+0,\s+i32\s+(\d+)/);
          if (match) {
            const arrVal = this.resolveValue(match[1], frame);
            const fieldIdx = parseInt(match[2], 10);
            frame.locals.set(destReg, { _arrayRef: arrVal, _fieldIdx: fieldIdx });
          }
        } else {
          const argvMatch = rhs.match(
            /getelementptr\s+(?:inbounds\s+)?\[\d+\s+x\s+ptr\],\s+ptr\s+([%@a-zA-Z0-9_.]+),\s+i(?:32|64)\s+0,\s+i(?:32|64)\s+([%@\-a-zA-Z0-9_.]+)/
          );
          if (argvMatch) {
            const bufVal = this.resolveValue(argvMatch[1], frame);
            const offset = Math.trunc(this.unboxNumber(this.resolveValue(argvMatch[2], frame)));
            frame.locals.set(destReg, { _bufRef: bufVal, _offset: offset });
          } else {
            const opaqueBufMatch = rhs.match(
              /getelementptr\s+(?:inbounds\s+)?(?:ptr|double),\s+ptr\s+([%@a-zA-Z0-9_.]+),\s+i(?:32|64)\s+([%@\-a-zA-Z0-9_.]+)/
            );
            if (opaqueBufMatch) {
              const bufVal = this.resolveValue(opaqueBufMatch[1], frame);
              const offset = Math.trunc(this.unboxNumber(this.resolveValue(opaqueBufMatch[2], frame)));
              frame.locals.set(destReg, { _bufRef: bufVal, _offset: offset });
            } else {
              const bufMatch = rhs.match(
                /getelementptr\s+(?:inbounds\s+)?i8\*,\s+i8\*\*\s+([%@a-zA-Z0-9_.]+),\s+i(?:32|64)\s+([%@\-a-zA-Z0-9_.]+)/
              );
              if (bufMatch) {
                const bufVal = this.resolveValue(bufMatch[1], frame);
                const offset = Math.trunc(this.unboxNumber(this.resolveValue(bufMatch[2], frame)));
                frame.locals.set(destReg, { _bufRef: bufVal, _offset: offset });
              } else {
                const legacyMatch = rhs.match(/i8\*\s+([%a-zA-Z0-9_.]+),\s+i64\s+([%\-\da-zA-Z0-9_.]+)/);
                if (legacyMatch) {
                  const bufVal = this.resolveValue(legacyMatch[1], frame);
                  const offset = Math.trunc(this.unboxNumber(this.resolveValue(legacyMatch[2], frame)));
                  frame.locals.set(destReg, { _bufRef: bufVal, _offset: offset });
                } else {
                  frame.locals.set(destReg, destReg);
                }
              }
            }
          }
        }
        return { kind: 'continue' };
      }
    }

    if (trimmed.startsWith('store ')) {
      const match = trimmed.match(/^store\s+[^,]+\s+([^,]+),\s+[^,]+\s+([%@a-zA-Z0-9_.]+)/);
      if (match) {
        const valToken = match[1].trim();
        const destPtrToken = match[2].trim().replace(/^[%@]/, '');
        const val = this.resolveValue(valToken, frame);

        if (frame.allocas.has(destPtrToken)) {
          frame.allocas.get(destPtrToken).value = val;
        } else if (frame.locals.has(destPtrToken)) {
          const loc = frame.locals.get(destPtrToken);
          if (loc && typeof loc === 'object') {
            if ('_arrayRef' in loc && loc._arrayRef) {
              loc._arrayRef._isArray = true;
              if (loc._fieldIdx === 0) {
                loc._arrayRef._len = Number(val);
                if (!Array.isArray(loc._arrayRef._arr)) loc._arrayRef._arr = [];
              } else {
                loc._arrayRef._dataPtr = val;
                if (val && typeof val === 'object') {
                  val._ownerArr = loc._arrayRef;
                }
              }
            } else if ('_structRef' in loc && loc._structRef) {
              loc._structRef._isGADT = true;
              if (loc._fieldIdx === 0) loc._structRef.tag = Number(val);
              else loc._structRef.payload = val;
            } else if ('_bufRef' in loc && loc._bufRef) {
              loc._bufRef._data = loc._bufRef._data || {};
              loc._bufRef._data[loc._offset] = val;
              if (loc._bufRef._ownerArr) {
                loc._bufRef._ownerArr._arr = loc._bufRef._ownerArr._arr || [];
                loc._bufRef._ownerArr._arr[loc._offset] = val;
                loc._bufRef._ownerArr._len = Math.max(loc._bufRef._ownerArr._len || 0, loc._offset + 1);
              }
            } else {
              loc.value = val;
            }
          } else if (typeof loc === 'number' && this.heap.has(loc)) {
            this.heap.set(loc, val);
          }
        } else if (this.globals.has(destPtrToken)) {
          this.globals.set(destPtrToken, val);
        }
      }
      return { kind: 'continue' };
    }

    if (trimmed.startsWith('call ')) {
      this.executeCall(trimmed, frame);
      return { kind: 'continue' };
    }

    return { kind: 'continue' };
  }

  private executeCall(callStr: string, frame: StackFrame): any {
    const trimmed = callStr.trim();

    const callMatch = trimmed.match(/call\s+(?:.*?\s+)?([@%][a-zA-Z0-9_.\-]+)\s*\((.*)\)$/s);
    let calleeToken = '';
    let argsSubstring = '';

    if (callMatch) {
      calleeToken = callMatch[1].replace(/^@/, '');
      argsSubstring = callMatch[2].trim();
    } else {
      const lastOpenParen = trimmed.lastIndexOf('(');
      const lastCloseParen = trimmed.lastIndexOf(')');

      if (lastOpenParen === -1 || lastCloseParen <= lastOpenParen) {
        return 0;
      }

      argsSubstring = trimmed.slice(lastOpenParen + 1, lastCloseParen).trim();
      const prefix = trimmed.slice(0, lastOpenParen).trim();
      const prefixTokens = prefix.split(/\s+/);
      calleeToken = prefixTokens[prefixTokens.length - 1].replace(/^@/, '');
    }

    const argValues: any[] = [];
    if (argsSubstring.length > 0) {
      const argTokens = this.splitArgsList(argsSubstring);
      for (const tok of argTokens) {
        const trimmedTok = tok.trim();
        let valPart = trimmedTok;
        if (trimmedTok.includes('getelementptr')) {
          const gepIdx = trimmedTok.indexOf('getelementptr');
          valPart = trimmedTok.slice(gepIdx);
        } else {
          const parts = trimmedTok.split(/\s+/);
          valPart = parts[parts.length - 1];
        }
        argValues.push(this.resolveValue(valPart, frame));
      }
    }

    if (calleeToken.startsWith('%')) {
      const reg = calleeToken.slice(1);
      const resolved = frame.locals.get(reg) ?? (frame.allocas.get(reg) ? frame.allocas.get(reg).value : null);
      if (resolved && typeof resolved === 'object' && resolved._isClosure) {
        return this.invokeClosure(resolved, argValues);
      }
      if (typeof resolved === 'string') {
        return this.callFunction(resolved.replace(/^@/, ''), argValues);
      } else if (typeof resolved === 'function') {
        return resolved(...argValues);
      } else if (typeof resolved === 'object' && resolved !== null) {
        return resolved;
      }
      return this.callFunction(reg, argValues);
    }

    return this.callFunction(calleeToken, argValues);
  }

  private splitArgsList(argsStr: string): string[] {
    const tokens: string[] = [];
    let depth = 0;
    let current = '';

    for (let i = 0; i < argsStr.length; i++) {
      const char = argsStr[i];
      if (char === '(' || char === '[' || char === '{') depth++;
      else if (char === ')' || char === ']' || char === '}') depth--;

      if (char === ',' && depth === 0) {
        tokens.push(current.trim());
        current = '';
      } else {
        current += char;
      }
    }
    if (current.trim().length > 0) {
      tokens.push(current.trim());
    }
    return tokens;
  }

  private formatPrintf(fmt: string, args: any[]): string {
    let argIdx = 0;
    let formatted = '';
    for (let i = 0; i < fmt.length; i++) {
      if (fmt[i] === '%') {
        const rest = fmt.slice(i);
        const m = rest.match(/^%(lld|(?:\.[0-9]+)?[sfgdi%])/);
        if (m) {
          const spec = m[1];
          i += m[0].length - 1;
          if (spec === '%') {
            formatted += '%';
            continue;
          }
          if (spec === 's') {
            const val = argIdx < args.length ? args[argIdx++] : '';
            formatted += this.formatAny(val);
            continue;
          }
          if (spec.endsWith('g')) {
            const val = argIdx < args.length ? this.unboxNumber(args[argIdx++]) : 0;
            formatted += Number.isNaN(val) ? 'NaN' : String(val);
            continue;
          }
          if (spec.endsWith('f')) {
            const val = argIdx < args.length ? this.unboxNumber(args[argIdx++]) : 0;
            formatted += Number.isInteger(val) ? `${val}.0` : String(val);
            continue;
          }
          if (spec.endsWith('d') || spec.endsWith('i') || spec === 'lld') {
            const val = argIdx < args.length ? Math.trunc(this.unboxNumber(args[argIdx++])) : 0;
            formatted += String(val);
            continue;
          }
        }
      }
      formatted += fmt[i];
    }
    return formatted;
  }

  private appendStdout(text: string): void {
    if (this.onStdout && text.length > 0) {
      this.onStdout(text);
    }
    this.currentStdoutBuffer += text;
    if (this.currentStdoutBuffer.includes('\n')) {
      const parts = this.currentStdoutBuffer.split('\n');
      for (let p = 0; p < parts.length - 1; p++) {
        this.stdout.push(parts[p]);
      }
      this.currentStdoutBuffer = parts[parts.length - 1];
    }
  }

  private resolveValue(token: string, frame: StackFrame): any {
    if (!token) return 0;
    const t = token.trim();

    if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(t)) {
      return parseFloat(t);
    }
    if (t === 'true') return true;
    if (t === 'false') return false;
    if (t === 'null') return null;

    if (t.includes('getelementptr')) {
      const match = t.match(/@([a-zA-Z0-9_.]+)/);
      if (match) {
        const sym = match[1];
        return this.stringConstants.has(sym)
          ? this.stringConstants.get(sym)
          : this.globals.has(sym)
          ? this.globals.get(sym)
          : sym;
      }
    }

    if (t.startsWith('@')) {
      const sym = t.slice(1);
      if (this.stringConstants.has(sym)) {
        return this.stringConstants.get(sym);
      }
      if (this.globals.has(sym)) {
        return this.globals.get(sym);
      }
      return sym;
    }

    if (t.startsWith('%')) {
      const reg = t.slice(1);
      if (frame.locals.has(reg)) {
        return frame.locals.get(reg);
      }
      if (frame.allocas.has(reg)) {
        return frame.allocas.get(reg).value;
      }
      return 0;
    }

    if (frame.locals.has(t)) {
      return frame.locals.get(t);
    }
    if (frame.allocas.has(t)) {
      return frame.allocas.get(t).value;
    }
    if (this.stringConstants.has(t)) {
      return this.stringConstants.get(t);
    }
    if (this.globals.has(t)) {
      return this.globals.get(t);
    }

    return t;
  }
}
