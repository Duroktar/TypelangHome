// ============================================================================
// TypeLang Companion WebAssembly JS Loader Generator
// Generates a clean .mjs loader shim for both browser and Node.js execution
// of wasm32-unknown-unknown (.wasm) modules built with tl_wasm_freestanding.c
// ============================================================================

import { buildInlineNetBridgeJS } from './net_bridge';

export function generateWasmJsLoader(wasmFileName: string): string {
  const safeName = JSON.stringify(wasmFileName);
  const inlineNetBridge = buildInlineNetBridgeJS('netBridge').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
  return `// Auto-generated TypeLang WebAssembly JS Host Loader
// Runs in both Node.js (v18+) and modern browsers with zero dependencies.
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

function readCString(memory, ptr, len) {
  const view = new Uint8Array(memory.buffer, ptr >>> 0, Math.max(0, len | 0));
  return decoder.decode(view);
}

function writeUtf8(memory, ptr, cap, text) {
  const encoded = encoder.encode(String(text));
  const n = Math.min(encoded.length, Math.max(0, cap | 0));
  const view = new Uint8Array(memory.buffer, ptr >>> 0, n);
  view.set(encoded.subarray(0, n));
  return n;
}

export async function instantiateTypeLangWasm(source = ${safeName}, options = {}) {
  const onPrint = options.onPrint || ((text) => {
    if (typeof process !== 'undefined' && process.stdout) process.stdout.write(text);
    else console.log(text);
  });
  const onError = options.onError || ((text) => console.error(text));
  const hostArgs = Array.isArray(options.args) ? options.args.map(String) : [];
  const hostFiles = new Map(Object.entries(options.files || {}).map(([k, v]) => [String(k), String(v)]));

  let memoryRef = null;
  let instanceRef = null;
  const customRuntime = options.runtime && typeof options.runtime === 'object' ? options.runtime : null;
  ${inlineNetBridge}
  let netBufBytes = new Uint8Array(0);
  let stdinBufBytes = new Uint8Array(0);
  let netLastError = '';
  const wasmHttpServers = new Map();
  const wasmPortToServerId = new Map();
  let nextVirtualPort = 49152;
  let stagedHttpResponse = null;

  const stageNetText = (text) => {
    netBufBytes = encoder.encode(String(text ?? ''));
    return netBufBytes.length;
  };
  const netCall = (cmd, args) => {
    const r = netBridge.call(cmd, args);
    netLastError = netBridge.lastError();
    return r;
  };
  const dispatchLocalWasmHttp = (method, url, pairs, body) => {
    let parsed = null;
    try { parsed = new URL(url); } catch {}
    if (!parsed) return null;
    const host = parsed.hostname;
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') return null;
    const portNum = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
    const serverId = wasmPortToServerId.get(portNum);
    if (!serverId || !instanceRef || typeof instanceRef.exports._tl_wasm_handle_http !== 'function' || typeof instanceRef.exports.malloc !== 'function') {
      return null;
    }
    const reqJson = JSON.stringify({
      method: method || 'GET',
      path: parsed.pathname || '/',
      query: parsed.search ? parsed.search.slice(1) : '',
      version: 'HTTP/1.1',
      headers: pairs || [],
      body: body || '',
      error: '',
    });
    const reqBytes = encoder.encode(reqJson);
    const ptr = instanceRef.exports.malloc(reqBytes.length + 1);
    const view = new Uint8Array(memoryRef.buffer, ptr >>> 0, reqBytes.length + 1);
    view.set(reqBytes, 0);
    view[reqBytes.length] = 0;
    stagedHttpResponse = null;
    const status = instanceRef.exports._tl_wasm_handle_http(serverId | 0, ptr | 0, reqBytes.length | 0) | 0;
    const resp = stagedHttpResponse || { status, body: '', contentType: 'text/plain; charset=utf-8' };
    netLastError = '';
    return {
      status: resp.status,
      ok: resp.status >= 200 && resp.status < 300,
      body: resp.body,
      headers: [['content-type', resp.contentType]],
      error: '',
    };
  };
  const netHttpRequest = (method, url, pairs, body) => {
    if (customRuntime && typeof customRuntime.httpFetchSync === 'function') {
      return customRuntime.httpFetchSync(method, url, pairs, body);
    }
    const localResp = dispatchLocalWasmHttp(method, url, pairs, body);
    if (localResp) return localResp;
    const r = netBridge.httpRequestRaw(method, url, pairs, body);
    netLastError = netBridge.lastError();
    return r;
  };
  const imports = {
    env: {
      _tl_host_print_str(ptr, len) { onPrint(readCString(memoryRef, ptr, len)); },
      _tl_host_println_str(ptr, len) { onPrint(readCString(memoryRef, ptr, len) + '\\n'); },
      _tl_host_print_num(n) { onPrint(String(n)); },
      _tl_host_println_num(n) { onPrint(String(n) + '\\n'); },
      _tl_host_print_bool(b) { onPrint(b ? 'true' : 'false'); },
      _tl_host_println_bool(b) { onPrint((b ? 'true' : 'false') + '\\n'); },
      _tl_host_eprintln(ptr, len) { onError(readCString(memoryRef, ptr, len)); },
      _tl_host_read_line_len() {
        const g = typeof globalThis !== 'undefined' ? globalThis : {};
        let line = '';
        if (customRuntime && typeof customRuntime.readLineSync === 'function') {
          line = String(customRuntime.readLineSync() ?? '');
        } else if (Array.isArray(g.__tlStdinQueue) && g.__tlStdinQueue.length > 0) {
          line = String(g.__tlStdinQueue.shift());
        } else if (typeof g.__tlStdin === 'string') {
          const idx = g.__tlStdin.indexOf('\\n');
          if (idx < 0) { line = g.__tlStdin.replace(/\\r$/, ''); g.__tlStdin = ''; }
          else { line = g.__tlStdin.slice(0, idx).replace(/\\r$/, ''); g.__tlStdin = g.__tlStdin.slice(idx + 1); }
        } else if (typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function') {
          try {
            const fs = process.getBuiltinModule('fs');
            if (fs && typeof fs.readSync === 'function') {
              const b = new Uint8Array(1);
              const bytes = [];
              while (true) {
                let n = 0;
                try { n = fs.readSync(0, b, 0, 1, null); } catch (e) { if (e && e.code === 'EINTR') continue; break; }
                if (n <= 0 || b[0] === 10) break;
                bytes.push(b[0]);
              }
              if (bytes.length > 0 && bytes[bytes.length - 1] === 13) bytes.pop();
              stdinBufBytes = new Uint8Array(bytes);
              return stdinBufBytes.length;
            }
          } catch {}
        }
        stdinBufBytes = encoder.encode(line);
        return stdinBufBytes.length;
      },
      _tl_host_read_all_len() {
        const g = typeof globalThis !== 'undefined' ? globalThis : {};
        let text = '';
        if (customRuntime && typeof customRuntime.readAllSync === 'function') {
          text = String(customRuntime.readAllSync() ?? '');
        } else if (Array.isArray(g.__tlStdinQueue) && g.__tlStdinQueue.length > 0) {
          text = g.__tlStdinQueue.map(String).join('\\n');
          g.__tlStdinQueue.length = 0;
        } else if (typeof g.__tlStdin === 'string') {
          text = g.__tlStdin;
          g.__tlStdin = '';
        } else if (typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function') {
          try {
            const fs = process.getBuiltinModule('fs');
            if (fs && typeof fs.readSync === 'function') {
              const chunk = new Uint8Array(4096);
              const parts = [];
              let total = 0;
              while (true) {
                let n = 0;
                try { n = fs.readSync(0, chunk, 0, chunk.length, null); } catch (e) { if (e && e.code === 'EINTR') continue; break; }
                if (n <= 0) break;
                parts.push(chunk.slice(0, n));
                total += n;
              }
              const out = new Uint8Array(total);
              let off = 0;
              for (const p of parts) { out.set(p, off); off += p.length; }
              stdinBufBytes = out;
              return stdinBufBytes.length;
            }
          } catch {}
        }
        stdinBufBytes = encoder.encode(text);
        return stdinBufBytes.length;
      },
      _tl_host_stdin_copy(dstPtr, cap) {
        const n = Math.min(stdinBufBytes.length, Math.max(0, cap | 0));
        if (n > 0) {
          new Uint8Array(memoryRef.buffer, dstPtr >>> 0, n).set(stdinBufBytes.subarray(0, n));
        }
        stdinBufBytes = new Uint8Array(0);
        return n;
      },
      _tl_host_panic(ptr, len, code) {
        const msg = readCString(memoryRef, ptr, len);
        throw new Error(\`TypeLang WASM panic (\${code}): \${msg}\`);
      },
      _tl_host_exit(code) {
        if (typeof process !== 'undefined' && typeof process.exit === 'function') {
          process.exit(code | 0);
        }
        throw new Error(\`TypeLang WASM exit (\${code | 0})\`);
      },
      _tl_host_time_now() { return Date.now(); },
      _tl_host_random() { return Math.random(); },
      _tl_host_arg_count() { return hostArgs.length; },
      _tl_host_arg_len(idx) {
        if (idx < 0 || idx >= hostArgs.length) return 0;
        return encoder.encode(hostArgs[idx]).length;
      },
      _tl_host_arg_copy(idx, ptr, cap) {
        if (idx < 0 || idx >= hostArgs.length) return 0;
        return writeUtf8(memoryRef, ptr, cap, hostArgs[idx]);
      },
      _tl_host_fs_read_len(ptr, len) {
        const path = readCString(memoryRef, ptr, len);
        if (!hostFiles.has(path)) return -1;
        return encoder.encode(hostFiles.get(path)).length;
      },
      _tl_host_fs_read_copy(pathPtr, pathLen, dstPtr, cap) {
        const path = readCString(memoryRef, pathPtr, pathLen);
        if (!hostFiles.has(path)) return 0;
        return writeUtf8(memoryRef, dstPtr, cap, hostFiles.get(path));
      },
      _tl_host_fs_write(pathPtr, pathLen, contentPtr, contentLen) {
        const path = readCString(memoryRef, pathPtr, pathLen);
        const content = readCString(memoryRef, contentPtr, contentLen);
        hostFiles.set(path, content);
      },
      _tl_host_sleep(ms) {
        if (customRuntime && typeof customRuntime.sleepSync === 'function') {
          customRuntime.sleepSync(ms);
          return;
        }
        netBridge.sleep(ms);
      },
      _tl_host_thread_cpu_count() {
        if (customRuntime && typeof customRuntime.cpuCount === 'function') {
          return customRuntime.cpuCount() | 0;
        }
        if (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) {
          return navigator.hardwareConcurrency | 0;
        }
        if (typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function') {
          try { return Math.max(1, process.getBuiltinModule('os').cpus().length | 0); } catch {}
        }
        return 1;
      },
      _tl_host_net_connect(hostPtr, hostLen, port) {
        const r = netCall('connect', [readCString(memoryRef, hostPtr, hostLen), port | 0]);
        return r.ok ? (r.handle | 0) : -1;
      },
      _tl_host_net_listen(port) {
        const r = netCall('listen', [port | 0]);
        return r.ok ? (r.handle | 0) : -1;
      },
      _tl_host_net_accept(server) {
        const r = netCall('accept', [server | 0]);
        return r.ok ? (r.handle | 0) : -1;
      },
      _tl_host_net_send(sock, dataPtr, dataLen) {
        const r = netCall('send', [sock | 0, readCString(memoryRef, dataPtr, dataLen)]);
        return r.ok ? (r.bytes | 0) : -1;
      },
      _tl_host_net_recv_len(sock, maxBytes) {
        const r = netCall('recv', [sock | 0, maxBytes | 0]);
        return stageNetText(r.ok ? String(r.data || '') : '');
      },
      _tl_host_net_recv_all_len(sock, maxBytes) {
        const r = netCall('recvAll', [sock | 0, maxBytes | 0]);
        return stageNetText(r.ok ? String(r.data || '') : '');
      },
      _tl_host_net_copy(dstPtr, cap) {
        const n = Math.min(netBufBytes.length, Math.max(0, cap | 0));
        new Uint8Array(memoryRef.buffer, dstPtr >>> 0, n).set(netBufBytes.subarray(0, n));
        return n;
      },
      _tl_host_net_close(sock) { netCall('close', [sock | 0]); },
      _tl_host_net_local_port(sock) {
        const r = netCall('localPort', [sock | 0]);
        return r.ok ? (r.port | 0) : -1;
      },
      _tl_host_net_set_timeout(sock, ms) {
        return netCall('setTimeout', [sock | 0, ms | 0]).ok ? 1 : 0;
      },
      _tl_host_net_resolve_len(hostPtr, hostLen) {
        const r = netCall('resolve', [readCString(memoryRef, hostPtr, hostLen)]);
        return stageNetText(r.ok ? String(r.ip || '') : '');
      },
      _tl_host_net_last_error_len() {
        return stageNetText(netLastError);
      },
      _tl_host_http_request_json(mPtr, mLen, uPtr, uLen, hPtr, hLen, bPtr, bLen) {
        const method = readCString(memoryRef, mPtr, mLen);
        const url = readCString(memoryRef, uPtr, uLen);
        const hdrRaw = readCString(memoryRef, hPtr, hLen);
        const body = readCString(memoryRef, bPtr, bLen);
        let pairs = [];
        try {
          const obj = JSON.parse(hdrRaw || '{}');
          if (obj && typeof obj === 'object') pairs = Object.entries(obj).map(([k, v]) => [String(k), String(v)]);
        } catch {}
        const res = netHttpRequest(method, url, pairs, body);
        return stageNetText(JSON.stringify(res));
      },
      _tl_host_http_read_request_json(sock) {
        const r = netCall('httpReadRequest', [sock | 0]);
        const req = r.ok && r.req ? r.req : { method: '', path: '', query: '', version: '', headers: [], body: '', error: r.error || netLastError };
        return stageNetText(JSON.stringify(req));
      },
      _tl_host_http_write_response(sock, status, bodyPtr, bodyLen, ctPtr, ctLen) {
        const body = readCString(memoryRef, bodyPtr, bodyLen);
        const ct = readCString(memoryRef, ctPtr, ctLen) || 'text/plain; charset=utf-8';
        const byteLen = encoder.encode(body).length;
        const reason = status === 200 ? 'OK' : status === 201 ? 'Created' : status === 400 ? 'Bad Request' : status === 404 ? 'Not Found' : status === 500 ? 'Internal Server Error' : 'Status';
        const raw = \`HTTP/1.1 \${status | 0} \${reason}\\r\\nContent-Type: \${ct}\\r\\nContent-Length: \${byteLen}\\r\\nConnection: close\\r\\n\\r\\n\${body}\`;
        const r = netCall('send', [sock | 0, raw]);
        return r.ok && r.bytes > 0 ? 1 : 0;
      },
      _tl_host_http_serve_register(serverId, requestedPort) {
        let port = requestedPort | 0;
        if (port <= 0) {
          port = nextVirtualPort++;
        }
        wasmHttpServers.set(serverId | 0, { port });
        wasmPortToServerId.set(port, serverId | 0);
        return port;
      },
      _tl_host_http_serve_unregister(serverId) {
        const entry = wasmHttpServers.get(serverId | 0);
        if (entry) {
          wasmPortToServerId.delete(entry.port);
          wasmHttpServers.delete(serverId | 0);
        }
      },
      _tl_host_http_stage_response(status, bodyPtr, bodyLen, ctPtr, ctLen) {
        stagedHttpResponse = {
          status: status | 0,
          body: readCString(memoryRef, bodyPtr, bodyLen),
          contentType: readCString(memoryRef, ctPtr, ctLen) || 'text/plain; charset=utf-8',
        };
      },
      memcpy(dst, src, n) {
        const mem = new Uint8Array(memoryRef.buffer);
        mem.copyWithin(dst >>> 0, src >>> 0, (src >>> 0) + (n >>> 0));
        return dst;
      },
      memmove(dst, src, n) {
        const mem = new Uint8Array(memoryRef.buffer);
        mem.copyWithin(dst >>> 0, src >>> 0, (src >>> 0) + (n >>> 0));
        return dst;
      },
      memset(dst, val, n) {
        const mem = new Uint8Array(memoryRef.buffer);
        mem.fill(val & 0xff, dst >>> 0, (dst >>> 0) + (n >>> 0));
        return dst;
      },
    },
  };

  let bytes;
  if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
    bytes = source;
  } else if (typeof window === 'undefined' && typeof process !== 'undefined') {
    const { readFile } = await import('node:fs/promises');
    const url = new URL(String(source), import.meta.url);
    bytes = await readFile(url);
  } else {
    const resp = await fetch(String(source));
    bytes = await resp.arrayBuffer();
  }

  const { instance } = await WebAssembly.instantiate(bytes, imports);
  instanceRef = instance;
  memoryRef = instance.exports.memory;
  return { instance, files: hostFiles };
}

export async function runMain(source = ${safeName}, options = {}) {
  const { instance } = await instantiateTypeLangWasm(source, options);
  if (typeof instance.exports.main === 'function') {
    return instance.exports.main();
  }
  return 0;
}

// Auto-run when executed directly via node <loader>.mjs
if (typeof window === 'undefined' && typeof process !== 'undefined' && process.argv[1]) {
  Promise.all([import('node:path'), import('node:url')]).then(([{ resolve }, { pathToFileURL }]) => {
    if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
      return runMain(${safeName}, { args: process.argv.slice(2) }).then((code) => {
        if (typeof code === 'number' && code !== 0) process.exit(code);
      });
    }
  }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
`;
}
