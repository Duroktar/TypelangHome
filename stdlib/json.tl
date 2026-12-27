// TypeLang Standard Library — JSON Module
// Recursive-descent JSON parser and serializer backed by thin native/WASM intrinsics.

module JSON {
  export function parse<a>(src: string): a { JSON.parse(src) }
  export function stringify<a>(val: a): string { JSON.stringify(val) }
}
