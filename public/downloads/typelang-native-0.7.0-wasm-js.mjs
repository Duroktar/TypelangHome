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

export async function instantiateTypeLangWasm(source = "typelang-native-0.7.0-wasm-js.wasm", options = {}) {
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
  const netBridge = (() => {
  const _enc = new TextEncoder();
  const _dec = new TextDecoder('utf-8');
  let _worker = null, _ctrl = null, _view = null, _lastErr = '';
  const _builtin = (m) => { try { return typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule(m) : null; } catch { return null; } };
  const _ensure = () => {
    if (_worker) return true;
    const wt = _builtin('worker_threads');
    if (!wt || typeof wt.Worker !== 'function' || typeof SharedArrayBuffer === 'undefined') return false;
    const sab = new SharedArrayBuffer(4 * 1024 * 1024 + 16);
    _ctrl = new Int32Array(sab, 0, 4);
    _view = new Uint8Array(sab, 16);
    _worker = new wt.Worker("\nconst { parentPort, workerData } = require('node:worker_threads');\nconst net = require('node:net');\nconst dns = require('node:dns');\nconst http = require('node:http');\nconst https = require('node:https');\n\nconst sab = workerData.sab;\nconst ctrl = new Int32Array(sab, 0, 4);\nconst dataBuf = new Uint8Array(sab, 16);\n\nconst sockets = new Map();\nlet nextHandle = 1;\n\nfunction wakeAll(entry) {\n  const list = entry.waiters.splice(0, entry.waiters.length);\n  for (const fn of list) fn();\n}\n\nfunction wrapSocket(sock) {\n  const id = nextHandle++;\n  const entry = {\n    kind: 'sock',\n    sock,\n    chunks: [],\n    eof: false,\n    error: '',\n    timeoutMs: 0,\n    waiters: [],\n  };\n  sock.on('data', (chunk) => {\n    entry.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));\n    wakeAll(entry);\n  });\n  sock.on('end', () => {\n    entry.eof = true;\n    wakeAll(entry);\n  });\n  sock.on('close', () => {\n    entry.eof = true;\n    wakeAll(entry);\n  });\n  sock.on('error', (err) => {\n    entry.error = err && err.message ? err.message : String(err);\n    entry.eof = true;\n    wakeAll(entry);\n  });\n  sockets.set(id, entry);\n  return id;\n}\n\nfunction totalChunkBytes(entry) {\n  let sum = 0;\n  for (const c of entry.chunks) sum += c.length;\n  return sum;\n}\n\nfunction waitForData(entry, timeoutMs) {\n  if (entry.chunks.length > 0 || entry.eof) return Promise.resolve(true);\n  const limit = timeoutMs > 0 ? timeoutMs : 30000;\n  return new Promise((resolve) => {\n    let timer = null;\n    const onReady = () => {\n      if (timer) clearTimeout(timer);\n      resolve(true);\n    };\n    entry.waiters.push(onReady);\n    timer = setTimeout(() => {\n      const idx = entry.waiters.indexOf(onReady);\n      if (idx >= 0) entry.waiters.splice(idx, 1);\n      if (!entry.error) entry.error = 'Socket read timed out';\n      resolve(false);\n    }, limit);\n  });\n}\n\nfunction consumeBytes(entry, maxBytes) {\n  if (entry.chunks.length === 0) return Buffer.alloc(0);\n  const limit = maxBytes > 0 ? maxBytes : 65536;\n  const parts = [];\n  let remaining = limit;\n  while (remaining > 0 && entry.chunks.length > 0) {\n    const head = entry.chunks[0];\n    if (head.length <= remaining) {\n      parts.push(head);\n      remaining -= head.length;\n      entry.chunks.shift();\n    } else {\n      parts.push(head.subarray(0, remaining));\n      entry.chunks[0] = head.subarray(remaining);\n      remaining = 0;\n    }\n  }\n  return Buffer.concat(parts);\n}\n\nfunction findHeaderEnd(buf) {\n  return buf.indexOf('\\r\\n\\r\\n');\n}\n\nasync function handleReadHttpRequest(handle) {\n  const entry = sockets.get(handle);\n  if (!entry || entry.kind !== 'sock') {\n    return { ok: false, error: 'Invalid socket handle' };\n  }\n  let acc = Buffer.alloc(0);\n  while (findHeaderEnd(acc) < 0) {\n    if (entry.chunks.length === 0) {\n      if (entry.eof) break;\n      const got = await waitForData(entry, entry.timeoutMs);\n      if (!got) return { ok: false, error: entry.error || 'Timeout reading HTTP headers' };\n      if (entry.chunks.length === 0 && entry.eof) break;\n    }\n    const next = consumeBytes(entry, 65536);\n    if (next.length > 0) acc = Buffer.concat([acc, next]);\n    if (acc.length > 1048576) {\n      return { ok: false, error: 'HTTP headers too large' };\n    }\n  }\n\n  const hdrEnd = findHeaderEnd(acc);\n  if (hdrEnd < 0) {\n    return { ok: false, error: entry.error || 'Incomplete HTTP request headers' };\n  }\n\n  const headerText = acc.subarray(0, hdrEnd).toString('utf8');\n  let bodyBuf = acc.subarray(hdrEnd + 4);\n\n  const lines = headerText.split('\\r\\n');\n  const reqLine = (lines[0] || '').trim();\n  const parts = reqLine.split(' ');\n  const method = parts[0] || '';\n  const target = parts[1] || '/';\n  const version = parts[2] || 'HTTP/1.1';\n  const qIdx = target.indexOf('?');\n  const pathPart = qIdx >= 0 ? target.slice(0, qIdx) : target;\n  const queryPart = qIdx >= 0 ? target.slice(qIdx + 1) : '';\n\n  const headers = [];\n  let contentLen = 0;\n  for (let i = 1; i < lines.length; i++) {\n    const line = lines[i];\n    const colon = line.indexOf(':');\n    if (colon > 0) {\n      const k = line.slice(0, colon).trim().toLowerCase();\n      const v = line.slice(colon + 1).trim();\n      headers.push([k, v]);\n      if (k === 'content-length') {\n        const parsed = Number.parseInt(v, 10);\n        if (Number.isFinite(parsed) && parsed > 0) contentLen = parsed;\n      }\n    }\n  }\n\n  while (bodyBuf.length < contentLen) {\n    const needed = contentLen - bodyBuf.length;\n    if (entry.chunks.length === 0) {\n      if (entry.eof) break;\n      const got = await waitForData(entry, entry.timeoutMs);\n      if (!got) break;\n    }\n    const chunk = consumeBytes(entry, needed);\n    if (chunk.length > 0) bodyBuf = Buffer.concat([bodyBuf, chunk]);\n    else if (entry.eof) break;\n  }\n\n  if (bodyBuf.length > contentLen) {\n    const extra = bodyBuf.subarray(contentLen);\n    entry.chunks.unshift(extra);\n    bodyBuf = bodyBuf.subarray(0, contentLen);\n  }\n\n  return {\n    ok: true,\n    req: {\n      method,\n      path: pathPart || '/',\n      query: queryPart,\n      version,\n      headers,\n      body: bodyBuf.toString('utf8'),\n      error: '',\n    },\n  };\n}\n\nfunction doHttpRequest(method, rawUrl, headerPairs, body, redirectsLeft = 5) {\n  return new Promise((resolve) => {\n    let parsedUrl;\n    try {\n      parsedUrl = new URL(rawUrl);\n    } catch (e) {\n      resolve({ status: 0, ok: false, body: '', headers: [], error: 'Invalid URL: ' + rawUrl });\n      return;\n    }\n    const isHttps = parsedUrl.protocol === 'https:';\n    const mod = isHttps ? https : http;\n    const reqHeaders = {};\n    let hasContentType = false;\n    let hasUserAgent = false;\n    for (const [k, v] of (headerPairs || [])) {\n      const lk = String(k).toLowerCase();\n      reqHeaders[k] = String(v);\n      if (lk === 'content-type') hasContentType = true;\n      if (lk === 'user-agent') hasUserAgent = true;\n    }\n    if (!hasUserAgent) reqHeaders['User-Agent'] = 'TypeLang/1.0';\n    reqHeaders['Connection'] = 'close';\n    const bodyBuf = body ? Buffer.from(String(body), 'utf8') : null;\n    if (bodyBuf && bodyBuf.length > 0) {\n      reqHeaders['Content-Length'] = String(bodyBuf.length);\n      if (!hasContentType) reqHeaders['Content-Type'] = 'text/plain; charset=utf-8';\n    }\n\n    const req = mod.request(\n      parsedUrl,\n      { method: String(method || 'GET').toUpperCase(), headers: reqHeaders, timeout: 25000 },\n      (res) => {\n        const status = res.statusCode || 0;\n        const loc = res.headers.location;\n        if (redirectsLeft > 0 && loc && [301, 302, 303, 307, 308].includes(status)) {\n          res.resume();\n          const nextUrl = new URL(loc, parsedUrl).href;\n          const nextMethod = status === 303 ? 'GET' : method;\n          const nextBody = status === 303 ? '' : body;\n          doHttpRequest(nextMethod, nextUrl, headerPairs, nextBody, redirectsLeft - 1).then(resolve);\n          return;\n        }\n        const chunks = [];\n        res.on('data', (c) => chunks.push(c));\n        res.on('end', () => {\n          const outHeaders = [];\n          for (const [k, v] of Object.entries(res.headers)) {\n            if (v === undefined) continue;\n            outHeaders.push([k.toLowerCase(), Array.isArray(v) ? v.join(', ') : String(v)]);\n          }\n          resolve({\n            status,\n            ok: status >= 200 && status < 300,\n            body: Buffer.concat(chunks).toString('utf8'),\n            headers: outHeaders,\n            error: '',\n          });\n        });\n      }\n    );\n    req.on('timeout', () => {\n      req.destroy(new Error('HTTP request timed out'));\n    });\n    req.on('error', (err) => {\n      resolve({\n        status: 0,\n        ok: false,\n        body: '',\n        headers: [],\n        error: err && err.message ? err.message : String(err),\n      });\n    });\n    if (bodyBuf && bodyBuf.length > 0) req.write(bodyBuf);\n    req.end();\n  });\n}\n\nasync function processCmd(msg) {\n  const { cmd, args } = msg;\n  switch (cmd) {\n    case 'connect': {\n      const host = String(args[0] || '');\n      const port = Math.trunc(Number(args[1]) || 0);\n      return await new Promise((resolve) => {\n        const sock = net.createConnection({ host, port });\n        let settled = false;\n        const timer = setTimeout(() => {\n          if (!settled) {\n            settled = true;\n            sock.destroy();\n            resolve({ ok: false, error: 'Connection timed out' });\n          }\n        }, 15000);\n        sock.once('connect', () => {\n          if (settled) return;\n          settled = true;\n          clearTimeout(timer);\n          const handle = wrapSocket(sock);\n          resolve({ ok: true, handle });\n        });\n        sock.once('error', (err) => {\n          if (settled) return;\n          settled = true;\n          clearTimeout(timer);\n          resolve({ ok: false, error: err && err.message ? err.message : String(err) });\n        });\n      });\n    }\n    case 'listen': {\n      const port = Math.trunc(Number(args[0]) || 0);\n      return await new Promise((resolve) => {\n        const srvEntry = {\n          kind: 'server',\n          server: null,\n          pending: [],\n          waiters: [],\n          error: '',\n          timeoutMs: 0,\n          closed: false,\n        };\n        const server = net.createServer((clientSock) => {\n          const clientHandle = wrapSocket(clientSock);\n          srvEntry.pending.push(clientHandle);\n          wakeAll(srvEntry);\n        });\n        srvEntry.server = server;\n        let settled = false;\n        server.once('error', (err) => {\n          const errMsg = err && err.message ? err.message : String(err);\n          srvEntry.error = errMsg;\n          wakeAll(srvEntry);\n          if (!settled) {\n            settled = true;\n            resolve({ ok: false, error: errMsg });\n          }\n        });\n        server.listen(port, '0.0.0.0', () => {\n          if (settled) return;\n          settled = true;\n          const id = nextHandle++;\n          sockets.set(id, srvEntry);\n          resolve({ ok: true, handle: id });\n        });\n      });\n    }\n    case 'localPort': {\n      const entry = sockets.get(Math.trunc(Number(args[0])));\n      if (!entry) return { ok: false, port: -1, error: 'Invalid socket handle' };\n      if (entry.kind === 'server') {\n        const addr = entry.server.address();\n        return { ok: true, port: addr && typeof addr === 'object' ? addr.port : -1 };\n      }\n      return { ok: true, port: entry.sock.localPort || -1 };\n    }\n    case 'accept': {\n      const entry = sockets.get(Math.trunc(Number(args[0])));\n      if (!entry || entry.kind !== 'server') return { ok: false, error: 'Invalid listener handle' };\n      if (entry.pending.length > 0) {\n        return { ok: true, handle: entry.pending.shift() };\n      }\n      if (entry.closed) return { ok: false, error: 'Server closed' };\n      const limit = entry.timeoutMs > 0 ? entry.timeoutMs : 30000;\n      return await new Promise((resolve) => {\n        let timer = null;\n        const onReady = () => {\n          if (timer) clearTimeout(timer);\n          if (entry.pending.length > 0) resolve({ ok: true, handle: entry.pending.shift() });\n          else resolve({ ok: false, error: entry.error || 'Accept failed' });\n        };\n        entry.waiters.push(onReady);\n        timer = setTimeout(() => {\n          const idx = entry.waiters.indexOf(onReady);\n          if (idx >= 0) entry.waiters.splice(idx, 1);\n          resolve({ ok: false, error: 'Accept timed out' });\n        }, limit);\n      });\n    }\n    case 'send': {\n      const entry = sockets.get(Math.trunc(Number(args[0])));\n      const payload = String(args[1] || '');\n      if (!entry || entry.kind !== 'sock') return { ok: false, bytes: -1, error: 'Invalid socket handle' };\n      if (entry.sock.destroyed) return { ok: false, bytes: -1, error: 'Socket closed' };\n      const buf = Buffer.from(payload, 'utf8');\n      return await new Promise((resolve) => {\n        entry.sock.write(buf, (err) => {\n          if (err) resolve({ ok: false, bytes: -1, error: err.message });\n          else resolve({ ok: true, bytes: buf.length });\n        });\n      });\n    }\n    case 'recv': {\n      const entry = sockets.get(Math.trunc(Number(args[0])));\n      const maxBytes = Math.max(1, Math.trunc(Number(args[1]) || 4096));\n      if (!entry || entry.kind !== 'sock') return { ok: false, data: '', error: 'Invalid socket handle' };\n      if (entry.chunks.length === 0 && !entry.eof) {\n        await waitForData(entry, entry.timeoutMs);\n      }\n      const buf = consumeBytes(entry, maxBytes);\n      return { ok: true, data: buf.toString('utf8') };\n    }\n    case 'recvAll': {\n      const entry = sockets.get(Math.trunc(Number(args[0])));\n      const cap = Number(args[1]) > 0 ? Math.trunc(Number(args[1])) : 1048576;\n      if (!entry || entry.kind !== 'sock') return { ok: false, data: '', error: 'Invalid socket handle' };\n      const parts = [];\n      let total = 0;\n      while (total < cap) {\n        if (entry.chunks.length === 0) {\n          if (entry.eof) break;\n          const ok = await waitForData(entry, entry.timeoutMs);\n          if (!ok || (entry.chunks.length === 0 && entry.eof)) break;\n        }\n        const buf = consumeBytes(entry, cap - total);\n        if (buf.length === 0) break;\n        parts.push(buf);\n        total += buf.length;\n      }\n      return { ok: true, data: Buffer.concat(parts).toString('utf8') };\n    }\n    case 'setTimeout': {\n      const entry = sockets.get(Math.trunc(Number(args[0])));\n      const ms = Math.max(0, Math.trunc(Number(args[1]) || 0));\n      if (!entry) return { ok: false, error: 'Invalid socket handle' };\n      entry.timeoutMs = ms;\n      if (entry.kind === 'sock' && entry.sock) entry.sock.setTimeout(ms);\n      return { ok: true };\n    }\n    case 'close': {\n      const h = Math.trunc(Number(args[0]));\n      const entry = sockets.get(h);\n      if (!entry) return { ok: true };\n      sockets.delete(h);\n      if (entry.kind === 'server') {\n        entry.closed = true;\n        entry.server.close();\n      } else {\n        await new Promise((resolve) => {\n          if (entry.sock.destroyed) { resolve(); return; }\n          entry.sock.end(() => resolve());\n          setTimeout(() => {\n            if (!entry.sock.destroyed) entry.sock.destroy();\n            resolve();\n          }, 50);\n        });\n      }\n      return { ok: true };\n    }\n    case 'resolve': {\n      const host = String(args[0] || '');\n      try {\n        const res = await dns.promises.lookup(host, { family: 4 });\n        return { ok: true, ip: res.address };\n      } catch (err) {\n        try {\n          const res = await dns.promises.lookup(host);\n          return { ok: true, ip: res.address };\n        } catch (err2) {\n          return { ok: false, ip: '', error: err2 && err2.message ? err2.message : String(err2) };\n        }\n      }\n    }\n    case 'httpRequest': {\n      const [method, url, headers, body] = args;\n      const res = await doHttpRequest(method, url, headers, body);\n      return { ok: true, res };\n    }\n    case 'httpReadRequest': {\n      return await handleReadHttpRequest(Math.trunc(Number(args[0])));\n    }\n    default:\n      return { ok: false, error: 'Unknown net command: ' + cmd };\n  }\n}\n\nparentPort.on('message', async (msg) => {\n  let out;\n  try {\n    out = await processCmd(msg);\n  } catch (err) {\n    out = { ok: false, error: err && err.message ? err.message : String(err) };\n  }\n  const encoded = Buffer.from(JSON.stringify(out), 'utf8');\n  const maxLen = dataBuf.length;\n  const copyLen = Math.min(encoded.length, maxLen);\n  dataBuf.set(encoded.subarray(0, copyLen), 0);\n  Atomics.store(ctrl, 1, copyLen);\n  Atomics.store(ctrl, 0, 2);\n  Atomics.notify(ctrl, 0, 1);\n});\n", { eval: true, workerData: { sab } });
    if (typeof _worker.unref === 'function') _worker.unref();
    return true;
  };
  const _call = (cmd, args, timeoutMs = 35000) => {
    if (!_ensure() || !_ctrl || !_view) { _lastErr = 'Network sockets require Node.js runtime'; return { ok: false, error: _lastErr }; }
    Atomics.store(_ctrl, 0, 1);
    _worker.postMessage({ cmd, args });
    const start = Date.now();
    while (Atomics.load(_ctrl, 0) === 1) {
      const rem = timeoutMs - (Date.now() - start);
      if (rem <= 0) { _lastErr = 'Network operation timed out'; return { ok: false, error: _lastErr }; }
      Atomics.wait(_ctrl, 0, 1, Math.min(rem, 5000));
    }
    const len = Atomics.load(_ctrl, 1);
    const copy = new Uint8Array(len);
    copy.set(_view.subarray(0, len));
    try {
      const p = JSON.parse(_dec.decode(copy));
      if (p && p.error) _lastErr = String(p.error);
      else if (p && p.ok) _lastErr = '';
      return p;
    } catch { _lastErr = 'Malformed net worker response'; return { ok: false, error: _lastErr }; }
  };
  const _parseUrl = (raw) => {
    let s = String(raw ?? '').trim(), protocol = '', host = '', port = 0, path = '/', query = '';
    const pi = s.indexOf('://'); if (pi >= 0) { protocol = s.slice(0, pi).toLowerCase(); s = s.slice(pi + 3); }
    const hi = s.indexOf('#'); if (hi >= 0) s = s.slice(0, hi);
    const qi = s.indexOf('?'); if (qi >= 0) { query = s.slice(qi + 1); s = s.slice(0, qi); }
    const si = s.indexOf('/'); let auth = s;
    if (si >= 0) { auth = s.slice(0, si); path = s.slice(si) || '/'; }
    const ai = auth.lastIndexOf('@'); if (ai >= 0) auth = auth.slice(ai + 1);
    if (auth.startsWith('[')) {
      const cb = auth.indexOf(']');
      if (cb >= 0) { host = auth.slice(1, cb); const r = auth.slice(cb + 1); if (r.startsWith(':')) port = Number.parseInt(r.slice(1), 10) || 0; }
      else host = auth;
    } else {
      const ci = auth.lastIndexOf(':');
      if (ci >= 0) { host = auth.slice(0, ci); port = Number.parseInt(auth.slice(ci + 1), 10) || 0; }
      else host = auth;
    }
    if (!port) { if (protocol === 'https' || protocol === 'wss') port = 443; else if (protocol === 'http' || protocol === 'ws') port = 80; }
    return { protocol, host, port, path, query };
  };
  const _unres = (b) => (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || (b >= 48 && b <= 57) || b === 45 || b === 95 || b === 46 || b === 126;
  const _urlEncode = (str) => { const bs = _enc.encode(String(str ?? '')); let o = ''; for (let i = 0; i < bs.length; i++) o += _unres(bs[i]) ? String.fromCharCode(bs[i]) : '%' + bs[i].toString(16).toUpperCase().padStart(2, '0'); return o; };
  const _hv = (c) => c >= 48 && c <= 57 ? c - 48 : (c >= 65 && c <= 70 ? c - 55 : (c >= 97 && c <= 102 ? c - 87 : -1));
  const _urlDecode = (str) => {
    const s = String(str ?? ''), bs = [];
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c === 43) bs.push(32);
      else if (c === 37 && i + 2 < s.length) { const a = _hv(s.charCodeAt(i + 1)), b = _hv(s.charCodeAt(i + 2)); if (a >= 0 && b >= 0) { bs.push((a << 4) | b); i += 2; } else bs.push(c & 255); }
      else if (c < 128) bs.push(c);
      else { const e = _enc.encode(s[i]); for (let j = 0; j < e.length; j++) bs.push(e[j]); }
    }
    return _dec.decode(new Uint8Array(bs));
  };
  const _httpReq = (method, url, pairs, body) => {
    if (_ensure()) {
      const r = _call('httpRequest', [String(method || 'GET'), String(url || ''), pairs || [], String(body ?? '')]);
      if (r && r.ok && r.res) { if (r.res.error) _lastErr = String(r.res.error); return r.res; }
      return { status: 0, ok: false, body: '', headers: [], error: (r && r.error) || _lastErr || 'HTTP error' };
    }
    try {
      const XHR = typeof XMLHttpRequest !== 'undefined' ? XMLHttpRequest : null;
      if (!XHR) { _lastErr = 'HTTP client unavailable in this environment'; return { status: 0, ok: false, body: '', headers: [], error: _lastErr }; }
      const xhr = new XHR();
      xhr.open(String(method || 'GET').toUpperCase(), String(url || ''), false);
      for (const [k, v] of (pairs || [])) { try { xhr.setRequestHeader(k, v); } catch {} }
      xhr.send(body ? String(body) : null);
      const outHdrs = [];
      for (const line of String(xhr.getAllResponseHeaders() || '').split(/\r?\n/)) {
        const idx = line.indexOf(':');
        if (idx > 0) outHdrs.push([line.slice(0, idx).trim().toLowerCase(), line.slice(idx + 1).trim()]);
      }
      const st = Number(xhr.status) || 0;
      return { status: st, ok: st >= 200 && st < 300, body: String(xhr.responseText ?? ''), headers: outHdrs, error: st === 0 ? 'HTTP request failed' : '' };
    } catch (e) {
      _lastErr = (e && e.message) || String(e);
      return { status: 0, ok: false, body: '', headers: [], error: _lastErr };
    }
  };
  const _reason = (c) => ({ 200: 'OK', 201: 'Created', 204: 'No Content', 301: 'Moved Permanently', 302: 'Found', 304: 'Not Modified', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable' }[c | 0] || (c >= 200 && c < 300 ? 'OK' : 'Status'));
  const _pairsToMap = (pairs) => { const m = new Map(); if (Array.isArray(pairs)) { for (const p of pairs) { if (Array.isArray(p) && p.length >= 2) m.set(String(p[0]).toLowerCase(), String(p[1])); } } return m; };
  const _hdrsToPairs = (h) => { if (h instanceof Map) return Array.from(h.entries()).map(([k, v]) => [String(k), String(v)]); if (h && typeof h === 'object') return Object.entries(h).map(([k, v]) => [String(k), String(v)]); return []; };
  const _sleep = (ms) => {
    const d = Math.max(0, Math.trunc(Number(ms) || 0)); if (d <= 0) return;
    if (typeof SharedArrayBuffer !== 'undefined' && typeof Atomics !== 'undefined') { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, d); return; } catch {} }
    const end = Date.now() + Math.min(d, 5000); while (Date.now() < end) {}
  };
  return {
    call: _call,
    lastError: () => _lastErr,
    parseUrl: _parseUrl,
    urlEncode: _urlEncode,
    urlDecode: _urlDecode,
    sleep: _sleep,
    httpRequestRaw: _httpReq,
    httpRequest: (method, url, headers, body) => {
      const r = _httpReq(method, url, _hdrsToPairs(headers), body);
      return { status: r.status || 0, ok: Boolean(r.ok), body: String(r.body || ''), headers: _pairsToMap(r.headers), error: String(r.error || '') };
    },
    httpReadRequest: (sock) => {
      const r = _call('httpReadRequest', [Number(sock)]);
      const q = (r && r.ok && r.req) ? r.req : { method: '', path: '', query: '', version: '', headers: [], body: '', error: (r && r.error) || _lastErr || 'Failed to read HTTP request' };
      return { method: String(q.method || ''), path: String(q.path || ''), query: String(q.query || ''), version: String(q.version || ''), headers: _pairsToMap(q.headers), body: String(q.body || ''), error: String(q.error || '') };
    },
    httpWriteResponse: (sock, status, body, contentType) => {
      const code = Math.trunc(Number(status) || 200);
      const b = String(body ?? '');
      const ct = String(contentType ?? '').trim() || 'text/plain; charset=utf-8';
      const raw = 'HTTP/1.1 ' + code + ' ' + _reason(code) + '\r\nContent-Type: ' + ct + '\r\nContent-Length: ' + _enc.encode(b).length + '\r\nConnection: close\r\n\r\n' + b;
      const r = _call('send', [Number(sock), raw]);
      return Boolean(r.ok && r.bytes > 0);
    },
  };
})();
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
      _tl_host_println_str(ptr, len) { onPrint(readCString(memoryRef, ptr, len) + '\n'); },
      _tl_host_print_num(n) { onPrint(String(n)); },
      _tl_host_println_num(n) { onPrint(String(n) + '\n'); },
      _tl_host_print_bool(b) { onPrint(b ? 'true' : 'false'); },
      _tl_host_println_bool(b) { onPrint((b ? 'true' : 'false') + '\n'); },
      _tl_host_eprintln(ptr, len) { onError(readCString(memoryRef, ptr, len)); },
      _tl_host_read_line_len() {
        const g = typeof globalThis !== 'undefined' ? globalThis : {};
        let line = '';
        if (customRuntime && typeof customRuntime.readLineSync === 'function') {
          line = String(customRuntime.readLineSync() ?? '');
        } else if (Array.isArray(g.__tlStdinQueue) && g.__tlStdinQueue.length > 0) {
          line = String(g.__tlStdinQueue.shift());
        } else if (typeof g.__tlStdin === 'string') {
          const idx = g.__tlStdin.indexOf('\n');
          if (idx < 0) { line = g.__tlStdin.replace(/\r$/, ''); g.__tlStdin = ''; }
          else { line = g.__tlStdin.slice(0, idx).replace(/\r$/, ''); g.__tlStdin = g.__tlStdin.slice(idx + 1); }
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
          text = g.__tlStdinQueue.map(String).join('\n');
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
        const raw = `HTTP/1.1 ${status | 0} ${reason}\r\nContent-Type: ${ct}\r\nContent-Length: ${byteLen}\r\nConnection: close\r\n\r\n${body}`;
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

export async function runMain(source = "typelang-native-0.7.0-wasm-js.wasm", options = {}) {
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
      return runMain("typelang-native-0.7.0-wasm-js.wasm", { args: process.argv.slice(2) }).then((code) => {
        if (typeof code === 'number' && code !== 0) process.exit(code);
      });
    }
  }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
