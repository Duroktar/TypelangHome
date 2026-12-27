// TypeLang Standard Library — Set Module
// Insertion-order set backed by thin native/WASM intrinsics.

module Set {
  export function new(): Set { Set.new() }
  export function add<a>(s: Set, val: a): Set { Set.add(s, val) }
  export function has<a>(s: Set, val: a): boolean { Set.has(s, val) }
  export function delete<a>(s: Set, val: a): boolean { Set.delete(s, val) }
  export function values<a>(s: Set): a[] { Set.values(s) }
  export function size(s: Set): number { Set.size(s) }
  export function clear(s: Set): void { Set.clear(s) }
}
