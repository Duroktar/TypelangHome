// Browser-safe synchronous Network I/O bridge for TypeLang runtime engines
// Uses Node.js worker_threads + SharedArrayBuffer + Atomics.wait when available,
// and falls back cleanly to synchronous XMLHttpRequest for HTTP in browsers.

export interface ParsedUrl {
  protocol: string;
  host: string;
  port: number;
  path: string;
  query: string;
}

export interface HttpBridgeResponse {
  status: number;
  ok: boolean;
  body: string;
  headers: Array<[string, string]>;
  error: string;
}

export interface HttpBridgeRequest {
  method: string;
  path: string;
  query: string;
  version: string;
  headers: Array<[string, string]>;
  body: string;
  error: string;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8');

export function parseUrlPure(rawUrl: string): ParsedUrl {
  let s = String(rawUrl ?? '').trim();
  let protocol = '';
  let host = '';
  let port = 0;
  let path = '/';
  let query = '';

  const protoIdx = s.indexOf('://');
  if (protoIdx >= 0) {
    protocol = s.slice(0, protoIdx).toLowerCase();
    s = s.slice(protoIdx + 3);
  }

  const hashIdx = s.indexOf('#');
  if (hashIdx >= 0) {
    s = s.slice(0, hashIdx);
  }

  const qIdx = s.indexOf('?');
  if (qIdx >= 0) {
    query = s.slice(qIdx + 1);
    s = s.slice(0, qIdx);
  }

  const slashIdx = s.indexOf('/');
  let authority = s;
  if (slashIdx >= 0) {
    authority = s.slice(0, slashIdx);
    path = s.slice(slashIdx) || '/';
  } else {
    path = '/';
  }

  const atIdx = authority.lastIndexOf('@');
  if (atIdx >= 0) {
    authority = authority.slice(atIdx + 1);
  }

  if (authority.startsWith('[')) {
    const closeBracket = authority.indexOf(']');
    if (closeBracket >= 0) {
      host = authority.slice(1, closeBracket);
      const rest = authority.slice(closeBracket + 1);
      if (rest.startsWith(':')) {
        const parsedPort = Number.parseInt(rest.slice(1), 10);
        if (Number.isFinite(parsedPort) && parsedPort > 0) port = parsedPort;
      }
    } else {
      host = authority;
    }
  } else {
    const colonIdx = authority.lastIndexOf(':');
    if (colonIdx >= 0) {
      host = authority.slice(0, colonIdx);
      const parsedPort = Number.parseInt(authority.slice(colonIdx + 1), 10);
      if (Number.isFinite(parsedPort) && parsedPort > 0) port = parsedPort;
    } else {
      host = authority;
    }
  }

  if (port === 0) {
    if (protocol === 'https' || protocol === 'wss') port = 443;
    else if (protocol === 'http' || protocol === 'ws') port = 80;
  }

  return { protocol, host, port, path, query };
}

function isUnreservedByte(b: number): boolean {
  return (
    (b >= 0x41 && b <= 0x5a) || // A-Z
    (b >= 0x61 && b <= 0x7a) || // a-z
    (b >= 0x30 && b <= 0x39) || // 0-9
    b === 0x2d || // -
    b === 0x5f || // _
    b === 0x2e || // .
    b === 0x7e    // ~
  );
}

export function urlEncodePure(str: string): string {
  const bytes = utf8Encoder.encode(String(str ?? ''));
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (isUnreservedByte(b)) {
      out += String.fromCharCode(b);
    } else {
      out += '%' + b.toString(16).toUpperCase().padStart(2, '0');
    }
  }
  return out;
}

function hexVal(ch: number): number {
  if (ch >= 0x30 && ch <= 0x39) return ch - 0x30;
  if (ch >= 0x41 && ch <= 0x46) return ch - 0x41 + 10;
  if (ch >= 0x61 && ch <= 0x66) return ch - 0x61 + 10;
  return -1;
}

export function urlDecodePure(str: string): string {
  const s = String(str ?? '');
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x2b /* + */) {
      bytes.push(0x20);
    } else if (c === 0x25 /* % */ && i + 2 < s.length) {
      const h1 = hexVal(s.charCodeAt(i + 1));
      const h2 = hexVal(s.charCodeAt(i + 2));
      if (h1 >= 0 && h2 >= 0) {
        bytes.push((h1 << 4) | h2);
        i += 2;
      } else {
        bytes.push(c & 0xff);
      }
    } else if (c < 0x80) {
      bytes.push(c);
    } else {
      const encoded = utf8Encoder.encode(s[i]);
      for (let j = 0; j < encoded.length; j++) bytes.push(encoded[j]);
    }
  }
  return utf8Decoder.decode(new Uint8Array(bytes));
}

export function httpStatusReason(status: number): string {
  const code = Math.trunc(status);
  switch (code) {
    case 200: return 'OK';
    case 201: return 'Created';
    case 204: return 'No Content';
    case 301: return 'Moved Permanently';
    case 302: return 'Found';
    case 304: return 'Not Modified';
    case 400: return 'Bad Request';
    case 401: return 'Unauthorized';
    case 403: return 'Forbidden';
    case 404: return 'Not Found';
    case 405: return 'Method Not Allowed';
    case 500: return 'Internal Server Error';
    case 502: return 'Bad Gateway';
    case 503: return 'Service Unavailable';
    default: return code >= 200 && code < 300 ? 'OK' : 'Status';
  }
}

export function formatHttpResponse(status: number, body: string, contentType: string): string {
  const code = Math.trunc(Number(status) || 200);
  const bodyStr = String(body ?? '');
  const ct = String(contentType ?? '').trim() || 'text/plain; charset=utf-8';
  const bodyBytes = utf8Encoder.encode(bodyStr).length;
  return (
    `HTTP/1.1 ${code} ${httpStatusReason(code)}\r\n` +
    `Content-Type: ${ct}\r\n` +
    `Content-Length: ${bodyBytes}\r\n` +
    `Connection: close\r\n` +
    `\r\n` +
    bodyStr
  );
}

function getBuiltinModuleSafe(name: string): any {
  try {
    if (typeof process !== 'undefined' && typeof (process as any).getBuiltinModule === 'function') {
      return (process as any).getBuiltinModule(name);
    }
  } catch {
    // Ignore in browser/sandbox
  }
  return null;
}

const WORKER_SCRIPT = `
const { parentPort, workerData } = require('node:worker_threads');
const net = require('node:net');
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');

const sab = workerData.sab;
const ctrl = new Int32Array(sab, 0, 4);
const dataBuf = new Uint8Array(sab, 16);

const sockets = new Map();
let nextHandle = 1;

function wakeAll(entry) {
  const list = entry.waiters.splice(0, entry.waiters.length);
  for (const fn of list) fn();
}

function wrapSocket(sock) {
  const id = nextHandle++;
  const entry = {
    kind: 'sock',
    sock,
    chunks: [],
    eof: false,
    error: '',
    timeoutMs: 0,
    waiters: [],
  };
  sock.on('data', (chunk) => {
    entry.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    wakeAll(entry);
  });
  sock.on('end', () => {
    entry.eof = true;
    wakeAll(entry);
  });
  sock.on('close', () => {
    entry.eof = true;
    wakeAll(entry);
  });
  sock.on('error', (err) => {
    entry.error = err && err.message ? err.message : String(err);
    entry.eof = true;
    wakeAll(entry);
  });
  sockets.set(id, entry);
  return id;
}

function totalChunkBytes(entry) {
  let sum = 0;
  for (const c of entry.chunks) sum += c.length;
  return sum;
}

function waitForData(entry, timeoutMs) {
  if (entry.chunks.length > 0 || entry.eof) return Promise.resolve(true);
  const limit = timeoutMs > 0 ? timeoutMs : 30000;
  return new Promise((resolve) => {
    let timer = null;
    const onReady = () => {
      if (timer) clearTimeout(timer);
      resolve(true);
    };
    entry.waiters.push(onReady);
    timer = setTimeout(() => {
      const idx = entry.waiters.indexOf(onReady);
      if (idx >= 0) entry.waiters.splice(idx, 1);
      if (!entry.error) entry.error = 'Socket read timed out';
      resolve(false);
    }, limit);
  });
}

function consumeBytes(entry, maxBytes) {
  if (entry.chunks.length === 0) return Buffer.alloc(0);
  const limit = maxBytes > 0 ? maxBytes : 65536;
  const parts = [];
  let remaining = limit;
  while (remaining > 0 && entry.chunks.length > 0) {
    const head = entry.chunks[0];
    if (head.length <= remaining) {
      parts.push(head);
      remaining -= head.length;
      entry.chunks.shift();
    } else {
      parts.push(head.subarray(0, remaining));
      entry.chunks[0] = head.subarray(remaining);
      remaining = 0;
    }
  }
  return Buffer.concat(parts);
}

function findHeaderEnd(buf) {
  return buf.indexOf('\\r\\n\\r\\n');
}

async function handleReadHttpRequest(handle) {
  const entry = sockets.get(handle);
  if (!entry || entry.kind !== 'sock') {
    return { ok: false, error: 'Invalid socket handle' };
  }
  let acc = Buffer.alloc(0);
  while (findHeaderEnd(acc) < 0) {
    if (entry.chunks.length === 0) {
      if (entry.eof) break;
      const got = await waitForData(entry, entry.timeoutMs);
      if (!got) return { ok: false, error: entry.error || 'Timeout reading HTTP headers' };
      if (entry.chunks.length === 0 && entry.eof) break;
    }
    const next = consumeBytes(entry, 65536);
    if (next.length > 0) acc = Buffer.concat([acc, next]);
    if (acc.length > 1048576) {
      return { ok: false, error: 'HTTP headers too large' };
    }
  }

  const hdrEnd = findHeaderEnd(acc);
  if (hdrEnd < 0) {
    return { ok: false, error: entry.error || 'Incomplete HTTP request headers' };
  }

  const headerText = acc.subarray(0, hdrEnd).toString('utf8');
  let bodyBuf = acc.subarray(hdrEnd + 4);

  const lines = headerText.split('\\r\\n');
  const reqLine = (lines[0] || '').trim();
  const parts = reqLine.split(' ');
  const method = parts[0] || '';
  const target = parts[1] || '/';
  const version = parts[2] || 'HTTP/1.1';
  const qIdx = target.indexOf('?');
  const pathPart = qIdx >= 0 ? target.slice(0, qIdx) : target;
  const queryPart = qIdx >= 0 ? target.slice(qIdx + 1) : '';

  const headers = [];
  let contentLen = 0;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const colon = line.indexOf(':');
    if (colon > 0) {
      const k = line.slice(0, colon).trim().toLowerCase();
      const v = line.slice(colon + 1).trim();
      headers.push([k, v]);
      if (k === 'content-length') {
        const parsed = Number.parseInt(v, 10);
        if (Number.isFinite(parsed) && parsed > 0) contentLen = parsed;
      }
    }
  }

  while (bodyBuf.length < contentLen) {
    const needed = contentLen - bodyBuf.length;
    if (entry.chunks.length === 0) {
      if (entry.eof) break;
      const got = await waitForData(entry, entry.timeoutMs);
      if (!got) break;
    }
    const chunk = consumeBytes(entry, needed);
    if (chunk.length > 0) bodyBuf = Buffer.concat([bodyBuf, chunk]);
    else if (entry.eof) break;
  }

  if (bodyBuf.length > contentLen) {
    const extra = bodyBuf.subarray(contentLen);
    entry.chunks.unshift(extra);
    bodyBuf = bodyBuf.subarray(0, contentLen);
  }

  return {
    ok: true,
    req: {
      method,
      path: pathPart || '/',
      query: queryPart,
      version,
      headers,
      body: bodyBuf.toString('utf8'),
      error: '',
    },
  };
}

function doHttpRequest(method, rawUrl, headerPairs, body, redirectsLeft = 5) {
  return new Promise((resolve) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
    } catch (e) {
      resolve({ status: 0, ok: false, body: '', headers: [], error: 'Invalid URL: ' + rawUrl });
      return;
    }
    const isHttps = parsedUrl.protocol === 'https:';
    const mod = isHttps ? https : http;
    const reqHeaders = {};
    let hasContentType = false;
    let hasUserAgent = false;
    for (const [k, v] of (headerPairs || [])) {
      const lk = String(k).toLowerCase();
      reqHeaders[k] = String(v);
      if (lk === 'content-type') hasContentType = true;
      if (lk === 'user-agent') hasUserAgent = true;
    }
    if (!hasUserAgent) reqHeaders['User-Agent'] = 'TypeLang/1.0';
    reqHeaders['Connection'] = 'close';
    const bodyBuf = body ? Buffer.from(String(body), 'utf8') : null;
    if (bodyBuf && bodyBuf.length > 0) {
      reqHeaders['Content-Length'] = String(bodyBuf.length);
      if (!hasContentType) reqHeaders['Content-Type'] = 'text/plain; charset=utf-8';
    }

    const req = mod.request(
      parsedUrl,
      { method: String(method || 'GET').toUpperCase(), headers: reqHeaders, timeout: 25000 },
      (res) => {
        const status = res.statusCode || 0;
        const loc = res.headers.location;
        if (redirectsLeft > 0 && loc && [301, 302, 303, 307, 308].includes(status)) {
          res.resume();
          const nextUrl = new URL(loc, parsedUrl).href;
          const nextMethod = status === 303 ? 'GET' : method;
          const nextBody = status === 303 ? '' : body;
          doHttpRequest(nextMethod, nextUrl, headerPairs, nextBody, redirectsLeft - 1).then(resolve);
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const outHeaders = [];
          for (const [k, v] of Object.entries(res.headers)) {
            if (v === undefined) continue;
            outHeaders.push([k.toLowerCase(), Array.isArray(v) ? v.join(', ') : String(v)]);
          }
          resolve({
            status,
            ok: status >= 200 && status < 300,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: outHeaders,
            error: '',
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('HTTP request timed out'));
    });
    req.on('error', (err) => {
      resolve({
        status: 0,
        ok: false,
        body: '',
        headers: [],
        error: err && err.message ? err.message : String(err),
      });
    });
    if (bodyBuf && bodyBuf.length > 0) req.write(bodyBuf);
    req.end();
  });
}

async function processCmd(msg) {
  const { cmd, args } = msg;
  switch (cmd) {
    case 'connect': {
      const host = String(args[0] || '');
      const port = Math.trunc(Number(args[1]) || 0);
      return await new Promise((resolve) => {
        const sock = net.createConnection({ host, port });
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            sock.destroy();
            resolve({ ok: false, error: 'Connection timed out' });
          }
        }, 15000);
        sock.once('connect', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const handle = wrapSocket(sock);
          resolve({ ok: true, handle });
        });
        sock.once('error', (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ ok: false, error: err && err.message ? err.message : String(err) });
        });
      });
    }
    case 'listen': {
      const port = Math.trunc(Number(args[0]) || 0);
      return await new Promise((resolve) => {
        const srvEntry = {
          kind: 'server',
          server: null,
          pending: [],
          waiters: [],
          error: '',
          timeoutMs: 0,
          closed: false,
        };
        const server = net.createServer((clientSock) => {
          const clientHandle = wrapSocket(clientSock);
          srvEntry.pending.push(clientHandle);
          wakeAll(srvEntry);
        });
        srvEntry.server = server;
        let settled = false;
        server.once('error', (err) => {
          const errMsg = err && err.message ? err.message : String(err);
          srvEntry.error = errMsg;
          wakeAll(srvEntry);
          if (!settled) {
            settled = true;
            resolve({ ok: false, error: errMsg });
          }
        });
        server.listen(port, '0.0.0.0', () => {
          if (settled) return;
          settled = true;
          const id = nextHandle++;
          sockets.set(id, srvEntry);
          resolve({ ok: true, handle: id });
        });
      });
    }
    case 'localPort': {
      const entry = sockets.get(Math.trunc(Number(args[0])));
      if (!entry) return { ok: false, port: -1, error: 'Invalid socket handle' };
      if (entry.kind === 'server') {
        const addr = entry.server.address();
        return { ok: true, port: addr && typeof addr === 'object' ? addr.port : -1 };
      }
      return { ok: true, port: entry.sock.localPort || -1 };
    }
    case 'accept': {
      const entry = sockets.get(Math.trunc(Number(args[0])));
      if (!entry || entry.kind !== 'server') return { ok: false, error: 'Invalid listener handle' };
      if (entry.pending.length > 0) {
        return { ok: true, handle: entry.pending.shift() };
      }
      if (entry.closed) return { ok: false, error: 'Server closed' };
      const limit = entry.timeoutMs > 0 ? entry.timeoutMs : 30000;
      return await new Promise((resolve) => {
        let timer = null;
        const onReady = () => {
          if (timer) clearTimeout(timer);
          if (entry.pending.length > 0) resolve({ ok: true, handle: entry.pending.shift() });
          else resolve({ ok: false, error: entry.error || 'Accept failed' });
        };
        entry.waiters.push(onReady);
        timer = setTimeout(() => {
          const idx = entry.waiters.indexOf(onReady);
          if (idx >= 0) entry.waiters.splice(idx, 1);
          resolve({ ok: false, error: 'Accept timed out' });
        }, limit);
      });
    }
    case 'send': {
      const entry = sockets.get(Math.trunc(Number(args[0])));
      const payload = String(args[1] || '');
      if (!entry || entry.kind !== 'sock') return { ok: false, bytes: -1, error: 'Invalid socket handle' };
      if (entry.sock.destroyed) return { ok: false, bytes: -1, error: 'Socket closed' };
      const buf = Buffer.from(payload, 'utf8');
      return await new Promise((resolve) => {
        entry.sock.write(buf, (err) => {
          if (err) resolve({ ok: false, bytes: -1, error: err.message });
          else resolve({ ok: true, bytes: buf.length });
        });
      });
    }
    case 'recv': {
      const entry = sockets.get(Math.trunc(Number(args[0])));
      const maxBytes = Math.max(1, Math.trunc(Number(args[1]) || 4096));
      if (!entry || entry.kind !== 'sock') return { ok: false, data: '', error: 'Invalid socket handle' };
      if (entry.chunks.length === 0 && !entry.eof) {
        await waitForData(entry, entry.timeoutMs);
      }
      const buf = consumeBytes(entry, maxBytes);
      return { ok: true, data: buf.toString('utf8') };
    }
    case 'recvAll': {
      const entry = sockets.get(Math.trunc(Number(args[0])));
      const cap = Number(args[1]) > 0 ? Math.trunc(Number(args[1])) : 1048576;
      if (!entry || entry.kind !== 'sock') return { ok: false, data: '', error: 'Invalid socket handle' };
      const parts = [];
      let total = 0;
      while (total < cap) {
        if (entry.chunks.length === 0) {
          if (entry.eof) break;
          const ok = await waitForData(entry, entry.timeoutMs);
          if (!ok || (entry.chunks.length === 0 && entry.eof)) break;
        }
        const buf = consumeBytes(entry, cap - total);
        if (buf.length === 0) break;
        parts.push(buf);
        total += buf.length;
      }
      return { ok: true, data: Buffer.concat(parts).toString('utf8') };
    }
    case 'setTimeout': {
      const entry = sockets.get(Math.trunc(Number(args[0])));
      const ms = Math.max(0, Math.trunc(Number(args[1]) || 0));
      if (!entry) return { ok: false, error: 'Invalid socket handle' };
      entry.timeoutMs = ms;
      if (entry.kind === 'sock' && entry.sock) entry.sock.setTimeout(ms);
      return { ok: true };
    }
    case 'close': {
      const h = Math.trunc(Number(args[0]));
      const entry = sockets.get(h);
      if (!entry) return { ok: true };
      sockets.delete(h);
      if (entry.kind === 'server') {
        entry.closed = true;
        entry.server.close();
      } else {
        await new Promise((resolve) => {
          if (entry.sock.destroyed) { resolve(); return; }
          entry.sock.end(() => resolve());
          setTimeout(() => {
            if (!entry.sock.destroyed) entry.sock.destroy();
            resolve();
          }, 50);
        });
      }
      return { ok: true };
    }
    case 'resolve': {
      const host = String(args[0] || '');
      try {
        const res = await dns.promises.lookup(host, { family: 4 });
        return { ok: true, ip: res.address };
      } catch (err) {
        try {
          const res = await dns.promises.lookup(host);
          return { ok: true, ip: res.address };
        } catch (err2) {
          return { ok: false, ip: '', error: err2 && err2.message ? err2.message : String(err2) };
        }
      }
    }
    case 'httpRequest': {
      const [method, url, headers, body] = args;
      const res = await doHttpRequest(method, url, headers, body);
      return { ok: true, res };
    }
    case 'httpReadRequest': {
      return await handleReadHttpRequest(Math.trunc(Number(args[0])));
    }
    default:
      return { ok: false, error: 'Unknown net command: ' + cmd };
  }
}

parentPort.on('message', async (msg) => {
  let out;
  try {
    out = await processCmd(msg);
  } catch (err) {
    out = { ok: false, error: err && err.message ? err.message : String(err) };
  }
  const encoded = Buffer.from(JSON.stringify(out), 'utf8');
  const maxLen = dataBuf.length;
  const copyLen = Math.min(encoded.length, maxLen);
  dataBuf.set(encoded.subarray(0, copyLen), 0);
  Atomics.store(ctrl, 1, copyLen);
  Atomics.store(ctrl, 0, 2);
  Atomics.notify(ctrl, 0, 1);
});
`;

class NetBridgeRuntime {
  private worker: any = null;
  private sab: SharedArrayBuffer | null = null;
  private ctrl: Int32Array | null = null;
  private dataView: Uint8Array | null = null;
  private lastErr = '';

  private ensureWorker(): boolean {
    if (this.worker) return true;
    const wt = getBuiltinModuleSafe('worker_threads');
    if (!wt || typeof wt.Worker !== 'function' || typeof SharedArrayBuffer === 'undefined') {
      return false;
    }
    const sab = new SharedArrayBuffer(4 * 1024 * 1024 + 16);
    const ctrl = new Int32Array(sab, 0, 4);
    const dataView = new Uint8Array(sab, 16);
    const worker = new wt.Worker(WORKER_SCRIPT, { eval: true, workerData: { sab } });
    if (typeof worker.unref === 'function') worker.unref();
    this.sab = sab;
    this.ctrl = ctrl;
    this.dataView = dataView;
    this.worker = worker;
    return true;
  }

  private callWorker(cmd: string, args: any[], timeoutMs = 35000): any {
    if (!this.ensureWorker() || !this.ctrl || !this.dataView) {
      this.lastErr = 'Network sockets require Node.js runtime';
      return { ok: false, error: this.lastErr };
    }
    Atomics.store(this.ctrl, 0, 1);
    this.worker.postMessage({ cmd, args });
    const start = Date.now();
    while (Atomics.load(this.ctrl, 0) === 1) {
      const elapsed = Date.now() - start;
      const rem = timeoutMs - elapsed;
      if (rem <= 0) {
        this.lastErr = 'Network operation timed out';
        return { ok: false, error: this.lastErr };
      }
      Atomics.wait(this.ctrl, 0, 1, Math.min(rem, 5000));
    }
    const len = Atomics.load(this.ctrl, 1);
    const copy = new Uint8Array(len);
    copy.set(this.dataView.subarray(0, len));
    const jsonText = utf8Decoder.decode(copy);
    try {
      const parsed = JSON.parse(jsonText);
      if (parsed && parsed.error) this.lastErr = String(parsed.error);
      else if (parsed && parsed.ok) this.lastErr = '';
      return parsed;
    } catch {
      this.lastErr = 'Malformed net worker response';
      return { ok: false, error: this.lastErr };
    }
  }

  public getLastError(): string {
    return this.lastErr;
  }

  public connect(host: string, port: number): number {
    const r = this.callWorker('connect', [String(host ?? ''), Number(port)]);
    return r.ok ? Number(r.handle) : -1;
  }

  public listen(port: number): number {
    const r = this.callWorker('listen', [Number(port)]);
    return r.ok ? Number(r.handle) : -1;
  }

  public localPort(sock: number): number {
    const r = this.callWorker('localPort', [Number(sock)]);
    return r.ok ? Number(r.port) : -1;
  }

  public accept(server: number): number {
    const r = this.callWorker('accept', [Number(server)]);
    return r.ok ? Number(r.handle) : -1;
  }

  public send(sock: number, data: string): number {
    const r = this.callWorker('send', [Number(sock), String(data ?? '')]);
    return r.ok ? Number(r.bytes) : -1;
  }

  public recv(sock: number, maxBytes: number): string {
    const r = this.callWorker('recv', [Number(sock), Number(maxBytes)]);
    return r.ok ? String(r.data ?? '') : '';
  }

  public recvAll(sock: number, maxBytes: number): string {
    const r = this.callWorker('recvAll', [Number(sock), Number(maxBytes)]);
    return r.ok ? String(r.data ?? '') : '';
  }

  public close(sock: number): void {
    this.callWorker('close', [Number(sock)]);
  }

  public setTimeout(sock: number, ms: number): boolean {
    const r = this.callWorker('setTimeout', [Number(sock), Number(ms)]);
    return Boolean(r.ok);
  }

  public resolve(host: string): string {
    const r = this.callWorker('resolve', [String(host ?? '')]);
    return r.ok ? String(r.ip ?? '') : '';
  }

  public httpRequest(
    method: string,
    url: string,
    headerPairs: Array<[string, string]>,
    body: string
  ): HttpBridgeResponse {
    if (this.ensureWorker()) {
      const r = this.callWorker('httpRequest', [
        String(method || 'GET'),
        String(url || ''),
        headerPairs,
        String(body ?? ''),
      ]);
      if (r && r.ok && r.res) {
        if (r.res.error) this.lastErr = String(r.res.error);
        return r.res as HttpBridgeResponse;
      }
      return { status: 0, ok: false, body: '', headers: [], error: r?.error || this.lastErr || 'HTTP error' };
    }

    // Browser synchronous XMLHttpRequest fallback
    try {
      const XHR = (globalThis as any).XMLHttpRequest;
      if (!XHR) {
        this.lastErr = 'HTTP client unavailable in this environment';
        return { status: 0, ok: false, body: '', headers: [], error: this.lastErr };
      }
      const xhr = new XHR();
      xhr.open(String(method || 'GET').toUpperCase(), String(url || ''), false);
      for (const [k, v] of headerPairs) {
        try { xhr.setRequestHeader(k, v); } catch { /* ignore forbidden browser headers */ }
      }
      xhr.send(body ? String(body) : null);
      const rawHdrs = String(xhr.getAllResponseHeaders() || '');
      const outHdrs: Array<[string, string]> = [];
      for (const line of rawHdrs.split(/\r?\n/)) {
        const idx = line.indexOf(':');
        if (idx > 0) {
          outHdrs.push([line.slice(0, idx).trim().toLowerCase(), line.slice(idx + 1).trim()]);
        }
      }
      const st = Number(xhr.status) || 0;
      return {
        status: st,
        ok: st >= 200 && st < 300,
        body: String(xhr.responseText ?? ''),
        headers: outHdrs,
        error: st === 0 ? 'HTTP request failed' : '',
      };
    } catch (err: any) {
      this.lastErr = err?.message || String(err);
      return { status: 0, ok: false, body: '', headers: [], error: this.lastErr };
    }
  }

  public httpReadRequest(sock: number): HttpBridgeRequest {
    const r = this.callWorker('httpReadRequest', [Number(sock)]);
    if (r && r.ok && r.req) {
      return r.req as HttpBridgeRequest;
    }
    return {
      method: '',
      path: '',
      query: '',
      version: '',
      headers: [],
      body: '',
      error: r?.error || this.lastErr || 'Failed to read HTTP request',
    };
  }

  public httpWriteResponse(sock: number, status: number, body: string, contentType: string): boolean {
    const raw = formatHttpResponse(status, body, contentType);
    const n = this.send(sock, raw);
    return n > 0;
  }

  private sleepOverride: ((ms: number) => void) | null = null;

  public setSleepOverride(fn: ((ms: number) => void) | null): void {
    this.sleepOverride = fn;
  }

  public getSleepOverride(): ((ms: number) => void) | null {
    return this.sleepOverride;
  }

  public sleep(ms: number): void {
    const delay = Math.max(0, Math.trunc(Number(ms) || 0));
    if (this.sleepOverride) {
      this.sleepOverride(delay);
      return;
    }
    const mock = typeof globalThis !== 'undefined' ? (globalThis as any).__tlMockSleep : undefined;
    if (typeof mock === 'function') {
      mock(delay);
      return;
    }
    if (mock === true) return;
    if (delay <= 0) return;
    if (typeof SharedArrayBuffer !== 'undefined' && typeof Atomics !== 'undefined') {
      try {
        const buf = new Int32Array(new SharedArrayBuffer(4));
        Atomics.wait(buf, 0, 0, delay);
        return;
      } catch {
        // Browser main thread prohibits Atomics.wait
      }
    }
    const end = Date.now() + Math.min(delay, 5000);
    while (Date.now() < end) {
      // fallback wait
    }
  }
}

export const sharedNetBridge = new NetBridgeRuntime();

export function buildInlineNetBridgeJS(varName = '$netBridge'): string {
  const workerSrcLit = JSON.stringify(WORKER_SCRIPT);
  return `const ${varName} = (() => {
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
    _worker = new wt.Worker(${workerSrcLit}, { eval: true, workerData: { sab } });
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
      for (const line of String(xhr.getAllResponseHeaders() || '').split(/\\r?\\n/)) {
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
    const d = Math.max(0, Math.trunc(Number(ms) || 0));
    const m = typeof globalThis !== 'undefined' ? globalThis.__tlMockSleep : undefined;
    if (typeof m === 'function') { m(d); return; }
    if (m === true || d <= 0) return;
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
      const raw = 'HTTP/1.1 ' + code + ' ' + _reason(code) + '\\r\\nContent-Type: ' + ct + '\\r\\nContent-Length: ' + _enc.encode(b).length + '\\r\\nConnection: close\\r\\n\\r\\n' + b;
      const r = _call('send', [Number(sock), raw]);
      return Boolean(r.ok && r.bytes > 0);
    },
  };
})();`;
}
