// TypeLang Standard Library — FS Module
// POSIX filesystem helpers (stubbed safely on freestanding WASM).

module FS {
  export function readFile(path: string): string { FS.readFile(path) }
  export function writeFile(path: string, content: string): void { FS.writeFile(path, content) }
  export function exists(path: string): boolean { FS.exists(path) }
  export function readDir(path: string): string[] { FS.readDir(path) }
  export function mkdir(path: string): boolean { FS.mkdir(path) }
  export function remove(path: string): boolean { FS.remove(path) }
}
