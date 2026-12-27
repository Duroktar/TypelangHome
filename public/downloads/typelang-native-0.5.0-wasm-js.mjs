// Auto-generated TypeLang WebAssembly JS Host Loader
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

export async function instantiateTypeLangWasm(source = "typelang-native-0.5.0-wasm-js.wasm", options = {}) {
  const onPrint = options.onPrint || ((text) => {
    if (typeof process !== 'undefined' && process.stdout) process.stdout.write(text);
    else console.log(text);
  });
  const onError = options.onError || ((text) => console.error(text));
  const hostArgs = Array.isArray(options.args) ? options.args.map(String) : [];
  const hostFiles = new Map(Object.entries(options.files || {}).map(([k, v]) => [String(k), String(v)]));

  let memoryRef = null;
  const imports = {
    env: {
      _tl_host_print_str(ptr, len) { onPrint(readCString(memoryRef, ptr, len)); },
      _tl_host_println_str(ptr, len) { onPrint(readCString(memoryRef, ptr, len) + '\n'); },
      _tl_host_print_num(n) { onPrint(String(n)); },
      _tl_host_println_num(n) { onPrint(String(n) + '\n'); },
      _tl_host_print_bool(b) { onPrint(b ? 'true' : 'false'); },
      _tl_host_println_bool(b) { onPrint((b ? 'true' : 'false') + '\n'); },
      _tl_host_eprintln(ptr, len) { onError(readCString(memoryRef, ptr, len)); },
      _tl_host_panic(ptr, len, code) {
        const msg = readCString(memoryRef, ptr, len);
        throw new Error(`TypeLang WASM panic (${code}): ${msg}`);
      },
      _tl_host_exit(code) {
        if (typeof process !== 'undefined' && typeof process.exit === 'function') {
          process.exit(code | 0);
        }
        throw new Error(`TypeLang WASM exit (${code | 0})`);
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
  memoryRef = instance.exports.memory;
  return { instance, files: hostFiles };
}

export async function runMain(source = "typelang-native-0.5.0-wasm-js.wasm", options = {}) {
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
      return runMain("typelang-native-0.5.0-wasm-js.wasm", { args: process.argv.slice(2) }).then((code) => {
        if (typeof code === 'number' && code !== 0) process.exit(code);
      });
    }
  }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
