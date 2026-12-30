// TypeLang Standard Library — Path Module
// Portable POSIX-style path manipulation utilities.

module Path {
  export let sep: string = "/"
  export function join(a: string, b: string): string { Path.join(a, b) }
  export function joinAll(parts: string[]): string { Path.joinAll(parts) }
  export function normalize(p: string): string { Path.normalize(p) }
  export function dirname(p: string): string { Path.dirname(p) }
  export function basename(p: string): string { Path.basename(p) }
  export function extname(p: string): string { Path.extname(p) }
  export function stem(p: string): string { Path.stem(p) }
  export function withExt(p: string, ext: string): string { Path.withExt(p, ext) }
  export function isAbsolute(p: string): boolean { Path.isAbsolute(p) }
  export function split(p: string): string[] { Path.split(p) }
}
