// TypeLang Standard Library — Base64 Module
// RFC 4648 UTF-8-safe standard and URL-safe Base64 encoding and decoding.

module Base64 {
  export function encode(input: string): string { Base64.encode(input) }
  export function decode(encoded: string): string { Base64.decode(encoded) }
  export function encodeUrl(input: string): string { Base64.encodeUrl(input) }
  export function decodeUrl(encoded: string): string { Base64.decodeUrl(encoded) }
  export function isValid(input: string): boolean { Base64.isValid(input) }
}
