// ============================================================================
// TypeLang Pluggable Host Runtime Adapter & Virtual Loopback HTTP Router
// Browser-safe: uses zero static Node.js imports (dynamic process.getBuiltinModule).
// Used by Evaluator, LLVMInterpreter, WASM Companion Loader, and custom hosts.
// ============================================================================

import { sharedNetBridge, parseUrlPure } from './net_bridge';

export interface TLHttpRequest {
  method: string;
  path: string;
  query: string;
  version: string;
  headers: Map<string, string>;
  body: string;
  error: string;
}

export interface TLHttpResponse {
  status: number;
  ok: boolean;
  body: string;
  headers: Map<string, string>;
  error: string;
}

export interface TLHttpServerResponse {
  status: number;
  body: string;
  contentType: string;
}

export interface TLHttpServerHandle {
  id: number;
  port: number;
}

export interface TLHostRuntime {
  name: string;
  async: {
    spawn(fn: () => any): any;
    resolve(value: any): any;
    await(future: any): any;
    blockOn(future: any): any;
    all(futures: any[]): any;
    race(futures: any[]): any;
    sleep(ms: number): any;
    yieldNow(): any;
  };
  thread: {
    spawn(fn: () => any): any;
    join(handle: any): any;
    cpuCount(): number;
    currentId(): number;
    yieldNow(): void;
  };
  channel: {
    unbounded(): any;
    bounded(capacity: number): any;
    send(ch: any, value: any): any;
    recv(ch: any): any;
    tryRecv(ch: any): any;
    close(ch: any): void;
    isClosed(ch: any): boolean;
    len(ch: any): number;
  };
  sync: {
    newMutex(initial: any): any;
    withLock(mutex: any, fn: (val: any) => any): any;
    get(mutex: any): any;
    set(mutex: any, value: any): void;
    update(mutex: any, fn: (val: any) => any): any;
    newAtomic(initial: number): any;
    load(atomic: any): number;
    store(atomic: any, value: number): void;
    add(atomic: any, delta: number): number;
    compareAndSwap(atomic: any, expected: number, desired: number): boolean;
  };
  http: {
    response(status: number, body: string, contentType: string): TLHttpServerResponse;
    text(status: number, body: string): TLHttpServerResponse;
    json(status: number, body: string): TLHttpServerResponse;
    fetch(url: string): any;
    fetchWith(method: string, url: string, headers: any, body: string): any;
    serve(port: number, handler: (req: TLHttpRequest) => any): any;
    serveAsync(port: number, handler: (req: TLHttpRequest) => any): any;
    stopServer(server: any): any;
    serverPort(server: any): number;
    httpFetchSync?(method: string, url: string, headers: Array<[string, string]>, body: string): {
      status: number;
      ok: boolean;
      body: string;
      headers: Array<[string, string]>;
      error: string;
    };
    sleepSync?(ms: number): void;
    cpuCount?(): number;
  };
  httpFetchSync?: (method: string, url: string, headers: Array<[string, string]>, body: string) => {
    status: number;
    ok: boolean;
    body: string;
    headers: Array<[string, string]>;
    error: string;
  };
  sleepSync?: (ms: number) => void;
  cpuCount?: () => number;
}

const SomeVal = (val: any) => Object.freeze({ $tag: 'Some', val, $args: [val] });
const NoneVal = Object.freeze({ $tag: 'None', $args: [] });
const OkVal = (val: any) => Object.freeze({ $tag: 'Ok', val, $args: [val] });
const ErrVal = (err: any) => Object.freeze({ $tag: 'Err', err, $args: [err] });

function getBuiltinModuleSafe(name: string): any {
  try {
    if (typeof process !== 'undefined' && typeof (process as any).getBuiltinModule === 'function') {
      return (process as any).getBuiltinModule(name);
    }
  } catch {
    // Ignore in browser
  }
  return null;
}

export function extractHeaderPairs(headers: any): Array<[string, string]> {
  if (headers instanceof Map) {
    return Array.from(headers.entries()).map(([k, v]) => [String(k), String(v)]);
  }
  if (headers && typeof headers === 'object') {
    return Object.entries(headers).map(([k, v]) => [String(k), String(v)]);
  }
  return [];
}

export function pairsToHeaderMap(pairs: Array<[string, string]>): Map<string, string> {
  const m = new Map<string, string>();
  for (const [k, v] of pairs) {
    m.set(String(k).toLowerCase(), String(v));
  }
  return m;
}

export function isLoopbackHost(host: string): boolean {
  const h = String(host || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]' || h === '0.0.0.0';
}

// Shared per-process registry for virtual loopback HTTP servers
export interface VirtualServerEntry {
  id: number;
  port: number;
  running: boolean;
  handler: (req: TLHttpRequest) => any;
}

let customGlobalHostRuntime: TLHostRuntime | null = null;

export function registerHostRuntime(runtime: TLHostRuntime): void {
  customGlobalHostRuntime = runtime;
}

export function resetHostRuntime(): void {
  customGlobalHostRuntime = null;
}

export function getRegisteredHostRuntime(): TLHostRuntime | null {
  return customGlobalHostRuntime;
}

/**
 * Cooperative synchronous runtime used by AST Evaluator and LLVM SSA Interpreter.
 * Executes Futures/Threads cooperatively (evaluating thunks cleanly) and provides
 * an in-process Virtual Loopback HTTP Router so HTTP.serveAsync + HTTP.fetch work
 * synchronously without deadlocking inside single-threaded interpreters.
 */
export class CoopHostRuntime implements TLHostRuntime {
  public readonly name: string;
  private nextServerId = 1;
  private nextVirtualPort = 18080;
  private virtualServers = new Map<number, VirtualServerEntry>();
  private portToServer = new Map<number, VirtualServerEntry>();
  private invokeFn: (fn: any, args: any[]) => any;

  constructor(
    invokeFn?: (fn: any, args: any[]) => any,
    name = 'coop-interpreter'
  ) {
    this.name = name;
    this.invokeFn = invokeFn || ((fn, args) => (typeof fn === 'function' ? fn(...args) : fn));
  }

  public clearServers(): void {
    for (const s of this.virtualServers.values()) s.running = false;
    this.virtualServers.clear();
    this.portToServer.clear();
  }

  private resolveVirtualPort(requestedPort: number): number {
    const p = Math.trunc(Number(requestedPort) || 0);
    if (p > 0) return p;
    while (this.portToServer.has(this.nextVirtualPort)) {
      this.nextVirtualPort++;
    }
    return this.nextVirtualPort++;
  }

  private dispatchVirtualHttp(
    method: string,
    url: string,
    headerPairs: Array<[string, string]>,
    body: string
  ): TLHttpResponse | null {
    const parsed = parseUrlPure(url);
    if (!isLoopbackHost(parsed.host)) return null;
    const srv = this.portToServer.get(parsed.port);
    if (!srv || !srv.running) return null;

    const req: TLHttpRequest = {
      method: String(method || 'GET').toUpperCase(),
      path: parsed.path || '/',
      query: parsed.query || '',
      version: 'HTTP/1.1',
      headers: pairsToHeaderMap(headerPairs),
      body: String(body ?? ''),
      error: '',
    };

    try {
      const resp = this.invokeFn(srv.handler, [req]);
      const status = Number(resp?.status ?? 200) || 200;
      const respBody = String(resp?.body ?? '');
      const ct = String(resp?.contentType ?? 'text/plain; charset=utf-8');
      const headers = new Map<string, string>();
      headers.set('content-type', ct);
      headers.set('server', 'TypeLang-Coop-HTTP/1.1');
      return {
        status,
        ok: status >= 200 && status < 300,
        body: respBody,
        headers,
        error: '',
      };
    } catch (err: any) {
      return {
        status: 500,
        ok: false,
        body: String(err?.message || err),
        headers: new Map([['content-type', 'text/plain; charset=utf-8']]),
        error: '',
      };
    }
  }

  public performHttpSync(
    method: string,
    url: string,
    headerPairs: Array<[string, string]>,
    body: string
  ): TLHttpResponse {
    const localHit = this.dispatchVirtualHttp(method, url, headerPairs, body);
    if (localHit) return localHit;
    const r = sharedNetBridge.httpRequest(method, url, headerPairs, body);
    return {
      status: r.status,
      ok: r.ok,
      body: r.body,
      headers: pairsToHeaderMap(r.headers),
      error: r.error,
    };
  }

  private resolveFutureValue(fut: any): any {
    if (!fut || typeof fut !== 'object') return fut;
    if (fut.$tag === 'Future') {
      if (!fut._settled) {
        try {
          fut._value = typeof fut._thunk === 'function' ? fut._thunk() : fut._value;
          fut._error = null;
        } catch (err: any) {
          fut._error = err;
        }
        fut._settled = true;
      }
      if (fut._error) throw fut._error;
      return fut._value;
    }
    return fut;
  }

  private makeFuture(thunkOrVal: any, isThunk = true) {
    return {
      $tag: 'Future',
      _settled: !isThunk,
      _value: isThunk ? null : thunkOrVal,
      _error: null as any,
      _thunk: isThunk ? thunkOrVal : null,
    };
  }

  public readonly async: TLHostRuntime['async'] = {
    spawn: (fn) => this.makeFuture(() => this.invokeFn(fn, []), true),
    resolve: (v) => this.makeFuture(v, false),
    await: (fut) => this.resolveFutureValue(fut),
    blockOn: (fut) => this.resolveFutureValue(fut),
    all: (futures) =>
      this.makeFuture(() => {
        const list = Array.isArray(futures) ? futures : [];
        return list.map(f => this.resolveFutureValue(f));
      }, true),
    race: (futures) =>
      this.makeFuture(() => {
        const list = Array.isArray(futures) ? futures : [];
        if (list.length === 0) return null;
        return this.resolveFutureValue(list[0]);
      }, true),
    sleep: (ms) =>
      this.makeFuture(() => {
        sharedNetBridge.sleep(Number(ms) || 0);
        return null;
      }, true),
    yieldNow: () => this.makeFuture(null, false),
  };

  public readonly thread: TLHostRuntime['thread'] = {
    spawn: (fn) => {
      try {
        const val = this.invokeFn(fn, []);
        return { $tag: 'ThreadHandle', _ok: true, _value: val, _error: '' };
      } catch (err: any) {
        return { $tag: 'ThreadHandle', _ok: false, _value: null, _error: err?.message || String(err) };
      }
    },
    join: (handle) => {
      if (!handle || typeof handle !== 'object') return ErrVal('Invalid thread handle');
      if (handle._joined) return ErrVal('Thread already joined');
      handle._joined = true;
      return handle._ok ? OkVal(handle._value) : ErrVal(handle._error || 'Thread execution failed');
    },
    cpuCount: () => {
      try {
        const os = getBuiltinModuleSafe('os');
        if (os && typeof os.cpus === 'function') {
          return Math.max(1, os.cpus().length);
        }
      } catch {
        // Ignore in browser
      }
      if (typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number') {
        return Math.max(1, navigator.hardwareConcurrency);
      }
      return 1;
    },
    currentId: () => 1,
    yieldNow: () => undefined,
  };

  public readonly channel: TLHostRuntime['channel'] = {
    unbounded: () => ({ $tag: 'Channel', capacity: 0, closed: false, queue: [] as any[] }),
    bounded: (cap) => ({
      $tag: 'Channel',
      capacity: Math.max(1, Math.trunc(Number(cap) || 1)),
      closed: false,
      queue: [] as any[],
    }),
    send: (ch, val) => {
      if (!ch || typeof ch !== 'object' || !Array.isArray(ch.queue)) return false;
      if (ch.closed) return false;
      if (ch.capacity > 0 && ch.queue.length >= ch.capacity) return false;
      ch.queue.push(val);
      return true;
    },
    recv: (ch) => {
      if (!ch || typeof ch !== 'object' || !Array.isArray(ch.queue)) return NoneVal;
      if (ch.queue.length === 0) return NoneVal;
      return SomeVal(ch.queue.shift());
    },
    tryRecv: (ch) => {
      if (!ch || typeof ch !== 'object' || !Array.isArray(ch.queue)) return NoneVal;
      if (ch.queue.length === 0) return NoneVal;
      return SomeVal(ch.queue.shift());
    },
    close: (ch) => {
      if (ch && typeof ch === 'object') ch.closed = true;
    },
    isClosed: (ch) => Boolean(!ch || ch.closed),
    len: (ch) => (ch && Array.isArray(ch.queue) ? ch.queue.length : 0),
  };

  public readonly sync: TLHostRuntime['sync'] = {
    newMutex: (init) => ({ $tag: 'Mutex', value: init }),
    withLock: (mtx, fn) => {
      if (!mtx || typeof mtx !== 'object') return this.invokeFn(fn, [null]);
      return this.invokeFn(fn, [mtx.value]);
    },
    get: (mtx) => (mtx && typeof mtx === 'object' ? mtx.value : null),
    set: (mtx, val) => {
      if (mtx && typeof mtx === 'object') mtx.value = val;
    },
    update: (mtx, fn) => {
      if (!mtx || typeof mtx !== 'object') return null;
      const next = this.invokeFn(fn, [mtx.value]);
      mtx.value = next;
      return next;
    },
    newAtomic: (init) => ({ $tag: 'Atomic', value: Number(init) || 0 }),
    load: (a) => (a && typeof a === 'object' ? Number(a.value) || 0 : 0),
    store: (a, val) => {
      if (a && typeof a === 'object') a.value = Number(val) || 0;
    },
    add: (a, delta) => {
      if (!a || typeof a !== 'object') return 0;
      const next = (Number(a.value) || 0) + (Number(delta) || 0);
      a.value = next;
      return next;
    },
    compareAndSwap: (a, expected, desired) => {
      if (!a || typeof a !== 'object') return false;
      if (Number(a.value) === Math.trunc(Number(expected) || 0)) {
        a.value = Math.trunc(Number(desired) || 0);
        return true;
      }
      return false;
    },
  };

  public readonly http: TLHostRuntime['http'] = {
    response: (status, body, contentType) => ({
      status: Math.trunc(Number(status) || 200),
      body: String(body ?? ''),
      contentType: String(contentType ?? '') || 'text/plain; charset=utf-8',
    }),
    text: (status, body) => ({
      status: Math.trunc(Number(status) || 200),
      body: String(body ?? ''),
      contentType: 'text/plain; charset=utf-8',
    }),
    json: (status, body) => ({
      status: Math.trunc(Number(status) || 200),
      body: String(body ?? ''),
      contentType: 'application/json; charset=utf-8',
    }),
    fetch: (url) =>
      this.makeFuture(() => this.performHttpSync('GET', String(url ?? ''), [], ''), true),
    fetchWith: (method, url, headers, body) =>
      this.makeFuture(
        () =>
          this.performHttpSync(
            String(method ?? 'GET'),
            String(url ?? ''),
            extractHeaderPairs(headers),
            String(body ?? '')
          ),
        true
      ),
    serve: (port, handler) => {
      // Cooperative interpreters do not have an external client driving blocking loops;
      // bind cleanly into the virtual server table and return.
      const handle = this.http.serveAsync(port, handler);
      return handle;
    },
    serveAsync: (port, handler): TLHttpServerHandle => {
      const id = this.nextServerId++;
      const actualPort = this.resolveVirtualPort(port);
      const entry: VirtualServerEntry = {
        id,
        port: actualPort,
        running: true,
        handler,
      };
      this.virtualServers.set(id, entry);
      this.portToServer.set(actualPort, entry);
      return { id, port: actualPort };
    },
    stopServer: (srv) => {
      const id = typeof srv === 'number' ? srv : Number(srv?.id ?? -1);
      const entry = this.virtualServers.get(id);
      if (entry) {
        entry.running = false;
        this.virtualServers.delete(id);
        this.portToServer.delete(entry.port);
      }
      return null;
    },
    serverPort: (srv) => {
      if (typeof srv === 'number') {
        const entry = this.virtualServers.get(srv);
        return entry ? entry.port : -1;
      }
      return typeof srv?.port === 'number' ? srv.port : -1;
    },
  };
}

function getRuntimeNodeFs(): any {
  try {
    return typeof process !== 'undefined' && typeof (process as any).getBuiltinModule === 'function'
      ? (process as any).getBuiltinModule('fs')
      : null;
  } catch {
    return null;
  }
}

export function readStdinLineSync(): string {
  const g = typeof globalThis !== 'undefined' ? (globalThis as any) : {};
  if (Array.isArray(g.__tlStdinQueue) && g.__tlStdinQueue.length > 0) {
    return String(g.__tlStdinQueue.shift());
  }
  if (typeof g.__tlStdin === 'string') {
    const idx = g.__tlStdin.indexOf('\n');
    if (idx < 0) {
      const s = g.__tlStdin.replace(/\r$/, '');
      g.__tlStdin = '';
      return s;
    }
    const s = g.__tlStdin.slice(0, idx).replace(/\r$/, '');
    g.__tlStdin = g.__tlStdin.slice(idx + 1);
    return s;
  }
  const fs = getRuntimeNodeFs();
  if (!fs || typeof fs.readSync !== 'function') return '';
  const buf = new Uint8Array(1);
  const bytes: number[] = [];
  while (true) {
    let n = 0;
    try {
      n = fs.readSync(0, buf, 0, 1, null);
    } catch (e: any) {
      if (e && e.code === 'EINTR') continue;
      break;
    }
    if (n <= 0) break;
    if (buf[0] === 10) break;
    bytes.push(buf[0]);
  }
  if (bytes.length > 0 && bytes[bytes.length - 1] === 13) {
    bytes.pop();
  }
  return bytes.length === 0 ? '' : new TextDecoder('utf-8').decode(new Uint8Array(bytes));
}

export function promptStdinSync(msg: string, onWrite?: (text: string) => void): string {
  const g = typeof globalThis !== 'undefined' ? (globalThis as any) : {};
  const text = String(msg ?? '');
  if (typeof g.__tlPrompt === 'function') {
    const res = g.__tlPrompt(text);
    if (typeof res === 'string') return res;
  }
  if (text.length > 0) {
    if (onWrite) {
      onWrite(text);
    } else if (typeof process !== 'undefined' && process.stdout && typeof process.stdout.write === 'function') {
      process.stdout.write(text);
    }
  }
  return readStdinLineSync();
}

export function readStdinAllSync(): string {
  const g = typeof globalThis !== 'undefined' ? (globalThis as any) : {};
  if (Array.isArray(g.__tlStdinQueue) && g.__tlStdinQueue.length > 0) {
    const s = g.__tlStdinQueue.map(String).join('\n');
    g.__tlStdinQueue.length = 0;
    return s;
  }
  if (typeof g.__tlStdin === 'string') {
    const s = g.__tlStdin;
    g.__tlStdin = '';
    return s;
  }
  const fs = getRuntimeNodeFs();
  if (!fs || typeof fs.readSync !== 'function') return '';
  const chunk = new Uint8Array(4096);
  const parts: Uint8Array[] = [];
  let total = 0;
  while (true) {
    let n = 0;
    try {
      n = fs.readSync(0, chunk, 0, chunk.length, null);
    } catch (e: any) {
      if (e && e.code === 'EINTR') continue;
      break;
    }
    if (n <= 0) break;
    parts.push(chunk.slice(0, n));
    total += n;
  }
  if (total === 0) return '';
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return new TextDecoder('utf-8').decode(out);
}

