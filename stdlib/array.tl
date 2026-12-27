// TypeLang Standard Library — Array Module
// Collection combinators backed by thin native/WASM intrinsics.

module Array {
  export function len<a>(arr: a[]): number { Array.len(arr) }
  export function map<a, b>(arr: a[], f: (x: a) => b): b[] { Array.map(arr, f) }
  export function filter<a>(arr: a[], pred: (x: a) => boolean): a[] { Array.filter(arr, pred) }
  export function reduce<a, b>(arr: a[], f: (acc: b, x: a) => b, init: b): b { Array.reduce(arr, f, init) }
  export function push<a>(arr: a[], val: a): a[] { Array.push(arr, val) }
  export function pop<a>(arr: a[]): a { Array.pop(arr) }
  export function slice<a>(arr: a[], start: number, end: number): a[] { Array.slice(arr, start, end) }
  export function concat<a>(a: a[], b: a[]): a[] { Array.concat(a, b) }
  export function join<a>(arr: a[], sep: string): string { Array.join(arr, sep) }
  export function reverse<a>(arr: a[]): a[] { Array.reverse(arr) }
  export function includes<a>(arr: a[], val: a): boolean { Array.includes(arr, val) }
  export function indexOf<a>(arr: a[], val: a): number { Array.indexOf(arr, val) }
  export function find<a>(arr: a[], pred: (x: a) => boolean): a { Array.find(arr, pred) }
  export function some<a>(arr: a[], pred: (x: a) => boolean): boolean { Array.some(arr, pred) }
  export function every<a>(arr: a[], pred: (x: a) => boolean): boolean { Array.every(arr, pred) }
  export function flatMap<a, b>(arr: a[], f: (x: a) => b[]): b[] { Array.flatMap(arr, f) }
  export function sort<a>(arr: a[]): a[] { Array.sort(arr) }
  export function range(start: number, end: number): number[] { Array.range(start, end) }
}
