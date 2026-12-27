// TypeLang Standard Library — HTTP Module
// HTTP/1.1 client requests, server request/response helpers, and URL percent-encoding.

module HTTP {
  export function get(url: string): any { HTTP.get(url) }
  export function post(url: string, body: string): any { HTTP.post(url, body) }
  export function request(method: string, url: string, headers: any, body: string): any { HTTP.request(method, url, headers, body) }
  export function readRequest(sock: number): any { HTTP.readRequest(sock) }
  export function writeResponse(sock: number, status: number, body: string, contentType: string): boolean { HTTP.writeResponse(sock, status, body, contentType) }
  export function urlEncode(s: string): string { HTTP.urlEncode(s) }
  export function urlDecode(s: string): string { HTTP.urlDecode(s) }
}
