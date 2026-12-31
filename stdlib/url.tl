// TypeLang Standard Library — URL Module
// Explicit import required: import URL (or import URL.{ parse, encode, parseQuery })

export type UrlParts = {
  protocol: string,
  host: string,
  hostname: string,
  port: string,
  pathname: string,
  search: string,
  hash: string,
  origin: string
}

export function parse(raw: string): UrlParts {
  return URL.parse(raw)
}

export function format(parts: UrlParts): string {
  return URL.format(parts)
}

export function encode(input: string): string {
  return URL.encode(input)
}

export function decode(encoded: string): string {
  return URL.decode(encoded)
}

export function parseQuery(input: string): Map<string, string> {
  return URL.parseQuery(input)
}

export function buildQuery(params: Map<string, string>): string {
  return URL.buildQuery(params)
}

export function getParam(urlOrQuery: string, key: string): string {
  return URL.getParam(urlOrQuery, key)
}

export function hasParam(urlOrQuery: string, key: string): boolean {
  return URL.hasParam(urlOrQuery, key)
}

export function isValid(raw: string): boolean {
  return URL.isValid(raw)
}
