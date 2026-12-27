// TypeLang Standard Library — Map Module
// Insertion-order string-keyed hash map backed by thin native/WASM intrinsics.

module Map {
  export function new(): Map { Map.new() }
  export function set<a>(m: Map, key: string, val: a): Map { Map.set(m, key, val) }
  export function get<a>(m: Map, key: string): a { Map.get(m, key) }
  export function has(m: Map, key: string): boolean { Map.has(m, key) }
  export function delete(m: Map, key: string): boolean { Map.delete(m, key) }
  export function keys(m: Map): string[] { Map.keys(m) }
  export function values<a>(m: Map): a[] { Map.values(m) }
  export function entries<a>(m: Map): a[] { Map.entries(m) }
  export function size(m: Map): number { Map.size(m) }
  export function clear(m: Map): void { Map.clear(m) }
}
