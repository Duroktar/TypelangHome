// TypeLang Standard Library — Net Module
// TCP sockets, DNS resolution, and URL parsing across native POSIX, Node, LLVM VM, and WASM hosts.

module Net {
  export function connect(host: string, port: number): number { Net.connect(host, port) }
  export function listen(port: number): number { Net.listen(port) }
  export function accept(server: number): number { Net.accept(server) }
  export function send(sock: number, data: string): number { Net.send(sock, data) }
  export function recv(sock: number, maxBytes: number): string { Net.recv(sock, maxBytes) }
  export function recvAll(sock: number, maxBytes: number): string { Net.recvAll(sock, maxBytes) }
  export function close(sock: number): void { Net.close(sock) }
  export function localPort(sock: number): number { Net.localPort(sock) }
  export function setTimeout(sock: number, ms: number): boolean { Net.setTimeout(sock, ms) }
  export function resolve(host: string): string { Net.resolve(host) }
  export function lastError(): string { Net.lastError() }
  export function parseUrl(url: string): any { Net.parseUrl(url) }
}
