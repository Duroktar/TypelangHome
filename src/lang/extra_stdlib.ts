// ============================================================================
// TypeLang Standard Library — Path & Base64 Modules (Types + Runtime)
// Browser-safe, zero Node-only imports. Keeps checker.ts and evaluator.ts
// minimal and strictly aligned with extra_runtime_js.ts.
// ============================================================================

import {
  Type,
  PRIM_NUMBER,
  PRIM_STRING,
  PRIM_BOOLEAN,
  PRIM_VOID,
} from './types';
import type { TypeEnv } from './checker';
import type { RuntimeEnv } from './evaluator';

const fnType = (params: Array<[string, Type]>, returnType: Type): Type => ({
  kind: 'fun',
  params: params.map(([name, type]) => ({ name, type })),
  returnType,
});

const STR_ARRAY: Type = { kind: 'tup', elements: [PRIM_STRING] };
const MAP_STR_STR: Type = { kind: 'cons', name: 'Map', args: [PRIM_STRING, PRIM_STRING] };
const URL_PARTS_TYPE: Type = {
  kind: 'rec',
  fields: [
    { name: 'protocol', type: PRIM_STRING },
    { name: 'host', type: PRIM_STRING },
    { name: 'hostname', type: PRIM_STRING },
    { name: 'port', type: PRIM_STRING },
    { name: 'pathname', type: PRIM_STRING },
    { name: 'search', type: PRIM_STRING },
    { name: 'hash', type: PRIM_STRING },
    { name: 'origin', type: PRIM_STRING },
  ],
};

const mkEmptyTypeEnv = (): TypeEnv => ({
  vars: new Map(),
  mutVars: new Set(),
  gadts: new Map(),
  typeAliases: new Map(),
  modules: new Map(),
  exports: new Set(),
});

const mkEmptyRuntimeEnv = (): RuntimeEnv => ({
  vars: new Map(),
  modules: new Map(),
  exports: new Set(),
});

// ── Portable Path Helpers ────────────────────────────────────────────────────

function normalizeSlashes(p: string): string {
  return String(p ?? '').replace(/\\/g, '/');
}

export function pathNormalize(input: string): string {
  const raw = normalizeSlashes(input);
  if (raw.length === 0) return '.';
  const isAbs = raw.startsWith('/');
  const trailingSlash = raw.length > 1 && raw.endsWith('/');
  const parts = raw.split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (resolved.length > 0 && resolved[resolved.length - 1] !== '..') {
        resolved.pop();
      } else if (!isAbs) {
        resolved.push('..');
      }
    } else {
      resolved.push(part);
    }
  }
  if (resolved.length === 0) {
    return isAbs ? '/' : '.';
  }
  const joined = (isAbs ? '/' : '') + resolved.join('/');
  return trailingSlash && !joined.endsWith('/') ? `${joined}/` : joined;
}

export function pathJoin(a: string, b: string): string {
  return pathJoinAll([a, b]);
}

export function pathJoinAll(parts: string[]): string {
  const nonEmpty: string[] = [];
  for (const part of parts || []) {
    const s = String(part ?? '');
    if (s.length > 0) nonEmpty.push(s);
  }
  if (nonEmpty.length === 0) return '.';
  return pathNormalize(nonEmpty.join('/'));
}

export function pathIsAbsolute(input: string): boolean {
  const raw = String(input ?? '');
  return raw.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(raw);
}

export function pathBasename(input: string): string {
  let raw = normalizeSlashes(input);
  if (raw.length === 0) return '';
  while (raw.length > 1 && raw.endsWith('/')) {
    raw = raw.slice(0, -1);
  }
  if (raw === '/') return '/';
  const idx = raw.lastIndexOf('/');
  return idx >= 0 ? raw.slice(idx + 1) : raw;
}

export function pathDirname(input: string): string {
  let raw = normalizeSlashes(input);
  if (raw.length === 0) return '.';
  while (raw.length > 1 && raw.endsWith('/')) {
    raw = raw.slice(0, -1);
  }
  if (raw === '/') return '/';
  const idx = raw.lastIndexOf('/');
  if (idx < 0) return '.';
  if (idx === 0) return '/';
  return raw.slice(0, idx);
}

export function pathExtname(input: string): string {
  const base = pathBasename(input);
  if (!base || base === '/' || base === '.' || base === '..') return '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot);
}

export function pathStem(input: string): string {
  const base = pathBasename(input);
  if (!base || base === '/') return base;
  const ext = pathExtname(base);
  return ext.length > 0 ? base.slice(0, -ext.length) : base;
}

export function pathWithExt(input: string, ext: string): string {
  const raw = normalizeSlashes(input);
  if (raw.length === 0) return '';
  const dir = pathDirname(raw);
  const stem = pathStem(raw);
  const rawExt = String(ext ?? '');
  const nextExt = rawExt.length === 0 ? '' : rawExt.startsWith('.') ? rawExt : `.${rawExt}`;
  const nextBase = `${stem}${nextExt}`;
  if (dir === '.') return nextBase;
  if (dir === '/') return `/${nextBase}`;
  return `${dir}/${nextBase}`;
}

export function pathSplit(input: string): string[] {
  const norm = pathNormalize(input);
  if (norm === '.' || norm === '/') return [];
  return norm.split('/').filter(seg => seg.length > 0);
}

// ── RFC 4648 UTF-8-Safe Base64 Helpers ───────────────────────────────────────

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

function encodeUtf8Bytes(str: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str);
  }
  const out: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i++;
      }
    }
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return new Uint8Array(out);
}

function decodeUtf8Bytes(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8').decode(bytes);
  }
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (bytes[i++] & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const cp = ((b0 & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      out += String.fromCharCode(cp);
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const cp =
        ((b0 & 0x07) << 18) |
        ((bytes[i++] & 0x3f) << 12) |
        ((bytes[i++] & 0x3f) << 6) |
        (bytes[i++] & 0x3f);
      const adj = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (adj >> 10), 0xdc00 + (adj & 0x3ff));
    } else {
      out += '\uFFFD';
    }
  }
  return out;
}

export function base64Encode(input: string): string {
  const bytes = encodeUtf8Bytes(String(input ?? ''));
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += B64_ALPHABET[(triple >> 18) & 0x3f];
    out += B64_ALPHABET[(triple >> 12) & 0x3f];
    out += has1 ? B64_ALPHABET[(triple >> 6) & 0x3f] : '=';
    out += has2 ? B64_ALPHABET[triple & 0x3f] : '=';
  }
  return out;
}

function normalizeBase64Input(input: string, allowUrlSafe: boolean): string | null {
  let clean = String(input ?? '').replace(/\s+/g, '');
  if (clean.length === 0) return '';
  if (allowUrlSafe) {
    clean = clean.replace(/-/g, '+').replace(/_/g, '/');
    const rem = clean.length % 4;
    if (rem === 1) return null;
    if (rem === 2) clean += '==';
    else if (rem === 3) clean += '=';
  } else if (clean.length % 4 !== 0) {
    return null;
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) return null;
  const eqIdx = clean.indexOf('=');
  if (eqIdx !== -1 && eqIdx < clean.length - 2) return null;
  return clean;
}

export function base64IsValid(input: string): boolean {
  const raw = String(input ?? '').replace(/\s+/g, '');
  if (raw.length === 0) return true;
  if (raw.includes('+') || raw.includes('/')) {
    if (raw.includes('-') || raw.includes('_')) return false;
    return normalizeBase64Input(raw, false) !== null;
  }
  return normalizeBase64Input(raw, true) !== null;
}

export function base64Decode(encoded: string): string {
  const clean = normalizeBase64Input(encoded, false);
  if (clean === null) {
    throw new Error('Base64.decode: invalid Base64 input');
  }
  return decodeNormalizedBase64(clean);
}

export function base64EncodeUrl(input: string): string {
  return base64Encode(input).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64DecodeUrl(encoded: string): string {
  const clean = normalizeBase64Input(encoded, true);
  if (clean === null) {
    throw new Error('Base64.decodeUrl: invalid Base64URL input');
  }
  return decodeNormalizedBase64(clean);
}

function decodeNormalizedBase64(clean: string): string {
  if (clean.length === 0) return '';
  const padLen = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const byteLen = (clean.length / 4) * 3 - padLen;
  const out = new Uint8Array(byteLen);
  let outIdx = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64_LOOKUP[clean.charCodeAt(i)];
    const c1 = B64_LOOKUP[clean.charCodeAt(i + 1)];
    const c2 = clean[i + 2] === '=' ? 0 : B64_LOOKUP[clean.charCodeAt(i + 2)];
    const c3 = clean[i + 3] === '=' ? 0 : B64_LOOKUP[clean.charCodeAt(i + 3)];
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outIdx < byteLen) out[outIdx++] = (triple >> 16) & 0xff;
    if (outIdx < byteLen) out[outIdx++] = (triple >> 8) & 0xff;
    if (outIdx < byteLen) out[outIdx++] = triple & 0xff;
  }
  return decodeUtf8Bytes(out);
}

// ── Portable URL Helpers ─────────────────────────────────────────────────────

export interface TLUrlParts {
  protocol: string;
  host: string;
  hostname: string;
  port: string;
  pathname: string;
  search: string;
  hash: string;
  origin: string;
}

function isUrlUnreserved(b: number): boolean {
  return (
    (b >= 0x41 && b <= 0x5a) ||
    (b >= 0x61 && b <= 0x7a) ||
    (b >= 0x30 && b <= 0x39) ||
    b === 0x2d ||
    b === 0x5f ||
    b === 0x2e ||
    b === 0x7e
  );
}

function urlHexVal(ch: number): number {
  if (ch >= 0x30 && ch <= 0x39) return ch - 0x30;
  if (ch >= 0x41 && ch <= 0x46) return ch - 0x41 + 10;
  if (ch >= 0x61 && ch <= 0x66) return ch - 0x61 + 10;
  return -1;
}

export function urlEncode(input: string): string {
  const bytes = encodeUtf8Bytes(String(input ?? ''));
  const HEX = '0123456789ABCDEF';
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (isUrlUnreserved(b)) {
      out += String.fromCharCode(b);
    } else {
      out += '%' + HEX[(b >> 4) & 0xf] + HEX[b & 0xf];
    }
  }
  return out;
}

function urlDecodeImpl(input: string, plusAsSpace: boolean): string {
  const s = String(input ?? '');
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (plusAsSpace && ch === 0x2b) {
      bytes.push(0x20);
    } else if (ch === 0x25 && i + 2 < s.length) {
      const h1 = urlHexVal(s.charCodeAt(i + 1));
      const h2 = urlHexVal(s.charCodeAt(i + 2));
      if (h1 >= 0 && h2 >= 0) {
        bytes.push((h1 << 4) | h2);
        i += 2;
        continue;
      }
      bytes.push(ch);
    } else if (ch < 0x80) {
      bytes.push(ch);
    } else {
      const sub = encodeUtf8Bytes(s[i]);
      for (let j = 0; j < sub.length; j++) bytes.push(sub[j]);
    }
  }
  return decodeUtf8Bytes(new Uint8Array(bytes));
}

export function urlDecode(input: string): string {
  return urlDecodeImpl(input, false);
}

export function urlParse(rawInput: string): TLUrlParts {
  const empty: TLUrlParts = {
    protocol: '',
    host: '',
    hostname: '',
    port: '',
    pathname: '',
    search: '',
    hash: '',
    origin: '',
  };
  let s = String(rawInput ?? '').trim();
  const schemeSep = s.indexOf('://');
  if (schemeSep <= 0) return empty;
  const scheme = s.slice(0, schemeSep);
  if (!/^[A-Za-z][A-Za-z0-9+.-]*$/.test(scheme)) return empty;
  const protocol = `${scheme.toLowerCase()}:`;
  s = s.slice(schemeSep + 3);

  let hash = '';
  const hashIdx = s.indexOf('#');
  if (hashIdx >= 0) {
    hash = s.slice(hashIdx);
    s = s.slice(0, hashIdx);
  }

  let search = '';
  const queryIdx = s.indexOf('?');
  if (queryIdx >= 0) {
    search = s.slice(queryIdx);
    s = s.slice(0, queryIdx);
  }

  let pathname = '/';
  const slashIdx = s.indexOf('/');
  let authority = s;
  if (slashIdx >= 0) {
    pathname = s.slice(slashIdx) || '/';
    authority = s.slice(0, slashIdx);
  }

  const atIdx = authority.lastIndexOf('@');
  if (atIdx >= 0) {
    authority = authority.slice(atIdx + 1);
  }

  let hostname = '';
  let port = '';
  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']');
    if (closeIdx > 0) {
      hostname = authority.slice(0, closeIdx + 1).toLowerCase();
      if (closeIdx + 1 < authority.length && authority[closeIdx + 1] === ':') {
        port = authority.slice(closeIdx + 2);
      }
    } else {
      hostname = authority.toLowerCase();
    }
  } else {
    const colonIdx = authority.lastIndexOf(':');
    if (colonIdx >= 0) {
      hostname = authority.slice(0, colonIdx).toLowerCase();
      port = authority.slice(colonIdx + 1);
    } else {
      hostname = authority.toLowerCase();
    }
  }

  if (
    (protocol === 'http:' && port === '80') ||
    (protocol === 'https:' && port === '443') ||
    (protocol === 'ws:' && port === '80') ||
    (protocol === 'wss:' && port === '443')
  ) {
    port = '';
  }

  const host = port ? `${hostname}:${port}` : hostname;
  const origin = host ? `${protocol}//${host}` : '';
  return { protocol, host, hostname, port, pathname, search, hash, origin };
}

export function urlFormat(parts: Partial<TLUrlParts>): string {
  const rawProto = String(parts?.protocol ?? '');
  const proto = rawProto ? (rawProto.endsWith(':') ? rawProto : `${rawProto}:`) : '';
  const rawHost = String(parts?.host ?? '');
  const rawHostname = String(parts?.hostname ?? '');
  const rawPort = String(parts?.port ?? '');
  const authority = rawHost || (rawPort ? `${rawHostname}:${rawPort}` : rawHostname);
  const rawPath = String(parts?.pathname ?? '');
  const pathname = rawPath ? (rawPath.startsWith('/') ? rawPath : `/${rawPath}`) : '/';
  const rawSearch = String(parts?.search ?? '');
  const search = rawSearch ? (rawSearch.startsWith('?') ? rawSearch : `?${rawSearch}`) : '';
  const rawHash = String(parts?.hash ?? '');
  const hash = rawHash ? (rawHash.startsWith('#') ? rawHash : `#${rawHash}`) : '';
  if (!proto && !authority) return `${pathname}${search}${hash}`;
  return `${proto}//${authority}${pathname}${search}${hash}`;
}

export function urlParseQueryPairs(input: string): Array<[string, string]> {
  let s = String(input ?? '');
  const qIdx = s.indexOf('?');
  if (qIdx >= 0) s = s.slice(qIdx + 1);
  const hIdx = s.indexOf('#');
  if (hIdx >= 0) s = s.slice(0, hIdx);
  if (s.startsWith('?')) s = s.slice(1);
  if (!s) return [];
  const out: Array<[string, string]> = [];
  for (const part of s.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    if (eq >= 0) {
      out.push([urlDecodeImpl(part.slice(0, eq), true), urlDecodeImpl(part.slice(eq + 1), true)]);
    } else {
      out.push([urlDecodeImpl(part, true), '']);
    }
  }
  return out;
}

export function urlParseQuery(input: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const [k, v] of urlParseQueryPairs(input)) {
    m.set(k, v);
  }
  return m;
}

export function urlBuildQueryFromEntries(entries: Iterable<[string, any]>): string {
  const parts: string[] = [];
  for (const [k, v] of entries) {
    parts.push(`${urlEncode(String(k))}=${urlEncode(String(v ?? ''))}`);
  }
  return parts.join('&');
}

export function urlGetParam(urlOrQuery: string, key: string): string {
  const target = String(key ?? '');
  let found = '';
  for (const [k, v] of urlParseQueryPairs(urlOrQuery)) {
    if (k === target) found = v;
  }
  return found;
}

export function urlHasParam(urlOrQuery: string, key: string): boolean {
  const target = String(key ?? '');
  for (const [k] of urlParseQueryPairs(urlOrQuery)) {
    if (k === target) return true;
  }
  return false;
}

export function urlIsValid(raw: string): boolean {
  const p = urlParse(raw);
  return p.protocol.length > 0 && p.hostname.length > 0;
}

// ── Portable UTC Time Helpers ────────────────────────────────────────────────

export function timeNow(): number {
  return Date.now();
}

export function timeNowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function timeFromParts(
  year: number,
  month: number,
  day: number,
  hours: number,
  minutes: number,
  seconds: number
): number {
  return Date.UTC(
    Math.trunc(year),
    Math.trunc(month) - 1,
    Math.trunc(day),
    Math.trunc(hours),
    Math.trunc(minutes),
    Math.trunc(seconds),
    0
  );
}

export function timeYear(ms: number): number {
  return new Date(Number(ms)).getUTCFullYear();
}

export function timeMonth(ms: number): number {
  return new Date(Number(ms)).getUTCMonth() + 1;
}

export function timeDay(ms: number): number {
  return new Date(Number(ms)).getUTCDate();
}

export function timeHours(ms: number): number {
  return new Date(Number(ms)).getUTCHours();
}

export function timeMinutes(ms: number): number {
  return new Date(Number(ms)).getUTCMinutes();
}

export function timeSeconds(ms: number): number {
  return new Date(Number(ms)).getUTCSeconds();
}

export function timeWeekday(ms: number): number {
  return new Date(Number(ms)).getUTCDay();
}

export function timeFormatIso(ms: number): string {
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '1970-01-01T00:00:00.000Z';
  const y = d.getUTCFullYear();
  const yStr = y < 0 ? `-${String(-y).padStart(4, '0')}` : String(y).padStart(4, '0');
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  const ho = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  const se = String(d.getUTCSeconds()).padStart(2, '0');
  const mms = String(d.getUTCMilliseconds()).padStart(3, '0');
  return `${yStr}-${mo}-${da}T${ho}:${mi}:${se}.${mms}Z`;
}

export function timeParseIso(iso: string): number {
  const raw = String(iso ?? '').trim();
  const m = raw.match(
    /^(-?\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?(?:[Zz]|([+-])(\d{2}):?(\d{2}))?)?$/
  );
  if (!m) return 0;
  const yr = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  const da = parseInt(m[3], 10);
  const ho = m[4] ? parseInt(m[4], 10) : 0;
  const mi = m[5] ? parseInt(m[5], 10) : 0;
  const se = m[6] ? parseInt(m[6], 10) : 0;
  const frac = m[7] ? parseInt(m[7].padEnd(3, '0'), 10) : 0;
  let utc = Date.UTC(yr, mo - 1, da, ho, mi, se, frac);
  if (m[8]) {
    const sign = m[8] === '+' ? 1 : -1;
    const offMin = parseInt(m[9], 10) * 60 + parseInt(m[10], 10);
    utc -= sign * offMin * 60000;
  }
  return utc;
}

export function timeAddSeconds(ms: number, sec: number): number {
  return Number(ms) + Number(sec) * 1000;
}

export function timeAddMinutes(ms: number, min: number): number {
  return Number(ms) + Number(min) * 60000;
}

export function timeAddHours(ms: number, hrs: number): number {
  return Number(ms) + Number(hrs) * 3600000;
}

export function timeAddDays(ms: number, days: number): number {
  return Number(ms) + Number(days) * 86400000;
}

export function timeDiffMs(a: number, b: number): number {
  return Number(a) - Number(b);
}

// ── Checker & Evaluator Registration ─────────────────────────────────────────

export function registerExtraStdlibTypes(
  registerStdModule: (name: string, modEnv: TypeEnv) => void
): void {
  const pathEnv = mkEmptyTypeEnv();
  pathEnv.vars.set('sep', PRIM_STRING);
  pathEnv.vars.set('join', fnType([['a', PRIM_STRING], ['b', PRIM_STRING]], PRIM_STRING));
  pathEnv.vars.set('joinAll', fnType([['parts', STR_ARRAY]], PRIM_STRING));
  pathEnv.vars.set('normalize', fnType([['p', PRIM_STRING]], PRIM_STRING));
  pathEnv.vars.set('dirname', fnType([['p', PRIM_STRING]], PRIM_STRING));
  pathEnv.vars.set('basename', fnType([['p', PRIM_STRING]], PRIM_STRING));
  pathEnv.vars.set('extname', fnType([['p', PRIM_STRING]], PRIM_STRING));
  pathEnv.vars.set('stem', fnType([['p', PRIM_STRING]], PRIM_STRING));
  pathEnv.vars.set('withExt', fnType([['p', PRIM_STRING], ['ext', PRIM_STRING]], PRIM_STRING));
  pathEnv.vars.set('isAbsolute', fnType([['p', PRIM_STRING]], PRIM_BOOLEAN));
  pathEnv.vars.set('split', fnType([['p', PRIM_STRING]], STR_ARRAY));
  for (const name of pathEnv.vars.keys()) pathEnv.exports.add(name);
  registerStdModule('Path', pathEnv);

  const b64Env = mkEmptyTypeEnv();
  b64Env.vars.set('encode', fnType([['input', PRIM_STRING]], PRIM_STRING));
  b64Env.vars.set('decode', fnType([['encoded', PRIM_STRING]], PRIM_STRING));
  b64Env.vars.set('encodeUrl', fnType([['input', PRIM_STRING]], PRIM_STRING));
  b64Env.vars.set('decodeUrl', fnType([['encoded', PRIM_STRING]], PRIM_STRING));
  b64Env.vars.set('isValid', fnType([['input', PRIM_STRING]], PRIM_BOOLEAN));
  for (const name of b64Env.vars.keys()) b64Env.exports.add(name);
  registerStdModule('Base64', b64Env);

  const urlEnv = mkEmptyTypeEnv();
  urlEnv.vars.set('parse', fnType([['raw', PRIM_STRING]], URL_PARTS_TYPE));
  urlEnv.vars.set('format', fnType([['parts', URL_PARTS_TYPE]], PRIM_STRING));
  urlEnv.vars.set('encode', fnType([['input', PRIM_STRING]], PRIM_STRING));
  urlEnv.vars.set('decode', fnType([['encoded', PRIM_STRING]], PRIM_STRING));
  urlEnv.vars.set('parseQuery', fnType([['input', PRIM_STRING]], MAP_STR_STR));
  urlEnv.vars.set('buildQuery', fnType([['params', MAP_STR_STR]], PRIM_STRING));
  urlEnv.vars.set('getParam', fnType([['urlOrQuery', PRIM_STRING], ['key', PRIM_STRING]], PRIM_STRING));
  urlEnv.vars.set('hasParam', fnType([['urlOrQuery', PRIM_STRING], ['key', PRIM_STRING]], PRIM_BOOLEAN));
  urlEnv.vars.set('isValid', fnType([['raw', PRIM_STRING]], PRIM_BOOLEAN));
  for (const name of urlEnv.vars.keys()) urlEnv.exports.add(name);
  registerStdModule('URL', urlEnv);

  const timeEnv = mkEmptyTypeEnv();
  timeEnv.vars.set('now', fnType([], PRIM_NUMBER));
  timeEnv.vars.set('nowSeconds', fnType([], PRIM_NUMBER));
  timeEnv.vars.set(
    'fromParts',
    fnType(
      [
        ['year', PRIM_NUMBER],
        ['month', PRIM_NUMBER],
        ['day', PRIM_NUMBER],
        ['hours', PRIM_NUMBER],
        ['minutes', PRIM_NUMBER],
        ['seconds', PRIM_NUMBER],
      ],
      PRIM_NUMBER
    )
  );
  timeEnv.vars.set('year', fnType([['ms', PRIM_NUMBER]], PRIM_NUMBER));
  timeEnv.vars.set('month', fnType([['ms', PRIM_NUMBER]], PRIM_NUMBER));
  timeEnv.vars.set('day', fnType([['ms', PRIM_NUMBER]], PRIM_NUMBER));
  timeEnv.vars.set('hours', fnType([['ms', PRIM_NUMBER]], PRIM_NUMBER));
  timeEnv.vars.set('minutes', fnType([['ms', PRIM_NUMBER]], PRIM_NUMBER));
  timeEnv.vars.set('seconds', fnType([['ms', PRIM_NUMBER]], PRIM_NUMBER));
  timeEnv.vars.set('weekday', fnType([['ms', PRIM_NUMBER]], PRIM_NUMBER));
  timeEnv.vars.set('formatIso', fnType([['ms', PRIM_NUMBER]], PRIM_STRING));
  timeEnv.vars.set('parseIso', fnType([['iso', PRIM_STRING]], PRIM_NUMBER));
  timeEnv.vars.set('addSeconds', fnType([['ms', PRIM_NUMBER], ['sec', PRIM_NUMBER]], PRIM_NUMBER));
  timeEnv.vars.set('addMinutes', fnType([['ms', PRIM_NUMBER], ['min', PRIM_NUMBER]], PRIM_NUMBER));
  timeEnv.vars.set('addHours', fnType([['ms', PRIM_NUMBER], ['hrs', PRIM_NUMBER]], PRIM_NUMBER));
  timeEnv.vars.set('addDays', fnType([['ms', PRIM_NUMBER], ['days', PRIM_NUMBER]], PRIM_NUMBER));
  timeEnv.vars.set('diffMs', fnType([['a', PRIM_NUMBER], ['b', PRIM_NUMBER]], PRIM_NUMBER));
  timeEnv.vars.set('sleep', fnType([['ms', PRIM_NUMBER]], PRIM_VOID));
  for (const name of timeEnv.vars.keys()) timeEnv.exports.add(name);
  registerStdModule('Time', timeEnv);
}

export function registerExtraStdlibRuntime(
  registerStdModule: (name: string, modEnv: RuntimeEnv) => void,
  sleepFn?: (ms: number) => void
): void {
  const pathEnv = mkEmptyRuntimeEnv();
  pathEnv.vars.set('sep', '/');
  pathEnv.vars.set('join', (a: string, b: string) => pathJoin(a, b));
  pathEnv.vars.set('joinAll', (parts: string[]) => pathJoinAll(parts));
  pathEnv.vars.set('normalize', (p: string) => pathNormalize(p));
  pathEnv.vars.set('dirname', (p: string) => pathDirname(p));
  pathEnv.vars.set('basename', (p: string) => pathBasename(p));
  pathEnv.vars.set('extname', (p: string) => pathExtname(p));
  pathEnv.vars.set('stem', (p: string) => pathStem(p));
  pathEnv.vars.set('withExt', (p: string, ext: string) => pathWithExt(p, ext));
  pathEnv.vars.set('isAbsolute', (p: string) => pathIsAbsolute(p));
  pathEnv.vars.set('split', (p: string) => pathSplit(p));
  for (const name of pathEnv.vars.keys()) pathEnv.exports.add(name);
  registerStdModule('Path', pathEnv);

  const b64Env = mkEmptyRuntimeEnv();
  b64Env.vars.set('encode', (input: string) => base64Encode(input));
  b64Env.vars.set('decode', (encoded: string) => base64Decode(encoded));
  b64Env.vars.set('encodeUrl', (input: string) => base64EncodeUrl(input));
  b64Env.vars.set('decodeUrl', (encoded: string) => base64DecodeUrl(encoded));
  b64Env.vars.set('isValid', (input: string) => base64IsValid(input));
  for (const name of b64Env.vars.keys()) b64Env.exports.add(name);
  registerStdModule('Base64', b64Env);

  const urlEnv = mkEmptyRuntimeEnv();
  urlEnv.vars.set('parse', (raw: string) => urlParse(raw));
  urlEnv.vars.set('format', (parts: any) => urlFormat(parts));
  urlEnv.vars.set('encode', (input: string) => urlEncode(input));
  urlEnv.vars.set('decode', (encoded: string) => urlDecode(encoded));
  urlEnv.vars.set('parseQuery', (input: string) => urlParseQuery(input));
  urlEnv.vars.set('buildQuery', (params: any) => {
    const entries: Array<[string, any]> =
      params instanceof Map
        ? Array.from(params.entries())
        : params && typeof params === 'object'
        ? Object.entries(params)
        : [];
    return urlBuildQueryFromEntries(entries);
  });
  urlEnv.vars.set('getParam', (u: string, k: string) => urlGetParam(u, k));
  urlEnv.vars.set('hasParam', (u: string, k: string) => urlHasParam(u, k));
  urlEnv.vars.set('isValid', (raw: string) => urlIsValid(raw));
  for (const name of urlEnv.vars.keys()) urlEnv.exports.add(name);
  registerStdModule('URL', urlEnv);

  const timeEnv = mkEmptyRuntimeEnv();
  timeEnv.vars.set('now', () => timeNow());
  timeEnv.vars.set('nowSeconds', () => timeNowSeconds());
  timeEnv.vars.set('fromParts', (y: number, mo: number, d: number, h: number, mi: number, s: number) =>
    timeFromParts(y, mo, d, h, mi, s)
  );
  timeEnv.vars.set('year', (ms: number) => timeYear(ms));
  timeEnv.vars.set('month', (ms: number) => timeMonth(ms));
  timeEnv.vars.set('day', (ms: number) => timeDay(ms));
  timeEnv.vars.set('hours', (ms: number) => timeHours(ms));
  timeEnv.vars.set('minutes', (ms: number) => timeMinutes(ms));
  timeEnv.vars.set('seconds', (ms: number) => timeSeconds(ms));
  timeEnv.vars.set('weekday', (ms: number) => timeWeekday(ms));
  timeEnv.vars.set('formatIso', (ms: number) => timeFormatIso(ms));
  timeEnv.vars.set('parseIso', (iso: string) => timeParseIso(iso));
  timeEnv.vars.set('addSeconds', (ms: number, sec: number) => timeAddSeconds(ms, sec));
  timeEnv.vars.set('addMinutes', (ms: number, min: number) => timeAddMinutes(ms, min));
  timeEnv.vars.set('addHours', (ms: number, hrs: number) => timeAddHours(ms, hrs));
  timeEnv.vars.set('addDays', (ms: number, days: number) => timeAddDays(ms, days));
  timeEnv.vars.set('diffMs', (a: number, b: number) => timeDiffMs(a, b));
  timeEnv.vars.set('sleep', (ms: number) => {
    if (sleepFn) {
      sleepFn(Number(ms));
      return;
    }
    const end = Date.now() + Math.max(0, Number(ms) || 0);
    while (Date.now() < end) {}
  });
  for (const name of timeEnv.vars.keys()) timeEnv.exports.add(name);
  registerStdModule('Time', timeEnv);
}

export const registerPathAndBase64Types = registerExtraStdlibTypes;
export const registerPathAndBase64Runtime = registerExtraStdlibRuntime;

