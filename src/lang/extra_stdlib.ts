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
} from './types';
import type { TypeEnv } from './checker';
import type { RuntimeEnv } from './evaluator';

const fnType = (params: Array<[string, Type]>, returnType: Type): Type => ({
  kind: 'fun',
  params: params.map(([name, type]) => ({ name, type })),
  returnType,
});

const STR_ARRAY: Type = { kind: 'tup', elements: [PRIM_STRING] };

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

// ── Checker & Evaluator Registration ─────────────────────────────────────────

export function registerPathAndBase64Types(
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
}

export function registerPathAndBase64Runtime(
  registerStdModule: (name: string, modEnv: RuntimeEnv) => void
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
}
