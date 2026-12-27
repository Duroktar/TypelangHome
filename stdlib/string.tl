// TypeLang Standard Library — String Module
// UTF-8 string utilities backed by thin native/WASM intrinsics.

module String {
  export function len(s: string): number { String.len(s) }
  export function slice(s: string, start: number, end: number): string { String.slice(s, start, end) }
  export function substring(s: string, start: number, end: number): string { String.substring(s, start, end) }
  export function split(s: string, delim: string): string[] { String.split(s, delim) }
  export function contains(s: string, sub: string): boolean { String.contains(s, sub) }
  export function startsWith(s: string, prefix: string): boolean { String.startsWith(s, prefix) }
  export function endsWith(s: string, suffix: string): boolean { String.endsWith(s, suffix) }
  export function indexOf(s: string, sub: string): number { String.indexOf(s, sub) }
  export function lastIndexOf(s: string, sub: string): number { String.lastIndexOf(s, sub) }
  export function trim(s: string): string { String.trim(s) }
  export function toUpperCase(s: string): string { String.toUpperCase(s) }
  export function toLowerCase(s: string): string { String.toLowerCase(s) }
  export function concat(a: string, b: string): string { String.concat(a, b) }
  export function replace(s: string, search: string, repl: string): string { String.replace(s, search, repl) }
  export function replaceAll(s: string, search: string, repl: string): string { String.replaceAll(s, search, repl) }
  export function repeat(s: string, count: number): string { String.repeat(s, count) }
  export function padStart(s: string, targetLen: number, pad: string): string { String.padStart(s, targetLen, pad) }
  export function padEnd(s: string, targetLen: number, pad: string): string { String.padEnd(s, targetLen, pad) }
  export function isEmpty(s: string): boolean { String.len(s) == 0 }
  export function charCodeAt(s: string, idx: number): number { String.charCodeAt(s, idx) }
  export function fromCharCode(code: number): string { String.fromCharCode(code) }
}
